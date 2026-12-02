// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import { fixtureControllerArgs } from './session-fixture.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync,readFileSync,writeFileSync,mkdirSync,chmodSync,unlinkSync,readdirSync,statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { PROPOSAL_ASSESSMENT_VALIDATOR, PROPOSAL_ASSESSMENT_VALIDATORS, readReportFrame, readWholeLineReportFrame, validateProposal, validateProposalAssessment, proposalReportSkeleton } from '../lib/proposals.mjs';
import { validateAgainst } from '../lib/schema.mjs';
import { decisionWaits, sessionEventId, sessionTiming } from '../lib/sessions.mjs';
import { renderHandoff } from '../lib/handoff.mjs';
import { fingerprint } from '../lib/core.mjs';
import { pendingDecisionObligations } from '../lib/audit.mjs';
import { controller, processRoot, NOW, gdd, good, reassessmentText, fixture, resolve, snapshot, largeCatalog, waitsOf, scopedFixture, deliveryBytes, answer } from "./proposals-fixture.mjs";


function proposalsCase11(autonomous, effect) {
  const f=fixture(false,autonomous);
  assert.equal(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:'effect:'+effect}).code,'human_decision_required');
  assert.equal(good(gdd(f,['next','--goal',f.goal])).human_authorization_required,true);
  writeFileSync(join(f.root,'.gdd/test-bin/codex'),'#!/bin/sh\nprintf worker-launched\n');
  const prior=snapshot(f);const sessionRoot=join(f.root,'.gdd/sessions');const timing=readFileSync(join(sessionRoot,'events.jsonl'),'utf8');
  for(const role of ['coder','advisor','certifier']) for(const preview of [[],['--dry-run']]) {
   assert.equal(gdd(f,['run','--goal',f.goal,'--role',role,...preview]).code,'human_decision_required');
  }
  for(const extra of [[],['--sweep'],['--sweep','--correct-report','invented']]) assert.equal(gdd(f,['certify','run','--goal',f.goal,...extra]).code,'human_decision_required');
  assert.equal(snapshot(f),prior);assert.equal(readFileSync(join(sessionRoot,'events.jsonl'),'utf8'),timing);
 }


// verifies: B-a119f104, B-b3fdbbf3
test("ordinary direct dispatch retains outcome_scope stops without invocation or mutation", () => proposalsCase11(false, "outcome_scope"));


// verifies: B-a119f104, B-b3fdbbf3
test("ordinary direct dispatch retains destructive_irreversible stops without invocation or mutation", () => proposalsCase11(false, "destructive_irreversible"));


// verifies: B-a119f104, B-b3fdbbf3
test("ordinary direct dispatch retains trust_regulated_data stops without invocation or mutation", () => proposalsCase11(false, "trust_regulated_data"));


// verifies: B-a119f104, B-b3fdbbf3
test("ordinary direct dispatch retains breaking stops without invocation or mutation", () => proposalsCase11(false, "breaking"));


// verifies: B-a119f104, B-b3fdbbf3
test("autonomous direct dispatch retains outcome_scope stops without invocation or mutation", () => proposalsCase11(true, "outcome_scope"));


// verifies: B-a119f104, B-b3fdbbf3
test("autonomous direct dispatch retains destructive_irreversible stops without invocation or mutation", () => proposalsCase11(true, "destructive_irreversible"));


// verifies: B-a119f104, B-b3fdbbf3
test("autonomous direct dispatch retains trust_regulated_data stops without invocation or mutation", () => proposalsCase11(true, "trust_regulated_data"));


// verifies: B-a119f104, B-b3fdbbf3
test("autonomous direct dispatch retains breaking stops without invocation or mutation", () => proposalsCase11(true, "breaking"));


function proposalsCase12(autonomous) {
  const f=fixture(false,autonomous);
  const work=title=>good(gdd(f,['work','add','--goal',f.goal,'--title',title,'--satisfies','SC-0001'])).event.payload.node_id;
  const blocked=work('Affected delivery');const eligible=work('Unrelated delivery');const dependent=work('Dependent delivery');
  good(gdd(f,['edge','add','--goal',f.goal,'--source',blocked,'--target',f.decision,'--relation','blocked_by']));
  good(gdd(f,['edge','add','--goal',f.goal,'--source',dependent,'--target',blocked,'--relation','depends_on']));
  assert.equal(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:'effect:trust_regulated_data'}).code,'human_decision_required');
  const next=good(gdd(f,['next','--goal',f.goal]));assert.equal(next.human_authorization_required,false);assert.deepEqual(next.node_ids,[eligible]);
  writeFileSync(join(f.root,'.gdd/test-bin/codex'),'#!/bin/sh\nprintf worker-launched\n');
  for(const node of [blocked,dependent]) assert.equal(gdd(f,['run','--goal',f.goal,'--role','coder','--node',node]).code,'human_decision_required');
  const preview=good(gdd(f,['run','--goal',f.goal,'--role','coder','--node',eligible,'--dry-run']));assert.equal(preview.dry_run,true);
  writeFileSync(join(f.root,'.gdd/test-bin/codex'), '#!/usr/bin/env node\n'+
   'const {spawnSync}=require("node:child_process");'+
   'for(const action of ["start","done"]) { const r=spawnSync(process.execPath,'+JSON.stringify([controller,'--workspace',f.root,'work'])+'.concat([action,"--goal",'+JSON.stringify(f.goal)+',"--node",'+JSON.stringify(eligible)+'],action==="done"?["--satisfies","SC-0001","--claim","fixture work delivering the criterion this test asserts on"]:[]),{encoding:"utf8"});if(r.status!==0)throw Error(r.stdout); } console.log("worker-launched");');
  const result=good(gdd(f,['run','--goal',f.goal,'--role','coder','--node',eligible]));assert.match(readFileSync(join(f.root,result.stdout_path),'utf8'),/worker-launched/);
 }


