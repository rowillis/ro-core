// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { classifyPostBudgetFinding, goalAnsweredBehaviors } from '../lib/certification-report.mjs';
import { minorFindingDisposition } from '../lib/goal-snapshot.mjs';
import { fixtureControllerArgs } from './session-fixture.mjs';

const processRoot = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
const controller = join(processRoot, 'gdd.mjs');
const validator = join(processRoot, 'validators/validate.mjs');
const reporter = pathToFileURL(join(processRoot, 'lib/node-test-reporter.mjs')).href;
const NOW = '2026-11-25T10:00:00.000Z';

function runJson(root, args, { env = {}, now = NOW } = {}) {
  const mergedEnv = { ...process.env, GDD_GATES_RUNNING: '1', ...env };
  delete mergedEnv.GDD_CERTIFICATION_CONFIG;
  const res = spawnSync(
    process.execPath,
    fixtureControllerArgs([controller, '--workspace', root, '--now', now, ...args, '--json']),
    { encoding: 'utf8', env: mergedEnv, maxBuffer: 20 * 1024 * 1024 },
  );
  assert.ok(res.stdout, `missing stdout for ${args.join(' ')}: ${res.stderr}`);
  return JSON.parse(res.stdout);
}

function okJson(root, args, opts) {
  const res = runJson(root, args, opts);
  assert.equal(res.ok, true, JSON.stringify(res));
  return res;
}

function writeConfigurableReviewer(root) {
  const scriptPath = join(root, 'reviewer.mjs');
  const callsPath = join(fixtureDir('gdd-pbr-calls-'), 'reviewer-calls.log');
  writeFileSync(callsPath, '', 'utf8');
  const source = `
import { appendFileSync, readFileSync } from 'node:fs';
const briefPath = process.argv[2];
const brief = readFileSync(briefPath, 'utf8');
const request = JSON.parse(brief.split('Report request:\\n')[1].split('\\n')[0]);
const defaultTarget = (brief.split('Impact targets: ')[1] || '').split(/[.,\\n]/)[0].trim() || request.subject_id;
const impactTarget = process.env.FINDING_TARGET || defaultTarget;
appendFileSync(${JSON.stringify(callsPath)}, JSON.stringify({ phase: request.phase, subject_id: request.subject_id, check_ids: request.check_ids, finding_ids: request.finding_ids, round: process.env.GDD_CERTIFY_ROUND }) + '\\n');
if (process.env.UNREADABLE_REPORT === '1') {
  console.log('Malformed output without GDD_REPORT markers');
  process.exit(0);
}
const evidence = [{
  kind: 'command',
  reference: process.env.FINDING_EVIDENCE_REF || 'node product.test.mjs',
  input_origin: process.env.FINDING_INPUT_ORIGIN || 'Normal product input',
  expected: process.env.FINDING_EXPECTED || 'All checks succeed',
  observed: process.env.FINDING_OBSERVED || 'Observed mismatch',
}];
const emitFinding = process.env.EMIT_FINDING === '1';
const emitSecond = process.env.SECOND_FINDING === '1';
const emitFail = process.env.EMIT_FAIL === '1';
const findingCheck = process.env.FINDING_CHECK || request.check_ids[0];
const findingSummary = process.env.FINDING_SUMMARY || 'Fixture defect discovered on check';
const secondCheck = process.env.SECOND_FINDING_CHECK || request.subject_id;
const secondTarget = process.env.SECOND_FINDING_TARGET || request.subject_id;
const secondSummary = process.env.SECOND_FINDING_SUMMARY || 'Second fixture defect discovered on check';
const findingKey = 'f1';
const coverage = request.check_ids.map((id) => {
  const refs = [
    ...(emitFinding && id === findingCheck ? [findingKey] : []),
    ...(emitSecond && id === secondCheck ? ['f2'] : []),
  ];
  if (process.env.MISSING_EVIDENCE === '1' && id === request.check_ids[0]) {
    return { check_id: id, result: refs.length ? 'findings' : 'met', finding_refs: refs, rationale: 'Checked cleanly', evidence: [] };
  }
  return {
    check_id: id,
    result: refs.length ? 'findings' : 'met',
    finding_refs: refs,
    rationale: refs.length ? 'Reproduced a product defect during review' : 'Verified cleanly',
    evidence,
  };
});
const findings = [
  ...(emitFinding ? [{
    key: findingKey,
    summary: findingSummary,
    check_ids: [findingCheck],
    impact: { target_id: impactTarget, explanation: process.env.FINDING_IMPACT_EXPLANATION || 'Direct failure on ordinary input' },
    evidence: process.env.MISSING_EVIDENCE === '1' ? [] : evidence,
  }] : []),
  ...(emitSecond ? [{
    key: 'f2',
    summary: secondSummary,
    check_ids: [secondCheck],
    impact: { target_id: secondTarget, explanation: process.env.SECOND_FINDING_IMPACT_EXPLANATION || 'Secondary failure on unrelated path' },
    evidence,
  }] : []),
];
const assessments = request.phase === 'certify' ? request.finding_ids.map((id) => {
  const disp = process.env.IGNORE_REJECTED_ID === id ? 'ignore_rejected' : (emitFail ? 'still_failing' : 'fixed');
  return {
    finding_id: id,
    disposition: disp,
    reasonable: { status: 'met', rationale: 'Reproduced cleanly', evidence },
    impact: { status: 'met', target_id: impactTarget, rationale: 'Affects target promise', evidence },
    rationale: process.env.ASSESS_RATIONALE || (disp === 'ignore_rejected' ? 'Ignore does not settle defect' : (emitFail ? 'Defect remains reproducible after repair' : 'Repair verified')),
    evidence,
  };
}) : [];
const report = {
  protocol: 'gdd-certification/1',
  request_id: request.request_id,
  subject_id: request.subject_id,
  phase: request.phase,
  corrects: request.corrects,
  complete: process.env.INCOMPLETE_REPORT !== '1',
  coverage,
  findings,
  assessments,
  proposed_verdict: request.phase === 'review' ? null : (findings.length || assessments.some((a) => a.disposition === 'ignore_rejected') ? 'DEFER' : (emitFail ? 'FAIL' : 'PASS')),
};
console.log('GDD_REPORT_BEGIN\\n' + JSON.stringify(report) + '\\nGDD_REPORT_END');
`;
  writeFileSync(scriptPath, source, 'utf8');
  return { scriptPath, callsPath };
}

