// Process designer: Rodney Willis
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixtureDir } from './fixture-temp.mjs';
import { fixtureClock, fixtureControllerArgs } from './session-fixture.mjs';
import { preTargetedCloseFixture } from './legacy-close-fixture.mjs';
import { spawnSync, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, symlinkSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gdd, graph, events, receipt, fixture, answer, settleNestedAssessment, scopeIncompleteReview, refuseStaleDeferredAcceptance, refuseStaleReceiptConsumption, obsoletePendingCorrection } from './certification-decisions-fixture.mjs';

// verifies: B-a1038377, B-e9f7a55d, B-c72d058d
test("later goal assessment settles nested human for receipt consumption", () => settleNestedAssessment("human"));

// verifies: B-a1038377, B-e9f7a55d
test("work PASS receipt scopes later incomplete review: related=true", () => scopeIncompleteReview(true));

// verifies: B-a1038377, B-e9f7a55d
test("work PASS receipt scopes later incomplete review: related=false", () => scopeIncompleteReview(false));

// verifies: B-a1038377
test('FAIL receipt remains recordable after an incomplete later review', () => {
  const f = fixture(1, true);
  assert.equal(f.certified.verdict, 'FAIL');
  assert.equal(gdd(f.root, ['certify', 'run', '--goal', f.goalId], { INCOMPLETE: '1', DISPOSITIONS: '["still_failing"]' }).code, 'certification_report_incomplete');
  const recorded = gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', f.goalId, '--kind', 'certification', '--verdict', 'fail', '--summary', 'Supported failure remains evidence', '--producer', 'coder', '--certifier', 'independent', '--repro-command', 'Open product with ordinary input', '--transcript-fingerprint', f.certified.transcript_fingerprint]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
});

// verifies: B-e9f7a55d, B-c72d058d
test('goal certification explicitly assesses completed nested work repairs and retains their evidence', () => {
  const f = fixture(1, false, true);
  const required = answer(f, f.certified.decision_ids[0], 'require a fix');
  assert.equal(required.ok, true, JSON.stringify(required));
  const id = required.repair_work_id;
  assert.equal(gdd(f.root, ['work', 'start', '--goal', f.goalId, '--node', id]).ok, true);
  writeFileSync(join(f.root, 'repair.txt'), 'Actual repair');
  assert.equal(gdd(f.root, ['work', 'done', '--satisfies', 'SC-0001', '--claim', 'fixture work delivering the criterion this test asserts on', '--goal', f.goalId, '--node', id, '--changed', 'repair.txt']).ok, true);
  const evidence = gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', id, '--kind', 'test', '--verdict', 'pass', '--summary', 'Repair regression passes']);
  assert.equal(evidence.ok, true, JSON.stringify(evidence));
  const reviewed = gdd(f.root, ['certify', 'run', '--goal', f.goalId]);
  assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
  for (const finding of reviewed.finding_ids) assert.equal(gdd(f.root, ['finding', 'resolve', '--goal', f.goalId, '--node', finding, '--resolution', 'Fixed goal finding', '--evidence', 'Regression passes']).ok, true);
  const briefPath = join(f.root, '.gdd', 'captured-brief.txt');
  const certified = gdd(f.root, ['certify', 'run', '--goal', f.goalId], { DISPOSITIONS: '["fixed","fixed"]', CAPTURE_BRIEF: briefPath });
  assert.equal(certified.verdict, 'PASS', JSON.stringify(certified));
  const brief = readFileSync(briefPath, 'utf8');
  const repairs = JSON.parse(brief.split('Required repair work and evidence:\n')[1].split('\nPrior ignore decisions (human answers and assessed agent resolutions):')[0]);
  const decisions = JSON.parse(brief.split('Prior ignore decisions (human answers and assessed agent resolutions):\n')[1].split('\nReview findings and coder adjudications:')[0]);
  assert.ok(repairs.some(row => row.work.id === id && row.evidence.id === evidence.event.payload.node_id));
  assert.ok(decisions.some(row => row.id === f.certified.decision_ids[0] && row.attributes.choice === 'require a fix'));
  const assessment = events(f.root, f.goalId).findLast(e => e.type === 'certification.assessed' && e.payload.subject_id === f.goalId).payload;
  assert.ok(assessment.request.finding_ids.includes(f.findings[0]));
  assert.equal(graph(f.root, f.goalId).nodes.find(n => n.id === f.findings[0]).attributes.independent_assessment.repair_evidence_id, evidence.event.payload.node_id);
});

// verifies: B-7b5636b7, B-e9f7a55d
test('goal certification requires adjudication of nested work findings', () => {
  const f = fixture(1, false, true, true);
  const reviewed = gdd(f.root, ['certify', 'run', '--goal', f.goalId]);
  for (const id of reviewed.finding_ids) assert.equal(gdd(f.root, ['finding', 'resolve', '--goal', f.goalId, '--node', id, '--resolution', 'Goal finding repaired', '--evidence', 'Regression passes']).ok, true);
  const work = gdd(f.root, ['work', 'add', '--goal', f.goalId, '--title', 'Other scoped work']).event.payload.node_id;
  const nested = gdd(f.root, ['certify', 'run', '--goal', f.goalId, '--work', work]);
  assert.equal(nested.ok, true, JSON.stringify(nested));
  const certified = gdd(f.root, ['certify', 'run', '--goal', f.goalId]);
  assert.equal(certified.code, 'adjudication_incomplete', JSON.stringify(certified));
  assert.deepEqual(certified.details.finding_ids, nested.finding_ids);
});

