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


// verifies: B-da39e2e2, B-8ce8241d
test('real emitted proposal, assessment, human answer and reassessment events retain deterministic working time',()=>{
 for(const mode of ['incomplete','negative','effect','effect:destructive_irreversible','effect:trust_regulated_data','effect:breaking','positive','human','reassess']) {
  const f=fixture(false);
  const support=gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:mode});
  if(mode==='human'||mode.startsWith('effect'))good(gdd(f,['decide','answer','--goal',f.goal,'--node',f.decision,'--choice','Better check','--rationale','Human selected the check','--approved-by','Fixture human']));
  else if(mode==='reassess')good(gdd(f,['decide','reassess','--goal',f.goal]));
  else if(mode==='positive')good(resolve(f,support.assessment));
  const source=readFileSync(join(f.root,'.gdd/goals',f.goal,'events.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  const at=seconds=>new Date(Date.parse(NOW)+seconds*1000).toISOString();
  const boundaries={'decision.requested':10,'decision.proposed':20,'proposal.assessed':30,'decision.answered':40,'decision.resolved':40};
  const events=source.filter(event=>Object.hasOwn(boundaries,event.type)).map(event=>({...event,timestamp:at(boundaries[event.type])}));
  assert.ok(events.some(event=>event.type==='decision.proposed'&&event.payload.proposal.decision_id===f.decision));
  assert.ok(events.some(event=>event.type==='proposal.assessed'&&event.payload.request.decision_id===f.decision));
  if(mode==='human'||mode.startsWith('effect'))assert.equal(events.at(-1).type,'decision.answered');
  if(mode==='reassess'||mode==='positive')assert.equal(events.at(-1).type,'decision.resolved');
  const root=fixtureDir('gdd-emitted-timing-');
  const dir=join(root,'.gdd/goals',f.goal);mkdirSync(dir,{recursive:true});
  const record={started_at:NOW,recorded_at:NOW,interval_ms:60_000,waits:[],goal_ids:[f.goal]};
  for(const seconds of [15,25,35,45,70]) {
   writeFileSync(join(dir,'events.jsonl'),events.filter(event=>Date.parse(event.timestamp)<=Date.parse(at(seconds))).map(JSON.stringify).join('\n')+'\n');
   const timing=sessionTiming(record,at(seconds),decisionWaits({workspace:root,processRoot},record));
   // The fixture decision opens routed to assessment: only a retained effect, which moves it to a person, waits.
   const wait=mode.startsWith('effect')?Math.max(0,Math.min(seconds,40)-30)*1000:0;
   assert.equal(timing.human_wait_ms,wait,mode);
   assert.equal(timing.elapsed_working_ms,seconds*1000-wait,mode);
   assert.equal(timing.remaining_ms,Math.max(0,60_000-seconds*1000+wait),mode);
   assert.equal(timing.checkpoint_due,seconds*1000-wait>=60_000,mode);
  }
 }
});


// verifies: B-534cad04, B-c5b2d7dc, B-b3fdbbf3
test('ordinary goal uses authentic independent support, exact resolution and atomic amendment, without a grant',()=>{
 const f=fixture();const supported=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
 const prior=snapshot(f);
 assert.equal(resolve(f,supported.assessment,['--reason','Different rationale']).code,'assessment_mismatch');assert.equal(snapshot(f),prior);
 const resolution=good(resolve(f,supported.assessment));assert.equal(resolution.resolution.by,'agent');assert.equal(resolution.resolution.approved_by,undefined);
 good(resolve(f,supported.assessment));
 const args=['goal','amend','--goal',f.goal,'--decision',f.decision,'--proposal',f.proposal];
 assert.equal(gdd(f,[...args,'--success','Substitution']).code,'invalid_value');
 const applied=good(gdd(f,args));assert.equal(applied.event.payload.proposal_application.mappings.SC,undefined);
 const goal=JSON.parse(readFileSync(join(f.root,'.gdd','goals',f.goal,'goal.json')));assert.equal(goal.success[0].statement,'Precise delivery check');
 assert.equal(good(gdd(f,args)).replayed,true);
 assert.equal(gdd(f,[...args,'--operation-id','second-application']).code,'amendment_already_applied');
});


// verifies: B-534cad04, B-c5b2d7dc, B-b3fdbbf3
test('generic evidence and caller provenance cannot mint authority',()=>{
 const f=fixture(false);const evidence=good(gdd(f,['evidence','record','--goal',f.goal,'--subject',f.decision,'--kind','independent_review','--verdict','pass','--summary','Independent opinion'])).event.payload.node_id;
 assert.equal(resolve(f,evidence).code,'assessment_mismatch');
 assert.equal(gdd(f,['node','add','--goal',f.goal,'--type','specification','--title','Fake','--attr','protocol=gdd-bound-proposal/1']).code,'reserved_attribute');
 assert.equal(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:'same-session'}).code,'no_eligible_assessor');
});

function proposalsCase7(mode) {
  const f=fixture();const result=gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:mode});
  assert.equal(result.ok,false,JSON.stringify(result));assert.equal(result.assessment,null);assert.equal(JSON.parse(snapshot(f)).nodes.find(n=>n.id===f.decision).status,'pending');
 }


// verifies: B-534cad04, B-c5b2d7dc, B-b3fdbbf3
test("report extra supplies no support or decision answer", () => proposalsCase7("extra"));


// verifies: B-534cad04, B-c5b2d7dc, B-b3fdbbf3
test("report wrong supplies no support or decision answer", () => proposalsCase7("wrong"));


// verifies: B-534cad04, B-c5b2d7dc, B-b3fdbbf3
test("report duplicate supplies no support or decision answer", () => proposalsCase7("duplicate"));


// verifies: B-534cad04, B-c5b2d7dc, B-b3fdbbf3
test("report incomplete supplies no support or decision answer", () => proposalsCase7("incomplete"));


// verifies: B-534cad04, B-c5b2d7dc, B-b3fdbbf3
test("report missing supplies no support or decision answer", () => proposalsCase7("missing"));


// verifies: B-534cad04, B-c5b2d7dc, B-b3fdbbf3
test("report unresolved supplies no support or decision answer", () => proposalsCase7("unresolved"));


// verifies: B-534cad04, B-c5b2d7dc, B-b3fdbbf3
test("report negative supplies no support or decision answer", () => proposalsCase7("negative"));


// verifies: B-534cad04, B-c5b2d7dc, B-b3fdbbf3
test("report effect supplies no support or decision answer", () => proposalsCase7("effect"));


// verifies: B-c5b2d7dc
test('focused correction binds the preceding report and preserves completed judgments',()=>{
 const f=fixture();const args=['proposal','assess','--goal',f.goal,'--proposal',f.proposal];
 assert.equal(gdd(f,args,{REPORT_MODE:'incomplete'}).code,'assessment_incomplete');
 assert.equal(gdd(f,args,{REPORT_MODE:'changed-correction'}).code,'no_eligible_assessor');
 const corrected=good(gdd(f,args));assert.ok(corrected.assessment);
 const replay=good(gdd(f,args));assert.equal(replay.expires_at,corrected.expires_at);assert.equal(replay.applied,false);
});


// verifies: B-c5b2d7dc, B-9eb0f797
test('when every advisor rung stays unreadable proposal assess records no_eligible_assessor and next stops until models.json changes',()=>{
 const f=fixture();const args=['proposal','assess','--goal',f.goal,'--proposal',f.proposal];
 const spent=gdd(f,args,{REPORT_MODE:'extra',READ_CORRECTION_PROMPT:'1'});
 assert.equal(spent.code,'no_eligible_assessor',JSON.stringify([spent.diagnostics,spent.event.payload.provenance]));
 assert.ok(spent.diagnostics.some(row=>row.includes('none remains eligible until .gdd/models.json changes')));
 const stopped=gdd(f,['next','--goal',f.goal]);
 assert.equal(stopped.action,'no_eligible_assessor',JSON.stringify(stopped));
 assert.ok(!stopped.run||!String(stopped.run).includes('proposal assess'),JSON.stringify(stopped));
 good(gdd(f,['models','set','--role','advisor','--rung','claude review high','--rung','claude review-two high','--approved-by','Fixture Person']));
 const resumed=gdd(f,['next','--goal',f.goal]);
 assert.notEqual(resumed.action,'no_eligible_assessor');
 assert.match(String(resumed.run),/proposal assess/);
});