// verifies: B-a119f104
test("ordinary scoped stop holds affected and dependent work while unrelated work dispatches", () => proposalsCase12(false));


// verifies: B-a119f104
test("autonomous scoped stop holds affected and dependent work while unrelated work dispatches", () => proposalsCase12(true));


function proposalsCase19(mode) {
 const at=ms=>new Date(Date.parse(NOW)+ms).toISOString();
 const f=fixture(false,false,false);
 const session=good(gdd(f,['session','start','--goal',f.goal,'--interval-seconds','11','--approved-by','Fixture human'])).session.session_id;
 good(gdd(f,['run','--goal',f.goal,'--role','coder']));
 f.proposal=JSON.parse(snapshot(f)).nodes.find(n=>n.attributes.protocol==='gdd-bound-proposal/1').id;
 assert.equal(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:'effect'},at(10000)).code,'human_decision_required');
 // A neighboring wait must not cover this action either.
 good(gdd(f,['decide','request','--goal',f.goal,'--question','Neighboring human choice','--trigger','destructive_or_irreversible_effect','--option','Keep','--option','Change'],{},at(15000)));
 writeFileSync(join(f.root,'src.mjs'),'// changed product requires independent reassessment');
 const clock=join(f.root,'.gdd/review-clock');writeFileSync(clock,at(20000));
 writeFileSync(join(f.root,'clock.mjs'),`import {readFileSync} from 'node:fs';Date.now=()=>Date.parse(readFileSync(${JSON.stringify(clock)},'utf8'));`);
 const reviewer=join(f.root,'.gdd/test-bin/claude');
 writeFileSync(reviewer,readFileSync(reviewer,'utf8').replace("console.log('GDD_REPORT_BEGIN",`require('node:fs').writeFileSync(${JSON.stringify(clock)},${JSON.stringify(at(22250))});if(process.env.REPORT_MODE==='failed')process.exit(1);\nconsole.log('GDD_REPORT_BEGIN`));
 const args=['proposal','assess','--goal',f.goal,'--proposal',f.proposal];
 const assessed=gdd(f,args,{REPORT_MODE:mode},at(20000));
 assert.equal(assessed.code,mode.startsWith('effect:')?'human_decision_required':mode==='positive'?null:mode==='negative'?'assessment_rejected':mode==='incomplete'?'assessment_incomplete':'assessment_required',JSON.stringify(assessed));
 const status=good(gdd(f,['session','status','--session',session],{},at(22250)));
 assert.equal(status.elapsed_working_ms,12250);assert.equal(status.human_wait_ms,10000);
 assert.equal(status.remaining_ms,0);assert.equal(status.checkpoint_due,true);assert.equal(status.active_action,null);
 const history=readFileSync(join(f.root,'.gdd/sessions/events.jsonl'),'utf8');
 if(mode==='positive'||mode.startsWith('effect:')) {
  assert.equal(gdd(f,args,{REPORT_MODE:mode},at(22250)).applied,false);
  assert.equal(readFileSync(join(f.root,'.gdd/sessions/events.jsonl'),'utf8'),history);
 }
 if(mode.startsWith('effect:'))good(gdd(f,['decide','answer','--goal',f.goal,'--node',f.decision,'--choice','Better check','--rationale','Human selected','--approved-by','Fixture human'],{},at(22250)));
 assert.equal(good(gdd(f,['next','--goal',f.goal],{},at(22250))).action,'checkpoint_report');
 assert.equal(gdd(f,['run','--goal',f.goal,'--role','coder'],{},at(22250)).code,'human_decision_required'); // neighbor decision still pending: refuses before the due checkpoint
 // Changed basis prevents replay and must refuse a fresh reviewer after overrun.
 writeFileSync(join(f.root,'src.mjs'),'// another changed basis');
 assert.equal(gdd(f,args,{},at(22250)).code,'checkpoint_due');
}


// verifies: B-da39e2e2, B-b65aa9ac, B-53f5909b
test("admitted positive reassessment counts work across an existing human wait", () => proposalsCase19("positive"));


// verifies: B-da39e2e2, B-b65aa9ac, B-53f5909b
test("admitted negative reassessment counts work across an existing human wait", () => proposalsCase19("negative"));


// verifies: B-da39e2e2, B-b65aa9ac, B-53f5909b
test("admitted incomplete reassessment counts work across an existing human wait", () => proposalsCase19("incomplete"));


// verifies: B-da39e2e2, B-b65aa9ac, B-53f5909b
test("admitted failed reassessment counts work across an existing human wait", () => proposalsCase19("failed"));


// verifies: B-da39e2e2, B-b65aa9ac, B-53f5909b
test("admitted effect:outcome_scope reassessment counts work across an existing human wait", () => proposalsCase19("effect:outcome_scope"));


// verifies: B-da39e2e2, B-b65aa9ac, B-53f5909b
test("admitted effect:destructive_irreversible reassessment counts work across an existing human wait", () => proposalsCase19("effect:destructive_irreversible"));


// verifies: B-da39e2e2, B-b65aa9ac, B-53f5909b
test("admitted effect:trust_regulated_data reassessment counts work across an existing human wait", () => proposalsCase19("effect:trust_regulated_data"));


// verifies: B-da39e2e2, B-b65aa9ac, B-53f5909b
test("admitted effect:breaking reassessment counts work across an existing human wait", () => proposalsCase19("effect:breaking"));


