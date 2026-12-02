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
import { windowsPosixSh } from "./fakegit-fixture.mjs";


// Rewrites the recorded assessment's request in place; the full request stays in request.json beside the run.
function rewriteAssessedRequest(f,change){
 const file=join(f.root,'.gdd/goals',f.goal,'events.jsonl');
 const runs=join(f.root,'.gdd/runs',f.goal);
 const full=JSON.parse(readFileSync(join(runs,readdirSync(runs).find(name=>name.startsWith('proposal-')),'request.json'),'utf8'));
 const events=readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));
 for(const event of events)if(event.type==='proposal.assessed')event.payload.request=change(event.payload.request,full);
 writeFileSync(file,events.map(event=>JSON.stringify(event)).join('\n')+'\n');
 return events;
}

function runRequest(f){
 const runs=join(f.root,'.gdd/runs',f.goal);
 return JSON.parse(readFileSync(join(runs,readdirSync(runs).find(name=>name.startsWith('proposal-')),'request.json'),'utf8'));
}

function logLines(f){return readFileSync(join(f.root,'.gdd/goals',f.goal,'events.jsonl'),'utf8').split('\n').filter(Boolean);}


// verifies: B-dec26288
test('goal compact previews, reduces only legacy assessment request records, records what it removed and is idempotent',()=>{
 const f=fixture();
 good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
 const slimLines=logLines(f);
 const untouched=good(gdd(f,['goal','compact','--goal',f.goal]));
 assert.deepEqual(untouched.changed,[]);
 assert.equal(untouched.applied,false);
 assert.equal(untouched.bytes_after,untouched.bytes_before);
 assert.deepEqual(logLines(f),slimLines);

 const full=runRequest(f);
 rewriteAssessedRequest(f,(record,request)=>({...request,correction:{request,stdout:'prior',stdout_fingerprint:fingerprint('prior'),report:null,diagnostics:[]}}));
 const before=logLines(f);
 const index=before.findIndex(line=>JSON.parse(line).type==='proposal.assessed');
 const legacy=JSON.parse(before[index]).payload.request;

 const preview=good(gdd(f,['goal','compact','--goal',f.goal,'--dry-run']));
 assert.equal(preview.applied,false);
 assert.equal(preview.dry_run,true);
 assert.equal(preview.changed.length,1);
 assert.equal(preview.events,before.length);
 assert.deepEqual(logLines(f),before);

 const applied=good(gdd(f,['goal','compact','--goal',f.goal]));
 assert.equal(applied.applied,true);
 assert.equal(applied.path,`.gdd/goals/${f.goal}/events.jsonl`);
 assert.deepEqual(applied.changed,preview.changed);
 assert.equal(applied.bytes_before,preview.bytes_before);
 assert.ok(applied.bytes_after<applied.bytes_before,`${applied.bytes_after} < ${applied.bytes_before}`);
 const after=logLines(f);
 assert.deepEqual(after.filter((_,i)=>i!==index),before.filter((_,i)=>i!==index),'every other event is written back byte for byte');
 assert.deepEqual([applied.changed[0].id,applied.changed[0].bytes_before,applied.changed[0].bytes_after],
  [JSON.parse(before[index]).id,Buffer.byteLength(before[index]),Buffer.byteLength(after[index])]);

 const record=JSON.parse(after[index]).payload.request;
 assert.equal(record.record_form,'fingerprinted');
 assert.equal(record.request_fingerprint,fingerprint(legacy));
 for(const key of ['catalog','outcomes','goal','decision','evidence']){
  assert.equal(Object.hasOwn(record,key),false,key);
  assert.equal(record[key+'_fingerprint'],fingerprint(full[key]),key);
 }
 const removed=JSON.stringify({catalog:legacy.catalog,outcomes:legacy.outcomes,goal:legacy.goal,decision:legacy.decision,evidence:legacy.evidence});
 assert.deepEqual(record.omitted,{bytes:Buffer.byteLength(removed),sha256:createHash('sha256').update(removed).digest('hex')});
 assert.equal(record.correction.stdout,'prior');
 assert.equal(record.correction.request.record_form,'fingerprinted');
 assert.equal(record.correction.request.request_fingerprint,fingerprint(full));
 assert.equal(Object.hasOwn(record.correction.request,'catalog'),false);

 const again=good(gdd(f,['goal','compact','--goal',f.goal]));
 assert.deepEqual(again.changed,[]);
 assert.equal(again.applied,false);
 assert.deepEqual(logLines(f),after);
});


