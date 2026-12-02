// Process designer: Rodney Willis
// Shared fixture for the certification-decisions-*.test.mjs files. The cases were
// one file; they are split so the test runner can run the files in parallel.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixtureDir } from './fixture-temp.mjs';
import { fixtureClock, fixtureControllerArgs } from './session-fixture.mjs';
import { preTargetedCloseFixture, captureFixtureDelta } from './legacy-close-fixture.mjs';
import { spawnSync, execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync, symlinkSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// governs: none
export const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));
// Bootstrap uses the fixed human-answer instant; wall time must not advance a
// fixture past those answers or add elapsed milliseconds to exact receipts.
// governs: none
export function gdd(root, args, extra = {}) {
  preTargetedCloseFixture(root, args);
  recordRepairDelta(root, args);
  const { GDD_CERTIFICATION_CONFIG: ignored, ...env } = process.env;
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', root, '--actor', 'coder-test', ...args, '--json']), { encoding: 'utf8', env: { ...env, GDD_GATES_RUNNING: '1', ...extra }, maxBuffer: 20 * 1024 * 1024 });
  assert.ok(result.stdout, result.stderr);
  const answer = JSON.parse(result.stdout);
  preTargetedCloseFixture(root, args, answer);
  return answer;
}
// governs: none
const recordedRepairs = new Set();
/**
 * Certification runs close's behavior gates first, so a goal whose repair files are committed owes a
 * behavior delta before the reviewer is asked. Each repair file the fixture wrote is recorded once, as
 * a file-grain behavior this goal established.
 */
