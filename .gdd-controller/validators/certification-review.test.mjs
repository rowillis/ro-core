// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { request, evidence, report, frame, controller, gdd, fixture, graph, events, certificationReadyFixture, executeSelected } from "./certification-review-fixture.mjs";
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync, readdirSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { validateReviewReport, supersedingGoalAssessment, findingRefsGuide } from '../lib/certification-report.mjs';
import { fingerprint } from '../lib/core.mjs';
import { TONES } from '../../.gdd-app/lib/tones.mjs';

// verifies: B-a1038377, B-e9f7a55d, B-c72d058d
test('nested review supersession requires later explicit complete goal finding assessments', () => {
  const nested = { type: 'certification.reviewed', payload: { subject_id: 'WORK-0001', finding_ids: ['FIND-0001', 'FIND-0002'] } };
  const assessed = { type: 'certification.assessed', payload: { subject_id: request.subject_id,
    request: { finding_ids: ['FIND-0001', 'FIND-0002'] },
    report: { complete: true, assessments: [{ finding_id: 'FIND-0001' }, { finding_id: 'FIND-0002' }] } } };
  assert.equal(supersedingGoalAssessment([nested, assessed], nested, request.subject_id), assessed);
  assert.equal(supersedingGoalAssessment([assessed, nested], nested, request.subject_id), null);
  for (const type of ['certification.report-returned', 'certification.report-obsolete', 'unknown']) {
    const event = { ...nested, type };
    assert.equal(supersedingGoalAssessment([event, assessed], event, request.subject_id), null);
  }
  for (const payload of [
    { ...nested.payload, finding_ids: [] },
    { ...nested.payload, subject_id: request.subject_id },
  ]) {
    const event = { ...nested, payload };
    assert.equal(supersedingGoalAssessment([event, assessed], event, request.subject_id), null);
  }
  for (const payload of [
    { ...assessed.payload, subject_id: 'OTHER-GOAL' },
    { ...assessed.payload, request: { finding_ids: ['FIND-0001'] } },
    { ...assessed.payload, report: { ...assessed.payload.report, complete: false } },
    { ...assessed.payload, report: { complete: true, assessments: [{ finding_id: 'FIND-0001' }] } },
  ]) {
    assert.equal(supersedingGoalAssessment([nested, { ...assessed, payload }], nested, request.subject_id), null);
  }
});

// verifies: B-da0626f8, B-7b5636b7, B-08aedf05
test('explicit complete zero-finding review is admitted without a verdict', () => {
  const result = validateReviewReport(frame(report()), request);
  assert.deepEqual(result.problems, []);
  assert.equal(result.report.proposed_verdict, null);
});

// verifies: B-da0626f8, B-7b5636b7, B-08aedf05
test('empty, legacy, truncated and incomplete coverage are incomplete, never clean', () => {
  for (const value of ['', 'VERDICT: PASS', 'GDD_REPORT_BEGIN\n{', frame(report({ coverage: [] })), frame(report({ complete: false }))]) {
    const result = validateReviewReport(value, request);
    assert.equal(result.code, 'certification_report_incomplete');
    assert.ok(result.problems.length);
  }
});

// verifies: B-da0626f8, B-7b5636b7, B-08aedf05
test('unknown forms, duplicate keys, identities, extra fields and multiple frames are invalid', () => {
  const values = [frame(null), frame([]), frame("unknown"), frame(report({ protocol: 'unknown' })), frame(report({ request_id: 'another' })), frame(report({ extra: true })), frame(report()).replace('"complete":true', '"complete":false,"complete":true'), frame(report()) + frame(report()), frame(report({ coverage: [{ ...report().coverage[0], result: 'unknown' }] }))];
  for (const value of values) assert.equal(validateReviewReport(value, request).code, 'certification_report_invalid', value);
});

// verifies: B-da0626f8, B-7b5636b7, B-08aedf05
test('review keeps every finding, permits missing initial impact and evidence, and checks coverage links', () => {
  const findings = Array.from({ length: 15 }, (_, i) => ({ key: `bug-${i}`, summary: `Bug ${i}`, check_ids: ['SC-0001'], impact: { target_id: null, explanation: null }, evidence: [] }));
  const coverage = [{ check_id: 'SC-0001', result: 'findings', finding_refs: findings.map(f => f.key), rationale: 'All failures were checked', evidence: [evidence] }];
  assert.deepEqual(validateReviewReport(frame(report({ findings, coverage })), request).problems, []);
  const invalid = validateReviewReport(frame(report({ findings, coverage: [{ ...coverage[0], finding_refs: ['unknown'] }] })), request);
  assert.equal(invalid.code, 'certification_report_invalid');
  assert.ok(invalid.problems.some(p => p.path === '/coverage/0/finding_refs/0'));
});

// verifies: B-346ba2a4
test('follow-up brief lists every allowed finding ref with its checks, and the rules it states match the validator', () => {
  const known = [{ id: 'FIND-0001', check_ids: ['SC-0001'], adjudication: { disposition: 'fixed' } }, { id: 'FIND-0002', check_ids: ['SC-0002', 'CON-0001'] }];
  const guide = findingRefsGuide(known);
  assert.match(guide, /FIND-0001 \(claims SC-0001\); FIND-0002 \(claims SC-0002, CON-0001\)/);
  assert.match(guide, /met or unresolved row has finding_refs \[\]/);
  assert.match(findingRefsGuide([]), /\(none supplied\)/);
  const followUp = { ...request, check_ids: ['SC-0001', 'SC-0002'], known_findings: known };
  const row = { check_id: 'SC-0001', result: 'met', finding_refs: [], rationale: 'Fixed', evidence: [evidence] };
  const second = { check_id: 'SC-0002', result: 'met', finding_refs: [], rationale: 'Holds', evidence: [evidence] };
  assert.deepEqual(validateReviewReport(frame(report({ coverage: [row, second] })), followUp).problems, []);
  // The round-2 failure seen on two goals: a met row naming the finding it confirms fixed.
  const named = validateReviewReport(frame(report({ coverage: [{ ...row, finding_refs: ['FIND-0001'] }, second] })), followUp);
  assert.ok(named.problems.some(p => p.path === '/coverage/0/finding_refs' && p.code === 'coverage_contradiction'));
  assert.deepEqual(validateReviewReport(frame(report({ coverage: [{ ...row, result: 'findings', finding_refs: ['FIND-0001'] }, second] })), followUp).problems.filter(p => p.path.startsWith('/coverage')), []);
  const wrongCheck = validateReviewReport(frame(report({ coverage: [row, { ...second, result: 'findings', finding_refs: ['FIND-0001'] }] })), followUp);
  assert.ok(wrongCheck.problems.some(p => p.code === 'check_mismatch'));
});

// verifies: B-bd51e5aa
test('certification dry-run refuses before any reviewer or certification write in ordinary, correction and sweep modes', () => {
  const { root, goalId } = fixture();
  const before = readdirSync(join(root, '.gdd'), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => [join(entry.parentPath, entry.name), readFileSync(join(entry.parentPath, entry.name), 'utf8')]);
  for (const flags of [[], ['--work', 'WORK-9999'], ['--correct-report', 'sha256:unknown'], ['--sweep', '--work', 'WORK-9999', '--sweep-batch', '1']]) {
    const result = gdd(root, ['certify', 'run', '--goal', goalId, '--dry-run', ...flags]);
    assert.equal(result.code, 'certification_dry_run_unsupported', JSON.stringify(result));
    assert.match(result.message, /no reviewer is invoked/);
    assert.match(result.message, /no certification records or receipt are written/);
    assert.equal(existsSync(join(root, '.gdd/brief-seen.txt')), false);
    assert.deepEqual(readdirSync(join(root, '.gdd'), { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile()).map(entry => [join(entry.parentPath, entry.name), readFileSync(join(entry.parentPath, entry.name), 'utf8')]), before);
  }
  const run = gdd(root, ['certify', 'run', '--goal', goalId]);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.equal(existsSync(join(root, '.gdd/brief-seen.txt')), true);
});

// verifies: B-08aedf05, B-da0626f8, B-d7b159f9
test('controller reconstructs valid observations through omitted and malformed corrections in both phases', () => {
  for (const phase of ['review', 'certify']) {
    const { root, goalId } = fixture();
    if (phase === 'certify') {
      const reviewed = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_COUNT: '12' });
      for (const id of reviewed.finding_ids) assert.equal(gdd(root, ['finding', 'ignore', '--goal', goalId, '--node', id, '--rationale', 'Synthetic condition', '--evidence', 'Observed normal input']).ok, true);
    }
    const first = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_COUNT: '13', REPORT_MODE: 'invalid-observation', ASSESS_VERDICT: 'DEFER' });
    assert.equal(first.code, 'certification_report_invalid', JSON.stringify(first));
    const original = JSON.parse(readFileSync(join(root, first.details.report_path)));
    assert.equal(original.retained_observations.findings.length, 12);
    assert.equal(original.retained_observations.assessments.length, phase === 'certify' ? 12 : 0);
    const omitted = gdd(root, ['certify', 'run', '--goal', goalId, '--correct-report', first.details.transcript_fingerprint], { REPORT_MODE: 'omit-assessment' });
    assert.equal(omitted.code, 'certification_report_incomplete', JSON.stringify(omitted));
    assert.ok(omitted.details.problems.some(p => p.code === 'retained_observation_changed'));
    const malformed = gdd(root, ['certify', 'run', '--goal', goalId, '--correct-report', omitted.details.transcript_fingerprint], { REPORT_MODE: 'malformed' });
    assert.equal(malformed.code, 'certification_report_invalid', JSON.stringify(malformed));
    const retained = JSON.parse(readFileSync(join(root, malformed.details.report_path)));
    assert.deepEqual(retained.retained_observations.findings, original.retained_observations.findings);
    assert.deepEqual(retained.retained_observations.assessments, original.retained_observations.assessments);
    assert.equal(events(root, goalId).filter(e => e.type === 'certification.answered').length, 0);
    assert.equal(existsSync(join(root, '.gdd/.certify-receipts.json')), false);
    const complete = gdd(root, ['certify', 'run', '--goal', goalId, '--correct-report', malformed.details.transcript_fingerprint], { REVIEW_COUNT: '13', ASSESS_VERDICT: 'DEFER' });
    assert.equal(complete.ok, true, JSON.stringify(complete));
    assert.equal(complete.verdict, null);
    assert.equal(complete.finding_ids.length, phase === 'certify' ? 25 : 13);
    assert.equal(gdd(root, ['certify', 'run', '--goal', goalId, '--correct-report', malformed.details.transcript_fingerprint]).code, 'invalid_value');
    assert.equal(graph(root, goalId).nodes.filter(n => n.attributes?.review_id).length, phase === 'certify' ? 25 : 13);
  }
});