function proposalsCase8(mode) {
  const f=fixture();const support=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
  if(mode==='product')writeFileSync(join(f.root,'src.mjs'),'changed delivery');
  if(mode==='target')good(gdd(f,['goal','amend','--goal',f.goal,'--amend-success','SC-0001=Other delivery check','--approved-by','Fixture Person']));
  if(mode==='evidence')good(gdd(f,['evidence','record','--goal',f.goal,'--subject','SC-0001','--kind','test','--verdict','pass','--summary','New evidence']));
  const prior=snapshot(f);assert.equal(resolve(f,support.assessment,[],mode==='expired'?'2026-10-08T13:00:00Z':NOW).code,mode==='expired'?'assessment_expired':'review_stale');assert.equal(snapshot(f),prior);
 }


// verifies: B-534cad04, B-c5b2d7dc, B-b3fdbbf3
test("support product refuses resolution without consuming it", () => proposalsCase8("product"));


// verifies: B-534cad04, B-c5b2d7dc, B-b3fdbbf3
test("support target refuses resolution without consuming it", () => proposalsCase8("target"));


// verifies: B-534cad04, B-c5b2d7dc, B-b3fdbbf3
test("support evidence refuses resolution without consuming it", () => proposalsCase8("evidence"));


// verifies: B-534cad04, B-c5b2d7dc, B-b3fdbbf3
test("support expired refuses resolution without consuming it", () => proposalsCase8("expired"));


// verifies: B-534cad04
test('a proposal authored outside a controller-launched run is refused, naming the route, and recorded inside one',()=>{
 const f=fixture(true,false,false);
 const files=['goal.json','graph.json','events.jsonl'].map(file=>join(f.root,'.gdd/goals',f.goal,file));
 const before=files.map(file=>readFileSync(file,'utf8'));
 const args=['decide','propose','--goal',f.goal,'--node',f.decision,'--proposal-file',f.file];
 const route=`./gdd run --goal ${f.goal} --role planner --node ${f.decision}`;
 for(const result of [gdd(f,[...args,'--dry-run']),gdd(f,args)]) {
  assert.equal(result.ok,false,JSON.stringify(result));
  assert.equal(result.code,'producer_unattributed');
  assert.equal(result.details.route,route);
  assert.equal(result.details.missing,'worker_run');
  assert.ok(result.message.includes('gdd run --role planner'),result.message);
  assert.equal(result.details.decision_id,f.decision);
 }
 assert.deepEqual(files.map(file=>readFileSync(file,'utf8')),before);
 assert.equal(readFileSync(files[2],'utf8').includes('"decision.proposed"'),false);
 // The route the refusal named supplies the producer run, and the proposal it produces assesses.
 good(gdd(f,['models','set','--role','planner','--rung','codex draft high','--approved-by','Fixture Person']));
 good(gdd(f,route.split(' ').slice(1)));
 const proposal=JSON.parse(snapshot(f)).nodes.find(node=>node.attributes.protocol==='gdd-bound-proposal/1');
 assert.equal(proposal.attributes.producer.role,'planner');
 assert.ok(proposal.attributes.producer.run_id);
 good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',proposal.id]));
});


// verifies: B-534cad04, B-c5b2d7dc, B-b3fdbbf3
test('closed proposal forms reject unsupported operations and mandatory obligation removal',()=>{
 const f=fixture();for(const amendment of [[{operation:'invented',target:'SC-0001',before:null,after:'anything'}],[{operation:'retire_constraint',target:'CON-0001',before:'Delivery cannot disappear',after:null}],[]]){
  writeFileSync(f.file,JSON.stringify({...f.payload,amendment}));
  const prior=snapshot(f);assert.equal(gdd(f,['decide','propose','--goal',f.goal,'--node',f.decision,'--proposal-file',f.file]).ok,false);assert.equal(snapshot(f),prior);
 }
});


// verifies: B-8ce8241d
test('reassessment leaves missing support unresolved and resolves supported requests without rewriting history',()=>{
 const f=fixture(false);let result=good(gdd(f,['decide','reassess','--goal',f.goal]));assert.equal(result.assessment_needed.length,1);
 good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
 result=good(gdd(f,['decide','reassess','--goal',f.goal]));assert.equal(result.resolved.length,1);
 const prior=snapshot(f);result=good(gdd(f,['decide','reassess','--goal',f.goal]));assert.equal(result.resolved.length,0);assert.equal(snapshot(f),prior);
 const decision=JSON.parse(prior).nodes.find(n=>n.id===f.decision);assert.equal(decision.attributes.question,'How to check delivery?');assert.equal(decision.attributes.answered_by,undefined);
});


