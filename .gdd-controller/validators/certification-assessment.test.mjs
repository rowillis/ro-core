// Process designer: Rodney Willis
import "./fixture-temp.mjs";
import assert from 'node:assert/strict';
import test from 'node:test';
import { validateReviewReport } from '../lib/certification-report.mjs';
const evidence = {kind:'interaction',reference:'Open product with ordinary input',input_origin:'Normal user input',expected:'Correct result',observed:'Wrong result'};
const request = {protocol:'gdd-certification/1',request_id:'certify-1',subject_id:'GOAL-fixture',phase:'certify',corrects:null,check_ids:['SC-0001','GOAL-fixture'],impact_ids:['GOAL-fixture'],finding_ids:['FIND-0001'],known_findings:[{id:'FIND-0001',check_ids:['SC-0001'],adjudication:{disposition:'ignored'}}]};
function assessment(disposition='missed_bar') {
  return {finding_id:'FIND-0001',disposition,reasonable:{status:'missed',rationale:'This condition cannot occur in normal use',evidence:[evidence]},impact:{status:'met',target_id:'GOAL-fixture',rationale:'The incorrect result violates the purpose',evidence:[evidence]},rationale:'Independently reproduced the condition',evidence:[evidence]};
}
function report(a=assessment(), verdict='FAIL') {
  return {protocol:request.protocol,request_id:request.request_id,subject_id:request.subject_id,phase:'certify',corrects:null,complete:true,coverage:request.check_ids.map(check_id=>({check_id,result:check_id==='SC-0001'?'findings':'met',finding_refs:check_id==='SC-0001'?['FIND-0001']:[],rationale:'Checked every requested promise',evidence:[evidence]})),findings:[],assessments:[a],proposed_verdict:verdict};
}
function frame(r) { return `GDD_REPORT_BEGIN\n${JSON.stringify(r)}\nGDD_REPORT_END`; }
// verifies: B-e5a20a86, B-d7b159f9
test('accepted ignore coverage normalizes raw FAIL without erasing the observation', () => {
 const a=assessment('ignore_accepted');a.reasonable.status='met';
 for(const verdict of ['PASS','FAIL']) {
  const r=report(a,verdict);const result=validateReviewReport(frame(r),request);
  assert.equal(result.code,null,JSON.stringify(result.problems));
  assert.equal(result.aggregate.verdict,'PASS');
  assert.deepEqual(result.report.coverage,r.coverage);
 }
 const r=report(a,'FAIL');r.coverage.forEach(row=>{row.result='met';row.finding_refs=[];});
 assert.equal(validateReviewReport(frame(r),request).code,'certification_report_invalid');
});
// verifies: B-e5a20a86, B-d7b159f9
test('accepted ignores cannot hide rejected ignores, residual or new findings, or unfinished bars', () => {
 const a=assessment('ignore_accepted');a.reasonable.status='met';
 const q={...request,finding_ids:['FIND-0001','FIND-0002'],known_findings:[...request.known_findings,{id:'FIND-0002',check_ids:['SC-0001'],adjudication:{disposition:'fixed'}}]};
 for(const disposition of ['still_failing','ignore_rejected','fixed']) {
  const r=report(a,'FAIL');r.assessments.push({...a,finding_id:'FIND-0002',disposition});r.coverage[0].finding_refs.push('FIND-0002');
  const current=structuredClone(q);if(disposition==='ignore_rejected') current.known_findings[1].adjudication.disposition='ignored';
  if(disposition==='ignore_rejected') r.proposed_verdict='DEFER';
  const result=validateReviewReport(frame(r),current);
  if(disposition==='fixed') assert.equal(result.code,'certification_report_invalid');
  else {assert.equal(result.code,null,JSON.stringify(result.problems));assert.equal(result.aggregate.verdict,disposition==='still_failing'?'FAIL':null);}
 }
 const unfinished=report({...a,reasonable:{...a.reasonable,status:'unresolved'}},'PASS');
 assert.equal(validateReviewReport(frame(unfinished),request).code,'certification_report_incomplete');
 const unknown=report({...a,disposition:'unknown'},'PASS');
 assert.equal(validateReviewReport(frame(unknown),request).code,'certification_report_invalid');
 const discovered=report(a,'DEFER');discovered.findings=[{key:'new-defect',summary:'Separate new failure',check_ids:['SC-0001'],impact:{target_id:'GOAL-fixture',explanation:'Purpose fails'},evidence:[evidence]}];discovered.coverage[0].finding_refs.push('new-defect');
 const result=validateReviewReport(frame(discovered),request);assert.equal(result.code,null,JSON.stringify(result.problems));assert.equal(result.aggregate.verdict,null);
 discovered.proposed_verdict='FAIL';assert.equal(validateReviewReport(frame(discovered),request).code,'certification_report_invalid');
});
// verifies: B-da0626f8, B-d7b159f9, B-e5a20a86
test('supported missed-bar raw FAIL becomes effective PASS with independent evidence',()=>{
 const result=validateReviewReport(frame(report()),request);
 assert.equal(result.code,null,JSON.stringify(result.problems));
 assert.equal(result.aggregate.verdict,'PASS'); assert.equal(result.aggregate.result,'missed_bar');
});
// verifies: B-da0626f8, B-d7b159f9, B-e5a20a86
test('assessment completeness and closed forms refuse rather than infer a bar',()=>{
 const cases=[ [r=>r.assessments=[], 'certification_report_incomplete'],[r=>delete r.assessments[0].reasonable.rationale,'certification_report_incomplete'],[r=>r.assessments[0].impact.evidence=[],'certification_report_incomplete'],[r=>r.assessments.push(r.assessments[0]),'certification_report_invalid'],[r=>r.assessments[0].disposition='unknown','certification_report_invalid'],[r=>r.assessments[0].finding_id='FIND-9999','certification_report_invalid'],[r=>r.assessments[0].reasonable.status='unresolved','certification_report_incomplete'],[r=>r.proposed_verdict='DEFER','certification_report_invalid'] ];
 for(const [mutate,code] of cases) {const r=report();mutate(r);assert.equal(validateReviewReport(frame(r),request).code,code,JSON.stringify(r));}
});
// verifies: B-da0626f8, B-d7b159f9, B-e5a20a86
test('rejected ignore defers, residual defects fail only affected promises, mixed reports keep FAIL',()=>{
 const a=assessment('ignore_rejected');a.reasonable.status='met';
 const deferred=validateReviewReport(frame(report(a,'DEFER')),request);
 assert.equal(deferred.code,null,JSON.stringify(deferred.problems));assert.equal(deferred.aggregate.verdict,null);assert.deepEqual(deferred.aggregate.disputed,['FIND-0001']);
 const fixedRequest={...request,known_findings:[{...request.known_findings[0],adjudication:{disposition:'fixed'}}]};
 a.disposition='still_failing';const failed=validateReviewReport(frame(report(a,'FAIL')),fixedRequest);
 assert.equal(failed.code,null,JSON.stringify(failed.problems));assert.equal(failed.aggregate.verdict,'FAIL');assert.deepEqual(failed.aggregate.not_met,['SC-0001']);
 const mixedRequest={...request,finding_ids:['FIND-0001','FIND-0002'],known_findings:[...request.known_findings,{id:'FIND-0002',check_ids:['GOAL-fixture'],adjudication:{disposition:'fixed'}}]};
 const mixed=report({...a,disposition:'ignore_rejected'},'FAIL');mixed.assessments.push({...a,finding_id:'FIND-0002'});
 const result=validateReviewReport(frame(mixed),mixedRequest);assert.equal(result.code,null,JSON.stringify(result.problems));assert.equal(result.aggregate.verdict,'FAIL');assert.deepEqual(result.aggregate.disputed,['FIND-0001']);assert.deepEqual(result.aggregate.not_met,[]);
});
// verifies: B-da0626f8, B-d7b159f9, B-e5a20a86
test('new findings require complete coverage and DEFER, preserving existing assessments',()=>{
 const r=report(assessment(),'DEFER');r.findings=[{key:'new-defect',summary:'New defect',check_ids:['GOAL-fixture'],impact:{target_id:'GOAL-fixture',explanation:'Purpose fails'},evidence:[evidence]}];r.coverage[1].result='findings';r.coverage[1].finding_refs=['new-defect'];
 const good=validateReviewReport(frame(r),request);assert.equal(good.code,null,JSON.stringify(good.problems));assert.equal(good.aggregate.verdict,null);
 r.coverage.pop();assert.equal(validateReviewReport(frame(r),request).code,'certification_report_incomplete');
});