// verifies: B-da0626f8, B-7b5636b7, B-08aedf05, B-82e2795b, B-94c9b8c2
test('review imports findings without verdict or receipt, selects coder, and ignore retains independent obligation', () => {
  const { root, goalId } = fixture();
  const reviewed = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_FINDINGS: '1' });
  assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
  assert.equal(reviewed.verdict, null);
  const id = reviewed.finding_ids[0];
  const next = gdd(root, ['next', '--goal', goalId]);
  assert.equal(next.action, 'adjudicate_finding');
  assert.equal(next.role, 'coder');
  assert.equal(next.session.end, false);
  assert.equal(gdd(root, ['certify', 'run', '--goal', goalId]).code, 'adjudication_incomplete');
  for (const args of [ ['node', 'status', '--node', id, '--to', 'resolved'], ['finding', 'ignore', '--node', id, '--bar', 'unknown', '--rationale', 'Ignore', '--evidence', 'Observed'] ]) {
    assert.equal(gdd(root, [...args, '--goal', goalId]).ok, false);
  }
  const ignored = gdd(root, ['finding', 'ignore', '--goal', goalId, '--node', id, '--bar', 'not_reasonable', '--rationale', 'The reproduction cannot occur in normal use', '--evidence', 'Observed normal product input']);
  assert.equal(ignored.ok, true, JSON.stringify(ignored));
  assert.equal(graph(root, goalId).nodes.find(n => n.id === id).status, 'ignored');
  assert.equal(TONES.ignored, 'struck');
  assert.equal(gdd(root, ['finding', 'carry', '--goal', goalId, '--node', id, '--to', goalId]).code, 'finding_closed');
  assert.equal(gdd(root, ['finding', 'ignore', '--goal', goalId, '--node', id, '--rationale', 'again', '--evidence', 'again']).code, 'invalid_value');
  const audit = gdd(root, ['audit', '--goal', goalId]);
  assert.ok(audit.goals[0].checks.find(check => check.id === 'certification_required').errors.some(e => e.includes('independent assessment pending')));
  assert.equal(events(root, goalId).filter(e => e.type === 'certification.answered').length, 0);
  assert.equal(existsSync(join(root, '.gdd/.certify-receipts.json')), false);
});

// verifies: B-da0626f8, B-7b5636b7, B-08aedf05
test('fixed adjudication requires evidence, preserves rationale, and unknown ignore refuses', () => {
  const { root, goalId } = fixture();
  const reviewed = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_FINDINGS: '1' });
  const id = reviewed.finding_ids[0];
  assert.equal(gdd(root, ['finding', 'resolve', '--goal', goalId, '--node', id, '--resolution', 'Repaired']).ok, false);
  assert.equal(gdd(root, ['finding', 'resolve', '--goal', goalId, '--node', id, '--resolution', 'Repaired and tested', '--evidence', 'node --test regression.test.mjs']).ok, true);
  assert.equal(graph(root, goalId).nodes.find(n => n.id === id).attributes.adjudication.disposition, 'fixed');
  assert.equal(gdd(root, ['finding', 'ignore', '--goal', goalId, '--node', 'FIND-9999', '--rationale', 'No', '--evidence', 'No']).code, 'no_such_node');
});

// verifies: B-da0626f8, B-7b5636b7, B-08aedf05
test('incomplete reports retain precise diagnostics and focused correction, and stale corrections require fresh review', () => {
  const { root, goalId, reviewer } = fixture();
  const bad = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_INVALID: '1' });
  assert.equal(bad.code, 'certification_report_incomplete', JSON.stringify(bad));
  const fingerprint = bad.details.transcript_fingerprint;
  assert.equal(gdd(root, ['certify', 'run', '--goal', goalId]).code, 'report_correction_required');
  const next = gdd(root, ['next', '--goal', goalId]);
  assert.equal(next.action, 'correct_certification_report');
  assert.ok(next.run.endsWith(`--correct-report ${fingerprint}`));
  assert.equal(graph(root, goalId).nodes.filter(n => n.type === 'review').length, 0);
  const fixed = gdd(root, ['certify', 'run', '--goal', goalId, '--correct-report', fingerprint]);
  assert.equal(fixed.ok, true, JSON.stringify(fixed));
  assert.equal(fixed.verdict, 'PASS');
  assert.equal(fixed.single_pass, true);
  assert.equal(events(root, goalId).filter(e => e.type === 'certification.reviewed').length, 0);
  assert.equal(events(root, goalId).filter(e => e.type === 'certification.answered').length, 1);
  assert.equal(gdd(root, ['certify', 'run', '--goal', goalId, '--correct-report', fingerprint]).code, 'invalid_value');
  const second = fixture();
  const incomplete = gdd(second.root, ['certify', 'run', '--goal', second.goalId], { REVIEW_INVALID: '1' });
  writeFileSync(join(second.root, 'changed.txt'), 'Changed product bytes');
  assert.equal(gdd(second.root, ['behavior', 'capture', '--goal', second.goalId, '--statement', 'Changed product bytes are recorded', '--applies-to', 'changed.txt', '--file-grain', 'changed.txt|a plain data file with no declaration that decides a rule on its own']).ok, true);
  const stale = gdd(second.root, ['certify', 'run', '--goal', second.goalId, '--correct-report', incomplete.details.transcript_fingerprint]);
  assert.equal(stale.code, 'certification_report_stale');
  assert.equal(gdd(second.root, ['certify', 'run', '--goal', second.goalId]).ok, true);
});

// verifies: B-da0626f8, B-7b5636b7, B-08aedf05
test('complete zero-finding review survives a later provider error and stores one single-pass answered round', () => {
  const { root, goalId } = fixture();
  const result = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_EXIT: '1' });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.verdict, 'PASS');
  assert.equal(result.single_pass, true);
  assert.equal(events(root, goalId).filter(e => e.type === 'certification.reviewed').length, 0);
  assert.equal(events(root, goalId).filter(e => e.type === 'certification.answered').length, 1);
});

// verifies: B-da0626f8, B-7b5636b7
test('narrated begin line with a valid frame survives a nonzero exit', () => {
  const { root, goalId } = fixture();
  const result = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_EXIT: '1', REPORT_MODE: 'narrated-begin' });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.verdict, 'PASS');
  assert.equal(result.single_pass, true);
});

// verifies: B-da0626f8, B-08aedf05
test('independent certify normalizes missed-bar FAIL and counts no failed round', () => {
 const {root,goalId}=fixture();
 const reviewed=gdd(root,['certify','run','--goal',goalId],{REVIEW_FINDINGS:'1'});
 const id=reviewed.finding_ids[0];
 assert.equal(gdd(root,['finding','ignore','--goal',goalId,'--node',id,'--rationale','Cannot occur in normal use','--evidence','Checked ordinary product use']).ok,true);
 const certified=gdd(root,['certify','run','--goal',goalId]);
 assert.equal(certified.ok,true,JSON.stringify(certified));assert.equal(certified.verdict,'PASS');assert.equal(certified.raw_verdict,'FAIL');assert.equal(certified.result,'missed_bar');
 const rounds=events(root,goalId).filter(e=>e.type==='certification.answered');assert.equal(rounds.length,1);assert.equal(rounds[0].payload.verdict,'PASS');assert.equal(rounds[0].payload.assessment.report.assessments.length,1);
 assert.equal(graph(root,goalId).nodes.find(n=>n.id===id).status,'ignored');
});
// verifies: B-d7b159f9, B-e5a20a86, B-da0626f8, B-08aedf05
test('incomplete certify is corrected in its own phase without a receipt or charged FAIL',()=>{
 const {root,goalId}=fixture();const review=gdd(root,['certify','run','--goal',goalId],{REVIEW_FINDINGS:'1'});
 gdd(root,['finding','ignore','--goal',goalId,'--node',review.finding_ids[0],'--rationale','Unrealistic condition','--evidence','Observed normal input']);
 const bad=gdd(root,['certify','run','--goal',goalId],{ASSESS_INCOMPLETE:'1'});assert.equal(bad.code,'certification_report_incomplete',JSON.stringify(bad));
 assert.equal(events(root,goalId).filter(e=>e.type==='certification.answered').length,0);assert.equal(existsSync(join(root,'.gdd/.certify-receipts.json')),false);
 const fixed=gdd(root,['certify','run','--goal',goalId,'--correct-report',bad.details.transcript_fingerprint]);assert.equal(fixed.ok,true,JSON.stringify(fixed));assert.equal(fixed.phase,'certify');assert.equal(fixed.verdict,'PASS');
});
// verifies: B-e5a20a86, B-a1038377, B-d7b159f9
test('accepted ignores with findings coverage issue one consumable goal PASS for raw PASS and FAIL',()=>{
 for(const verdict of ['PASS','FAIL']) {
  const {root,goalId}=fixture();
  const review=gdd(root,['certify','run','--goal',goalId],{REVIEW_COUNT:'2'});
  for(const id of review.finding_ids) assert.equal(gdd(root,['finding','ignore','--goal',goalId,'--node',id,'--rationale','Acceptable condition with supported rationale','--evidence','Checked ordinary product use']).ok,true);
  const certified=gdd(root,['certify','run','--goal',goalId],{ASSESS_DISPOSITION:'ignore_accepted',ASSESS_VERDICT:verdict,KNOWN_COVERAGE:'1'});
  assert.equal(certified.ok,true,JSON.stringify(certified));assert.equal(certified.verdict,'PASS');
  assert.equal(certified.raw_verdict,verdict);
  const receipt=JSON.parse(readFileSync(join(root,'.gdd/.certify-receipts.json')))[`${goalId}:${goalId}`];
  assert.ok(receipt.assessment.report.coverage.every(row=>row.result==='findings' && row.finding_refs.length===2));
  const args=['evidence','record','--goal',goalId,'--subject',goalId,'--kind','certification','--verdict','pass','--summary','Accepted ignores independently assessed','--producer','coder','--certifier','independent','--basis','verified','--transcript-fingerprint',certified.transcript_fingerprint];
  const recorded=gdd(root,args);assert.equal(recorded.ok,true,JSON.stringify(recorded));
  assert.equal(gdd(root,[...args,'--operation-id','second-consumption']).code,'receipt_consumed');
  assert.equal(events(root,goalId).filter(e=>e.type==='certification.answered').length,1);
  assert.equal(graph(root,goalId).nodes.filter(n=>n.type==='decision').length,0);
 }
});
// verifies: B-d7b159f9, B-e5a20a86, B-da0626f8, B-7b5636b7
test('supported rejected ignore is retained without verdict and residual defect counts FAIL once',()=>{
 for(const disposition of ['ignore_rejected','still_failing']) {
  const {root,goalId}=fixture();const review=gdd(root,['certify','run','--goal',goalId],{REVIEW_FINDINGS:'1'});const id=review.finding_ids[0];
  const args=disposition==='ignore_rejected'?['finding','ignore','--rationale','Permitted condition']:['finding','resolve','--resolution','Claimed repair'];
  assert.equal(gdd(root,[...args,'--goal',goalId,'--node',id,'--evidence','Observed regression run']).ok,true);
  const result=gdd(root,['certify','run','--goal',goalId],{ASSESS_DISPOSITION:disposition,ASSESS_VERDICT:disposition==='ignore_rejected'?'DEFER':'FAIL'});
  assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.verdict,disposition==='ignore_rejected'?null:'FAIL');
  assert.equal(events(root,goalId).filter(e=>e.type==='certification.answered').length,disposition==='ignore_rejected'?0:1);
  if(disposition==='ignore_rejected') assert.equal(existsSync(join(root,'.gdd/.certify-receipts.json')),false);
 }
});