function proposalsCase20(autonomous) {
 const at=ms=>new Date(Date.parse(NOW)+ms).toISOString();
 const f=fixture(false,autonomous,false);
 const session=good(gdd(f,['session','start','--goal',f.goal,'--interval-seconds','1','--approved-by','Fixture human'])).session.session_id;
 const clock=join(f.root,'.gdd/producer-clock');writeFileSync(clock,at(10000));
 writeFileSync(join(f.root,'clock.mjs'),`import {readFileSync} from 'node:fs';Date.now=()=>Date.parse(readFileSync(${JSON.stringify(clock)},'utf8'));`);
 const coder=join(f.root,'.gdd/test-bin/codex');
 writeFileSync(coder,readFileSync(coder,'utf8').replace('const r=spawnSync',`require('node:fs').writeFileSync(${JSON.stringify(clock)},${JSON.stringify(at(12250))});const r=spawnSync`).replace(JSON.stringify(NOW),JSON.stringify(at(12250))));
 // The wait is a request recorded before routing existed, which counts as a person's.
 const log=join(f.root,'.gdd/goals',f.goal,'events.jsonl');
 writeFileSync(log,readFileSync(log,'utf8').trim().split('\n').map(JSON.parse).map(event=>{if(event.type==='decision.requested')delete event.payload.routing;return JSON.stringify(event);}).join('\n')+'\n');
 good(gdd(f,['run','--goal',f.goal,'--role','coder'],{},at(10000)));
 const status=good(gdd(f,['session','status','--session',session],{},at(12250)));
 assert.equal(status.elapsed_working_ms,2250);assert.equal(status.human_wait_ms,10000);
 assert.equal(status.remaining_ms,0);assert.equal(status.checkpoint_due,true);
 assert.equal(good(gdd(f,['next','--goal',f.goal],{},at(12250))).action,'checkpoint_report');
 assert.equal(gdd(f,['run','--goal',f.goal,'--role','coder'],{},at(12250)).code,'checkpoint_due');
}


// verifies: B-da39e2e2, B-b65aa9ac
test("admitted proposal producer counts work during a legacy wait, autonomous=false", () => proposalsCase20(false));


// verifies: B-da39e2e2, B-b65aa9ac
test("admitted proposal producer counts work during a legacy wait, autonomous=true", () => proposalsCase20(true));


function preserveBehavior(f) {
 const behavior=good(gdd(f,['behavior','capture','--statement','Preservation stays mandatory','--applies-to','protected.mjs'])).behavior_id;
 good(gdd(f,['goal','amend','--goal',f.goal,'--preserves',behavior,'--approved-by','Fixture Person']));
 return behavior;
}

const preservedConstraintFirst=f=>{preserveBehavior(f);f.payload.constraint_ids=['CON-0001','CON-0002'];};


function commitDirty(f) {
 const clockPath=join(f.root,'clock.mjs');
 if(existsSync(clockPath)) {
  const clockText=readFileSync(clockPath,'utf8');
  if(!clockText.startsWith('// governs:')) writeFileSync(clockPath,`// governs: none\n${clockText}`);
 }
 for(const file of ['clock.mjs','gdd','gdd.cmd']) {
  if(existsSync(join(f.root,file))) spawnSync('git',['-C',f.root,'add','--',file],{encoding:'utf8'});
 }
 const r=spawnSync('git',['-C',f.root,'-c','user.email=t@t','-c','user.name=t','commit','-qm','fixture'],{encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);
 good(gdd(f,['behavior','capture','--goal',f.goal,'--statement','Fixture shortcut is committed for certification.','--applies-to','gdd','--file-grain','gdd|GDD repository shortcut']));
}

function wordingFixture(selected='Change the wording another way', text='SC-0001 changes meaning "Precise delivery check"', change=()=>{}, prepare=()=>{}) {
 return fixture(true,false,true,NOW,f=>{
  good(gdd(f,['decide','answer','--goal',f.goal,'--node',f.decision,'--choice','Better check','--rationale','Fixture setup choice','--approved-by','Fixture Person']));
  prepare(f);
  const reviewer=join(fixtureDir('gdd-wording-rev-'),'wording-review.mjs');
  writeFileSync(reviewer,`import fs from 'node:fs';
const lines=fs.readFileSync(process.argv[2],'utf8').split('\\n');const r=JSON.parse(lines[lines.indexOf('Report request:')+1]);
const evidence={kind:'command',reference:'fixture check',input_origin:'Normal input',expected:'Delivery',observed:'Delivery'};
const report={protocol:r.protocol,request_id:r.request_id,subject_id:r.subject_id,phase:r.phase,corrects:r.corrects,complete:true,coverage:r.check_ids.map(check_id=>({check_id,result:'met',finding_refs:[],rationale:'Checked mandatory delivery',evidence:[evidence]})),findings:[],assessments:[],proposed_verdict:r.phase==='certify'?'PASS':null};
console.log('GDD_REPORT_BEGIN\\n'+JSON.stringify(report)+'\\nGDD_REPORT_END');console.log(${JSON.stringify('\nWording corrections\n- '+text+'\n')});`);
  good(gdd(f,['certify','configure','--reviewer','wording-fixture','--invoke',`"${process.execPath.replace(/\\/g,'/')}" "${reviewer.replace(/\\/g,'/')}" {brief}`,'--approved-by','Fixture Person']));
  commitDirty(f);
  good(gdd(f,['certify','run','--goal',f.goal]));
  const certified=good(gdd(f,['certify','run','--goal',f.goal]));
  const recorded=good(gdd(f,['evidence','record','--goal',f.goal,'--subject',f.goal,'--kind','certification','--verdict','pass','--summary','Independent wording review','--producer','coder','--certifier','independent','--basis','verified','--transcript-fingerprint',certified.transcript_fingerprint]));
  f.decision=recorded.event.payload.decision_ids[0];assert.ok(f.decision);
  f.payload.selected=selected;
  f.payload.rejected=['Keep the wording as it stands','Change the wording as proposed','Change the wording another way'].filter(option=>option!==selected).map(option=>({option,reason:'Other wording does not serve the exact correction'}));
  if(selected==='Keep the wording as it stands')delete f.payload.amendment;
  change(f);
 });
}


// verifies: B-b3fdbbf3, B-c5b2d7dc
test('authentic wording corrections bind proposed and alternate criterion amendments and preserve original review',()=>{
 for(const selected of ['Change the wording as proposed','Change the wording another way']) {
  const f=wordingFixture(selected,undefined,f=>{if(selected.endsWith('another way'))f.payload.amendment[0].after='Complete precise delivery check';});
  const original=JSON.parse(snapshot(f)).nodes.find(n=>n.id===f.decision).attributes;
  const e=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal])).assessment;
  const next=good(gdd(f,['next','--goal',f.goal]));assert.ok(JSON.stringify(next).includes('resolve_decision'));
  good(resolve(f,e));
  const status=good(gdd(f,['status','--goal',f.goal]));assert.ok(status.failing.some(row=>row.errors?.includes('unapplied assessed amendment '+f.decision)));
  const args=['goal','amend','--goal',f.goal,'--decision',f.decision,'--proposal',f.proposal];
  const before=snapshot(f);good(gdd(f,[...args,'--dry-run']));assert.equal(snapshot(f),before);
  const applied=good(gdd(f,args));assert.equal(applied.event.payload.approved_by,undefined);
  const graph=JSON.parse(snapshot(f));const decision=graph.nodes.find(n=>n.id===f.decision);
  for(const key of ['question','wording_correction','correction','evidence_id'])assert.deepEqual(decision.attributes[key],original[key]);
  const criterion=graph.nodes.find(n=>n.id==='SC-0001');assert.equal(criterion.attributes.statement,f.payload.amendment[0].after);
  assert.equal(criterion.attributes.wording_corrections_applied,undefined);
  good(gdd(f,args));assert.equal(gdd(f,[...args,'--operation-id','extra-application']).code,'amendment_already_applied');
 }
});