function proposalsCase9(consequence) {
  const f=fixture(false,false,false);
  const request=question=>good(gdd(f,['decide','request','--goal',f.goal,'--question',question,'--trigger','material_intent_change','--option','Better check','--option','Keep old check'])).event.payload.node_id;
  const blocked=good(gdd(f,['work','add','--goal',f.goal,'--title','Safety-sensitive delivery','--satisfies','SC-0001'])).event.payload.node_id;
  const safety=request('Legacy safety choice');
  good(gdd(f,['edge','add','--goal',f.goal,'--source',blocked,'--target',safety,'--relation','blocked_by']));
  const missing=request('Legacy request with no proposal');
  const unassessed=request('Legacy proposal with no independent assessment');
  const malformed=request('Legacy unreadable request');
  const correction=request('Legacy request with malformed assessment');
  const human=request('Previously answered by a real fixture human');
  good(gdd(f,['decide','answer','--goal',f.goal,'--node',human,'--choice','Keep old check','--rationale','Keep the historical delivery check','--approved-by','Fixture Person']));
  const graphPath=join(f.root,'.gdd/goals',f.goal,'graph.json');
  const eventsPath=join(f.root,'.gdd/goals',f.goal,'events.jsonl');
  // Only the isolated import fixture is seeded directly; all new authority uses
  // controller-produced proposals and independently executed assessments.
  const legacy=JSON.parse(snapshot(f));
  legacy.nodes.find(node=>node.id===malformed).attributes.options=[];
  writeFileSync(graphPath,JSON.stringify(legacy));
  const imported=snapshot(f);
  const originalEvents=readFileSync(eventsPath,'utf8');
  const humanBytes=JSON.stringify(legacy.nodes.find(node=>node.id===human));
  const requests=legacy.nodes.filter(node=>node.type==='decision').map(node=>({id:node.id,title:node.title,attributes:JSON.stringify(node.attributes)}));
  const first=good(gdd(f,['decide','reassess','--goal',f.goal]));
  assert.deepEqual(first.assessment_needed.map(row=>row.decision_id),[f.decision,safety,missing,unassessed,correction]);
  assert.deepEqual(first.unreadable,[{goal_id:f.goal,decision_id:malformed,reason:'Unrecognized original decision request'}]);
  assert.equal(snapshot(f),imported);assert.equal(readFileSync(eventsPath,'utf8'),originalEvents);
  reassessmentText(f,{assessment_needed:[[f.decision,'How to check delivery?'],[safety,'Legacy safety choice'],[missing,'Legacy request with no proposal'],[unassessed,'Legacy proposal with no independent assessment'],[correction,'Legacy request with malformed assessment']],unreadable:[[malformed,'Legacy unreadable request']]});
  const scriptPath=join(f.root,'.gdd/test-bin/codex');
  const producer=readFileSync(scriptPath,'utf8');
  const publish=id=>{
   writeFileSync(scriptPath,producer.replace(JSON.stringify(f.decision),JSON.stringify(id)));
   good(gdd(f,['run','--goal',f.goal,'--role','coder']));
   return JSON.parse(snapshot(f)).nodes.filter(node=>node.attributes.protocol==='gdd-bound-proposal/1').at(-1).id;
  };
  const safetyProposal=publish(safety);
  const correctionProposal=publish(correction);
  const unassessedProposal=publish(unassessed);
  f.proposal=publish(f.decision);
  const invalid=gdd(f,['proposal','assess','--goal',f.goal,'--proposal',correctionProposal],{REPORT_MODE:'extra'});
  assert.equal(invalid.code,'no_eligible_assessor');
  let batch=good(gdd(f,['decide','reassess','--goal',f.goal]));
  assert.equal(batch.assessment_needed.find(row=>row.decision_id===correction).reason,'no_eligible_assessor');
  assert.equal(batch.assessment_needed.find(row=>row.decision_id===correction).action,'proposal assess');
  assert.ok(reassessmentText(f,{assessment_needed:[[f.decision,'How to check delivery?'],[safety,'Legacy safety choice'],[missing,'Legacy request with no proposal'],[unassessed,'Legacy proposal with no independent assessment'],[correction,'Legacy request with malformed assessment']]}).includes('reason: no\\_eligible\\_assessor'));
  const corrected=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',correctionProposal]));
  assert.ok(invalid.diagnostics.some(row=>row.includes('extra')));
  assert.equal(corrected.event.payload.report.correction.request_id,invalid.event.payload.request.request_id);
  assert.equal(corrected.event.payload.report.correction.stdout_fingerprint,invalid.event.payload.stdout_fingerprint);
  // Resolve the corrected request before minting support for the next one:
  // unrelated decision changes are deliberately part of the semantic basis.
  batch=good(gdd(f,['decide','reassess','--goal',f.goal]));
  assert.deepEqual(batch.resolved.map(row=>row.decision_id),[correction]);
  const retained=gdd(f,['proposal','assess','--goal',f.goal,'--proposal',safetyProposal],{REPORT_MODE:'effect:'+consequence});
  assert.equal(retained.code,'human_decision_required');
  good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
  const readable = reassessmentText(f,{resolved:[[f.decision,'How to check delivery?']],retained:[[safety,'Legacy safety choice']],assessment_needed:[[missing,'Legacy request with no proposal'],[unassessed,'Legacy proposal with no independent assessment']],unreadable:[[malformed,'Legacy unreadable request']]});
  assert.ok(readable.includes(consequence.replace(/_/g,'\\_')),readable);
  batch=good(gdd(f,['decide','reassess','--goal',f.goal,'--operation-id','mixed-migration']));
  assert.deepEqual(batch.resolved.map(row=>row.decision_id),[f.decision]);
  assert.deepEqual(batch.retained.map(row=>[row.decision_id,row.effects]),[[safety,[consequence]]]);
  assert.deepEqual(batch.assessment_needed,[{goal_id:f.goal,decision_id:missing,action:'decide propose'},
   {goal_id:f.goal,decision_id:unassessed,proposal_id:unassessedProposal,action:'proposal assess',reason:'assessment_required'}]);
  assert.deepEqual(batch.unreadable,first.unreadable);
  const after=snapshot(f);const eventBytes=readFileSync(eventsPath,'utf8');
  assert.ok(eventBytes.startsWith(originalEvents));
  const answerBytes=originalEvents.split('\n').find(line=>line && JSON.parse(line).type==='decision.answered');
  assert.ok(answerBytes);assert.ok(eventBytes.split('\n').includes(answerBytes));
  const nodes=JSON.parse(after).nodes;
  assert.equal(JSON.stringify(nodes.find(node=>node.id===human)),humanBytes);
  for(const original of requests) {
   const node=nodes.find(row=>row.id===original.id);
   assert.equal(node.title,original.title);
   const attributes=JSON.parse(original.attributes);
   // An assessed retained effect moves only the safety request to a person.
   for(const key of Object.keys(attributes).filter(key=>key!=='choice'&&!(key==='routing'&&original.id===safety)))assert.deepEqual(node.attributes[key],attributes[key]);
  }
  assert.equal(nodes.find(row=>row.id===safety).attributes.routing,'person');
  for(const id of [f.decision,correction]) {
   const node=nodes.find(row=>row.id===id);
   assert.equal(node.status,'resolved');assert.equal(node.attributes.agent_resolution.by,'agent');
   assert.equal(node.attributes.answered_by,undefined);assert.equal(node.attributes.approved_by,undefined);
  }
  for(const id of [safety,missing,unassessed,malformed])assert.equal(nodes.find(row=>row.id===id).status,'pending');
  for(const operation of ['mixed-migration','another-migration']) {
   const replay=good(gdd(f,['decide','reassess','--goal',f.goal,'--operation-id',operation]));
   assert.deepEqual(replay.resolved,[]);assert.deepEqual(replay.retained,batch.retained);
   assert.deepEqual(replay.assessment_needed,batch.assessment_needed);assert.deepEqual(replay.unreadable,batch.unreadable);
   assert.equal(snapshot(f),after);assert.equal(readFileSync(eventsPath,'utf8'),eventBytes);
  }
 }


// verifies: B-8ce8241d, B-c5b2d7dc, B-b3fdbbf3, B-a119f104, B-1d2d9ff1
test("mixed legacy migration preserves history and separates outcome_scope from supported, missing and malformed entries", () => proposalsCase9("outcome_scope"));


// verifies: B-8ce8241d, B-c5b2d7dc, B-b3fdbbf3, B-a119f104, B-1d2d9ff1
test("mixed legacy migration preserves history and separates destructive_irreversible from supported, missing and malformed entries", () => proposalsCase9("destructive_irreversible"));


// verifies: B-8ce8241d, B-c5b2d7dc, B-b3fdbbf3, B-a119f104, B-1d2d9ff1
test("mixed legacy migration preserves history and separates trust_regulated_data from supported, missing and malformed entries", () => proposalsCase9("trust_regulated_data"));


// verifies: B-8ce8241d, B-c5b2d7dc, B-b3fdbbf3, B-a119f104, B-1d2d9ff1
test("mixed legacy migration preserves history and separates breaking from supported, missing and malformed entries", () => proposalsCase9("breaking"));


function proposalsCase10(status) {
  const f=fixture(false);
  const work=good(gdd(f,['work','add','--goal',f.goal,'--title','Already finished delivery','--satisfies','SC-0001'])).event.payload.node_id;
  good(gdd(f,['work','start','--goal',f.goal,'--node',work]));
  good(gdd(f,['work','done','--satisfies','SC-0001','--claim','fixture work delivering the criterion this test asserts on','--goal',f.goal,'--node',work]));
  good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
  const goalPath=join(f.root,'.gdd/goals',f.goal,'goal.json');
  const goal=JSON.parse(readFileSync(goalPath,'utf8'));goal.status=status;
  writeFileSync(goalPath,JSON.stringify(goal));
  const workBytes=JSON.stringify(JSON.parse(snapshot(f)).nodes.find(node=>node.id===work));
  good(gdd(f,['decide','reassess','--goal',f.goal]));
  assert.equal(JSON.parse(readFileSync(goalPath,'utf8')).status,status);
  assert.equal(JSON.stringify(JSON.parse(snapshot(f)).nodes.find(node=>node.id===work)),workBytes);
  const after=snapshot(f);const goalBytes=readFileSync(goalPath,'utf8');
  good(gdd(f,['decide','reassess','--goal',f.goal]));
  assert.equal(snapshot(f),after);assert.equal(readFileSync(goalPath,'utf8'),goalBytes);
 }


// verifies: B-8ce8241d
test("legacy reassessment never reopens satisfied goals or their terminal work", () => proposalsCase10("satisfied"));


// verifies: B-8ce8241d
test("legacy reassessment never reopens accepted goals or their terminal work", () => proposalsCase10("accepted"));


// verifies: B-8ce8241d
test("legacy reassessment never reopens cancelled goals or their terminal work", () => proposalsCase10("cancelled"));


// verifies: B-8ce8241d
test("legacy reassessment never reopens migrated goals or their terminal work", () => proposalsCase10("migrated"));


// verifies: B-534cad04, B-c5b2d7dc, B-b3fdbbf3
test('resolved amendment remains an audit obligation until exact application',()=>{
 const f=fixture();const support=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));good(resolve(f,support.assessment));
 const status=good(gdd(f,['status','--goal',f.goal]));
 assert.ok(status.failing.find(row=>row.id==='pending_decisions').errors.includes('unapplied assessed amendment '+f.decision));
 writeFileSync(join(f.root,'src.mjs'),'new bytes after resolution');
 const prior=snapshot(f);assert.equal(gdd(f,['goal','amend','--goal',f.goal,'--decision',f.decision,'--proposal',f.proposal]).code,'review_stale');assert.equal(snapshot(f),prior);
});