// verifies: B-f1507ffb
test('a certifier FAIL records each NOT MET id\'s reasons with typed cites on the committed answered event',()=>{
 const {root,goalId}=fixture();const review=gdd(root,['certify','run','--goal',goalId],{REVIEW_FINDINGS:'1'});const id=review.finding_ids[0];
 assert.equal(gdd(root,['finding','resolve','--resolution','Claimed repair','--goal',goalId,'--node',id,'--evidence','Observed regression run']).ok,true);
 const result=gdd(root,['certify','run','--goal',goalId],{ASSESS_DISPOSITION:'still_failing',ASSESS_VERDICT:'FAIL',KNOWN_COVERAGE:'1',COVERAGE_RATIONALE:'  `lib/a.mjs:12` breaks `parseRow`\n'});
 assert.equal(result.verdict,'FAIL',JSON.stringify(result));
 const [answered]=events(root,goalId).filter(e=>e.type==='certification.answered');
 assert.deepEqual(answered.payload.not_met,['SC-0001']);
 assert.deepEqual(Object.keys(answered.payload.reasons),['SC-0001']);
 assert.deepEqual(answered.payload.reasons['SC-0001'],[
  {text:'`lib/a.mjs:12` breaks `parseRow`',cites:[{kind:'path',value:'lib/a.mjs'},{kind:'symbol',value:'parseRow'}],missing:false},
  {text:'Reported defect 0',cites:[],missing:false},
 ]);
});

// verifies: B-d7b159f9, B-e5a20a86, B-da0626f8, B-7b5636b7
test('complete certifier discovery imports the new batch before any verdict and preserves prior assessments',()=>{
 const {root,goalId}=fixture();const first=gdd(root,['certify','run','--goal',goalId],{REVIEW_FINDINGS:'1'});
 gdd(root,['finding','ignore','--goal',goalId,'--node',first.finding_ids[0],'--rationale','Synthetic condition','--evidence','Checked ordinary use']);
 const expanded=gdd(root,['certify','run','--goal',goalId],{REVIEW_FINDINGS:'1',ASSESS_VERDICT:'DEFER'});
 assert.equal(expanded.ok,true,JSON.stringify(expanded));assert.equal(expanded.verdict,null);assert.equal(expanded.phase,'certify');assert.equal(expanded.finding_ids.length,2);
 assert.equal(events(root,goalId).filter(e=>e.type==='certification.answered').length,0);
 const latestReview=graph(root,goalId).nodes.filter(n=>n.type==='review').at(-1);assert.equal(latestReview.attributes.assessments.length,1);
 assert.equal(gdd(root,['certify','run','--goal',goalId]).code,'adjudication_incomplete');
});

// verifies: B-da0626f8, B-d7b159f9, B-e5a20a86, B-08aedf05
test('an early certifier defect cannot hand off unfinished checks, even with DEFER', () => {
  const { root, goalId } = fixture();
  const review = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_FINDINGS: '1' });
  const id = review.finding_ids[0];
  assert.equal(gdd(root, ['finding', 'ignore', '--goal', goalId, '--node', id, '--rationale', 'Synthetic input', '--evidence', 'Normal use checked']).ok, true);
  const partial = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_COUNT: '12', ASSESS_VERDICT: 'DEFER', REPORT_MODE: 'early-stop' });
  assert.equal(partial.code, 'certification_report_incomplete', JSON.stringify(partial));
  assert.ok(partial.details.problems.some(p => p.path === '/coverage' && p.code === 'missing_check'));
  const retained = JSON.parse(readFileSync(join(root, partial.details.report_path)));
  assert.equal(retained.report.findings.length, 12);
  assert.equal(retained.report.assessments.length, 1);
  assert.equal(graph(root, goalId).nodes.filter(n => n.attributes?.review_id).length, 1);
  assert.equal(events(root, goalId).filter(e => e.type === 'certification.answered').length, 0);
  assert.equal(existsSync(join(root, '.gdd/.certify-receipts.json')), false);
  assert.equal(gdd(root, ['next', '--goal', goalId]).action, 'correct_certification_report');
  const corrected = gdd(root, ['certify', 'run', '--goal', goalId, '--correct-report', partial.details.transcript_fingerprint], { REVIEW_COUNT: '12', ASSESS_VERDICT: 'DEFER' });
  assert.equal(corrected.ok, true, JSON.stringify(corrected));
  assert.equal(corrected.verdict, null);
  assert.equal(corrected.finding_ids.length, 13);
  const replacement = JSON.parse(readFileSync(join(root, corrected.report_path)));
  assert.equal(replacement.request.phase, 'certify');
  assert.equal(replacement.request.corrects, partial.details.transcript_fingerprint);
  assert.notEqual(replacement.request.request_id, retained.request.request_id);
  assert.deepEqual(replacement.report.assessments, retained.report.assessments);
  assert.deepEqual(replacement.report.findings, retained.report.findings);
  const seen = readFileSync(join(root, '.gdd/brief-seen.txt'), 'utf8');
  assert.ok(seen.includes('Prior report:'));
  assert.ok(seen.includes(retained.stdout));
  assert.ok(seen.includes('missing_check'));
  assert.equal(gdd(root, ['next', '--goal', goalId]).action, 'adjudicate_finding');
  assert.equal(gdd(root, ['certify', 'run', '--goal', goalId]).code, 'adjudication_incomplete');
  assert.equal(gdd(root, ['certify', 'run', '--goal', goalId, '--correct-report', partial.details.transcript_fingerprint]).ok, false);
  assert.equal(graph(root, goalId).nodes.filter(n => n.attributes?.review_id).length, 13);
});

// verifies: B-da0626f8, B-d7b159f9, B-7b5636b7, B-08aedf05
test('more than ten review findings all reach adjudication without a verdict or duplicate correction import', () => {
  const { root, goalId } = fixture();
  const partial = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_COUNT: '15', REPORT_MODE: 'early-stop' });
  assert.equal(partial.code, 'certification_report_incomplete', JSON.stringify(partial));
  assert.equal(graph(root, goalId).nodes.filter(n => n.attributes?.review_id).length, 0);
  const complete = gdd(root, ['certify', 'run', '--goal', goalId, '--correct-report', partial.details.transcript_fingerprint], { REVIEW_COUNT: '15' });
  assert.equal(complete.ok, true, JSON.stringify(complete));
  assert.equal(new Set(complete.finding_ids).size, 15);
  assert.equal(complete.verdict, null);
  assert.equal(graph(root, goalId).nodes.filter(n => n.attributes?.review_id).length, 15);
  assert.equal(gdd(root, ['certify', 'run', '--goal', goalId, '--correct-report', partial.details.transcript_fingerprint]).ok, false);
  assert.equal(graph(root, goalId).nodes.filter(n => n.attributes?.review_id).length, 15);
  assert.equal(events(root, goalId).filter(e => e.type === 'certification.answered').length, 0);
  assert.equal(existsSync(join(root, '.gdd/.certify-receipts.json')), false);
});