// verifies: B-08aedf05, B-a1038377, B-c72d058d
test('directory symlinks permit review and changed target bytes prevent deferred human PASS', () => {
  const f = fixture(1, false, false, false, root => {
    mkdirSync(join(root, 'assets'));
    writeFileSync(join(root, 'assets', 'a.txt'), 'Asset');
    symlinkSync(process.platform === 'win32' ? join(root, 'assets') : 'assets', join(root, 'assets-link'), process.platform === 'win32' ? 'junction' : 'dir');
    execFileSync('git', ['-C', root, 'add', 'assets', 'assets-link']);
  });
  assert.equal(f.certified.verdict, null);
  writeFileSync(join(f.root, 'assets', 'a.txt'), 'Changed after assessment');
  const accepted = answer(f, f.certified.decision_ids[0], 'accept the ignore');
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.deepEqual(accepted.certification, { verdict: null, result: 'review_required' });
  assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certification.answered').length, 0);
  assert.equal(existsSync(join(f.root, '.gdd/.certify-receipts.json')), false);
});

// verifies: B-c72d058d, B-e9f7a55d, B-a1038377
test('last ignore acceptance gates on outstanding repairs, not completed independently verified repairs', () => {
  for (const mode of ['completed', 'outstanding', 'mixed']) {
    const repairCount = mode === 'mixed' ? 2 : 1;
    const f = fixture(repairCount + 1, false, false, true, () => {}, false, '2026-10-08T12:00:00Z');
    const first = gdd(f.root, ['certify', 'run', '--goal', f.goalId], {
      DISPOSITIONS: JSON.stringify([...Array(repairCount).fill('ignore_rejected'), 'missed_bar']),
    });
    assert.equal(first.ok, true, JSON.stringify(first));
    const repairEvidence = [];
    for (const [i, decisionId] of first.decision_ids.entries()) {
      const required = answer(f, decisionId, 'require a fix');
      assert.equal(required.ok, true, JSON.stringify(required));
      const id = required.repair_work_id;
      assert.ok(id);
      assert.equal(gdd(f.root, ['work', 'start', '--goal', f.goalId, '--node', id]).ok, true);
      const path = `repair-${i}.txt`;
      writeFileSync(join(f.root, path), 'Actual repair');
      assert.equal(gdd(f.root, ['work', 'done', '--satisfies', 'SC-0001', '--claim', 'fixture work delivering the criterion this test asserts on', '--goal', f.goalId, '--node', id, '--changed', path]).ok, true);
      const evidence = gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', id, '--kind', 'test', '--verdict', 'pass', '--summary', 'Repair regression passes']);
      assert.equal(evidence.ok, true, JSON.stringify(evidence));
      repairEvidence.push(evidence.event.payload.node_id);
    }
    const second = gdd(f.root, ['certify', 'run', '--goal', f.goalId], {
      DISPOSITIONS: JSON.stringify([...Array(repairCount).fill('fixed'), 'ignore_rejected']),
    });
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.equal(second.decision_ids.length, 1);
    for (const findingId of f.findings.slice(0, repairCount)) {
      const finding = graph(f.root, f.goalId).nodes.find(n => n.id === findingId);
      assert.ok(repairEvidence.includes(finding.attributes.independent_assessment.repair_evidence_id));
    }
    if (mode !== 'completed') {
      const removed = gdd(f.root, ['evidence', 'inadmissible', '--goal', f.goalId, '--node', repairEvidence[0], '--reason', 'Regression observation withdrawn']);
      assert.equal(removed.ok, true, JSON.stringify(removed));
    }
    const accepted = answer(f, second.decision_ids[0], 'accept the ignore');
    assert.equal(accepted.ok, true, JSON.stringify(accepted));
    const rounds = events(f.root, f.goalId).filter(e => e.type === 'certification.answered');
    assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certify.started').length, 4);
    if (mode !== 'completed') {
      assert.equal(accepted.certification, undefined, mode);
      assert.equal(rounds.length, 1, mode);
      assert.equal(rounds[0].payload.verdict, 'PASS'); // Earlier missed-bar assessment remains history.
      assert.equal(gdd(f.root, ['certify', 'run', '--goal', f.goalId]).code, 'repair_incomplete');
      assert.equal(gdd(f.root, ['goal', 'close', '--goal', f.goalId]).ok, false);
      continue;
    }
    assert.equal(accepted.certification?.verdict, 'PASS', mode);
    assert.equal(rounds.length, 2);
    const r = receipt(f.root, f.goalId);
    assert.equal(r.created_at, '2026-10-10T12:00:00Z');
    assert.equal(r.expires_at, '2026-10-10T12:30:00.000Z');
    const args = ['evidence', 'record', '--goal', f.goalId, '--subject', f.goalId, '--kind', 'certification', '--verdict', 'pass', '--summary', 'Completed repair and accepted ignore', '--producer', 'coder', '--certifier', 'independent', '--basis', 'verified', '--transcript-fingerprint', r.transcript_fingerprint, '--now', '2026-10-10T12:01:00Z'];
    const recorded = gdd(f.root, args);
    assert.equal(recorded.ok, true, JSON.stringify(recorded));
    assert.ok(receipt(f.root, f.goalId).consumed_by_operation_id);
    answer(f, second.decision_ids[0], 'accept the ignore', '2026-10-11T12:00:00Z');
    assert.equal(receipt(f.root, f.goalId).expires_at, r.expires_at);
    assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certification.answered').length, 2);
    assert.equal(gdd(f.root, args.map(x => x === 'Completed repair and accepted ignore' ? 'Second consumption' : x)).code, 'receipt_consumed');
  }
});