// verifies: B-b3fdbbf3
test('audit recognizes exact human input-form application after assessed review goes stale',()=>{
 const rows=[{input:'Subject',usage:'Brief generation',accepts:'Goal or plan',because:'Existing routes',otherwise:'Refuse unknown subjects'}];
 const f=fixture(true,false,true,NOW,f=>{f.payload.amendment=[{operation:'input_forms_replace',target:'input_forms',before:{none:'fixture only tests controller authority'},after:rows}];});
 const support=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
 good(resolve(f,support.assessment));
 const resolved=snapshot(f);
 writeFileSync(join(f.root,'src.mjs'),'changed since review');
 assert.equal(gdd(f,['goal','amend','--goal',f.goal,'--decision',f.decision,'--proposal',f.proposal]).code,'review_stale');
 const check=()=>good(gdd(f,['status','--goal',f.goal,'--full'])).checks.find(row=>row.id==='pending_decisions');
 const args=['goal','amend','--goal',f.goal,'--approved-by','Fixture Person','--input-form'];
 good(gdd(f,[...args,'Different|Brief generation|Goal or plan|Existing routes|Refuse unknown subjects']));
 assert.equal(check().passed,false,'A human amendment with the same row count is insufficient');
 const before=snapshot(f);
 good(gdd(f,['goal','amend','--goal',f.goal,'--approved-by','Fixture Person','--clear-input-forms','--input-form', Object.values(rows[0]).join('|'),'--dry-run']));
 assert.equal(snapshot(f),before);
 assert.equal(check().passed,false,'Preview grants no application');
 good(gdd(f,['goal','amend','--goal',f.goal,'--approved-by','Fixture Person','--clear-input-forms','--input-form',Object.values(rows[0]).join('|')]));
 assert.equal(check().passed,true);
 const after=snapshot(f);check();assert.equal(snapshot(f),after,'Audit stays read-only');
 assert.deepEqual(JSON.parse(after).nodes.find(n=>n.id===f.decision),JSON.parse(resolved).nodes.find(n=>n.id===f.decision),'Human recovery preserves agent resolution provenance');
 good(gdd(f,[...args,'Different|Brief generation|Goal or plan|Existing routes|Refuse unknown subjects']));
 assert.equal(check().passed,false,'Later divergence restores the obligation');
});


// verifies: B-b3fdbbf3, B-beadb5aa
test('assessed input_forms_replace replaces existing rows rather than appending when applied via proposal',()=>{
 const oldRow={input:'Old',usage:'Legacy usage',accepts:'Old forms',because:'Old reason',otherwise:'Old refusal'};
 const newRows=[{input:'Subject',usage:'Brief generation',accepts:'Goal or plan',because:'Existing routes',otherwise:'Refuse unknown subjects'}];
 const f=fixture(true,false,false,NOW,f=>{
  good(gdd(f,['goal','amend','--goal',f.goal,'--approved-by','Fixture Person','--input-form',Object.values(oldRow).join('|')]));
  f.payload.amendment=[{operation:'input_forms_replace',target:'input_forms',before:[oldRow],after:newRows}];
 });
 good(gdd(f,['run','--goal',f.goal,'--role','coder']));
 f.proposal=JSON.parse(snapshot(f)).nodes.find(n=>n.attributes.protocol==='gdd-bound-proposal/1').id;
 const support=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
 good(resolve(f,support.assessment));
 good(gdd(f,['goal','amend','--goal',f.goal,'--decision',f.decision,'--proposal',f.proposal]));
 const goal=JSON.parse(readFileSync(join(f.root,'.gdd','goals',f.goal,'goal.json'),'utf8'));
 assert.deepEqual(goal.input_forms,newRows);
 assert.equal(goal.input_forms_none,undefined);
});


// verifies: B-b3fdbbf3
test('audit requires every assessed amendment operation to have a matching human application',()=>{
 const f=fixture(true,false,true,NOW,f=>{f.payload.amendment.push({operation:'amend_constraint',target:'CON-0001',before:'Delivery cannot disappear',after:'Delivery must remain mandatory'});});
 const support=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));good(resolve(f,support.assessment));
 const check=()=>good(gdd(f,['status','--goal',f.goal,'--full'])).checks.find(row=>row.id==='pending_decisions');
 good(gdd(f,['goal','amend','--goal',f.goal,'--amend-success','SC-0001=Precise delivery check','--approved-by','Fixture Person']));
 assert.equal(check().passed,false,'Partial application retains remaining delivery');
 good(gdd(f,['goal','amend','--goal',f.goal,'--amend-constraint','CON-0001=Delivery must remain mandatory','--approved-by','Fixture Person']));
 assert.equal(check().passed,true);
 assert.equal(good(gdd(f,['status','--goal',f.goal,'--full'])).checks.find(row=>row.id==='criterion_evidence').passed,false,'Application grants no passing evidence');
});


// verifies: B-b3fdbbf3
test('human amendment audit refuses unknown operations and unbound or unapproved history',()=>{
 const operation={operation:'amend_success',target:'SC-0001',before:'Old check',after:'New check'};
 const proposal={decision_id:'DEC-0001',revision:1,digest:'bound digest',payload:{amendment:[operation]}};
 const resolution={proposal_id:'PROP-0001',revision:1,digest:proposal.digest,amendment_digest:fingerprint([operation])};
 const decision={id:'DEC-0001',type:'decision',status:'resolved',attributes:{agent_resolution:resolution}};
 const graph={nodes:[decision,{id:'PROP-0001',attributes:proposal}]};
 const goal={success:[{id:'SC-0001',statement:'New check'}],constraints:[]};
 const events=[{type:'decision.proposed',payload:{proposal_id:'PROP-0001',proposal:structuredClone(proposal)}},
  {type:'decision.resolved',payload:{node_id:'DEC-0001',resolution:structuredClone(resolution)}},
  {type:'goal.amended',payload:{approved_by:'Fixture Person',amended:['SC-0001']}}];
 assert.deepEqual(pendingDecisionObligations(graph,null,goal,events),[]);
 for(const change of [
  (g,e)=>{delete e[2].payload.approved_by;},
  (g,e)=>{e[2].payload.approved_by=' ';},
  (g,e)=>{e.unshift(e.pop());},
  g=>{g.nodes[0].attributes.agent_resolution.digest='unbound';},
  g=>{g.nodes[1].attributes.payload.amendment[0].after='Unbound value';},
  (g,e)=>{g.nodes[1].attributes.payload.amendment[0].operation='unknown';e[0].payload.proposal=structuredClone(g.nodes[1].attributes);const r=g.nodes[0].attributes.agent_resolution;r.amendment_digest=fingerprint(g.nodes[1].attributes.payload.amendment);e[1].payload.resolution=structuredClone(r);},
 ]) {
  const g=structuredClone(graph),e=structuredClone(events);change(g,e);
  const subjects=[];
  assert.deepEqual(pendingDecisionObligations(g,subjects,goal,e),['unapplied assessed amendment DEC-0001']);
  assert.deepEqual(subjects,['DEC-0001']);
 }
});


/** A second decision on the same goal, produced, independently assessed and resolved through the controller. */
function laterDecision(f,amendment,question='How else to check delivery?'){
 const decision=good(gdd(f,['decide','request','--goal',f.goal,'--question',question,'--trigger','material_intent_change','--option','Better check','--option','Keep old check'])).event.payload.node_id;
 const later={...f,decision,payload:{...f.payload,amendment},file:join(f.root,'.gdd',`proposal-input-${decision}.json`)};
 writeFileSync(later.file,JSON.stringify(later.payload));
 const coder=join(f.root,'.gdd','test-bin','codex');
 writeFileSync(coder,readFileSync(coder,'utf8').replace(JSON.stringify(f.decision),JSON.stringify(decision)).replace(JSON.stringify(f.file),JSON.stringify(later.file)));
 good(gdd(f,['run','--goal',f.goal,'--role','coder']));
 later.proposal=JSON.parse(snapshot(f)).nodes.find(n=>n.attributes.protocol==='gdd-bound-proposal/1'&&n.attributes.decision_id===decision).id;
 good(resolve(later,good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',later.proposal])).assessment));
 return later;
}

function resolvedFixture(configure){const f=fixture(true,false,true,NOW,configure);good(resolve(f,good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal])).assessment));return f;}

