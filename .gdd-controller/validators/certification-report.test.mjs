// Process designer: Rodney Willis
import './fixture-temp.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  certificationReportSkeleton,
  contractGateVerdict,
  validateReviewReport,
} from '../lib/certification-report.mjs';

const frame = (report) => `GDD_REPORT_BEGIN\n${JSON.stringify(report)}\nGDD_REPORT_END`;

const baseRequest = {
  protocol: 'gdd-certification/1',
  phase: 'review',
  request_id: 'req-1',
  subject_id: 'GOAL-2026-11-fixture',
  check_ids: ['SC-0001'],
  impact_ids: ['GOAL-2026-11-fixture'],
  finding_ids: [],
  known_findings: [],
  corrects: null,
};

// verifies: B-da0626f8, B-454f139c
test('certificationReportSkeleton exposes sorted deduplicated closed.record_references alongside evidence_ids', () => {
  const known = [{ id: 'FIND-0001', check_ids: ['SC-0001'], adjudication: { disposition: 'fixed', evidence: ['EVD-0003', 'EVT-000002'] } }];
  const req = {
    ...baseRequest,
    phase: 'certify',
    finding_ids: ['FIND-0001'],
    record_references: [
      'RUN-20261128T000000Z-abcd1234',
      'Gates at HEAD',
      'EVD-0001',
      'EVD-0003',
      'EVT-000002',
      'EVD-0001',
      '.gdd/goals/GOAL-2026-11-fixture/registry.json',
    ],
  };
  const { closed } = certificationReportSkeleton(req, known, ['O-1'], { round: 2, goalEvidenceIds: ['EVD-0001'] });
  assert.deepEqual(closed.evidence_ids, ['EVD-0001', 'EVD-0003', 'EVT-000002']);
  assert.deepEqual(closed.record_references, [
    '.gdd/goals/GOAL-2026-11-fixture/registry.json',
    'EVD-0001',
    'EVD-0003',
    'EVT-000002',
    'Gates at HEAD',
    'RUN-20261128T000000Z-abcd1234',
  ]);
  const fallback = certificationReportSkeleton({ ...baseRequest, finding_ids: ['FIND-0001'] }, known, ['O-1'], { goalEvidenceIds: ['EVD-0005'] });
  assert.deepEqual(fallback.closed.record_references, ['EVD-0003', 'EVD-0005', 'EVT-000002']);
});

// verifies: B-da0626f8, B-454f139c
test('validateReviewReport accepts every controller-supplied record reference and refuses unbriefed or empty references', () => {
  const allowed = [
    '.gdd/goals/GOAL-2026-11-fixture/registry.json',
    'EVD-0001',
    'EVD-0003',
    'EVT-000004',
    'Gates at HEAD',
    'RUN-20261128T000000Z-11112222',
    'RUN-20261128T010000Z-11112222',
  ];
  const req = { ...baseRequest, evidence_ids: ['EVD-0001', 'EVD-0003'], record_references: allowed };
  for (const ref of allowed) {
    const { report } = certificationReportSkeleton(req, [], ['GOAL-2026-11-fixture']);
    report.complete = true;
    report.coverage = [{
      check_id: 'SC-0001',
      result: 'met',
      finding_refs: [],
      rationale: 'Verified against controller brief record',
      evidence: [{ kind: 'record', reference: ref, input_origin: 'Normal product input', expected: 'Pass', observed: 'Pass' }],
    }];
    const checked = validateReviewReport(frame(report), req);
    assert.equal(checked.code, null, `${ref}: ${JSON.stringify(checked.problems)}`);
  }

  for (const badRef of ['', '   ', 'EVD-9999', 'RUN-20261128T999999Z-deadbeef', 'EVT-999999', '.gdd/goals/GOAL-2026-11-other/registry.json', 'invented-record']) {
    const { report } = certificationReportSkeleton(req, [], ['GOAL-2026-11-fixture']);
    report.complete = true;
    report.coverage = [{
      check_id: 'SC-0001',
      result: 'met',
      finding_refs: [],
      rationale: 'Attempted citation',
      evidence: [{ kind: 'record', reference: badRef, input_origin: 'Normal product input', expected: 'Pass', observed: 'Pass' }],
    }];
    const checked = validateReviewReport(frame(report), req);
    assert.equal(checked.code, 'certification_report_invalid', `${JSON.stringify(badRef)}: ${JSON.stringify(checked)}`);
    assert.ok(
      checked.problems.some((p) => p.path === '/coverage/0/evidence/0/reference' && p.code === 'unknown_reference'),
      `${JSON.stringify(badRef)}: ${JSON.stringify(checked.problems)}`,
    );
  }
});

// verifies: B-da0626f8, B-454f139c
test('validateReviewReport falls back to request.evidence_ids when record_references is omitted', () => {
  const req = { ...baseRequest, evidence_ids: ['EVD-0001'] };
  const { report } = certificationReportSkeleton(req, [], ['GOAL-2026-11-fixture']);
  report.complete = true;
  report.coverage = [{
    check_id: 'SC-0001',
    result: 'met',
    finding_refs: [],
    rationale: 'Legacy request fallback',
    evidence: [{ kind: 'record', reference: 'EVD-0001', input_origin: 'Normal product input', expected: 'Pass', observed: 'Pass' }],
  }];
  assert.equal(validateReviewReport(frame(report), req).code, null);
  report.coverage[0].evidence[0].reference = 'Gates at HEAD';
  const rejected = validateReviewReport(frame(report), req);
  assert.equal(rejected.code, 'certification_report_invalid');
  assert.ok(rejected.problems.some((p) => p.code === 'unknown_reference'));
});

// verifies: B-59ad13e5
test('contractGateVerdict enforces Rule 17 closed JSON object and boolean stale validation', () => {
  assert.equal(contractGateVerdict({ status: 0, stdout: JSON.stringify({ ok: true, stale: false }) }), 'ok (stale: false)');
  assert.equal(contractGateVerdict({ status: 0, stdout: JSON.stringify({ ok: true, stale: true }) }), 'stale (stale: true)');
  assert.equal(contractGateVerdict({ unavailable: 'timed out' }), 'unavailable (timed out)');
  assert.equal(contractGateVerdict({ unavailable: 'signal SIGTERM' }), 'unavailable (signal SIGTERM)');
  assert.equal(contractGateVerdict({ status: 1, stdout: JSON.stringify({ ok: true, stale: false }) }), 'unavailable (exit 1)');
  assert.equal(contractGateVerdict({ status: null, stdout: '' }), 'unavailable (exit unknown)');
  assert.equal(contractGateVerdict({ status: 0, stdout: '{malformed' }), 'unavailable (invalid JSON, exit 0)');
  for (const payload of [null, [], 'false', 0, {}, { stale: 'false' }, { stale: 0 }, { stale: null }]) {
    assert.equal(
      contractGateVerdict({ status: 0, stdout: JSON.stringify(payload) }),
      'unavailable (non-boolean stale)',
      JSON.stringify(payload),
    );
  }
});