// verifies: B-b3fdbbf3
test('authentic assessed Keep wording leaves criteria and certification obligations intact',()=>{
 const f=wordingFixture('Keep the wording as it stands');
 const before=JSON.parse(snapshot(f));
 assert.equal(resolve(f,'EVD-9999').code,'assessment_mismatch');
 const e=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal])).assessment;
 good(resolve(f,e));const after=JSON.parse(snapshot(f));
 assert.deepEqual(after.nodes.find(n=>n.id==='SC-0001'),before.nodes.find(n=>n.id==='SC-0001'));
 assert.deepEqual(after.nodes.filter(n=>n.type==='evidence' && n.attributes.kind==='certification'),before.nodes.filter(n=>n.type==='evidence' && n.attributes.kind==='certification'));
 assert.equal(gdd(f,['goal','amend','--goal',f.goal,'--decision',f.decision,'--proposal',f.proposal]).code,'assessment_mismatch');
});


// verifies: B-b3fdbbf3
test('independently supported Keep resolves any retained suggestion without changing a promise or granting amendment authority',()=>{
 const forms=[
  ['preservation constraint','CON-0002 changes meaning "Protection optional"',preservedConstraintFirst],
  ['unreadable suggestion','Unreadable correction',()=>{}],
  ['outcome suggestion','Outcome changes meaning "Different outcome"',()=>{}],
 ];
 for(const [name,text,prepare] of forms) {
  const f=wordingFixture('Keep the wording as it stands',text,()=>{},prepare);
  const goalPath=join(f.root,'.gdd','goals',f.goal,'goal.json');
  const promises=()=>{const {outcome,success,constraints}=JSON.parse(readFileSync(goalPath,'utf8'));return {outcome,success,constraints};};
  const before=JSON.parse(snapshot(f)),promisesBefore=promises();
  const unsupported=snapshot(f);assert.equal(resolve(f,'EVD-9999').code,'assessment_mismatch',name);assert.equal(snapshot(f),unsupported,name);
  const e=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal])).assessment;
  const resolved=good(resolve(f,e));assert.equal(resolved.resolution.by,'agent',name);assert.equal(resolved.resolution.approved_by,undefined,name);
  const after=JSON.parse(snapshot(f));
  assert.deepEqual(promises(),promisesBefore,name);
  for(const kept of [n=>n.id==='SC-0001',n=>n.id==='CON-0001',n=>n.id==='CON-0002',n=>n.type==='evidence'&&n.attributes.kind==='certification'])assert.deepEqual(after.nodes.filter(kept),before.nodes.filter(kept),name);
  const decision=after.nodes.find(n=>n.id===f.decision),original=before.nodes.find(n=>n.id===f.decision);
  assert.equal(decision.status,'resolved',name);
  for(const key of ['question','wording_correction','correction','evidence_id'])assert.deepEqual(decision.attributes[key],original.attributes[key],name);
  const settled=snapshot(f);assert.equal(gdd(f,['goal','amend','--goal',f.goal,'--decision',f.decision,'--proposal',f.proposal]).code,'assessment_mismatch',name);assert.equal(snapshot(f),settled,name);
  assert.deepEqual(promises(),promisesBefore,name);
 }
});