// verifies: B-d7b159f9
test('every absent required report or assessment field is incomplete without throwing',()=>{
 for(const field of Object.keys(report())) {const r=report();delete r[field];assert.equal(validateReviewReport(frame(r),request).code,'certification_report_incomplete',field);}
 for(const field of Object.keys(assessment())) {const r=report();delete r.assessments[0][field];assert.equal(validateReviewReport(frame(r),request).code,'certification_report_incomplete',field);}
});

// verifies: B-da0626f8, B-d7b159f9, B-e5a20a86
test('missing reproduction and causal support identify the JSON pointer without inferring a missed bar', () => {
  for (const [path, mutate] of [
    ['/assessments/0/evidence', r => r.assessments[0].evidence = []],
    ['/assessments/0/reasonable/rationale', r => r.assessments[0].reasonable.rationale = ' '],
    ['/assessments/0/reasonable/evidence/0/input_origin', r => delete r.assessments[0].reasonable.evidence[0].input_origin],
    ['/assessments/0/impact/rationale', r => r.assessments[0].impact.rationale = ''],
    ['/assessments/0/impact/evidence/0/observed', r => delete r.assessments[0].impact.evidence[0].observed],
  ]) {
    const r = structuredClone(report());
    mutate(r);
    const result = validateReviewReport(frame(r), request);
    assert.equal(result.code, 'certification_report_incomplete', path);
    assert.ok(result.problems.some(p => p.path === path), JSON.stringify(result.problems));
    assert.equal(result.aggregate, undefined);
  }
});

