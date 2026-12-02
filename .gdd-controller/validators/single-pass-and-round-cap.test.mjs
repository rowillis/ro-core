// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { RESERVED_TRIGGERS } from '../lib/transitions.mjs';
import { fixtureControllerArgs } from './session-fixture.mjs';

const processRoot = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const controller = join(processRoot, 'gdd.mjs');
const reporter = new URL('../lib/node-test-reporter.mjs', import.meta.url).href;
const NOW = '2026-11-22T12:00:00.000Z';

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

function writeFramedReviewer(root) {
  const scriptPath = join(root, 'reviewer.mjs');
  const callsPath = join(fixtureDir('gdd-calls-'), 'reviewer-calls.log');
  writeFileSync(callsPath, '', 'utf8');
  const evidence = {
    kind: 'command',
    reference: 'node product.test.mjs',
    input_origin: 'Normal product input',
    expected: 'All checks succeed',
    observed: 'All checks succeeded',
  };
  const source = `
import { appendFileSync, readFileSync } from 'node:fs';
const briefPath = process.argv[2];
const brief = readFileSync(briefPath, 'utf8');
const request = JSON.parse(brief.split('Report request:\\n')[1].split('\\n')[0]);
const impactTarget = (brief.split('Impact targets: ')[1] || '').split(/[.,\\n]/)[0].trim() || request.subject_id;
appendFileSync(${JSON.stringify(callsPath)}, JSON.stringify({ phase: request.phase, subject_id: request.subject_id, round: process.env.GDD_CERTIFY_ROUND }) + '\\n');
if (process.env.UNREADABLE_REPORT === '1') {
  console.log('Reviewer output was truncated without a frame');
  process.exit(0);
}
const coverageResult = process.env.COVERAGE_RESULT || 'met';
const findingKey = 'f1';
const emitFinding = process.env.EMIT_FINDING === '1';
const emitFail = process.env.EMIT_FAIL === '1';
const coverage = request.check_ids.map((id) => {
  if (coverageResult !== 'met' && id === request.check_ids[0]) {
    return { check_id: id, result: coverageResult, finding_refs: [], rationale: 'Check could not be marked met', evidence: [] };
  }
  const refs = emitFinding && id === request.check_ids[0] ? [findingKey] : [];
  return {
    check_id: id,
    result: refs.length ? 'findings' : 'met',
    finding_refs: refs,
    rationale: refs.length ? 'Reproduced a product defect during review' : 'Verified the check holds cleanly',
    evidence: [ ${JSON.stringify(evidence)} ],
  };
});
const findings = emitFinding ? [{
  key: findingKey,
  summary: 'Fixture defect discovered on check',
  check_ids: [request.check_ids[0]],
  impact: { target_id: impactTarget, explanation: 'Direct failure on ordinary input' },
  evidence: [ ${JSON.stringify(evidence)} ],
}] : [];
const assessments = request.phase === 'certify' ? request.finding_ids.map((id) => ({
  finding_id: id,
  disposition: process.env.ASSESS_DISPOSITION || (emitFail ? 'still_failing' : 'fixed'),
  reasonable: { status: 'met', rationale: 'Reproduced cleanly', evidence: [${JSON.stringify(evidence)}] },
  impact: { status: 'met', target_id: impactTarget, rationale: 'Affects target outcome', evidence: [${JSON.stringify(evidence)}] },
  rationale: emitFail ? 'Defect remains reproducible after repair' : 'Repair verified',
  evidence: [${JSON.stringify(evidence)}],
})) : [];
const report = {
  protocol: 'gdd-certification/1',
  request_id: request.request_id,
  subject_id: request.subject_id,
  phase: request.phase,
  corrects: request.corrects,
  complete: true,
  coverage,
  findings,
  assessments,
  proposed_verdict: request.phase === 'certify' ? (emitFinding || process.env.ASSESS_DISPOSITION === 'ignore_rejected' ? 'DEFER' : emitFail ? 'FAIL' : 'PASS') : null,
};
if (process.env.AUX_GAP === '1') {
  console.log('\\nGaps routed back\\n- Non-controller verification gap requires a human check\\n');
}
if (process.env.GAP_LINE) {
  console.log('\\nGaps routed back\\n' + process.env.GAP_LINE + '\\n');
}
console.log('GDD_REPORT_BEGIN\\n' + JSON.stringify(report) + '\\nGDD_REPORT_END');
`;
  writeFileSync(scriptPath, source, 'utf8');
  return { scriptPath, callsPath };
}

