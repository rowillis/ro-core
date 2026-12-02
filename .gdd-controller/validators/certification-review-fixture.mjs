// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { fixtureControllerArgs } from './session-fixture.mjs';
import { commitFixtureSetup, preTargetedCloseFixture } from './legacy-close-fixture.mjs';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// governs: none
export const request = { protocol: 'gdd-certification/1', phase: 'review', request_id: 'request-1', subject_id: 'GOAL-2026-10-fixture', check_ids: ['SC-0001'], impact_ids: ['GOAL-2026-10-fixture'], finding_ids: [], corrects: null };
// governs: none
export const evidence = { kind: 'command', reference: 'node app.mjs /tmp/input', input_origin: 'Normal product input', expected: 'Correct output', observed: 'Correct output' };

// governs: none
export function report(extra = {}) {
  return { protocol: request.protocol, request_id: request.request_id, subject_id: request.subject_id, phase: 'review', corrects: null, complete: true, coverage: [{ check_id: 'SC-0001', result: 'met', finding_refs: [], rationale: 'The command succeeds', evidence: [evidence] }], findings: [], assessments: [], proposed_verdict: null, ...extra };
}
// governs: none
export function frame(value) { return `GDD_REPORT_BEGIN\n${JSON.stringify(value)}\nGDD_REPORT_END\n`; }