function decisionAudit(f){const goal=gdd(f,['audit','--goal',f.goal]).goals[0];return {check:goal.checks.find(row=>row.id==='pending_decisions'),goal};}

function applyDecision(f,later){return good(gdd(f,['goal','amend','--goal',f.goal,'--decision',later.decision,'--proposal',later.proposal]));}

const addSuccess=(...rows)=>f=>{good(gdd(f,['goal','amend','--goal',f.goal,...rows.flatMap(row=>['--success',row]),'--approved-by','Fixture Person']));};

function assertObligation(f){
 const {check,goal}=decisionAudit(f);
 assert.ok(check.errors.includes('unapplied assessed amendment '+f.decision),JSON.stringify(check));
 assert.equal(goal.superseded_amendments,undefined);
}


// verifies: B-b3fdbbf3
test('a later applied agent amendment of the same criterion supersedes an earlier resolved one without applying it',()=>{
 const f=resolvedFixture();
 const later=laterDecision(f,[{operation:'amend_success',target:'SC-0001',before:'Old delivery check',after:'Second delivery check'}]);
 assertObligation(f);
 applyDecision(f,later);
 const files=['goal.json','graph.json','events.jsonl'].map(file=>readFileSync(join(f.root,'.gdd/goals',f.goal,file),'utf8'));
 const {check,goal}=decisionAudit(f);
 assert.equal(check.passed,true,JSON.stringify(check));
 assert.deepEqual(goal.superseded_amendments,[{decision_id:f.decision,superseded_by:[later.decision],targets:['SC-0001']}]);
 assert.deepEqual(['goal.json','graph.json','events.jsonl'].map(file=>readFileSync(join(f.root,'.gdd/goals',f.goal,file),'utf8')),files,'Audit stays read-only');
 const earlier=JSON.parse(snapshot(f)).nodes.find(n=>n.id===f.decision);
 assert.equal(earlier.attributes.proposal_application,undefined,'Supersession is not application');
 assert.equal(earlier.attributes.agent_resolution.proposal_id,f.proposal);
});


function humanSupersessionCase(args){
 const f=resolvedFixture(addSuccess('Second delivery check'));
 const event=good(gdd(f,['goal','amend','--goal',f.goal,...args,'--approved-by','Fixture Person'])).event;
 assert.match(event.id,/^EVT-\d{6}$/);
 const {check,goal}=decisionAudit(f);
 assert.equal(check.passed,true,JSON.stringify(check));
 assert.deepEqual(goal.superseded_amendments,[{decision_id:f.decision,superseded_by:[event.id],targets:['SC-0001']}]);
 const text=spawnSync(process.execPath,fixtureControllerArgs([controller,'--workspace',f.root,'--now',NOW,'audit','--goal',f.goal,'--text']),{encoding:'utf8',maxBuffer:16*1024*1024,env:{...process.env,...f.env}}).stdout;
 const shown=text.slice(text.indexOf('superseded'));
 assert.ok(text.includes('superseded'),text);
 for(const id of [f.decision,event.id,'SC-0001'])assert.ok(shown.includes(id),`${id} missing from:\n${shown}`);
}


// verifies: B-b3fdbbf3
test('a later human rewrite of the criterion supersedes an earlier resolved agent amendment', () => humanSupersessionCase(['--amend-success','SC-0001=Human delivery check']));


// verifies: B-b3fdbbf3
test('a later human retirement of the criterion supersedes an earlier resolved agent amendment', () => humanSupersessionCase(['--retire-success','SC-0001']));


// verifies: B-b3fdbbf3
test('supersession refuses partial coverage, a restored before-wording and an earlier proposal with an addition',()=>{
 const partial=resolvedFixture(f=>{f.payload.amendment.push({operation:'amend_constraint',target:'CON-0001',before:'Delivery cannot disappear',after:'Delivery must remain mandatory'});});
 good(gdd(partial,['goal','amend','--goal',partial.goal,'--amend-success','SC-0001=Human delivery check','--approved-by','Fixture Person']));
 assertObligation(partial);
 const restored=resolvedFixture();
 for(const wording of ['Interim delivery check','Old delivery check'])good(gdd(restored,['goal','amend','--goal',restored.goal,'--amend-success','SC-0001='+wording,'--approved-by','Fixture Person']));
 assertObligation(restored);
 const addition=resolvedFixture(f=>{f.payload.amendment.push({operation:'add_success',target:'extra-check',before:null,after:'Additional delivery check'});});
 good(gdd(addition,['goal','amend','--goal',addition.goal,'--amend-success','SC-0001=Human delivery check','--approved-by','Fixture Person']));
 assertObligation(addition);
});


// verifies: B-b3fdbbf3
test('supersession refuses a later change of a different kind',()=>{
 const rewritten=resolvedFixture(addSuccess('Second delivery check'));
 applyDecision(rewritten,laterDecision(rewritten,[{operation:'retire_success',target:'SC-0001',before:'Old delivery check',after:null}]));
 assert.equal(JSON.parse(readFileSync(join(rewritten.root,'.gdd/goals',rewritten.goal,'goal.json'))).success.some(row=>row.id==='SC-0001'),false);
 assertObligation(rewritten);
 const retired=resolvedFixture(f=>{addSuccess('Second delivery check')(f);f.payload.amendment=[{operation:'retire_success',target:'SC-0001',before:'Old delivery check',after:null}];});
 good(gdd(retired,['goal','amend','--goal',retired.goal,'--amend-success','SC-0001=Human delivery check','--approved-by','Fixture Person']));
 assertObligation(retired);
 applyDecision(retired,laterDecision(retired,[{operation:'amend_success',target:'SC-0001',before:'Human delivery check',after:'Agent delivery check'}]));
 assertObligation(retired);
});