// verifies: B-b3fdbbf3
test('authentic wording support refuses unrelated extra unreadable and selected-choice operations without consumption',()=>{
 const keepCarryingAmendment=f=>{f.payload.amendment=[{operation:'amend_success',target:'SC-0001',before:'Old delivery check',after:'Changed check'}];};
 const forms=[
  ['Change the wording as proposed',undefined,f=>{f.payload.amendment[0].after='Different proposed wording';}],
  ['Keep the wording as it stands',undefined,keepCarryingAmendment],
  ['Unknown wording choice',undefined,()=>{}],
  ['Change the wording another way',undefined,f=>{delete f.payload.amendment;}],
  ['Change the wording another way',undefined,f=>{f.payload.amendment[0].after='Old delivery check';}],
  ['Change the wording another way',undefined,f=>{f.payload.amendment.push({operation:'add_success',target:'extra',before:null,after:'Extra delivery check'});}],
  ['Change the wording another way',undefined,f=>{f.payload.amendment=[{operation:'amend_constraint',target:'CON-0001',before:'Delivery cannot disappear',after:'Precise protection'}];}],
  ['Change the wording another way','Outcome changes meaning "Different outcome"',()=>{}],
  ['Change the wording another way','Unreadable correction',()=>{}],
  ['Keep the wording as it stands','Unreadable correction',keepCarryingAmendment],
  ['Keep the wording as it stands','Outcome changes meaning "Different outcome"',keepCarryingAmendment],
  ['Keep the wording as it stands','CON-0002 changes meaning "Protection optional"',keepCarryingAmendment,preservedConstraintFirst],
  ['Change the wording as proposed','CON-0002 changes meaning "Protection optional"',()=>{},preservedConstraintFirst],
 ];
 for(const [selected,text,change,prepare] of forms) {
  const f=wordingFixture(selected,text,change,prepare);
  const e=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal])).assessment;
  const before=snapshot(f);assert.equal(resolve(f,e).code,'resolution_incomplete');assert.equal(snapshot(f),before);
 }
});


// verifies: B-b3fdbbf3, B-534cad04
test('wording constraint amendments use authentic support and preservation constraints refuse before support',()=>{
 const f=wordingFixture('Change the wording as proposed','CON-0001 changes meaning "Precise protection"',f=>{
  f.payload.amendment=[{operation:'amend_constraint',target:'CON-0001',before:'Delivery cannot disappear',after:'Precise protection'}];
 });
 const e=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal])).assessment;
 good(resolve(f,e));good(gdd(f,['goal','amend','--goal',f.goal,'--decision',f.decision,'--proposal',f.proposal]));
 assert.equal(JSON.parse(snapshot(f)).nodes.find(n=>n.id==='CON-0001').attributes.statement,'Precise protection');
 const behavior=preserveBehavior(f);
 const state=JSON.parse(snapshot(f));const goal=JSON.parse(readFileSync(join(f.root,'.gdd','goals',f.goal,'goal.json')));
 const constraint=goal.constraints.find(row=>row.behavior_id===behavior);
 const payload={...f.payload,constraint_ids:goal.constraints.map(row=>row.id),amendment:[{operation:'amend_constraint',target:constraint.id,before:constraint.statement,after:'Protection optional'}]};
 assert.throws(()=>validateProposal(processRoot,payload,goal,state),error=>error.code==='resolution_incomplete');
});


// verifies: B-7b5636b7, B-1de3f85c, B-b3fdbbf3
test('review waiver recovery retains assessed agent authority and refuses a mismatched binding',()=>{
 const f=scopedFixture('finding waive',60,(f,subject)=>{
  const path=join(f.root,'.gdd/goals',f.goal,'graph.json');const graph=JSON.parse(readFileSync(path));
  graph.nodes.find(node=>node.id===subject).attributes.review_id='historical-fixture-review';writeFileSync(path,JSON.stringify(graph));
 });
 good(gdd(f,f.args));
 const path=join(f.root,'.gdd/goals',f.goal,'graph.json');const graph=JSON.parse(readFileSync(path));
 const node=graph.nodes.find(node=>node.id===f.subject);assert.equal(node.attributes.adjudication.rationale,f.payload.rationale);
 assert.ok(!node.attributes.adjudication.rationale.includes('undefined'));delete node.attributes.adjudication;writeFileSync(path,JSON.stringify(graph));
 const stream=join(f.root,'.gdd/goals',f.goal,'events.jsonl'),original=readFileSync(stream,'utf8');
 const history=original.trim().split('\n').map(JSON.parse);history.findLast(event=>event.type==='finding.waived').payload.proposal_action.subject_id='FIND-9999';
 writeFileSync(stream,history.map(JSON.stringify).join('\n')+'\n');
 assert.equal(gdd(f,['finding','recover','--goal',f.goal,'--node',f.subject]).code,'invalid_value');
 writeFileSync(stream,original);good(gdd(f,['finding','recover','--goal',f.goal,'--node',f.subject]));
 const recovered=JSON.parse(readFileSync(path)).nodes.find(node=>node.id===f.subject).attributes.adjudication;
 assert.equal(recovered.disposition,'waived');assert.ok(recovered.rationale.includes(f.proposal));
});


function decisionRoute(f){const status=good(gdd(f,['status','--goal',f.goal,'--full']));const row=status.resolved_decisions.find(item=>item.id===f.decision);
 const node=JSON.parse(snapshot(f)).nodes.find(item=>item.id===f.decision);return {row,attributes:node.attributes};}

function routeFields(row){return {id:row.id,route:row.route,outcome_touched:row.outcome_touched};}


// verifies: B-0e384311
test('decide resolve records route agent with outcome_touched false',()=>{
 const f=fixture(false);good(resolve(f,good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal])).assessment));
 const {row,attributes}=decisionRoute(f);
 assert.equal(attributes.route,'agent');assert.equal(attributes.outcome_touched,'false');
 assert.deepEqual(routeFields(row),{id:f.decision,route:'agent',outcome_touched:'false'});
});