// governs: none
export const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));
// governs: none
export function gdd(root, args, extra = {}) {
  preTargetedCloseFixture(root, args);
  const { GDD_CERTIFICATION_CONFIG: ignored, ...env } = process.env;
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', root, '--actor', 'coder-test', ...args, '--json']), { encoding: 'utf8', env: { ...env, GDD_GATES_RUNNING: '1', ...extra }, maxBuffer: 20 * 1024 * 1024 });
  assert.ok(result.stdout, result.stderr);
  preTargetedCloseFixture(root, args, JSON.parse(result.stdout));
  return JSON.parse(result.stdout);
}
// governs: none
export function fixture({ success = ['Works'] } = {}) {
  const root = fixtureDir('gdd-review-v1-');
  execFileSync('git', ['init', '-q'], { cwd: root });
  assert.equal(gdd(root, ['init']).ok, true);
  // Outside the repository: the reviewer script is not product code, so certify run's close gates never see it as a changed, unclassified declaration.
  const reviewer = join(fixtureDir('gdd-review-reviewer-'), 'reviewer.mjs');
  writeFileSync(reviewer, `import fs from 'node:fs';
const text = fs.readFileSync(process.argv[2], 'utf8');
const lines = text.split('\\n');
const request = JSON.parse(lines[lines.indexOf('Report request:') + 1]);
const evidence = ${JSON.stringify(evidence)};
const findings = Array.from({length:Number(process.env.REVIEW_COUNT || (process.env.REVIEW_FINDINGS === '1' ? 1 : 0))}, (_,i) => ({key:'bug-'+i,summary:'Reported defect '+i,check_ids:request.check_ids,impact:{target_id:process.env.IMPACT_TARGET || null,explanation:process.env.IMPACT_TARGET?'The requested outcome fails in normal use':null},evidence:[]}));
const coverage = request.check_ids.map(check_id => ({check_id,result:findings.length?'findings':'met',finding_refs:findings.map(f=>f.key),rationale:'Checked the complete request',evidence:[evidence]}));
const assessments = request.phase === 'certify' ? request.finding_ids.map(finding_id => ({finding_id,disposition:process.env.ASSESS_DISPOSITION || 'missed_bar',reasonable:{status:process.env.ASSESS_DISPOSITION?'met':'missed',rationale:'Checked realistic input origin independently',evidence:[evidence]},impact:{status:'met',target_id:process.env.IMPACT_TARGET || request.subject_id,rationale:'The result violates the technical purpose',evidence:[evidence]},rationale:'Compared independent reproduction with coder explanation',evidence:[evidence]})) : [];
const response = {...request,complete:true,coverage,findings,assessments,proposed_verdict:request.phase==='certify'?(process.env.ASSESS_VERDICT || (assessments.length?'FAIL':'PASS')):null};
if(process.env.KNOWN_COVERAGE === '1') response.coverage.forEach(row=>{row.result='findings';row.finding_refs=request.finding_ids;});
if(process.env.COVERAGE_RATIONALE) response.coverage.forEach(row=>{row.rationale=process.env.COVERAGE_RATIONALE;});
if(process.env.COVERAGE_RATIONALES) response.coverage.forEach(row=>{row.rationale=JSON.parse(process.env.COVERAGE_RATIONALES)[row.check_id] ?? row.rationale;});
if(process.env.ASSESS_INCOMPLETE==='1' && assessments.length) assessments[0].evidence=[];
delete response.check_ids; delete response.finding_ids; delete response.evidence_ids; delete response.record_references;
if(process.env.REVIEW_INVALID === '1') response.coverage=[];
if(process.env.OMIT_CHECK) response.coverage=response.coverage.filter(row=>row.check_id!==process.env.OMIT_CHECK);
if(process.env.REPORT_MODE === 'early-stop') { response.coverage=response.coverage.slice(0,1); response.complete=false; }
if(process.env.REPORT_MODE === 'omit-assessment') response.assessments=[];
if(process.env.REPORT_MODE === 'correct-coverage') response.corrections=request.check_ids.map(reference=>({section:'coverage',reference,rationale:'Restored the discovered findings after rechecking the interrupted assessment',evidence:[evidence]}));
if(process.env.REPORT_MODE === 'invalid-observation') response.findings[0].unexpected=true;
if(process.env.REPORT_MODE === 'malformed') { console.log('GDD_REPORT_BEGIN\\n{\\nGDD_REPORT_END'); process.exit(0); }
if(process.env.REPORT_MODE === 'no-cause') { response.proposed_verdict='FAIL'; response.coverage.forEach(row=>{row.result='met';row.finding_refs=[];}); }
fs.writeFileSync(${JSON.stringify(join(root, '.gdd/brief-seen.txt'))},text);
console.log((process.env.REPORT_MODE === 'narrated-begin' ? 'Checked everything. ' : '')+'GDD_REPORT_BEGIN\\n'+JSON.stringify(response)+'\\nGDD_REPORT_END');
if(process.env.REVIEW_EXIT === '1') process.exit(1);
`);
  commitFixtureSetup(root);
  const captured = gdd(root, ['behavior', 'capture', '--statement', 'Fixture behavior', '--applies-to', 'src/a.mjs', '--defect', 'Fixture defect']);
  const start = gdd(root, ['goal', 'start', '--title', 'Review fixture', '--outcome', 'Complete review', ...success.flatMap(text => ['--success', text]), '--from-defect', captured.behavior_id, '--input-form', 'none|Fixture has no uncontrolled product inputs']);
  assert.equal(start.ok, true, JSON.stringify(start));
  // These review regressions exercise historical goals, before targeted-run closure.
  preTargetedCloseFixture(root, ['goal', 'close', '--goal', start.goal_id]);
  const configured = gdd(root, ['certify', 'configure', '--reviewer', 'fixture', '--invoke', `"${process.execPath.replace(/\\/g, '/')}" "${reviewer.replace(/\\/g, '/')}" {brief}`, '--approved-by', 'fixture-author']);
  assert.equal(configured.ok, true, JSON.stringify(configured));
  return { root, goalId: start.goal_id, reviewer };
}
// governs: none
export function graph(root, goalId) { return JSON.parse(readFileSync(join(root, '.gdd/goals', goalId, 'graph.json'))); }
// governs: none
export function events(root, goalId) { return readFileSync(join(root, '.gdd/goals', goalId, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse); }

// governs: none
export function certificationReadyFixture() {
  const f = fixture();
  const goal = JSON.parse(readFileSync(join(f.root, '.gdd/goals', f.goalId, 'goal.json')));
  assert.equal(gdd(f.root, ['behavior', 'amend', '--behavior', goal.origin.defect_behavior_id, '--statement', 'Fixture behavior is repaired', '--resolves-defect']).ok, true);
  for (const criterion of goal.success) assert.equal(gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', criterion.id, '--kind', 'test', '--verdict', 'pass', '--summary', 'Hermetic fixture criterion met']).ok, true);
  assert.deepEqual(gdd(f.root, ['status', '--goal', f.goalId]).failing.map(row => row.id), ['certification_required']);
  return f;
}
// governs: none
export function executeSelected(f, extra = {}) {
  const selected = gdd(f.root, ['next', '--goal', f.goalId]);
  const args = selected.run.split(' ').slice(1);
  return { selected, result: gdd(f.root, args, extra) };
}