// verifies: B-dec26288
test('goal compact refuses a proposal.assessed request in neither record form and writes nothing',()=>{
 const f=fixture();
 good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
 rewriteAssessedRequest(f,record=>({...record,record_form:'compact'}));
 const file=join(f.root,'.gdd/goals',f.goal,'events.jsonl');
 const before=readFileSync(file,'utf8');
 const refused=gdd(f,['goal','compact','--goal',f.goal]);
 assert.equal(refused.ok,false,JSON.stringify(refused));
 assert.equal(refused.code,'assessment_mismatch');
 assert.equal(readFileSync(file,'utf8'),before);
});


// verifies: B-dec26288
test('goal compact refuses an unreadable event log, naming the line, and leaves it unchanged',()=>{
 const f=fixture();
 good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
 const file=join(f.root,'.gdd/goals',f.goal,'events.jsonl');
 const before=readFileSync(file,'utf8')+'{"id":"EVT-truncated"\n';
 writeFileSync(file,before);
 const refused=gdd(f,['goal','compact','--goal',f.goal]);
 assert.equal(refused.ok,false,JSON.stringify(refused));
 assert.equal(refused.code,'unreadable_state');
 assert.equal(refused.details.errors[0].line,before.replace(/\n$/,'').split('\n').length);
 assert.equal(readFileSync(file,'utf8'),before);
});


// verifies: B-dec26288
test('goal compact keeps every line it does not rewrite exactly as it read it, spacing, blank lines and line endings included',()=>{
 const f=fixture();
 largeCatalog(f);
 good(gdd(f,['run','--goal',f.goal,'--role','coder']));
 f.proposal=JSON.parse(snapshot(f)).nodes.find(n=>n.attributes.protocol==='gdd-bound-proposal/1').id;
 good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
 rewriteAssessedRequest(f,(record,full)=>({...record,catalog:full.catalog,outcomes:full.outcomes,goal:full.goal,decision:full.decision,evidence:full.evidence,record_form:undefined,request_fingerprint:undefined,catalog_fingerprint:undefined,outcomes_fingerprint:undefined,goal_fingerprint:undefined,decision_fingerprint:undefined,evidence_fingerprint:undefined}));
 const file=join(f.root,'.gdd/goals',f.goal,'events.jsonl');
 // Each line is given a shape the controller's own writer would never produce: trailing spaces, a
 // carriage return, pretty-printed JSON on one line, and a blank line between records.
 const odd=readFileSync(file,'utf8').replace(/\n$/,'').split('\n').map((line,index)=>{
  const event=JSON.parse(line);
  if(event.type==='proposal.assessed')return line;
  return (index%2?JSON.stringify(event,null,1).replace(/\n\s*/g,' '):line+'   ')+'\r';
 });
 writeFileSync(file,odd.join('\n')+'\n\n');
 const kept=readFileSync(file,'utf8').replace(/\n$/,'').split('\n');
 const result=good(gdd(f,['goal','compact','--goal',f.goal]));
 assert.equal(result.applied,true);
 assert.equal(result.changed.length,1);
 const now=readFileSync(file,'utf8');
 assert.equal(now.endsWith('\n'),true);
 const lines=now.replace(/\n$/,'').split('\n');
 assert.equal(lines.length,kept.length);
 for(let i=0;i<kept.length;i+=1){
  const event=lines[i].trim()?JSON.parse(lines[i]):null;
  if(event&&event.type==='proposal.assessed'){
   assert.equal(event.payload.request.record_form,'fingerprinted');
   continue;
  }
  assert.equal(lines[i],kept[i],'line '+(i+1)+' kept its bytes');
 }
});


// Appends reassessment events whose correction re-embeds a request the log already holds, as a real correction round does.
function appendCorrections(f,nestedFor){
 const file=join(f.root,'.gdd/goals',f.goal,'events.jsonl');
 const first=logLines(f).map(line=>JSON.parse(line)).find(event=>event.type==='proposal.assessed');
 const request=first.payload.request;
 const added=nestedFor(request).map((nested,i)=>JSON.stringify({...first,id:`EVT-90000${i}`,payload:{...first.payload,request:{...request,correction:{request:nested,stdout:'prior',stdout_fingerprint:fingerprint('prior'),report:null,diagnostics:[]}}}}));
 writeFileSync(file,readFileSync(file,'utf8')+added.join('\n')+'\n');
 return {first,request,added};
}