function setupGoalFixture({ risk = 'lightweight', extraPreserved = false } = {}) {
  const root = fixtureDir('gdd-single-pass-cap-');
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.email=t@example.test', '-c', 'user.name=Tester', ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  okJson(root, ['init']);
  writeFileSync(join(root, 'product.test.mjs'), "import test from 'node:test';\ntest('passes', () => {});\n");
  okJson(root, ['test', 'configure', '--pattern', '*.test.mjs', '--command', `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`, '--results', 'node', '--approved-by', 'Rodney Willis']);
  const { scriptPath, callsPath } = writeFramedReviewer(root);
  okJson(root, ['certify', 'configure', '--reviewer', 'framed-fixture', '--invoke', `node '${scriptPath.replaceAll("'", "'\\''")}' {brief}`, '--approved-by', 'Rodney Willis']);
  let preservedId = null;
  if (extraPreserved) {
    preservedId = okJson(root, ['behavior', 'capture', '--statement', 'Preserved fixture invariant holds.', '--applies-to', 'product.mjs']).behavior_id;
    writeFileSync(join(root, 'product.mjs'), `// governs: ${preservedId}\nexport const ok = true;\n`);
  }
  git('add', '-A');
  git('commit', '-qm', 'base');
  const defectId = okJson(root, ['behavior', 'capture', '--statement', 'Fixture initially fails.', '--defect', 'initial defect']).behavior_id;
  const startArgs = [
    'goal', 'start', '--title', `Slice 2 ${risk} fixture`,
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
  okJson(root, ['work', 'done', '--goal', goalId, '--node', workId, '--satisfies', 'SC-0001', '--claim', 'Implemented fixture work cleanly']);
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
  okJson(root, ['evidence', 'record', '--goal', goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Unit check passed']);
  okJson(root, ['behavior', 'amend', '--behavior', defectId, '--statement', 'Fixture defect repaired cleanly.', '--resolves-defect', '--goal', goalId]);
  const calls = () => readFileSync(callsPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const goalEvents = () => readFileSync(join(root, '.gdd/goals', goalId, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const goalGraph = () => JSON.parse(readFileSync(join(root, '.gdd/goals', goalId, 'graph.json'), 'utf8'));
  const goalState = () => JSON.parse(readFileSync(join(root, '.gdd/goals', goalId, 'goal.json'), 'utf8'));
  return { root, goalId, workId, defectId, preservedId, git, calls, goalEvents, goalGraph, goalState };
}

function seedTwoPhaseFailCapability(f, workId = null) {
  const workFlags = workId ? ['--work', workId] : [];
  const review = okJson(f.root, ['certify', 'run', '--goal', f.goalId, ...workFlags], { env: { EMIT_FINDING: '1' } });
  assert.equal(review.verdict, null);
  assert.equal(review.finding_ids.length, 1);
  okJson(f.root, ['finding', 'resolve', '--goal', f.goalId, '--node', review.finding_ids[0], '--resolution', 'Claimed fix', '--evidence', 'Local run']);
  return review.finding_ids[0];
}

// verifies: B-da0626f8, B-8df4ebe5
test('single-pass clean review promotes to PASS on first invocation, creates a 30-min receipt, and passes evidence + audit', () => {
  const f = setupGoalFixture();
  const res = okJson(f.root, ['certify', 'run', '--goal', f.goalId]);
  assert.equal(res.verdict, 'PASS');
  assert.equal(res.single_pass, true);
  assert.equal(res.phase, 'review');
  assert.equal(res.raw_verdict, 'PASS');
  assert.equal(res.calls ?? f.calls().length, 1);
  assert.equal(f.calls().length, 1);
  const evts = f.goalEvents();
  assert.equal(evts.filter((e) => e.type === 'certification.reviewed').length, 0);
  assert.equal(evts.filter((e) => e.type === 'certification.report-obsolete').length, 0);
  const assessed = evts.filter((e) => e.type === 'certification.assessed');
  assert.equal(assessed.length, 1);
  assert.equal(assessed[0].payload.single_pass, true);
  assert.equal(assessed[0].payload.protocol, 'gdd-certification/1');
  assert.equal(assessed[0].payload.phase, 'review');
  assert.equal(evts.filter((e) => e.type === 'certification.answered').length, 1);
  const receipts = JSON.parse(readFileSync(join(f.root, '.gdd/.certify-receipts.json'), 'utf8'));
  const receipt = receipts[`${f.goalId}:${f.goalId}`];
  assert.equal(receipt.verdict, 'PASS');
  assert.equal(receipt.single_pass, true);
  assert.equal(receipt.raw_verdict, 'PASS');
  assert.equal(Date.parse(receipt.expires_at) - Date.parse(receipt.issued_at), 30 * 60 * 1000);
  okJson(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', f.goalId, '--kind', 'certification', '--verdict', 'pass', '--basis', 'verified', '--producer', 'coder', '--certifier', 'framed-fixture', '--transcript-fingerprint', res.transcript_fingerprint, '--summary', 'Single-pass clean certification']);
  okJson(f.root, ['audit', '--goal', f.goalId]);
});

// verifies: B-da0626f8, B-a1038377
test('single-pass falls back to two-phase for findings, open blockers, or non-controller gaps, while minor prior findings still allow single-pass', () => {
  // 1. Finding emitted in Phase 1 stays two-phase
  {
    const f = setupGoalFixture();
    const res = okJson(f.root, ['certify', 'run', '--goal', f.goalId], { env: { EMIT_FINDING: '1' } });
    assert.equal(res.verdict, null);
    assert.equal(res.single_pass, undefined);
    assert.equal(res.finding_ids.length, 1);
    assert.equal(f.goalEvents().filter((e) => e.type === 'certification.reviewed').length, 1);
    assert.equal(f.goalEvents().filter((e) => e.type === 'certification.answered').length, 0);
  }
  // 2. Open blocking finding on goal forces two-phase even with zero new findings
  {
    const f = setupGoalFixture();
    okJson(f.root, ['finding', 'add', '--goal', f.goalId, '--classification', 'defect', '--summary', 'Open blocking defect', '--why', 'Reproduced blocking failure in fixture product check', '--blocking']);
    const res = okJson(f.root, ['certify', 'run', '--goal', f.goalId]);
    assert.equal(res.verdict, null);
    assert.equal(f.goalEvents().filter((e) => e.type === 'certification.reviewed').length, 1);
  }
  // 3. Non-controller gap forces two-phase (`certification.reviewed`) without single-pass PASS
  {
    const f = setupGoalFixture();
    const res = okJson(f.root, ['certify', 'run', '--goal', f.goalId], { env: { AUX_GAP: '1' } });
    assert.equal(res.verdict, null);
    assert.equal(res.single_pass, undefined);
    assert.equal(f.goalEvents().filter((e) => e.type === 'certification.reviewed').length, 1);
  }
  // 4. Coverage row with non-met result ('unresolved') cannot single-pass promote (incomplete/two-phase)
  {
    const f = setupGoalFixture();
    const res = runJson(f.root, ['certify', 'run', '--goal', f.goalId], { env: { COVERAGE_RESULT: 'unresolved' } });
    assert.equal(res.ok, false);
    assert.equal(f.goalEvents().filter((e) => e.type === 'certification.answered').length, 0);
  }
  // 5. Prior non-blocking minor finding (`attributes.round`, no `review_id`) still allows clean single-pass PASS
  {
    const f = setupGoalFixture();
    const graphPath = join(f.root, '.gdd/goals', f.goalId, 'graph.json');
    const graph = JSON.parse(readFileSync(graphPath, 'utf8'));
    graph.nodes.push({
      id: 'FIND-9901',
      type: 'finding',
      title: 'Minor note from prior round',
      status: 'pending',
      created_at: NOW,
      updated_at: NOW,
      attributes: { classification: 'defect', blocking: false, round: { subject_id: f.goalId, round: 1, transcript_fingerprint: 'sha256:0' } },
    });
    writeFileSync(graphPath, `${JSON.stringify(graph, null, 2)}\n`);
    f.git('add', graphPath);
    f.git('commit', '-qm', 'minor prior finding');
    const res = okJson(f.root, ['certify', 'run', '--goal', f.goalId]);
    assert.equal(res.verdict, 'PASS');
    assert.equal(res.single_pass, true);
  }
});

// verifies: B-27abf4e6, B-ea2306b3
test('3x hard round cap scales per goal risk (2->6, 3->9, 5->15), isolates per subject, and excludes unreadable retries', () => {
  assert.equal(RESERVED_TRIGGERS.includes('round_cap_reached'), false);
  for (const [risk, base, hardCap] of [['lightweight', 2, 6], ['medium', 3, 9], ['high', 5, 15]]) {
    const f = setupGoalFixture({ risk });
    // First spend 5 FAIL rounds on sibling work subject on lightweight to verify subject-level isolation
    if (risk === 'lightweight') {
      seedTwoPhaseFailCapability(f, f.workId);
      for (let w = 0; w < 5; w += 1) {
        assert.equal(okJson(f.root, ['certify', 'run', '--goal', f.goalId, '--work', f.workId], { env: { EMIT_FAIL: '1' } }).verdict, 'FAIL');
      }
    }
    seedTwoPhaseFailCapability(f);
    // Unreadable retries must never count toward the hard cap
    const unreadable = runJson(f.root, ['certify', 'run', '--goal', f.goalId], { env: { UNREADABLE_REPORT: '1' } });
    assert.equal(unreadable.code, 'certification_report_incomplete');
    okJson(f.root, ['certify', 'run', '--goal', f.goalId, '--correct-report', unreadable.details.transcript_fingerprint], { env: { EMIT_FAIL: '1' } });
    // Run remaining (hardCap - 1) FAIL rounds on goal (goal still has full 6 rounds despite 5 work FAILs)
    for (let i = 1; i < hardCap; i += 1) {
      const failRound = okJson(f.root, ['certify', 'run', '--goal', f.goalId], { env: { EMIT_FAIL: '1' } });
      assert.equal(failRound.verdict, 'FAIL');
    }
    const callsBeforeCap = f.calls().length;
    const capped = runJson(f.root, ['certify', 'run', '--goal', f.goalId], { env: { EMIT_FAIL: '1' } });
    assert.equal(capped.ok, false);
    assert.equal(capped.code, 'round_cap_reached', JSON.stringify(capped));
    assert.deepEqual(capped.details, { decision_id: capped.details.decision_id, subject_id: f.goalId, used: hardCap, base, hard_cap: hardCap });
    assert.equal(f.calls().length, callsBeforeCap, 'no reviewer invoked once cap is reached');
    // Retry reuses the same pending cap decision without creating another DEC-*
    const retry = runJson(f.root, ['certify', 'run', '--goal', f.goalId]);
    assert.equal(retry.code, 'round_cap_reached');
    assert.equal(retry.details.decision_id, capped.details.decision_id);
    assert.equal(f.goalGraph().nodes.filter((n) => n.type === 'decision' && n.attributes?.round_cap).length, 1);
    // After granting 1 round on goal, work subject takes its 6th FAIL round then hits its own cap at 6
    if (risk === 'lightweight') {
      okJson(f.root, ['decide', 'answer', '--goal', f.goalId, '--node', capped.details.decision_id, '--choice', 'Continue', '--rounds', '1', '--rationale', 'Resume goal', '--approved-by', 'Rodney Willis']);
      assert.equal(okJson(f.root, ['certify', 'run', '--goal', f.goalId, '--work', f.workId], { env: { EMIT_FAIL: '1' } }).verdict, 'FAIL');
      const workCapped = runJson(f.root, ['certify', 'run', '--goal', f.goalId, '--work', f.workId]);
      assert.equal(workCapped.code, 'round_cap_reached', JSON.stringify(workCapped));
      assert.deepEqual(workCapped.details, { decision_id: workCapped.details.decision_id, subject_id: f.workId, used: 6, base: 2, hard_cap: 6 });
    }
  }
});

// verifies: B-27abf4e6, B-ea2306b3
test('round_cap decision is person-only, refuses propose/resolve, validates --rounds & unrecognized forms (rule 17), and enforces pass_after_budget_required', () => {
  const f = setupGoalFixture({ risk: 'lightweight', extraPreserved: true });
  seedTwoPhaseFailCapability(f);
  for (let i = 0; i < 6; i += 1) {
    assert.equal(okJson(f.root, ['certify', 'run', '--goal', f.goalId], { env: { EMIT_FAIL: '1' } }).verdict, 'FAIL');
  }
  const capped = runJson(f.root, ['certify', 'run', '--goal', f.goalId]);
  assert.equal(capped.code, 'round_cap_reached');
  const decId = capped.details.decision_id;
  const decNode = f.goalGraph().nodes.find((n) => n.id === decId);
  assert.equal(decNode.attributes.routing, 'person');
  assert.equal(decNode.attributes.trigger, 'material_intent_change');
  assert.ok(decNode.attributes.round_cap);
  assert.equal(f.goalState().status, 'awaiting_human');

  // Agent propose and resolve both refuse on round_cap decisions
  const proposed = runJson(f.root, ['decide', 'propose', '--goal', f.goalId, '--node', decId, '--proposal', '{"selected":"Continue"}']);
  assert.equal(proposed.code, 'human_decision_required', JSON.stringify(proposed));
  const resolved = runJson(f.root, ['decide', 'resolve', '--goal', f.goalId, '--node', decId, '--proposal', 'PROP-0001']);
  assert.equal(resolved.code, 'resolution_incomplete', JSON.stringify(resolved));

  // Rule 17: unrecognized / out-of-range --rounds and unrecognized choice refuse cleanly with invalid_value
  for (const badRounds of ['0', '11', '1.5', 'two']) {
    const bad = runJson(f.root, ['decide', 'answer', '--goal', f.goalId, '--node', decId, '--choice', 'Continue', '--rounds', badRounds, '--rationale', 'Invalid budget', '--approved-by', 'Rodney Willis']);
    assert.equal(bad.code, 'invalid_value', `expected invalid_value for --rounds ${badRounds}, got ${JSON.stringify(bad)}`);
  }
  const badChoice = runJson(f.root, ['decide', 'answer', '--goal', f.goalId, '--node', decId, '--choice', 'Unrecognized option', '--rounds', '1', '--rationale', 'Invalid option', '--approved-by', 'Rodney Willis']);
  assert.equal(badChoice.code, 'invalid_choice', JSON.stringify(badChoice));

  // Grant 1 round via Continue, spend it failing, then re-hit cap at 7
  okJson(f.root, ['decide', 'answer', '--goal', f.goalId, '--node', decId, '--choice', 'Continue', '--rounds', '1', '--rationale', 'Grant 1 extra round', '--approved-by', 'Rodney Willis']);
  assert.equal(f.goalState().status, 'active');
  assert.equal(okJson(f.root, ['certify', 'run', '--goal', f.goalId], { env: { EMIT_FAIL: '1' } }).verdict, 'FAIL');
  const cappedAgain = runJson(f.root, ['certify', 'run', '--goal', f.goalId]);
  assert.equal(cappedAgain.code, 'round_cap_reached');
  assert.deepEqual(cappedAgain.details, { decision_id: cappedAgain.details.decision_id, subject_id: f.goalId, used: 7, base: 2, hard_cap: 7 });

  // Answer with "File the remainder as defects" (--amend-success, --defect, --withdraw-preserves, --rounds 2) and check pass_after_budget_required
  const decId2 = cappedAgain.details.decision_id;
  okJson(f.root, [
    'decide', 'answer', '--goal', f.goalId, '--node', decId2,
    '--choice', 'File the remainder as defects', '--rounds', '2',
    '--defect', `${f.preservedId}|Preserved edge case deferred`,
    '--amend-success', `SC-0001=Fixture check SC-0001 holds for normal input, leaving out ${f.preservedId}`,
    '--withdraw-preserves', f.preservedId,
    '--rationale', 'Narrow and file remainder defect', '--approved-by', 'Rodney Willis',
  ]);
  assert.ok(f.goalGraph().nodes.find((n) => n.id === decId2).attributes.defects_filed.some((entry) => (typeof entry === 'string' ? entry : entry.behavior_id) === f.preservedId));
  okJson(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Re-verified amended criterion'], { now: '2026-11-22T12:04:30.000Z' });
  const closeBlocked = runJson(f.root, ['goal', 'close', '--goal', f.goalId], { now: '2026-11-22T12:04:45.000Z' });
  assert.equal(closeBlocked.ok, false);
  assert.ok(['completion_not_satisfied', 'pass_after_budget_required'].includes(closeBlocked.code), JSON.stringify(closeBlocked));
  const passFirst = okJson(f.root, ['certify', 'run', '--goal', f.goalId], { now: '2026-11-22T12:05:00.000Z' });
  const passing = passFirst.verdict ? passFirst : okJson(f.root, ['certify', 'run', '--goal', f.goalId], { now: '2026-11-22T12:05:30.000Z' });
  assert.equal(passing.verdict, 'PASS');
  okJson(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', f.goalId, '--kind', 'certification', '--verdict', 'pass', '--basis', 'verified', '--producer', 'coder', '--certifier', 'framed-fixture', '--transcript-fingerprint', passing.transcript_fingerprint, '--summary', 'Post-amendment PASS'], { now: '2026-11-22T12:06:00.000Z' });
  okJson(f.root, ['goal', 'close', '--goal', f.goalId], { now: '2026-11-22T12:07:00.000Z' });
});

// verifies: B-da0626f8, B-27abf4e6, B-ea2306b3
test('policy, help, and interface docs align on single-pass clean certification and 3x hard cap without dead round_budget_spent', () => {
  const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
  const files = [
    '.gdd-controller/controller/completion-policy.md',
    '.gdd-controller/controller/outcome-preserving-control.md',
    '.gdd-controller/controller/certification-procedure.md',
    '.gdd-controller/lib/help.mjs',
    '.gdd-controller/interfaces/commands/ro-run.md',
  ];
  for (const rel of files) {
    const content = readFileSync(join(repoRoot, rel), 'utf8');
    assert.equal(content.includes('round_budget_spent'), false, `${rel} still mentions dead round_budget_spent`);
    assert.match(content, /round[_-]cap|round_cap_reached|3x|single[- ]pass/i, `${rel} missing updated single-pass / 3x cap contract wording`);
  }
  assert.match(readFileSync(join(repoRoot, '.gdd-controller/controller/completion-policy.md'), 'utf8'), /single[- ]pass/i);
  assert.match(readFileSync(join(repoRoot, '.gdd-controller/controller/completion-policy.md'), 'utf8'), /3x|three times/i);
  assert.match(readFileSync(join(repoRoot, '.gdd-controller/controller/certification-procedure.md'), 'utf8'), /single[- ]pass/i);
  assert.match(readFileSync(join(repoRoot, '.gdd-controller/controller/certification-procedure.md'), 'utf8'), /round_cap_reached/i);
  assert.match(readFileSync(join(repoRoot, '.gdd-controller/interfaces/commands/ro-run.md'), 'utf8'), /single[- ]pass/i);
  assert.match(readFileSync(join(repoRoot, '.gdd-controller/interfaces/commands/ro-run.md'), 'utf8'), /round_cap_reached/i);
  assert.match(readFileSync(join(repoRoot, '.gdd-controller/lib/help.mjs'), 'utf8'), /single[- ]pass/i);
});

// verifies: B-ea2306b3
test('late certification findings discovered past the base risk budget still route through ordinary coder adjudication', () => {
  const f = setupGoalFixture({ risk: 'lightweight' });
  const initFinding = seedTwoPhaseFailCapability(f);
  assert.equal(okJson(f.root, ['certify', 'run', '--goal', f.goalId], { env: { EMIT_FAIL: '1' } }).verdict, 'FAIL');
  assert.equal(okJson(f.root, ['certify', 'run', '--goal', f.goalId], { env: { EMIT_FAIL: '1' } }).verdict, 'FAIL');
  const late = okJson(f.root, ['certify', 'run', '--goal', f.goalId], { env: { EMIT_FINDING: '1' } });
  assert.equal(late.verdict, null);
  assert.equal(late.result, 'adjudication_required');
  assert.ok(late.finding_ids.some((id) => id !== initFinding));
  assert.equal(f.goalEvents().at(-1).type, 'certification.reviewed');
});

// verifies: B-da0626f8, B-a1038377
test('single-pass binds settled prior review findings across amendments so closed goal and work subjects terminate cleanly', () => {
  const recordPassCert = (root, goalId, subject, fp, summary) => okJson(root, [
    'evidence', 'record', '--goal', goalId, '--subject', subject, '--kind', 'certification',
    '--verdict', 'pass', '--basis', 'verified', '--producer', 'coder', '--certifier', 'framed-fixture',
    '--transcript-fingerprint', fp, '--summary', summary,
  ]);
  // 1. Goal subject with settled finding before contract amendment
  {
    const f = setupGoalFixture();
    const f1 = seedTwoPhaseFailCapability(f);
    const pass1 = okJson(f.root, ['certify', 'run', '--goal', f.goalId]);
    assert.equal(pass1.verdict, 'PASS');
    recordPassCert(f.root, f.goalId, f.goalId, pass1.transcript_fingerprint, 'Initial Phase 2 pass');
    okJson(f.root, ['goal', 'amend', '--goal', f.goalId, '--amend-success', 'SC-0001=Amended goal delivery check holds', '--approved-by', 'Rodney Willis']);
    okJson(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Re-verified amended SC-0001']);
    const single = okJson(f.root, ['certify', 'run', '--goal', f.goalId]);
    assert.equal(single.verdict, 'PASS');
    assert.equal(single.single_pass, true);
    const assessed = f.goalEvents().findLast((e) => e.type === 'certification.assessed');
    assert.deepEqual(assessed.payload.adjudication_bindings.map((b) => b.id), [f1]);
    recordPassCert(f.root, f.goalId, f.goalId, single.transcript_fingerprint, 'Single-pass goal pass after amendment');
    okJson(f.root, ['goal', 'close', '--goal', f.goalId]);
    assert.equal(f.goalState().status, 'satisfied');
    const next = okJson(f.root, ['next', '--goal', f.goalId]);
    assert.equal(String(next.run || '').includes('certify run'), false, JSON.stringify(next));
  }
  // 2. Sibling work subject with settled finding before contract amendment
  {
    const f = setupGoalFixture();
    const wf = seedTwoPhaseFailCapability(f, f.workId);
    const workPass = okJson(f.root, ['certify', 'run', '--goal', f.goalId, '--work', f.workId]);
    assert.equal(workPass.verdict, 'PASS');
    recordPassCert(f.root, f.goalId, f.workId, workPass.transcript_fingerprint, 'Work Phase 2 pass');
    okJson(f.root, ['goal', 'amend', '--goal', f.goalId, '--amend-success', 'SC-0001=Amended work delivery check holds', '--approved-by', 'Rodney Willis']);
    okJson(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Re-verified amended SC-0001']);
    const workSingle = okJson(f.root, ['certify', 'run', '--goal', f.goalId, '--work', f.workId]);
    assert.equal(workSingle.verdict, 'PASS');
    assert.equal(workSingle.single_pass, true);
    const workAssessed = f.goalEvents().findLast((e) => e.type === 'certification.assessed' && e.payload.subject_id === f.workId);
    assert.deepEqual(workAssessed.payload.adjudication_bindings.map((b) => b.id), [wf]);
    recordPassCert(f.root, f.goalId, f.workId, workSingle.transcript_fingerprint, 'Single-pass work pass after amendment');
    const goalSingle = okJson(f.root, ['certify', 'run', '--goal', f.goalId]);
    assert.equal(goalSingle.verdict, 'PASS');
    assert.equal(goalSingle.single_pass, true);
    recordPassCert(f.root, f.goalId, f.goalId, goalSingle.transcript_fingerprint, 'Goal clean single-pass pass');
    okJson(f.root, ['goal', 'close', '--goal', f.goalId]);
    assert.equal(f.goalState().status, 'satisfied');
    const next = okJson(f.root, ['next', '--goal', f.goalId]);
    assert.equal(String(next.run || '').includes('certify run'), false, JSON.stringify(next));
  }
});

// verifies: B-da0626f8, B-a1038377
test('single-pass blocks promotion when a scoped nested work review is unsettled without open findings', () => {
  // 1. Findingless unsettled certification.reviewed on WORK-0001 (from coder: gap)
  {
    const f = setupGoalFixture();
    const wRev = okJson(f.root, ['certify', 'run', '--goal', f.goalId, '--work', f.workId], { env: { GAP_LINE: '- coder: Fix missing boundary check' } });
    assert.equal(wRev.verdict, null);
    assert.deepEqual(wRev.finding_ids, []);
    const goalRes = okJson(f.root, ['certify', 'run', '--goal', f.goalId]);
    assert.equal(goalRes.verdict, null);
    assert.equal(goalRes.single_pass, undefined);
    assert.equal(f.goalEvents().filter((e) => e.type === 'certification.answered').length, 0);
  }
  // 2. Unsettled certification.report-returned (incomplete report) on WORK-0001
  {
    const f = setupGoalFixture();
    const wInc = runJson(f.root, ['certify', 'run', '--goal', f.goalId, '--work', f.workId], { env: { UNREADABLE_REPORT: '1' } });
    assert.equal(wInc.code, 'certification_report_incomplete');
    const goalRes = okJson(f.root, ['certify', 'run', '--goal', f.goalId]);
    assert.equal(goalRes.verdict, null);
    assert.equal(goalRes.single_pass, undefined);
    assert.equal(f.goalEvents().filter((e) => e.type === 'certification.answered').length, 0);
  }
  // 3. Findingless FAIL certification.answered on WORK-0001 (Phase 2 with unresolved coder: gap)
  {
    const f = setupGoalFixture();
    okJson(f.root, ['certify', 'run', '--goal', f.goalId, '--work', f.workId], { env: { GAP_LINE: '- coder: Missing check on edge case' } });
    const wFail = okJson(f.root, ['certify', 'run', '--goal', f.goalId, '--work', f.workId], { env: { GAP_LINE: '- coder: Missing check on edge case' } });
    assert.equal(wFail.verdict, 'FAIL');
    const goalRes = okJson(f.root, ['certify', 'run', '--goal', f.goalId]);
    assert.equal(goalRes.verdict, null);
    assert.equal(goalRes.single_pass, undefined);
    assert.equal(f.goalEvents().filter((e) => e.type === 'certification.answered' && e.payload.subject_id === f.goalId).length, 0);
  }
});

// verifies: B-da0626f8, B-e9f7a55d
test('single-pass falls back to two-phase for an unassessed required_repair and promotes once repaired and assessed', () => {
  const f = setupGoalFixture();
  const rev = okJson(f.root, ['certify', 'run', '--goal', f.goalId], { env: { EMIT_FINDING: '1' } });
  const findingId = rev.finding_ids[0];
  okJson(f.root, ['finding', 'ignore', '--goal', f.goalId, '--node', findingId, '--rationale', 'Coder claims covered', '--evidence', 'Existing test']);
  const deferred = okJson(f.root, ['certify', 'run', '--goal', f.goalId], { env: { ASSESS_DISPOSITION: 'ignore_rejected' } });
  assert.equal(deferred.result, 'awaiting_decision');
  const answered = okJson(f.root, ['decide', 'answer', '--goal', f.goalId, '--node', deferred.decision_ids[0], '--choice', 'require a fix', '--rationale', 'Fix the defect directly', '--approved-by', 'Rodney Willis']);
  const repairWorkId = answered.repair_work_id;
  assert.ok(repairWorkId);
  okJson(f.root, ['work', 'start', '--goal', f.goalId, '--node', repairWorkId]);
  writeFileSync(join(f.root, 'repair.txt'), 'Applied repair\n');
  f.git('add', 'repair.txt');
  f.git('commit', '-qm', 'repair commit');
  okJson(f.root, ['work', 'done', '--goal', f.goalId, '--node', repairWorkId, '--satisfies', 'SC-0001', '--claim', 'Completed required repair', '--changed', 'repair.txt']);
  okJson(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', repairWorkId, '--kind', 'test', '--verdict', 'pass', '--summary', 'Repair regression test passed']);
  // Amend contract while repair is ready but NOT independently assessed yet -> must fall back to two-phase
  okJson(f.root, ['goal', 'amend', '--goal', f.goalId, '--amend-success', 'SC-0001=Open repair two-phase check holds', '--approved-by', 'Rodney Willis']);
  okJson(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Re-verified SC-0001']);
  const openFallback = okJson(f.root, ['certify', 'run', '--goal', f.goalId]);
  assert.equal(openFallback.verdict, null);
  assert.equal(openFallback.single_pass, undefined);
  assert.equal(openFallback.result, 'adjudication_required');
  // Now independently assess the repair in Phase 2 (`fixed`) -> repair becomes assessed === true
  const assessedPass = okJson(f.root, ['certify', 'run', '--goal', f.goalId]);
  assert.equal(assessedPass.verdict, 'PASS');
  okJson(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', f.goalId, '--kind', 'certification', '--verdict', 'pass', '--basis', 'verified', '--producer', 'coder', '--certifier', 'framed-fixture', '--transcript-fingerprint', assessedPass.transcript_fingerprint, '--summary', 'Phase 2 repair assessment']);
  // Subsequent contract amendment after assessed repair promotes cleanly via single-pass
  okJson(f.root, ['goal', 'amend', '--goal', f.goalId, '--amend-success', 'SC-0001=Post-repair amendment check holds', '--approved-by', 'Rodney Willis']);
  okJson(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Re-verified amended SC-0001']);
  const postRepairSingle = okJson(f.root, ['certify', 'run', '--goal', f.goalId]);
  assert.equal(postRepairSingle.verdict, 'PASS');
  assert.equal(postRepairSingle.single_pass, true);
  okJson(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', f.goalId, '--kind', 'certification', '--verdict', 'pass', '--basis', 'verified', '--producer', 'coder', '--certifier', 'framed-fixture', '--transcript-fingerprint', postRepairSingle.transcript_fingerprint, '--summary', 'Single-pass after assessed repair']);
  okJson(f.root, ['goal', 'close', '--goal', f.goalId]);
  assert.equal(f.goalState().status, 'satisfied');
  const next = okJson(f.root, ['next', '--goal', f.goalId]);
  assert.equal(String(next.run || '').includes('certify run'), false, JSON.stringify(next));
});
