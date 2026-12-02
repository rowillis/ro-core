// Process designer: Rodney Willis
import './fixture-temp.mjs';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { proposalReportSkeleton, validateProposalAssessment } from '../lib/proposals.mjs';
import { gdd, good, fixture, processRoot, snapshot } from './proposals-fixture.mjs';

function setupProposalWithEvidence({ withEvidence = true } = {}) {
  const f = fixture(true, false, false);
  let evidenceId = null;
  if (withEvidence) {
    evidenceId = good(gdd(f, [
      'evidence', 'record', '--goal', f.goal, '--subject', 'SC-0001',
      '--kind', 'test', '--verdict', 'pass', '--summary', 'Fixture delivery evidence for assessment',
    ])).event.payload.node_id;
    f.payload.evidence_refs = [evidenceId];
    writeFileSync(f.file, JSON.stringify(f.payload));
  }
  good(gdd(f, ['run', '--goal', f.goal, '--role', 'coder']));
  f.proposal = JSON.parse(snapshot(f)).nodes.find(node => node.attributes.protocol === 'gdd-bound-proposal/1').id;
  return { f, evidenceId };
}

function writeAdvisorScript(f, body) {
  const path = join(f.root, '.gdd', 'test-bin', 'claude');
  writeFileSync(path, `#!/usr/bin/env node\n${body}\n`);
  chmodSync(path, 0o755);
}

function baseFramePair({ evidenceRefs = ['EVD-0001'], previous = null } = {}) {
  const refList = evidenceRefs.length ? [evidenceRefs[0]] : [];
  const judgment = { verdict: 'preserved', rationale: 'Checked delivery and mandatory obligations', evidence_refs: refList };
  const effect = { verdict: 'absent', rationale: 'No retained selected consequence', evidence_refs: refList };
  const identity = {
    request_id: 'REQ-2',
    goal_id: 'GOAL-2026-11-fixture',
    decision_id: 'DEC-0001',
    proposal_id: 'PROP-0001',
    proposal_revision: 1,
    proposal_digest: 'sha256:proposal-digest',
    reviewed_fingerprint: 'sha256:reviewed-fingerprint',
  };
  const effects = {
    outcome_scope: effect,
    destructive_irreversible: effect,
    trust_regulated_data: effect,
    breaking: effect,
  };
  const request = {
    ...identity,
    payload: {
      evidence_refs: evidenceRefs,
      amendment: [{ target: 'SC-0001', before: 'Old check', after: 'New check' }],
      effects: Object.fromEntries(Object.keys(effects).map(k => [k, { verdict: 'absent' }])),
    },
    correction: previous,
  };
  const report = {
    protocol: 'gdd-proposal-assessment/1',
    ...identity,
    complete: true,
    delivery: judgment,
    constraints: judgment,
    effects,
    amendments: [{ index: 0, target: 'SC-0001', before: 'Old check', after: 'New check', judgment }],
    ...(previous ? {
      correction: {
        request_id: previous.request.request_id,
        stdout_fingerprint: previous.stdout_fingerprint,
        replacements: [],
      },
    } : {}),
  };
  return { request, report };
}

function frameReport(report) {
  return `GDD_REPORT_BEGIN\n${JSON.stringify(report)}\nGDD_REPORT_END\n`;
}