// verifies: B-dec26288
test('goal compact replaces a nested correction request identical to an earlier assessed request with a reference recording its bytes and sha256',()=>{
 const f=fixture();
 good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
 const {first,request,added}=appendCorrections(f,r=>[r,{...r,request_id:'a-different-request'},{...r,request_fingerprint:'0'.repeat(64)}]);
 const before=logLines(f);
 const copy=JSON.stringify(request);
 const preview=good(gdd(f,['goal','compact','--goal',f.goal,'--dry-run']));
 assert.deepEqual(preview.changed.map(row=>row.id),['EVT-900000']);
 assert.deepEqual(logLines(f),before);

 const applied=good(gdd(f,['goal','compact','--goal',f.goal]));
 assert.equal(applied.applied,true);
 assert.deepEqual(applied.changed,preview.changed);
 const after=logLines(f);
 assert.deepEqual(after.slice(0,-3),before.slice(0,-3),'every line before the corrections keeps its bytes');
 assert.deepEqual(after.slice(-2),added.slice(1),'a nested copy that differs from the earlier request is not replaced');
 const nested=JSON.parse(after.at(-3)).payload.request.correction.request;
 assert.deepEqual(nested,{record_form:'reference',of_event:first.id,request_fingerprint:request.request_fingerprint,omitted:{bytes:Buffer.byteLength(copy),sha256:createHash('sha256').update(copy).digest('hex')}});
 assert.deepEqual(applied.changed[0],{id:'EVT-900000',bytes_before:Buffer.byteLength(added[0]),bytes_after:Buffer.byteLength(after.at(-3))});
 assert.ok(applied.bytes_after<applied.bytes_before);
 assert.deepEqual(after.map(line=>JSON.parse(line).id),before.map(line=>JSON.parse(line).id));

 const again=good(gdd(f,['goal','compact','--goal',f.goal]));
 assert.deepEqual(again.changed,[]);
 assert.equal(again.applied,false);
 assert.deepEqual(logLines(f),after);
});


// verifies: B-dec26288
test('goal compact refuses a nested request in no recognized form, including a malformed reference, and writes nothing',()=>{
 for(const nestedFor of [r=>[{record_form:'compact'}],r=>[{record_form:'reference',of_event:'EVT-1',request_fingerprint:'x',omitted:{bytes:1,sha256:'y'},extra:true}],r=>[{record_form:'reference'}]]){
  const f=fixture();
  good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
  appendCorrections(f,nestedFor);
  const file=join(f.root,'.gdd/goals',f.goal,'events.jsonl');
  const before=readFileSync(file,'utf8');
  const refused=gdd(f,['goal','compact','--goal',f.goal]);
  assert.equal(refused.ok,false,JSON.stringify(refused));
  assert.equal(refused.code,'assessment_mismatch');
  assert.equal(readFileSync(file,'utf8'),before);
 }
});


// verifies: B-6dcf1078, B-c5b2d7dc, B-da39e2e2, B-b3fdbbf3
test('a legacy full-copy proposal.assessed event still supports resolution, replays session timing and audits',()=>{
 const f=fixture();
 const supported=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
 const slim=waitsOf(f);
 const audited=gdd(f,['audit','--goal',f.goal]);
 const events=rewriteAssessedRequest(f,(record,full)=>{assert.equal(record.record_form,'fingerprinted');return full;});
 const legacy=events.find(event=>event.type==='proposal.assessed').payload.request;
 assert.equal(Object.hasOwn(legacy,'record_form'),false);
 assert.ok(Array.isArray(legacy.catalog)||typeof legacy.catalog==='object');
 assert.deepEqual(waitsOf(f),slim);
 assert.deepEqual(gdd(f,['audit','--goal',f.goal]),audited);
 const resolution=good(resolve(f,supported.assessment));
 assert.equal(resolution.resolution.by,'agent');
 assert.equal(resolution.resolution.reviewed_fingerprint,legacy.reviewed_fingerprint);
 good(gdd(f,['goal','amend','--goal',f.goal,'--decision',f.decision,'--proposal',f.proposal]));
});


