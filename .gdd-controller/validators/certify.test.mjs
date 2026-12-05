// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import { withPath } from './fakegit-fixture.mjs';
import { fixtureControllerArgs } from './session-fixture.mjs';
import { finishFixtureReview, reportInvocation } from './certification-fixture.mjs';
import { gatesAtHeadWithRefs } from '../commands/_runtime.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const processRoot = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '');
const controller = join(processRoot, 'gdd.mjs');
const reporter = new URL('../lib/node-test-reporter.mjs', import.meta.url).href;

function makeWorkspace(t, { processSource = false, failing = false, sweep = false, registry = false } = {}) {
  const root = fixtureDir('gdd-certify-s1-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.GDD_GATES_RUNNING;
  delete env.GDD_CERTIFICATION_CONFIG;
  const mergeEnv = (extraEnv = {}) => {
    const merged = { ...env, ...extraEnv };
    return Object.hasOwn(extraEnv, 'PATH') ? withPath(merged, extraEnv.PATH) : merged;
  };
  const run = (args, extraEnv = {}, customProcessRoot = null) => {
    const procArgs = customProcessRoot ? ['--process-root', customProcessRoot] : [];
    const r = spawnSync(
      process.execPath,
      fixtureControllerArgs([controller, '--workspace', root, ...procArgs, ...args, '--json']),
      { encoding: 'utf8', env: mergeEnv(extraEnv), maxBuffer: 20 * 1024 * 1024 },
    );
    assert.ok(r.stdout, r.stderr);
    return JSON.parse(r.stdout);
  };
  const runText = (args, extraEnv = {}, customProcessRoot = null) => {
    const procArgs = customProcessRoot ? ['--process-root', customProcessRoot] : [];
    const r = spawnSync(
      process.execPath,
      fixtureControllerArgs([controller, '--workspace', root, ...procArgs, ...args]),
      { encoding: 'utf8', env: mergeEnv(extraEnv), maxBuffer: 20 * 1024 * 1024 },
    );
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return r.stdout;
  };
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.email', 'fixture@example.test');
  git('config', 'user.name', 'Fixture');
  assert.equal(run(['init']).ok, true);
  if (processSource) {
    writeFileSync(join(root, '.gdd-source.json'), JSON.stringify({ process_source: '.gdd-controller' }));
  }
  if (sweep) {
    const b1 = run(['behavior', 'capture', '--statement', 'Fixture rule one holds.', '--applies-to', 'product.mjs']).behavior_id;
    const b2 = run(['behavior', 'capture', '--statement', 'Fixture rule two holds.', '--applies-to', 'product.mjs']).behavior_id;
    writeFileSync(join(root, 'product.mjs'), `// governs: ${b1}, ${b2}\nexport function rule() { return true; }\n`);
  }
  writeFileSync(
    join(root, 'product.test.mjs'),
    `import test from 'node:test';\ntest('product sentinel', () => { ${failing ? "throw Error('broken');" : ''} });\n`,
  );
  assert.equal(run([
    'test', 'configure', '--pattern', '*.test.mjs',
    '--command', registry
      ? `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`
      : `node --test --test-reporter='${reporter}' {files}`,
    '--results', 'node', '--approved-by', 'Fixture',
  ]).ok, true);
  git('add', '-A');
  git('commit', '-qm', 'base');
  let goalId;
  if (registry) {
    const defect = run(['behavior', 'capture', '--statement', 'Fixture behavior needs repair.', '--defect', 'fixture defect']).behavior_id;
    goalId = run([
      'goal', 'start', '--title', 'Registry citations', '--outcome', 'Record references cite brief records cleanly',
      '--success', 'Citations pass on first submission', '--from-defect', defect,
      '--input-form', 'none|Fixture accepts no external inputs',
      '--technical', 'Controller certification fixture without a user-facing outcome',
    ]).goal_id;
    assert.equal(run(['behavior', 'amend', '--behavior', defect, '--statement', 'Fixture behavior repaired.', '--resolves-defect', '--goal', goalId]).ok, true);
  } else {
    goalId = run([
      'goal', 'start', '--title', 'Brief citations', '--outcome', 'Record references cite brief records cleanly',
      '--success', 'Citations pass on first submission', '--legacy-source', 'fixture', '--approved-by', 'Test Approver',
    ]).goal_id;
  }
  git('add', '-A');
  git('commit', '-qm', 'goal');
  return { root, goalId, run, runText, git, env };
}

function makeStubProcessRoot(t, contractScript) {
  const root = fixtureDir('gdd-stub-proc-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['commands', 'controller', 'interfaces', 'lib', 'manifests', 'schemas', 'scripts']) {
    symlinkSync(join(processRoot, dir), join(root, dir), process.platform === 'win32' ? 'junction' : 'dir');
  }
  mkdirSync(join(root, 'validators'), { recursive: true });
  writeFileSync(join(root, 'validators', 'validate.mjs'), 'console.log(JSON.stringify({ passed: true, process: { errors: [] }, behaviors: { errors: [] }, goals: [] }));\n');
  const realGdd = readFileSync(join(processRoot, 'gdd.mjs'), 'utf8');
  const intercept = `
if (process.env.GDD_GATES_RUNNING === '1') {
  const gateArgs = process.argv.slice(2);
  if (gateArgs.includes('surfaces') && gateArgs.includes('check')) {
    console.log(JSON.stringify({ ok: true, drift: [], orphans: [] }));
    process.exit(0);
  }
  if (gateArgs.includes('contract')) {
    ${contractScript}
  }
}
`;
  writeFileSync(join(root, 'gdd.mjs'), realGdd.replace('await main();', `${intercept}\nawait main();`));
  return root;
}

function withClearedGateEnv(fn) {
  const savedNodeTest = process.env.NODE_TEST_CONTEXT;
  const savedGates = process.env.GDD_GATES_RUNNING;
  delete process.env.NODE_TEST_CONTEXT;
  delete process.env.GDD_GATES_RUNNING;
  try {
    return fn();
  } finally {
    if (savedNodeTest !== undefined) process.env.NODE_TEST_CONTEXT = savedNodeTest;
    if (savedGates !== undefined) process.env.GDD_GATES_RUNNING = savedGates;
  }
}

// verifies: B-da0626f8, B-454f139c
test('certify run accepts controller-supplied brief record references on first submission and refuses unbriefed ones', (t) => {
  const f = makeWorkspace(t);
  assert.equal(f.run(['evidence', 'record', '--goal', f.goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Unit check passed']).ok, true);
  const revDir = fixtureDir('gdd-certify-rev-');
  t.after(() => rmSync(revDir, { recursive: true, force: true }));
  const briefPath = join(revDir, 'captured-brief.md');
  const reviewer = join(revDir, 'reviewer.mjs');
  writeFileSync(reviewer, `
import { readFileSync, writeFileSync } from 'node:fs';
const brief = readFileSync(process.argv[2], 'utf8');
writeFileSync(${JSON.stringify(briefPath)}, brief);
const lines = brief.split('\\n');
const req = JSON.parse(lines[lines.indexOf('Report request:') + 1]);
const skeleton = JSON.parse(brief.split('Report skeleton (')[1].split('\\n')[1]);
const ref = process.env.CITE_REF === 'BRIEF_RUN'
  ? (brief.match(/^tests: (RUN-[^;]+);/m) || [])[1]
  : process.env.CITE_REF;
const ev = { kind: 'record', reference: ref, input_origin: 'Normal controller brief', expected: 'Allowed brief record', observed: 'Observed in brief' };
const report = {
  protocol: req.protocol, request_id: req.request_id, subject_id: req.subject_id,
  phase: req.phase, corrects: req.corrects, complete: true,
  coverage: req.check_ids.map((check_id) => ({ check_id, result: 'met', finding_refs: [], rationale: 'Checked brief record', evidence: [ev] })),
  findings: [], assessments: [], proposed_verdict: null,
};
if (skeleton.closed.record_references.length === 0) process.exit(2);
console.log('GDD_REPORT_BEGIN\\n' + JSON.stringify(report) + '\\nGDD_REPORT_END');
`);
  assert.equal(f.run([
    'certify', 'configure', '--reviewer', 'fixture',
    '--invoke', `'${process.execPath}' '${reviewer}' {brief}`,
    '--approved-by', 'Fixture',
  ]).ok, true);
  f.git('add', '-A');
  f.git('commit', '-qm', 'reviewer configured');

  // Valid citations: "Gates at HEAD", EVD-0001, and the brief's RUN-* ID.
  for (const cite of ['Gates at HEAD', 'EVD-0001', 'BRIEF_RUN']) {
    const res = f.run(['certify', 'run', '--goal', f.goalId], { CITE_REF: cite });
    assert.equal(res.ok, true, `${cite}: ${JSON.stringify(res)}`);
    assert.equal(res.verdict, 'PASS', JSON.stringify(res));
    assert.equal(res.single_pass, true);
  }
  const captured = readFileSync(briefPath, 'utf8');
  assert.match(captured, /closed\.record_references/);
  const req = JSON.parse(captured.split('Report request:\n')[1].split('\n')[0]);
  const skeleton = JSON.parse(captured.split('Report skeleton (')[1].split('\n')[1]);
  assert.deepEqual(req.evidence_ids, skeleton.closed.evidence_ids);
  assert.deepEqual(req.record_references, skeleton.closed.record_references);
  assert.ok(req.record_references.includes('Gates at HEAD'));
  assert.ok(req.record_references.includes('EVD-0001'));
  assert.ok(req.record_references.some((id) => id.startsWith('RUN-')));

  // Invalid citations: empty string, unbriefed EVD/RUN/EVT, or registry.json on a non-registry goal.
  for (const badCite of ['', 'EVD-9999', 'RUN-20261128T999999Z-deadbeef', 'EVT-999999', `.gdd/goals/${f.goalId}/registry.json`]) {
    const refused = f.run(['certify', 'run', '--goal', f.goalId], { CITE_REF: badCite });
    assert.equal(refused.ok, false, JSON.stringify(badCite));
    assert.equal(refused.code, 'certification_report_invalid', `${badCite}: ${JSON.stringify(refused)}`);
    assert.ok(refused.details.problems.some((p) => p.code === 'unknown_reference'), `${badCite}: ${JSON.stringify(refused.details.problems)}`);
    // Resolve pending correction cleanly by dropping back to clean state via valid correction.
    const fixed = f.run(['certify', 'run', '--goal', f.goalId, '--correct-report', refused.details.transcript_fingerprint], { CITE_REF: 'Gates at HEAD' });
    assert.equal(fixed.ok, true, JSON.stringify(fixed));
  }
});

// verifies: B-da0626f8, B-926a444f, B-454f139c
test('registry goal brief includes registry.json in record_references only when available and accepts citing it', (t) => {
  const f = makeWorkspace(t, { registry: true });
  const unavailable = gatesAtHeadWithRefs({ workspace: f.root, processRoot, dryRun: false, intent: 'test' }, f.goalId);
  assert.equal(unavailable.refs.registryPath, null);
  assert.equal(f.run(['test', 'registry', 'init', '--goal', f.goalId, '--test', 'product.test.mjs::product sentinel']).ok, true);
  f.git('add', '-A');
  f.git('commit', '-qm', 'registry init');
  assert.equal(f.run(['test', 'run', '--goal', f.goalId]).ok, true);
  assert.equal(f.run(['evidence', 'record', '--goal', f.goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Unit check passed']).ok, true);

  const reviewer = join(fixtureDir('gdd-certify-reg-rev-'), 'reviewer.mjs');
  t.after(() => rmSync(join(reviewer, '..'), { recursive: true, force: true }));
  const registryRef = `.gdd/goals/${f.goalId}/registry.json`;
  writeFileSync(reviewer, `
import { readFileSync } from 'node:fs';
const brief = readFileSync(process.argv[2], 'utf8');
const lines = brief.split('\\n');
const req = JSON.parse(lines[lines.indexOf('Report request:') + 1]);
const ev = { kind: 'record', reference: ${JSON.stringify(registryRef)}, input_origin: 'Normal controller brief', expected: 'Registry passing', observed: '1 passed' };
const report = {
  protocol: req.protocol, request_id: req.request_id, subject_id: req.subject_id,
  phase: req.phase, corrects: req.corrects, complete: true,
  coverage: req.check_ids.map((check_id) => ({ check_id, result: 'met', finding_refs: [], rationale: 'Registry passed', evidence: [ev] })),
  findings: [], assessments: [], proposed_verdict: null,
};
console.log('GDD_REPORT_BEGIN\\n' + JSON.stringify(report) + '\\nGDD_REPORT_END');
`);
  assert.equal(f.run([
    'certify', 'configure', '--reviewer', 'fixture',
    '--invoke', `'${process.execPath}' '${reviewer}' {brief}`,
    '--approved-by', 'Fixture',
  ]).ok, true);
  f.git('add', '-A');
  f.git('commit', '-qm', 'reviewer');

  const res = f.run(['certify', 'run', '--goal', f.goalId]);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.verdict, 'PASS');
});

// verifies: B-da0626f8, B-59ad13e5, B-454f139c
test('prior non-reused RUN-* from briefReuseLines and round-scoped EVT-* decisions populate record_references accurately', (t) => {
  const f = makeWorkspace(t);
  assert.equal(f.run(['evidence', 'record', '--goal', f.goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Initial evidence']).ok, true);
  // Dirty checkout so brief records RUN-1, then edit an uncommitted file so round 2 records RUN-2 with briefReuseLines naming RUN-1.
  writeFileSync(join(f.root, 'scratch.txt'), 'first\n');
  const firstBrief = f.runText(['certify', 'brief', '--goal', f.goalId]);
  const oldRun = (/^tests: (RUN-[^;]+);/m.exec(firstBrief) || [])[1];
  assert.ok(oldRun, firstBrief);

  // Add an autonomous decision event (goal.amended with payload.decision) to test round-scoped EVT-* allowlist.
  const eventsPath = join(f.root, '.gdd', 'goals', f.goalId, 'events.jsonl');
  const existingEvents = readFileSync(eventsPath, 'utf8').trim().split('\n').map(JSON.parse);
  const decisionEvtId = `EVT-${String(existingEvents.length + 1).padStart(6, '0')}`;
  const decisionEvent = {
    schema_version: '1.0',
    id: decisionEvtId,
    goal_id: f.goalId,
    type: 'goal.amended',
    timestamp: '2026-11-28T23:30:00.000Z',
    actor: 'agent',
    operation_id: 'op-fixture-decision',
    payload: {
      added: [], amended: ['SC-0001'], retired: [],
      decision: {
        action: 'goal amend',
        chose: 'clarify criterion',
        rejected: [{ option: 'leave unchanged', why: 'ambiguous' }],
        reason: 'Matches outcome without changing behavior',
      },
    },
  };
  writeFileSync(eventsPath, `${[...existingEvents, decisionEvent].map((e) => JSON.stringify(e)).join('\n')}\n`);

  const reviewer = join(fixtureDir('gdd-certify-reuse-rev-'), 'reviewer.mjs');
  t.after(() => rmSync(join(reviewer, '..'), { recursive: true, force: true }));
  writeFileSync(reviewer, `
import { readFileSync } from 'node:fs';
const brief = readFileSync(process.argv[2], 'utf8');
const lines = brief.split('\\n');
const req = JSON.parse(lines[lines.indexOf('Report request:') + 1]);
const target = (brief.split('Impact targets: ')[1] || '').split(/[.,\\n]/)[0].trim() || req.subject_id;
const ev = { kind: 'record', reference: process.env.CITE_REF, input_origin: 'Normal controller brief', expected: 'Brief record present', observed: 'Present in brief' };
const extraEv = process.env.CITE_REF2 ? [{ kind: 'record', reference: process.env.CITE_REF2, input_origin: 'Normal controller brief', expected: 'Brief record present', observed: 'Present in brief' }] : [];
const findings = process.env.EMIT_FINDING === '1'
  ? [{ key: 'f1', summary: 'Needs repair', check_ids: [req.check_ids[0]], impact: { target_id: target, explanation: 'Affects promise' }, evidence: [ev] }]
  : [];
const report = {
  protocol: req.protocol, request_id: req.request_id, subject_id: req.subject_id,
  phase: req.phase, corrects: req.corrects, complete: true,
  coverage: req.check_ids.map((check_id, idx) => ({
    check_id,
    result: idx === 0 && findings.length ? 'findings' : 'met',
    finding_refs: idx === 0 && findings.length ? ['f1'] : [],
    rationale: 'Checked controller brief records',
    evidence: idx === 0 ? [ev, ...extraEv] : [ev],
  })),
  findings,
  assessments: req.phase === 'certify' ? req.finding_ids.map((finding_id) => ({
    finding_id, disposition: 'fixed',
    reasonable: { status: 'met', rationale: 'Reproduced cleanly', evidence: [ev] },
    impact: { status: 'met', target_id: target, rationale: 'Resolves criterion', evidence: [ev] },
    rationale: 'Verified repair',
    evidence: [ev],
  })) : [],
  proposed_verdict: req.phase === 'certify' ? 'PASS' : null,
};
console.log('GDD_REPORT_BEGIN\\n' + JSON.stringify(report) + '\\nGDD_REPORT_END');
if (process.env.JUDGE_AMENDMENT === '1') {
  console.log('AMENDMENT ${decisionEvtId}: SERVES — clarifies criterion cleanly');
}
`);
  assert.equal(f.run([
    'certify', 'configure', '--reviewer', 'fixture',
    '--invoke', `'${process.execPath}' '${reviewer}' {brief}`,
    '--approved-by', 'Fixture',
  ]).ok, true);

  // Trigger briefReuseLines by changing scratch.txt and committing it so certify run sees a clean non-.gdd/ working tree.
  writeFileSync(join(f.root, 'scratch.txt'), 'second\n');
  f.git('add', 'scratch.txt');
  f.git('commit', '-qm', 'scratch');
  assert.equal(f.run(['behavior', 'capture', '--goal', f.goalId, '--statement', 'Fixture scratch note is tracked.', '--applies-to', 'scratch.txt', '--file-grain', 'scratch.txt|Plain text fixture scratch']).ok, true);
  // Round 1 cites BOTH oldRun (briefReuseLines) AND decisionEvtId (agentDecisionsToBrief) via single-pass PASS (writing receipt with decisions_briefed: [decisionEvtId]).
  const r1 = f.run(['certify', 'run', '--goal', f.goalId], { CITE_REF: oldRun, CITE_REF2: decisionEvtId, JUDGE_AMENDMENT: '1' });
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(r1.verdict, 'PASS');
  const r1Evt = f.run(['certify', 'run', '--goal', f.goalId], { CITE_REF: decisionEvtId });
  assert.equal(r1Evt.ok, false, 'decisionEvtId was briefed in round 1 and is omitted from round 2 after decisions_briefed recorded');
  assert.equal(r1Evt.code, 'certification_report_invalid', JSON.stringify(r1Evt));
  assert.ok(r1Evt.details.problems.some((p) => p.code === 'unknown_reference'));
  // Citing EVD-0001 in correction succeeds.
  const r2Pass = f.run(['certify', 'run', '--goal', f.goalId, '--correct-report', r1Evt.details.transcript_fingerprint], { CITE_REF: 'EVD-0001' });
  assert.equal(r2Pass.ok, true, JSON.stringify(r2Pass));
  assert.equal(r2Pass.verdict, 'PASS');
});

// verifies: B-da0626f8, B-454f139c
test('request.evidence_ids matches closed.evidence_ids including adjudication evidence not in graph nodes', (t) => {
  const f = makeWorkspace(t);
  const eventsPath = join(f.root, '.gdd', 'goals', f.goalId, 'events.jsonl');
  const graphPath = join(f.root, '.gdd', 'goals', f.goalId, 'graph.json');
  const reviewer = join(fixtureDir('gdd-certify-adj-rev-'), 'reviewer.mjs');
  t.after(() => rmSync(join(reviewer, '..'), { recursive: true, force: true }));
  const seenPath = join(reviewer, '..', 'seen-certify-brief.md');
  writeFileSync(reviewer, `
import { readFileSync, writeFileSync } from 'node:fs';
const brief = readFileSync(process.argv[2], 'utf8');
writeFileSync(${JSON.stringify(seenPath)}, brief);
const lines = brief.split('\\n');
const req = JSON.parse(lines[lines.indexOf('Report request:') + 1]);
const target = (brief.split('Impact targets: ')[1] || '').split(/[.,\\n]/)[0].trim() || req.subject_id;
const ev = { kind: 'record', reference: req.phase === 'certify' ? 'EVT-000099' : 'Gates at HEAD', input_origin: 'Normal brief', expected: 'Present', observed: 'Present' };
const findings = req.phase === 'review' ? [{ key: 'f1', summary: 'Defect', check_ids: [req.check_ids[0]], impact: { target_id: target, explanation: 'Impact' }, evidence: [ev] }] : [];
const report = {
  protocol: req.protocol, request_id: req.request_id, subject_id: req.subject_id,
  phase: req.phase, corrects: req.corrects, complete: true,
  coverage: req.check_ids.map((check_id, idx) => ({
    check_id, result: idx === 0 && findings.length ? 'findings' : 'met',
    finding_refs: idx === 0 && findings.length ? ['f1'] : [], rationale: 'Checked', evidence: [ev],
  })),
  findings,
  assessments: req.phase === 'certify' ? req.finding_ids.map((finding_id) => ({
    finding_id, disposition: 'waived',
    reasonable: { status: 'met', rationale: 'Checked', evidence: [ev] },
    impact: { status: 'met', target_id: target, rationale: 'Checked', evidence: [ev] },
    rationale: 'Waiver checked', evidence: [ev],
  })) : [],
  proposed_verdict: req.phase === 'certify' ? 'PASS' : null,
};
console.log('GDD_REPORT_BEGIN\\n' + JSON.stringify(report) + '\\nGDD_REPORT_END');
`);
  assert.equal(f.run(['certify', 'configure', '--reviewer', 'fixture', '--invoke', `'${process.execPath}' '${reviewer}' {brief}`, '--approved-by', 'Fixture']).ok, true);
  f.git('add', '-A');
  f.git('commit', '-qm', 'reviewer');
  const rev = f.run(['certify', 'run', '--goal', f.goalId]);
  assert.equal(rev.ok, true, JSON.stringify(rev));

  // Adjudicate FIND-0001 as waived referencing EVT-000099 (not an EVD-* graph node).
  const graph = JSON.parse(readFileSync(graphPath, 'utf8'));
  const findNode = graph.nodes.find((n) => n.id === 'FIND-0001');
  findNode.status = 'waived';
  findNode.attributes.adjudication = { disposition: 'waived', rationale: 'Waived via event', evidence: ['EVT-000099'], actor: 'tester', recorded_at: '2026-11-28T23:30:00Z' };
  writeFileSync(graphPath, JSON.stringify(graph, null, 2));
  const evts = readFileSync(eventsPath, 'utf8');
  assert.ok(evts.length > 0);
  const cert = f.run(['certify', 'run', '--goal', f.goalId]);
  assert.equal(cert.ok, true, JSON.stringify(cert));
  assert.equal(cert.verdict, 'PASS');
  const brief = readFileSync(seenPath, 'utf8');
  const req = JSON.parse(brief.split('Report request:\n')[1].split('\n')[0]);
  const skeleton = JSON.parse(brief.split('Report skeleton (')[1].split('\n')[1]);
  assert.deepEqual(req.evidence_ids, skeleton.closed.evidence_ids);
  assert.ok(req.evidence_ids.includes('EVT-000099'));
  assert.ok(req.record_references.includes('EVT-000099'));
});

// verifies: B-59ad13e5, B-9eb0f797
test('Gates at HEAD emits contract freshness across ordinary, sweep, and advisor briefs in process_source and omits it otherwise', (t) => {
  // 1. Non-process_source omits contract: across ordinary, sweep, advisor, and skipped/dry runs.
  const nonPs = makeWorkspace(t, { processSource: false, sweep: true });
  nonPs.run(['work', 'add', '--goal', nonPs.goalId, '--title', 'Sweep work']);
  nonPs.run(['work', 'start', '--goal', nonPs.goalId, '--node', 'WORK-0001']);
  nonPs.run(['certify', 'configure', '--reviewer', 'fixture', '--invoke', 'echo {brief}', '--sweep-batch-chars', '100000', '--approved-by', 'Fixture']);
  const bin = join(nonPs.root, 'fake-bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'codex'), '#!/bin/sh\necho reviewed\n');
  chmodSync(join(bin, 'codex'), 0o755);
  nonPs.run(['models', 'set', '--role', 'advisor', '--rung', 'codex some-model high', '--approved-by', 'Fixture']);
  nonPs.git('add', '-A');
  nonPs.git('commit', '-qm', 'setup');

  const nonPsOrdinary = nonPs.runText(['certify', 'brief', '--goal', nonPs.goalId]);
  const nonPsSweep = nonPs.runText(['certify', 'brief', '--sweep', '--sweep-batch', '1', '--goal', nonPs.goalId, '--work', 'WORK-0001']);
  const nonPsAdv = nonPs.run(['run', '--role', 'advisor', '--goal', nonPs.goalId], { PATH: `${bin}${delimiter}${process.env.PATH}` });
  const nonPsAdvBrief = readFileSync(join(nonPs.root, nonPsAdv.stdout_path, '../brief.md'), 'utf8');
  const nonPsNested = nonPs.runText(['certify', 'brief', '--goal', nonPs.goalId], { GDD_GATES_RUNNING: '1' });
  for (const text of [nonPsOrdinary, nonPsSweep, nonPsAdvBrief, nonPsNested]) {
    assert.doesNotMatch(text, /^contract:/m, text);
  }

  // 2. process_source emits contract: ok / stale / unavailable / not run uniformly across ordinary, sweep, and advisor briefs.
  const ps = makeWorkspace(t, { processSource: true, sweep: true });
  ps.run(['work', 'add', '--goal', ps.goalId, '--title', 'Sweep work']);
  ps.run(['work', 'start', '--goal', ps.goalId, '--node', 'WORK-0001']);
  ps.run(['certify', 'configure', '--reviewer', 'fixture', '--invoke', 'echo {brief}', '--sweep-batch-chars', '100000', '--approved-by', 'Fixture']);
  const psBin = join(ps.root, 'fake-bin');
  mkdirSync(psBin);
  writeFileSync(join(psBin, 'codex'), '#!/bin/sh\necho reviewed\n');
  chmodSync(join(psBin, 'codex'), 0o755);
  ps.run(['models', 'set', '--role', 'advisor', '--rung', 'codex some-model high', '--approved-by', 'Fixture']);
  ps.git('add', '-A');
  ps.git('commit', '-qm', 'setup');

  const okStub = makeStubProcessRoot(t, 'console.log(JSON.stringify({ ok: true, stale: false })); process.exit(0);');
  const staleStub = makeStubProcessRoot(t, 'console.log(JSON.stringify({ ok: true, stale: true })); process.exit(0);');
  const nonBoolStub = makeStubProcessRoot(t, 'console.log(JSON.stringify({ ok: true, stale: "nope" })); process.exit(0);');
  const badJsonStub = makeStubProcessRoot(t, 'console.log("not-json"); process.exit(0);');
  const failStub = makeStubProcessRoot(t, 'console.log(JSON.stringify({ ok: false, stale: false })); process.exit(2);');

  // Skipped / nested / dry-run -> contract: not run
  for (const extraEnv of [{ GDD_GATES_RUNNING: '1' }, { NODE_TEST_CONTEXT: '1' }]) {
    assert.match(ps.runText(['certify', 'brief', '--goal', ps.goalId], extraEnv, okStub), /^contract: not run$/m);
    assert.match(ps.runText(['certify', 'brief', '--sweep', '--sweep-batch', '1', '--goal', ps.goalId, '--work', 'WORK-0001'], extraEnv, okStub), /^contract: not run$/m);
  }
  const dryAdv = ps.run(['run', '--role', 'advisor', '--goal', ps.goalId, '--dry-run'], { PATH: `${psBin}${delimiter}${process.env.PATH}` }, okStub);
  assert.match(dryAdv.command_line, /contract: not run/);

  for (const [stub, expected] of [
    [okStub, /^contract: ok \(stale: false\)$/m],
    [staleStub, /^contract: stale \(stale: true\)$/m],
    [nonBoolStub, /^contract: unavailable \(non-boolean stale\)$/m],
    [badJsonStub, /^contract: unavailable \(invalid JSON, exit 0\)$/m],
    [failStub, /^contract: unavailable \(exit 2\)$/m],
  ]) {
    const ord = ps.runText(['certify', 'brief', '--goal', ps.goalId], {}, stub);
    assert.match(ord, expected, ord);
    const swp = ps.runText(['certify', 'brief', '--sweep', '--sweep-batch', '1', '--goal', ps.goalId, '--work', 'WORK-0001'], {}, stub);
    assert.match(swp, expected, swp);
    const adv = ps.run(['run', '--role', 'advisor', '--goal', ps.goalId], { PATH: `${psBin}${delimiter}${process.env.PATH}` }, stub);
    const advBrief = readFileSync(join(ps.root, adv.stdout_path, '../brief.md'), 'utf8');
    assert.match(advBrief, expected, advBrief);
  }

  // Real processRoot copy: current vs drifted manifests/contract.json.
  const treeCopy = join(fixtureDir('gdd-real-proc-'), '.gdd-controller');
  t.after(() => rmSync(join(treeCopy, '..'), { recursive: true, force: true }));
  cpSync(processRoot, treeCopy, { recursive: true });
  const realOk = withClearedGateEnv(() => gatesAtHeadWithRefs({ workspace: ps.root, processRoot: treeCopy, dryRun: false, intent: 'test' }, ps.goalId));
  assert.ok(realOk.lines.includes('contract: ok (stale: false)'), JSON.stringify(realOk.lines));
  const contractJsonPath = join(treeCopy, 'manifests', 'contract.json');
  const contractJson = JSON.parse(readFileSync(contractJsonPath, 'utf8'));
  contractJson.commands['certify brief'].refusal_codes.push('drifted_by_test');
  writeFileSync(contractJsonPath, JSON.stringify(contractJson));
  const realStale = withClearedGateEnv(() => gatesAtHeadWithRefs({ workspace: ps.root, processRoot: treeCopy, dryRun: false, intent: 'test' }, ps.goalId));
  assert.ok(realStale.lines.includes('contract: stale (stale: true)'), JSON.stringify(realStale.lines));
});

// verifies: B-f0d5f127
test('gates: gap auto-resolution in process_source requires contract: ok (stale: false)', (t) => {
  const okStub = makeStubProcessRoot(t, 'console.log(JSON.stringify({ ok: true, stale: false })); process.exit(0);');
  const staleStub = makeStubProcessRoot(t, 'console.log(JSON.stringify({ ok: true, stale: true })); process.exit(0);');
  const unavailStub = makeStubProcessRoot(t, 'console.log("bad json"); process.exit(0);');

  for (const [label, stub, shouldResolve] of [
    ['ok', okStub, true],
    ['stale', staleStub, false],
    ['unavailable', unavailStub, false],
  ]) {
    const ps = makeWorkspace(t, { processSource: true });
    assert.equal(ps.run(['test', 'configure', '--pattern', '*.test.mjs', '--command', 'sh -c \'node --test --test-reporter=tap "$@"\' sh {files}', '--results', 'tap', '--approved-by', 'Fixture']).ok, true);
    assert.equal(ps.run(['work', 'add', '--goal', ps.goalId, '--title', 'Gap work']).ok, true);
    assert.equal(ps.run(['work', 'start', '--goal', ps.goalId, '--node', 'WORK-0001']).ok, true);
    const gapOutput = 'VERDICT: PASS\nGaps routed back\n- gates: confirm current HEAD gates\n';
    const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
    const invoke = reportInvocation(`printf %s ${quote(gapOutput)}`);
    assert.equal(ps.run(['certify', 'configure', '--reviewer', 'fixture', '--invoke', invoke, '--approved-by', 'Fixture']).ok, true);
    ps.git('add', '-A');
    ps.git('commit', '-qm', 'reviewer');
    const args = ['certify', 'run', '--goal', ps.goalId, '--work', 'WORK-0001'];
    const res = finishFixtureReview(ps.run(args, {}, stub), (a) => ps.run(a, {}, stub), args, ps.root);
    assert.equal(res.ok, true, `${label}: ${JSON.stringify(res)}`);
    const receipt = JSON.parse(readFileSync(join(ps.root, '.gdd/.certify-last.json'), 'utf8'))[`${ps.goalId}:WORK-0001`];
    assert.equal(receipt.gaps.length, 1, label);
    if (shouldResolve) {
      assert.equal(receipt.gaps[0].owner, 'gates', `${label}: ${JSON.stringify(receipt.gaps[0])}`);
      assert.equal(receipt.gaps[0].resolved_by, 'controller', `${label}: ${JSON.stringify(receipt.gaps[0])}`);
      assert.equal(res.verdict, 'PASS', label);
    } else {
      assert.equal(receipt.gaps[0].owner, 'coder', `${label}: ${JSON.stringify(receipt.gaps[0])}`);
      assert.equal(receipt.gaps[0].resolved_by, undefined, label);
      assert.equal(res.verdict, 'FAIL', label);
    }
  }
});