// verifies: B-b3fdbbf3
test('supersession recognizes only bound, later, authenticated changes of the same kind and falls back to the obligation otherwise',()=>{
 const operation={operation:'amend_success',target:'SC-0001',before:'Old check',after:'New check'};
 const proposal={decision_id:'DEC-0001',revision:1,digest:'bound digest',payload:{amendment:[operation]}};
 const resolution={proposal_id:'PROP-0001',revision:1,digest:proposal.digest,amendment_digest:fingerprint([operation])};
 const application={decision_id:'DEC-0002',proposal_id:'PROP-0002',assessment:'EVT-000005'};
 const graph={nodes:[{id:'DEC-0001',type:'decision',status:'resolved',attributes:{agent_resolution:resolution}},{id:'PROP-0001',attributes:proposal},
  {id:'DEC-0002',type:'decision',status:'resolved',attributes:{agent_resolution:{},proposal_application:application}}]};
 const goal={success:[{id:'SC-0001',statement:'Later check'}],constraints:[]};
 const events=[{id:'EVT-000001',type:'decision.proposed',payload:{proposal_id:'PROP-0001',proposal:structuredClone(proposal)}},
  {id:'EVT-000002',type:'decision.resolved',payload:{node_id:'DEC-0001',resolution:structuredClone(resolution)}},
  {id:'EVT-000003',type:'goal.amended',payload:{approved_by:'Fixture Person',amended:['SC-0001']}}];
 const audit=(g,e,o=goal)=>{const subjects=[],superseded=[];return {obligations:pendingDecisionObligations(g,subjects,o,e,superseded),subjects,superseded};};
 assert.deepEqual(audit(graph,events),{obligations:[],subjects:[],superseded:[{decision_id:'DEC-0001',superseded_by:['EVT-000003'],targets:['SC-0001']}]});
 const agent=structuredClone(events);agent[2].payload={proposal_application:structuredClone(application),amended:['SC-0001']};
 assert.deepEqual(audit(graph,agent).superseded,[{decision_id:'DEC-0001',superseded_by:['DEC-0002'],targets:['SC-0001']}]);
 const rebind=(g,e)=>{e[0].payload.proposal=structuredClone(g.nodes[1].attributes);const r=g.nodes[0].attributes.agent_resolution;r.amendment_digest=fingerprint(g.nodes[1].attributes.payload.amendment);e[1].payload.resolution=structuredClone(r);};
 for(const [why,change,base=events] of [
  ['change recorded before the resolution',(g,e)=>{e.splice(1,0,e.pop());}],
  ['no approver and no application',(g,e)=>{delete e[2].payload.approved_by;}],
  ['blank approver',(g,e)=>{e[2].payload.approved_by=' ';}],
  ['application differs from the named decision',(g,e)=>{e[2].payload.proposal_application.assessment='EVT-000099';},agent],
  ['application names an unknown decision',(g,e)=>{e[2].payload.proposal_application.decision_id='DEC-0009';},agent],
  ['application names the superseded decision itself',(g,e)=>{g.nodes[0].attributes.proposal_application=undefined;e[2].payload.proposal_application.decision_id='DEC-0001';},agent],
  ['proposal no longer matches decision.proposed',(g,e)=>{e[0].payload.proposal.revision=2;}],
  ['agent retirement after a rewrite',(g,e)=>{e[2].payload={proposal_application:structuredClone(application),retired:['SC-0001']};},agent],
  ['unrelated later change',(g,e)=>{e[2].payload.amended=['SC-0002'];}],
  ['unrecognized operation kind',g=>{g.nodes[1].attributes.payload.amendment[0].operation='unknown';}],
  ['addition beside the rewrite',g=>{g.nodes[1].attributes.payload.amendment.push({operation:'add_success',target:'extra',before:null,after:'Extra check'});}],
  ['malformed operation target',g=>{g.nodes[1].attributes.payload.amendment[0].target=['SC-0001'];}],
  ['null operation',g=>{g.nodes[1].attributes.payload.amendment[0]=null;}],
  ['non-object operation',g=>{g.nodes[1].attributes.payload.amendment[0]='amend_success';}],
  ['operation with no kind',g=>{delete g.nodes[1].attributes.payload.amendment[0].operation;}],
 ]) {
  const g=structuredClone(graph),e=structuredClone(base);change(g,e);
  if(/operation|addition/.test(why))rebind(g,e);
  assert.deepEqual(audit(g,e),{obligations:['unapplied assessed amendment DEC-0001'],subjects:['DEC-0001'],superseded:[]},why);
 }
 assert.deepEqual(audit(graph,events,{...goal,success:[{id:'SC-0001',statement:'Old check'}]}).obligations,['unapplied assessed amendment DEC-0001'],'before-wording still stands');
});


// verifies: B-b3fdbbf3
test('exact application paths report no supersession',()=>{
 const applied=resolvedFixture();
 applyDecision(applied,applied);
 let {check,goal}=decisionAudit(applied);
 assert.equal(check.passed,true);assert.equal(Object.hasOwn(goal,'superseded_amendments'),false);
 const human=resolvedFixture();
 good(gdd(human,['goal','amend','--goal',human.goal,'--amend-success','SC-0001=Precise delivery check','--approved-by','Fixture Person']));
 ({check,goal}=decisionAudit(human));
 assert.equal(check.passed,true);assert.equal(Object.hasOwn(goal,'superseded_amendments'),false);
});


// verifies: B-b3fdbbf3
test("markado's two resolved rewrites of SC-0006 from the same wording leave no obligation once the second is applied",()=>{
 const before='Typing stays responsive in a long note';
 const f=resolvedFixture(f=>{
  addSuccess('Edits save without loss','The cursor stays put','Undo restores the last edit','Large pastes stay responsive',before)(f);
  f.payload.amendment=[{operation:'amend_success',target:'SC-0006',before,after:'Typing stays under 50 ms per keystroke in a 10,000-line note'}];
 });
 const later=laterDecision(f,[{operation:'amend_success',target:'SC-0006',before,after:'Typing stays under 16 ms per keystroke in a 10,000-line note'}],'Which latency bound holds?');
 applyDecision(f,later);
 const {check,goal}=decisionAudit(f);
 assert.equal(check.passed,true,JSON.stringify(check));
 assert.deepEqual(goal.superseded_amendments,[{decision_id:f.decision,superseded_by:[later.decision],targets:['SC-0006']}]);
});


// verifies: B-b3fdbbf3
test('a resolved amendment whose proposal lists a constraint a person later retired still applies with fresh support, and a missing constraint that was never retired still refuses',()=>{
 const f=resolvedFixture(f=>{good(gdd(f,['goal','amend','--goal',f.goal,'--constraint','Delivery stays logged','--approved-by','Fixture Person']));f.payload.constraint_ids=['CON-0001','CON-0002'];});
 const assess=['proposal','assess','--goal',f.goal,'--proposal',f.proposal];
 const args=['goal','amend','--goal',f.goal,'--decision',f.decision,'--proposal',f.proposal];
 good(gdd(f,['goal','amend','--goal',f.goal,'--retire-constraint','CON-0002','--approved-by','Fixture Person']));
 assertObligation(f);
 good(gdd(f,assess));
 const preview=deliveryBytes(f);good(gdd(f,[...args,'--dry-run']));assert.equal(deliveryBytes(f),preview,'Preview writes nothing');
 const applied=good(gdd(f,args)).event.payload.proposal_application;
 assert.equal(applied.decision_id,f.decision);
 const graph=JSON.parse(snapshot(f));
 assert.equal(graph.nodes.find(n=>n.id==='SC-0001').attributes.statement,'Precise delivery check');
 assert.equal(graph.nodes.find(n=>n.id==='CON-0002').status,'superseded','The retired constraint stays retired');
 assert.deepEqual(JSON.parse(readFileSync(join(f.root,'.gdd/goals',f.goal,'goal.json'))).constraints.map(row=>row.id),['CON-0001']);
 const {check,goal}=decisionAudit(f);
 assert.equal(check.passed,true,JSON.stringify(check));assert.equal(Object.hasOwn(goal,'superseded_amendments'),false);
 const proposal={...f.payload,constraint_ids:['CON-0001','CON-0002']};
 const current=JSON.parse(readFileSync(join(f.root,'.gdd/goals',f.goal,'goal.json')));
 assert.throws(()=>validateProposal(processRoot,proposal,current,graph),error=>error.code==='resolution_incomplete','A new proposal still lists only standing constraints');
 assert.throws(()=>validateProposal(processRoot,{...proposal,constraint_ids:['CON-0001','CON-0009']},current,graph,{retired:true}),error=>error.code==='resolution_incomplete'&&error.details?.missing?.includes('CON-0009'),'An unknown constraint is never excused');
 const live=structuredClone(graph);live.nodes.find(n=>n.id==='CON-0002').status='pending';
 assert.throws(()=>validateProposal(processRoot,proposal,current,live,{retired:true}),error=>error.code==='resolution_incomplete','A constraint whose node is not retired is never excused');
 assert.equal(validateProposal(processRoot,proposal,current,graph,{retired:true}),proposal);
});