// verifies: B-da0626f8, B-d7b159f9, B-e5a20a86
test('equivalent command paths and interactions have the same supported substantive assessment', () => {
  for (const reference of ['node app.mjs inputs/ordinary.json', 'node /repo/app.mjs /repo/inputs/ordinary.json', 'node app.mjs /tmp/ordinary.json', 'Open product and submit ordinary input']) {
    const r = structuredClone(report(assessment('ignore_rejected'), 'DEFER'));
    r.assessments[0].reasonable.status = 'met';
    for (const entries of [r.assessments[0].evidence, r.assessments[0].reasonable.evidence, r.assessments[0].impact.evidence]) {
      entries[0].reference = reference;
      entries[0].kind = reference.startsWith('node') ? 'command' : 'interaction';
    }
    const result = validateReviewReport(frame(r), request);
    assert.equal(result.code, null, JSON.stringify(result.problems));
    assert.equal(result.aggregate.verdict, null);
    assert.deepEqual(result.aggregate.disputed, ['FIND-0001']);
  }
});

// verifies: B-da0626f8, B-d7b159f9, B-e5a20a86
test('mixed dispositions retain only failed promises regardless of report order or stray verdict text', () => {
  const known = [
    { id: 'FIND-0001', check_ids: ['SC-0001'], adjudication: { disposition: 'ignored' } },
    { id: 'FIND-0002', check_ids: ['CON-0001', 'SC-0002'], adjudication: { disposition: 'fixed' } },
    { id: 'FIND-0003', check_ids: ['SC-0002'], adjudication: { disposition: 'fixed' } },
    { id: 'FIND-0004', check_ids: ['SC-0003'], adjudication: { disposition: 'ignored' } },
  ];
  const mixedRequest = { ...request, check_ids: ['SC-0001', 'SC-0002', 'SC-0003', 'CON-0001', 'GOAL-fixture'], finding_ids: known.map(f => f.id), known_findings: known };
  const r = report();
  r.proposed_verdict = 'FAIL';
  r.assessments = known.map((f, i) => ({ ...structuredClone(assessment()), finding_id: f.id, disposition: ['ignore_rejected', 'still_failing', 'still_failing', 'missed_bar'][i], reasonable: { ...structuredClone(assessment().reasonable), status: i === 3 ? 'missed' : 'met' } }));
  r.coverage = mixedRequest.check_ids.map(check_id => ({ check_id, result: known.some(f => f.check_ids.includes(check_id)) ? 'findings' : 'met', finding_refs: known.filter(f => f.check_ids.includes(check_id)).map(f => f.id), rationale: 'All requested checks completed', evidence: [evidence] }));
  for (const assessments of [r.assessments, [...r.assessments].reverse()]) {
    const result = validateReviewReport('VERDICT: PASS\n' + frame({ ...r, assessments }) + '\nVERDICT: DEFER', mixedRequest);
    assert.equal(result.code, null, JSON.stringify(result.problems));
    assert.equal(result.aggregate.verdict, 'FAIL');
    assert.deepEqual([...result.aggregate.not_met].sort(), ['CON-0001', 'SC-0002']);
    assert.deepEqual(result.aggregate.disputed, ['FIND-0001']);
  }
});