// verifies: B-5b9c7ead
test('proposal assess prompt places static EVD-only and report.correction guidance before Report skeleton without embedding request data', () => {
  const { f, evidenceId } = setupProposalWithEvidence({ withEvidence: true });
  const promptOut = join(f.root, '.gdd', 'prompt-guidance.txt');
  const result = good(gdd(f, ['proposal', 'assess', '--goal', f.goal, '--proposal', f.proposal], { PROMPT_OUT: promptOut }));
  assert.equal(result.result, 'supported');

  const prompt = readFileSync(promptOut, 'utf8');
  assert.ok(prompt.length < 16000, `Expected prompt length < 16000, got ${prompt.length}`);
  assert.doesNotMatch(prompt, /verify that fingerprint|canonical JSON|SHA-256|request_fingerprint/i);

  const skeletonMarker = 'Report skeleton (';
  const skeletonIndex = prompt.indexOf(skeletonMarker);
  assert.ok(skeletonIndex > 0, 'Report skeleton marker must be present');

  const beforeSkeleton = prompt.slice(0, skeletonIndex);
  assert.match(beforeSkeleton, /Judgment evidence_refs/i);
  assert.match(beforeSkeleton, /EVD-\*/);
  assert.match(beforeSkeleton, /request\.payload\.evidence_refs/);
  assert.match(beforeSkeleton, /closed\.evidence_ids/);
  assert.match(beforeSkeleton, /correction\.replacements\[\*\]\.evidence_refs/);
  assert.match(beforeSkeleton, /at least one EVD-\* ID/i);
  assert.match(beforeSkeleton, /report\.correction/);
  assert.match(beforeSkeleton, /request\.correction is non-null/);
  assert.match(beforeSkeleton, /request\.correction is null/);

  // Static guidance must not embed request-specific identifiers or evidence values.
  assert.equal(beforeSkeleton.includes(f.goal), false);
  assert.equal(beforeSkeleton.includes(f.proposal), false);
  assert.equal(beforeSkeleton.includes(f.decision), false);
  assert.equal(beforeSkeleton.includes(evidenceId), false);

  // Preserves line-adjacent skeleton JSON parsing (proposals.test.mjs:555).
  const skeletonLine = prompt.split(skeletonMarker)[1]?.split('\n')[1];
  assert.ok(skeletonLine, 'Skeleton JSON line must immediately follow Report skeleton header');
  const { closed, report } = JSON.parse(skeletonLine);
  assert.equal(closed.round, 1);
  assert.deepEqual(closed.evidence_ids, [evidenceId]);
  assert.equal(report.proposal_id, f.proposal);
  assert.equal(report.correction, undefined);
});

// verifies: B-c5b2d7dc
test('first-attempt file path or non-EVD ID in judgment evidence_refs retries on the same rung with actionable diagnostic and succeeds', () => {
  for (const [scenario, withEvidence, badRef] of [
    ['file-path', true, '.gdd-controller/lib/proposals.mjs:324'],
    ['non-evd-empty-allowed', false, 'DEC-0001'],
  ]) {
    const { f, evidenceId } = setupProposalWithEvidence({ withEvidence });
    const promptsDir = join(f.root, '.gdd', `prompts-${scenario}`);
    mkdirSync(promptsDir, { recursive: true });
    writeAdvisorScript(f, `
const fs = require('node:fs');
const path = require('node:path');
const p = process.env.GDD_RUN_PROMPT;
const isRetry = p.includes('Your previous report was rejected as unreadable.');
fs.writeFileSync(path.join(${JSON.stringify(promptsDir)}, isRetry ? 'attempt2.txt' : 'attempt1.txt'), p);
const ref = JSON.parse(p.slice(p.lastIndexOf('Request reference: ') + 19).split('\\n')[0]);
const r = JSON.parse(fs.readFileSync(ref.request_file, 'utf8'));
const validRefs = ${withEvidence ? JSON.stringify([evidenceId]) : '[]'};
const j = { verdict: 'preserved', rationale: 'Checked delivery and obligations', evidence_refs: isRetry ? validRefs : [${JSON.stringify(badRef)}] };
const e = { verdict: 'absent', rationale: 'No retained consequence', evidence_refs: validRefs };
const report = {
  protocol: 'gdd-proposal-assessment/1',
  ...Object.fromEntries(['request_id', 'goal_id', 'decision_id', 'proposal_id', 'proposal_revision', 'proposal_digest', 'reviewed_fingerprint'].map(k => [k, r[k]])),
  complete: true,
  delivery: j,
  constraints: j,
  effects: { outcome_scope: e, destructive_irreversible: e, trust_regulated_data: e, breaking: e },
  amendments: (r.payload.amendment || []).map((op, index) => ({ index, target: op.target, before: op.before, after: op.after, judgment: j })),
};
console.log('GDD_REPORT_BEGIN\\n' + JSON.stringify(report) + '\\nGDD_REPORT_END');
`);

    const assessed = good(gdd(f, ['proposal', 'assess', '--goal', f.goal, '--proposal', f.proposal]));
    assert.equal(assessed.result, 'supported', scenario);
    assert.ok(assessed.assessment, scenario);
    assert.equal(assessed.code, null, scenario);
    assert.deepEqual(
      assessed.event.payload.provenance.tried.map(row => row.outcome),
      ['unreadable report; corrected once', 'exited 0'],
      scenario,
    );

    const retryPrompt = readFileSync(join(promptsDir, 'attempt2.txt'), 'utf8');
    const expectedAllowed = withEvidence ? evidenceId : '(empty — use [])';
    const expectedDiagnostic = `Unknown evidence_refs entry ${JSON.stringify(badRef)}: use ONLY EVD-* IDs listed in request.payload.evidence_refs (${expectedAllowed}), never file paths or B-/DEC-/WORK-/FIND- IDs (use [] if none)`;
    assert.ok(retryPrompt.includes(expectedDiagnostic), `Missing diagnostic in retry prompt for ${scenario}:\n${retryPrompt}`);
  }
});