// verifies: B-c5b2d7dc, B-b3fdbbf3
test('proposal support carries a nonce, issued_at, expires_at and single_use, and a second resolution with it refuses assessment_consumed',()=>{
 const f=fixture();
 const supported=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
 const terms=supported.event.payload;
 assert.match(terms.nonce,/^[0-9a-f]{32}$/);
 assert.equal(terms.single_use,true);
 assert.ok(Date.parse(terms.issued_at)>=Date.parse(NOW),terms.issued_at);
 assert.equal(Date.parse(terms.expires_at)-Date.parse(terms.issued_at),30*60*1000);
 assert.deepEqual([supported.nonce,supported.issued_at,supported.expires_at,supported.single_use],[terms.nonce,terms.issued_at,terms.expires_at,true]);
 const first=good(resolve(f,supported.assessment));
 assert.equal(first.resolution.nonce,terms.nonce);
 assert.equal(good(resolve(f,supported.assessment)).replayed,true,'a retry of the consuming operation replays');
 const second=resolve(f,supported.assessment,['--operation-id','second-resolution']);
 assert.equal(second.code,'assessment_consumed',JSON.stringify(second));
 assert.equal(second.details.nonce,terms.nonce);
});


// verifies: B-c5b2d7dc
test('proposal support carrying a malformed single-use form refuses without inference, and pre-nonce support keeps today\'s checks',()=>{
 for(const [label,change] of [['short nonce',p=>({...p,nonce:'abc'})],['single_use false',p=>({...p,single_use:false})],['no issued_at',p=>{const {issued_at,...rest}=p;return rest;}]]){
  const f=fixture();
  const supported=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
  rewriteAssessedPayload(f,change);
  assert.equal(resolve(f,supported.assessment).code,'assessment_mismatch',label);
 }
 const f=fixture();
 const supported=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
 rewriteAssessedPayload(f,({nonce,issued_at,single_use,...rest})=>rest);
 const resolved=good(resolve(f,supported.assessment));
 assert.equal(Object.hasOwn(resolved.resolution,'nonce'),false);
});

function rewriteAssessedPayload(f,change){
 const file=join(f.root,'.gdd/goals',f.goal,'events.jsonl');
 const events=readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));
 for(const event of events)if(event.type==='proposal.assessed')event.payload=change(event.payload);
 writeFileSync(file,events.map(event=>JSON.stringify(event)).join('\n')+'\n');
}


// verifies: B-6dcf1078, B-c5b2d7dc, B-da39e2e2, B-b3fdbbf3
test('an unrecognized proposal.assessed request form makes session timing unknown and refuses support without inference',()=>{
 const forms={
  'unknown record_form':(record)=>({...record,record_form:'compact'}),
  'slim record keeping a catalog copy':(record,full)=>({...record,catalog:full.catalog}),
  'slim record missing a part fingerprint':(record)=>{const {catalog_fingerprint,...rest}=record;return rest;},
  'no record_form and no catalog':(record)=>{const {record_form,...rest}=record;return rest;},
  'not an object':()=>'catalog'
 };
 for(const [name,change] of Object.entries(forms)){
  const f=fixture();
  const supported=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
  rewriteAssessedRequest(f,change);
  assert.throws(()=>waitsOf(f),error=>error.code==='session_time_unknown',name);
  const prior=snapshot(f);
  // Resolution and selection stop earlier, at the unknown session timing; reassessment reads support itself.
  assert.equal(resolve(f,supported.assessment).code,'session_time_unknown',name);
  const reassessed=good(gdd(f,['decide','reassess','--goal',f.goal]));
  assert.equal(reassessed.resolved.length,0,name);
  assert.equal(reassessed.assessment_needed[0].reason,'assessment_mismatch',name);
  assert.equal(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]).code,'assessment_mismatch',name);
  assert.equal(snapshot(f),prior,name);
 }
});