function setupGoalFixture({ risk = 'lightweight', withPreserved = false, withAmended = false, withUnaffected = false } = {}) {
  const root = fixtureDir('gdd-post-budget-');
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.email=t@example.test', '-c', 'user.name=Tester', ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  okJson(root, ['init']);
  writeFileSync(join(root, 'product.test.mjs'), "import test from 'node:test';\ntest('passes', () => {});\n");
  writeFileSync(join(root, 'product.mjs'), 'export const value = 1;\n');
  writeFileSync(join(root, 'other.mjs'), 'export const unrelated = 2;\n');
  okJson(root, ['test', 'configure', '--pattern', '*.test.mjs', '--command', `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`, '--results', 'node', '--approved-by', 'Rodney Willis']);
  const { scriptPath, callsPath } = writeConfigurableReviewer(root);
  okJson(root, ['certify', 'configure', '--reviewer', 'configurable-fixture', '--invoke', `node '${scriptPath.replaceAll("'", "'\\''")}' {brief}`, '--approved-by', 'Rodney Willis']);

  let preservedId = null;
  if (withPreserved) {
    preservedId = okJson(root, ['behavior', 'capture', '--statement', 'Preserved product rule holds.', '--applies-to', 'product.mjs']).behavior_id;
    writeFileSync(join(root, 'product.mjs'), `// governs: ${preservedId}\nexport const value = 1;\n`);
  }
  let amendedId = null;
  if (withAmended) {
    amendedId = okJson(root, ['behavior', 'capture', '--statement', 'Amendable product rule holds.', '--applies-to', 'other.mjs']).behavior_id;
    writeFileSync(join(root, 'other.mjs'), `// governs: ${amendedId}\nexport const unrelated = 2;\n`);
    writeFileSync(join(root, 'product.test.mjs'), `import test from 'node:test';\n// verifies: ${amendedId}\ntest('passes', () => {});\n`);
  }
  let unaffectedId = null;
  if (withUnaffected) {
    unaffectedId = okJson(root, ['behavior', 'capture', '--statement', 'Unaffected rule on touched file holds.', '--applies-to', 'product.mjs']).behavior_id;
    writeFileSync(join(root, 'product.mjs'), `${readFileSync(join(root, 'product.mjs'), 'utf8')}// governs: ${unaffectedId}\nexport const extra = 2;\n// governs: none\nexport const helper = 3;\n`);
  }
  const unansweredId = okJson(root, ['behavior', 'capture', '--statement', 'Unrelated catalog rule holds.', '--applies-to', 'other.mjs']).behavior_id;
  const alreadyDefectiveId = okJson(root, [
    'behavior', 'capture', '--statement', 'Already defective unrelated rule holds.',
    '--applies-to', 'other.mjs', '--defect', 'Original defect report from earlier audit',
  ]).behavior_id;

  git('add', '-A');
  git('commit', '-qm', 'base');

  const defectId = okJson(root, ['behavior', 'capture', '--statement', 'Fixture initially fails.', '--defect', 'initial defect']).behavior_id;
  const startArgs = [
    'goal', 'start', '--title', `Post-budget ${risk} fixture`,
    '--outcome', 'Fixture outcome works cleanly',
    '--success', 'Fixture check SC-0001 holds for normal input',
    '--from-defect', defectId,
    '--risk', risk,
    '--input-form', 'none|Fixture accepts only internal unit inputs',
    '--technical', 'Controller test fixture without external UI',
    ...(preservedId ? ['--preserves', preservedId] : []),
  ];
  const goalId = okJson(root, startArgs).goal_id;
  const workId = okJson(root, ['work', 'add', '--goal', goalId, '--title', 'Deliver fixture', '--kind', 'engineering', '--capability', 'implement']).event.payload.node_id;
  okJson(root, ['work', 'start', '--goal', goalId, '--node', workId]);
  if (withUnaffected) {
    const prev = readFileSync(join(root, 'product.mjs'), 'utf8');
    writeFileSync(join(root, 'product.mjs'), prev.replace('export const helper = 3;', 'export const helper = 4;'));
  }
  const doneArgs = [
    'work', 'done', '--goal', goalId, '--node', workId,
    '--satisfies', 'SC-0001', '--claim', 'Implemented fixture work cleanly',
    ...(withUnaffected ? [
      '--changed', 'product.mjs',
      '--unaffected', `${unaffectedId}|Implementation only changed un-anchored helper export without altering extra`,
    ] : []),
  ];
  okJson(root, doneArgs);
  okJson(root, ['test', 'registry', 'init', '--goal', goalId, '--test', 'product.test.mjs::passes']);
  git('add', '-A');
  git('commit', '-qm', 'goal setup');

  const envTest = { ...process.env };
  delete envTest.NODE_TEST_CONTEXT;
  delete envTest.GDD_GATES_RUNNING;
  delete envTest.GDD_CERTIFICATION_CONFIG;
  const testRunRes = spawnSync(
    process.execPath,
    fixtureControllerArgs([controller, '--workspace', root, '--now', NOW, 'test', 'run', '--goal', goalId, '--json']),
    { encoding: 'utf8', env: envTest },
  );
  assert.equal(JSON.parse(testRunRes.stdout).ok, true, testRunRes.stdout);
  okJson(root, ['evidence', 'record', '--goal', goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Criterion SC-0001 verified']);
  if (preservedId) {
    okJson(root, ['evidence', 'record', '--goal', goalId, '--subject', 'CON-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Preserved constraint verified']);
  }
  okJson(root, ['behavior', 'amend', '--behavior', defectId, '--statement', 'Fixture defect repaired cleanly.', '--resolves-defect', '--goal', goalId]);
  if (amendedId) {
    okJson(root, ['behavior', 'amend', '--behavior', amendedId, '--statement', 'Amended product rule clarified cleanly.', '--goal', goalId]);
  }
  git('add', '-A');
  git('commit', '-qm', 'goal work verified');

  const readBehavior = (id) => JSON.parse(readFileSync(join(root, `.gdd/behaviors/${id}.json`), 'utf8'));
  const goalEvents = () => readFileSync(join(root, `.gdd/goals/${goalId}/events.jsonl`), 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const goalGraph = () => JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/graph.json`), 'utf8'));
  const goalState = () => JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/goal.json`), 'utf8'));
  const calls = () => readFileSync(callsPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return {
    root, goalId, workId, defectId, preservedId, amendedId, unaffectedId, unansweredId, alreadyDefectiveId,
    git, readBehavior, goalEvents, goalGraph, goalState, calls,
  };
}

function spendBudget(f, count, findingEnv = {}) {
  const initialReview = okJson(f.root, ['certify', 'run', '--goal', f.goalId], { env: { EMIT_FINDING: '1', ...findingEnv } });
  assert.equal(initialReview.verdict, null);
  assert.equal(initialReview.finding_ids.length, 1);
  okJson(f.root, ['finding', 'resolve', '--goal', f.goalId, '--node', initialReview.finding_ids[0], '--resolution', 'Claimed fix for budget spending', '--evidence', 'node product.test.mjs']);
  for (let i = 0; i < count; i += 1) {
    const failed = okJson(f.root, ['certify', 'run', '--goal', f.goalId], {
      now: `2026-11-25T10:0${i + 1}:00.000Z`,
      env: { EMIT_FAIL: '1', ...findingEnv },
    });
    assert.equal(failed.verdict, 'FAIL');
  }
  return initialReview.finding_ids[0];
}

// verifies: B-ea2306b3
test('goalAnsweredBehaviors and classifyPostBudgetFinding collect every answered source and distinguish routable findings', () => {
  const tx = {
    goal: {
      id: 'GOAL-TEST-1',
      constraints: [{ id: 'CON-0001', behavior_id: 'B-11111111' }],
      resolves: 'B-22222222',
      retires: ['B-33333333'],
      origin: { defect_behavior_id: 'B-44444444' },
    },
    graph: {
      nodes: [
        { id: 'CON-0002', type: 'constraint', attributes: { behavior_id: 'B-55555555' } },
        { id: 'WORK-0001', type: 'work_item', attributes: { statement_reads: [{ behavior_id: 'B-66666666', judgement: 'holds' }] } },
        { id: 'SRC-0001', type: 'source_change', attributes: { waived_outcomes: [{ outcome_id: 'O-11111111', behavior_ids: ['B-77777777'] }] } },
      ],
    },
    events: [
      { type: 'work.completed', payload: { unaffected: [{ behavior_id: 'B-88888888', why: 'unrelated' }] } },
      { type: 'goal.satisfied', payload: { unaffected_outcomes: [{ outcome_id: 'O-22222222', behavior_ids: ['B-99999999'] }] } },
    ],
  };
  const catalog = [
    { id: 'B-aaaaaaaa', status: 'active', source: { goal_id: 'GOAL-TEST-1' } },
    { id: 'B-bbbbbbbb', status: 'active', amended_by: ['GOAL-TEST-1'] },
    { id: 'B-cccccccc', status: 'active', last_amended: { goal_id: 'GOAL-TEST-1' } },
    { id: 'B-dddddddd', status: 'retired', retired: { reason: 'Retired cleanly', at: NOW, decision: { goal_id: 'GOAL-TEST-1' } } },
    { id: 'B-eeeeeeee', status: 'active', source: { goal_id: 'GOAL-OTHER' } },
  ];
  const answered = goalAnsweredBehaviors(null, tx, catalog);
  for (const id of [
    'B-11111111', 'B-22222222', 'B-33333333', 'B-44444444', 'B-55555555', 'B-66666666',
    'B-77777777', 'B-88888888', 'B-99999999', 'B-aaaaaaaa', 'B-bbbbbbbb', 'B-cccccccc', 'B-dddddddd',
  ]) {
    assert.equal(answered.has(id), true, `missing answered behavior ${id}`);
  }
  assert.equal(answered.has('B-eeeeeeee'), false);

  // SC-* in check_ids, affected_node_ids, or impact.target_id blocks routing
  assert.equal(classifyPostBudgetFinding(tx, answered, { check_ids: ['SC-0001'], summary: 'B-eeeeeeee' }).routable, false);
  assert.equal(classifyPostBudgetFinding(tx, answered, { check_ids: ['GOAL-TEST-1'], affected_node_ids: ['SC-0002'] }).routable, false);
  assert.equal(classifyPostBudgetFinding(tx, answered, { check_ids: ['GOAL-TEST-1'], impact: { target_id: 'SC-0001' } }).routable, false);

  // CON-* resolves to constraint behavior_id -> blocks routing
  const conHit = classifyPostBudgetFinding(tx, answered, { check_ids: ['CON-0001'], summary: 'constraint failed' });
  assert.equal(conHit.routable, false);
  assert.equal(conHit.reason, 'affects_answered_behavior');

  // B-* in summary, rationale, or evidence fields (reference/expected/observed) matching answered -> blocks routing
  for (const finding of [
    { check_ids: ['GOAL-TEST-1'], summary: 'Breaks B-88888888 invariant' },
    { check_ids: ['GOAL-TEST-1'], summary: 'Misc failure', rationale: 'Actually violates B-bbbbbbbb' },
    { check_ids: ['GOAL-TEST-1'], summary: 'Misc failure', evidence: [{ reference: 'behavior B-66666666', expected: 'ok', observed: 'bad' }] },
    { check_ids: ['GOAL-TEST-1'], summary: 'Misc failure', evidence: [{ reference: 'probe.mjs', expected: 'matches B-77777777', observed: 'bad' }] },
    { check_ids: ['GOAL-TEST-1'], summary: 'Misc failure', evidence: [{ reference: 'probe.mjs', expected: 'ok', observed: 'contradicts B-44444444' }] },
  ]) {
    const res = classifyPostBudgetFinding(tx, answered, finding);
    assert.equal(res.routable, false, JSON.stringify(finding));
    assert.equal(res.reason, 'affects_answered_behavior');
  }

  // Unanswered active behavior or no/unknown behavior with no SC-* -> routable
  const unansweredHit = classifyPostBudgetFinding(tx, answered, {
    check_ids: ['GOAL-TEST-1'],
    summary: 'Unrelated defect in B-eeeeeeee',
    evidence: [{ reference: 'other.mjs', expected: 'ok', observed: 'fails' }],
  });
  assert.equal(unansweredHit.routable, true);
  assert.deepEqual(unansweredHit.behavior_ids, ['B-eeeeeeee']);
  assert.equal(classifyPostBudgetFinding(tx, answered, { check_ids: ['GOAL-TEST-1'], summary: 'Unattributed finding' }).routable, true);
});

// verifies: B-ea2306b3
test('pre-budget non-criterion findings still fail and defer normally without filing catalog defects', () => {
  const f = setupGoalFixture({ risk: 'lightweight' });
  // Round 1 (used = 0 < 2): finding on goalId mentioning unanswered active behavior still requires adjudication & fails
  const review = okJson(f.root, ['certify', 'run', '--goal', f.goalId], {
    env: {
      EMIT_FINDING: '1',
      FINDING_CHECK: f.goalId,
      FINDING_TARGET: f.goalId,
      FINDING_SUMMARY: `Pre-budget non-criterion failure on ${f.unansweredId}`,
    },
  });
  assert.equal(review.verdict, null);
  assert.equal(review.result, 'adjudication_required');
  assert.equal(f.readBehavior(f.unansweredId).defect, undefined);

  okJson(f.root, ['finding', 'resolve', '--goal', f.goalId, '--node', review.finding_ids[0], '--resolution', 'Claimed fix', '--evidence', 'node product.test.mjs']);
  const fail1 = okJson(f.root, ['certify', 'run', '--goal', f.goalId], {
    now: '2026-11-25T10:01:00.000Z',
    env: {
      EMIT_FAIL: '1',
      FINDING_TARGET: f.goalId,
      ASSESS_RATIONALE: `Pre-budget still failing on ${f.unansweredId}`,
    },
  });
  assert.equal(fail1.verdict, 'FAIL');
  assert.equal(fail1.answered_round, 1);
  assert.equal(f.readBehavior(f.unansweredId).defect, undefined);
});

// verifies: B-ea2306b3
test('post-budget findings affecting SC-* criteria still fail on lightweight and medium goals', () => {
  // Lightweight budget = 2 -> spend 2 FAIL rounds, then SC-0001 still fails
  {
    const f = setupGoalFixture({ risk: 'lightweight' });
    spendBudget(f, 2);
    const stillSc = okJson(f.root, ['certify', 'run', '--goal', f.goalId], {
      now: '2026-11-25T10:05:00.000Z',
      env: { EMIT_FAIL: '1', FINDING_TARGET: f.goalId },
    });
    assert.equal(stillSc.verdict, 'FAIL');
    const newSc = okJson(f.root, ['certify', 'run', '--goal', f.goalId], {
      now: '2026-11-25T10:06:00.000Z',
      env: { EMIT_FINDING: '1', FINDING_CHECK: 'SC-0001', FINDING_SUMMARY: `Touches ${f.unansweredId} and SC-0001` },
    });
    assert.equal(newSc.verdict, null);
    assert.equal(newSc.result, 'adjudication_required');
    assert.equal(f.readBehavior(f.unansweredId).defect, undefined);
  }
  // Medium budget = 3 -> spend 3 FAIL rounds, then SC-0001 still fails
  {
    const f = setupGoalFixture({ risk: 'medium' });
    spendBudget(f, 3);
    const stillMedium = okJson(f.root, ['certify', 'run', '--goal', f.goalId], {
      now: '2026-11-25T10:06:00.000Z',
      env: { EMIT_FAIL: '1' },
    });
    assert.equal(stillMedium.verdict, 'FAIL');
    assert.equal(stillMedium.answered_round, 4);
  }
});

// verifies: B-ea2306b3
test('post-budget findings naming preserved, amended, unaffected, or waived goal-answered behaviors still fail', () => {
  const f = setupGoalFixture({ risk: 'lightweight', withPreserved: true, withAmended: true, withUnaffected: true });
  // Add an extra waived_outcomes entry to latest work.completed? Actually let's test all three CLI-recorded forms
  // (preserved CON-0001/B, amended B, --unaffected B) plus goal-answered origin defect B via certify run!
  spendBudget(f, 2);

  for (const [label, env] of [
    ['preserved via CON-0001', { EMIT_FINDING: '1', FINDING_CHECK: 'CON-0001', FINDING_TARGET: 'CON-0001', FINDING_SUMMARY: 'Breaks preserved constraint' }],
    ['preserved by behavior ID in evidence', { EMIT_FINDING: '1', FINDING_CHECK: f.goalId, FINDING_TARGET: f.goalId, FINDING_EVIDENCE_REF: f.preservedId, FINDING_SUMMARY: 'Breaks preserved id' }],
    ['amended by goal', { EMIT_FINDING: '1', FINDING_CHECK: f.goalId, FINDING_TARGET: f.goalId, FINDING_SUMMARY: `Breaks amended ${f.amendedId}` }],
    ['marked --unaffected on work done', { EMIT_FINDING: '1', FINDING_CHECK: f.goalId, FINDING_TARGET: f.goalId, FINDING_OBSERVED: `Contradicts ${f.unaffectedId}` }],
    ['goal origin defect behavior', { EMIT_FINDING: '1', FINDING_CHECK: f.goalId, FINDING_TARGET: f.goalId, FINDING_EXPECTED: `Must preserve ${f.defectId}` }],
  ]) {
    const res = okJson(f.root, ['certify', 'run', '--goal', f.goalId], { now: '2026-11-25T10:10:00.000Z', env });
    assert.equal(res.verdict, null, `${label} should not pass`);
    assert.equal(res.result, 'adjudication_required', `${label} should route to adjudication_required`);
    // Resolve so next case stays in clean single-finding test posture? Actually let's use separate fresh runs or mark resolved -> fail check cleanly:
    okJson(f.root, ['finding', 'resolve', '--goal', f.goalId, '--node', res.finding_ids.at(-1), '--resolution', 'Claimed fix', '--evidence', 'node product.test.mjs']);
  }
  assert.equal(f.readBehavior(f.preservedId).defect, undefined);
  assert.equal(f.readBehavior(f.amendedId).defect, undefined);
  assert.equal(f.readBehavior(f.unaffectedId).defect, undefined);
  assert.equal(f.readBehavior(f.defectId).defect, undefined);
});

// verifies: B-ea2306b3
test('post-budget finding naming an unanswered active behavior files .defect, lets round PASS, preserves already_reported on repeat, and closes cleanly', () => {
  const f = setupGoalFixture({ risk: 'lightweight' });
  spendBudget(f, 2);

  // Round 3: still_failing on SC-0001? No, let's fix the initial SC-0001 finding in Round 3 while reporting a NEW non-criterion finding naming unansweredId!
  const passFiled = okJson(f.root, ['certify', 'run', '--goal', f.goalId], {
    now: '2026-11-25T10:10:00.000Z',
    env: {
      EMIT_FINDING: '1',
      FINDING_CHECK: f.goalId,
      FINDING_TARGET: f.goalId,
      FINDING_SUMMARY: `Unrelated defect discovered on ${f.unansweredId}`,
    },
  });
  assert.equal(passFiled.verdict, 'PASS', JSON.stringify(passFiled));
  assert.equal(passFiled.result, 'certified');
  assert.deepEqual(passFiled.not_met, []);
  assert.equal(passFiled.post_budget_filed_defects?.length, 1);
  assert.equal(passFiled.post_budget_filed_defects[0].disposition, 'filed');
  assert.deepEqual(passFiled.post_budget_filed_defects[0].filed_behavior_ids, [f.unansweredId]);
  assert.deepEqual(passFiled.post_budget_filed_defects[0].newly_filed_behavior_ids, [f.unansweredId]);
  assert.deepEqual(passFiled.post_budget_filed_defects[0].already_reported_behavior_ids, []);

  // Verify catalog behavior now has .defect
  const filedBehavior = f.readBehavior(f.unansweredId);
  assert.ok(filedBehavior.defect);
  assert.equal(filedBehavior.defect.goal_id, f.goalId);
  assert.match(filedBehavior.defect.report, /Unrelated defect discovered/);

  // Verify canonical certification.answered carries post_budget_filed_defects and non-blocking finding node is recorded
  const answeredEvt = f.goalEvents().filter((e) => e.type === 'certification.answered').at(-1);
  assert.equal(answeredEvt.payload.verdict, 'PASS');
  assert.equal(answeredEvt.payload.post_budget_filed_defects?.length, 1);
  const deferredNode = f.goalGraph().nodes.find((n) => n.id === passFiled.post_budget_filed_defects[0].finding_id);
  assert.equal(deferredNode.status, 'carried');
  assert.equal(deferredNode.attributes.blocking, false);
  assert.equal(deferredNode.attributes.post_budget_routed, true);
  assert.equal(deferredNode.attributes.deferred_post_budget, true);
  assert.deepEqual(deferredNode.attributes.filed_behavior_ids, [f.unansweredId]);

  // Repeat with an already-defective behavior: preserves original .defect as already_reported without error or overwrite
  const originalDefect = f.readBehavior(f.alreadyDefectiveId).defect;
  const passRepeat = okJson(f.root, ['certify', 'run', '--goal', f.goalId], {
    now: '2026-11-25T10:11:00.000Z',
    env: {
      EMIT_FINDING: '1',
      FINDING_CHECK: f.goalId,
      FINDING_TARGET: f.goalId,
      FINDING_SUMMARY: `Repeated defect already open on ${f.alreadyDefectiveId}`,
    },
  });
  assert.equal(passRepeat.verdict, 'PASS', JSON.stringify(passRepeat));
  assert.deepEqual(passRepeat.post_budget_filed_defects[0].newly_filed_behavior_ids, []);
  assert.deepEqual(passRepeat.post_budget_filed_defects[0].already_reported_behavior_ids, [f.alreadyDefectiveId]);
  assert.deepEqual(f.readBehavior(f.alreadyDefectiveId).defect, originalDefect);

  // Record certification evidence, close goal, and run schema validator
  okJson(f.root, [
    'evidence', 'record', '--goal', f.goalId, '--subject', f.goalId, '--kind', 'certification',
    '--verdict', 'pass', '--basis', 'verified', '--producer', 'coder', '--certifier', 'configurable-fixture',
    '--transcript-fingerprint', passRepeat.transcript_fingerprint, '--summary', 'Post-budget PASS certified',
  ], { now: '2026-11-25T10:12:00.000Z' });
  const closed = okJson(f.root, ['goal', 'close', '--goal', f.goalId], { now: '2026-11-25T10:13:00.000Z' });
  assert.equal(closed.ok, true);
  assert.equal(f.goalState().status, 'satisfied');
  const valRes = spawnSync(
    process.execPath,
    [validator, '--process-root', processRoot, '--workspace', f.root, '--ci', '--all', '--allow-empty'],
    { encoding: 'utf8' },
  );
  assert.equal(valRes.status, 0, valRes.stderr || valRes.stdout);
});

// verifies: B-ea2306b3
test('post-budget finding naming no active behavior (or unknown B-00000000) records non-blocking deferred defect and closes cleanly', () => {
  const f = setupGoalFixture({ risk: 'lightweight' });
  // Seed initial finding on goalId directly (non-SC) and fail twice to spend budget
  const initFinding = spendBudget(f, 2, { FINDING_CHECK: f.goalId, FINDING_TARGET: f.goalId });
  assert.ok(initFinding);

  // Round 3: still_failing on FIND-0001 affecting no SC-* and naming unknown B-00000000 -> deferred on goal, PASS round!
  const deferred = okJson(f.root, ['certify', 'run', '--goal', f.goalId], {
    now: '2026-11-25T10:15:00.000Z',
    env: {
      EMIT_FAIL: '1',
      FINDING_TARGET: f.goalId,
      ASSESS_RATIONALE: 'Residual minor issue against unrecorded B-00000000',
    },
  });
  assert.equal(deferred.verdict, 'PASS', JSON.stringify(deferred));
  assert.equal(deferred.result, 'certified');
  assert.deepEqual(deferred.not_met, []);
  assert.equal(deferred.post_budget_filed_defects?.length, 1);
  assert.equal(deferred.post_budget_filed_defects[0].finding_id, initFinding);
  assert.equal(deferred.post_budget_filed_defects[0].disposition, 'deferred');
  assert.deepEqual(deferred.post_budget_filed_defects[0].filed_behavior_ids, []);

  const node = f.goalGraph().nodes.find((n) => n.id === initFinding);
  assert.equal(node.status, 'pending');
  assert.equal(node.attributes.blocking, false);
  assert.equal(node.attributes.post_budget_routed, true);
  assert.equal(node.attributes.deferred_post_budget, true);
  assert.deepEqual(node.attributes.filed_behavior_ids, []);

  // Also test review-phase single-pass promotion when contract changed after spending budget
  okJson(f.root, [
    'evidence', 'record', '--goal', f.goalId, '--subject', f.goalId, '--kind', 'certification',
    '--verdict', 'pass', '--basis', 'verified', '--producer', 'coder', '--certifier', 'configurable-fixture',
    '--transcript-fingerprint', deferred.transcript_fingerprint, '--summary', 'Deferred post-budget PASS certified',
  ], { now: '2026-11-25T10:16:00.000Z' });
  const closed = okJson(f.root, ['goal', 'close', '--goal', f.goalId], { now: '2026-11-25T10:17:00.000Z' });
  assert.equal(closed.ok, true);
  assert.equal(f.goalState().status, 'satisfied');

  const valRes = spawnSync(
    process.execPath,
    [validator, '--process-root', processRoot, '--workspace', f.root, '--ci', '--all', '--allow-empty'],
    { encoding: 'utf8' },
  );
  assert.equal(valRes.status, 0, valRes.stderr || valRes.stdout);
});

// verifies: B-ea2306b3
test('Rule 17 negative checks: malformed reports, invalid references, missing evidence, and --dry-run mutate no catalog defects', () => {
  // 1. --dry-run refuses and mutates no catalog .defect files or goal events
  {
    const f = setupGoalFixture({ risk: 'lightweight' });
    spendBudget(f, 2);
    const beforeCount = f.goalEvents().length;
    const dry = runJson(f.root, ['certify', 'run', '--goal', f.goalId, '--dry-run'], {
      now: '2026-11-25T10:20:00.000Z',
      env: {
        EMIT_FINDING: '1',
        FINDING_CHECK: f.goalId,
        FINDING_TARGET: f.goalId,
        FINDING_SUMMARY: `Dry run claim on ${f.unansweredId}`,
      },
    });
    assert.equal(dry.ok, false);
    assert.equal(dry.code, 'certification_dry_run_unsupported');
    assert.equal(f.readBehavior(f.unansweredId).defect, undefined);
    assert.equal(f.goalEvents().filter((e) => e.type === 'certification.answered').length, 2);
    assert.equal(f.goalEvents().length, beforeCount);
  }

  // 2. Unrecognized report framing -> certification_report_invalid / incomplete, no defect filed
  {
    const f = setupGoalFixture({ risk: 'lightweight' });
    spendBudget(f, 2);
    const badFrame = runJson(f.root, ['certify', 'run', '--goal', f.goalId], {
      now: '2026-11-25T10:21:00.000Z',
      env: { UNREADABLE_REPORT: '1' },
    });
    assert.equal(badFrame.ok, false);
    assert.ok(['certification_report_invalid', 'certification_report_incomplete'].includes(badFrame.code), JSON.stringify(badFrame));
    assert.equal(f.readBehavior(f.unansweredId).defect, undefined);
  }

  // 3. Unrecognized check_id & impact.target_id -> refused certification_report_invalid without misrouting
  {
    const f = setupGoalFixture({ risk: 'lightweight' });
    spendBudget(f, 2);
    const badRef = runJson(f.root, ['certify', 'run', '--goal', f.goalId], {
      now: '2026-11-25T10:22:00.000Z',
      env: {
        EMIT_FINDING: '1',
        FINDING_CHECK: 'BOGUS-9999',
        FINDING_TARGET: 'B-notvalid',
        FINDING_SUMMARY: `Would target ${f.unansweredId} if misrouted`,
      },
    });
    assert.equal(badRef.ok, false);
    assert.equal(badRef.code, 'certification_report_invalid', JSON.stringify(badRef));
    assert.equal(f.readBehavior(f.unansweredId).defect, undefined);
  }

  // 4. Missing evidence on post-budget finding -> refused certification_report_incomplete without filing .defect
  {
    const f = setupGoalFixture({ risk: 'lightweight' });
    spendBudget(f, 2);
    const missingEv = runJson(f.root, ['certify', 'run', '--goal', f.goalId], {
      now: '2026-11-25T10:23:00.000Z',
      env: {
        EMIT_FINDING: '1',
        FINDING_CHECK: f.goalId,
        FINDING_TARGET: f.goalId,
        FINDING_SUMMARY: `Unverified claim on ${f.unansweredId}`,
        MISSING_EVIDENCE: '1',
      },
    });
    assert.equal(missingEv.ok, false);
    assert.equal(missingEv.code, 'certification_report_incomplete', JSON.stringify(missingEv));
    assert.equal(f.readBehavior(f.unansweredId).defect, undefined);
  }
});

// verifies: B-ea2306b3
test('review-phase single-pass promotes to PASS when post-budget finding affects no SC-* criterion and no answered behavior', () => {
  const f = setupGoalFixture({ risk: 'lightweight' });
  spendBudget(f, 2);
  // Settle initial SC-0001 finding cleanly, leaving 2 FAIL rounds counted (budget spent = true)
  const settled = okJson(f.root, ['certify', 'run', '--goal', f.goalId], { now: '2026-11-25T10:10:00.000Z' });
  assert.equal(settled.verdict, 'PASS');
  // Amend criterion so contract_fingerprint rotates and the next certify run enters phase=review
  okJson(f.root, ['goal', 'amend', '--goal', f.goalId, '--amend-success', 'SC-0001=Amended SC-0001 check holds cleanly', '--approved-by', 'Rodney Willis'], { now: '2026-11-25T10:11:00.000Z' });
  okJson(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Amended SC-0001 verified'], { now: '2026-11-25T10:12:00.000Z' });

  const singlePassRouted = okJson(f.root, ['certify', 'run', '--goal', f.goalId], {
    now: '2026-11-25T10:13:00.000Z',
    env: {
      EMIT_FINDING: '1',
      FINDING_CHECK: f.goalId,
      FINDING_TARGET: f.goalId,
      FINDING_SUMMARY: `Single-pass review post-budget finding on ${f.unansweredId}`,
    },
  });
  assert.equal(singlePassRouted.verdict, 'PASS', JSON.stringify(singlePassRouted));
  assert.equal(singlePassRouted.phase, 'review');
  assert.equal(singlePassRouted.single_pass, true);
  assert.equal(singlePassRouted.post_budget_filed_defects?.length, 1);
  assert.equal(singlePassRouted.post_budget_filed_defects[0].disposition, 'filed');
  assert.deepEqual(singlePassRouted.post_budget_filed_defects[0].filed_behavior_ids, [f.unansweredId]);
  assert.ok(f.readBehavior(f.unansweredId).defect);
});

// verifies: B-ea2306b3
test('post-budget commit failure restores behavior snapshot cleanly via restoreBytes without TypeError (FIND-0001)', () => {
  const f = setupGoalFixture({ risk: 'lightweight' });
  spendBudget(f, 2);
  const behaviorPath = join(f.root, `.gdd/behaviors/${f.unansweredId}.json`);
  const eventsPath = join(f.root, `.gdd/goals/${f.goalId}/events.jsonl`);
  const beforeBytes = readFileSync(behaviorPath, 'utf8');
  const beforeEventsCount = f.goalEvents().length;

  chmodSync(eventsPath, 0o444);
  let res;
  try {
    res = spawnSync(
      process.execPath,
      fixtureControllerArgs([controller, '--workspace', f.root, '--now', '2026-11-25T10:10:00.000Z', 'certify', 'run', '--goal', f.goalId, '--json']),
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          GDD_GATES_RUNNING: '1',
          EMIT_FINDING: '1',
          FINDING_CHECK: f.goalId,
          FINDING_TARGET: f.goalId,
          FINDING_SUMMARY: `Trigger commit rollback after staging ${f.unansweredId}`,
        },
        maxBuffer: 20 * 1024 * 1024,
      },
    );
  } finally {
    chmodSync(eventsPath, 0o644);
  }

  assert.notEqual(res.status, 0);
  const combinedOutput = `${res.stdout || ''}\n${res.stderr || ''}`;
  assert.equal(/\bTypeError\b/.test(combinedOutput), false, combinedOutput);
  assert.equal(readFileSync(behaviorPath, 'utf8'), beforeBytes);
  assert.equal(f.readBehavior(f.unansweredId).defect, undefined);
  assert.equal(f.goalEvents().length, beforeEventsCount);
});