// verifies: B-c5b2d7dc
test('exhausted advisor rung with invalid evidence_refs surfaces exact actionable diagnostics in CLI output and proposal.assessed', () => {
  const { f, evidenceId } = setupProposalWithEvidence({ withEvidence: true });
  writeAdvisorScript(f, `
const fs = require('node:fs');
const p = process.env.GDD_RUN_PROMPT;
const ref = JSON.parse(p.slice(p.lastIndexOf('Request reference: ') + 19).split('\\n')[0]);
const r = JSON.parse(fs.readFileSync(ref.request_file, 'utf8'));
const bad = { verdict: 'preserved', rationale: 'Cited behavior id directly', evidence_refs: ['B-c5b2d7dc'] };
const ok = { verdict: 'preserved', rationale: 'Checked delivery', evidence_refs: ['${evidenceId}'] };
const e = { verdict: 'absent', rationale: 'No retained consequence', evidence_refs: [] };
const report = {
  protocol: 'gdd-proposal-assessment/1',
  ...Object.fromEntries(['request_id', 'goal_id', 'decision_id', 'proposal_id', 'proposal_revision', 'proposal_digest', 'reviewed_fingerprint'].map(k => [k, r[k]])),
  complete: true,
  delivery: ok,
  constraints: bad,
  effects: { outcome_scope: e, destructive_irreversible: e, trust_regulated_data: e, breaking: e },
  amendments: (r.payload.amendment || []).map((op, index) => ({ index, target: op.target, before: op.before, after: op.after, judgment: ok })),
};
console.log('GDD_REPORT_BEGIN\\n' + JSON.stringify(report) + '\\nGDD_REPORT_END');
`);

  const refused = gdd(f, ['proposal', 'assess', '--goal', f.goal, '--proposal', f.proposal]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'no_eligible_assessor');

  const expectedDiagnostic = `Unknown evidence_refs entry "B-c5b2d7dc": use ONLY EVD-* IDs listed in request.payload.evidence_refs (${evidenceId}), never file paths or B-/DEC-/WORK-/FIND- IDs (use [] if none)`;
  const cliDiagnostics = refused.details?.diagnostics || refused.diagnostics || [];
  assert.ok(cliDiagnostics.includes(expectedDiagnostic), `CLI output missing diagnostic: ${JSON.stringify(refused)}`);

  const events = readFileSync(join(f.root, '.gdd/goals', f.goal, 'events.jsonl'), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line));
  const assessedEvent = events.findLast(event => event.type === 'proposal.assessed');
  assert.equal(assessedEvent.payload.code, 'no_eligible_assessor');
  assert.ok(assessedEvent.payload.diagnostics.includes(expectedDiagnostic), JSON.stringify(assessedEvent.payload.diagnostics));
});