// verifies: B-534cad04, B-c5b2d7dc, B-b3fdbbf3
test('outcome-enabled goal proposes, assesses, resolves and amends canonical outcome IDs without removing obligations',()=>{
 const f=fixture(true,false,false,NOW,true);
 good(gdd(f,['run','--goal',f.goal,'--role','coder']));
 const proposal=JSON.parse(snapshot(f)).nodes.find(n=>n.attributes.protocol==='gdd-bound-proposal/1');
 assert.ok(proposal,'Authenticated coder must record a proposal with valid canonical outcome IDs');f.proposal=proposal.id;
 const path=join(f.root,'.gdd/goals',f.goal,'goal.json');const before=JSON.parse(readFileSync(path));
 assert.deepEqual(before.outcomes,f.payload.outcome_ids);
 assert.ok(before.outcomes.every(id=>typeof id==='string'));
 assert.deepEqual(proposal.attributes.payload.outcome_ids,before.outcomes);
 const support=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
 const resolution=good(resolve(f,support.assessment));assert.equal(resolution.resolution.by,'agent');
 good(gdd(f,['goal','amend','--goal',f.goal,'--decision',f.decision,'--proposal',f.proposal]));
 const after=JSON.parse(readFileSync(path));
 assert.equal(after.success[0].statement,'Precise delivery check');
 for(const key of ['outcomes','outcome','constraints','origin','scope','input_forms_none'])assert.deepEqual(after[key],before[key],key);
});


// verifies: B-534cad04
test('canonical outcome validation refuses unknown and malformed IDs and missing mandatory references',()=>{
 const f=fixture(true,false,false,NOW,true);
 const goal=JSON.parse(readFileSync(join(f.root,'.gdd/goals',f.goal,'goal.json')));const graph=JSON.parse(snapshot(f));
 const before=deliveryBytes(f);
 for(const outcome_ids of [['O-deadbeef'],['not-an-outcome'],[{id:goal.outcomes[0]}],[null],[17],[''],[]]) {
  assert.throws(()=>validateProposal(processRoot,{...f.payload,outcome_ids},goal,graph),error=>['invalid_value','resolution_incomplete'].includes(error.code));
 }
 assert.throws(()=>validateProposal(processRoot,{...f.payload,constraint_ids:[]},goal,graph),error=>error.code==='resolution_incomplete');
 assert.throws(()=>validateProposal(processRoot,{...f.payload,evidence_refs:['EVD-9999']},goal,graph),error=>error.code==='resolution_incomplete');
 assert.equal(deliveryBytes(f),before);
});


function proposalsCase4(mode) {
 const f=fixture(false);
 const support=gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:mode});
 const path=join(f.root,'.gdd/behaviors/B-c0ffee00.json');
 writeFileSync(path,'{unparseable');
 const prior=snapshot(f);
 for(const command of ['status','next','handoff']) {
  const result=good(gdd(f,[command,'--goal',f.goal]));
  const selected=command==='next'?result:result.next;
  assert.equal(selected.action,'correct_decision_proposal',JSON.stringify(result));
  assert.equal(selected.unreadable_behaviors[0].behavior_id,'B-c0ffee00');
  assert.equal(selected.unreadable_behaviors[0].path,'.gdd/behaviors/B-c0ffee00.json');
  assert.ok(selected.unreadable_behaviors[0].error);
  if(command!=='status')assert.match(selected.reason,/unreadable_state/);
  if(command==='handoff')assert.match(renderHandoff(result),/B-c0ffee00/);
 }
 if(mode==='positive')assert.equal(resolve(f,support.assessment).code,'unreadable_state');
 assert.equal(snapshot(f),prior);
 unlinkSync(path);
 const recovered=good(gdd(f,['next','--goal',f.goal]));
 assert.equal(recovered.action,mode==='positive'?'resolve_decision':mode==='effect'?'answer_decision':mode==='negative'?'correct_decision_proposal':'assess_decision_proposal');
 if(mode==='positive')good(resolve(f,support.assessment));
}


// verifies: B-382b77b1
test("a neighboring behavior record holding conflict markers refuses status, next and handoff instead of offering a proposal repair", () => {
 const f=fixture(false);
 gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:'positive'});
 const path=join(f.root,'.gdd/behaviors/B-c0ffee00.json');
 writeFileSync(path,'{\n<<<<<<< HEAD\n  "status": "active"\n=======\n  "status": "retired"\n>>>>>>> other-branch\n}\n');
 const prior=snapshot(f);
 for(const command of ['status','next','handoff']) {
  const result=gdd(f,[command,'--goal',f.goal]);
  assert.equal(result.code,'state_file_conflicted',`${command}: ${JSON.stringify(result)}`);
  assert.equal(result.details.path,'.gdd/behaviors/B-c0ffee00.json');
  assert.equal(result.details.line,2);
 }
 assert.equal(snapshot(f),prior);
});


// verifies: B-11c2cd37, B-a119f104, B-b3fdbbf3
test("positive assessed proposal projections survive an unreadable neighboring behavior without granting authority", () => proposalsCase4("positive"));