function resolvedAmendmentRecoveryCase(cause) {
  const f=fixture();const assess=['proposal','assess','--goal',f.goal,'--proposal',f.proposal];
  const original=good(gdd(f,assess));const resolution=good(resolve(f,original.assessment)).resolution;
  const now=cause==='expired'?original.expires_at:NOW;
  if(cause==='code')writeFileSync(join(f.root,'src.mjs'),'changed delivery implementation');
  if(cause==='evidence')good(gdd(f,['evidence','record','--goal',f.goal,'--subject','SC-0001','--kind','test','--verdict','pass','--summary','New delivery observation']));
  const args=['goal','amend','--goal',f.goal,'--decision',f.decision,'--proposal',f.proposal,'--operation-id','recovered-amendment'];
  const before=deliveryBytes(f);
  assert.equal(gdd(f,args,{},now).code,cause==='expired'?'assessment_expired':'review_stale');
  assert.equal(deliveryBytes(f),before);
  const fresh=good(gdd(f,assess,{},now));assert.notEqual(fresh.assessment,original.assessment);
  assert.equal(resolve(f,fresh.assessment,[],now).code,'assessment_consumed','Resolution stays immutable');
  const reviewed=deliveryBytes(f);good(gdd(f,[...args,'--dry-run'],{},now));assert.equal(deliveryBytes(f),reviewed);
  const applied=good(gdd(f,args,{},now)).event.payload.proposal_application;
  assert.equal(applied.assessment,fresh.assessment);
  assert.equal(applied.reviewed_fingerprint,fresh.event.payload.request.reviewed_fingerprint);
  assert.deepEqual(applied.resolution,resolution);
  const graph=JSON.parse(snapshot(f));const decision=graph.nodes.find(n=>n.id===f.decision);
  assert.deepEqual(decision.attributes.agent_resolution,resolution);
  assert.equal(graph.nodes.find(n=>n.id==='SC-0001').attributes.statement,'Precise delivery check');
  const committed=deliveryBytes(f);
  assert.equal(good(gdd(f,args,{},'2026-10-09T12:00:00Z')).replayed,true);
  assert.equal(gdd(f,[...args,'--operation-id','another-application'],{},now).code,'amendment_already_applied');
  assert.equal(deliveryBytes(f),committed);
}


// verifies: B-b3fdbbf3, B-c5b2d7dc, B-b65aa9ac
test("resolved amendment recovers with fresh exact support after expired", () => resolvedAmendmentRecoveryCase("expired"));


// verifies: B-b3fdbbf3, B-c5b2d7dc, B-b65aa9ac
test("resolved amendment recovers with fresh exact support after code", () => resolvedAmendmentRecoveryCase("code"));


// verifies: B-b3fdbbf3, B-c5b2d7dc, B-b65aa9ac
test("resolved amendment recovers with fresh exact support after evidence", () => resolvedAmendmentRecoveryCase("evidence"));


// verifies: B-b3fdbbf3, B-c5b2d7dc, B-b65aa9ac
test('resolved amendment recovery retains fresh expiry and exact before-values',()=>{
 const f=fixture();const assess=['proposal','assess','--goal',f.goal,'--proposal',f.proposal];
 const original=good(gdd(f,assess));good(resolve(f,original.assessment));
 const args=['goal','amend','--goal',f.goal,'--decision',f.decision,'--proposal',f.proposal];
 let now=original.expires_at;const fresh=good(gdd(f,assess,{},now));
 let before=deliveryBytes(f);assert.equal(gdd(f,args,{},fresh.expires_at).code,'assessment_expired');assert.equal(deliveryBytes(f),before);
 now=fresh.expires_at;
 good(gdd(f,['goal','amend','--goal',f.goal,'--amend-success','SC-0001=Human changed delivery check','--approved-by','Fixture Person'],{},now));
 good(gdd(f,assess,{},now));before=deliveryBytes(f);
 assert.equal(gdd(f,args,{},now).code,'review_stale');assert.equal(deliveryBytes(f),before);
 good(gdd(f,['goal','amend','--goal',f.goal,'--amend-success','SC-0001=Old delivery check','--approved-by','Fixture Person'],{},now));
 good(gdd(f,assess,{},now));good(gdd(f,args,{},now));
});


// verifies: B-b3fdbbf3, B-b65aa9ac
test('resolved amendment recovery retains session admission for reassessment and application',()=>{
 const f=fixture(true,false,false);
 good(gdd(f,['session','start','--goal',f.goal,'--interval-seconds','60','--approved-by','Fixture Person']));
 good(gdd(f,['run','--goal',f.goal,'--role','coder']));
 f.proposal=JSON.parse(snapshot(f)).nodes.find(n=>n.attributes.protocol==='gdd-bound-proposal/1').id;
 const assess=['proposal','assess','--goal',f.goal,'--proposal',f.proposal];
 const original=good(gdd(f,assess));good(resolve(f,original.assessment));
 good(gdd(f,['evidence','record','--goal',f.goal,'--subject','SC-0001','--kind','test','--verdict','pass','--summary','Fresh delivery observation']));
 const fresh=good(gdd(f,assess));assert.notEqual(fresh.assessment,original.assessment);
 const args=['goal','amend','--goal',f.goal,'--decision',f.decision,'--proposal',f.proposal];
 const before=deliveryBytes(f),due='2026-10-08T12:01:00Z';
 for(const extra of [[],['--dry-run']])assert.equal(gdd(f,[...args,...extra],{},due).code,'checkpoint_due');
 assert.equal(gdd(f,assess,{},fresh.expires_at).code,'checkpoint_due');
 assert.equal(deliveryBytes(f),before);
 good(gdd(f,['session','report','--session','SESSION-'],{},fresh.expires_at));
 for(const extra of [[],['--dry-run']])assert.equal(gdd(f,[...args,...extra],{},fresh.expires_at).code,'checkpoint_waiting');
 assert.equal(deliveryBytes(f),before);
});


function resolvedAmendmentRejectedSupportCase(mode) {
  const f=fixture();const assess=['proposal','assess','--goal',f.goal,'--proposal',f.proposal];
  const original=good(gdd(f,assess));good(resolve(f,original.assessment));
  const result=gdd(f,assess,{REPORT_MODE:mode},original.expires_at);
  assert.equal(result.ok,false);assert.equal(result.assessment,null);
  const before=deliveryBytes(f);
  const refused=gdd(f,['goal','amend','--goal',f.goal,'--decision',f.decision,'--proposal',f.proposal],{},original.expires_at);
  assert.equal(refused.ok,false);assert.equal(deliveryBytes(f),before);
  assert.equal(JSON.parse(snapshot(f)).nodes.find(n=>n.id===f.decision).attributes.proposal_application,undefined);
}


// verifies: B-b3fdbbf3, B-c5b2d7dc
test("resolved amendment recovery refuses fresh incomplete support", () => resolvedAmendmentRejectedSupportCase("incomplete"));


// verifies: B-b3fdbbf3, B-c5b2d7dc
test("resolved amendment recovery refuses fresh negative support", () => resolvedAmendmentRejectedSupportCase("negative"));


// verifies: B-b3fdbbf3, B-c5b2d7dc
test("resolved amendment recovery refuses fresh effect:breaking support", () => resolvedAmendmentRejectedSupportCase("effect:breaking"));


// verifies: B-b3fdbbf3, B-c5b2d7dc
test("resolved amendment recovery refuses fresh extra support", () => resolvedAmendmentRejectedSupportCase("extra"));


// verifies: B-b3fdbbf3, B-c5b2d7dc
test('resolved amendment recovery authenticates fresh evidence and immutable resolution and payload',()=>{
 const f=fixture();const assess=['proposal','assess','--goal',f.goal,'--proposal',f.proposal];
 const original=good(gdd(f,assess));good(resolve(f,original.assessment));
 const fresh=good(gdd(f,assess,{},original.expires_at));
 const args=['goal','amend','--goal',f.goal,'--decision',f.decision,'--proposal',f.proposal];
 const path=join(f.root,'.gdd/goals',f.goal,'graph.json');const clean=snapshot(f);
 for(const mutate of [
  graph=>{graph.nodes.find(n=>n.id===fresh.assessment).attributes.reviewed_fingerprint='forged';},
  graph=>{graph.nodes.find(n=>n.id===f.decision).attributes.agent_resolution.assessment=fresh.assessment;},
  graph=>{graph.nodes.find(n=>n.id===f.proposal).attributes.payload.amendment[0].after='Substituted delivery';}
 ]) {
  const graph=JSON.parse(clean);mutate(graph);writeFileSync(path,JSON.stringify(graph));
  const before=deliveryBytes(f);assert.equal(gdd(f,args,{},original.expires_at).code,'assessment_mismatch');assert.equal(deliveryBytes(f),before);
 }
 writeFileSync(path,clean);
 for(const [extra,code] of [[['--success','Unassessed check'],'invalid_value'],[['--approved-by','Fabricated approval'],'invalid_value'],[['--unknown-recovery','anything'],'unknown_flag']]) {
  const before=deliveryBytes(f);assert.equal(gdd(f,[...args,...extra],{},original.expires_at).code,code);assert.equal(deliveryBytes(f),before);
 }
 good(gdd(f,args,{},original.expires_at));
});