// verifies: B-c5b2d7dc
test('validateProposalAssessment splits correction binding and replacement diagnostics into targeted messages', () => {
  const priorReport = baseFramePair({ evidenceRefs: ['EVD-0001'] }).report;
  priorReport.complete = false;
  priorReport.constraints = { verdict: 'unresolved', rationale: '', evidence_refs: [] };
  const previous = {
    request: { request_id: 'REQ-PREV-1' },
    stdout_fingerprint: 'sha256:prev-stdout-fp',
    report: priorReport,
  };

  // 1a. Missing report.correction when previous is non-null
  {
    const { request, report } = baseFramePair({ evidenceRefs: ['EVD-0001'], previous });
    delete report.correction;
    const checked = validateProposalAssessment(processRoot, frameReport(report), request, previous);
    assert.equal(checked.code, 'assessment_invalid');
    assert.deepEqual(checked.diagnostics, [
      'Correction must bind preceding request_id (REQ-PREV-1) and stdout_fingerprint (sha256:prev-stdout-fp)',
    ]);
  }

  // 1b. Mismatched correction request_id / stdout_fingerprint
  {
    const { request, report } = baseFramePair({ evidenceRefs: ['EVD-0001'], previous });
    report.correction.stdout_fingerprint = 'sha256:wrong';
    const checked = validateProposalAssessment(processRoot, frameReport(report), request, previous);
    assert.equal(checked.code, 'assessment_invalid');
    assert.deepEqual(checked.diagnostics, [
      'Correction must bind preceding request_id (REQ-PREV-1) and stdout_fingerprint (sha256:prev-stdout-fp)',
    ]);
  }

  // 2. Duplicate replacement target
  {
    const { request, report } = baseFramePair({ evidenceRefs: ['EVD-0001'], previous });
    report.correction.replacements = [
      { target: 'delivery', rationale: 'First replacement', evidence_refs: ['EVD-0001'] },
      { target: 'delivery', rationale: 'Duplicate replacement', evidence_refs: ['EVD-0001'] },
    ];
    const checked = validateProposalAssessment(processRoot, frameReport(report), request, previous);
    assert.equal(checked.code, 'assessment_invalid');
    assert.deepEqual(checked.diagnostics, ['Duplicate correction.replacements target "delivery"']);
  }

  // 3. Unknown replacement target
  {
    const { request, report } = baseFramePair({ evidenceRefs: ['EVD-0001'], previous });
    report.correction.replacements = [
      { target: 'effects.nonexistent', rationale: 'Unknown key', evidence_refs: ['EVD-0001'] },
    ];
    const checked = validateProposalAssessment(processRoot, frameReport(report), request, previous);
    assert.equal(checked.code, 'assessment_invalid');
    assert.deepEqual(checked.diagnostics, [
      'Unknown correction.replacements target "effects.nonexistent" (must match an assessment judgment key)',
    ]);
  }

  // 4a. Unknown replacement evidence_refs (with allowed EVD-* IDs)
  {
    const { request, report } = baseFramePair({ evidenceRefs: ['EVD-0001', 'EVD-0002'], previous });
    report.correction.replacements = [
      { target: 'delivery', rationale: 'Bad ref', evidence_refs: ['WORK-0001'] },
    ];
    const checked = validateProposalAssessment(processRoot, frameReport(report), request, previous);
    assert.equal(checked.code, 'assessment_invalid');
    assert.deepEqual(checked.diagnostics, [
      'Unknown correction.replacements evidence_refs entry "WORK-0001" for delivery: use ONLY EVD-* IDs listed in request.payload.evidence_refs (EVD-0001, EVD-0002) (at least one EVD-* ID is required in replacements)',
    ]);
  }

  // 4b. Unknown replacement evidence_refs when allowed list is empty
  {
    const { request, report } = baseFramePair({ evidenceRefs: [], previous });
    report.correction.replacements = [
      { target: 'delivery', rationale: 'Bad ref', evidence_refs: ['src/foo.mjs'] },
    ];
    const checked = validateProposalAssessment(processRoot, frameReport(report), request, previous);
    assert.equal(checked.code, 'assessment_invalid');
    assert.deepEqual(checked.diagnostics, [
      'Unknown correction.replacements evidence_refs entry "src/foo.mjs" for delivery: use ONLY EVD-* IDs listed in request.payload.evidence_refs ((empty — use [])) (at least one EVD-* ID is required in replacements)',
    ]);
  }

  // 5. Unexpected report.correction in round 1 (previous === null)
  {
    const { request, report } = baseFramePair({ evidenceRefs: ['EVD-0001'], previous: null });
    report.correction = { request_id: 'REQ-1', stdout_fingerprint: 'sha256:x', replacements: [] };
    const checked = validateProposalAssessment(processRoot, frameReport(report), request, null);
    assert.equal(checked.code, 'assessment_invalid');
    assert.deepEqual(checked.diagnostics, ['Unexpected correction']);
  }
});