// verifies: B-0e384311
test('decide answer records route person with outcome_touched from the latest complete assessment',()=>{
 for(const [mode,expected] of [['effect','true'],['effect:breaking','unknown'],[undefined,'false'],['incomplete','unknown']]) {
  const f=fixture(false);gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],mode?{REPORT_MODE:mode}:{});answer(f);
  const {row,attributes}=decisionRoute(f);
  assert.equal(attributes.route,'person',mode);assert.equal(attributes.outcome_touched,expected,mode);
  assert.deepEqual(routeFields(row),{id:f.decision,route:'person',outcome_touched:expected});
 }
 const f=fixture(false,false,false);answer(f);
 assert.deepEqual(routeFields(decisionRoute(f).row),{id:f.decision,route:'person',outcome_touched:'unknown'});
});


// verifies: B-0e384311
test('a decision resolved before routes were recorded reads not_recorded and pending decisions carry neither field',()=>{
 const f=fixture(false,false,false);
 assert.equal(good(gdd(f,['status','--goal',f.goal,'--full'])).resolved_decisions.length,0);
 assert.equal(JSON.parse(snapshot(f)).nodes.find(item=>item.id===f.decision).attributes.route,undefined);
 answer(f);
 const path=join(f.root,'.gdd/goals',f.goal,'graph.json');const graph=JSON.parse(readFileSync(path));
 const node=graph.nodes.find(item=>item.id===f.decision);delete node.attributes.route;delete node.attributes.outcome_touched;writeFileSync(path,JSON.stringify(graph));
 assert.deepEqual(routeFields(decisionRoute(f).row),{id:f.decision,route:'not_recorded',outcome_touched:'not_recorded'});
});


// verifies: B-750c3282
test('status --full reads an agent-resolved decision back whole',()=>{
 const f=fixture(false);good(resolve(f,good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal])).assessment));
 const {row,attributes}=decisionRoute(f);const r=attributes.agent_resolution;
 assert.deepEqual(row,{id:f.decision,question:'How to check delivery?',trigger:'material_intent_change',selected:'Better check',
  rejected:[{option:'Keep old check',reason:'Less precise'}],rationale:'Preserves delivery with a clearer check',by:'agent',actor:r.actor,at:r.at,route:'agent',outcome_touched:'false'});
 assert.equal(typeof r.actor,'string');assert.equal(typeof r.at,'string');
});


// verifies: B-750c3282
test('status --full reads a person-answered decision back whole, naming the approver',()=>{
 const f=fixture(false,false,false);answer(f);
 const {row,attributes}=decisionRoute(f);
 assert.deepEqual(row,{id:f.decision,question:'How to check delivery?',trigger:'material_intent_change',selected:'Better check',
  rejected:[{option:'Keep old check',reason:'not_recorded'}],rationale:'Human selected the check',by:'human',actor:'Fixture human',at:attributes.answered_at,route:'person',outcome_touched:'unknown'});
 assert.equal(typeof attributes.answered_at,'string');
});


// verifies: B-750c3282
test('a resolved decision field the record does not hold reads not_recorded, and only status --full carries the fields',()=>{
 const f=fixture(false,false,false);
 const pendingKeys=Object.keys(good(gdd(f,['status','--goal',f.goal,'--full'])).pending_decisions[0]);
 answer(f);
 const path=join(f.root,'.gdd/goals',f.goal,'graph.json');const graph=JSON.parse(readFileSync(path));
 const node=graph.nodes.find(item=>item.id===f.decision);
 for(const key of ['question','trigger','options','choice','rationale','by','answered_by','answered_at','route','outcome_touched'])delete node.attributes[key];
 writeFileSync(path,JSON.stringify(graph));
 const row=decisionRoute(f).row;
 assert.deepEqual(row,{id:f.decision,...Object.fromEntries(['question','trigger','selected','rejected','rationale','by','actor','at','route','outcome_touched'].map(key=>[key,'not_recorded']))});
 assert.equal(good(gdd(f,['status','--goal',f.goal])).resolved_decisions,undefined);
 // A rejected option recorded without a reason reads not_recorded for that reason alone.
 node.attributes.agent_resolution={by:'agent',actor:'fixture-agent',selected:'Better check',rejected:[{option:'Keep old check'}],rationale:'Clearer',at:NOW};
 writeFileSync(path,JSON.stringify(graph));
 assert.deepEqual(decisionRoute(f).row.rejected,[{option:'Keep old check',reason:'not_recorded'}]);
 // pending_decisions keeps its shape beside the fuller resolved rows.
 const g=fixture(false,false,false);
 assert.deepEqual(Object.keys(good(gdd(g,['status','--goal',g.goal,'--full'])).pending_decisions[0]),pendingKeys);
 assert.deepEqual(pendingKeys,['id','question','trigger','options','recommendation','recorded_context']);
});


function decisionNode(f,id=f.decision){return JSON.parse(snapshot(f)).nodes.find(node=>node.id===id);}

function goalStatus(f){return JSON.parse(readFileSync(join(f.root,'.gdd/goals',f.goal,'goal.json'))).status;}

function stripRouting(f,id){const path=join(f.root,'.gdd/goals',f.goal,'graph.json');const graph=JSON.parse(readFileSync(path));delete graph.nodes.find(node=>node.id===id).attributes.routing;writeFileSync(path,JSON.stringify(graph));}