// verifies: B-e5a20a86, B-e9f7a55d, B-c72d058d
test('each rejected ignore is visible together, gates review and needs its own authorized answer',()=>{
  const f=fixture();const {root,goalId}=f;
  const decisions=graph(root,goalId).nodes.filter(n=>n.attributes?.ignore_disagreement);
  assert.equal(decisions.length,2);
  for(const [i,d] of decisions.entries()) {
    assert.equal(d.attributes.ignore_disagreement.finding_id,f.findings[i]);
    assert.deepEqual(d.attributes.options,['accept the ignore','require a fix']);
    assert.equal(d.attributes.trigger,'high_consequence_unresolved_ambiguity');
    assert.equal(d.attributes.ignore_disagreement.coder.rationale,'Coder explanation '+i);
    assert.equal(d.attributes.ignore_disagreement.certifier.rationale,'Independent explanation '+i);
  }
  const status=gdd(root,['status','--goal',goalId,'--full']);assert.equal(status.pending_decisions.length,2);assert.ok(status.pending_decisions.every(d=>d.disagreement.coder.evidence.length));
  const projection=readFileSync(join(root,'.gdd/goals',goalId,'goal.md'),'utf8');assert.ok(projection.includes('Coder evidence 0'));assert.ok(projection.includes('Independent explanation 1'));
  const next=gdd(root,['next','--goal',goalId]);assert.equal(next.action,'correct_decision_proposal');assert.equal(next.session.end,false);
  const started=events(root,goalId).filter(e=>e.type==='certify.started').length;
  assert.equal(gdd(root,['certify','run','--goal',goalId]).code,'decision_pending');assert.equal(events(root,goalId).filter(e=>e.type==='certify.started').length,started);
  assert.equal(answer(f,decisions[0].id,'unknown').code,'invalid_choice');
  const noAuthority=gdd(root,['decide','answer','--goal',goalId,'--node',decisions[0].id,'--choice','accept the ignore','--rationale','Judgment']);assert.equal(noAuthority.ok,false);
  assert.equal(answer(f,decisions[0].id,'accept the ignore').ok,true);
  assert.equal(events(root,goalId).filter(e=>e.type==='certification.answered').length,0);
  assert.equal(gdd(root,['status','--goal',goalId]).counts.pending_decisions,1);
});

// verifies: B-e5a20a86, B-e9f7a55d, B-c72d058d
test('last acceptance after days finalizes once, with a fresh receipt and no reviewer invocation',()=>{
 const f=fixture(2, false, false, false, () => {}, false, '2026-10-08T12:00:00Z');const ids=f.certified.decision_ids;answer(f,ids[0],'accept the ignore');
 const deferred = events(f.root,f.goalId).findLast(e=>e.type==='certification.deferred').payload.receipt;
 assert.equal(deferred.created_at,'2026-10-08T12:00:00.000Z');
 assert.equal(deferred.expires_at,'2026-10-08T12:30:00.000Z');
 const result=answer(f,ids[1],'accept the ignore');assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.certification.verdict,'PASS');
 const r=receipt(f.root,f.goalId);assert.equal(r.created_at,'2026-10-10T12:00:00Z');assert.equal(r.expires_at,'2026-10-10T12:30:00.000Z');assert.equal(r.consumed_by_operation_id,null);assert.equal(r.assessment.human_decisions.length,2);
 assert.equal(Date.parse(r.created_at)-Date.parse(deferred.created_at),2*24*60*60*1000);
 assert.equal(Date.parse(r.expires_at)-Date.parse(r.created_at),30*60*1000);
 const rounds=events(f.root,f.goalId).filter(e=>e.type==='certification.answered');assert.equal(rounds.length,1);assert.equal(rounds[0].payload.verdict,'PASS');
 assert.equal(events(f.root,f.goalId).filter(e=>e.type==='certify.started').length,2);
 const replay=answer(f,ids[1],'accept the ignore','2026-10-11T12:00:00Z');assert.equal(replay.code,'illegal_transition',JSON.stringify(replay));assert.deepEqual(receipt(f.root,f.goalId),r);assert.equal(events(f.root,f.goalId).filter(e=>e.type==='certification.answered').length,1);
 assert.ok(!gdd(f.root,['audit','--goal',f.goalId]).goals[0].checks.find(c=>c.id==='certification_required').errors.some(e=>e.includes('disputed')));
});

// verifies: B-e5a20a86, B-e9f7a55d, B-c72d058d
test('mixed answers owe a linked repair with change and regression evidence, while ignored history stays terminal',()=>{
 let f=fixture();answer(f,f.certified.decision_ids[0],'accept the ignore');
 const result=answer(f,f.certified.decision_ids[1],'require a fix');assert.equal(result.ok,true,JSON.stringify(result));let id=result.repair_work_id;
 assert.ok(id);assert.equal(gdd(f.root,['work','waive','--goal',f.goalId,'--node',id,'--reason','Skip','--approved-by','fixture-author']).code,'repair_required');assert.equal(graph(f.root,f.goalId).nodes.find(n=>n.id===f.findings[1]).status,'ignored');
 assert.equal(gdd(f.root,['next','--goal',f.goalId]).node_ids[0],id);
 assert.equal(gdd(f.root,['certify','run','--goal',f.goalId]).code,'repair_incomplete');
 assert.equal(gdd(f.root,['work','start','--goal',f.goalId,'--node',id]).ok,true);
 assert.equal(gdd(f.root,['work','done','--satisfies','SC-0001','--claim','fixture work delivering the criterion this test asserts on','--goal',f.goalId,'--node',id]).code,'repair_incomplete');
 assert.equal(gdd(f.root,['evidence','record','--goal',f.goalId,'--subject',id,'--kind','test','--verdict','pass','--summary','Regression passes']).code,'repair_incomplete');
 assert.equal(gdd(f.root,['certify','run','--goal',f.goalId]).code,'repair_incomplete');
 f=fixture();answer(f,f.certified.decision_ids[0],'accept the ignore');id=answer(f,f.certified.decision_ids[1],'require a fix').repair_work_id;
 assert.equal(gdd(f.root,['work','start','--goal',f.goalId,'--node',id]).ok,true);
 writeFileSync(join(f.root,'repair.txt'),'Actual repair');
 assert.equal(gdd(f.root,['work','done','--satisfies','SC-0001','--claim','fixture work delivering the criterion this test asserts on','--goal',f.goalId,'--node',id,'--changed','repair.txt']).ok,true);
 assert.equal(gdd(f.root,['certify','run','--goal',f.goalId]).code,'repair_incomplete');
 assert.equal(gdd(f.root,['evidence','record','--goal',f.goalId,'--subject',id,'--kind','test','--verdict','pass','--summary','Repair regression passes']).ok,true);
 const repaired=gdd(f.root,['certify','run','--goal',f.goalId],{DISPOSITIONS:JSON.stringify(['ignore_rejected','fixed'])});assert.equal(repaired.ok,true,JSON.stringify(repaired));assert.equal(repaired.verdict,'PASS');
 assert.equal(graph(f.root,f.goalId).nodes.filter(n=>n.attributes?.ignore_disagreement).length,2);
 const errors=gdd(f.root,['audit','--goal',f.goalId]).goals[0].checks.find(c=>c.id==='certification_required').errors;assert.ok(!errors.some(e=>e.includes('required repair')),JSON.stringify(errors));
 assert.equal(events(f.root,f.goalId).filter(e=>e.type==='certification.answered').length,1);
});