// verifies: B-d7b159f9, B-e5a20a86, B-08aedf05
test('omitting an existing finding never accepts it and an unsupported FAIL consumes no budget', () => {
  for (const mode of ['omit-assessment', 'no-cause']) {
    const { root, goalId } = fixture();
    const review = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_FINDINGS: '1' });
    for (const id of review.finding_ids) {
      if (mode === 'omit-assessment') assert.equal(gdd(root, ['finding', 'ignore', '--goal', goalId, '--node', id, '--rationale', 'Synthetic condition', '--evidence', 'Normal use observed']).ok, true);
      else assert.equal(gdd(root, ['finding', 'resolve', '--goal', goalId, '--node', id, '--resolution', 'Synthetic repair', '--evidence', 'Normal use observed']).ok, true);
    }
    const bad = gdd(root, ['certify', 'run', '--goal', goalId], { REPORT_MODE: mode, ...(mode === 'no-cause' ? { ASSESS_DISPOSITION: 'fixed' } : {}) });
    assert.equal(bad.ok, false, JSON.stringify(bad));
    assert.ok(bad.details.problems.some(p => p.path === (mode === 'omit-assessment' ? '/assessments' : '/proposed_verdict')), JSON.stringify(bad));
    assert.equal(events(root, goalId).filter(e => e.type === 'certification.answered').length, 0);
    assert.equal(graph(root, goalId).nodes.filter(n => n.type === 'decision').length, 0);
    assert.equal(existsSync(join(root, '.gdd/.certify-receipts.json')), false);
    const corrected = gdd(root, ['certify', 'run', '--goal', goalId, '--correct-report', bad.details.transcript_fingerprint], mode === 'no-cause' ? { ASSESS_DISPOSITION: 'fixed', ASSESS_VERDICT: 'PASS' } : {});
    assert.equal(corrected.verdict, 'PASS', JSON.stringify(corrected));
    assert.equal(events(root, goalId).filter(e => e.type === 'certification.answered').length, 1);
  }
});

// verifies: B-da0626f8
test('a certifier report with narration before GDD_REPORT_BEGIN on its line is accepted', () => {
  const { root, goalId } = fixture();
  const result = gdd(root, ['certify', 'run', '--goal', goalId], { REPORT_MODE: 'narrated-begin' });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.result, 'certified', JSON.stringify(result));
  assert.equal(result.verdict, 'PASS');
  assert.equal(result.single_pass, true);
});

// verifies: B-da0626f8, B-08aedf05
test('a new legacy-only reviewer gets a migration diagnostic, correction obligation and no receipt or counted round', () => {
  const { root, goalId, reviewer } = fixture();
  writeFileSync(reviewer, 'console.log("VERDICT: PASS");\n');
  const result = gdd(root, ['certify', 'run', '--goal', goalId]);
  assert.equal(result.code, 'certification_report_incomplete', JSON.stringify(result));
  assert.ok(result.details.problems.some(problem => problem.code === 'missing_frame' && /migrate legacy/.test(problem.message)));
  assert.equal(existsSync(join(root, '.gdd/.certify-receipts.json')), false);
  assert.equal(events(root, goalId).filter(event => event.type === 'certification.answered').length, 0);
  assert.equal(gdd(root, ['next', '--goal', goalId]).action, 'correct_certification_report');
});

// verifies: B-08aedf05, B-da0626f8, B-d7b159f9
test('correction chains preserve twelve observations through two omission attempts in both phases', () => {
  for (const phase of ['review', 'certify']) {
    const { root, goalId } = fixture();
    if (phase === 'certify') {
      const review = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_FINDINGS: '1' });
      assert.equal(gdd(root, ['finding', 'ignore', '--goal', goalId, '--node', review.finding_ids[0], '--rationale', 'Synthetic input', '--evidence', 'Checked normal use']).ok, true);
    }
    const partial = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_COUNT: '12', REPORT_MODE: 'early-stop', ASSESS_VERDICT: 'DEFER' });
    assert.equal(partial.code, 'certification_report_incomplete');
    let fingerprint = partial.details.transcript_fingerprint;
    for (let i = 0; i < 2; i++) {
      const lost = gdd(root, ['certify', 'run', '--goal', goalId, '--correct-report', fingerprint]);
      assert.equal(lost.code, 'certification_report_incomplete', JSON.stringify(lost));
      assert.ok(lost.details.problems.some(p => p.code === 'retained_observation_changed'));
      const stored = JSON.parse(readFileSync(join(root, lost.details.report_path)));
      assert.equal(stored.retained_observations.findings.length, 12);
      assert.equal(stored.retained_observations.assessments.length, phase === 'certify' ? 1 : 0);
      // The importer derives continuity from authenticated transcripts, not this cache.
      stored.retained_observations = { findings: [], assessments: [], coverage: [] };
      writeFileSync(join(root, lost.details.report_path), JSON.stringify(stored));
      fingerprint = lost.details.transcript_fingerprint;
      assert.equal(events(root, goalId).filter(e => e.type === 'certification.answered').length, 0);
      assert.equal(existsSync(join(root, '.gdd/.certify-receipts.json')), false);
    }
    const complete = gdd(root, ['certify', 'run', '--goal', goalId, '--correct-report', fingerprint], { REVIEW_COUNT: '12', ASSESS_VERDICT: 'DEFER', REPORT_MODE: 'correct-coverage' });
    assert.equal(complete.ok, true, JSON.stringify(complete));
    assert.equal(complete.verdict, null);
    assert.equal(complete.finding_ids.length, phase === 'certify' ? 13 : 12);
    assert.equal(events(root, goalId).filter(e => e.type === 'certification.answered').length, 0);
    assert.equal(gdd(root, ['certify', 'run', '--goal', goalId, '--correct-report', fingerprint]).code, 'invalid_value');
  }
});
// verifies: B-7f9798fe, B-1f2cb8d1, B-5ee48c5d, B-9af66546
test('framed receipts exclude artificial scope decisions and retain real commentary decisions on either side', () => {
  for (const placement of ['before', 'after', 'both', 'none']) {
    const { root, goalId, reviewer } = fixture();
    const before = 'Scope gaps (for decision)\n- A real scope gap\nWording corrections\n- Outcome changes meaning "A revised outcome"\nAMENDMENT EVT-9001: SERVES — Real judgment before\n';
    const after = 'Scope gaps (for decision)\n- Another real scope gap\nWording corrections\n- Outcome changes meaning "Another revised outcome"\nAMENDMENT EVT-9002: SERVES — Real judgment after\n';
    const prefix = placement === 'none' ? 'Scope gaps (for decision)\n(none)\n' : ['before', 'both'].includes(placement) ? before : '';
    const suffix = ['after', 'both'].includes(placement) ? after : '';
    writeFileSync(reviewer, `console.log(${JSON.stringify(prefix)});\n` + readFileSync(reviewer, 'utf8') + `\nconsole.log(${JSON.stringify(suffix)});\n`);
    assert.equal(gdd(root, ['certify', 'run', '--goal', goalId]).ok, true);
    const result = gdd(root, ['certify', 'run', '--goal', goalId]);
    assert.equal(result.verdict, 'PASS', JSON.stringify(result));
    const receipt = JSON.parse(readFileSync(join(root, '.gdd/.certify-receipts.json')))[`${goalId}:${goalId}`];
    const count = placement === 'none' ? 0 : placement === 'both' ? 2 : 1;
    assert.equal(receipt.scope_gaps.length, count);
    // The legacy wording reader keeps adjacent prose as an unreadable correction.
    assert.equal(receipt.wording_corrections.filter(row => row.subject_id === 'Outcome').length, count);
    assert.equal(receipt.amendment_verdicts.length, count);
    const recorded = gdd(root, ['evidence', 'record', '--goal', goalId, '--subject', goalId, '--kind', 'certification', '--verdict', 'pass', '--summary', 'Frame exclusion preserves actual human decisions', '--producer', 'coder', '--certifier', 'independent', '--basis', 'verified', '--transcript-fingerprint', receipt.transcript_fingerprint]);
    assert.equal(recorded.ok, true, JSON.stringify(recorded));
    const decisions = graph(root, goalId).nodes.filter(node => node.type === 'decision');
    assert.equal(decisions.filter(node => node.attributes.scope_gap).length, count);
    assert.equal(decisions.filter(node => node.attributes.correction?.subject_id === 'Outcome').length, count);
    if (count === 0) assert.deepEqual(decisions, []);
  }
});