// governs: none
function recordRepairDelta(root, args) {
  if (args[0] !== 'certify' || args[1] !== 'run' || args.includes('--dry-run') || args.includes('--work')) return;
  const at = args.indexOf('--goal');
  if (at < 0) return;
  const files = readdirSync(root).filter(name => /^repair(-\d+)?\.txt$/.test(name)).sort();
  const key = `${root}|${args[at + 1]}|${files.join(',')}`;
  if (!files.length || recordedRepairs.has(key)) return;
  recordedRepairs.add(key);
  captureFixtureDelta(root, args[at + 1], `The fixture's repair files record the repair: ${files.join(', ')}.`, files);
}
// governs: none
export function graph(root, id) { return JSON.parse(readFileSync(join(root, '.gdd/goals', id, 'graph.json'))); }
// governs: none
export function events(root, id) { return readFileSync(join(root, '.gdd/goals', id, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse); }
// governs: none
export function receipt(root, id) { return JSON.parse(readFileSync(join(root, '.gdd/.certify-receipts.json')))[`${id}:${id}`]; }
// governs: none
export function fixture(count = 2, residual = false, work = false, missed = false, setup = () => {}, autonomous = false, clockStart = null) {
  const root = fixtureDir('gdd-decisions-');
  fixtureClock(root, clockStart || '2026-10-10T11:59:00Z');
  execFileSync('git', ['init', '-q'], { cwd: root });
  assert.equal(gdd(root, ['init']).ok, true);
  if (autonomous) assert.equal(gdd(root, ['autonomy', 'enable', '--approved-by', 'fixture-author']).ok, true);
  const b = gdd(root, ['behavior', 'capture', '--statement', 'Fixture behavior', '--applies-to', 'src/a.mjs', '--defect', 'Fixture defect']);
  const started = gdd(root, ['goal', 'start', ...(autonomous ? ['--autonomous'] : []), '--title', 'Decision fixture', '--outcome', 'Complete review', '--success', 'Works', '--from-defect', b.behavior_id, '--input-form', 'none|Fixture has no uncontrolled inputs']);
  const goalId = started.goal_id;
  // This producer exercises completed records from before targeted-run closure.
  preTargetedCloseFixture(root, ["goal", "close", "--goal", goalId]);
  let workId = null;
  if (work) {
    const created = gdd(root,["work","add","--goal",goalId,"--title","Scoped work","--kind","engineering","--capability","implement"]);
    workId=created.event.payload.node_id;assert.ok(workId,JSON.stringify(created));
    assert.equal(gdd(root,["work","start","--goal",goalId,"--node",workId]).ok,true);
    // No --satisfies: these tests assert which nodes a repair revalidation dispatches to,
    // and an edge from this item to SC-0001 would change that set.
    assert.equal(gdd(root,["work", "done", "--out-of-scope", "carries the certification fixture only; no success criterion depends on it","--goal",goalId,"--node",workId]).ok,true);
  }
  const subjectArgs = workId ? ["--work",workId] : [];
  const reviewer = join(root, 'reviewer.mjs');
  writeFileSync(reviewer, `import fs from 'node:fs';
const text=fs.readFileSync(process.argv[2],'utf8');const lines=text.split('\\n');
if(process.env.CAPTURE_BRIEF) fs.writeFileSync(process.env.CAPTURE_BRIEF,text);
const r=JSON.parse(lines[lines.indexOf('Report request:')+1]);
const target=text.match(/^Impact targets: ([^.\\n]+)\\.$/m)[1].split(', ')[0];
const e={kind:'interaction',reference:'Open product with ordinary input',input_origin:'Normal user input',expected:'Correct result',observed:'Incorrect result'};
const findings=r.phase==='review'?Array.from({length:${count}},(_,i)=>({key:'bug-'+i,summary:'Defect '+i,check_ids:[r.check_ids[0]],impact:{target_id:null,explanation:null},evidence:[e]})):[];
const dispositions=JSON.parse(process.env.DISPOSITIONS||'[]');
const assessments=r.finding_ids.map((finding_id,i)=>({finding_id,disposition:dispositions[i]||'ignore_rejected',reasonable:{status:dispositions[i]==='missed_bar'?'missed':'met',rationale:'Normal use independently reproduced',evidence:[e]},impact:{status:'met',target_id:target,rationale:'Purpose becomes false',evidence:[e]},rationale:'Independent explanation '+i,evidence:[e]}));
for(const [index,bars] of JSON.parse(process.env.BARS||'[]').entries()) for(const [name,status] of Object.entries(bars)) {assessments[index][name].status=status;assessments[index][name].evidence=status==='unresolved'?[]:[e];}
const coverage=r.check_ids.map((check_id,i)=>({check_id,result:i===0 && (findings.length || r.finding_ids.length)?'findings':'met',finding_refs:i===0?(r.phase==='review'?findings.map(f=>f.key):r.finding_ids):[],rationale:'Checked the requested promise',evidence:[e]}));
const verdict=r.phase==='review'?null:assessments.some(a=>a.disposition==='still_failing')?'FAIL':assessments.some(a=>a.disposition==='ignore_rejected')?'DEFER':assessments.some(a=>a.disposition==='missed_bar')?'FAIL':'PASS';
const report={protocol:r.protocol,request_id:r.request_id,subject_id:r.subject_id,phase:r.phase,corrects:r.corrects,complete:true,coverage,findings,assessments,proposed_verdict:verdict};
if(process.env.INCOMPLETE==='1') report.complete=false;
console.log('GDD_REPORT_BEGIN\\n'+JSON.stringify(report)+'\\nGDD_REPORT_END');
`);
  assert.equal(gdd(root, ['certify', 'configure', '--reviewer', 'fixture', '--invoke', `'${process.execPath}' '${reviewer}' {brief}`, '--approved-by', 'fixture-author']).ok,true);
  const certification = setup(root, goalId) || {};
  const reviewed = gdd(root, ['certify','run','--goal',goalId,...subjectArgs], count === 0 && !certification.reviewOnly ? (certification.extra || {}) : undefined);
  if (count === 0 && !certification.reviewOnly) {
    if (certification.incomplete) assert.equal(reviewed.code, 'certification_report_incomplete', JSON.stringify(reviewed));
    else assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
    return { root, goalId, workId, reviewer, findings: reviewed.finding_ids || [], certified: reviewed };
  }
  assert.equal(reviewed.ok,true,JSON.stringify(reviewed));
  for (const [i,id] of (reviewed.finding_ids || []).entries()) {
    if (certification.adjudicate?.(id, i)) continue;
    const args=residual && i===count-1?['finding','resolve','--node',id,'--resolution','Repaired the condition']:['finding','ignore','--node',id,'--rationale','Coder explanation '+i];
    assert.equal(gdd(root,[...args,'--goal',goalId,'--evidence','Coder evidence '+i]).ok,true);
  }
  if (certification.reviewOnly) return {root,goalId,workId,reviewer,findings:reviewed.finding_ids};
  const certified=gdd(root,['certify','run','--goal',goalId,...subjectArgs], certification.extra || (residual?{DISPOSITIONS:JSON.stringify(Array.from({length:count},(_,i)=>i===count-1?'still_failing':'ignore_rejected'))}:missed?{DISPOSITIONS:JSON.stringify(Array(count).fill('missed_bar'))}:{}));
  if (certification.incomplete) assert.equal(certified.code, 'certification_report_incomplete', JSON.stringify(certified));
  else assert.equal(certified.ok,true,JSON.stringify(certified));
  return {root,goalId,workId,reviewer,findings:reviewed.finding_ids,certified};
}
// governs: none
export function answer(f, id, choice, now='2026-10-10T12:00:00Z') {
  return gdd(f.root,['decide','answer','--goal',f.goalId,'--node',id,'--choice',choice,'--rationale','Human judgment for this finding','--approved-by','fixture-author','--now',now]);
}
// governs: none
export function reviewRejectedIgnore(status, work, choice) {
  const f = fixture(1, false, work, false, () => ({ reviewOnly: true }));
  const unrelated = gdd(f.root, ['work', 'add', '--goal', f.goalId, '--title', 'Unrelated work', '--kind', 'engineering', '--capability', 'implement']);
  assert.equal(unrelated.ok, true, JSON.stringify(unrelated));
  const goalPath = join(f.root, '.gdd/goals', f.goalId, 'goal.json');
  const goal = JSON.parse(readFileSync(goalPath, 'utf8'));
  goal.status = status;
  goal.landed_at = goal.updated_at;
  writeFileSync(goalPath, JSON.stringify(goal));
  const assessed = gdd(f.root, ['certify', 'run', '--goal', f.goalId, ...(work ? ['--work', f.workId] : [])]);
  assert.equal(assessed.ok, true, JSON.stringify(assessed));
  assert.equal(assessed.result, 'awaiting_decision');
  assert.equal(assessed.decision_ids.length, 1);
  const deferred = events(f.root, f.goalId).filter(e => e.type === 'certification.deferred');
  assert.equal(deferred.length, 1);
  assert.equal(deferred[0].payload.transcript_fingerprint, assessed.transcript_fingerprint);
  assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certification.answered').length, 0);
  assert.equal(existsSync(join(f.root, '.gdd/.certify-receipts.json')), false);
  assert.equal(gdd(f.root, ['next', '--goal', f.goalId]).action, 'correct_decision_proposal');
  const answered = answer(f, assessed.decision_ids[0], choice);
  assert.equal(answered.ok, true, JSON.stringify(answered));
  assert.equal(JSON.parse(readFileSync(goalPath, 'utf8')).status, status);
  if (choice === 'require a fix') {
    assert.ok(answered.repair_work_id);
    assert.equal(graph(f.root, f.goalId).nodes.find(n => n.id === answered.repair_work_id).status, 'ready');
    assert.equal(existsSync(join(f.root, '.gdd/.certify-receipts.json')), false);
    assert.equal(gdd(f.root, ['next', '--goal', f.goalId]).node_ids[0], answered.repair_work_id);
    assert.equal(gdd(f.root, ['work', 'start', '--goal', f.goalId, '--node', unrelated.event.payload.node_id]).code, 'goal_immutable');
    assert.equal(gdd(f.root, ['work', 'start', '--goal', f.goalId, '--node', answered.repair_work_id]).ok, true);
    assert.equal(gdd(f.root, ['work', 'block', '--goal', f.goalId, '--node', answered.repair_work_id]).ok, true);
    assert.equal(gdd(f.root, ['work', 'unblock', '--goal', f.goalId, '--node', answered.repair_work_id]).ok, true);
    assert.equal(gdd(f.root, ['work', 'start', '--goal', f.goalId, '--node', answered.repair_work_id]).ok, true);
    assert.equal(gdd(f.root, ['work', 'fail', '--goal', f.goalId, '--node', answered.repair_work_id]).ok, true);
    assert.equal(gdd(f.root, ['work', 'retry', '--goal', f.goalId, '--node', answered.repair_work_id]).ok, true);
    assert.equal(gdd(f.root, ['work', 'start', '--goal', f.goalId, '--node', answered.repair_work_id]).ok, true);
    writeFileSync(join(f.root, 'repair.txt'), 'Actual repair');
    const completed = gdd(f.root, ['work', 'done', '--satisfies', 'SC-0001', '--claim', 'fixture work delivering the criterion this test asserts on', '--goal', f.goalId, '--node', answered.repair_work_id, '--changed', 'repair.txt']);
    assert.equal(completed.ok, true, JSON.stringify(completed));
    const regression = gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', answered.repair_work_id, '--kind', 'test', '--verdict', 'pass', '--summary', 'Required repair regression passes']);
    assert.equal(regression.ok, true, JSON.stringify(regression));
    const next = gdd(f.root, ['next', '--goal', f.goalId]);
    const expectedRun = `./gdd certify run --goal ${f.goalId}${work ? ` --work ${f.workId}` : ''}`;
    assert.equal(next.action, 'produce_evidence');
    assert.deepEqual(next.node_ids, [answered.repair_work_id]);
    assert.equal(next.run, expectedRun);
    assert.equal(next.human_authorization_required, false);
    assert.equal(existsSync(join(f.root, '.gdd/.certify-receipts.json')), false);
    const incomplete = gdd(f.root, ['certify', 'run', '--goal', f.goalId, ...(work ? ['--work', f.workId] : [])], { DISPOSITIONS: '["fixed"]', INCOMPLETE: '1' });
    assert.equal(incomplete.code, 'certification_report_incomplete', JSON.stringify(incomplete));
    const correction = gdd(f.root, ['next', '--goal', f.goalId]);
    assert.equal(correction.action, 'correct_certification_report');
    assert.equal(correction.run, expectedRun + ' --correct-report ' + incomplete.details.transcript_fingerprint);
    assert.equal(existsSync(join(f.root, '.gdd/.certify-receipts.json')), false);
    const reassessed = gdd(f.root, ['certify', 'run', '--goal', f.goalId, ...(work ? ['--work', f.workId] : []), '--correct-report', incomplete.details.transcript_fingerprint], { DISPOSITIONS: '["fixed"]' });
    assert.equal(reassessed.ok, true, JSON.stringify(reassessed));
    assert.equal(reassessed.verdict, 'PASS');
    assert.equal(gdd(f.root, ['next', '--goal', f.goalId]).action, 'none');
    const consumed = gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', f.workId || f.goalId, '--kind', 'certification', '--verdict', 'pass', '--summary', 'Independent repair assessment completed', '--producer', 'coder', '--certifier', 'independent', '--basis', 'verified', '--transcript-fingerprint', reassessed.transcript_fingerprint]);
    assert.equal(consumed.ok, true, JSON.stringify(consumed));
    const refreshed = gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', answered.repair_work_id, '--kind', 'test', '--verdict', 'pass', '--summary', 'Fresh required repair regression observation']);
    assert.equal(refreshed.ok, true, JSON.stringify(refreshed));
    assert.equal(gdd(f.root, ['next', '--goal', f.goalId]).run, expectedRun);
    assert.equal(JSON.parse(readFileSync(goalPath, 'utf8')).status, status);
    return;
  }
  assert.equal(answered.certification?.verdict, 'PASS', JSON.stringify(answered));
  const consumed = gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', f.workId || f.goalId, '--kind', 'certification', '--verdict', 'pass', '--summary', 'Finished source deferred review', '--producer', 'coder', '--certifier', 'independent', '--basis', 'verified', '--transcript-fingerprint', assessed.transcript_fingerprint, '--now', '2026-10-10T12:01:00Z']);
  assert.equal(consumed.ok, true, JSON.stringify(consumed));
  assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certification.answered').length, 1);
  assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certify.started').length, 2);
}
// governs: none
export function checkDeferredAdjudications(work, mode) {
  let behaviorId, targetId;
  const f = fixture(3, false, work, false, (root, goalId) => {
    const behavior = gdd(root, ['behavior', 'capture', '--statement', 'Carry target rule', '--applies-to', 'src/target.mjs']);
    assert.equal(behavior.ok, true, JSON.stringify(behavior));
    behaviorId = behavior.behavior_id;
    const target = gdd(root, ['goal', 'start', '--title', 'Carry target goal', '--outcome', 'Repair separate scope', '--success', 'Works', '--legacy-source', 'Deferred acceptance regression fixture', '--approved-by', 'Test Approver']);
    assert.equal(target.ok, true, JSON.stringify(target));
    targetId = target.goal_id;
    return { reviewOnly: true, adjudicate: (id, i) => {
      if (i !== 2) return false;
      const destination = mode === 'target cancellation' ? ['--to', targetId] : ['--to-behavior', behaviorId];
      const carried = gdd(root, ['finding', 'carry', '--goal', goalId, '--node', id, ...destination, '--reason', 'The receiving scope owns this separate repair']);
      assert.equal(carried.ok, true, JSON.stringify(carried));
      return true;
    } };
  });
  const scoped = work ? ['--work', f.workId] : [];
  const assessed = gdd(f.root, ['certify', 'run', '--goal', f.goalId, ...scoped], { DISPOSITIONS: '["ignore_rejected","ignore_rejected","carried"]' });
  assert.equal(assessed.result, 'awaiting_decision', JSON.stringify(assessed));
  assert.equal(assessed.decision_ids.length, 2);
  const first = answer(f, assessed.decision_ids[0], 'accept the ignore');
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.certification, undefined);
  const carriedId = f.findings[2];
  const before = graph(f.root, f.goalId).nodes.find(n => n.id === carriedId).attributes.adjudication;
  let mutation;
  if (mode === 'goal retarget') mutation = ['finding', 'carry', '--goal', f.goalId, '--node', carriedId, '--to', targetId, '--reason', 'Receiving goal owns the correction instead'];
  if (mode === 'behavior retarget') {
    const target = gdd(f.root, ['behavior', 'capture', '--statement', 'Another carry target', '--applies-to', 'src/another.mjs']);
    assert.equal(target.ok, true, JSON.stringify(target));
    mutation = ['finding', 'carry', '--goal', f.goalId, '--node', carriedId, '--to-behavior', target.behavior_id, '--reason', 'Another behavior owns the correction instead'];
  }
  if (mode === 'defect resolution') mutation = ['behavior', 'amend', '--behavior', behaviorId, '--statement', 'Repaired carry target rule', '--resolves-defect'];
  if (mode === 'retirement') mutation = ['behavior', 'remove', '--behavior', behaviorId, '--reason', 'Fixture rule no longer applies', '--approved-by', 'fixture-author'];
  if (mode === 'uncarry') mutation = ['finding', 'uncarry', '--goal', f.goalId, '--node', carriedId];
  if (mode === 'target cancellation') mutation = ['goal', 'cancel', '--goal', targetId, '--reason', 'Receiving fixture is cancelled', '--approved-by', 'fixture-author'];
  if (mutation) {
    const result = gdd(f.root, mutation);
    assert.equal(result.ok, true, JSON.stringify(result));
    const carried = graph(f.root, f.goalId).nodes.find(n => n.id === carriedId);
    assert.notDeepEqual(carried.attributes.adjudication, before);
    if (['uncarry', 'target cancellation'].includes(mode)) {
      assert.equal(carried.status, 'pending');
      assert.equal(carried.attributes.adjudication, undefined);
    }
  }
  const accepted = answer(f, assessed.decision_ids[1], 'accept the ignore');
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  for (const id of assessed.decision_ids) {
    const decision = graph(f.root, f.goalId).nodes.find(n => n.id === id);
    assert.equal(decision.status, 'resolved');
    assert.equal(decision.attributes.choice, 'accept the ignore');
  }
  if (['unchanged', 'receipt uncarry'].includes(mode)) {
    assert.equal(accepted.certification?.verdict, 'PASS', JSON.stringify(accepted));
    if (mode === 'receipt uncarry') assert.equal(gdd(f.root, ['finding', 'uncarry', '--goal', f.goalId, '--node', carriedId]).ok, true);
    const consumed = gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', f.workId || f.goalId, '--kind', 'certification', '--verdict', 'pass', '--summary', 'Unchanged carried assessment', '--producer', 'coder', '--certifier', 'independent', '--basis', 'verified', '--transcript-fingerprint', assessed.transcript_fingerprint, '--now', '2026-10-10T12:01:00Z']);
    if (mode === 'receipt uncarry') assert.equal(consumed.code, 'review_stale', JSON.stringify(consumed));
    else assert.equal(consumed.ok, true, JSON.stringify(consumed));
  } else {
    assert.deepEqual(accepted.certification, { verdict: null, result: 'review_required' });
    assert.equal(events(f.root, f.goalId).filter(e => ['certification.answered', 'certification.receipted'].includes(e.type)).length, 0);
    assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certification.report-obsolete').length, 1);
    assert.equal(existsSync(join(f.root, '.gdd/.certify-receipts.json')), false);
    assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certify.started').length, 2);
    if (!['uncarry', 'target cancellation'].includes(mode)) {
      const current = gdd(f.root, ['certify', 'run', '--goal', f.goalId, ...scoped]);
      assert.equal(current.phase, 'review', JSON.stringify(current));
    }
  }
}
// governs: none
export function refuseLaterReceipt(mode) {
  const f = fixture(1, false, false, true);
  const passed = f.certified;
  assert.equal(passed.verdict, 'PASS');
  if (mode === 'goal-incomplete') {
    assert.equal(gdd(f.root, ['certify', 'run', '--goal', f.goalId], { INCOMPLETE: '1' }).code, 'certification_report_incomplete');
  } else {
    const work = gdd(f.root, ['work', 'add', '--goal', f.goalId, '--title', 'Additional verification', '--capability', 'verify']).event.payload.node_id;
    const reviewed = gdd(f.root, ['certify', 'run', '--goal', f.goalId, '--work', work]);
    assert.equal(reviewed.result, 'adjudication_required', JSON.stringify(reviewed));
    if (mode !== 'pending-adjudication') {
      for (const id of reviewed.finding_ids) assert.equal(gdd(f.root, ['finding', 'resolve', '--goal', f.goalId, '--node', id, '--resolution', 'Implemented repair', '--evidence', 'Regression results']).ok, true);
      const certified = gdd(f.root, ['certify', 'run', '--goal', f.goalId, '--work', work], { DISPOSITIONS: '["still_failing"]', ...(mode === 'nested-incomplete' ? { INCOMPLETE: '1' } : {}) });
      if (mode === 'nested-incomplete') assert.equal(certified.code, 'certification_report_incomplete');
      else assert.equal(certified.verdict, 'FAIL', JSON.stringify(certified));
    }
  }
  const recorded = gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', f.goalId, '--kind', 'certification', '--verdict', 'pass', '--summary', 'Earlier goal PASS', '--producer', 'coder', '--certifier', 'independent', '--basis', 'verified', '--transcript-fingerprint', passed.transcript_fingerprint]);
  assert.equal(recorded.code, 'review_stale', JSON.stringify(recorded));
  assert.equal(receipt(f.root, f.goalId).consumed_by_operation_id, null);
}
// governs: none
export function settleNestedAssessment(mode) {
  const f = fixture(1, ['finding', 'failure'].includes(mode), true, false, () => ({ reviewOnly: mode === 'finding' }));
  if (mode === 'repair' || mode === 'human') {
    const required = answer(f, f.certified.decision_ids[0], 'require a fix');
    assert.equal(required.ok, true, JSON.stringify(required));
    assert.equal(gdd(f.root, ['work', 'start', '--goal', f.goalId, '--node', required.repair_work_id]).ok, true);
    writeFileSync(join(f.root, 'repair.txt'), 'Actual repair');
    assert.equal(gdd(f.root, ['work', 'done', '--satisfies', 'SC-0001', '--claim', 'fixture work delivering the criterion this test asserts on', '--goal', f.goalId, '--node', required.repair_work_id, '--changed', 'repair.txt']).ok, true);
    assert.equal(gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', required.repair_work_id, '--kind', 'test', '--verdict', 'pass', '--summary', 'Repair regression passes']).ok, true);
  }
  const reviewed = gdd(f.root, ['certify', 'run', '--goal', f.goalId]);
  assert.equal(reviewed.result, 'adjudication_required', JSON.stringify(reviewed));
  for (const id of reviewed.finding_ids.filter(id => !f.findings.includes(id))) {
    const args = mode === 'human' ? ['ignore', '--rationale', 'Disputed goal ignore'] : ['resolve', '--resolution', 'Goal finding repaired'];
    assert.equal(gdd(f.root, ['finding', ...args, '--goal', f.goalId, '--node', id, '--evidence', 'Regression evidence']).ok, true);
  }
  const findingIds = [...new Set([...reviewed.finding_ids, ...f.findings])];
  let passed = gdd(f.root, ['certify', 'run', '--goal', f.goalId], { DISPOSITIONS: JSON.stringify(findingIds.map(id => mode === 'human' && !f.findings.includes(id) ? 'ignore_rejected' : 'fixed')) });
  if (mode === 'human') {
    assert.equal(passed.result, 'awaiting_decision', JSON.stringify(passed));
    const finalized = answer(f, passed.decision_ids[0], 'accept the ignore');
    assert.equal(finalized.certification?.verdict, 'PASS', JSON.stringify(finalized));
    passed = receipt(f.root, f.goalId);
  }
  assert.equal(passed.verdict, 'PASS', JSON.stringify(passed));
  const recorded = gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', f.goalId, '--kind', 'certification', '--verdict', 'pass', '--summary', 'Current goal assessment', '--producer', 'coder', '--certifier', 'independent', '--basis', 'verified', '--transcript-fingerprint', passed.transcript_fingerprint, ...(mode === 'human' ? ['--now', '2026-10-10T12:01:00Z'] : [])]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  const audit = gdd(f.root, ['audit', '--goal', f.goalId]);
  const certification = audit.goals[0].checks.find(check => check.id === 'certification_required');
  assert.equal(certification.passed, true, JSON.stringify(certification));
}
// governs: none
export function scopeIncompleteReview(related) {
  const f = fixture(1, false, true, true);
  const passed = f.certified;
  const laterWork = related ? f.workId : gdd(f.root, ['work', 'add', '--goal', f.goalId, '--title', 'Unrelated verification', '--capability', 'verify']).event.payload.node_id;
  assert.equal(gdd(f.root, ['certify', 'run', '--goal', f.goalId, '--work', laterWork], { INCOMPLETE: '1' }).code, 'certification_report_incomplete');
  const recorded = gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', f.workId, '--kind', 'certification', '--verdict', 'pass', '--summary', 'Earlier work PASS', '--producer', 'coder', '--certifier', 'independent', '--basis', 'verified', '--transcript-fingerprint', passed.transcript_fingerprint]);
  if (related) assert.equal(recorded.code, 'review_stale', JSON.stringify(recorded));
  else assert.equal(recorded.ok, true, JSON.stringify(recorded));
}
// governs: none
export function contractFixture(mode, count) {
  let change;
  const f = fixture(count, false, false, false, (root, goalId) => {
    const amend = args => gdd(root, ['goal', 'amend', '--goal', goalId, ...args, '--approved-by', 'fixture-author']);
    if (mode === 'retirement') {
      const captured = gdd(root, ['behavior', 'capture', '--statement', 'Additional contract behavior', '--applies-to', 'src/b.mjs']);
      assert.equal(captured.ok, true, JSON.stringify(captured));
      // A promised retirement must be carried out before certification starts, so the change promises it and then retires it.
      change = () => {
        const promised = amend(['--retires', captured.behavior_id]);
        assert.equal(promised.ok, true, JSON.stringify(promised));
        return gdd(root, ['behavior', 'remove', '--behavior', captured.behavior_id, '--reason', 'Fixture rule no longer applies', '--goal', goalId, '--approved-by', 'fixture-author']);
      };
    } else if (mode === 'repository envelope') {
      change = () => gdd(root, ['envelope', 'set', '--entry', 'ENV-node|platform|Node.js 24 or later.', '--approved-by', 'fixture-author']);
    } else if (mode === 'goal envelope') {
      change = () => amend(['--envelope-narrow', 'ENV-root-only|environment|Run only from the repository root.']);
    } else if (mode === 'risk') {
      change = () => amend(['--risk', 'high']);
    } else {
      const area = gdd(root, ['area', 'propose', '--name', 'Contract fixture']);
      assert.equal(area.ok, true, JSON.stringify(area));
      assert.equal(gdd(root, ['area', 'confirm', '--area', area.area_id, '--approved-by', 'fixture-author']).ok, true);
      const outcome = gdd(root, ['outcome', 'propose', '--statement', 'Users complete requested work.', '--area', area.area_id, ...(mode === 'proposed outcome' ? ['--goal', goalId] : ['--standing'])]);
      assert.equal(outcome.ok, true, JSON.stringify(outcome));
      if (mode === 'linked outcome') {
        assert.equal(gdd(root, ['outcome', 'confirm', '--outcome', outcome.outcome_id, '--approved-by', 'fixture-author']).ok, true);
        assert.equal(amend(['--outcome-id', outcome.outcome_id]).ok, true);
      }
      change = () => gdd(root, ['outcome', 'amend', '--outcome', outcome.outcome_id, '--statement', 'Users complete every requested work item.', '--approved-by', 'fixture-author']);
    }
  });
  return { ...f, change: () => { const result = change(); assert.equal(result.ok, true, JSON.stringify(result)); } };
}
// governs: none
export function refuseStaleDeferredAcceptance(mode) {
  const f = contractFixture(mode, 1);
  f.change();
  const accepted = answer(f, f.certified.decision_ids[0], 'accept the ignore');
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.deepEqual(accepted.certification, { verdict: null, result: 'review_required' });
  assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certification.answered').length, 0);
  assert.equal(existsSync(join(f.root, '.gdd/.certify-receipts.json')), false);
  const current = gdd(f.root, ['certify', 'run', '--goal', f.goalId]);
  assert.equal(current.phase, 'review', JSON.stringify(current));
}
// governs: none
export function refuseStaleReceiptConsumption(mode) {
  const f = contractFixture(mode, 0);
  const r = receipt(f.root, f.goalId);
  f.change();
  const recorded = gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', f.goalId, '--kind', 'certification', '--verdict', 'pass', '--summary', 'Stale receipt attempt', '--producer', 'coder', '--certifier', 'independent', '--basis', 'verified', '--transcript-fingerprint', r.transcript_fingerprint]);
  assert.equal(recorded.code, 'review_stale', JSON.stringify(recorded));
  assert.equal(receipt(f.root, f.goalId).consumed_by_operation_id, null);
  assert.equal(gdd(f.root, ['certify', 'run', '--goal', f.goalId]).phase, 'review');
}
// governs: none
export function obsoletePendingCorrection(mode) {
  const f = contractFixture(mode, 0);
  const incomplete = gdd(f.root, ['certify', 'run', '--goal', f.goalId], { INCOMPLETE: '1' });
  assert.equal(incomplete.code, 'certification_report_incomplete', JSON.stringify(incomplete));
  const before = events(f.root, f.goalId).filter(e => e.type === 'certify.started').length;
  f.change();
  const corrected = gdd(f.root, ['certify', 'run', '--goal', f.goalId, '--correct-report', incomplete.details.transcript_fingerprint]);
  assert.equal(corrected.code, 'certification_report_stale', JSON.stringify(corrected));
  assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certify.started').length, before);
  assert.equal(gdd(f.root, ['certify', 'run', '--goal', f.goalId]).phase, 'review');
}
// governs: none
export function agentResolve(f, id, selected) {
  const bin=join(f.root,'.gdd','proposal-bin');mkdirSync(bin,{recursive:true});
  const coverage={delivered_behavior:'The fixture purpose remains mandatory',remaining_checks:['Current independent certification'],removed_checks:[],removal_reason:'No delivery obligation removed'};
  const effect={verdict:'absent',rationale:'Selected fixture consequence retains boundaries',evidence_refs:[]};
  const payload={protocol:'gdd-decision-proposal/1',selected,rejected:[{option:selected==='accept the ignore'?'require a fix':'accept the ignore',reason:'Independent selected disposition preserves mandatory delivery'}],rationale:'Independent current support for this finding only',outcome_ids:[],constraint_ids:[],evidence_refs:[],coverage_before:coverage,coverage_after:coverage,effects:{outcome_scope:effect,destructive_irreversible:effect,trust_regulated_data:effect,breaking:effect,planned_break_authorization:null}};
  const file=join(f.root,'.gdd','proposal.json');writeFileSync(file,JSON.stringify(payload));
  const shPath = value => value.replace(/\\/g, '/');
  const codexScript = join(f.root, '.gdd', 'codex-propose.mjs');
  writeFileSync(codexScript, `import { spawnSync } from 'node:child_process';\nconst r = spawnSync(process.execPath, [${JSON.stringify(controller)}, '--workspace', ${JSON.stringify(f.root)}, 'decide', 'propose', '--goal', ${JSON.stringify(f.goalId)}, '--node', ${JSON.stringify(id)}, '--proposal-file', ${JSON.stringify(file)}], { encoding: 'utf8' });\nprocess.stdout.write(r.stdout);\nprocess.exitCode = r.status;\n`);
  writeFileSync(join(bin, 'codex'), `#!/bin/sh\nexec "${shPath(process.execPath)}" "${shPath(codexScript)}" "$@"\n`, { mode: 0o755 });
  const claudeScript = join(f.root, '.gdd', 'claude-assess.mjs');
  writeFileSync(claudeScript, `import { readFileSync } from 'node:fs';\nimport assert from 'node:assert/strict';\nconst p = process.env.GDD_RUN_PROMPT;\nconst ref = JSON.parse(p.slice(p.lastIndexOf('Request reference: ') + 19));\nconst r = JSON.parse(readFileSync(ref.request_file, 'utf8'));\nassert.ok(p.length < 16000);\nconst j = { verdict: 'preserved', rationale: 'Independent fixture delivery check', evidence_refs: [] };\nconst e = { verdict: 'absent', rationale: 'Selected consequences checked', evidence_refs: [] };\nconsole.log('GDD_REPORT_BEGIN\\n' + JSON.stringify({ protocol: 'gdd-proposal-assessment/1', ...Object.fromEntries(['request_id', 'goal_id', 'decision_id', 'proposal_id', 'proposal_revision', 'proposal_digest', 'reviewed_fingerprint'].map(k => [k, r[k]])), complete: true, delivery: j, constraints: j, effects: { outcome_scope: e, destructive_irreversible: e, trust_regulated_data: e, breaking: e }, amendments: [] }) + '\\nGDD_REPORT_END');\n`);
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec "${shPath(process.execPath)}" "${shPath(claudeScript)}" "$@"\n`, { mode: 0o755 });
  const extra = { PATH: bin + (process.platform === 'win32' ? ';' : ':') + process.env.PATH };
  for(const [role,rung] of [['coder','codex fixture high'],['advisor','claude independent high']]) { const set=gdd(f.root,['models','set','--role',role,'--rung',rung,'--approved-by','Fixture human'],extra);assert.equal(set.ok,true,JSON.stringify(set)); }
  assert.equal(gdd(f.root,['run','--goal',f.goalId,'--role','coder'],extra).status,'succeeded');
  const proposal=graph(f.root,f.goalId).nodes.findLast(n=>n.attributes.protocol==='gdd-bound-proposal/1').id;
  const assessed=gdd(f.root,['proposal','assess','--goal',f.goalId,'--proposal',proposal],extra);assert.equal(assessed.ok,true,JSON.stringify(assessed));
  return gdd(f.root,['decide','resolve','--goal',f.goalId,'--node',id,'--proposal',proposal,'--assessment',assessed.assessment,'--chose',selected,'--rejected',payload.rejected[0].option+'|'+payload.rejected[0].reason,'--reason',payload.rationale],extra);
}
// governs: B-4da30fcb
export function revalidateCompletedRepairs(count, status, scopedWork, premise, prior) {
  let upstream = null;
  const f = fixture(count, false, scopedWork, false, (root, goalId) => {
    assert.equal(gdd(root, ['goal', 'amend', '--goal', goalId, '--success', 'Unrelated result', '--constraint', 'Preserve repair inputs', '--approved-by', 'fixture-author']).ok, true);
    const reviewer = join(root, 'reviewer.mjs');
    if (premise === 'constraint') writeFileSync(reviewer, readFileSync(reviewer, 'utf8').replaceAll('r.check_ids[0]', '"CON-0001"').replaceAll('i===0', 'check_id==="CON-0001"'));
    if (['reviewed-work', 'transitive'].includes(premise)) {
      upstream = graph(root, goalId).nodes.find(n => n.type === 'work_item').id;
      writeFileSync(reviewer, readFileSync(reviewer, 'utf8').replaceAll('r.check_ids[0]', 'r.subject_id').replaceAll('i===0', 'check_id===r.subject_id'));
      if (premise === 'transitive') {
        const parent = gdd(root, ['work', 'add', '--goal', goalId, '--title', 'Upstream reviewed premise', '--capability', 'implement']);
        const parentId = parent.event.payload.node_id;
        assert.equal(gdd(root, ['work', 'start', '--goal', goalId, '--node', parentId]).ok, true);
        assert.equal(gdd(root, ['work', 'done', '--satisfies', 'SC-0001', '--claim', 'fixture work delivering the criterion this test asserts on', '--goal', goalId, '--node', parentId]).ok, true);
        assert.equal(gdd(root, ['edge', 'add', '--goal', goalId, '--source', upstream, '--target', parentId, '--relation', 'depends_on']).ok, true);
        upstream = parentId;
      }
    }
    return { reviewOnly: true, adjudicate: () => true };
  });
  const call = (args, env = {}) => {
    const result = gdd(f.root, [...args, '--goal', f.goalId], env);
    assert.equal(result.ok, true, JSON.stringify(result));
    return result;
  };
  if (['reviewed-work', 'transitive'].includes(premise)) {
    const reviewer = join(f.root, 'reviewer.mjs');
    const knownWorkFindings = JSON.stringify(f.findings);
    const coverage = 'const coverage=r.check_ids.map(check_id=>({check_id,result:"met",finding_refs:[],rationale:"Checked requested promise",evidence:[e]}));for(const row of coverage){row.finding_refs=r.phase==="review"?findings.filter(f=>f.check_ids.includes(row.check_id)).map(f=>f.key):r.finding_ids.filter(id=>(' + knownWorkFindings + '.includes(id)?' + JSON.stringify(f.workId) + ':"SC-0001")===row.check_id);if(row.finding_refs.length)row.result="findings";}';
    writeFileSync(reviewer, readFileSync(reviewer, 'utf8').replaceAll('check_ids:[r.subject_id]', 'check_ids:[r.subject_id===' + JSON.stringify(f.goalId) + '?"SC-0001":r.subject_id]').replace(/^const coverage=.*;$/m, coverage));
  }
  const receiver = gdd(f.root, ['goal', 'start', '--title', 'Repair receiver', '--outcome', 'Receive repair', '--success', 'Works', '--legacy-source', 'Historical fixture work', '--approved-by', 'Test Approver']);
  assert.equal(receiver.ok, true, JSON.stringify(receiver));
  for (const id of f.findings) call(['finding', 'carry', '--node', id, '--to', receiver.goal_id]);
  const source = JSON.parse(readFileSync(join(f.root, '.gdd/goals', f.goalId, 'goal.json')));
  call(['behavior', 'amend', '--behavior', source.origin.defect_behavior_id, '--statement', 'Fixture defect repaired', '--resolves-defect', '--approved-by', 'fixture-author']);
  call(['evidence', 'record', '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Criterion checked']);
  for (const id of ['SC-0002', 'CON-0001']) call(['evidence', 'record', '--subject', id, '--kind', 'test', '--verdict', 'pass', '--summary', 'Historical promise checked']);
  if (scopedWork) {
    const wholeReview = call(['certify', 'run']);
    for (const findingId of wholeReview.finding_ids) {
      call(['finding', 'carry', '--node', findingId, '--to', receiver.goal_id]);
    }
  }
  const certified = call(['certify', 'run'], { DISPOSITIONS: JSON.stringify(Array(count * 2).fill('carried')) });
  call(['evidence', 'record', '--subject', f.goalId, '--kind', 'certification', '--verdict', 'pass', '--summary', 'Independent carry assessment', '--producer', 'coder', '--certifier', 'fixture', '--basis', 'verified', '--transcript-fingerprint', certified.transcript_fingerprint]);
  call(['goal', 'close']);
  if (status === 'accepted') call(['goal', 'accept', '--approved-by', 'fixture-author']);
  for (const id of f.findings) {
    call(['finding', 'uncarry', '--node', id]);
    call(['finding', 'ignore', '--node', id, '--rationale', 'Repair considered unnecessary', '--evidence', 'Observed supported input']);
  }
  const disputed = call(['certify', 'run', ...(scopedWork ? ['--work', f.workId] : [])]);
  const bin = join(f.root, 'bin');
  mkdirSync(bin);
  const shPath = value => value.replace(/\\/g, '/');
  const marker = join(f.root, 'launched');
  writeFileSync(join(bin, 'codex'), '#!/bin/sh\ntouch "' + shPath(marker) + '"\nexit 0\n', { mode: 0o755 });
  const env = { PATH: process.platform === 'win32' ? `${bin};${process.env.PATH || ''}` : `${bin}:/usr/bin:/bin` };
  const ladder = gdd(f.root, ['models', 'set', '--role', 'advisor', '--rung', 'codex fake high', '--approved-by', 'fixture-author'], env);
  assert.equal(ladder.ok, true, JSON.stringify(ladder));
  const assertPending = (pending, node) => {
    const before = ['goal.json', 'graph.json', 'goal.md', 'events.jsonl'].map(name => readFileSync(join(f.root, '.gdd/goals', f.goalId, name), 'utf8'));
    const next = call(['next']);
    const invalidated = graph(f.root, f.goalId).nodes.filter(n => n.status === 'invalidated').map(n => n.id);
    if (invalidated.length) {
      assert.equal(next.action, 'revalidate');
      assert.deepEqual(next.node_ids, invalidated);
      assert.equal(next.session.end, false);
      return;
    }
    assert.equal(next.action, 'correct_decision_proposal');
    assert.deepEqual(next.node_ids, pending.slice(0,1));
    assert.match(next.run, /run --role planner/);
    assert.equal(next.session.end, false);
    for (const dry of [[], ['--dry-run']]) {
      for (const scope of [[], ['--node', node]]) {
        assert.equal(gdd(f.root, ['run', '--goal', f.goalId, '--role', 'advisor', ...scope, ...dry], env).code, 'goal_immutable');
      }
    }
    assert.deepEqual(['goal.json', 'graph.json', 'goal.md', 'events.jsonl'].map(name => readFileSync(join(f.root, '.gdd/goals', f.goalId, name), 'utf8')), before);
    assert.equal(existsSync(marker), false);
    assert.equal(existsSync(join(f.root, '.gdd/runs')), false);
  };
  assertPending(disputed.decision_ids, f.findings[0]);
  const repairs = disputed.decision_ids.map((id, index) => {
    const repair = answer(f, id, 'require a fix');
    if (index < disputed.decision_ids.length - 1) {
      call(['invalidate', '--node', repair.repair_work_id, '--reason', 'Changed premise while a second human answer is pending']);
      assertPending(disputed.decision_ids.slice(index + 1), repair.repair_work_id);
      call(['revalidate', '--node', repair.repair_work_id, '--justification', 'Premise independently checked before remaining answer']);
    }
    return repair;
  });
  const repair = repairs[0];
  for (const repair of repairs) {
    assert.ok(repair.repair_work_id, JSON.stringify(repair));
    if (prior !== 'ready') call(['work', 'start', '--node', repair.repair_work_id]);
    if (prior === 'done') {
      writeFileSync(join(f.root, 'repair.txt'), 'Actual repair');
      call(['work', 'done', '--satisfies', 'SC-0001', '--claim', 'fixture work delivering the criterion this test asserts on', '--node', repair.repair_work_id, '--changed', 'repair.txt']);
    }
    if (premise === 'repair') call(['invalidate', '--node', repair.repair_work_id, '--reason', 'New supported input changes the required repair premise']);
  }
  const repairIds = repairs.map(repair => repair.repair_work_id);
  if (premise !== 'repair') call(['invalidate', '--node', premise === 'criterion' ? 'SC-0001' : premise === 'constraint' ? 'CON-0001' : upstream, '--reason', 'Repair depends on this changed upstream premise']);
  const recoveryIds = graph(f.root, f.goalId).nodes.filter(n => n.status === 'invalidated').map(n => n.id);
  const hold = call(['decide', 'request', '--question', 'Allow this review recovery?', '--trigger', 'risk_acceptance_or_control_waiver', '--option', 'Allow', '--option', 'Stop']);
  assertPending([hold.event.payload.node_id], repairIds[0]);
  call(['decide', 'answer', '--node', hold.event.payload.node_id, '--choice', 'Allow', '--rationale', 'Human authorized review recovery', '--approved-by', 'fixture-author']);
  const recoveryScript = join(f.root, 'codex-recovery.mjs');
  writeFileSync(recoveryScript,
    'import {execFileSync} from "node:child_process";import fs from "node:fs";fs.writeFileSync(' + JSON.stringify(marker) + ',"yes");' +
    'execFileSync(process.execPath,' + JSON.stringify([controller, '--workspace', f.root, 'revalidate', '--goal', f.goalId, ...recoveryIds.flatMap(id => ['--node', id]), '--justification', 'New premise independently checked']) + ');\n');
  writeFileSync(join(bin, 'codex'), `#!/bin/sh\nexec "${shPath(process.execPath)}" "${shPath(recoveryScript)}"\n`, { mode: 0o755 });
  const selected = call(['next']);
  assert.equal(selected.action, 'revalidate');
  assert.equal(selected.role, 'advisor');
  assert.deepEqual(selected.node_ids, recoveryIds);
  assert.equal(selected.run, './gdd run --role advisor --goal ' + f.goalId + (recoveryIds.length === 1 ? ' --node ' + recoveryIds[0] : ''));
  assert.deepEqual(selected.session, { end: false });
  const previewBefore = ['goal.json', 'graph.json', 'goal.md', 'events.jsonl'].map(name => readFileSync(join(f.root, '.gdd/goals', f.goalId, name), 'utf8'));
  call([...selected.run.split(' ').slice(1), '--dry-run'], env);
  assert.deepEqual(['goal.json', 'graph.json', 'goal.md', 'events.jsonl'].map(name => readFileSync(join(f.root, '.gdd/goals', f.goalId, name), 'utf8')), previewBefore);
  assert.equal(existsSync(join(f.root, '.gdd/runs')), false);
  assert.equal(existsSync(marker), false);
  const before = readFileSync(join(f.root, '.gdd/goals', f.goalId, 'events.jsonl'), 'utf8');
  for (const role of ['coder', 'planner', 'tasker', 'certifier']) {
    assert.equal(gdd(f.root, ['run', '--goal', f.goalId, '--role', role, '--node', repair.repair_work_id], env).code, 'goal_immutable');
  }
  for (const extra of [...(recoveryIds.length === 1 ? [[]] : recoveryIds.map(id => ['--node', id])), ['--node', f.findings[0]], ['--node', 'SC-0002'], ['--node', 'WORK-9999'], ['--node'], ['--node', 'false']]) {
    assert.equal(gdd(f.root, ['run', '--goal', f.goalId, '--role', 'advisor', ...extra], env).ok, false);
  }
  assert.equal(readFileSync(join(f.root, '.gdd/goals', f.goalId, 'events.jsonl'), 'utf8'), before);
  assert.equal(existsSync(marker), false);
  const graphPath = join(f.root, '.gdd/goals', f.goalId, 'graph.json');
  const bound = readFileSync(graphPath, 'utf8');
  const unbound = JSON.parse(bound);
  unbound.nodes.find(n => n.id === repairs.at(-1).event.payload.node_id).attributes.repair_work_id = null;
  writeFileSync(graphPath, JSON.stringify(unbound));
  assert.equal(gdd(f.root, selected.run.split(' ').slice(1), env).code, 'goal_immutable');
  assert.equal(existsSync(marker), false);
  writeFileSync(graphPath, bound);
  call(['invalidate', '--node', 'SC-0002', '--reason', 'Unrelated premise must not join a scoped repair dispatch']);
  const mixed = call(['next']);
  assert.deepEqual(mixed.node_ids, recoveryIds);
  call([...mixed.run.split(' ').slice(1), '--dry-run'], env);
  assert.equal(existsSync(marker), false);
  call(['revalidate', '--node', 'SC-0002', '--justification', 'Historical criterion independently checked']);
  const dispatched = gdd(f.root, selected.run.split(' ').slice(1), env);
  assert.equal(dispatched.ok, true, JSON.stringify(dispatched));
  assert.equal(dispatched.status, 'succeeded');
  assert.equal(readFileSync(marker, 'utf8'), 'yes');
  for (const id of repairIds) assert.equal(graph(f.root, f.goalId).nodes.find(n => n.id === id).status, 'ready');
  assert.equal(call(['next']).action, 'execute_work');
  const runs = events(f.root, f.goalId).filter(e => ['run.started','run.finished'].includes(e.type));
  assert.deepEqual(runs.map(e => e.type), ['run.started', 'run.finished']);
  assert.equal(runs[1].payload.start_event_id, runs[0].id);
  assert.equal(runs[1].payload.role, runs[0].payload.role);
  assert.equal(runs[1].payload.node, runs[0].payload.node);
  assert.equal(runs[0].payload.node, recoveryIds.length === 1 ? recoveryIds[0] : null);
  assert.equal(runs[1].payload.round, runs[0].payload.round);
  assert.equal(JSON.parse(readFileSync(join(f.root, '.gdd/goals', f.goalId, 'goal.json'))).status, status);
  call(['invalidate', '--node', 'SC-0002', '--reason', 'Unrelated historical criterion needs a new observation']);
  const unrelated = call(['next']);
  assert.equal(unrelated.action, 'execute_work');
  assert.ok(!unrelated.node_ids.includes('SC-0002'));
  const beforeUnrelated = events(f.root, f.goalId).length;
  assert.equal(gdd(f.root, ['run', '--goal', f.goalId, '--role', 'advisor', '--node', 'SC-0002'], env).code, 'goal_immutable');
  assert.equal(events(f.root, f.goalId).length, beforeUnrelated);
}