// verifies: B-ea2306b3
test('classifyPostBudgetFinding inspects impact explanations, rationales, input_origin, and findingNode attributes (FIND-0002)', () => {
  const tx = {
    goal: { id: 'GOAL-TEST-2', constraints: [{ id: 'CON-0001', behavior_id: 'B-aaaa1111' }] },
    graph: { nodes: [] },
    events: [],
  };
  const answered = goalAnsweredBehaviors('/unused', tx, []);

  // Answered behavior hidden inside secondary/audit fields must block routing
  for (const finding of [
    { check_ids: ['GOAL-TEST-2'], impact: { target_id: 'GOAL-TEST-2', explanation: 'Breaks B-aaaa1111 semantics' }, summary: 'No ID in summary', evidence: [] },
    { check_ids: ['GOAL-TEST-2'], impact: { target_id: 'GOAL-TEST-2', rationale: 'Directly breaks B-aaaa1111' }, summary: 'No ID in summary', evidence: [] },
    { check_ids: ['GOAL-TEST-2'], reasonable: { status: 'met', rationale: 'Scoped to B-aaaa1111' }, summary: 'No ID in summary', evidence: [] },
    { check_ids: ['GOAL-TEST-2'], independent_assessment: { rationale: 'Contradicts B-aaaa1111' }, summary: 'No ID in summary', evidence: [] },
    { check_ids: ['GOAL-TEST-2'], summary: 'No ID in summary', evidence: [{ input_origin: 'Caller violates B-aaaa1111' }] },
    { check_ids: ['GOAL-TEST-2'], impact: { target_id: 'GOAL-TEST-2', evidence: [{ expected: 'B-aaaa1111 holds' }] }, summary: 'No ID in summary', evidence: [] },
    { check_ids: ['GOAL-TEST-2'], reasonable: { evidence: [{ observed: 'B-aaaa1111 failed' }] }, summary: 'No ID in summary', evidence: [] },
  ]) {
    const c = classifyPostBudgetFinding(tx, answered, finding, null);
    assert.equal(c.routable, false, JSON.stringify(finding));
    assert.deepEqual(c.answered_matches, ['B-aaaa1111'], JSON.stringify(finding));
  }

  const nodeWithAttrs = classifyPostBudgetFinding(
    tx,
    answered,
    { rationale: 'Still failing', evidence: [] },
    { id: 'FIND-0001', attributes: { check_ids: ['GOAL-TEST-2'], impact: { target_id: 'GOAL-TEST-2' }, behavior_id: 'B-aaaa1111' } },
  );
  assert.equal(nodeWithAttrs.routable, false);
  assert.deepEqual(nodeWithAttrs.answered_matches, ['B-aaaa1111']);

  const unansweredViaOriginAndNode = classifyPostBudgetFinding(
    tx,
    answered,
    { impact: { target_id: 'GOAL-TEST-2', explanation: 'See B-bbbb2222' }, evidence: [{ input_origin: 'Derived from B-cccc3333' }] },
    { id: 'FIND-0002', attributes: { check_ids: ['GOAL-TEST-2'], carried_to: 'B-dddd4444', filed_behavior_ids: ['B-eeee5555'] } },
  );
  assert.equal(unansweredViaOriginAndNode.routable, true);
  assert.deepEqual([...unansweredViaOriginAndNode.behavior_ids].sort(), ['B-bbbb2222', 'B-cccc3333', 'B-dddd4444', 'B-eeee5555']);

  // CLI verification: answered behavior in impact.explanation blocks routing; unanswered in input_origin files .defect
  const f = setupGoalFixture({ risk: 'lightweight', withPreserved: true });
  spendBudget(f, 2);
  const blocked = okJson(f.root, ['certify', 'run', '--goal', f.goalId], {
    now: '2026-11-25T10:11:00.000Z',
    env: {
      EMIT_FINDING: '1',
      FINDING_CHECK: f.goalId,
      FINDING_TARGET: f.goalId,
      FINDING_SUMMARY: 'Generic summary without behavior ID',
      FINDING_IMPACT_EXPLANATION: `Breaks preserved ${f.preservedId}`,
    },
  });
  assert.equal(blocked.verdict, null);
  assert.ok(blocked.finding_ids.includes('FIND-0002'), JSON.stringify(blocked.finding_ids));
  assert.equal(f.readBehavior(f.preservedId).defect, undefined);
  assert.equal(blocked.post_budget_filed_defects, undefined);

  okJson(f.root, ['finding', 'resolve', '--goal', f.goalId, '--node', 'FIND-0002', '--resolution', 'Fixed preserved link', '--evidence', 'node product.test.mjs'], { now: '2026-11-25T10:12:00.000Z' });
  const routed = okJson(f.root, ['certify', 'run', '--goal', f.goalId], {
    now: '2026-11-25T10:13:00.000Z',
    env: {
      EMIT_FINDING: '1',
      FINDING_CHECK: f.goalId,
      FINDING_TARGET: f.goalId,
      FINDING_SUMMARY: 'Generic summary without behavior ID',
      FINDING_INPUT_ORIGIN: `Triggered on unrelated ${f.unansweredId}`,
    },
  });
  assert.equal(routed.verdict, 'PASS');
  assert.deepEqual(routed.post_budget_filed_defects[0].filed_behavior_ids, [f.unansweredId]);
  assert.ok(f.readBehavior(f.unansweredId).defect);
});