// verifies: B-08aedf05, B-a1038377, B-1f2cb8d1, B-5ee48c5d, B-31af6fc8, B-2509674a, B-81af7f1c
test('auxiliary continuity authenticates both phases through failed corrections, receipt consumption and replay', () => {
  const prose = '\nScope gaps (for decision)\n- Ordinary input omitted from scope\n\nMinor findings (non-blocking)\n- Minor display defect\n\nNotes (non-blocking)\n- Independent review note\n\nOut of envelope (non-blocking)\n- ENV-browser: unsupported browser\n\nWording corrections\n- Outcome changes meaning "Revised product purpose"\n\nAMENDMENT EVT-9001: SERVES — Independent amendment judgment\n';
  for (const phase of ['review', 'certify']) {
    const { root, goalId, reviewer } = fixture();
    writeFileSync(reviewer, readFileSync(reviewer, 'utf8') + `\nif (process.env.AUXILIARY === '1') console.log(${JSON.stringify(prose)});\n`);
    const args = ['certify', 'run', '--goal', goalId];
    if (phase === 'certify') {
      const initial = gdd(root, args, { AUXILIARY: '1', REVIEW_FINDINGS: '1' });
      assert.equal(initial.ok, true, JSON.stringify(initial));
      for (const id of initial.finding_ids) assert.equal(gdd(root, ['finding', 'ignore', '--goal', goalId, '--node', id, '--rationale', 'Synthetic condition', '--evidence', 'Checked normal use']).ok, true);
    }
    let partial = gdd(root, args, { REVIEW_INVALID: '1', ...(phase === 'review' ? { AUXILIARY: '1' } : {}) });
    assert.equal(partial.code, 'certification_report_incomplete');
    let previous = partial.details.transcript_fingerprint;
    // A failed replacement that contains no auxiliary text still owes every original observation.
    partial = gdd(root, [...args, '--correct-report', previous], { REVIEW_INVALID: '1' });
    assert.equal(partial.code, 'certification_report_incomplete');
    const artifact = JSON.parse(readFileSync(join(root, partial.details.report_path)));
    assert.equal(artifact.retained_observations.auxiliary.length, 6);
    // Editable cached observations cannot rewrite authenticated transcript-derived continuity.
    artifact.retained_observations.auxiliary = [];
    writeFileSync(join(root, partial.details.report_path), JSON.stringify(artifact));
    previous = partial.details.transcript_fingerprint;
    const corrected = gdd(root, [...args, '--correct-report', previous]);
    assert.equal(corrected.ok, true, JSON.stringify(corrected));
    assert.equal(gdd(root, [...args, '--correct-report', previous]).code, 'invalid_value');
    if (phase === 'review') assert.equal(corrected.verdict, 'PASS');
    const receiptPath = join(root, '.gdd/.certify-receipts.json');
    const receipts = JSON.parse(readFileSync(receiptPath));
    const receipt = receipts[`${goalId}:${goalId}`];
    for (const section of ['scope_gaps', 'minor_findings', 'notes', 'out_of_envelope', 'wording_corrections', 'amendment_verdicts']) assert.equal(receipt[section].length, 1, section);
    assert.equal(receipt.assessment.auxiliary.length, 6);
    assert.equal(new Set(receipt.assessment.auxiliary.map(row => row.request_id)).size, 1);
    const evidenceArgs = ['evidence', 'record', '--goal', goalId, '--subject', goalId, '--kind', 'certification', '--verdict', 'pass', '--summary', 'Retained auxiliary assessment', '--producer', 'coder', '--certifier', 'independent', '--basis', 'verified', '--transcript-fingerprint', receipt.transcript_fingerprint];
    receipts[`${goalId}:${goalId}`] = { ...receipt, scope_gaps: [] };
    writeFileSync(receiptPath, JSON.stringify(receipts));
    assert.equal(gdd(root, evidenceArgs).code, 'receipt_tampered');
    receipts[`${goalId}:${goalId}`] = receipt;
    writeFileSync(receiptPath, JSON.stringify(receipts));
    const recorded = gdd(root, [...evidenceArgs, '--operation-id', 'retain-auxiliary']);
    assert.equal(recorded.ok, true, JSON.stringify(recorded));
    assert.equal(gdd(root, [...evidenceArgs, '--operation-id', 'retain-auxiliary']).ok, true);
    const decisions = graph(root, goalId).nodes.filter(node => node.type === 'decision');
    assert.equal(decisions.filter(node => node.attributes.scope_gap).length, 1);
    assert.equal(decisions.filter(node => node.attributes.correction).length, 1);
    assert.equal(events(root, goalId).filter(event => event.type === 'certification.answered').length, 1);
    assert.equal(graph(root, goalId).nodes.filter(node => node.type === 'finding' && node.attributes.round).length, 1);
  }
});

// verifies: B-08aedf05, B-a1038377, B-2509674a
test('supported auxiliary replacements remain attributable across a failed attempt and phase transition', () => {
  for (const phase of ['review', 'certify']) {
    const { root, goalId, reviewer } = fixture();
    let source = readFileSync(reviewer, 'utf8');
    const outputMarker = "console.log((process.env.REPORT_MODE === 'narrated-begin'";
    const outputAt = source.lastIndexOf(outputMarker);
    source = source.slice(0, outputAt) + source.slice(outputAt).replace(outputMarker, `if (process.env.REPLACE_NOTE === '1') {
  const retained = JSON.parse(text.split('Retained observations from all attempts:\\n')[1].split('\\nDiagnostics:')[0]);
  const note = retained.auxiliary.find(row => row.section === 'notes');
  response.corrections = [{ section: 'auxiliary', reference: note.reference, rationale: 'Independent rerun disproves the earlier note', evidence: [evidence] }];
}
${outputMarker}`);
    source += `\nif (process.env.OLD_NOTE === '1') console.log('Notes (non-blocking)\\nOriginal disputed note');\nif (process.env.REPLACE_NOTE === '1') console.log('Notes (non-blocking)\\nCorrected independent note');\n`;
    writeFileSync(reviewer, source);
    const args = ['certify', 'run', '--goal', goalId];
    if (phase === 'certify') {
      const initial = gdd(root, args, { REVIEW_FINDINGS: '1' });
      assert.equal(initial.ok, true, JSON.stringify(initial));
      for (const id of initial.finding_ids) assert.equal(gdd(root, ['finding', 'ignore', '--goal', goalId, '--node', id, '--rationale', 'Synthetic condition', '--evidence', 'Checked normal use']).ok, true);
    }
    const original = gdd(root, args, { REVIEW_INVALID: '1', OLD_NOTE: '1' });
    assert.equal(original.code, 'certification_report_incomplete');
    const failed = gdd(root, [...args, '--correct-report', original.details.transcript_fingerprint], { REVIEW_INVALID: '1', REPLACE_NOTE: '1' });
    assert.equal(failed.code, 'certification_report_incomplete');
    const failedArtifact = JSON.parse(readFileSync(join(root, failed.details.report_path)));
    assert.equal(failedArtifact.report.corrections.length, 1);
    assert.ok(failedArtifact.retained_observations.auxiliary.some(row => row.value === 'Original disputed note'));
    const corrected = gdd(root, [...args, '--correct-report', failed.details.transcript_fingerprint], { REPLACE_NOTE: '1' });
    assert.equal(corrected.ok, true, JSON.stringify(corrected));
    if (phase === 'review') assert.equal(corrected.verdict, 'PASS');
    const receipt = JSON.parse(readFileSync(join(root, '.gdd/.certify-receipts.json')))[`${goalId}:${goalId}`];
    assert.deepEqual(receipt.notes, ['Corrected independent note']);
    const retained = receipt.assessment.auxiliary;
    assert.equal(retained.length, 1);
    assert.equal(retained[0].request_id, failedArtifact.request.request_id);
    // The first failed replacement's observation survives; the later supported withdrawal
    // remains in the authenticated raw report even when the corrected note is unchanged.
    const assessed = events(root, goalId).findLast(event => event.type === 'certification.assessed');
    if (phase === 'certify') assert.equal(assessed.payload.report.corrections[0].reference, failedArtifact.report.corrections[0].reference);
  }
});

// verifies: B-08aedf05, B-6b88b770, B-a1038377
test('ordinary certification settles repaired review gaps without a false FAIL or duplicate findings', () => {
  const { root, goalId, reviewer } = fixture();
  let source = readFileSync(reviewer, 'utf8');
  source = source.replace("if(process.env.REVIEW_INVALID", `if (request.phase === 'certify') {
  const marker = 'Auxiliary observations retained from the completed review (omission carries them forward):\\n';
  const retained = JSON.parse(text.split(marker)[1].split('\\n]\\n')[0] + '\\n]');
  response.corrections = retained.map(row => ({section:'auxiliary',reference:row.reference,rationale:'Independent code and controller record inspection confirms repair',evidence:[evidence]}));
}
if(process.env.REVIEW_INVALID`);
  source += `\nif (request.phase === 'review') console.log('Gaps routed back\\n- coder: missing regression\\n- reviewer: missing independent assessment\\n- unknown owner requires inspection');\n`;
  writeFileSync(reviewer, source);
  const args = ['certify', 'run', '--goal', goalId];
  const reviewed = gdd(root, args, { REVIEW_FINDINGS: '1' });
  assert.equal(reviewed.result, 'adjudication_required');
  assert.equal(gdd(root, ['finding', 'resolve', '--goal', goalId, '--node', reviewed.finding_ids[0], '--resolution', 'Repaired and supplied regression evidence', '--evidence', 'controller record']).ok, true);
  const certified = gdd(root, args, { ASSESS_DISPOSITION: 'fixed', ASSESS_VERDICT: 'PASS' });
  assert.equal(certified.ok, true, JSON.stringify(certified));
  assert.equal(certified.verdict, 'PASS');
  const brief = readFileSync(join(root, '.gdd/brief-seen.txt'), 'utf8');
  assert.match(brief, /ordinary certification.*corrections/);
  const assessed = events(root, goalId).findLast(event => event.type === 'certification.assessed');
  assert.equal(assessed.payload.request.corrects, null);
  assert.equal(assessed.payload.report.corrections.length, 3);
  assert.deepEqual(assessed.payload.auxiliary, []);
  const receipt = JSON.parse(readFileSync(join(root, '.gdd/.certify-receipts.json')))[`${goalId}:${goalId}`];
  assert.deepEqual(receipt.gaps, []);
  const recorded = gdd(root, ['evidence', 'record', '--goal', goalId, '--subject', goalId, '--kind', 'certification', '--verdict', 'pass', '--summary', 'Independent repaired gap assessment', '--producer', 'coder', '--certifier', 'independent', '--basis', 'verified', '--transcript-fingerprint', certified.transcript_fingerprint]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  assert.equal(graph(root, goalId).nodes.filter(node => node.type === 'finding').length, 1);
});

// verifies: B-08aedf05, B-e5a20a86
test('auxiliary review observations survive a certifier discovery handoff to coder adjudication', () => {
  const { root, goalId, reviewer } = fixture();
  writeFileSync(reviewer, readFileSync(reviewer, 'utf8') + "\nif(process.env.AUXILIARY==='1') console.log('Notes (non-blocking)\\nObservation before discovery');\n");
  const args = ['certify', 'run', '--goal', goalId];
  const initial = gdd(root, args, { AUXILIARY: '1', REVIEW_FINDINGS: '1' });
  assert.equal(initial.ok, true, JSON.stringify(initial));
  for (const id of initial.finding_ids) assert.equal(gdd(root, ['finding', 'ignore', '--goal', goalId, '--node', id, '--rationale', 'The initial input is synthetic', '--evidence', 'Checked normal product use']).ok, true);
  const discovery = gdd(root, args, { REVIEW_FINDINGS: '1', ASSESS_VERDICT: 'DEFER' });
  assert.equal(discovery.ok, true, JSON.stringify(discovery));
  assert.equal(discovery.verdict, null);
  for (const id of discovery.finding_ids) {
    if (graph(root, goalId).nodes.find(node => node.id === id)?.status === 'pending') {
      assert.equal(gdd(root, ['finding', 'ignore', '--goal', goalId, '--node', id, '--rationale', 'The input is synthetic', '--evidence', 'Checked normal product use']).ok, true);
    }
  }
  assert.equal(gdd(root, args).verdict, 'PASS');
  const receipt = JSON.parse(readFileSync(join(root, '.gdd/.certify-receipts.json')))[`${goalId}:${goalId}`];
  assert.deepEqual(receipt.notes, ['Observation before discovery']);
});

// verifies: B-346ba2a4
test('follow-up certification brief names each supplied finding with the checks it claims', () => {
  const { root, goalId } = fixture();
  const reviewed = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_FINDINGS: '1' });
  assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
  const first = readFileSync(join(root, '.gdd/brief-seen.txt'), 'utf8');
  assert.ok(first.includes('a supplied finding id: (none supplied).'));
  const findingId = reviewed.finding_ids[0];
  assert.equal(gdd(root, ['finding', 'ignore', '--goal', goalId, '--node', findingId, '--rationale', 'Fixture disputes realistic use', '--evidence', 'Fixture command']).ok, true);
  const assessed = gdd(root, ['certify', 'run', '--goal', goalId]);
  assert.equal(assessed.ok, true, JSON.stringify(assessed));
  const seen = readFileSync(join(root, '.gdd/brief-seen.txt'), 'utf8');
  const request = JSON.parse(seen.split('\n')[seen.split('\n').indexOf('Report request:') + 1]);
  assert.deepEqual(request.finding_ids, [findingId]);
  assert.match(seen, new RegExp(`a supplied finding id: ${findingId} \\(claims SC-\\d{4}[^)]*\\)\\.`));
  assert.ok(seen.includes("A named finding must claim that row's check_id."));
});