// verifies: B-e5a20a86, B-e9f7a55d, B-c72d058d
test('acceptance cannot clear a residual FAIL or certify changed code or promises',()=>{
 const f=fixture(2,true);assert.equal(f.certified.verdict,'FAIL');const d=graph(f.root,f.goalId).nodes.find(n=>n.attributes?.ignore_disagreement);
 assert.equal(answer(f,d.id,'accept the ignore').ok,true);assert.equal(receipt(f.root,f.goalId).verdict,'FAIL');assert.equal(events(f.root,f.goalId).filter(e=>e.type==='certification.answered').length,1);
 for(const change of ['code','promise']) {
  const stale=fixture(1);if(change==='code')writeFileSync(stale.reviewer,readFileSync(stale.reviewer,'utf8')+'\n// changed\n');
  else assert.equal(gdd(stale.root,['goal','amend','--goal',stale.goalId,'--success','New promise','--approved-by','fixture-author']).ok,true);
  const answerResult=answer(stale,stale.certified.decision_ids[0],'accept the ignore');assert.equal(answerResult.ok,true,JSON.stringify(answerResult));assert.equal(answerResult.certification.result,'review_required');
  assert.ok(gdd(stale.root,['audit','--goal',stale.goalId]).goals[0].checks.find(c=>c.id==='certification_required').errors.some(e=>e.includes('current review required')));
  assert.equal(events(stale.root,stale.goalId).filter(e=>e.type==='certification.answered').length,0);assert.equal(existsSync(join(stale.root,'.gdd/.certify-receipts.json')),false);
  const reviewed=gdd(stale.root,['certify','run','--goal',stale.goalId]);assert.equal(reviewed.phase,'review');
 }
});

// verifies: B-e5a20a86, B-e9f7a55d, B-c72d058d, B-a1038377
test('partial mixed decisions preserve authenticated FAIL evidence and create only the requested repair', () => {
  const f = fixture(3, true);
  assert.equal(f.certified.verdict, 'FAIL');
  const decisionIds = graph(f.root, f.goalId).nodes.filter(n => n.attributes?.ignore_disagreement).map(n => n.id);
  const originalReceipt = receipt(f.root, f.goalId);
  const recorded = gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', f.goalId, '--kind', 'certification', '--verdict', 'fail', '--summary', 'Residual substantive defect reproduced', '--producer', 'coder', '--certifier', 'independent', '--repro-command', 'Open product with ordinary input', '--transcript-fingerprint', originalReceipt.transcript_fingerprint]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  const evidenceId = recorded.event.payload.node_id;
  const consumedReceipt = receipt(f.root, f.goalId);
  assert.ok(consumedReceipt.consumed_by_operation_id);
  const before = graph(f.root, f.goalId).nodes.find(n => n.id === evidenceId);
  const accepted = answer(f, decisionIds[0], 'accept the ignore');
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(gdd(f.root, ['status', '--goal', f.goalId]).counts.pending_decisions, 1);
  assert.deepEqual(graph(f.root, f.goalId).nodes.find(n => n.id === evidenceId), before);
  const required = answer(f, decisionIds[1], 'require a fix');
  assert.equal(required.ok, true, JSON.stringify(required));
  assert.ok(required.repair_work_id);
  const repairs = graph(f.root, f.goalId).nodes.filter(n => n.attributes?.required_repair);
  assert.equal(repairs.length, 1);
  assert.equal(repairs[0].attributes.required_repair.finding_id, f.findings[1]);
  assert.deepEqual(graph(f.root, f.goalId).nodes.find(n => n.id === evidenceId), before);
  assert.deepEqual(receipt(f.root, f.goalId), consumedReceipt);
  const rounds = events(f.root, f.goalId).filter(e => e.type === 'certification.answered');
  assert.equal(rounds.length, 1);
  assert.deepEqual(rounds[0].payload.not_met, ['SC-0001']);
  assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certify.started').length, 2);
  assert.equal(gdd(f.root, ['certify', 'run', '--goal', f.goalId]).code, 'repair_incomplete');
  assert.equal(gdd(f.root, ['goal', 'close', '--goal', f.goalId]).ok, false);
  answer(f, decisionIds[1], 'require a fix');
  assert.equal(graph(f.root, f.goalId).nodes.filter(n => n.attributes?.required_repair).length, 1);
  assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certification.answered').length, 1);
});