// verifies: B-11c2cd37, B-a119f104, B-b3fdbbf3
test("incomplete assessed proposal projections survive an unreadable neighboring behavior without granting authority", () => proposalsCase4("incomplete"));


// verifies: B-11c2cd37, B-a119f104, B-b3fdbbf3
test("negative assessed proposal projections survive an unreadable neighboring behavior without granting authority", () => proposalsCase4("negative"));


// verifies: B-11c2cd37, B-a119f104, B-b3fdbbf3
test("effect assessed proposal projections survive an unreadable neighboring behavior without granting authority", () => proposalsCase4("effect"));


// verifies: B-da39e2e2, B-8ce8241d
test('proposal, assessment and agent-resolution events preserve fractional clock boundaries',()=>{
 const at=ms=>new Date(Date.parse(NOW)+ms).toISOString();
 const f=fixture(false,false,true,at(250));
 const support=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{},at(900)));
 good(resolve(f,support.assessment,[],at(1100)));
 const history=readFileSync(join(f.root,'.gdd/goals',f.goal,'events.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
 for(const [type,ms] of [['decision.proposed',250],['proposal.assessed',900],['decision.resolved',1100]]) {
  assert.equal(history.find(e=>e.type===type).timestamp,at(ms),type);
 }
 const status=good(gdd(f,['session','status','--session','SESSION-'],{},at(1200)));
 assert.equal(status.human_wait_ms,0); // The legacy wait ended exactly at stretch start.
 assert.equal(status.elapsed_working_ms,950);
 assert.equal(status.remaining_ms,status.interval_ms-950);
});


// verifies: B-c5b2d7dc, B-b3fdbbf3
test('expired support dispatches a fresh independent assessment of the same immutable proposal',()=>{
 const f=fixture(false);const args=['proposal','assess','--goal',f.goal,'--proposal',f.proposal];
 const first=good(gdd(f,args));const prior=snapshot(f);
 assert.equal(good(gdd(f,args)).assessment,first.assessment);assert.equal(snapshot(f),prior);
 const now=new Date(Math.ceil(Date.parse(first.expires_at)/1000)*1000).toISOString();
 assert.equal(resolve(f,first.assessment,[],now).code,'assessment_expired');
 const second=good(gdd(f,args,{},now));
 assert.notEqual(second.assessment,first.assessment);
 assert.equal(second.event.payload.request.proposal_digest,first.event.payload.request.proposal_digest);
 assert.equal(second.event.payload.request.reviewed_fingerprint,first.event.payload.request.reviewed_fingerprint);
 assert.notEqual(second.event.payload.provenance.reviewer.run_id,first.event.payload.provenance.reviewer.run_id);
 assert.equal(resolve(f,first.assessment,[],now).code,'assessment_expired');good(resolve(f,second.assessment,[],now));
});