// verifies: B-81860cdf
test('certify phase requests only checks still on the goal and refuses a finding check it cannot recognize', () => {
  const seenRequest = root => {
    const seen = readFileSync(join(root, '.gdd/brief-seen.txt'), 'utf8').split('\n');
    return JSON.parse(seen[seen.indexOf('Report request:') + 1]);
  };
  const setFindingChecks = (root, goalId, findingId, checks) => {
    const path = join(root, '.gdd/goals', goalId, 'graph.json');
    const stored = JSON.parse(readFileSync(path, 'utf8'));
    const { attributes } = stored.nodes.find(node => node.id === findingId);
    if (checks === undefined) delete attributes.check_ids;
    else attributes.check_ids = checks;
    writeFileSync(path, `${JSON.stringify(stored, null, 2)}\n`);
    return attributes;
  };
  const namedOutcome = (root, goalId, areaId, statement) => {
    const outcome = gdd(root, ['outcome', 'propose', '--statement', statement, '--area', areaId, '--standing']);
    assert.equal(outcome.ok, true, JSON.stringify(outcome));
    assert.equal(gdd(root, ['outcome', 'confirm', '--outcome', outcome.outcome_id, '--approved-by', 'fixture-author']).ok, true);
    assert.equal(gdd(root, ['goal', 'amend', '--goal', goalId, '--outcome-id', outcome.outcome_id, '--approved-by', 'fixture-author']).ok, true);
    return outcome.outcome_id;
  };
  const newArea = root => {
    const area = gdd(root, ['area', 'propose', '--name', 'Review outcomes']);
    assert.equal(area.ok, true, JSON.stringify(area));
    assert.equal(gdd(root, ['area', 'confirm', '--area', area.area_id, '--approved-by', 'fixture-author']).ok, true);
    return area.area_id;
  };
  const args = goalId => ['certify', 'run', '--goal', goalId];
  const ignore = (root, goalId, findingId) => assert.equal(gdd(root, ['finding', 'ignore', '--goal', goalId, '--node', findingId, '--rationale', 'Fixture disputes realistic use', '--evidence', 'Fixture command']).ok, true);

  // An outcome withdrawn after a finding claimed it is not requested; an unknown id refuses by name.
  {
    const { root, goalId } = fixture();
    const areaId = newArea(root);
    const withdrawn = namedOutcome(root, goalId, areaId, 'Users complete the withdrawn work.');
    const kept = namedOutcome(root, goalId, areaId, 'Users complete the requested work.');
    const reviewed = gdd(root, args(goalId), { REVIEW_FINDINGS: '1', IMPACT_TARGET: kept });
    assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
    const [findingId] = reviewed.finding_ids;
    ignore(root, goalId, findingId);
    assert.equal(gdd(root, ['goal', 'amend', '--goal', goalId, '--withdraw-outcome-id', withdrawn, '--approved-by', 'fixture-author']).ok, true);
    const rereviewed = gdd(root, args(goalId), { IMPACT_TARGET: kept });
    assert.equal(rereviewed.ok, true, JSON.stringify(rereviewed));
    assert.equal(rereviewed.phase, 'review');

    const claimed = graph(root, goalId).nodes.find(node => node.id === findingId).attributes.check_ids;
    assert.ok(claimed.includes(withdrawn));
    setFindingChecks(root, goalId, findingId, [...claimed, 'SC-9999']);
    const refused = gdd(root, args(goalId), { IMPACT_TARGET: kept });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'finding_check_unknown');
    assert.match(refused.message, new RegExp(`${findingId}.*SC-9999`));
    assert.deepEqual(refused.details, { finding_id: findingId, check_id: 'SC-9999' });
    setFindingChecks(root, goalId, findingId, claimed);

    const assessed = gdd(root, args(goalId), { IMPACT_TARGET: kept });
    assert.equal(assessed.ok, true, JSON.stringify(assessed));
    assert.equal(assessed.phase, 'certify');
    assert.equal(assessed.verdict, 'PASS');
    const { check_ids: requested } = seenRequest(root);
    assert.ok(requested.includes(kept));
    assert.ok(!requested.includes(withdrawn));
  }

  // A named outcome the brief cannot read stays refused rather than silently unrequested.
  {
    const { root, goalId } = fixture();
    const kept = namedOutcome(root, goalId, newArea(root), 'Users complete the requested work.');
    const reviewed = gdd(root, args(goalId), { REVIEW_FINDINGS: '1', IMPACT_TARGET: kept });
    assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
    ignore(root, goalId, reviewed.finding_ids[0]);
    const unread = 'O-00000000';
    const goalPath = join(root, '.gdd/goals', goalId, 'goal.json');
    const stored = JSON.parse(readFileSync(goalPath, 'utf8'));
    setFindingChecks(root, goalId, reviewed.finding_ids[0], [unread]);
    writeFileSync(goalPath, `${JSON.stringify({ ...stored, outcomes: [...stored.outcomes, unread] }, null, 2)}\n`);
    assert.equal(gdd(root, args(goalId), { IMPACT_TARGET: kept }).phase, 'review');
    const refused = gdd(root, args(goalId), { IMPACT_TARGET: kept });
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.code, 'finding_check_unknown');
    assert.deepEqual(refused.details, { finding_id: reviewed.finding_ids[0], check_id: unread });
  }

  // A finding with no check ids adds none.
  {
    const { root, goalId } = fixture();
    const reviewed = gdd(root, args(goalId), { REVIEW_FINDINGS: '1' });
    assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
    const [findingId] = reviewed.finding_ids;
    ignore(root, goalId, findingId);
    const reviewedChecks = seenRequest(root).check_ids;
    setFindingChecks(root, goalId, findingId, undefined);
    const assessed = gdd(root, args(goalId));
    assert.equal(assessed.ok, true, JSON.stringify(assessed));
    assert.equal(assessed.phase, 'certify');
    assert.equal(assessed.verdict, 'PASS');
    assert.deepEqual(seenRequest(root).check_ids, reviewedChecks);
    assert.deepEqual(seenRequest(root).finding_ids, [findingId]);
  }
});

// verifies: B-ab2d2fdf, B-da0626f8, B-e5a20a86, B-814160b3
test('every brief outcome is a mandatory check and valid impact target in both passes', () => {
  for (const mode of ['proposed', 'confirmed source', 'named', 'named and source']) {
    const { root, goalId } = fixture();
    const area = gdd(root, ['area', 'propose', '--name', 'Review outcomes']);
    assert.equal(area.ok, true, JSON.stringify(area));
    assert.equal(gdd(root, ['area', 'confirm', '--area', area.area_id, '--approved-by', 'fixture-author']).ok, true);
    const outcome = gdd(root, ['outcome', 'propose', '--statement', 'Users complete the requested work.', '--area', area.area_id, ...(mode === 'named' ? ['--standing'] : ['--goal', goalId])]);
    assert.equal(outcome.ok, true, JSON.stringify(outcome));
    const target = outcome.outcome_id;
    if (mode !== 'proposed') assert.equal(gdd(root, ['outcome', 'confirm', '--outcome', target, '--approved-by', 'fixture-author']).ok, true);
    if (mode.startsWith('named')) assert.equal(gdd(root, ['goal', 'amend', '--goal', goalId, '--outcome-id', target, '--approved-by', 'fixture-author']).ok, true);
    const reviewed = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_FINDINGS: '1', IMPACT_TARGET: target });
    assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
    assert.equal(reviewed.phase, 'review');
    const seen = readFileSync(join(root, '.gdd/brief-seen.txt'), 'utf8');
    const request = JSON.parse(seen.split('\n')[seen.split('\n').indexOf('Report request:') + 1]);
    assert.equal(request.check_ids.filter(id => id === target).length, 1, mode);
    assert.ok(!request.check_ids.includes(goalId), mode);
    assert.ok(seen.split("\n").includes(`- Users complete the requested work. (${target}) (${mode === "proposed" ? "proposed — a person confirms it at acceptance" : "confirmed"}) — Users complete the requested work.`), mode);
    assert.ok(seen.includes(`Impact targets: ${target}.`), mode);
    assert.equal(gdd(root, ['finding', 'ignore', '--goal', goalId, '--node', reviewed.finding_ids[0], '--rationale', 'Fixture disputes realistic use', '--evidence', 'Fixture command']).ok, true);
    const assessed = gdd(root, ['certify', 'run', '--goal', goalId], { IMPACT_TARGET: target });
    assert.equal(assessed.ok, true, JSON.stringify(assessed));
    assert.equal(assessed.phase, 'certify');
    assert.equal(assessed.verdict, 'PASS');
    const event = events(root, goalId).findLast(row => row.type === 'certification.assessed');
    assert.ok(event.payload.request.check_ids.includes(target), mode);
  }
});

