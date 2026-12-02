// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import { fixtureControllerArgs } from './session-fixture.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync,readFileSync,writeFileSync,mkdirSync,chmodSync,unlinkSync,readdirSync,statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { delimiter, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { PROPOSAL_ASSESSMENT_VALIDATOR, PROPOSAL_ASSESSMENT_VALIDATORS, readReportFrame, readWholeLineReportFrame, validateProposal, validateProposalAssessment, proposalReportSkeleton } from '../lib/proposals.mjs';
import { validateAgainst } from '../lib/schema.mjs';
import { decisionWaits, sessionEventId, sessionTiming } from '../lib/sessions.mjs';
import { renderHandoff } from '../lib/handoff.mjs';
import { fingerprint } from '../lib/core.mjs';
import { pendingDecisionObligations } from '../lib/audit.mjs';

// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here configures its own reviewer, so it must not inherit that one.
// governs: none
function sanitizeProposalsEnv() {
  delete process.env.GDD_CERTIFICATION_CONFIG;
}
// governs: none
const _proposalsEnvSanitized = sanitizeProposalsEnv();

// governs: none
export const controller = fileURLToPath(new URL('../gdd.mjs',import.meta.url));

// governs: none
export const processRoot = fileURLToPath(new URL('..',import.meta.url));

// governs: none
export const NOW = '2026-10-08T12:00:00Z';

// governs: none
export function gdd(f,args,env={},now=NOW) {
  const result=spawnSync(process.execPath,fixtureControllerArgs([controller,'--workspace',f.root,'--now',now,'--json',...args]),{encoding:'utf8',maxBuffer:16*1024*1024,env:{...process.env,...f.env,...env}});
  try{return JSON.parse(result.stdout);}catch{throw Error(result.stderr+result.stdout);}
}

// governs: none
export function good(result){assert.equal(result.ok,true,JSON.stringify(result));return result;}

// governs: none
export function reassessmentText(f, expected) {
  const before = ['goal.json','graph.json','events.jsonl'].map(file => readFileSync(join(f.root,'.gdd/goals',f.goal,file)));
  const args = ['decide','reassess','--goal',f.goal,'--dry-run'];
  const machine = good(gdd(f,args));
  const result = spawnSync(process.execPath,fixtureControllerArgs([controller,'--workspace',f.root,'--now',NOW,...args,'--text']),{encoding:'utf8',maxBuffer:16*1024*1024,env:{...process.env,...f.env}});
  assert.equal(result.error,undefined);
  assert.equal(result.status,0,result.stdout+result.stderr);
  for (const [field, rows] of Object.entries(expected)) {
    assert.equal(machine[field].length,rows.length);
    assert.ok(result.stdout.includes(`${field.replace(/_/g,' ')}: ${rows.length}`),result.stdout);
    for (const [id,question] of rows) assert.ok(result.stdout.includes(`${question} (${id}) in Proposal test (${f.goal})`),result.stdout);
  }
  assert.deepEqual(gdd(f,args),machine);
  assert.deepEqual(['goal.json','graph.json','events.jsonl'].map(file => readFileSync(join(f.root,'.gdd/goals',f.goal,file))),before);
  return result.stdout;
}

