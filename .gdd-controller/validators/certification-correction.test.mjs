// Process designer: Rodney Willis
import './fixture-temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateReviewReport } from '../lib/certification-report.mjs';
const evidence = { kind: 'command', reference: 'node app.mjs', input_origin: 'Normal input', expected: 'Correct output', observed: 'Wrong output' };
const request = { protocol: 'gdd-certification/1', phase: 'review', request_id: 'one', subject_id: 'GOAL-fixture', check_ids: ['SC-0001'], impact_ids: ['GOAL-fixture'], finding_ids: [], known_findings: [], corrects: null };
function report(req = request) {
  const findings = Array.from({ length: 12 }, (_, i) => ({ key: `bug-${i}`, summary: `Defect ${i}`, check_ids: req.check_ids, impact: { target_id: null, explanation: null }, evidence: [] }));
  return { protocol: req.protocol, phase: req.phase, request_id: req.request_id, subject_id: req.subject_id, corrects: req.corrects, complete: false, coverage: [{ check_id: 'SC-0001', result: 'findings', finding_refs: findings.map(f => f.key), rationale: 'Checked input', evidence: [evidence] }], findings, assessments: [], proposed_verdict: req.phase === 'review' ? null : 'DEFER' };
}
function frame(r) { return `GDD_REPORT_BEGIN\n${JSON.stringify(r)}\nGDD_REPORT_END`; }
// verifies: B-08aedf05, B-da0626f8, B-d7b159f9
test('multiple corrections cannot erase twelve retained observations in either phase', () => {
  for (const phase of ['review', 'certify']) {
    const req = { ...request, phase };
    const original = validateReviewReport(frame(report(req)), req);
    assert.equal((original.retained_observations?.findings || []).length, 12);
    const correction = { ...req, request_id: 'two', corrects: 'original', retained_observations: original.retained_observations };
    const empty = { ...report(correction), complete: true, findings: [], coverage: [{ check_id: 'SC-0001', result: 'met', finding_refs: [], rationale: 'Checked', evidence: [evidence] }], proposed_verdict: phase === 'review' ? null : 'PASS' };
    const lost = validateReviewReport(frame(empty), correction);
    assert.equal(lost.code, 'certification_report_incomplete');
    assert.equal(lost.retained_observations.findings.length, 12);
    const next = { ...correction, request_id: 'three', retained_observations: lost.retained_observations };
    assert.equal(validateReviewReport(frame({ ...empty, request_id: 'three' }), next).code, 'certification_report_incomplete');
    const carried = { ...report(next), complete: true };
    assert.equal(validateReviewReport(frame(carried), next).code, null);
  }
});
// verifies: B-08aedf05, B-da0626f8
test('supported explicit corrections allow changes or withdrawal; unsupported and unknown forms refuse', () => {
  const original = validateReviewReport(frame(report()), request);
  const req = { ...request, request_id: 'two', corrects: 'one', retained_observations: original.retained_observations };
  const replacement = { ...report(req), complete: true };
  replacement.findings[0].summary = 'Corrected reproduction';
  assert.equal(validateReviewReport(frame(replacement), req).code, 'certification_report_incomplete');
  replacement.corrections = [{ section: 'findings', reference: 'bug-0', rationale: 'Reproduction was misdescribed; corrected using the command result', evidence: [evidence] }];
  assert.equal(validateReviewReport(frame(replacement), req).code, null);
  for (const mutate of [r => r.corrections[0].evidence = [], r => r.corrections[0].rationale = '']) {
    const r = structuredClone(replacement); mutate(r);
    assert.equal(validateReviewReport(frame(r), req).code, 'certification_report_incomplete');
  }
  for (const mutate of [r => r.corrections[0].section = 'unknown', r => r.corrections[0].reference = 'unknown', r => r.corrections[0].extra = true, r => r.corrections.push(r.corrections[0])]) {
    const r = structuredClone(replacement); mutate(r);
    assert.equal(validateReviewReport(frame(r), req).code, 'certification_report_invalid');
  }
  replacement.findings.shift(); replacement.coverage[0].finding_refs.shift();
  replacement.corrections.push({ section: 'coverage', reference: 'SC-0001', rationale: 'Removed the disproven local observation from the completed check', evidence: [evidence] });
  assert.equal(validateReviewReport(frame(replacement), req).code, null);
});
// verifies: B-08aedf05, B-da0626f8
test('invalid or incomplete originals retain only independently valid observations', () => {
  const r = report(); r.findings[0].extra = true; delete r.findings[1].summary; r.coverage = [];
  const parsed = validateReviewReport(frame(r), request);
  assert.equal((parsed.retained_observations?.findings || []).length, 10);
  for (const value of [frame({ ...r, protocol: 'unknown' }), frame(r).replace('"complete":false', '"complete":false,"complete":true'), 'GDD_REPORT_BEGIN\n{', frame(null)]) {
    assert.equal(validateReviewReport(value, request).retained_observations.findings.length, 0);
  }
});
// verifies: B-08aedf05, B-da0626f8, B-d7b159f9
test('review-phase assessments are never retained as valid correction obligations', () => {
  const r = report();
  r.assessments = [{ finding_id: 'unknown', disposition: 'unknown' }];
  const parsed = validateReviewReport(frame(r), request);
  assert.equal(parsed.code, 'certification_report_invalid');
  assert.equal(parsed.retained_observations.findings.length, 12);
  assert.deepEqual(parsed.retained_observations.assessments, []);
});
// verifies: B-08aedf05, B-d7b159f9
test('valid assessments survive incomplete siblings and require support for changed judgments', () => {
  const req = { ...request, phase: 'certify', finding_ids: ['FIND-0001', 'FIND-0002'], known_findings: ['FIND-0001', 'FIND-0002'].map(id => ({ id, check_ids: request.check_ids, adjudication: { disposition: 'ignored' } })) };
  const a = { finding_id: 'FIND-0001', disposition: 'missed_bar', reasonable: { status: 'missed', rationale: 'Synthetic input', evidence: [evidence] }, impact: { status: 'met', target_id: req.subject_id, rationale: 'Purpose fails', evidence: [evidence] }, rationale: 'Independently checked', evidence: [evidence] };
  const r = { ...report(req), findings: [], coverage: [{ check_id: 'SC-0001', result: 'met', finding_refs: [], rationale: 'Checked', evidence: [evidence] }], assessments: [a, { ...a, finding_id: 'FIND-0002', evidence: [] }], proposed_verdict: 'PASS' };
  const original = validateReviewReport(frame(r), req);
  assert.equal((original.retained_observations?.assessments || []).length, 1);
  const next = { ...req, request_id: 'two', corrects: 'one', retained_observations: original.retained_observations };
  r.request_id = next.request_id; r.corrects = next.corrects; r.complete = true; r.assessments[1].evidence = [evidence]; r.assessments[0].rationale = 'Changed conclusion';
  assert.equal(validateReviewReport(frame(r), next).code, 'certification_report_incomplete');
  r.corrections = [{ section: 'assessments', reference: a.finding_id, rationale: 'Rechecked the independent reproduction', evidence: [evidence] }];
  assert.equal(validateReviewReport(frame(r), next).code, null);
  r.assessments.shift();
  assert.equal(validateReviewReport(frame(r), next).code, 'certification_report_incomplete');
});