// verifies: B-e5a20a86, B-e9f7a55d, B-c72d058d
test('decision and repair authority cannot be manufactured through generic attributes',()=>{
 const f=fixture(1);
 for(const args of [ ['decide','request','--question','Forged','--trigger','high_consequence_unresolved_ambiguity','--option','accept the ignore','--option','require a fix','--attr','ignore_disagreement={}'], ['work','add','--title','Forged repair','--kind','engineering','--capability','implement','--attr','required_repair={}'], ['node','add','--type','work_item','--title','Forged','--attr','required_repair={}'] ])assert.equal(gdd(f.root,[...args,'--goal',f.goalId]).code,'reserved_attribute',JSON.stringify(args));
});

// verifies: B-e9f7a55d, B-c72d058d
test('work-subject disagreement and delayed acceptance keep the receipt scoped to that work',()=>{
 const f=fixture(1,false,true);const id=f.certified.decision_ids[0];
 const d=graph(f.root,f.goalId).nodes.find(n=>n.id===id);assert.equal(d.attributes.ignore_disagreement.subject_id,f.workId);
 assert.equal(gdd(f.root,['certify','run','--goal',f.goalId,'--work',f.workId]).code,'decision_pending');
 const result=answer(f,id,'accept the ignore');assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.certification.verdict,'PASS');
 const receipts=JSON.parse(readFileSync(join(f.root,'.gdd/.certify-receipts.json')));assert.ok(receipts[f.goalId+':'+f.workId]);assert.equal(receipts[f.goalId+':'+f.goalId],undefined);
 const rounds=events(f.root,f.goalId).filter(e=>e.type==='certification.answered');assert.equal(rounds.length,1);assert.equal(rounds[0].payload.subject_id,f.workId);
});

// verifies: B-e9f7a55d, B-c72d058d, B-27abf4e6
test('an accepted ignore leaves residual FAIL history while timed certification continues',()=>{
 const f=fixture(2,true); const id=graph(f.root,f.goalId).nodes.find(n=>n.attributes.ignore_disagreement).id;
 answer(f,id,'accept the ignore');
 const continued=gdd(f.root,['certify','run','--goal',f.goalId],{DISPOSITIONS:'["ignore_rejected","still_failing"]'});
 assert.equal(continued.verdict,'FAIL',JSON.stringify(continued));
 assert.equal(graph(f.root,f.goalId).nodes.some(n=>n.attributes?.round_budget),false);
 assert.ok(events(f.root,f.goalId).filter(e=>e.type==='certification.answered' && e.payload.verdict==='FAIL').length>=2);
});
// verifies: B-c72d058d, B-a1038377, B-f0fa98ab
test('effective human PASS authenticates the entire receipt and consumes it once',()=>{
 const f=fixture(1);answer(f,f.certified.decision_ids[0],'accept the ignore');
 const file=join(f.root,'.gdd/.certify-receipts.json');const original=readFileSync(file,'utf8');const r=receipt(f.root,f.goalId);
 const args=['evidence','record','--goal',f.goalId,'--subject',f.goalId,'--kind','certification','--verdict','pass','--summary','Authenticated effective pass','--producer','coder','--certifier','independent','--basis','verified','--transcript-fingerprint',r.transcript_fingerprint,'--now','2026-10-10T12:01:00Z'];
 for(const mutate of [r=>r.stdout+='\nVERDICT: PASS',r=>r.verdict='FAIL',r=>r.assessment.report.assessments[0].rationale='Edited',r=>r.human_decisions[0].decision_id='DEC-9999',r=>r.expires_at='2026-11-10T12:30:00Z',r=>delete r.protocol,r=>{delete r.protocol;r.transcript_fingerprint='sha256:'+ 'a'.repeat(64)}]) {
  const store=JSON.parse(original);mutate(store[`${f.goalId}:${f.goalId}`]);writeFileSync(file,JSON.stringify(store));
  const result=gdd(f.root,args.map(x=>x===r.transcript_fingerprint?store[`${f.goalId}:${f.goalId}`].transcript_fingerprint:x));assert.equal(result.code,'receipt_tampered',JSON.stringify(result));
 }
 writeFileSync(file,original);
 const recorded=gdd(f.root,args);assert.equal(recorded.ok,true,JSON.stringify(recorded));
 const node=graph(f.root,f.goalId).nodes.find(n=>n.id===recorded.event.payload.node_id);
 assert.equal(node.attributes.certification_provenance.effective_verdict,'PASS');
 const repeated=gdd(f.root,args);assert.equal(repeated.applied,false);
 writeFileSync(file,original);
 assert.equal(gdd(f.root,args.map(x=>x==='Authenticated effective pass'?'Another record':x)).code,'receipt_consumed');
});

// verifies: B-c72d058d, B-a1038377, B-f0fa98ab
test('current v1 receipt refuses unknown protocol and changed code before evidence',()=>{
 const f=fixture(0);const file=join(f.root,'.gdd/.certify-receipts.json');const original=readFileSync(file,'utf8');const r=receipt(f.root,f.goalId);
 const args=['evidence','record','--goal',f.goalId,'--subject',f.goalId,'--kind','certification','--verdict','pass','--summary','Current receipt','--producer','coder','--certifier','independent','--basis','verified','--transcript-fingerprint',r.transcript_fingerprint];
 const store=JSON.parse(original);store[`${f.goalId}:${f.goalId}`].protocol='gdd-certification/unknown';writeFileSync(file,JSON.stringify(store));
 assert.equal(gdd(f.root,args).code,'receipt_tampered');writeFileSync(file,original);
 writeFileSync(join(f.root,'changed.mjs'),'export const changed = true;');
 assert.equal(gdd(f.root,args).code,'review_stale');
});