// governs: none
export function fixture(amendment=true,autonomous=false,produce=true,productionTime=NOW,outcomeEnabled=false) {
  const configure=typeof outcomeEnabled==='function'?outcomeEnabled:()=>{};
  if(typeof outcomeEnabled==='function')outcomeEnabled=false;
  const root=fixtureDir('gdd-proposals-');
  spawnSync('git',['init','-q',root]);
  spawnSync('git',['-C',root,'-c','user.email=t@t','-c','user.name=t','commit','--allow-empty','-qm','base']);
  const f={root,env:{}};
  // Exact boundary assertions use a fixed clock; duration tests advance it explicitly.
  const preload=join(root,'clock.mjs');
  writeFileSync(preload,`Date.now=()=>Date.parse(${JSON.stringify(productionTime)});`);
  f.env.NODE_OPTIONS=`${process.env.NODE_OPTIONS || ''} --import=${JSON.stringify(pathToFileURL(preload).href)}`;
  good(gdd(f,['init']));
  const captured=good(gdd(f,['behavior','capture','--statement','The fixture has old delivery','--applies-to','src.mjs','--defect','Needs a repair']));
  let rootArgs=['--from-defect',captured.behavior_id];
  if(autonomous) {
    const plan=good(gdd(f,['plan','new','--name','proposal','--concept','Preserve delivery with a precise check'])).plan;
    const path=join(root,plan);
    writeFileSync(path,readFileSync(path,'utf8').replace(/## Workflows\n\n_Not drafted yet[^\n]*\n/,'## Workflows\n\nA person checks delivery.\n').replace(/## Specifications\n\n_Not drafted yet[^\n]*\n/,'## Specifications\n\nDelivery remains mandatory.\n'));
    good(gdd(f,['plan','approve','--plan',plan,'--approved-by','Fixture Person']));
    rootArgs=['--from-plan',plan,'--autonomous','--approved-by','Fixture Person'];
  }
  const outcomeIds=[];
  if(outcomeEnabled) {
    good(gdd(f,['area','propose','--name','Proposal delivery','--slug','proposal-delivery']));
    good(gdd(f,['area','confirm','--area','proposal-delivery','--approved-by','Fixture Person']));
    for(const statement of ['Users retain mandatory delivery checks.','Users receive independently supported choices.']) {
      const id=good(gdd(f,['outcome','propose','--statement',statement,'--area','proposal-delivery'])).outcome_id;
      good(gdd(f,['outcome','confirm','--outcome',id,'--approved-by','Fixture Person']));outcomeIds.push(id);
    }
  }
  f.goal=good(gdd(f,['goal','start','--title','Proposal test','--outcome','Delivery remains mandatory','--success','Old delivery check','--constraint','Delivery cannot disappear','--input-form','none|fixture only tests controller authority',...rootArgs,...outcomeIds.flatMap(id=>['--outcome-id',id])])).goal_id;
  // Certification runs close's gates first (test registry included), so the fixture goal states that it has no tests.
  good(gdd(f,['test','registry','init','--goal',f.goal,'--empty','--reason','Fixture goal has no tests to run']));
  f.decision=good(gdd(f,['decide','request','--goal',f.goal,'--question','How to check delivery?','--trigger','material_intent_change','--option','Better check','--option','Keep old check'])).event.payload.node_id;
  const coverage={delivered_behavior:'Same delivery',remaining_checks:['Regression check'],removed_checks:[],removal_reason:'No delivery checks removed'};
  const effect={verdict:'absent',rationale:'No retained consequence',evidence_refs:[]};
  f.payload={protocol:'gdd-decision-proposal/1',selected:'Better check',rejected:[{option:'Keep old check',reason:'Less precise'}],rationale:'Preserves delivery with a clearer check',outcome_ids:outcomeIds,constraint_ids:['CON-0001'],evidence_refs:[],coverage_before:coverage,coverage_after:coverage,effects:{outcome_scope:effect,destructive_irreversible:effect,trust_regulated_data:effect,breaking:effect,planned_break_authorization:null},
    ...(amendment?{amendment:[{operation:'amend_success',target:'SC-0001',before:'Old delivery check',after:'Precise delivery check'}]}:{})};
  configure(f);
  f.file=join(root,'.gdd','proposal-input.json');
  writeFileSync(f.file,JSON.stringify(f.payload));
  const bin=join(root,'.gdd','test-bin');mkdirSync(bin);
  const coder=`#!/usr/bin/env node\nconst {spawnSync}=require('node:child_process');const r=spawnSync(process.execPath,[${JSON.stringify(controller)},'--workspace',${JSON.stringify(root)},'decide','propose','--goal',${JSON.stringify(f.goal)},'--node',${JSON.stringify(f.decision)},'--proposal-file',${JSON.stringify(f.file)}],{encoding:'utf8',maxBuffer:16*1024*1024});process.stdout.write(r.stdout);process.exitCode=r.status;`;
  writeFileSync(join(bin,'codex'),coder);chmodSync(join(bin,'codex'),0o755);
  const reviewer=`#!/usr/bin/env node
const p=process.env.GDD_RUN_PROMPT;const ref=JSON.parse(p.slice(p.lastIndexOf('Request reference: ')+19).split('\\n')[0]);
const r=JSON.parse(require('node:fs').readFileSync(ref.request_file,'utf8'));
require('node:assert/strict').deepEqual(Object.keys(ref),['request_file']);
if(process.env.PROMPT_OUT)require('node:fs').writeFileSync(process.env.PROMPT_OUT,p);
require('node:assert/strict').ok(p.length<16000);
const judgment={verdict:'preserved',rationale:'Independently checked actual delivery and obligations',evidence_refs:[]};
const effect={verdict:'absent',rationale:'Selected action retains boundaries',evidence_refs:[]};
let report={protocol:'gdd-proposal-assessment/1',...Object.fromEntries(['request_id','goal_id','decision_id','proposal_id','proposal_revision','proposal_digest','reviewed_fingerprint'].map(k=>[k,r[k]])),complete:true,delivery:judgment,constraints:judgment,effects:{outcome_scope:effect,destructive_irreversible:effect,trust_regulated_data:effect,breaking:effect},amendments:(r.payload.amendment||[]).map((op,index)=>({index,target:op.target,before:op.before,after:op.after,judgment}))};
if(r.correction)report.correction={request_id:r.correction.request.request_id,stdout_fingerprint:r.correction.stdout_fingerprint,replacements:[]};
const mode=process.env.REPORT_MODE;
if(mode==='changed-request-file'){const fs=require('node:fs');fs.chmodSync(ref.request_file,0o644);fs.writeFileSync(ref.request_file,JSON.stringify({...r,request_id:'changed'}));}
if(mode==='extra')report.extra=true;
if(mode==='incomplete')report.complete=false;
if(mode==='missing')delete report.delivery;
if(mode==='unresolved')report.delivery={...judgment,verdict:'unresolved'};
if(mode==='negative')report.delivery={...judgment,verdict:'not_preserved'};
if(mode==='effect')report.effects.outcome_scope={...effect,verdict:'present'};
if(mode?.startsWith('effect:'))report.effects[mode.slice(7)]={...effect,verdict:'present'};
if(mode==='wrong')report.proposal_digest='wrong';if(mode==='omitted-digest')delete report.proposal_digest;if(mode==='omitted-fingerprint')delete report.reviewed_fingerprint;if(mode==='wrong-fingerprint')report.reviewed_fingerprint='wrong';
if(mode==='duplicate')report.amendments.push(report.amendments[0]);
if(mode==='changed-correction')report.constraints={...judgment,rationale:'Unsupported replacement'};
if(mode==='same-session')report.producer=r.producer;
if(mode==='glued')process.stdout.write('I verified the request fingerprint before returning it.');
if(process.env.REVIEW_GATE) {
 const fs=require('node:fs');fs.writeFileSync(process.env.REVIEW_GATE,'ready');
 const deadline=Date.now()+15000;
 while(!fs.existsSync(process.env.REVIEW_GATE+'.release')) {
  if(Date.now()>deadline)throw Error('Reviewer gate timed out');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);
 }
}
console.log('GDD_REPORT_BEGIN\\n'+JSON.stringify(report)+'\\nGDD_REPORT_END');`;
  writeFileSync(join(bin,'claude'),reviewer);chmodSync(join(bin,'claude'),0o755);
  f.env={...f.env,PATH:bin+delimiter+process.env.PATH};
  good(gdd(f,['models','set','--role','coder','--rung','codex draft high','--approved-by','Fixture Person']));
  good(gdd(f,['models','set','--role','advisor','--rung','claude review high','--approved-by','Fixture Person']));
  if (!produce) return f;
  good(gdd(f,['run','--goal',f.goal,'--role','coder'],{},productionTime));
  const graph=JSON.parse(readFileSync(join(root,'.gdd','goals',f.goal,'graph.json')));
  f.proposal=graph.nodes.find(node=>node.attributes.protocol==='gdd-bound-proposal/1').id;
  return f;
}

// governs: none
export function resolve(f,e,extra=[],now=NOW){return gdd(f,['decide','resolve','--goal',f.goal,'--node',f.decision,'--proposal',f.proposal,'--assessment',e,'--chose',f.payload.selected,...f.payload.rejected.flatMap(row=>['--rejected',row.option+'|'+row.reason]),'--reason',f.payload.rationale,...extra],{},now);}

// governs: none
export function snapshot(f){return readFileSync(join(f.root,'.gdd','goals',f.goal,'graph.json'),'utf8');}

// Fills the fixture catalog past 100,000 bytes from its own captured record, so no repository catalog is needed.
// governs: none
export function largeCatalog(f){
 const dir=join(f.root,'.gdd/behaviors');
 const template=JSON.parse(readFileSync(join(dir,readdirSync(dir).find(name=>name.endsWith('.json'))),'utf8'));
 delete template.defect;
 for(let i=0;i<120;i++){
  const id='B-'+(0xc0000000+i).toString(16);
  writeFileSync(join(dir,id+'.json'),JSON.stringify({...template,id,statement:`Synthetic catalog rule ${i} keeps the loaded catalog large enough to matter. `.repeat(12),applies_to:[`src/catalog-${i}.mjs`]},null,2)+'\n');
 }
}

// governs: none
export function waitsOf(f){return decisionWaits({workspace:f.root,processRoot},{started_at:NOW,recorded_at:NOW,interval_ms:60_000,waits:[],goal_ids:[f.goal]});}

// governs: none
export function scopedFixture(command, interval=60, prepare=()=>{}) {
 const f=fixture(false,false,false);const reason='Duplicate check replaced by required regression';
 good(gdd(f,['session','start','--goal',f.goal,'--interval-seconds',String(interval),'--approved-by','Fixture Person']));
 let subject,args;
 if(command==='work waive'){subject=good(gdd(f,['work','add','--goal',f.goal,'--title','Redundant bounded check'])).event.payload.node_id;good(gdd(f,['work','start','--goal',f.goal,'--node',subject]));good(gdd(f,['work','block','--goal',f.goal,'--node',subject,'--note','Redundant check']));args=['work','waive','--node',subject];}
 if(command==='finding waive'){subject=good(gdd(f,['finding','add', '--why', 'fixture finding whose blocking the test decides','--goal',f.goal,'--classification','defect','--summary','Redundant fixture finding','--non-blocking', '--affects', 'SC-0001'])).event.payload.node_id;args=['finding','waive','--node',subject];}
 if(command==='behavior remove'){subject=good(gdd(f,['behavior','capture','--statement','Redundant fixture rule','--applies-to','unused.mjs'])).behavior_id;args=['behavior','remove','--behavior',subject];}
 prepare(f,subject);
 f.payload.selected=JSON.stringify({command,payload:command==='behavior remove'?{reason,superseded_by:null}:{reason},subject_id:subject});writeFileSync(f.file,JSON.stringify(f.payload));
 good(gdd(f,['run','--goal',f.goal,'--role','coder']));f.proposal=JSON.parse(snapshot(f)).nodes.filter(n=>n.attributes.protocol==='gdd-bound-proposal/1').at(-1).id;
 const support=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));good(resolve(f,support.assessment));
 return {...f,subject,args:[...args,'--goal',f.goal,'--decision',f.decision,'--reason',reason]};
}

// governs: none
export function deliveryBytes(f) {
 return ['goal.json','graph.json','goal.md','events.jsonl'].map(path=>readFileSync(join(f.root,'.gdd/goals',f.goal,path),'utf8')).join('\n');
}

// governs: none
export function answer(f,env={}){return good(gdd(f,['decide','answer','--goal',f.goal,'--node',f.decision,'--choice','Better check','--rationale','Human selected the check','--approved-by','Fixture human'],env));}