// verifies: B-534cad04, B-c5b2d7dc, B-b3fdbbf3
test('scoped action resolution cannot waive another work item or accept a changed payload',()=>{
 const f=fixture(false);
 const work=good(gdd(f,['work','add','--goal',f.goal,'--title','Redundant bounded check'])).event.payload.node_id;
 good(gdd(f,['work','start','--goal',f.goal,'--node',work]));good(gdd(f,['work','block','--goal',f.goal,'--node',work,'--note','Redundant check']));
 const other=good(gdd(f,['work','add','--goal',f.goal,'--title','Mandatory check'])).event.payload.node_id;
 const reason='Duplicate check replaced by required regression';
 f.payload.selected=JSON.stringify({command:'work waive',payload:{reason},subject_id:work});
 writeFileSync(f.file,JSON.stringify(f.payload));good(gdd(f,['run','--goal',f.goal,'--role','coder']));
 const graph=JSON.parse(snapshot(f));f.proposal=graph.nodes.filter(n=>n.attributes.protocol==='gdd-bound-proposal/1').at(-1).id;
 const support=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));good(resolve(f,support.assessment));
 assert.equal(gdd(f,['work','waive','--goal',f.goal,'--node',other,'--decision',f.decision,'--reason',reason]).code,'assessment_mismatch');
 assert.equal(gdd(f,['work','waive','--goal',f.goal,'--node',work,'--decision',f.decision,'--reason','Different payload']).code,'assessment_mismatch');
 good(gdd(f,['work','waive','--goal',f.goal,'--node',work,'--decision',f.decision,'--reason',reason]));
});


// verifies: B-c5b2d7dc, B-b3fdbbf3, B-6bf0f408
test('dry-run assessment and resolution dispatch and consume nothing',()=>{
 const f=fixture();const args=['proposal','assess','--goal',f.goal,'--proposal',f.proposal];
 const lock=join(f.root,'.gdd/goals',f.goal,'.write.lock');
 const gate=join(f.root,'.gdd','dry-review-gate');
 const runs=join(f.root,'.gdd/runs',f.goal),dirs=readdirSync(runs);
 writeFileSync(lock,String(process.pid));
 const prior=deliveryBytes(f);good(gdd(f,[...args,'--dry-run'],{REVIEW_GATE:gate}));assert.equal(deliveryBytes(f),prior);
 assert.equal(readFileSync(lock,'utf8'),String(process.pid));assert.equal(existsSync(gate),false);assert.deepEqual(readdirSync(runs),dirs);
 unlinkSync(lock);
 const support=good(gdd(f,args));const reviewed=snapshot(f);good(resolve(f,support.assessment,['--dry-run']));assert.equal(snapshot(f),reviewed);
 good(resolve(f,support.assessment));
 const before=snapshot(f);good(gdd(f,['goal','amend','--goal',f.goal,'--decision',f.decision,'--proposal',f.proposal,'--dry-run']));assert.equal(snapshot(f),before);
});


// verifies: B-6bf0f408
test('a live competing writer still excludes writes for five seconds without takeover',()=>{
 const f=fixture(false);f.env.NODE_OPTIONS=process.env.NODE_OPTIONS || '';
 const lock=join(f.root,'.gdd/goals',f.goal,'.write.lock');writeFileSync(lock,String(process.pid));
 const before=deliveryBytes(f),started=Date.now();
 try {
  const result=gdd(f,['evidence','record','--goal',f.goal,'--subject','SC-0001','--kind','test','--verdict','pass','--summary','Must not write through live ownership']);
  assert.equal(result.code,'goal_busy');assert.ok(Date.now()-started>=5000);
  assert.equal(deliveryBytes(f),before);assert.equal(readFileSync(lock,'utf8'),String(process.pid));
 } finally {unlinkSync(lock);}
});


// verifies: B-534cad04, B-c5b2d7dc, B-b3fdbbf3
test('another proposal or decision cannot use an earlier support receipt',()=>{
 const f=fixture();const support=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
 const another=good(gdd(f,['decide','request','--goal',f.goal,'--question','Another delivery choice','--trigger','high_consequence_unresolved_ambiguity','--option','A','--option','B'])).event.payload.node_id;
 assert.equal(resolve(f,support.assessment,['--node',another]).code,'assessment_mismatch');
 f.payload.rationale='A new immutable rationale';writeFileSync(f.file,JSON.stringify(f.payload));good(gdd(f,['run','--goal',f.goal,'--role','coder']));
 f.proposal=JSON.parse(snapshot(f)).nodes.filter(n=>n.attributes.protocol==='gdd-bound-proposal/1').at(-1).id;
 assert.equal(resolve(f,support.assessment).code,'assessment_mismatch');
});


// verifies: B-c5b2d7dc
test('family diversity degrades only to a fresh session with a named nonblocking risk finding',()=>{
 const f=fixture(false);const bin=join(f.root,'.gdd','test-bin');writeFileSync(join(bin,'codex'),readFileSync(join(bin,'claude')));
 good(gdd(f,['models','set','--role','advisor','--rung','codex draft high','--approved-by','Fixture Person']));
 const supported=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
 assert.equal(supported.event.payload.provenance.diversity,'named_degradation_no_diverse_reachable_advisor');
 assert.notEqual(supported.event.payload.provenance.producer.run_id,supported.event.payload.provenance.reviewer.run_id);
 const graph=JSON.parse(snapshot(f));assert.equal(graph.nodes.find(n=>n.id===supported.event.payload.diversity_degradation).attributes.blocking,false);
 good(resolve(f,supported.assessment));
});


// verifies: B-534cad04, B-b3fdbbf3
test('an ordered withdrawal then preservation applies atomically through existing amendment semantics',()=>{
 const f=fixture();const statement='The fixture keeps this invariant';
 const behavior=good(gdd(f,['behavior','capture','--statement',statement,'--applies-to','kept.mjs'])).behavior_id;
 good(gdd(f,['goal','amend','--goal',f.goal,'--retires',behavior,'--approved-by','Fixture Person']));
 f.payload.amendment=[{operation:'withdraw_retires',target:behavior,before:behavior,after:null},{operation:'preserves',target:behavior,before:null,after:statement}];
 writeFileSync(f.file,JSON.stringify(f.payload));good(gdd(f,['run','--goal',f.goal,'--role','coder']));
 f.proposal=JSON.parse(snapshot(f)).nodes.filter(n=>n.attributes.protocol==='gdd-bound-proposal/1').at(-1).id;
 const support=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));good(resolve(f,support.assessment));
 good(gdd(f,['goal','amend','--goal',f.goal,'--decision',f.decision,'--proposal',f.proposal]));
 const goal=JSON.parse(readFileSync(join(f.root,'.gdd','goals',f.goal,'goal.json')));
 assert.equal(goal.retires,undefined);assert.ok(goal.constraints.some(row=>row.behavior_id===behavior));
});


// verifies: B-b3fdbbf3
test('a later refused amendment operation writes none of the earlier changes or application consumption',()=>{
 const f=fixture();const behavior=good(gdd(f,['behavior','capture','--statement','Preserved fixture invariant','--applies-to','kept.mjs'])).behavior_id;
 good(gdd(f,['goal','amend','--goal',f.goal,'--preserves',behavior,'--approved-by','Fixture Person']));
 f.payload.constraint_ids.push('CON-0002');
 f.payload.amendment=[{operation:'add_success',target:'extra-check',before:null,after:'Additional delivery check'},{operation:'retires',target:behavior,before:null,after:behavior}];
 writeFileSync(f.file,JSON.stringify(f.payload));good(gdd(f,['run','--goal',f.goal,'--role','coder']));
 f.proposal=JSON.parse(snapshot(f)).nodes.filter(n=>n.attributes.protocol==='gdd-bound-proposal/1').at(-1).id;
 const support=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));good(resolve(f,support.assessment));
 const before=snapshot(f);assert.equal(gdd(f,['goal','amend','--goal',f.goal,'--decision',f.decision,'--proposal',f.proposal]).code,'preserve_and_retire');assert.equal(snapshot(f),before);
});
