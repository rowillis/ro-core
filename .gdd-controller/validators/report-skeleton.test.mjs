// Process designer: Rodney Willis
import './fixture-temp.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { certificationReportSkeleton, validateReviewReport } from '../lib/certification-report.mjs';
import { proposalReportSkeleton, validateProposalAssessment } from '../lib/proposals.mjs';

const request = { protocol: 'gdd-certification/1', phase: 'certify', request_id: 'request-1', subject_id: 'GOAL-2026-11-fixture', check_ids: ['SC-0001', 'SC-0002'], impact_ids: ['O-1'], finding_ids: ['FIND-0001'], corrects: null };
const known = [{ id: 'FIND-0001', check_ids: ['SC-0001'], adjudication: { disposition: 'fixed', evidence: ['EVD-0003'] } }];

// verifies: B-da0626f8
test('certifier skeleton lists controller identifiers and leaves the open part empty', () => {
  const { closed, report } = certificationReportSkeleton(request, known, ['O-1']);
  assert.deepEqual(closed.check_ids, ['SC-0001', 'SC-0002']);
  assert.deepEqual(closed.finding_ids, ['FIND-0001']);
  assert.deepEqual(closed.evidence_ids, ['EVD-0003']);
  assert.deepEqual(closed.impact_ids, ['O-1']);
  assert.equal(report.request_id, 'request-1');
  assert.equal(report.proposed_verdict, null);
  assert.equal(report.complete, false);
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.coverage.map(row => [row.check_id, row.result, row.rationale]), [['SC-0001', null, ''], ['SC-0002', null, '']]);
  assert.deepEqual(report.assessments.map(row => [row.finding_id, row.disposition, row.rationale]), [['FIND-0001', null, '']]);
});

// verifies: B-da0626f8
test('an unlisted check id is unreadable and the diagnostic names the value', () => {
  const { report } = certificationReportSkeleton({ ...request, phase: 'review' }, [], ['O-1']);
  report.coverage[0].check_id = 'SC-9999';
  const checked = validateReviewReport(`GDD_REPORT_BEGIN\n${JSON.stringify(report)}\nGDD_REPORT_END`, { ...request, phase: 'review', impact_ids: ['O-1'], known_findings: [] });
  const problem = checked.problems.find(row => row.code === 'unknown_reference' && row.path === '/coverage/0/check_id');
  assert.ok(problem);
  assert.match(problem.message, /"SC-9999"/);
});

// verifies: B-c5b2d7dc
test('advisor skeleton binds the request identity and leaves every judgment unresolved', () => {
  const proposalRequest = { request_id: 'REQ-1', goal_id: 'G', decision_id: 'D', proposal_id: 'P', proposal_revision: 2, proposal_digest: 'sha256:x', reviewed_fingerprint: 'sha256:y',
    payload: { evidence_refs: ['EVD-0001'], amendment: [{ target: 'goal.title', before: 'a', after: 'b' }] } };
  const { closed, report } = proposalReportSkeleton(proposalRequest);
  assert.deepEqual(closed.evidence_ids, ['EVD-0001']);
  assert.deepEqual(closed.amendment_indexes, [0]);
  assert.equal(report.proposal_digest, 'sha256:x');
  assert.equal(report.complete, false);
  assert.equal(report.delivery.verdict, 'unresolved');
  assert.equal(report.amendments[0].target, 'goal.title');
  assert.equal(report.amendments[0].judgment.verdict, 'unresolved');
  // An unfilled skeleton reads as an incomplete report, never as a verdict.
  const checked = validateProposalAssessment(fileURLToPath(new URL('..', import.meta.url)), `GDD_REPORT_BEGIN\n${JSON.stringify(report)}\nGDD_REPORT_END`, proposalRequest);
  assert.notEqual(checked.code, null);
});

const frame = report => `GDD_REPORT_BEGIN\n${JSON.stringify(report)}\nGDD_REPORT_END`;
const reviewRequest = { ...request, phase: 'review', known_findings: [] };
const proof = { kind: 'command', reference: 'node a.mjs', input_origin: 'Normal product input', expected: 'x', observed: 'x' };

// verifies: B-da0626f8
test('a completed review skeleton with a new finding is a valid report and the finding keeps a local key', () => {
  const { report } = certificationReportSkeleton(reviewRequest, [], ['O-1']);
  report.complete = true;
  report.coverage[0] = { check_id: 'SC-0001', result: 'findings', finding_refs: ['f1'], rationale: 'fails', evidence: [proof] };
  report.coverage[1] = { check_id: 'SC-0002', result: 'met', finding_refs: [], rationale: 'ok', evidence: [proof] };
  report.findings = [{ key: 'f1', summary: 'broken', check_ids: ['SC-0001'], impact: { target_id: 'O-1', explanation: 'users see it' }, evidence: [proof] }];
  const checked = validateReviewReport(frame(report), reviewRequest);
  assert.equal(checked.code, null, JSON.stringify(checked.problems));
  assert.equal(checked.report.findings[0].key, 'f1');
  // The controller owns identifiers: a canonical id is refused as a local key.
  report.findings[0].key = 'FIND-0099';
  report.coverage[0].finding_refs = ['FIND-0099'];
  assert.ok(validateReviewReport(frame(report), reviewRequest).problems.some(p => p.code === 'canonical_key'));
});