// verifies: B-ea2306b3
test('post-budget certify run acquires .carry.lock, refuses carry_busy on live holder, and reclaims dead lock (FIND-0003)', async () => {
  const f = setupGoalFixture({ risk: 'lightweight' });
  spendBudget(f, 2);
  const lockPath = join(f.root, '.gdd', '.carry.lock');
  const sessionsMod = pathToFileURL(join(processRoot, 'lib/sessions.mjs')).href;
  const beforeEvents = f.goalEvents().length;

  const holderScript = `
    import { acquireSessionLock } from ${JSON.stringify(sessionsMod)};
    import { closeSync, rmSync } from 'node:fs';
    const lockPath = process.argv[1];
    const fd = acquireSessionLock(lockPath, { reclaim: false });
    process.stdout.write('LOCKED\\n');
    process.stdin.resume();
    process.stdin.on('end', () => {
      try { closeSync(fd); } finally { try { rmSync(lockPath); } catch {} }
      process.exit(0);
    });
  `;
  const beforeNodes = f.goalGraph().nodes.length;
  const child = spawn(process.execPath, ['--input-type=module', '-e', holderScript, lockPath], { stdio: ['pipe', 'pipe', 'pipe'] });
  try {
    await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('timeout waiting for carry lock holder')), 5000);
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString();
        if (buf.includes('LOCKED')) { clearTimeout(timer); resolve(); }
      });
      child.on('error', (err) => { clearTimeout(timer); reject(err); });
      child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`holder exited early: ${code}`)); });
    });

    const busy = runJson(f.root, ['certify', 'run', '--goal', f.goalId], {
      now: '2026-11-25T10:10:00.000Z',
      env: {
        EMIT_FINDING: '1',
        FINDING_CHECK: f.goalId,
        FINDING_TARGET: f.goalId,
        FINDING_SUMMARY: `Contended finding referencing ${f.unansweredId}`,
      },
    });
    assert.equal(busy.ok, false);
    assert.equal(busy.code, 'carry_busy', JSON.stringify(busy));
    assert.equal(f.readBehavior(f.unansweredId).defect, undefined);
    assert.equal(f.goalGraph().nodes.length, beforeNodes);
    assert.equal(
      f.goalEvents().slice(beforeEvents).some((e) => ['certification.reviewed', 'certification.answered', 'certification.report-returned'].includes(e.type)),
      false,
    );
  } finally {
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise((resolve) => child.once('exit', resolve));
    }
  }

  // Leave a stale dead-PID .carry.lock behind and verify post-budget certify run reclaims it and succeeds
  const staleRes = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `import { acquireSessionLock } from ${JSON.stringify(sessionsMod)}; acquireSessionLock(process.argv[1], { reclaim: false }); process.exit(0);`, lockPath],
    { encoding: 'utf8' },
  );
  assert.equal(staleRes.status, 0, staleRes.stderr);
  assert.equal(existsSync(lockPath), true);

  const recovered = okJson(f.root, ['certify', 'run', '--goal', f.goalId], {
    now: '2026-11-25T10:11:00.000Z',
    env: {
      EMIT_FINDING: '1',
      FINDING_CHECK: f.goalId,
      FINDING_TARGET: f.goalId,
      FINDING_SUMMARY: `Recovered post-budget defect on ${f.unansweredId}`,
    },
  });
  assert.equal(recovered.verdict, 'PASS');
  assert.ok(f.readBehavior(f.unansweredId).defect);
  assert.equal(existsSync(lockPath), false);
});