const auxiliary = '\nScope gaps (for decision)\n- Ordinary input omitted\n\nMinor findings (non-blocking)\n- Minor rendering defect\n\nNotes (non-blocking)\n- Independent observation\n\nOut of envelope (non-blocking)\n- ENV-browser: unsupported browser\n\nWording corrections\n- SC-0001 same meaning "Works correctly"\n\nAMENDMENT EVT-0001: DOES NOT SERVE — Removes required coverage\n';
// verifies: B-08aedf05, B-6b88b770
test('ordinary certification can explicitly settle retained auxiliary observations with support', () => {
  const initial = { ...report(), complete: true, findings: [], coverage: [{ check_id: 'SC-0001', result: 'met', finding_refs: [], rationale: 'Checked', evidence: [evidence] }] };
  const original = validateReviewReport(frame(initial) + auxiliary + '\nGaps routed back\n- coder: missing regression\n- reviewer: missing assessment\n- unknown owner\n', { ...request, envelope_ids: ['ENV-browser'] });
  assert.equal(original.code, null);
  const req = { ...request, phase: 'certify', request_id: 'certification', corrects: null, known_findings: [], retained_observations: { findings: [], coverage: [], assessments: [], auxiliary: original.retained_observations.auxiliary } };
  const replacement = { ...initial, phase: req.phase, request_id: req.request_id, proposed_verdict: 'PASS', corrections: req.retained_observations.auxiliary.map(row => ({ section: 'auxiliary', reference: row.reference, rationale: 'Independent inspection confirms the repaired condition', evidence: [evidence] })) };
  const corrected = validateReviewReport(frame(replacement), req);
  assert.equal(corrected.code, null, JSON.stringify(corrected.problems));
  assert.deepEqual(corrected.retained_observations.auxiliary, []);
  assert.equal(corrected.aggregate.verdict, 'PASS');
  // Omission and invalid sibling corrections cannot silently erase history.
  assert.deepEqual(validateReviewReport(frame({ ...replacement, corrections: [] }), req).retained_observations.auxiliary, req.retained_observations.auxiliary);
  for (const mutate of [r => r.corrections[0].evidence = [], r => r.corrections[0].rationale = '', r => r.corrections[0].reference = 'unknown', r => r.corrections[0].section = 'unknown', r => r.corrections[0].evidence[0].kind = 'unknown', r => r.corrections.push(r.corrections[0]), r => r.extra = true]) {
    const invalid = structuredClone(replacement); mutate(invalid);
    const checked = validateReviewReport(frame(invalid), req);
    assert.ok(checked.code);
    assert.deepEqual(checked.retained_observations.auxiliary, req.retained_observations.auxiliary);
  }
  for (const section of ['findings', 'coverage', 'assessments']) {
    assert.equal(validateReviewReport(frame({ ...replacement, corrections: [{ ...replacement.corrections[0], section }] }), req).code, 'certification_report_invalid');
  }
  assert.equal(validateReviewReport(frame({ ...replacement, phase: 'review', proposed_verdict: null }), { ...req, phase: 'review' }).code, 'certification_report_invalid');
  const fresh = validateReviewReport(frame(replacement) + '\nGaps routed back\n- coder: new independent gap\n', req);
  assert.deepEqual(fresh.retained_observations.auxiliary.map(row => row.value), ['coder: new independent gap']);
});
// verifies: B-08aedf05, B-7f9798fe, B-d7b159f9
test('every auxiliary heading survives invalid frames, omitted corrections and replay in both phases', () => {
  for (const phase of ['review', 'certify']) {
    const req = { ...request, phase, envelope_ids: ['ENV-browser'] };
    const r = { ...report(req), findings: [], coverage: [], proposed_verdict: phase === 'review' ? null : 'PASS' };
    const original = validateReviewReport(frame(r) + auxiliary, req);
    const rows = original.retained_observations.auxiliary;
    assert.deepEqual(new Set(rows.map(row => row.section)), new Set(['scope_gaps', 'minor_findings', 'notes', 'out_of_envelope', 'wording_corrections', 'amendment_verdicts']));
    assert.ok(rows.every(row => row.request_id === req.request_id && /^sha256:/.test(row.stdout_fingerprint)));
    let next = { ...req, request_id: 'two', corrects: 'original', retained_observations: original.retained_observations };
    for (const raw of ['GDD_REPORT_BEGIN\n{\nGDD_REPORT_END', frame({ ...r, request_id: 'two', corrects: 'original', extra: true })]) {
      const failed = validateReviewReport(raw, next);
      assert.ok(failed.code);
      assert.deepEqual(failed.retained_observations.auxiliary, rows);
      next.retained_observations = failed.retained_observations;
    }
    const complete = { ...r, request_id: 'two', corrects: 'original', complete: true, coverage: [{ check_id: 'SC-0001', result: 'met', finding_refs: [], rationale: 'Completed check', evidence: [evidence] }] };
    const corrected = validateReviewReport(frame(complete), next);
    assert.equal(corrected.code, null);
    assert.deepEqual(corrected.retained_observations.auxiliary, rows);
    const replay = validateReviewReport(frame(complete) + auxiliary + auxiliary, { ...next, retained_observations: corrected.retained_observations });
    assert.equal(replay.code, null);
    assert.deepEqual(replay.retained_observations.auxiliary, rows);
    // Malformed JSON still cannot erase auxiliary prose independently emitted outside it.
    assert.deepEqual(validateReviewReport('GDD_REPORT_BEGIN\n{\nGDD_REPORT_END' + auxiliary, req).retained_observations.auxiliary.map(row => row.value), rows.map(row => row.value));
  }
});
// verifies: B-08aedf05, B-da0626f8
test('auxiliary withdrawal requires attributable closed-form support and fails atomically with invalid siblings', () => {
  const original = validateReviewReport(frame(report()) + auxiliary, request);
  const req = { ...request, request_id: 'two', corrects: 'original', retained_observations: original.retained_observations };
  const note = original.retained_observations.auxiliary.find(row => row.section === 'notes');
  const replacement = { ...report(req), complete: true, corrections: [{ section: 'auxiliary', reference: note.reference, rationale: 'Rechecked and withdrew the inaccurate observation', evidence: [evidence] }] };
  const corrected = validateReviewReport(frame(replacement), req);
  assert.equal(corrected.code, null);
  assert.equal(corrected.retained_observations.auxiliary.some(row => row.reference === note.reference), false);
  assert.equal(corrected.retained_observations.auxiliary.length, original.retained_observations.auxiliary.length - 1);
  for (const mutate of [r => r.corrections[0].evidence = [], r => r.corrections[0].rationale = '', r => r.extra = true, r => r.corrections[0].evidence[0].kind = 'unknown', r => r.corrections[0].reference = 'unknown', r => r.corrections.push(r.corrections[0])]) {
    const r = structuredClone(replacement); mutate(r);
    const invalid = validateReviewReport(frame(r), req);
    assert.ok(invalid.code);
    assert.deepEqual(invalid.retained_observations.auxiliary, original.retained_observations.auxiliary);
  }
  assert.equal(validateReviewReport(frame({ ...replacement, corrects: null }), { ...req, corrects: null }).code, 'certification_report_invalid');
});
// verifies: B-08aedf05, B-9af66546
test('a changed amendment judgment requires explicit correction rather than silent replacement', () => {
  const original = validateReviewReport(frame(report()) + auxiliary, request);
  const req = { ...request, request_id: 'two', corrects: 'original', retained_observations: original.retained_observations };
  const replacement = { ...report(req), complete: true };
  const changed = '\nAMENDMENT EVT-0001: SERVES — Verified all required coverage\n';
  assert.equal(validateReviewReport(frame(replacement) + changed, req).code, 'certification_report_incomplete');
  replacement.corrections = [{ section: 'auxiliary', reference: original.retained_observations.auxiliary.find(row => row.section === 'amendment_verdicts').reference, rationale: 'The independent rerun confirms the amendment preserves all coverage', evidence: [evidence] }];
  const corrected = validateReviewReport(frame(replacement) + changed, req);
  assert.equal(corrected.code, null);
  assert.deepEqual(corrected.retained_observations.auxiliary.filter(row => row.section === 'amendment_verdicts').map(row => row.value.verdict), ['SERVES']);
});
// verifies: B-6b88b770, B-9af66546
test('an amendment verdict line written under Gaps routed back is an amendment verdict, never a gap', () => {
  const req = { ...request, phase: 'certify' };
  const passing = { ...report(req), complete: true, findings: [], coverage: [{ check_id: 'SC-0001', result: 'met', finding_refs: [], rationale: 'Checked', evidence: [evidence] }], proposed_verdict: 'PASS' };
  for (const gaps of ['\nGaps routed back\nAMENDMENT EVT-000093: SERVES — Keeps every check\n', '\nGaps routed back\n(none)\n\nAMENDMENT EVT-000093: SERVES — Keeps every check\n', '\nGaps routed back\n- AMENDMENT EVT-000093: SERVES — Keeps every check\n- coder: missing regression\n']) {
    const checked = validateReviewReport(frame(passing) + gaps, req);
    assert.equal(checked.code, null);
    const rows = checked.retained_observations.auxiliary;
    assert.deepEqual(rows.filter(row => row.section === 'gaps').map(row => row.value), gaps.includes('coder:') ? ['coder: missing regression'] : []);
    assert.deepEqual(rows.filter(row => row.section === 'amendment_verdicts').map(row => row.value), [{ event_id: 'EVT-000093', verdict: 'SERVES', why: 'Keeps every check' }]);
  }
});