// verifies: B-d7b159f9, B-e5a20a86, B-a1038377, B-f0fa98ab
test('missed-bar raw FAIL records authenticated PASS while a residual failure records only FAIL',()=>{
 for(const missed of [true,false]) {
  const f=fixture(1,!missed,false,missed);const r=receipt(f.root,f.goalId);
  assert.equal(r.raw_verdict,'FAIL');assert.equal(r.verdict,missed?'PASS':'FAIL');
  const args=['evidence','record','--goal',f.goalId,'--subject',f.goalId,'--kind','certification','--summary','Effective result','--producer','coder','--certifier','independent','--transcript-fingerprint',r.transcript_fingerprint];
  assert.equal(gdd(f.root,[...args,'--verdict',missed?'fail':'pass',...(missed?['--repro-command','ordinary interaction']:['--basis','verified'])]).code,'verdict_mismatch');
  const result=gdd(f.root,[...args,'--verdict',missed?'pass':'fail',...(missed?['--basis','verified']:['--repro-command','ordinary interaction'])]);assert.equal(result.ok,true,JSON.stringify(result));
  const evidence=graph(f.root,f.goalId).nodes.find(n=>n.id===result.event.payload.node_id);assert.equal(evidence.attributes.certification_provenance.raw_verdict,'FAIL');
  const audit=gdd(f.root,['audit','--goal',f.goalId]);assert.ok(!audit.goals[0].checks.find(c=>c.id==='certification_required').errors.some(e=>e.includes('authentication')));
  const forged=graph(f.root,f.goalId);forged.nodes.find(n=>n.id===evidence.id).attributes.certification_provenance.raw_verdict='PASS';
  writeFileSync(join(f.root,'.gdd/goals',f.goalId,'graph.json'),JSON.stringify(forged));
  const tampered=gdd(f.root,['audit','--goal',f.goalId]);assert.ok(tampered.goals[0].checks.find(c=>c.id==='certification_required').errors.some(e=>e.includes('authentication')));
 }
});

// verifies: B-f0fa98ab, B-a1038377
test('historical verdict-line receipts retain their certification evidence contract',()=>{
 const root=fixtureDir('gdd-historical-receipt-');execFileSync('git',['init','-q'],{cwd:root});assert.equal(gdd(root,['init']).ok,true);
 const b=gdd(root,['behavior','capture','--statement','Historical fixture behavior','--applies-to','src/a.mjs','--defect','Fixture defect']);
 const started=gdd(root,['goal','start','--title','Historical receipt','--outcome','Legacy certification','--success','Works','--from-defect',b.behavior_id,'--input-form','none|Historical fixture has no uncontrolled inputs']);assert.equal(started.ok,true,JSON.stringify(started));const goalId=started.goal_id;
 assert.equal(gdd(root,['certify','configure','--reviewer','historical','--invoke','echo {brief}','--approved-by','fixture-author']).ok,true);
 const fp='sha256:'+'a'.repeat(64);const path=join(root,'.gdd/.certify-receipts.json');
 writeFileSync(path,JSON.stringify({[`${goalId}:${goalId}`]:{goal_id:goalId,work_id:null,transcript_fingerprint:fp,stdout:'VERDICT: PASS\n',created_at:'2026-10-10T12:00:00Z',expires_at:'2026-10-10T12:30:00Z',consumed_by_operation_id:null}}));
 const result=gdd(root,['evidence','record','--goal',goalId,'--subject',goalId,'--kind','certification','--verdict','pass','--summary','Historical pass','--producer','coder','--certifier','legacy reviewer','--basis','verified','--transcript-fingerprint',fp,'--now','2026-10-10T12:01:00Z']);assert.equal(result.ok,true,JSON.stringify(result));
 assert.equal(graph(root,goalId).nodes.find(n=>n.id===result.event.payload.node_id).attributes.certification_provenance,undefined);
});

// verifies: B-c72d058d, B-e9f7a55d, B-f25ea975, B-53f5909b
test('last acceptance preserves independent current failures and permits superseded observations', () => {
  for (const mode of ['current', 'superseded', 'withdrawn']) {
    const f = fixture(2);
    const recorded = gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'fail', '--summary', 'Independent regression fails']);
    assert.equal(recorded.ok, true, JSON.stringify(recorded));
    const evidenceId = recorded.event.payload.node_id;
    if (mode === 'superseded') {
      assert.equal(gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Later regression succeeds']).ok, true);
      assert.equal(gdd(f.root, ['finding', 'resolve', '--goal', f.goalId, '--node', recorded.event.payload.finding_id, '--resolution', 'Regression repaired and verified']).ok, true);
    }
    if (mode === 'withdrawn') {
      assert.equal(gdd(f.root, ['evidence', 'inadmissible', '--goal', f.goalId, '--node', evidenceId, '--reason', 'Observation is not admissible']).ok, true);
    }
    const before = graph(f.root, f.goalId).nodes.find(n => n.id === evidenceId);
    assert.equal(answer(f, f.certified.decision_ids[0], 'accept the ignore').certification, undefined);
    const accepted = answer(f, f.certified.decision_ids[1], 'accept the ignore');
    assert.equal(accepted.ok, true, JSON.stringify(accepted));
    assert.equal(accepted.certification?.verdict, mode === 'superseded' ? 'PASS' : undefined, mode);
    assert.deepEqual(graph(f.root, f.goalId).nodes.find(n => n.id === evidenceId), before);
    assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certification.answered').length, mode === 'superseded' ? 1 : 0);
    const beforeReplay = events(f.root, f.goalId);
    const replayed = answer(f, f.certified.decision_ids[1], 'accept the ignore');
    assert.equal(replayed.ok, mode !== 'superseded');
    if (mode !== 'superseded') assert.equal(replayed.replayed, true);
    assert.deepEqual(events(f.root, f.goalId), beforeReplay);
  }
});