// verifies: B-ea2306b3
test('policy, interfaces, generated surfaces, and CLI help align on post-budget non-criterion defect routing (FIND-0004)', () => {
  const repoRoot = join(processRoot, '..');
  const docPaths = [
    join(processRoot, 'controller/completion-policy.md'),
    join(processRoot, 'controller/outcome-preserving-control.md'),
    join(processRoot, 'controller/certification-procedure.md'),
    join(processRoot, 'interfaces/commands/ro-run.md'),
    join(processRoot, 'lib/help.mjs'),
    join(repoRoot, '.claude/skills/ro-run/SKILL.md'),
    join(repoRoot, '.agents/skills/ro-run/SKILL.md'),
  ];
  for (const path of docPaths) {
    const text = readFileSync(path, 'utf8');
    assert.match(text, /post-budget|past .*?(?:2|3|5)|budget/i, path);
    assert.match(text, /defect/i, path);
    assert.equal(/\bround_budget_spent\b/.test(text), false, `stale refusal name in ${path}`);
  }
  const certifyHelp = spawnSync(process.execPath, [controller, 'help', 'certify', 'run', '--workspace', repoRoot], { encoding: 'utf8' });
  assert.equal(certifyHelp.status, 0, certifyHelp.stderr);
  assert.match(certifyHelp.stdout, /SC-\*|criterion/i);
  assert.match(certifyHelp.stdout, /defect/i);
  const decideHelp = spawnSync(process.execPath, [controller, 'help', 'decide', 'answer', '--workspace', repoRoot], { encoding: 'utf8' });
  assert.equal(decideHelp.status, 0, decideHelp.stderr);
  assert.match(decideHelp.stdout, /round-cap.*round_cap_reached/is);
  assert.match(decideHelp.stdout, /defect/i);
});