// verifies: B-ab2d2fdf, B-da0626f8, B-814160b3
test('omitting a source-linked outcome check is incomplete in either pass', () => {
  for (const phase of ['review', 'certify']) {
    const { root, goalId } = fixture();
    const area = gdd(root, ['area', 'propose', '--name', 'Mandatory outcomes']);
    assert.equal(area.ok, true, JSON.stringify(area));
    assert.equal(gdd(root, ['area', 'confirm', '--area', area.area_id, '--approved-by', 'fixture-author']).ok, true);
    const outcome = gdd(root, ['outcome', 'propose', '--statement', 'Users get a complete assessment.', '--area', area.area_id, '--goal', goalId]);
    assert.equal(outcome.ok, true, JSON.stringify(outcome));
    if (phase === 'certify') {
      const initial = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_FINDINGS: '1', IMPACT_TARGET: outcome.outcome_id });
      assert.equal(initial.phase, 'review');
      for (const id of initial.finding_ids) assert.equal(gdd(root, ['finding', 'ignore', '--goal', goalId, '--node', id, '--rationale', 'Synthetic condition', '--evidence', 'Checked normal use']).ok, true);
    }
    const result = gdd(root, ['certify', 'run', '--goal', goalId], { OMIT_CHECK: outcome.outcome_id, IMPACT_TARGET: outcome.outcome_id });
    assert.equal(result.code, 'certification_report_incomplete', JSON.stringify(result));
    assert.ok(result.details.problems.some(row => row.code === 'missing_check' && row.message.includes(outcome.outcome_id)), JSON.stringify(result));
    assert.equal(events(root, goalId).filter(row => row.type === 'certification.answered').length, 0);
  }
});

// verifies: B-fe00ae05, B-741b00b7, B-b65aa9ac
test('selected certification route executes initial review and independent assessment without nested advisor admission', () => {
  const f = certificationReadyFixture();
  const before = gdd(f.root, ['next', '--goal', f.goalId]);
  assert.equal(before.action, 'certify_goal');
  const first = executeSelected(f, { REVIEW_FINDINGS: '1' });
  assert.equal(first.selected.action, 'certify_goal');
  assert.equal(first.selected.role, 'certifier');
  assert.equal(first.selected.capability, null);
  assert.equal(first.selected.run, `./gdd certify run --goal ${f.goalId}`);
  assert.equal(first.result.ok, true, JSON.stringify(first.result));
  assert.equal(first.result.verdict, null);
  for (const id of first.result.finding_ids) assert.equal(gdd(f.root, ['finding', 'ignore', '--goal', f.goalId, '--node', id, '--rationale', 'Synthetic condition', '--evidence', 'Checked normal use']).ok, true);
  const second = executeSelected(f);
  assert.equal(second.selected.action, 'certify_goal');
  assert.equal(second.selected.role, 'certifier');
  assert.equal(second.result.ok, true, JSON.stringify(second.result));
  assert.equal(second.result.verdict, 'PASS');
  const history = events(f.root, f.goalId);
  assert.equal(history.filter(row => row.type === 'certification.reviewed').length, 1);
  assert.equal(history.filter(row => row.type === 'certification.assessed').length, 1);
  assert.equal(history.filter(row => row.type === 'run.started').length, 0);
});

// verifies: B-fe00ae05
test('a live certify run receipt selects recording that certification, never another certifier run', () => {
  const f = certificationReadyFixture();
  const certified = executeSelected(f);
  assert.equal(certified.result.verdict, 'PASS', JSON.stringify(certified.result));
  const started = () => events(f.root, f.goalId).filter(row => row.type === 'certify.started').length;
  const runs = started();
  const next = gdd(f.root, ['next', '--goal', f.goalId]);
  assert.equal(next.action, 'record_certification', JSON.stringify(next));
  assert.equal(next.run, null);
  assert.equal(next.role, null);
  assert.equal(next.verdict, 'PASS');
  assert.equal(next.transcript_fingerprint, certified.result.transcript_fingerprint);
  assert.ok(next.record.startsWith(`./gdd evidence record --goal ${f.goalId} --subject ${f.goalId} --kind certification --verdict pass --transcript-fingerprint ${certified.result.transcript_fingerprint} `), next.record);
  const receiptsPath = join(f.root, '.gdd/.certify-receipts.json');
  const live = readFileSync(receiptsPath, 'utf8');
  const receipts = JSON.parse(live);
  receipts[`${f.goalId}:${f.goalId}`].expires_at = '2000-01-01T00:00:00.000Z';
  writeFileSync(receiptsPath, JSON.stringify(receipts));
  assert.equal(gdd(f.root, ['next', '--goal', f.goalId]).action, 'certify_goal', 'an expired receipt is no longer the pending step');
  receipts[`${f.goalId}:${f.goalId}`].expires_at = 'not a time';
  writeFileSync(receiptsPath, JSON.stringify(receipts));
  assert.equal(gdd(f.root, ['next', '--goal', f.goalId]).action, 'certify_goal', 'an unrecognized expiry is no live receipt');
  writeFileSync(receiptsPath, live);
  const recorded = gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', f.goalId, '--kind', 'certification', '--verdict', 'pass', '--transcript-fingerprint', next.transcript_fingerprint, '--producer', 'coder-test', '--certifier', 'fixture', '--summary', 'Recorded from the live receipt', '--basis', 'verified']);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  const after = gdd(f.root, ['next', '--goal', f.goalId]);
  assert.notEqual(after.action, 'certify_goal');
  assert.notEqual(after.action, 'record_certification');
  assert.ok(!gdd(f.root, ['status', '--goal', f.goalId]).failing.some(row => row.id === 'certification_required'));
  assert.equal(started(), runs);
});

// verifies: B-fe00ae05
test('a live receipt newer than recorded certification selects recording it, never close_goal', () => {
  const f = certificationReadyFixture();
  const older = executeSelected(f);
  assert.equal(certificationEvidence(f, older.result.transcript_fingerprint).ok, true);
  assert.deepEqual(gdd(f.root, ['status', '--goal', f.goalId]).failing, []);
  const again = gdd(f.root, ['certify', 'run', '--goal', f.goalId]);
  const newer = again.verdict ? again : gdd(f.root, ['certify', 'run', '--goal', f.goalId]);
  assert.equal(newer.verdict, 'PASS', JSON.stringify(newer));
  const next = gdd(f.root, ['next', '--goal', f.goalId]);
  assert.equal(next.action, 'record_certification', JSON.stringify(next));
  assert.equal(next.transcript_fingerprint, newer.transcript_fingerprint);
  assert.equal(certificationEvidence(f, next.transcript_fingerprint).ok, true);
  assert.notEqual(gdd(f.root, ['next', '--goal', f.goalId]).action, 'record_certification', 'a consumed receipt is no longer pending');
});

function receiptEdit(f, change) {
  const path = join(f.root, '.gdd/.certify-receipts.json');
  const receipts = JSON.parse(readFileSync(path, 'utf8'));
  change(receipts[`${f.goalId}:${f.goalId}`]);
  writeFileSync(path, JSON.stringify(receipts));
}
function recertifiedFixture() {
  const f = certificationReadyFixture();
  assert.equal(certificationEvidence(f, executeSelected(f).result.transcript_fingerprint).ok, true);
  const again = gdd(f.root, ['certify', 'run', '--goal', f.goalId]);
  if (!again.verdict) gdd(f.root, ['certify', 'run', '--goal', f.goalId]);
  return f;
}

// verifies: B-fe00ae05
test('a live receipt that cannot be dated against recorded certification falls back to certify run', () => {
  const f = recertifiedFixture();
  for (const created_at of [undefined, 'not a time', 7]) {
    receiptEdit(f, receipt => { receipt.created_at = created_at; });
    assert.equal(gdd(f.root, ['next', '--goal', f.goalId]).action, 'certify_goal', String(created_at));
  }
  receiptEdit(f, receipt => { receipt.created_at = '2000-01-01T00:00:00.000Z'; });
  assert.equal(gdd(f.root, ['next', '--goal', f.goalId]).action, 'close_goal', 'older than the record: already superseded');
});

// verifies: B-fe00ae05
test('a live PASS for older product code recertifies, while a FAIL or a records-only move stays pending', () => {
  const f = certificationReadyFixture();
  executeSelected(f);
  const git = (...args) => execFileSync('git', ['-C', f.root, '-c', 'user.email=fixture@example.test', '-c', 'user.name=Fixture', ...args], { encoding: 'utf8' });
  const action = () => gdd(f.root, ['next', '--goal', f.goalId]).action;
  git('add', '-A'); git('commit', '-qm', 'records', '--allow-empty');
  const head = git('rev-parse', 'HEAD').trim();
  receiptEdit(f, receipt => { receipt.head_commit = head; });
  const projection = `.gdd/goals/${f.goalId}/goal.md`;
  writeFileSync(join(f.root, projection), `${readFileSync(join(f.root, projection), 'utf8')}\n`);
  git('add', projection); git('commit', '-qm', 'records only');
  assert.equal(action(), 'record_certification', 'bookkeeping alone does not stale a receipt');
  writeFileSync(join(f.root, 'product-change.mjs'), 'export const moved = 1;\n');
  git('add', 'product-change.mjs'); git('commit', '-qm', 'product');
  assert.equal(action(), 'certify_goal');
  receiptEdit(f, receipt => { receipt.verdict = 'FAIL'; });
  assert.equal(action(), 'record_certification', 'a FAIL keeps its gaps owed');
  receiptEdit(f, receipt => { receipt.verdict = 'PASS'; receipt.head_commit = '--output=x'; });
  assert.equal(action(), 'certify_goal', 'an unrecognized commit form describes no known code');
  receiptEdit(f, receipt => { receipt.head_commit = '0'.repeat(40); });
  assert.equal(action(), 'certify_goal', 'a commit git cannot compare describes no known code');
  receiptEdit(f, receipt => { receipt.head_commit = null; });
  assert.equal(action(), 'record_certification', 'outside git a receipt names null');
  receiptEdit(f, receipt => { delete receipt.head_commit; });
  assert.equal(action(), 'certify_goal', 'no head_commit key at all is a shape this controller never wrote');
});