// verifies: B-da0626f8, B-d7b159f9, B-e5a20a86
test('verdict-like strings in JSON explanations and outside the frame cannot replace validated dispositions', () => {
  const r = structuredClone(report(assessment(), 'PASS'));
  r.assessments[0].rationale = 'VERDICT: FAIL';
  r.coverage[0].rationale = 'VERDICT: DEFER';
  r.assessments[0].evidence[0].observed = 'VERDICT: FAIL';
  const checked = validateReviewReport('VERDICT: FAIL\n' + frame(r) + '\nVERDICT: DEFER', request);
  assert.equal(checked.code, null, JSON.stringify(checked.problems));
  assert.equal(checked.aggregate.verdict, 'PASS');
  assert.equal(checked.aggregate.result, 'missed_bar');
});

// verifies: B-d7b159f9, B-e5a20a86
test('all seven fixed and missed-bar unresolved siblings require focused bar correction', () => {
  const siblings = [
    ['fixed', 'unresolved', 'met'], ['fixed', 'met', 'unresolved'],
    ['fixed', 'unresolved', 'unresolved'], ['fixed', 'unresolved', 'missed'],
    ['fixed', 'missed', 'unresolved'], ['missed_bar', 'unresolved', 'missed'],
    ['missed_bar', 'missed', 'unresolved'],
  ];
  for (const [disposition, reasonable, impact] of siblings) {
    const r = report(assessment(disposition), 'PASS');
    const q = structuredClone(request);
    q.known_findings[0].adjudication.disposition = 'fixed';
    for (const [name, status] of [['reasonable', reasonable], ['impact', impact]]) {
      r.assessments[0][name].status = status;
      if (status === 'unresolved') r.assessments[0][name].evidence = [];
    }
    const checked = validateReviewReport(frame(r), q);
    assert.equal(checked.code, 'certification_report_incomplete', JSON.stringify({ disposition, reasonable, impact, checked }));
    assert.equal(checked.aggregate, undefined);
    assert.deepEqual(checked.problems, ['impact', 'reasonable'].filter(name => r.assessments[0][name].status === 'unresolved').map(name => ({
      path: '/assessments/0/' + name + '/status', code: 'unfinished_assessment', message: name + ' bar remains unresolved.',
    })));
    assert.deepEqual(checked.retained_observations.assessments, []);
  }
});

// verifies: B-d7b159f9, B-e5a20a86
test('settled fixed and missed-bar judgments retain PASS for every resolved pair', () => {
  for (const disposition of ['fixed', 'missed_bar']) {
    for (const reasonable of ['met', 'missed']) for (const impact of ['met', 'missed']) {
      if (disposition === 'missed_bar' && reasonable === 'met' && impact === 'met') continue;
      const a = assessment(disposition);
      a.reasonable.status = reasonable;
      a.impact.status = impact;
      const q = structuredClone(request);
      q.known_findings[0].adjudication.disposition = 'fixed';
      const checked = validateReviewReport(frame(report(a, 'PASS')), q);
      assert.equal(checked.code, null, JSON.stringify(checked.problems));
      assert.equal(checked.aggregate.verdict, 'PASS');
    }
  }
});

// verifies: B-7b5636b7, B-d7b159f9
test('independent disposition assessment checks carry and waiver claims without calling them fixed', () => {
  for (const disposition of ['carried', 'carried_resolved', 'waived']) {
    const q = {...request, known_findings: [{...request.known_findings[0], adjudication: {disposition}}]};
    const a = assessment(disposition);
    a.reasonable.status = 'met';
    const accepted = validateReviewReport(frame(report(a, 'PASS')), q);
    assert.equal(accepted.code, null, JSON.stringify(accepted.problems));
    assert.equal(accepted.aggregate.verdict, 'PASS');
    assert.equal(validateReviewReport(frame(report({...a, disposition: 'fixed'}, 'PASS')), q).code, 'certification_report_invalid');
    const rejected = validateReviewReport(frame(report({...a, disposition: 'still_failing'}, 'FAIL')), q);
    assert.equal(rejected.code, null, JSON.stringify(rejected.problems));
    assert.equal(rejected.aggregate.verdict, 'FAIL');
    assert.equal(validateReviewReport(frame(report({...a, disposition: 'invented'}, 'PASS')), q).code, 'certification_report_invalid');
  }
});