// verifies: B-ea2306b3
test('mixed SC-* failure and routed defect carry status/disposition cleanly and omit carried findings from subsequent rounds (FIND-0005)', () => {
  // Part A: Mixed failing SC-0001 assessment + routable new finding during certify phase
  const f = setupGoalFixture({ risk: 'lightweight' });
  spendBudget(f, 2);

  const round3 = okJson(f.root, ['certify', 'run', '--goal', f.goalId], {
    now: '2026-11-25T10:10:00.000Z',
    env: {
      EMIT_FAIL: '1',
      SECOND_FINDING: '1',
      SECOND_FINDING_CHECK: f.goalId,
      SECOND_FINDING_TARGET: f.goalId,
      SECOND_FINDING_SUMMARY: `Secondary defect on ${f.unansweredId}`,
    },
  });
  assert.equal(round3.verdict, 'FAIL');
  assert.equal(round3.post_budget_filed_defects?.length, 1);
  const routedId = round3.post_budget_filed_defects[0].finding_id;
  assert.equal(routedId, 'FIND-0002');
  const routedNode = f.goalGraph().nodes.find((n) => n.id === routedId);
  assert.equal(routedNode.status, 'carried');
  assert.equal(routedNode.attributes.post_budget_routed, true);
  assert.equal(routedNode.attributes.classification, 'defect');
  assert.equal(routedNode.attributes.blocking, false);
  assert.deepEqual(routedNode.attributes.filed_behavior_ids, [f.unansweredId]);
  assert.ok(f.readBehavior(f.unansweredId).defect);

  const round4 = okJson(f.root, ['certify', 'run', '--goal', f.goalId], { now: '2026-11-25T10:12:00.000Z' });
  assert.equal(round4.verdict, 'PASS');
  assert.deepEqual(f.calls().at(-1).finding_ids, ['FIND-0001']);

  f.git('add', '-A');
  f.git('commit', '-qm', 'before certification evidence');
  okJson(f.root, [
    'evidence', 'record', '--goal', f.goalId, '--subject', f.goalId,
    '--kind', 'certification', '--verdict', 'pass', '--basis', 'verified',
    '--producer', 'coder', '--certifier', 'models.json#certifier',
    '--transcript-fingerprint', round4.transcript_fingerprint,
    '--summary', 'Certified after post-budget defect carry',
  ], { now: '2026-11-25T10:13:00.000Z' });
  const closed = okJson(f.root, ['goal', 'close', '--goal', f.goalId], { now: '2026-11-25T10:14:00.000Z' });
  assert.equal(closed.ok, true);
  const valRes = spawnSync(
    process.execPath,
    [validator, '--process-root', processRoot, '--workspace', f.root, '--ci', '--all', '--allow-empty'],
    { encoding: 'utf8' },
  );
  assert.equal(valRes.status, 0, `${valRes.stdout}\n${valRes.stderr}`);

  // Part B: Existing resolved finding reassessed still_failing post-budget transitions to carried cleanly and stays excluded in follow-up review
  const f2 = setupGoalFixture({ risk: 'lightweight' });
  const f2FindingId = spendBudget(f2, 2, {
    FINDING_CHECK: f2.goalId,
    FINDING_TARGET: f2.goalId,
    FINDING_SUMMARY: `Pre-budget finding naming ${f2.unansweredId}`,
  });
  const round3Carried = okJson(f2.root, ['certify', 'run', '--goal', f2.goalId], {
    now: '2026-11-25T10:15:00.000Z',
    env: { EMIT_FAIL: '1', FINDING_TARGET: f2.goalId },
  });
  assert.equal(round3Carried.verdict, 'PASS', JSON.stringify(round3Carried));
  const node1 = f2.goalGraph().nodes.find((n) => n.id === f2FindingId);
  assert.equal(node1.status, 'carried');
  assert.equal(node1.attributes.post_budget_routed, true);
  assert.equal(node1.attributes.behavior_id, undefined);
  assert.equal(node1.attributes.adjudication?.disposition, 'carried');

  // Recomputed adjudication_bindings match immediately: evidence record and goal close succeed with zero review_stale
  f2.git('add', '-A');
  f2.git('commit', '-qm', 'after round3Carried');
  okJson(f2.root, [
    'evidence', 'record', '--goal', f2.goalId, '--subject', f2.goalId,
    '--kind', 'certification', '--verdict', 'pass', '--basis', 'verified',
    '--producer', 'coder', '--certifier', 'models.json#certifier',
    '--transcript-fingerprint', round3Carried.transcript_fingerprint,
    '--summary', 'Certified directly on round3Carried after adjudication_bindings refresh',
  ], { now: '2026-11-25T10:15:30.000Z' });
  const closedF2 = okJson(f2.root, ['goal', 'close', '--goal', f2.goalId], { now: '2026-11-25T10:16:00.000Z' });
  assert.equal(closedF2.ok, true);
  const valF2 = spawnSync(
    process.execPath,
    [validator, '--process-root', processRoot, '--workspace', f2.root, '--ci', '--all', '--allow-empty'],
    { encoding: 'utf8' },
  );
  assert.equal(valF2.status, 0, `${valF2.stdout}\n${valF2.stderr}`);

  // Also check follow-up review after carried post-budget routing excludes carried node from request.finding_ids
  const f2Follow = setupGoalFixture({ risk: 'lightweight' });
  spendBudget(f2Follow, 2, {
    FINDING_CHECK: f2Follow.goalId,
    FINDING_TARGET: f2Follow.goalId,
    FINDING_SUMMARY: `Pre-budget finding naming ${f2Follow.unansweredId}`,
  });
  const f2FollowCarried = okJson(f2Follow.root, ['certify', 'run', '--goal', f2Follow.goalId], {
    now: '2026-11-25T10:15:00.000Z',
    env: { EMIT_FAIL: '1', FINDING_TARGET: f2Follow.goalId },
  });
  assert.equal(f2FollowCarried.verdict, 'PASS');
  okJson(f2Follow.root, ['goal', 'amend', '--goal', f2Follow.goalId, '--amend-success', 'SC-0001=Amended SC-0001 after carried review finding', '--approved-by', 'Rodney Willis'], { now: '2026-11-25T10:16:00.000Z' });
  okJson(f2Follow.root, ['evidence', 'record', '--goal', f2Follow.goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Amended SC-0001 checked'], { now: '2026-11-25T10:17:00.000Z' });
  const followUpReview = okJson(f2Follow.root, ['certify', 'run', '--goal', f2Follow.goalId], { now: '2026-11-25T10:18:00.000Z' });
  assert.equal(followUpReview.verdict, 'PASS');
  assert.deepEqual(f2Follow.calls().at(-1).finding_ids, []);

  // Part C: Previously carried review finding deferred post-budget to pending (no active catalog behavior) preserves adjudication and avoids adjudication_incomplete
  const f3 = setupGoalFixture({ risk: 'lightweight' });
  const tempId = okJson(f3.root, ['behavior', 'capture', '--statement', 'Temporary rule retired outside goal.', '--applies-to', 'other.mjs']).behavior_id;
  const f3Initial = okJson(f3.root, ['certify', 'run', '--goal', f3.goalId], {
    now: '2026-11-25T10:01:00.000Z',
    env: { EMIT_FINDING: '1', FINDING_CHECK: f3.goalId, FINDING_TARGET: f3.goalId, FINDING_SUMMARY: 'Pre-budget finding to carry then retire target' },
  });
  const f3FindingId = f3Initial.finding_ids[0];
  okJson(f3.root, ['finding', 'carry', '--goal', f3.goalId, '--node', f3FindingId, '--to-behavior', tempId, '--reason', 'Initially carried to temporary behavior'], { now: '2026-11-25T10:01:30.000Z' });
  okJson(f3.root, ['behavior', 'remove', '--behavior', tempId, '--reason', 'Retired outside this goal cleanly', '--approved-by', 'Rodney Willis'], { now: '2026-11-25T10:01:45.000Z' });
  for (let i = 0; i < 2; i += 1) {
    const preFail = okJson(f3.root, ['certify', 'run', '--goal', f3.goalId], {
      now: `2026-11-25T10:0${i + 2}:00.000Z`,
      env: { EMIT_FAIL: '1', FINDING_TARGET: f3.goalId },
    });
    assert.equal(preFail.verdict, 'FAIL');
  }
  const f3Deferred = okJson(f3.root, ['certify', 'run', '--goal', f3.goalId], {
    now: '2026-11-25T10:04:00.000Z',
    env: { EMIT_FAIL: '1', FINDING_TARGET: f3.goalId },
  });
  assert.equal(f3Deferred.verdict, 'PASS', JSON.stringify(f3Deferred));
  assert.equal(f3Deferred.post_budget_filed_defects?.[0]?.disposition, 'deferred');
  const f3Node = f3.goalGraph().nodes.find((n) => n.id === f3FindingId);
  assert.equal(f3Node.status, 'pending');
  assert.equal(f3Node.attributes.post_budget_routed, true);
  assert.equal(f3Node.attributes.carried_to, undefined);
  assert.equal(f3Node.attributes.carried_at, undefined);
  assert.equal(f3Node.attributes.carry_reason, undefined);
  assert.equal(minorFindingDisposition(f3Node).includes('filed against'), false);
  assert.ok(f3Node.attributes.adjudication, 'deferred review finding must keep non-null adjudication');

  f3.git('add', '-A');
  f3.git('commit', '-qm', 'after deferred carried finding');
  okJson(f3.root, [
    'evidence', 'record', '--goal', f3.goalId, '--subject', f3.goalId,
    '--kind', 'certification', '--verdict', 'pass', '--basis', 'verified',
    '--producer', 'coder', '--certifier', 'models.json#certifier',
    '--transcript-fingerprint', f3Deferred.transcript_fingerprint,
    '--summary', 'Certified after deferred carried finding without review_stale',
  ], { now: '2026-11-25T10:05:00.000Z' });
  // Follow-up review after criterion amendment must NOT deadlock with adjudication_incomplete
  okJson(f3.root, ['goal', 'amend', '--goal', f3.goalId, '--amend-success', 'SC-0001=Amended SC-0001 after deferred review finding', '--approved-by', 'Rodney Willis'], { now: '2026-11-25T10:06:00.000Z' });
  okJson(f3.root, ['evidence', 'record', '--goal', f3.goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Amended SC-0001 verified'], { now: '2026-11-25T10:07:00.000Z' });
  const f3Follow = okJson(f3.root, ['certify', 'run', '--goal', f3.goalId], { now: '2026-11-25T10:08:00.000Z' });
  assert.equal(f3Follow.verdict, 'PASS');
  assert.deepEqual(f3.calls().at(-1).finding_ids, []);
  f3.git('add', '-A');
  f3.git('commit', '-qm', 'after f3 follow-up pass');
  okJson(f3.root, [
    'evidence', 'record', '--goal', f3.goalId, '--subject', f3.goalId,
    '--kind', 'certification', '--verdict', 'pass', '--basis', 'verified',
    '--producer', 'coder', '--certifier', 'models.json#certifier',
    '--transcript-fingerprint', f3Follow.transcript_fingerprint,
    '--summary', 'Certified follow-up review cleanly',
  ], { now: '2026-11-25T10:09:00.000Z' });
  const closedF3 = okJson(f3.root, ['goal', 'close', '--goal', f3.goalId], { now: '2026-11-25T10:10:00.000Z' });
  assert.equal(closedF3.ok, true);
  const valF3 = spawnSync(
    process.execPath,
    [validator, '--process-root', processRoot, '--workspace', f3.root, '--ci', '--all', '--allow-empty'],
    { encoding: 'utf8' },
  );
  assert.equal(valF3.status, 0, `${valF3.stdout}\n${valF3.stderr}`);
});

// verifies: B-ea2306b3
test('post-budget disputed-ignore deferral and finalization preserve post_budget_filed_defects (FIND-0007)', () => {
  const f = setupGoalFixture({ risk: 'lightweight' });
  spendBudget(f, 2);
  const reviewWithIgnoreCandidate = okJson(f.root, ['certify', 'run', '--goal', f.goalId], {
    now: '2026-11-25T10:04:00.000Z',
    env: { EMIT_FINDING: '1' },
  });
  const findingId = reviewWithIgnoreCandidate.finding_ids.at(-1);
  okJson(f.root, ['finding', 'ignore', '--goal', f.goalId, '--node', findingId, '--rationale', 'Post-budget ignore alongside routable defect', '--evidence', 'node product.test.mjs'], { now: '2026-11-25T10:05:00.000Z' });
  const deferredWithRoute = okJson(f.root, ['certify', 'run', '--goal', f.goalId], {
    now: '2026-11-25T10:06:00.000Z',
    env: {
      IGNORE_REJECTED_ID: findingId,
      SECOND_FINDING: '1',
      SECOND_FINDING_CHECK: f.goalId,
      SECOND_FINDING_TARGET: f.goalId,
      SECOND_FINDING_SUMMARY: `Disputed-round post-budget defect on ${f.unansweredId}`,
    },
  });
  assert.equal(deferredWithRoute.verdict, null);
  assert.deepEqual(deferredWithRoute.disputed, [findingId]);
  assert.equal(deferredWithRoute.post_budget_filed_defects?.length, 1);
  assert.deepEqual(deferredWithRoute.post_budget_filed_defects[0].filed_behavior_ids, [f.unansweredId]);
  assert.ok(f.readBehavior(f.unansweredId).defect);

  const decId = deferredWithRoute.decision_ids[0];
  okJson(f.root, ['decide', 'answer', '--goal', f.goalId, '--node', decId, '--choice', 'accept the ignore', '--rationale', 'Accept ignore cleanly after post-budget defect carried', '--approved-by', 'Rodney Willis'], { now: '2026-11-25T10:07:00.000Z' });
  const answeredEv = f.goalEvents().findLast((e) => e.type === 'certification.answered');
  assert.equal(answeredEv.payload.verdict, 'PASS');
  assert.equal(answeredEv.payload.post_budget_filed_defects?.length, 1);
  assert.deepEqual(answeredEv.payload.post_budget_filed_defects[0].filed_behavior_ids, [f.unansweredId]);
});

// verifies: B-ea2306b3
test('high-risk 5-round budget threshold, resolved_conflicts answered check, and zero readCatalogBehaviorRecords duplication (FIND-0006, FIND-0008)', () => {
  // Verify readCatalogBehaviorRecords duplicate was removed from certification-report.mjs
  const reportSrc = readFileSync(join(processRoot, 'lib/certification-report.mjs'), 'utf8');
  assert.equal(reportSrc.includes('readCatalogBehaviorRecords'), false);
  assert.equal(reportSrc.includes('retired_by'), false);

  // Verify resolved_conflicts[].resolved_by_goal is treated as goal-answered
  const answered = goalAnsweredBehaviors(null, { goal: { id: 'GOAL-CONFLICT-1' }, graph: { nodes: [] }, events: [] }, [
    { id: 'B-cafe1234', status: 'active', resolved_conflicts: [{ with: 'B-beef5678', resolved_by_goal: 'GOAL-CONFLICT-1' }] },
  ]);
  assert.equal(answered.has('B-cafe1234'), true);

  // Verify high-risk goal keeps failing rounds 1..5 and routes on round 6 (post-budget)
  const fHigh = setupGoalFixture({ risk: 'high' });
  spendBudget(fHigh, 5);
  assert.equal(fHigh.readBehavior(fHigh.unansweredId).defect, undefined);
  const round6 = okJson(fHigh.root, ['certify', 'run', '--goal', fHigh.goalId], {
    now: '2026-11-25T10:20:00.000Z',
    env: {
      EMIT_FINDING: '1',
      FINDING_CHECK: fHigh.goalId,
      FINDING_TARGET: fHigh.goalId,
      FINDING_SUMMARY: `High-tier post-budget finding on ${fHigh.unansweredId}`,
    },
  });
  assert.equal(round6.verdict, 'PASS');
  assert.deepEqual(round6.post_budget_filed_defects?.[0]?.filed_behavior_ids, [fHigh.unansweredId]);
  const node = fHigh.goalGraph().nodes.find((n) => n.id === round6.post_budget_filed_defects[0].finding_id);
  assert.equal(node.attributes.behavior_id, undefined);
});

// verifies: B-ea2306b3
test('closed-goal next, nested work supersession, and single-pass unreadable_goals stay consistent for post-budget routed findings (FIND-0005, FIND-0009)', () => {
  // 1. Closed goal with post_budget_routed review_id finding stays terminal in gdd next after behavior amend --resolves-defect and follow-up certify
  const fClosed = setupGoalFixture({ risk: 'lightweight' });
  spendBudget(fClosed, 2, {
    FINDING_CHECK: fClosed.goalId,
    FINDING_TARGET: fClosed.goalId,
    FINDING_SUMMARY: `Pre-budget finding carried to ${fClosed.unansweredId}`,
  });
  const round3 = okJson(fClosed.root, ['certify', 'run', '--goal', fClosed.goalId], {
    now: '2026-11-25T10:10:00.000Z',
    env: { EMIT_FAIL: '1', FINDING_TARGET: fClosed.goalId },
  });
  assert.equal(round3.verdict, 'PASS');
  fClosed.git('add', '-A');
  fClosed.git('commit', '-qm', 'ready to close with carried finding');
  okJson(fClosed.root, [
    'evidence', 'record', '--goal', fClosed.goalId, '--subject', fClosed.goalId,
    '--kind', 'certification', '--verdict', 'pass', '--basis', 'verified',
    '--producer', 'coder', '--certifier', 'models.json#certifier',
    '--transcript-fingerprint', round3.transcript_fingerprint,
    '--summary', 'Certified prior to close',
  ], { now: '2026-11-25T10:11:00.000Z' });
  okJson(fClosed.root, ['goal', 'close', '--goal', fClosed.goalId], { now: '2026-11-25T10:12:00.000Z' });

  // Later resolution of the carried defect changes FIND-0001 adjudication to carried_resolved, and follow-up certify omits it
  okJson(fClosed.root, ['behavior', 'amend', '--behavior', fClosed.unansweredId, '--statement', 'Unrelated catalog rule repaired cleanly.', '--resolves-defect', '--approved-by', 'Rodney Willis'], { now: '2026-11-25T10:13:00.000Z' });
  const nextAfterAmend = okJson(fClosed.root, ['next', '--goal', fClosed.goalId], { now: '2026-11-25T10:14:00.000Z' });
  assert.ok(['accept_goal', 'land_goal'].includes(nextAfterAmend.action), JSON.stringify(nextAfterAmend));
  assert.equal(nextAfterAmend.reason.includes('independent review required'), false, nextAfterAmend.reason);

  okJson(fClosed.root, ['goal', 'amend', '--goal', fClosed.goalId, '--amend-success', 'SC-0001=Closed goal follow-up check', '--approved-by', 'Rodney Willis'], { now: '2026-11-25T10:15:00.000Z' });
  okJson(fClosed.root, ['evidence', 'record', '--goal', fClosed.goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Follow-up check verified'], { now: '2026-11-25T10:16:00.000Z' });
  const followCert = okJson(fClosed.root, ['certify', 'run', '--goal', fClosed.goalId], { now: '2026-11-25T10:17:00.000Z' });
  assert.equal(followCert.verdict, 'PASS');
  fClosed.git('add', '-A');
  fClosed.git('commit', '-qm', 'after follow-up certify on closed goal');
  okJson(fClosed.root, [
    'evidence', 'record', '--goal', fClosed.goalId, '--subject', fClosed.goalId,
    '--kind', 'certification', '--verdict', 'pass', '--basis', 'verified',
    '--producer', 'coder', '--certifier', 'models.json#certifier',
    '--transcript-fingerprint', followCert.transcript_fingerprint,
    '--summary', 'Follow-up certification recorded',
  ], { now: '2026-11-25T10:18:00.000Z' });
  const nextAfterFollow = okJson(fClosed.root, ['next', '--goal', fClosed.goalId], { now: '2026-11-25T10:19:00.000Z' });
  assert.ok(['accept_goal', 'land_goal', 'close_goal'].includes(nextAfterFollow.action), JSON.stringify(nextAfterFollow));
  assert.equal(nextAfterFollow.reason.includes('independent review required'), false, nextAfterFollow.reason);

  // 2. Nested work review that routed FIND-0002 post-budget is cleanly superseded by goal-level certify omitting FIND-0002
  const fNested = setupGoalFixture({ risk: 'lightweight' });
  const workReview = okJson(fNested.root, ['certify', 'run', '--goal', fNested.goalId, '--work', fNested.workId], {
    now: '2026-11-25T10:01:00.000Z',
    env: { EMIT_FINDING: '1' },
  });
  okJson(fNested.root, ['finding', 'resolve', '--goal', fNested.goalId, '--node', workReview.finding_ids[0], '--resolution', 'Resolved work defect', '--evidence', 'node product.test.mjs'], { now: '2026-11-25T10:02:00.000Z' });
  for (let i = 0; i < 2; i += 1) {
    const workFail = okJson(fNested.root, ['certify', 'run', '--goal', fNested.goalId, '--work', fNested.workId], {
      now: `2026-11-25T10:0${i + 3}:00.000Z`,
      env: { EMIT_FAIL: '1' },
    });
    assert.equal(workFail.verdict, 'FAIL');
  }
  const workMixed = okJson(fNested.root, ['certify', 'run', '--goal', fNested.goalId, '--work', fNested.workId], {
    now: '2026-11-25T10:05:00.000Z',
    env: {
      EMIT_FAIL: '1',
      SECOND_FINDING: '1',
      SECOND_FINDING_CHECK: fNested.goalId,
      SECOND_FINDING_TARGET: fNested.goalId,
      SECOND_FINDING_SUMMARY: `Work review post-budget defect on ${fNested.unansweredId}`,
    },
  });
  assert.equal(workMixed.verdict, 'FAIL');
  assert.equal(workMixed.post_budget_filed_defects?.[0]?.finding_id, 'FIND-0002');
  // First goal-level pass enters review (unsettled nested work review blocks single-pass); second enters certify, excludes routed FIND-0002, assesses FIND-0001, and supersedes workMixed cleanly
  const goalReview = okJson(fNested.root, ['certify', 'run', '--goal', fNested.goalId], { now: '2026-11-25T10:06:00.000Z' });
  assert.equal(goalReview.verdict, null);
  const goalPass = okJson(fNested.root, ['certify', 'run', '--goal', fNested.goalId], { now: '2026-11-25T10:06:30.000Z' });
  assert.equal(goalPass.verdict, 'PASS');
  assert.deepEqual(fNested.calls().at(-1).finding_ids, ['FIND-0001']);
  fNested.git('add', '-A');
  fNested.git('commit', '-qm', 'goal supersedes nested work review cleanly');
  okJson(fNested.root, [
    'evidence', 'record', '--goal', fNested.goalId, '--subject', fNested.goalId,
    '--kind', 'certification', '--verdict', 'pass', '--basis', 'verified',
    '--producer', 'coder', '--certifier', 'models.json#certifier',
    '--transcript-fingerprint', goalPass.transcript_fingerprint,
    '--summary', 'Goal certification superseded work review cleanly',
  ], { now: '2026-11-25T10:07:00.000Z' });
  const closedNested = okJson(fNested.root, ['goal', 'close', '--goal', fNested.goalId], { now: '2026-11-25T10:08:00.000Z' });
  assert.equal(closedNested.ok, true);
  const valNested = spawnSync(
    process.execPath,
    [validator, '--process-root', processRoot, '--workspace', fNested.root, '--ci', '--all', '--allow-empty'],
    { encoding: 'utf8' },
  );
  assert.equal(valNested.status, 0, `${valNested.stdout}\n${valNested.stderr}`);

  // 3. Single-pass post-budget .defect filing forwards unreadable_goals warnings from rewriteAffectedGoalDocuments
  const fSingle = setupGoalFixture({ risk: 'lightweight' });
  spendBudget(fSingle, 2);
  const settledSingle = okJson(fSingle.root, ['certify', 'run', '--goal', fSingle.goalId], { now: '2026-11-25T10:10:00.000Z' });
  assert.equal(settledSingle.verdict, 'PASS');
  okJson(fSingle.root, ['goal', 'amend', '--goal', fSingle.goalId, '--amend-success', 'SC-0001=Amended for single-pass unreadable warning', '--approved-by', 'Rodney Willis'], { now: '2026-11-25T10:11:00.000Z' });
  okJson(fSingle.root, ['evidence', 'record', '--goal', fSingle.goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Amended SC-0001 checked'], { now: '2026-11-25T10:12:00.000Z' });
  const brokenDir = join(fSingle.root, '.gdd/goals/GOAL-2026-11-broken');
  mkdirSync(brokenDir, { recursive: true });
  writeFileSync(join(brokenDir, 'goal.json'), '{not valid json', 'utf8');
  writeFileSync(join(brokenDir, 'graph.json'), '{}', 'utf8');
  const singleWarn = okJson(fSingle.root, ['certify', 'run', '--goal', fSingle.goalId], {
    now: '2026-11-25T10:13:00.000Z',
    env: {
      EMIT_FINDING: '1',
      FINDING_CHECK: fSingle.goalId,
      FINDING_TARGET: fSingle.goalId,
      FINDING_SUMMARY: `Single-pass post-budget defect on ${fSingle.unansweredId}`,
    },
  });
  assert.equal(singleWarn.verdict, 'PASS');
  assert.equal(singleWarn.single_pass, true);
  assert.ok(singleWarn.unreadable_goals?.some((row) => row.goal_id === 'GOAL-2026-11-broken'), JSON.stringify(singleWarn));
});