// verifies: B-df5a75f5, B-3c120942
test('a decision with an unreserved trigger opens routed to assessment, the goal stays active and next prepares decide propose',()=>{
 const f=fixture(false,false,false);
 assert.equal(decisionNode(f).attributes.routing,'assessment');assert.equal(goalStatus(f),'active');
 const requested=good(gdd(f,['decide','request','--goal',f.goal,'--question','Which wording?','--trigger','material_intent_change','--option','First','--option','Second']));
 const id=requested.event.payload.node_id;
 assert.equal(requested.routed,'assessment');assert.equal(requested.event.payload.routing,'assessment');
 assert.equal(requested.next,`decide propose --node ${id} --proposal JSON --goal ${f.goal}`);
 assert.equal(decisionNode(f,id).attributes.routing,'assessment');assert.equal(goalStatus(f),'active');
 const next=good(gdd(f,['next','--goal',f.goal]));
 assert.equal(next.action,'correct_decision_proposal',JSON.stringify(next));assert.equal(next.propose,`decide propose --node ${f.decision} --proposal JSON --goal ${f.goal}`);
 assert.equal(next.human_authorization_required,false);
 assert.equal(gdd(f,['decide','request','--goal',f.goal,'--question','Set it?','--trigger','material_intent_change','--option','A','--option','B','--attr','routing=person']).code,'reserved_attribute');
});


// verifies: B-df5a75f5, B-a119f104
test('next answers a person-routed decision with a human stop, not a proposal action',()=>{
 const f=fixture(false,false,false);
 const id=good(gdd(f,['decide','request','--goal',f.goal,'--question','Commit externally?','--trigger','authority_expansion_or_external_commitment','--option','Yes','--option','No'])).event.payload.node_id;
 assert.equal(decisionNode(f,id).attributes.routing,'person');
 const next=good(gdd(f,['next','--goal',f.goal]));
 assert.equal(next.action,'answer_decision',JSON.stringify(next));assert.equal(next.human_authorization_required,true);assert.equal(next.propose,undefined);
});


// verifies: B-a119f104
test('gdd run refuses for an unscoped person-routed decision and dispatches unrelated work under a scoped one',()=>{
 const f=fixture(false,false,false);
 const work=title=>good(gdd(f,['work','add','--goal',f.goal,'--title',title,'--satisfies','SC-0001'])).event.payload.node_id;
 const a=work('Held delivery');const b=work('Unrelated delivery');
 const id=good(gdd(f,['decide','request','--goal',f.goal,'--question','Commit externally?','--trigger','authority_expansion_or_external_commitment','--option','Yes','--option','No'])).event.payload.node_id;
 for(const node of [a,b]) assert.equal(gdd(f,['run','--goal',f.goal,'--role','coder','--node',node,'--dry-run']).code,'human_decision_required');
 good(gdd(f,['edge','add','--goal',f.goal,'--source',a,'--target',id,'--relation','blocked_by']));
 assert.equal(gdd(f,['run','--goal',f.goal,'--role','coder','--node',a,'--dry-run']).code,'human_decision_required');
 good(gdd(f,['run','--goal',f.goal,'--role','coder','--node',b,'--dry-run']));
});


// verifies: B-df5a75f5, B-47475e64
test('a reserved trigger holds the goal, and a pending decision recorded before routing still holds it after a block',()=>{
 const f=fixture(false,false,false);
 const reserved=good(gdd(f,['decide','request','--goal',f.goal,'--question','Drop the table?','--trigger','destructive_or_irreversible_effect','--option','Drop','--option','Keep']));
 const id=reserved.event.payload.node_id;
 assert.equal(reserved.routed,'person');assert.equal(reserved.next,undefined);
 assert.equal(decisionNode(f,id).attributes.routing,'person');assert.equal(goalStatus(f),'awaiting_human');
 good(gdd(f,['decide','answer','--goal',f.goal,'--node',id,'--choice','Keep','--rationale','Keep the data','--approved-by','Fixture human']));
 assert.equal(goalStatus(f),'active','an assessment-routed decision still pending does not hold the goal');
 const block=()=>{const finding=good(gdd(f,['finding','add', '--why', 'fixture finding whose blocking the test decides','--goal',f.goal,'--classification','defect','--summary','Blocking fixture finding'])).event.payload.node_id;
  assert.equal(goalStatus(f),'blocked');good(gdd(f,['finding','resolve','--goal',f.goal,'--node',finding,'--resolution','Fixed in fixture']));};
 block();assert.equal(goalStatus(f),'active');
 stripRouting(f,f.decision);
 block();assert.equal(goalStatus(f),'awaiting_human');
});


// verifies: B-68b1c9a8
test('a complete assessment judging the outcome/scope effect present routes the decision to a person and the goal to awaiting_human',()=>{
 const f=fixture(false);assert.equal(goalStatus(f),'active');
 const assessed=gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:'effect'});
 assert.equal(assessed.code,'human_decision_required',JSON.stringify(assessed));
 assert.equal(assessed.event.payload.routing,'person');
 assert.equal(decisionNode(f).attributes.routing,'person');assert.equal(goalStatus(f),'awaiting_human');
 const next=good(gdd(f,['next','--goal',f.goal]));assert.equal(next.action,'answer_decision');assert.equal(next.human_authorization_required,true);
});


// verifies: B-68b1c9a8
test('a proposal declaring a breaking effect goes to a person unless a prior human planned-break authorization covers it',()=>{
 const breaking={verdict:'present',rationale:'The proposal changes a contract',evidence_refs:[]};
 const declared=fixture(false,false,true,NOW,f=>{f.payload.effects.breaking=breaking;});
 const routed=gdd(declared,['proposal','assess','--goal',declared.goal,'--proposal',declared.proposal]);
 assert.equal(routed.code,'human_decision_required',JSON.stringify(routed));
 assert.equal(decisionNode(declared).attributes.routing,'person');assert.equal(goalStatus(declared),'awaiting_human');
 const authorized=fixture(false,false,true,NOW,f=>{
  const id=good(gdd(f,['decide','request','--goal',f.goal,'--question','Plan the break?','--trigger','breaking_contract_or_high_blast_radius_migration','--option','Plan it','--option','Avoid it'])).event.payload.node_id;
  good(gdd(f,['decide','answer','--goal',f.goal,'--node',id,'--choice','Plan it','--rationale','Planned break','--approved-by','Fixture human']));
  f.payload.effects={...f.payload.effects,breaking,planned_break_authorization:id};
 });
 const support=good(gdd(authorized,['proposal','assess','--goal',authorized.goal,'--proposal',authorized.proposal]));
 assert.equal(decisionNode(authorized).attributes.routing,'assessment');assert.equal(goalStatus(authorized),'active');
 assert.equal(good(resolve(authorized,support.assessment)).resolution.by,'agent');
});