function proposalsCase5(autonomous, mode) {
  const f=fixture(false,autonomous);let support;
  if(mode!=='missing')support=gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:mode==='unknown'?'extra':mode});
  if(mode==='stale')writeFileSync(join(f.root,'src.mjs'),'changed delivery');
  const now=mode==='expired'?new Date(Math.ceil(Date.parse(support.expires_at)/1000)*1000).toISOString():'2026-10-08T12:01:00Z';
  const prior=snapshot(f);const next=good(gdd(f,['next','--goal',f.goal],{},now));assert.equal(snapshot(f),prior);
  const retained=mode.startsWith('effect');
  assert.equal(next.action,retained?'answer_decision':mode==='positive'?'resolve_decision':mode==='negative'?'correct_decision_proposal':mode==='unknown'?'no_eligible_assessor':'assess_decision_proposal',JSON.stringify(next));
  const stops=retained||mode==='unknown';
  assert.equal(next.human_authorization_required,stops);assert.equal(next.session.end,stops);
  if(mode==='positive') {
   const prefix=[process.execPath,...fixtureControllerArgs([controller,'--workspace',f.root,'--now',now,'--json'])].map(text=>`'${text.replace(/'/g,"'\\''")}'`).join(' ');
   const ran=spawnSync(windowsPosixSh(),['-c',next.run.replace('./gdd',prefix)],{cwd:f.root,encoding:'utf8',env:{...process.env,...f.env}});
   const resolved=good(JSON.parse(ran.stdout));assert.equal(resolved.resolution.by,'agent');
  }
 }


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("ordinary selection routes missing support without impersonating a person", () => proposalsCase5(false, "missing"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("ordinary selection routes positive support without impersonating a person", () => proposalsCase5(false, "positive"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("ordinary selection routes expired support without impersonating a person", () => proposalsCase5(false, "expired"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("ordinary selection routes stale support without impersonating a person", () => proposalsCase5(false, "stale"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("ordinary selection routes incomplete support without impersonating a person", () => proposalsCase5(false, "incomplete"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("ordinary selection routes negative support without impersonating a person", () => proposalsCase5(false, "negative"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("ordinary selection routes effect support without impersonating a person", () => proposalsCase5(false, "effect"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("ordinary selection routes effect:destructive_irreversible support without impersonating a person", () => proposalsCase5(false, "effect:destructive_irreversible"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("ordinary selection routes effect:trust_regulated_data support without impersonating a person", () => proposalsCase5(false, "effect:trust_regulated_data"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("ordinary selection routes effect:breaking support without impersonating a person", () => proposalsCase5(false, "effect:breaking"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("ordinary selection routes unknown support without impersonating a person", () => proposalsCase5(false, "unknown"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("autonomous selection routes missing support without impersonating a person", () => proposalsCase5(true, "missing"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("autonomous selection routes positive support without impersonating a person", () => proposalsCase5(true, "positive"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("autonomous selection routes expired support without impersonating a person", () => proposalsCase5(true, "expired"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("autonomous selection routes stale support without impersonating a person", () => proposalsCase5(true, "stale"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("autonomous selection routes incomplete support without impersonating a person", () => proposalsCase5(true, "incomplete"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("autonomous selection routes negative support without impersonating a person", () => proposalsCase5(true, "negative"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("autonomous selection routes effect support without impersonating a person", () => proposalsCase5(true, "effect"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("autonomous selection routes effect:destructive_irreversible support without impersonating a person", () => proposalsCase5(true, "effect:destructive_irreversible"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("autonomous selection routes effect:trust_regulated_data support without impersonating a person", () => proposalsCase5(true, "effect:trust_regulated_data"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("autonomous selection routes effect:breaking support without impersonating a person", () => proposalsCase5(true, "effect:breaking"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3
test("autonomous selection routes unknown support without impersonating a person", () => proposalsCase5(true, "unknown"));


function proposalsCase6(autonomous) {
  const f=fixture(false,autonomous);
  // Import a legacy budget request, as round-budget.test.mjs does; no new command raises it.
  const path=join(f.root,'.gdd/goals',f.goal,'graph.json');const graph=JSON.parse(snapshot(f));
  graph.nodes.find(row=>row.id===f.decision).attributes.round_budget={subject_id:f.goal,used:2,budget:2};
  writeFileSync(path,JSON.stringify(graph));
  assert.equal(good(gdd(f,['next','--goal',f.goal])).action,'assess_decision_proposal');
  good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
  assert.equal(good(gdd(f,['next','--goal',f.goal])).action,'correct_decision_proposal');
  f.payload.selected='Continue';writeFileSync(f.file,JSON.stringify(f.payload));good(gdd(f,['run','--goal',f.goal,'--role','coder']));
  f.proposal=JSON.parse(snapshot(f)).nodes.filter(row=>row.attributes.protocol==='gdd-bound-proposal/1').at(-1).id;
  const supported=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
  const next=good(gdd(f,['next','--goal',f.goal]));assert.equal(next.action,'resolve_decision');assert.equal(next.session.end,false);
  good(resolve(f,supported.assessment));
  assert.deepEqual(JSON.parse(snapshot(f)).nodes.find(row=>row.id===f.decision).attributes.round_budget,{subject_id:f.goal,used:2,budget:2});
  const due=good(gdd(f,['next','--goal',f.goal],{},'2037-10-08T12:00:00Z'));
  assert.equal(due.action,'checkpoint_report');assert.equal(due.session.end,false); // Nothing waits on a person, so the report does not end the session.
 }


// verifies: B-a119f104, B-b3fdbbf3, B-b65aa9ac
test("ordinary historical spent budget selects support and exact Continue without changing raw history", () => proposalsCase6(false));


// verifies: B-a119f104, B-b3fdbbf3, B-b65aa9ac
test("autonomous historical spent budget selects support and exact Continue without changing raw history", () => proposalsCase6(true));