// verifies: B-da0626f8
test('a completed certify skeleton is accepted as a verdict', () => {
  const certifyRequest = { ...request, known_findings: known };
  const { report } = certificationReportSkeleton(certifyRequest, known, ['O-1']);
  report.complete = true;
  report.proposed_verdict = 'PASS';
  report.coverage = report.coverage.map(row => ({ ...row, result: 'met', rationale: 'ok', evidence: [proof] }));
  report.assessments = [{ finding_id: 'FIND-0001', disposition: 'fixed', reasonable: { status: 'met', rationale: 'ok', evidence: [proof] },
    impact: { status: 'met', target_id: 'O-1', rationale: 'ok', evidence: [proof] }, rationale: 'fixed', evidence: [proof] }];
  const checked = validateReviewReport(frame(report), certifyRequest);
  assert.equal(checked.code, null, JSON.stringify(checked.problems));
});

// verifies: B-da0626f8
test('altering a closed field is refused as an identity mismatch', () => {
  for (const field of ['request_id', 'subject_id', 'phase', 'protocol']) {
    const { report } = certificationReportSkeleton(reviewRequest, [], ['O-1']);
    report[field] = 'changed';
    const checked = validateReviewReport(frame(report), reviewRequest);
    assert.equal(checked.code, 'certification_report_invalid', field);
    assert.ok(checked.problems.some(p => p.code === 'identity_mismatch' && p.path === `/${field}`), field);
  }
});

// verifies: B-da0626f8
test('an unknown impact id on a finding is refused and the diagnostic names the value', () => {
  const { report } = certificationReportSkeleton(reviewRequest, [], ['O-1']);
  report.findings = [{ key: 'f1', summary: 'x', check_ids: ['SC-0001'], impact: { target_id: 'O-404', explanation: 'e' }, evidence: [proof] }];
  const problem = validateReviewReport(frame(report), reviewRequest).problems.find(p => p.path === '/findings/0/impact/target_id');
  assert.equal(problem?.code, 'unknown_reference');
  assert.match(problem.message, /"O-404"/);
});

// verifies: B-c5b2d7dc
test('an unknown evidence id on an advisor judgment is refused and the diagnostic names the value', () => {
  const proposalRequest = { request_id: 'REQ-1', goal_id: 'G', decision_id: 'D', proposal_id: 'P', proposal_revision: 2, proposal_digest: 'sha256:x', reviewed_fingerprint: 'sha256:y',
    payload: { evidence_refs: ['EVD-0001'], amendment: [] } };
  const { report } = proposalReportSkeleton(proposalRequest);
  const done = refs => ({ verdict: 'preserved', rationale: 'ok', evidence_refs: refs });
  report.complete = true;
  report.delivery = done(['EVD-9999']);
  report.constraints = done([]);
  for (const key of Object.keys(report.effects)) report.effects[key] = { ...done([]), verdict: 'absent' };
  const checked = validateProposalAssessment(fileURLToPath(new URL('..', import.meta.url)), frame(report), proposalRequest);
  assert.equal(checked.code, 'assessment_invalid');
  assert.match(checked.diagnostics.join(' '), /"EVD-9999"/);
});

// verifies: B-da0626f8
test('a record evidence reference outside the request is refused and named', () => {
  const req = { ...reviewRequest, evidence_ids: ['EVD-0001'] };
  const { report } = certificationReportSkeleton(req, [], ['O-1']);
  report.findings = [{ key: 'f1', summary: 'x', check_ids: ['SC-0001'], impact: { target_id: null, explanation: null }, evidence: [{ ...proof, kind: 'record', reference: 'EVD-9999' }] }];
  const problem = validateReviewReport(frame(report), req).problems.find(p => p.path === '/findings/0/evidence/0/reference');
  assert.equal(problem?.code, 'unknown_reference');
  assert.match(problem.message, /"EVD-9999"/);
});

// verifies: B-da0626f8
test('an unknown finding id or assessment impact id is refused and named', () => {
  const certifyRequest = { ...request, known_findings: known };
  const { report } = certificationReportSkeleton(certifyRequest, known, ['O-1']);
  report.assessments[0] = { finding_id: 'FIND-0777', disposition: 'fixed', reasonable: { status: 'met', rationale: 'ok', evidence: [proof] },
    impact: { status: 'met', target_id: 'O-404', rationale: 'ok', evidence: [proof] }, rationale: 'r', evidence: [proof] };
  const problems = validateReviewReport(frame(report), certifyRequest).problems;
  const finding = problems.find(p => p.path === '/assessments/0/finding_id' && p.code === 'unknown_reference');
  const impact = problems.find(p => p.path === '/assessments/0/impact/target_id' && p.code === 'unknown_reference');
  assert.match(finding?.message ?? '', /"FIND-0777"/);
  assert.match(impact?.message ?? '', /"O-404"/);
});