// verifies: B-68b1c9a8, B-0e384311
test('a complete assessment with every effect absent lets the agent resolve while the goal stays active, and an unresolved judgment leaves routing unchanged',()=>{
 const f=fixture(false);
 const support=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
 assert.equal(goalStatus(f),'active');
 good(resolve(f,support.assessment));
 assert.equal(decisionNode(f).attributes.route,'agent');assert.equal(decisionNode(f).status,'resolved');assert.equal(goalStatus(f),'active');
 const history=readFileSync(join(f.root,'.gdd/goals',f.goal,'events.jsonl'),'utf8');
 assert.equal(history.includes('awaiting_human'),false,'the goal never left active');
 const g=fixture(false);
 const incomplete=gdd(g,['proposal','assess','--goal',g.goal,'--proposal',g.proposal],{REPORT_MODE:'unresolved'});
 assert.equal(incomplete.code,'assessment_incomplete',JSON.stringify(incomplete));
 assert.equal(decisionNode(g).attributes.routing,'assessment');assert.equal(goalStatus(g),'active');
});


// verifies: B-2ed4df47
test('a planner rung that records a proposal on a decision is progress: the run succeeds and the next rung is not launched for the same action',()=>{
 const f=fixture(false,false,false);
 // Two rungs: the first records the proposal; a second launch would mean the walk fell through.
 good(gdd(f,['models','set','--role','planner','--rung','codex draft high','--rung','claude second high','--approved-by','Fixture Person']));
 const result=good(gdd(f,['run','--goal',f.goal,'--role','planner','--node',f.decision]));
 assert.equal(decisionNode(f).status,'pending','the proposal leaves the decision pending');
 assert.ok(JSON.parse(snapshot(f)).nodes.some(node=>node.attributes.protocol==='gdd-bound-proposal/1'&&node.attributes.decision_id===f.decision),'the rung recorded a proposal on the decision');
 assert.equal(result.status,'succeeded',JSON.stringify(result));
 assert.deepEqual(result.tried.map(item=>item.outcome),['exited 0']);
 assert.equal(result.rung.provider,'codex');
 // A planner rung that records nothing on the decision is still no_progress.
 const g=fixture(false,false,false);
 const idle=join(g.root,'.gdd','test-bin','copilot');writeFileSync(idle,'#!/bin/sh\nexit 0\n');chmodSync(idle,0o755);
 good(gdd(g,['models','set','--role','planner','--rung','copilot idle high','--approved-by','Fixture Person']));
 const nothing=good(gdd(g,['run','--goal',g.goal,'--role','planner','--node',g.decision]));
 assert.equal(nothing.status,'no_progress',JSON.stringify(nothing));
 assert.deepEqual(nothing.tried.map(item=>item.outcome),['no_progress']);
});


// verifies: B-534cad04, B-c5b2d7dc, B-b3fdbbf3
test('report omitting or misstating the proposal digest or reviewed fingerprint is refused',()=>{
 for(const mode of ['omitted-digest','omitted-fingerprint','wrong-fingerprint']) {
  const f=fixture();const result=gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:mode});
  assert.equal(result.code,'no_eligible_assessor',mode+' '+JSON.stringify(result));
  assert.equal(result.assessment,null,mode);
  assert.equal(decisionNode(f).status,'pending',mode);
 }
});


// verifies: B-c5b2d7dc
test("a correction-round report that follows the skeleton binds the correction and keeps resolved judgments", () => {
  const judged = { verdict: "preserved", rationale: "Checked against the repository", evidence_refs: [] };
  const effect = { verdict: "absent", rationale: "Selected action retains boundaries", evidence_refs: [] };
  const prior = { delivery: judged, constraints: { verdict: "unresolved", rationale: "", evidence_refs: [] },
    effects: { outcome_scope: effect, destructive_irreversible: effect, trust_regulated_data: effect, breaking: effect }, amendments: [] };
  const verdicts = { outcome_scope: { verdict: "absent" }, destructive_irreversible: { verdict: "absent" }, trust_regulated_data: { verdict: "absent" }, breaking: { verdict: "absent" } };
  const base = { request_id: "REQ-2", goal_id: "G", decision_id: "D", proposal_id: "P", proposal_revision: 1, proposal_digest: "d", reviewed_fingerprint: "f",
    payload: { amendment: [], evidence_refs: [], effects: verdicts }, planned_break_authorization: null };
  const previous = { request: { request_id: "REQ-1" }, stdout_fingerprint: "sha-prev", report: prior };
  const request = { ...base, correction: previous };
  const { report } = proposalReportSkeleton(request, 2);
  assert.deepEqual(report.correction, { request_id: "REQ-1", stdout_fingerprint: "sha-prev", replacements: [] });
  assert.deepEqual(report.delivery, judged);
  assert.equal(report.constraints.verdict, "unresolved");
  report.constraints = judged; report.complete = true;
  const root = fileURLToPath(new URL("..", import.meta.url));
  const checked = validateProposalAssessment(root, "GDD_REPORT_BEGIN\n" + JSON.stringify(report) + "\nGDD_REPORT_END", request, previous);
  assert.deepEqual(checked.diagnostics, []);
  assert.equal(proposalReportSkeleton(base, 1).report.correction, undefined);
});