// verifies: B-c5b2d7dc
test('correction-round CLI retry carries split correction diagnostics and succeeds on the same rung', () => {
  const { f, evidenceId } = setupProposalWithEvidence({ withEvidence: true });
  const incomplete = gdd(f, ['proposal', 'assess', '--goal', f.goal, '--proposal', f.proposal], { REPORT_MODE: 'incomplete' });
  assert.equal(incomplete.code, 'assessment_incomplete');
  const prevPayload = incomplete.event.payload;

  const promptsDir = join(f.root, '.gdd', 'prompts-correction');
  mkdirSync(promptsDir, { recursive: true });
  writeAdvisorScript(f, `
const fs = require('node:fs');
const path = require('node:path');
const p = process.env.GDD_RUN_PROMPT;
const isRetry = p.includes('Your previous report was rejected as unreadable.');
fs.writeFileSync(path.join(${JSON.stringify(promptsDir)}, isRetry ? 'attempt2.txt' : 'attempt1.txt'), p);
const ref = JSON.parse(p.slice(p.lastIndexOf('Request reference: ') + 19).split('\\n')[0]);
const r = JSON.parse(fs.readFileSync(ref.request_file, 'utf8'));
const prior = r.correction.report;
const updatedDelivery = { verdict: 'preserved', rationale: 'Updated delivery check with EVD', evidence_refs: ['${evidenceId}'] };
const report = {
  protocol: 'gdd-proposal-assessment/1',
  ...Object.fromEntries(['request_id', 'goal_id', 'decision_id', 'proposal_id', 'proposal_revision', 'proposal_digest', 'reviewed_fingerprint'].map(k => [k, r[k]])),
  complete: true,
  delivery: updatedDelivery,
  constraints: prior.constraints,
  effects: prior.effects,
  amendments: prior.amendments,
  correction: isRetry
    ? {
        request_id: r.correction.request.request_id,
        stdout_fingerprint: r.correction.stdout_fingerprint,
        replacements: [{ target: 'delivery', rationale: 'Updated delivery ref', evidence_refs: ['${evidenceId}'] }],
      }
    : {
        request_id: 'REQ-WRONG',
        stdout_fingerprint: 'sha256:wrong',
        replacements: [],
      },
};
console.log('GDD_REPORT_BEGIN\\n' + JSON.stringify(report) + '\\nGDD_REPORT_END');
`);

  const corrected = good(gdd(f, ['proposal', 'assess', '--goal', f.goal, '--proposal', f.proposal]));
  assert.equal(corrected.result, 'supported');
  assert.ok(corrected.assessment);

  const retryPrompt = readFileSync(join(promptsDir, 'attempt2.txt'), 'utf8');
  const expectedBindingDiag = `Correction must bind preceding request_id (${prevPayload.request.request_id}) and stdout_fingerprint (${prevPayload.stdout_fingerprint})`;
  assert.ok(retryPrompt.includes(expectedBindingDiag), `Missing correction binding diagnostic:\n${retryPrompt}`);
});

// verifies: B-c5b2d7dc
test('correction-round exhausted replacement diagnostics surface in CLI output and proposal.assessed', () => {
  const { f, evidenceId } = setupProposalWithEvidence({ withEvidence: true });
  const incomplete = gdd(f, ['proposal', 'assess', '--goal', f.goal, '--proposal', f.proposal], { REPORT_MODE: 'incomplete' });
  assert.equal(incomplete.code, 'assessment_incomplete');

  writeAdvisorScript(f, `
const fs = require('node:fs');
const p = process.env.GDD_RUN_PROMPT;
const ref = JSON.parse(p.slice(p.lastIndexOf('Request reference: ') + 19).split('\\n')[0]);
const r = JSON.parse(fs.readFileSync(ref.request_file, 'utf8'));
const prior = r.correction.report;
const updatedDelivery = { verdict: 'preserved', rationale: 'Updated delivery check', evidence_refs: ['${evidenceId}'] };
const report = {
  protocol: 'gdd-proposal-assessment/1',
  ...Object.fromEntries(['request_id', 'goal_id', 'decision_id', 'proposal_id', 'proposal_revision', 'proposal_digest', 'reviewed_fingerprint'].map(k => [k, r[k]])),
  complete: true,
  delivery: updatedDelivery,
  constraints: prior.constraints,
  effects: prior.effects,
  amendments: prior.amendments,
  correction: {
    request_id: r.correction.request.request_id,
    stdout_fingerprint: r.correction.stdout_fingerprint,
    replacements: [{ target: 'delivery', rationale: 'Cited behavior id in replacement', evidence_refs: ['B-5b9c7ead'] }],
  },
};
console.log('GDD_REPORT_BEGIN\\n' + JSON.stringify(report) + '\\nGDD_REPORT_END');
`);

  const refused = gdd(f, ['proposal', 'assess', '--goal', f.goal, '--proposal', f.proposal]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'no_eligible_assessor');

  const expectedDiag = `Unknown correction.replacements evidence_refs entry "B-5b9c7ead" for delivery: use ONLY EVD-* IDs listed in request.payload.evidence_refs (${evidenceId}) (at least one EVD-* ID is required in replacements)`;
  const cliDiagnostics = refused.details?.diagnostics || refused.diagnostics || [];
  assert.ok(cliDiagnostics.includes(expectedDiag), `CLI output missing replacement diagnostic: ${JSON.stringify(refused)}`);

  const events = readFileSync(join(f.root, '.gdd/goals', f.goal, 'events.jsonl'), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line));
  const assessedEvent = events.findLast(event => event.type === 'proposal.assessed');
  assert.equal(assessedEvent.payload.code, 'no_eligible_assessor');
  assert.ok(assessedEvent.payload.diagnostics.includes(expectedDiag), JSON.stringify(assessedEvent.payload.diagnostics));
});