function certificationEvidence(f, fingerprintValue) {
  return gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', f.goalId, '--kind', 'certification', '--verdict', 'pass', '--transcript-fingerprint', fingerprintValue,
    '--producer', 'coder-test', '--certifier', 'fixture', '--summary', 'Recorded from the live receipt', '--basis', 'verified']);
}

// verifies: B-8df4ebe5
test('a new certification receipt carries a nonce and issued_at, and one written before them still verifies', () => {
  const fresh = certificationReadyFixture();
  const issued = executeSelected(fresh);
  assert.equal(issued.result.verdict, 'PASS', JSON.stringify(issued.result));
  const receiptsPath = join(fresh.root, '.gdd/.certify-receipts.json');
  const receipt = JSON.parse(readFileSync(receiptsPath, 'utf8'))[`${fresh.goalId}:${fresh.goalId}`];
  assert.match(receipt.nonce, /^[0-9a-f]{32}$/);
  assert.equal(receipt.issued_at, receipt.created_at);
  assert.equal(certificationEvidence(fresh, issued.result.transcript_fingerprint).ok, true);

  // A receipt written before nonces: no nonce or issued_at, and the
  // controller-owned receipt fingerprint recorded without them.
  const legacy = certificationReadyFixture();
  const answered = executeSelected(legacy);
  const key = `${legacy.goalId}:${legacy.goalId}`;
  const legacyPath = join(legacy.root, '.gdd/.certify-receipts.json');
  const receipts = JSON.parse(readFileSync(legacyPath, 'utf8'));
  const { nonce, issued_at, ...before } = receipts[key];
  assert.ok(nonce && issued_at);
  receipts[key] = before;
  writeFileSync(legacyPath, JSON.stringify(receipts));
  const { consumed_by_operation_id, ...bound } = before;
  const eventsPath = join(legacy.root, '.gdd/goals', legacy.goalId, 'events.jsonl');
  const rows = events(legacy.root, legacy.goalId);
  const receipted = rows.findLast(row => row.type === 'certification.receipted' && row.payload.subject_id === legacy.goalId);
  receipted.payload.receipt_fingerprint = fingerprint(bound);
  writeFileSync(eventsPath, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const recorded = certificationEvidence(legacy, answered.result.transcript_fingerprint);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
});

// verifies: B-fe00ae05, B-b65aa9ac
test('generic advisor cannot nest certification inside its admitted action', () => {
  const f = certificationReadyFixture();
  const bin = join(f.root, 'bin'); mkdirSync(bin);
  const nested = join(f.root, 'nested.mjs');
  writeFileSync(nested, `import {spawnSync} from 'node:child_process';import fs from 'node:fs';const r=spawnSync(process.execPath,${JSON.stringify([controller,'--workspace',f.root,'certify','run','--goal',f.goalId,'--json'])},{encoding:'utf8'});fs.writeFileSync(${JSON.stringify(join(f.root,'nested.json'))},r.stdout);`);
  writeFileSync(join(bin, 'codex'), `#!/bin/sh\nexec "${process.execPath}" "${nested}"\n`, {mode:0o755});
  // The seeded advisor no longer starts on codex. This case plants a codex
  // binary, so the advisor ladder has to name that provider.
  assert.equal(gdd(f.root, ['models', 'set', '--role', 'advisor', '--rung', 'codex fixture high', '--approved-by', 'Fixture']).ok, true);
  const selected = gdd(f.root, ['next', '--goal', f.goalId]);
  const args = selected.action === 'produce_evidence' ? selected.run.split(' ').slice(1) : ['run','--role','advisor','--goal',f.goalId];
  const ran = gdd(f.root, args, { PATH: `${bin}${delimiter}${process.env.PATH}` });
  assert.equal(ran.ok, true, JSON.stringify(ran));
  assert.equal(JSON.parse(readFileSync(join(f.root,'nested.json'))).code, 'session_busy');
  assert.equal(events(f.root,f.goalId).filter(row=>row.type==='certify.started').length,0);
});

// verifies: B-fe00ae05, B-08aedf05
test('selected review finding routes to coder adjudication then configured independent assessment', () => {
  const f = certificationReadyFixture();
  const reviewed = executeSelected(f, {REVIEW_FINDINGS:'1'});
  assert.equal(reviewed.result.ok, true, JSON.stringify(reviewed.result));
  const next = gdd(f.root, ['next','--goal',f.goalId]);
  assert.equal(next.action, 'adjudicate_finding'); assert.equal(next.role, 'coder');
  assert.equal(gdd(f.root, ['finding','ignore','--goal',f.goalId,'--node',reviewed.result.finding_ids[0],'--rationale','The hermetic input is synthetic','--evidence','Fixture inputs are synthetic']).ok,true);
  const assessed = executeSelected(f);
  assert.equal(assessed.selected.role, 'certifier');
  assert.equal(assessed.result.verdict, 'PASS', JSON.stringify(assessed.result));
});

// verifies: B-fe00ae05, B-a1eb75bb
test('focused correction selection reports certifier rotation and executes once', () => {
  const f = certificationReadyFixture();
  assert.equal(gdd(f.root,['models','set','--role','advisor','--rung','codex advisor-fixture high','--rotate','0','--approved-by','Fixture human']).ok,true);
  assert.equal(gdd(f.root,['models','set','--role','certifier','--rung','codex certifier-fixture high','--rung','claude certifier-fallback high','--rotate','1','--approved-by','Fixture human']).ok,true);
  const incomplete = executeSelected(f,{REVIEW_INVALID:'1'});
  assert.equal(incomplete.result.code,'certification_report_incomplete');
  const corrected = executeSelected(f);
  assert.equal(corrected.selected.action,'correct_certification_report');
  assert.equal(corrected.selected.role,'certifier'); assert.equal(corrected.selected.capability,null);
  assert.equal(corrected.selected.ladder[0].model,'certifier-fallback');
  assert.equal(corrected.selected.rotation.round,1);
  assert.equal(corrected.result.ok,true,JSON.stringify(corrected.result));
  const replay = gdd(f.root,corrected.selected.run.split(' ').slice(1));
  assert.equal(replay.code,'invalid_value');
  assert.equal(events(f.root,f.goalId).filter(row=>row.type==='certification.reviewed').length,0);
  assert.equal(events(f.root,f.goalId).filter(row=>row.type==='certification.answered').length,1);
});

// verifies: B-fe00ae05, B-741b00b7
test('unconfigured reviewer refuses honestly and additional audit failures keep ordinary advisor selection', () => {
  const f=certificationReadyFixture();
  unlinkSync(join(f.root,'.gdd/certification.json'));
  const missing=executeSelected(f); assert.equal(missing.selected.role,'certifier');
  assert.equal(missing.result.code,'certifier_not_configured');
  assert.equal(events(f.root,f.goalId).filter(row=>row.type==='certify.started').length,0);
  const goal=JSON.parse(readFileSync(join(f.root,'.gdd/goals',f.goalId,'goal.json')));
  assert.equal(gdd(f.root,['behavior','report-defect','--behavior',goal.origin.defect_behavior_id,'--report','Fixture defect is still present']).ok,true);
  const next=gdd(f.root,['next','--goal',f.goalId]);
  assert.equal(next.action,'produce_evidence');assert.equal(next.role,'advisor');assert.equal(next.capability,'verify');
  assert.match(next.run,/gdd run --role advisor/);
});

// verifies: B-fe00ae05, B-da39e2e2, B-b65aa9ac
test('selected certification never dispatches at a due or waiting checkpoint', () => {
  const f=certificationReadyFixture(); const now='2030-01-01T00:00:00Z';
  const started=gdd(f.root,['session','start','--goal',f.goalId,'--interval-seconds','1','--approved-by','Fixture human','--now',now]);
  assert.equal(started.ok,true,JSON.stringify(started));
  const selected=gdd(f.root,['next','--goal',f.goalId,'--now','2030-01-01T00:00:00Z']);
  assert.equal(selected.role,'certifier');
  const due=gdd(f.root,['next','--goal',f.goalId,'--now','2030-01-01T00:00:01Z']);
  assert.equal(due.action,'checkpoint_report');assert.equal(due.run,`./gdd session report --session ${started.session.session_id}`);assert.doesNotMatch(due.run,/certify run/);
  assert.equal(gdd(f.root,selected.run.split(' ').slice(1).concat(['--now','2030-01-01T00:00:01Z'])).code,'checkpoint_due');
  assert.equal(gdd(f.root,['session','report','--session',started.session.session_id,'--now','2030-01-01T00:00:01Z']).ok,true);
  const waiting=gdd(f.root,['next','--goal',f.goalId,'--now','2030-01-01T00:00:02Z']);
  assert.equal(waiting.reason,'checkpoint_waiting');assert.equal(waiting.run,`./gdd session continue --session ${started.session.session_id} --actor coordinator`);assert.doesNotMatch(waiting.run,/certify run/);
  assert.equal(gdd(f.root,selected.run.split(' ').slice(1).concat(['--now','2030-01-01T00:00:02Z'])).code,'checkpoint_waiting');
  assert.equal(events(f.root,f.goalId).filter(row=>row.type==='certify.started').length,0);
});

// verifies: B-fe00ae05
test('an unknown canonical state form selects repair rather than certification', () => {
  const f=certificationReadyFixture();
  const path=join(f.root,'.gdd/goals',f.goalId,'goal.json');
  const goal=JSON.parse(readFileSync(path));goal.status='unrecognized-state';
  writeFileSync(path,JSON.stringify(goal));
  const next=gdd(f.root,['next','--goal',f.goalId]);
  assert.equal(next.action,'repair_state');assert.equal(next.role,'planner');
  assert.doesNotMatch(next.run,/certify run/);
  assert.equal(events(f.root,f.goalId).filter(row=>row.type==='certify.started').length,0);

});