// verifies: B-c72d058d, B-e9f7a55d
test('independent failures gate the requested work and goal without absorbing unrelated work', () => {
  for (const mode of ['scoped', 'unrelated', 'goal']) {
    const f = fixture(1, false, mode !== 'goal');
    const added = gdd(f.root, ['work', 'add', '--goal', f.goalId, '--title', 'Other work', '--kind', 'engineering', '--capability', 'implement']);
    assert.equal(added.ok, true);
    const other = added.event.payload.node_id;
    assert.equal(gdd(f.root, ['work', 'start', '--goal', f.goalId, '--node', other]).ok, true);
    const subject = mode === 'scoped' ? f.workId : other;
    const failure = gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', subject, '--kind', 'test', '--verdict', 'fail', '--summary', 'Separate failing regression']);
    assert.equal(failure.ok, true, JSON.stringify(failure));
    const before = graph(f.root, f.goalId).nodes.find(n => n.id === failure.event.payload.node_id);
    const accepted = answer(f, f.certified.decision_ids[0], 'accept the ignore');
    assert.equal(accepted.certification?.verdict, mode === 'unrelated' ? 'PASS' : undefined, mode);
    assert.deepEqual(graph(f.root, f.goalId).nodes.find(n => n.id === before.id), before);
  }
});

// verifies: B-c72d058d, B-08aedf05
test('an incomplete assessment after deferred review prevents old decision finalization', () => {
  const f = fixture(1);
  const original = readFileSync(f.reviewer, 'utf8');
  writeFileSync(f.reviewer, original.replace('complete:true', 'complete:false'));
  const returned = gdd(f.root, ['certify', 'run', '--goal', f.goalId]);
  // Pending decisions ordinarily prevent a new pass; clear that guard only in this malformed-state fixture.
  const path = join(f.root, '.gdd/goals', f.goalId, 'graph.json');
  const state = graph(f.root, f.goalId);
  state.nodes.find(n => n.id === f.certified.decision_ids[0]).status = 'resolved';
  writeFileSync(path, JSON.stringify(state));
  const incomplete = gdd(f.root, ['certify', 'run', '--goal', f.goalId]);
  assert.equal(returned.code, 'decision_pending');
  assert.equal(incomplete.code, 'certification_report_incomplete', JSON.stringify(incomplete));
  state.nodes.find(n => n.id === f.certified.decision_ids[0]).status = 'pending';
  writeFileSync(path, JSON.stringify(state));
  writeFileSync(f.reviewer, original);
  const accepted = answer(f, f.certified.decision_ids[0], 'accept the ignore');
  assert.equal(accepted.certification?.verdict, undefined);
  assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certification.answered').length, 0);
});

// verifies: B-c72d058d, B-f25ea975
test('a resolved finding cannot hide current failed goal evidence', () => {
  const f = fixture(1);
  const failed = gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', f.goalId, '--kind', 'test', '--verdict', 'fail', '--summary', 'Independent goal check fails']);
  assert.equal(failed.ok, true, JSON.stringify(failed));
  assert.equal(gdd(f.root, ['finding', 'resolve', '--goal', f.goalId, '--node', failed.event.payload.finding_id, '--resolution', 'Claimed repaired without fresh evidence']).ok, true);
  const accepted = answer(f, f.certified.decision_ids[0], 'accept the ignore');
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(accepted.certification?.verdict, undefined);
  assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certification.answered').length, 0);
});

// verifies: B-c72d058d, B-e9f7a55d
test('goal acceptance cannot bypass an outstanding repair from work certification', () => {
  const f = fixture(1, false, true, true);
  const reviewed = gdd(f.root, ['certify', 'run', '--goal', f.goalId]);
  assert.equal(reviewed.phase, 'review', JSON.stringify(reviewed));
  assert.equal(gdd(f.root, ['finding', 'ignore', '--goal', f.goalId, '--node', reviewed.finding_ids[0], '--rationale', 'Separate goal judgment', '--evidence', 'Goal evidence']).ok, true);
  const assessed = gdd(f.root, ['certify', 'run', '--goal', f.goalId], { DISPOSITIONS: '["ignore_rejected","missed_bar"]' });
  assert.equal(assessed.ok, true, JSON.stringify(assessed));
  const workAssessment = gdd(f.root, ['certify', 'run', '--goal', f.goalId, '--work', f.workId]);
  assert.equal(workAssessment.ok, true, JSON.stringify(workAssessment));
  const repair = answer(f, workAssessment.decision_ids[0], 'require a fix');
  assert.ok(repair.repair_work_id);
  const accepted = answer(f, assessed.decision_ids[0], 'accept the ignore');
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(accepted.certification?.verdict, undefined);
  assert.equal(graph(f.root, f.goalId).nodes.find(n => n.id === repair.repair_work_id).status, 'ready');
  const rounds = events(f.root, f.goalId).filter(e => e.type === 'certification.answered');
  assert.equal(rounds.length, 1);
  assert.equal(rounds[0].payload.subject_id, f.workId);
});

// verifies: B-c72d058d, B-e9f7a55d
test('last answer cannot reuse an earlier acceptance after its adjudication changes', () => {
  const f = fixture(2);
  assert.equal(answer(f, f.certified.decision_ids[0], 'accept the ignore').ok, true);
  const path = join(f.root, '.gdd/goals', f.goalId, 'graph.json');
  const state = graph(f.root, f.goalId);
  state.nodes.find(n => n.id === f.findings[0]).attributes.adjudication.rationale = 'Changed adjudication';
  writeFileSync(path, JSON.stringify(state));
  const accepted = answer(f, f.certified.decision_ids[1], 'accept the ignore');
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(accepted.certification?.verdict, undefined);
  assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certification.answered').length, 0);
});

// verifies: B-c72d058d
test('an unscoped goal blocking finding prevents final acceptance PASS', () => {
  const f = fixture(1);
  const finding = gdd(f.root, ['finding', 'add', '--why', 'fixture finding whose blocking the test decides', '--goal', f.goalId, '--classification', 'verification_failure', '--summary', 'Independent goal failure without a node subject']);
  assert.equal(finding.ok, true, JSON.stringify(finding));
  const accepted = answer(f, f.certified.decision_ids[0], 'accept the ignore');
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(accepted.certification?.verdict, undefined);
});

// verifies: B-a119f104, B-e9f7a55d
test('scoped pending decisions exclude ready, active and completed required repairs and retain eligible repair priority', () => {
  for (const status of ['ready', 'active', 'done', 'verified']) {
    for (const remaining of ['ordinary', 'repair', 'none']) {
      const f = fixture(remaining === 'repair' ? 2 : 1, false, false, false, () => {}, true);
      const repairs = f.certified.decision_ids.map(id => {
        const result = answer(f, id, 'require a fix');
        assert.equal(result.ok, true, JSON.stringify(result));
        return result.repair_work_id;
      });
      const blocked = repairs[0];
      if (status !== 'ready') assert.equal(gdd(f.root, ['work', 'start', '--goal', f.goalId, '--node', blocked]).ok, true);
      if (['done', 'verified'].includes(status)) {
        writeFileSync(join(f.root, 'repair.txt'), 'Actual repair');
        assert.equal(gdd(f.root, ['work', 'done', '--satisfies', 'SC-0001', '--claim', 'fixture work delivering the criterion this test asserts on', '--goal', f.goalId, '--node', blocked, '--changed', 'repair.txt']).ok, true);
      }
      if (status === 'verified') assert.equal(gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', blocked, '--kind', 'compatibility', '--verdict', 'pass', '--summary', 'Fixture compatibility observation; regression test still owed']).ok, true);
      let ordinary = null;
      if (remaining !== 'none') {
        const created = gdd(f.root, ['work', 'add', '--goal', f.goalId, '--title', 'Other unblocked work', '--kind', 'engineering', '--capability', 'implement', '--priority', '1']);
        assert.equal(created.ok, true, JSON.stringify(created));
        ordinary = created.event.payload.node_id;
      }
      const requested = gdd(f.root, ['decide', 'request', '--goal', f.goalId, '--question', 'Wait before this repair', '--trigger', 'material_intent_change', '--option', 'Allow', '--option', 'Stop', '--blocks', blocked]);
      assert.equal(requested.ok, true, JSON.stringify(requested));
      const decision = requested.event.payload.node_id;
      const next = gdd(f.root, ['next', '--goal', f.goalId]);
      assert.equal(next.ok, true, JSON.stringify(next));
      assert.deepEqual(next.node_ids, [remaining === 'none' ? decision : remaining === 'repair' ? repairs[1] : ordinary]);
      assert.equal(next.action, remaining === 'none' ? 'correct_decision_proposal' : 'execute_work');
      if (remaining !== 'none') {
        assert.deepEqual(next.decisions_pending, [decision]);
        assert.equal(next.human_authorization_required, false);
      } else assert.equal(next.human_authorization_required, false);
      assert.equal(answer(f, decision, 'Allow').ok, true);
      const resumed = gdd(f.root, ['next', '--goal', f.goalId]);
      assert.deepEqual(resumed.node_ids, [blocked], `${status}/${remaining}: ${JSON.stringify(resumed)}`);
      assert.equal(resumed.action, ['done', 'verified'].includes(status) ? 'produce_evidence' : status === 'active' ? 'finish_work' : 'execute_work');
    }
  }
});

// verifies: B-c72d058d, B-08aedf05
test("retirement changes prevent deferred acceptance from issuing a stale PASS", () => refuseStaleDeferredAcceptance("retirement"));

// verifies: B-c72d058d, B-08aedf05
test("repository envelope changes prevent deferred acceptance from issuing a stale PASS", () => refuseStaleDeferredAcceptance("repository envelope"));

// verifies: B-c72d058d, B-08aedf05
test("goal envelope changes prevent deferred acceptance from issuing a stale PASS", () => refuseStaleDeferredAcceptance("goal envelope"));

// verifies: B-c72d058d, B-08aedf05
test("risk changes prevent deferred acceptance from issuing a stale PASS", () => refuseStaleDeferredAcceptance("risk"));

// verifies: B-c72d058d, B-08aedf05
test("linked outcome changes prevent deferred acceptance from issuing a stale PASS", () => refuseStaleDeferredAcceptance("linked outcome"));

// verifies: B-c72d058d, B-08aedf05
test("proposed outcome changes prevent deferred acceptance from issuing a stale PASS", () => refuseStaleDeferredAcceptance("proposed outcome"));

// verifies: B-a1038377, B-08aedf05
test("retirement changes prevent consumption of a stale PASS receipt", () => refuseStaleReceiptConsumption("retirement"));

// verifies: B-a1038377, B-08aedf05
test("repository envelope changes prevent consumption of a stale PASS receipt", () => refuseStaleReceiptConsumption("repository envelope"));

// verifies: B-a1038377, B-08aedf05
test("goal envelope changes prevent consumption of a stale PASS receipt", () => refuseStaleReceiptConsumption("goal envelope"));

// verifies: B-a1038377, B-08aedf05
test("risk changes prevent consumption of a stale PASS receipt", () => refuseStaleReceiptConsumption("risk"));

// verifies: B-a1038377, B-08aedf05
test("linked outcome changes prevent consumption of a stale PASS receipt", () => refuseStaleReceiptConsumption("linked outcome"));

// verifies: B-a1038377, B-08aedf05
test("proposed outcome changes prevent consumption of a stale PASS receipt", () => refuseStaleReceiptConsumption("proposed outcome"));

// verifies: B-08aedf05
test("retirement changes obsolete a pending correction before invoking the reviewer", () => obsoletePendingCorrection("retirement"));
