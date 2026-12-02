// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import { fixtureControllerArgs } from './session-fixture.mjs';
import { mockAgyBody } from './run-fixture.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync,readFileSync,writeFileSync,mkdirSync,chmodSync,unlinkSync,readdirSync,statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { PROPOSAL_ASSESSMENT_VALIDATOR, PROPOSAL_ASSESSMENT_VALIDATORS, readReportFrame, readWholeLineReportFrame, validateProposal, validateProposalAssessment, proposalReportSkeleton } from '../lib/proposals.mjs';
import { validateAgainst } from '../lib/schema.mjs';
import { decisionWaits, sessionEventId, sessionTiming } from '../lib/sessions.mjs';
import { renderHandoff } from '../lib/handoff.mjs';
import { fingerprint } from '../lib/core.mjs';
import { pendingDecisionObligations } from '../lib/audit.mjs';
import { controller, processRoot, NOW, gdd, good, reassessmentText, fixture, resolve, snapshot, largeCatalog, waitsOf, scopedFixture, deliveryBytes, answer } from "./proposals-fixture.mjs";


function proposalsCase1(status) {
 const f=fixture(false,false,false);
 const goalPath=join(f.root,'.gdd/goals',f.goal,'goal.json');
 const goal=JSON.parse(readFileSync(goalPath));goal.status=status;writeFileSync(goalPath,JSON.stringify(goal));
 const eventPath=join(f.root,'.gdd/goals',f.goal,'events.jsonl');
 const before=[readFileSync(goalPath,'utf8'),snapshot(f),readFileSync(eventPath,'utf8')];
 const args=['decide','propose','--goal',f.goal,'--node',f.decision,'--proposal-file',f.file];
 // With no worker run open, no status lets the proposal be written: it could never be assessed.
 for (const result of [gdd(f,[...args,'--dry-run']),gdd(f,args)]) {
  assert.equal(result.code,'producer_unattributed',JSON.stringify(result));
  assert.equal(result.details.decision_id,f.decision);
  assert.equal(result.details.missing,'worker_run');
  assert.equal(result.details.route,`./gdd run --goal ${f.goal} --role planner --node ${f.decision}`);
  assert.deepEqual([readFileSync(goalPath,'utf8'),snapshot(f),readFileSync(eventPath,'utf8')],before);
 }
}


// verifies: B-79881a88, B-b3fdbbf3, B-534cad04
test("direct proposal outside a run is refused in a satisfied goal", () => proposalsCase1("satisfied"));


// verifies: B-79881a88, B-b3fdbbf3, B-534cad04
test("direct proposal outside a run is refused in an accepted goal", () => proposalsCase1("accepted"));


// verifies: B-79881a88, B-b3fdbbf3, B-534cad04
test("direct proposal outside a run is refused in a cancelled goal", () => proposalsCase1("cancelled"));


// verifies: B-79881a88, B-b3fdbbf3, B-534cad04
test("direct proposal outside a run is refused in a migrated goal", () => proposalsCase1("migrated"));


// verifies: B-534cad04
test("a proposal recorded with no producer run names its withdrawal, and withdrawn it leaves selection", () => {
 const f=fixture(false);
 const dir=join(f.root,'.gdd/goals',f.goal);
 // Plant the PROP-0005 shape: a proposal an older controller recorded with producer null.
 const events=readFileSync(join(dir,'events.jsonl'),'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));
 const proposed=events.find(event=>event.type==='decision.proposed'&&event.payload.proposal_id===f.proposal);
 assert.ok(proposed.payload.proposal.producer.run_id,'a run-authored proposal carries its producer run');
 proposed.payload.proposal.producer=null;
 writeFileSync(join(dir,'events.jsonl'),events.map(event=>JSON.stringify(event)).join('\n')+'\n');
 const graph=JSON.parse(snapshot(f));graph.nodes.find(node=>node.id===f.proposal).attributes.producer=null;
 writeFileSync(join(dir,'graph.json'),JSON.stringify(graph));
 const next=good(gdd(f,['next','--goal',f.goal]));
 assert.equal(next.action,'correct_decision_proposal',JSON.stringify(next));
 assert.equal(next.withdraw,`decide propose --goal ${f.goal} --withdraw ${f.proposal}`);
 const refused=gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]);
 assert.equal(refused.code,'assessment_required');
 assert.deepEqual({...refused.details},{proposal_id:f.proposal,decision_id:f.decision,missing:'producer_run',producer:null,withdrawn:false,
  route:`./gdd decide propose --goal ${f.goal} --withdraw ${f.proposal}`,then:`./gdd run --goal ${f.goal} --role planner --node ${f.decision}`});
 const withdrawn=good(gdd(f,['decide','propose','--goal',f.goal,'--withdraw',f.proposal]));
 assert.equal(withdrawn.event.type,'decision.proposal_withdrawn');
 assert.equal(withdrawn.next,`./gdd run --goal ${f.goal} --role planner --node ${f.decision}`);
 assert.equal(JSON.parse(snapshot(f)).nodes.find(node=>node.id===f.proposal).status,'superseded');
 assert.equal(good(gdd(f,['decide','propose','--goal',f.goal,'--withdraw',f.proposal])).applied,false);
 const after=good(gdd(f,['next','--goal',f.goal]));
 assert.equal(after.action,'correct_decision_proposal',JSON.stringify(after));
 assert.ok(after.propose.startsWith(`decide propose --node ${f.decision} `),after.propose);
 assert.equal(after.withdraw,undefined);
});


// verifies: B-534cad04, B-25676e02
test("a claude planner run records a proposal given inline as one --proposal argument, with no proposal file written", () => {
 const f=fixture(false,false,false);
 unlinkSync(f.file);
 const argvLog=join(f.root,'planner-argv.json');
 // A claude planner stub that, like the real read-only claude planner, writes no proposal file and proposes inline.
 writeFileSync(join(f.root,'.gdd','test-bin','claude'),`#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(argvLog)},JSON.stringify(process.argv.slice(2)));const {spawnSync}=require('node:child_process');const r=spawnSync(process.execPath,[${JSON.stringify(controller)},'--workspace',${JSON.stringify(f.root)},'decide','propose','--goal',${JSON.stringify(f.goal)},'--node',${JSON.stringify(f.decision)},'--proposal',${JSON.stringify(JSON.stringify(f.payload))}],{encoding:'utf8',maxBuffer:16*1024*1024});process.stdout.write(r.stdout);process.exitCode=r.status;`);
 good(gdd(f,['models','set','--role','planner','--rung','claude plan high','--approved-by','Fixture Person']));
 const run=good(gdd(f,['run','--goal',f.goal,'--role','planner','--node',f.decision]));
 assert.equal(run.status,'succeeded',JSON.stringify(run));
 const argv=JSON.parse(readFileSync(argvLog,'utf8')).join(' ');
 assert.match(argv,/--allowedTools Read,Grep,Glob,Bash\(\.\/gdd:\*\)/);
 assert.match(argv,/--disallowedTools Edit,Write,NotebookEdit/);
 // The planner role instructions gdd run hands the rung name both the inline and stdin forms and forbid file paths.
 assert.match(argv,/decide propose --goal G --node DEC-NNNN --proposal '<JSON>'/);
 assert.match(argv,/--proposal-file -/);
 assert.match(argv,/never pass a file path to `--proposal-file`/);
 assert.equal(existsSync(f.file),false);
 const proposed=readFileSync(join(f.root,'.gdd/goals',f.goal,'events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line)).filter(event=>event.type==='decision.proposed');
 assert.equal(proposed.length,1);
 assert.deepEqual(proposed[0].payload.proposal.payload,f.payload);
 assert.equal(proposed[0].payload.proposal.digest,fingerprint(f.payload));
 assert.equal(proposed[0].payload.proposal.producer.role,'planner',JSON.stringify(proposed[0].payload.proposal.producer));
});


// verifies: B-534cad04, B-25676e02, B-a13b5c99
test("a claude planner run records a >12 KB proposal piped via --proposal-file -, and invalid stdin JSON refuses invalid_value without writes", () => {
 const f=fixture(false,false,false);
 unlinkSync(f.file);
 const largePayload={...f.payload,rationale:`${f.payload.rationale} ${'x'.repeat(13000)}`};
 const largePayload2={...f.payload,rationale:`${f.payload.rationale} ${'y'.repeat(13000)}`};
 const largeJson=JSON.stringify(largePayload);
 const largeJson2=JSON.stringify(largePayload2);
 assert.ok(Buffer.byteLength(largeJson,'utf8')>12288);
 assert.ok(Buffer.byteLength(largeJson2,'utf8')>12288);
 const eventPath=join(f.root,'.gdd/goals',f.goal,'events.jsonl');
 const before=[snapshot(f),readFileSync(eventPath,'utf8')];
 const bad=spawnSync(process.execPath,fixtureControllerArgs([controller,'--workspace',f.root,'--now',NOW,'--json','decide','propose','--goal',f.goal,'--node',f.decision,'--proposal-file','-']),{encoding:'utf8',input:'{not json',env:{...process.env,...f.env}});
 assert.notEqual(bad.status,0);
 const badJson=JSON.parse(bad.stdout);
 assert.equal(badJson.ok,false);
 assert.equal(badJson.code,'invalid_value');
 assert.match(badJson.message,/Proposal stdin \(-\) must contain readable JSON/);
 assert.deepEqual([snapshot(f),readFileSync(eventPath,'utf8')],before);
 writeFileSync(join(f.root,'.gdd','test-bin','claude'),`#!/usr/bin/env node
const {spawnSync}=require('node:child_process');
const args=[${JSON.stringify(controller)},'--workspace',${JSON.stringify(f.root)},'--json','decide','propose','--goal',${JSON.stringify(f.goal)},'--node',${JSON.stringify(f.decision)},'--proposal-file','-'];
const r1=spawnSync(process.execPath,args,{encoding:'utf8',input:${JSON.stringify(largeJson)},maxBuffer:16*1024*1024});
const r2=spawnSync(process.execPath,args,{encoding:'utf8',input:${JSON.stringify(largeJson2)},maxBuffer:16*1024*1024});
if(r1.status!==0||r2.status!==0){process.stderr.write((r1.stderr||'')+(r2.stderr||''));process.exitCode=r1.status||r2.status;}
else{process.stdout.write(JSON.stringify([JSON.parse(r1.stdout),JSON.parse(r2.stdout)]));}
`);
 good(gdd(f,['models','set','--role','planner','--rung','claude plan high','--approved-by','Fixture Person']));
 const run=good(gdd(f,['run','--goal',f.goal,'--role','planner','--node',f.decision]));
 assert.equal(run.status,'succeeded',JSON.stringify(run));
 assert.equal(existsSync(f.file),false);
 const [res1,res2]=JSON.parse(readFileSync(join(f.root,run.stdout_path),'utf8'));
 assert.equal(res1.applied,true);
 assert.equal(res1.proposal_id,'PROP-0001');
 assert.equal(res1.revision,1);
 assert.equal(res2.applied,true);
 assert.equal(res2.proposal_id,'PROP-0002');
 assert.equal(res2.revision,2);
 const proposed=readFileSync(eventPath,'utf8').trim().split('\n').map(line=>JSON.parse(line)).filter(event=>event.type==='decision.proposed');
 assert.equal(proposed.length,2);
 assert.deepEqual(proposed[0].payload.proposal.payload,largePayload);
 assert.equal(proposed[0].payload.proposal.digest,fingerprint(largePayload));
 assert.deepEqual(proposed[1].payload.proposal.payload,largePayload2);
 assert.equal(proposed[1].payload.proposal.digest,fingerprint(largePayload2));
 const nodes=JSON.parse(snapshot(f)).nodes.filter(node=>node.attributes?.protocol==='gdd-bound-proposal/1');
 assert.deepEqual(nodes.map(n=>n.id),['PROP-0001','PROP-0002']);

 // Overwriting the same --proposal-file FILE path and re-proposing immediately persists both distinct revisions.
 const f2=fixture(false,false,false);
 const filePayload2={...f2.payload,rationale:`${f2.payload.rationale} revised via same path`};
 writeFileSync(join(f2.root,'.gdd','test-bin','codex'),`#!/usr/bin/env node
const fs=require('node:fs');
const {spawnSync}=require('node:child_process');
const args=[${JSON.stringify(controller)},'--workspace',${JSON.stringify(f2.root)},'--json','decide','propose','--goal',${JSON.stringify(f2.goal)},'--node',${JSON.stringify(f2.decision)},'--proposal-file',${JSON.stringify(f2.file)}];
const r1=spawnSync(process.execPath,args,{encoding:'utf8',maxBuffer:16*1024*1024});
fs.writeFileSync(${JSON.stringify(f2.file)},${JSON.stringify(JSON.stringify(filePayload2))});
const r2=spawnSync(process.execPath,args,{encoding:'utf8',maxBuffer:16*1024*1024});
process.stdout.write(JSON.stringify([JSON.parse(r1.stdout),JSON.parse(r2.stdout)]));
if(r1.status!==0||r2.status!==0)process.exitCode=r1.status||r2.status;
`);
 good(gdd(f2,['models','set','--role','planner','--rung','codex draft high','--approved-by','Fixture Person']));
 const run2=good(gdd(f2,['run','--goal',f2.goal,'--role','planner','--node',f2.decision]));
 assert.equal(run2.status,'succeeded',JSON.stringify(run2));
 const [fr1,fr2]=JSON.parse(readFileSync(join(f2.root,run2.stdout_path),'utf8'));
 assert.equal(fr1.applied,true);
 assert.equal(fr1.proposal_id,'PROP-0001');
 assert.equal(fr2.applied,true);
 assert.equal(fr2.proposal_id,'PROP-0002');
 const fileNodes=JSON.parse(snapshot(f2)).nodes.filter(node=>node.attributes?.protocol==='gdd-bound-proposal/1');
 assert.deepEqual(fileNodes.map(n=>n.id),['PROP-0001','PROP-0002']);

 // Decide propose help and help --all document --proposal-file FILE|- and - reads stdin.
 const cmdHelp=spawnSync(process.execPath,[controller,'decide','propose','--help'],{encoding:'utf8'});
 assert.equal(cmdHelp.status,0);
 assert.ok(cmdHelp.stdout.includes('--proposal-file FILE|-'),cmdHelp.stdout);
 assert.ok(cmdHelp.stdout.includes('- reads stdin'),cmdHelp.stdout);
 const allHelp=spawnSync(process.execPath,[controller,'help','--all'],{encoding:'utf8'});
 assert.equal(allHelp.status,0);
 assert.ok(allHelp.stdout.includes('--proposal-file FILE|-'),allHelp.stdout);
 assert.ok(allHelp.stdout.includes('- reads stdin'),allHelp.stdout);
});


// verifies: B-534cad04, B-25676e02
test("decide propose refuses the proposal given both inline and as a file, given neither, or inline content that is not JSON, writing nothing", () => {
 const f=fixture(false,false,false);
 const eventPath=join(f.root,'.gdd/goals',f.goal,'events.jsonl');
 const before=[snapshot(f),readFileSync(eventPath,'utf8')];
 const base=['decide','propose','--goal',f.goal,'--node',f.decision];
 for (const [args,code,message] of [
  [['--proposal',JSON.stringify(f.payload),'--proposal-file',f.file],'invalid_value',/not both/],
  [[],'missing_argument',/--proposal JSON/],
  [['--proposal','{not json'],'invalid_value',/--proposal must be readable JSON/],
  [['--proposal',JSON.stringify({...f.payload,selected:undefined,extra:true})],null,null],
 ]) {
  const result=gdd(f,[...base,...args]);
  assert.equal(result.ok,false,JSON.stringify(result));
  if (code) { assert.equal(result.code,code,JSON.stringify(result)); assert.match(result.message,message); }
  assert.deepEqual([snapshot(f),readFileSync(eventPath,'utf8')],before);
 }
 // Valid inline content reaches the same producer check a proposal file does.
 assert.equal(gdd(f,[...base,'--proposal',JSON.stringify(f.payload)]).code,'producer_unattributed');
 const withdraw=gdd(f,['decide','propose','--goal',f.goal,'--withdraw','PROP-0001','--proposal','{}']);
 assert.equal(withdraw.code,'invalid_value');assert.match(withdraw.message,/--withdraw takes no --proposal/);
});


// verifies: B-25676e02, B-a13b5c99
test("a claude planner run records a backtick-heavy UTF-8 >12 KB proposal via --proposal-base64 with no file written, and planner docs name it", () => {
 const f=fixture(false,false,false);
 unlinkSync(f.file);
 const backtickPayload={...f.payload,rationale:`Use \`--proposal-base64\` instead of $(cmd) & | ; ' " newlines:\n界😀é ${'x`y'.repeat(4500)}`};
 const backtickB64=Buffer.from(JSON.stringify(backtickPayload),'utf8').toString('base64');
 const payload2={...f.payload,rationale:`Second \`--proposal-base64\` revision 界😀 ${'z'.repeat(13000)}`};
 const b64_2=Buffer.from(JSON.stringify(payload2),'utf8').toString('base64');
 assert.ok(Buffer.byteLength(backtickB64,'utf8')>12288);
 const argvLog=join(f.root,'planner-b64-argv.json');
 writeFileSync(join(f.root,'.gdd','test-bin','claude'),`#!/usr/bin/env node
require('node:fs').writeFileSync(${JSON.stringify(argvLog)},JSON.stringify(process.argv.slice(2)));
const {spawnSync}=require('node:child_process');
const base=[${JSON.stringify(controller)},'--workspace',${JSON.stringify(f.root)},'--json','decide','propose','--goal',${JSON.stringify(f.goal)},'--node',${JSON.stringify(f.decision)}];
const r1=spawnSync(process.execPath,[...base,'--proposal-base64',${JSON.stringify(backtickB64)}],{encoding:'utf8',maxBuffer:16*1024*1024});
const r2=spawnSync(process.execPath,[...base,'--proposal-base64',${JSON.stringify(b64_2)}],{encoding:'utf8',maxBuffer:16*1024*1024});
if(r1.status!==0||r2.status!==0){process.stderr.write((r1.stderr||'')+(r1.stdout||'')+(r2.stderr||'')+(r2.stdout||''));process.exitCode=r1.status||r2.status;}
else{process.stdout.write(JSON.stringify([JSON.parse(r1.stdout),JSON.parse(r2.stdout)]));}
`);
 good(gdd(f,['models','set','--role','planner','--rung','claude plan high','--approved-by','Fixture Person']));
 const run=good(gdd(f,['run','--goal',f.goal,'--role','planner','--node',f.decision]));
 assert.equal(run.status,'succeeded',JSON.stringify(run));
 const argv=JSON.parse(readFileSync(argvLog,'utf8')).join(' ');
 assert.match(argv,/--allowedTools Read,Grep,Glob,Bash\(\.\/gdd:\*\)/);
 assert.match(argv,/--proposal-base64/);
 assert.equal(existsSync(f.file),false);
 const [res1,res2]=JSON.parse(readFileSync(join(f.root,run.stdout_path),'utf8'));
 assert.equal(res1.applied,true);
 assert.equal(res1.proposal_id,'PROP-0001');
 assert.equal(res2.applied,true);
 assert.equal(res2.proposal_id,'PROP-0002');
 const proposed=readFileSync(join(f.root,'.gdd/goals',f.goal,'events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line)).filter(event=>event.type==='decision.proposed');
 assert.equal(proposed.length,2);
 assert.deepEqual(proposed[0].payload.proposal.payload,backtickPayload);
 assert.equal(proposed[0].payload.proposal.digest,fingerprint(backtickPayload));
 assert.deepEqual(proposed[1].payload.proposal.payload,payload2);
 const cmdHelp=spawnSync(process.execPath,[controller,'decide','propose','--help'],{encoding:'utf8'});
 assert.equal(cmdHelp.status,0);
 assert.ok(cmdHelp.stdout.includes('--proposal-base64'),cmdHelp.stdout);
});


// verifies: B-25676e02
test("decide propose --proposal-base64 enforces strict base64, UTF-8, JSON, mutual exclusion and --withdraw checks without writes", () => {
 const f=fixture(false,false,false);
 const eventPath=join(f.root,'.gdd/goals',f.goal,'events.jsonl');
 const before=[snapshot(f),readFileSync(eventPath,'utf8')];
 const base=['decide','propose','--goal',f.goal,'--node',f.decision];
 const validB64=Buffer.from(JSON.stringify(f.payload),'utf8').toString('base64');
 const urlSafeB64=validB64.replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
 const badUtf8B64=Buffer.from([0xff,0xfe,0x80]).toString('base64');
 const badJsonB64=Buffer.from('{not json','utf8').toString('base64');
 const badSchemaB64=Buffer.from(JSON.stringify({...f.payload,extra:true}),'utf8').toString('base64');
 for (const args of [
  ['--proposal-base64',''],
  ['--proposal-base64'],
  ['--proposal-base64','   '],
  ['--proposal-base64','not!base64!'],
  ['--proposal-base64','e30'],
  ['--proposal-base64',urlSafeB64],
  ['--proposal-base64','e30=\n'],
  ['--proposal-base64','e31='],
  ['--proposal-base64',badUtf8B64],
  ['--proposal-base64',badJsonB64],
  ['--proposal-base64',badSchemaB64],
  ['--proposal',JSON.stringify(f.payload),'--proposal-base64',validB64],
  ['--proposal-file',f.file,'--proposal-base64',validB64],
  ['--proposal',JSON.stringify(f.payload),'--proposal-file',f.file,'--proposal-base64',validB64],
 ]) {
  const result=gdd(f,[...base,...args]);
  assert.equal(result.ok,false,`${args[0]} ${String(args[1]).slice(0,20)}: ${JSON.stringify(result)}`);
  assert.equal(result.code,'invalid_value',`${args.join(' ')}: ${JSON.stringify(result)}`);
  assert.deepEqual([snapshot(f),readFileSync(eventPath,'utf8')],before);
 }
 assert.equal(gdd(f,[...base,'--proposal-base64',validB64]).code,'producer_unattributed');
 const withdraw=gdd(f,['decide','propose','--goal',f.goal,'--withdraw','PROP-0001','--proposal-base64',validB64]);
 assert.equal(withdraw.code,'invalid_value');
 assert.match(withdraw.message,/--withdraw takes no --proposal-base64/);
});


// verifies: B-742c5e7e, B-a119f104, B-9eb0f797
test("proposal assess on a zero-exit empty-stdout gemini rung runs validate retry and halts with no_eligible_assessor", async () => {
 const { walkLadder }=await import('../lib/run.mjs');
 const walkDir=fixtureDir('gdd-walk-empty-gemini-');
 let validated=0;
 const walk=walkLadder({
  processRoot,
  workspace:walkDir,
  rungs:[{provider:'gemini',model:'gemini-4-neon-high',reasoning:'high',reachable:true,command:'agy'}],
  sandbox:'read-only',
  prompt:'assess',
  timeout:null,
  dir:join(walkDir,'run'),
  validate:()=>{ validated+=1; return {diagnostics:['No line of the 1 read ends in GDD_REPORT_BEGIN.']}; },
  launch:({stdoutPath,stderrPath})=>{ writeFileSync(stdoutPath,''); writeFileSync(stderrPath,''); return {status:0}; },
 });
 assert.equal(validated,2);
 assert.equal(walk.launched,2);
 assert.ok(walk.unreadable,'unreadable correction exhaustion recorded');

 const f=fixture(false);
 const agyAux=fixtureDir('gdd-prop-agy-');
 const agyBin=join(f.root,'.gdd','test-bin','agy');
 writeFileSync(agyBin,`#!/bin/sh\n${mockAgyBody(agyAux, { envPrefix: 'GDD_MOCK_AGY_EMPTY=1 ' })}\n`,{mode:0o755});
 good(gdd(f,['models','set','--role','advisor','--rung','gemini gemini-4-neon-high high','--approved-by','Fixture Person']));
 const assessed=gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]);
 assert.equal(assessed.ok,false,JSON.stringify(assessed));
 assert.equal(assessed.code,'no_eligible_assessor',JSON.stringify(assessed));
 assert.ok(assessed.event?.payload?.models_fingerprint,JSON.stringify(assessed));
 assert.deepEqual(assessed.event?.payload?.provenance?.tried?.map(t=>t.outcome),['unreadable report; corrected once','unreadable report after correction']);
});


// verifies: B-534cad04
test("a proposal carrying its producer run is not withdrawn", () => {
 const f=fixture(false);
 const before=readFileSync(join(f.root,'.gdd/goals',f.goal,'events.jsonl'),'utf8');
 const refused=gdd(f,['decide','propose','--goal',f.goal,'--withdraw',f.proposal]);
 assert.equal(refused.code,'proposal_attributed');
 assert.equal(refused.details.route,`./gdd proposal assess --goal ${f.goal} --proposal ${f.proposal}`);
 assert.equal(readFileSync(join(f.root,'.gdd/goals',f.goal,'events.jsonl'),'utf8'),before);
 assert.equal(good(gdd(f,['next','--goal',f.goal])).action,'assess_decision_proposal');
});


function proposalsCase2(status) {
 const f=fixture(false,false,false);
 const goalPath=join(f.root,'.gdd/goals',f.goal,'goal.json');
 const goal=JSON.parse(readFileSync(goalPath));goal.status=status;writeFileSync(goalPath,JSON.stringify(goal));
 good(gdd(f,['models','set','--role','planner','--rung','codex draft high','--approved-by','Fixture Person']));
 const selected=good(gdd(f,['next','--goal',f.goal]));
 assert.equal(selected.action,'correct_decision_proposal');
 good(gdd(f,selected.run.split(' ').slice(1)));
 const proposal=JSON.parse(snapshot(f)).nodes.find(node=>node.attributes.protocol==='gdd-bound-proposal/1');
 assert.ok(proposal,'Selected planner must record its decision proposal');
 f.proposal=proposal.id;
 const assessment=good(gdd(f,['next','--goal',f.goal]));
 assert.equal(assessment.action,'assess_decision_proposal');
 assert.equal(gdd(f,['run','--goal',f.goal,'--role','advisor','--node',f.decision]).code,'goal_immutable');
 const support=good(gdd(f,assessment.run.split(' ').slice(1)));
 assert.equal(good(gdd(f,['next','--goal',f.goal])).action,'resolve_decision');
 assert.equal(gdd(f,['run','--goal',f.goal,'--role','planner','--node',f.decision]).code,'goal_immutable');
 good(resolve(f,support.assessment));
 assert.equal(JSON.parse(snapshot(f)).nodes.find(node=>node.id===f.decision).status,'resolved');
 assert.equal(JSON.parse(readFileSync(goalPath)).status,status);
}


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3, B-79881a88
test("completed satisfied recovery executes proposal production, assessment and resolution", () => proposalsCase2("satisfied"));


// verifies: B-a119f104, B-c5b2d7dc, B-b3fdbbf3, B-79881a88
test("completed accepted recovery executes proposal production, assessment and resolution", () => proposalsCase2("accepted"));


async function proposalsCase3(mode) {
 const f=fixture(false);
 // Keep lock contention and fixture wait deadlines on an advancing wall clock.
 f.env.NODE_OPTIONS=process.env.NODE_OPTIONS || '';
 if(mode==='degradation') {
  const bin=join(f.root,'.gdd','test-bin');writeFileSync(join(bin,'codex'),readFileSync(join(bin,'claude')));
  good(gdd(f,['models','set','--role','advisor','--rung','codex draft high','--approved-by','Fixture Person']));
 }
 const gate=join(f.root,'.gdd','review-gate');
 const args=fixtureControllerArgs([controller,'--workspace',f.root,'--now',NOW,'--json','proposal','assess','--goal',f.goal,'--proposal',f.proposal]);
 const child=spawn(process.execPath,args,{env:{...process.env,...f.env,REVIEW_GATE:gate},stdio:['ignore','pipe','pipe']});
 let stdout='',stderr='';child.stdout.on('data',data=>stdout+=data);child.stderr.on('data',data=>stderr+=data);
 const exited=new Promise(resolve=>child.on('exit',resolve));
 const closed=new Promise(resolve=>child.on('close',resolve));
 try {
  const deadline=Date.now()+15000;
  while(!existsSync(gate)) {assert.ok(Date.now()<deadline,stdout+stderr);await setTimeout(10);}
  const lock=join(f.root,'.gdd/goals',f.goal,'.write.lock');
  assert.equal(existsSync(lock),false,'Parent must release writer ownership before reviewer runs');
  const events=readFileSync(join(f.root,'.gdd/goals',f.goal,'events.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  const started=events.findLast(event=>event.type==='proposal.assessment-started');
  assert.equal(started.payload.proposal_id,f.proposal);
  let concurrent=null;
  if(mode==='evidence') concurrent=good(gdd(f,['evidence','record','--goal',f.goal,'--subject','SC-0001','--kind','test','--verdict','pass','--summary','Concurrent delivery observation'])).event.payload.node_id;
  if(mode==='degradation') {
   const finding=JSON.parse(snapshot(f)).nodes.find(n=>n.id===started.payload.diversity_degradation);
   assert.equal(finding.attributes.proposal_diversity_degradation,f.proposal);
   concurrent=good(gdd(f,['finding','add', '--why', 'fixture finding whose blocking the test decides','--goal',f.goal,'--subject','SC-0001','--summary','Concurrent nonblocking risk','--classification','risk'])).event.payload.node_id;
   assert.notEqual(concurrent,finding.id);
  }
  const concurrentNode=concurrent && JSON.parse(snapshot(f)).nodes.find(n=>n.id===concurrent);
  if(mode==='interrupt')child.kill('SIGKILL');
  writeFileSync(gate+'.release','release');
  if(mode==='interrupt') {await exited;child.stdout.destroy();child.stderr.destroy();}
  await closed;
  assert.equal(existsSync(lock),false,'Interrupted dispatch leaves no parent writer lock');
  if(mode==='interrupt') {
   good(gdd(f,['evidence','record','--goal',f.goal,'--subject','SC-0001','--kind','test','--verdict','pass','--summary','Writer after interrupted dispatch']));
   assert.equal(readFileSync(join(f.root,'.gdd/goals',f.goal,'events.jsonl'),'utf8').includes('proposal.assessed'),false);
  } else {
   const result=JSON.parse(stdout);
   if(mode==='unchanged')assert.equal(good(result).result,'supported');
   else {
    assert.equal(result.code,'review_stale');assert.equal(result.assessment,null);
    assert.deepEqual(JSON.parse(snapshot(f)).nodes.find(n=>n.id===concurrent),concurrentNode);
    assert.equal(JSON.parse(snapshot(f)).nodes.some(n=>n.attributes.kind==='proposal_assessment'),false);
   }
  }
 } finally {
  writeFileSync(gate+'.release','release');
  if(child.exitCode===null && child.signalCode===null)child.kill('SIGKILL');
  await exited;child.stdout.destroy();child.stderr.destroy();await closed;
 }
}


// verifies: B-6bf0f408, B-c5b2d7dc
test("assessment releases committed writer ownership during synchronized review: unchanged", async () => proposalsCase3("unchanged"));


// verifies: B-6bf0f408, B-c5b2d7dc
test("assessment releases committed writer ownership during synchronized review: evidence", async () => proposalsCase3("evidence"));


// verifies: B-6bf0f408, B-c5b2d7dc
test("assessment releases committed writer ownership during synchronized review: degradation", async () => proposalsCase3("degradation"));


// verifies: B-6bf0f408, B-c5b2d7dc
test("assessment releases committed writer ownership during synchronized review: interrupt", async () => proposalsCase3("interrupt"));


/** One request and the matching complete positive report, so a test can vary only the framing around it. */
function framePair() {
 const judgment={verdict:'preserved',rationale:'Checked the delivery obligation against the live repository',evidence_refs:[]};
 const effect={verdict:'absent',rationale:'The selected action retains the existing boundaries',evidence_refs:[]};
 const identity={request_id:'request-one',goal_id:'GOAL-2026-10-frames',decision_id:'DEC-0001',proposal_id:'PROP-0001',
  proposal_revision:1,proposal_digest:'digest-one',reviewed_fingerprint:'fingerprint-one'};
 const effects={outcome_scope:effect,destructive_irreversible:effect,trust_regulated_data:effect,breaking:effect};
 return {request:{...identity,payload:{evidence_refs:[],amendment:[],effects}},
  report:{protocol:'gdd-proposal-assessment/1',...identity,complete:true,delivery:judgment,constraints:judgment,effects,amendments:[]}};
}

const FRAME_FORM=/A report frame is one line ending in GDD_REPORT_BEGIN, the JSON report, then a line holding only GDD_REPORT_END\.$/;


// verifies: B-742c5e7e
test('a report frame whose opening marker ends a line of narration is read exactly as a whole-line frame',()=>{
 const {request,report}=framePair();
 const quoted={...report,delivery:{...report.delivery,rationale:'Checked delivery, then wrote GDD_REPORT_BEGIN as the protocol asks'}};
 const body=JSON.stringify(quoted);
 const whole=`I return it between GDD_REPORT_BEGIN and GDD_REPORT_END markers.\nGDD_REPORT_BEGIN\n${body}\nGDD_REPORT_END\n`;
 const glued=`I return it between GDD_REPORT_BEGIN and GDD_REPORT_END markers.GDD_REPORT_BEGIN\n${body}\nGDD_REPORT_END`;
 assert.equal(readReportFrame(whole).body,body);
 assert.equal(readReportFrame(glued).body,body);
 const expected=validateProposalAssessment(processRoot,whole,request);
 assert.equal(expected.code,null,JSON.stringify(expected));
 assert.equal(expected.positive,true);
 assert.deepEqual(validateProposalAssessment(processRoot,glued,request),expected);
});


// verifies: B-742c5e7e
test('every report framing refusal names the line it rejected and the form expected',()=>{
 const {request,report}=framePair();
 const body=JSON.stringify(report);
 const cases=[
  ['no marker anywhere',`I assessed the proposal.\nIt preserves delivery.\n`,/^No line of the 3 read ends in GDD_REPORT_BEGIN\. /],
  ['the report glued after the marker',`GDD_REPORT_BEGIN ${body}\nGDD_REPORT_END\n`,/^Line 1 carries GDD_REPORT_BEGIN with more output after it on the same line\. /],
  ['two frames',`GDD_REPORT_BEGIN\n${body}\nGDD_REPORT_END\nAnd again.GDD_REPORT_BEGIN\n${body}\nGDD_REPORT_END\n`,/^Lines 1, 4 each end in GDD_REPORT_BEGIN, so no one frame is the report\. /],
  ['two closing markers',`GDD_REPORT_BEGIN\n${body}\nGDD_REPORT_END\nGDD_REPORT_END\n`,/^Lines 3, 4 each hold only GDD_REPORT_END, so no one frame is the report\. /],
  ['an unclosed frame',`Narration.GDD_REPORT_BEGIN\n${body}\n`,/^The frame opened on line 1 is never closed\. /],
  ['a reversed frame',`GDD_REPORT_END\n${body}\nAnd here it is.GDD_REPORT_BEGIN\n`,/^GDD_REPORT_END on line 1 comes before the GDD_REPORT_BEGIN on line 3\. /],
 ];
 for (const [name,stdout,named] of cases) {
  assert.deepEqual(readReportFrame(stdout).body,null,name);
  const result=validateProposalAssessment(processRoot,stdout,request);
  assert.equal(result.code,'assessment_invalid',name);
  assert.equal(result.report,null,name);
  assert.equal(result.diagnostics.length,1,name);
  assert.match(result.diagnostics[0],named,name);
  assert.match(result.diagnostics[0],FRAME_FORM,name);
 }
});


// verifies: B-f4c57de0
test('a payload recorded under validator identity /1 re-derives through the whole-line frame that judged it',()=>{
 const {request,report}=framePair();
 const body=JSON.stringify(report);
 const glued=`I return it between the markers.GDD_REPORT_BEGIN\n${body}\nGDD_REPORT_END\n`;
 const whole=`GDD_REPORT_BEGIN\n${body}\nGDD_REPORT_END\n`;
 assert.equal(PROPOSAL_ASSESSMENT_VALIDATOR,'gdd-proposal-assessment-validator/2');
 const one=PROPOSAL_ASSESSMENT_VALIDATORS.get('gdd-proposal-assessment-validator/1');
 const two=PROPOSAL_ASSESSMENT_VALIDATORS.get(PROPOSAL_ASSESSMENT_VALIDATOR);
 assert.equal(typeof one,'function');
 assert.equal(two,validateProposalAssessment);
 // /1 read a frame whose markers each owned their whole line, so the glued frame is no frame at all to it.
 assert.equal(readWholeLineReportFrame(glued).body,null);
 assert.deepEqual(readWholeLineReportFrame(glued).diagnostics,['Expected one whole-line report frame']);
 assert.equal(readWholeLineReportFrame(whole).body.trim(),body);
 const judgedByOne=one(processRoot,glued,request);
 assert.equal(judgedByOne.code,'assessment_invalid',JSON.stringify(judgedByOne));
 assert.equal(judgedByOne.report,null);
 // /2 reads an opening marker that only ends its line, so the same stdout is a complete report to it.
 const judgedByTwo=two(processRoot,glued,request);
 assert.equal(judgedByTwo.code,null,JSON.stringify(judgedByTwo));
 assert.equal(judgedByTwo.positive,true);
 // On the framing both identities accept, they agree, so an older payload re-derives unchanged.
 assert.deepEqual(one(processRoot,whole,request),two(processRoot,whole,request));
});


// verifies: B-742c5e7e, B-c5b2d7dc
test('proposal assess mints support from an advisor whose narration runs into the opening marker',()=>{
 const f=fixture();
 const supported=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:'glued'}));
 assert.ok(supported.assessment);
 assert.equal(good(resolve(f,supported.assessment)).resolution.by,'agent');
});


// verifies: B-c5b2d7dc, B-5b9c7ead
test('a changed request file refuses assessment without minting support, and the advisor is not asked to verify its fingerprint',()=>{
 const f=fixture();const before=snapshot(f);
 const promptOut=join(f.root,'.gdd','assess-prompt.txt');
 const result=gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:'changed-request-file',PROMPT_OUT:promptOut});
 assert.equal(result.ok,false);assert.equal(result.code,'assessment_mismatch');
 const prompt=readFileSync(promptOut,'utf8');
 assert.doesNotMatch(prompt,/verify that fingerprint|canonical JSON|SHA-256|request_fingerprint/i);
 assert.equal(snapshot(f),before);
});


// verifies: B-da0626f8
test('the proposal assess prompt carries the report skeleton with the request identity and round',()=>{
 const f=fixture();
 const promptOut=join(f.root,'.gdd','assess-skeleton-prompt.txt');
 good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{PROMPT_OUT:promptOut}));
 const prompt=readFileSync(promptOut,'utf8');
 const line=prompt.split('Report skeleton (')[1]?.split('\n')[1];
 assert.ok(line,prompt);
 const {closed,report}=JSON.parse(line);
 assert.equal(closed.round,1);
 assert.equal(report.proposal_id,f.proposal);
 assert.equal(report.decision_id,f.decision);
});


// verifies: B-c5b2d7dc, B-534cad04
test('oversized proposal assessment transports the complete immutable request and retains full binding',()=>{
 const f=fixture(true,false,false,NOW,true);
 const evidence=good(gdd(f,['evidence','record','--goal',f.goal,'--subject','SC-0001','--kind','test','--verdict','pass','--summary','Delivery regression evidence remains available'])).event.payload.node_id;
 f.payload.evidence_refs=[evidence];
 f.payload.coverage_before.delivered_behavior='Complete delivery data '.repeat(18000)+'END OF DELIVERY';
 f.payload.coverage_after={...f.payload.coverage_before,remaining_checks:['Regression check','Last mandatory check']};
 writeFileSync(f.file,JSON.stringify(f.payload));
 good(gdd(f,['run','--goal',f.goal,'--role','coder']));
 f.proposal=JSON.parse(snapshot(f)).nodes.find(n=>n.attributes.protocol==='gdd-bound-proposal/1').id;
 const result=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
 assert.equal(result.result,'supported');
 const runs=join(f.root,'.gdd/runs',f.goal);
 const dir=join(runs,readdirSync(runs).find(name=>name.startsWith('proposal-')));
 const file=join(dir,'request.json');
 const request=JSON.parse(readFileSync(file,'utf8'));
 const record=result.event.payload.request;
 assert.ok(JSON.stringify(request).length>674955);
 assert.equal(record.record_form,'fingerprinted');
 assert.equal(record.request_fingerprint,fingerprint(request));
 assert.deepEqual(record.payload,f.payload);
 assert.deepEqual(request.payload,f.payload);
 assert.equal(request.evidence[0].id,evidence);
 assert.deepEqual(request.goal.outcomes,f.payload.outcome_ids);
 assert.equal(request.goal.success[0].statement,'Old delivery check');
 assert.equal(request.goal.constraints[0].statement,'Delivery cannot disappear');
 assert.equal(statSync(file).mode&0o222,0);
 const report=result.event.payload.report;
 for(const key of ['request_id','goal_id','decision_id','proposal_id','proposal_revision','proposal_digest','reviewed_fingerprint'])assert.equal(report[key],request[key]);
 assert.equal(report.amendments[0].after,f.payload.amendment[0].after);
 assert.equal(result.event.payload.provenance.reviewer.rung.provider,'claude');
 const bytes=readFileSync(file,'utf8');
 assert.equal(good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal])).applied,false);
 assert.equal(readFileSync(file,'utf8'),bytes);
 good(resolve(f,result.assessment));
 good(gdd(f,['goal','amend','--goal',f.goal,'--decision',f.decision,'--proposal',f.proposal]));
 const goal=JSON.parse(readFileSync(join(f.root,'.gdd/goals',f.goal,'goal.json')));
 assert.equal(goal.success[0].statement,'Precise delivery check');
 assert.deepEqual(goal.constraints,request.goal.constraints);
});


// verifies: B-c5b2d7dc
test('oversized focused correction retains the complete original request and report in separate immutable files',()=>{
 const f=fixture(true,false,false);
 f.payload.coverage_before.delivered_behavior='Full original coverage '.repeat(18000)+'LAST ORIGINAL CHECK';
 writeFileSync(f.file,JSON.stringify(f.payload));
 good(gdd(f,['run','--goal',f.goal,'--role','coder']));
 f.proposal=JSON.parse(snapshot(f)).nodes.find(n=>n.attributes.protocol==='gdd-bound-proposal/1').id;
 const args=['proposal','assess','--goal',f.goal,'--proposal',f.proposal];
 const runs=join(f.root,'.gdd/runs',f.goal);const before=readdirSync(runs);
 good(gdd(f,[...args,'--dry-run']));assert.deepEqual(readdirSync(runs),before);
 const incomplete=gdd(f,args,{REPORT_MODE:'incomplete'});
 assert.equal(incomplete.code,'assessment_incomplete');
 const corrected=good(gdd(f,args));
 const previous=incomplete.event.payload;const current=corrected.event.payload;
 assert.ok(JSON.stringify(current.request).length>674955);
 assert.deepEqual(current.request.correction.request,previous.request);
 assert.equal(current.request.correction.request.record_form,'fingerprinted');
 assert.equal(current.request.correction.request.catalog,undefined);
 assert.equal(current.request.correction.stdout,previous.stdout);
 assert.equal(current.request.correction.stdout_fingerprint,previous.stdout_fingerprint);
 assert.deepEqual(current.request.correction.report,previous.report);
 assert.deepEqual(current.request.correction.diagnostics,previous.diagnostics);
 assert.equal(current.report.correction.request_id,previous.request.request_id);
 const requests=readdirSync(runs).filter(name=>name.startsWith('proposal-')).map(name=>{
  const file=join(runs,name,'request.json');assert.equal(statSync(file).mode&0o222,0);
  return JSON.parse(readFileSync(file,'utf8'));
 });
 assert.equal(requests.length,2);
 for(const record of [previous.request,current.request]){
  const request=requests.find(row=>row.request_id===record.request_id);
  assert.equal(record.request_fingerprint,fingerprint(request));
  assert.equal(record.catalog_fingerprint,fingerprint(request.catalog));
 }
});


// verifies: B-6dcf1078, B-34b30cc0
test('assessment event records fingerprints of the request parts, not a catalog copy, and stays under 20 KB',()=>{
 const f=fixture(true,false,false);
 largeCatalog(f);
 good(gdd(f,['run','--goal',f.goal,'--role','coder']));
 f.proposal=JSON.parse(snapshot(f)).nodes.find(n=>n.attributes.protocol==='gdd-bound-proposal/1').id;
 const result=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal]));
 const record=result.event.payload.request;
 const runs=join(f.root,'.gdd/runs',f.goal);
 const request=JSON.parse(readFileSync(join(runs,readdirSync(runs).find(name=>name.startsWith('proposal-')),'request.json'),'utf8'));
 const parts=['catalog','outcomes','goal','decision','evidence'];
 for(const key of parts)assert.equal(Object.hasOwn(record,key),false,key);
 assert.equal(record.record_form,'fingerprinted');
 assert.equal(record.request_fingerprint,fingerprint(request));
 for(const key of parts)assert.equal(record[key+'_fingerprint'],fingerprint(request[key]),key);
 for(const key of ['protocol','request_id','goal_id','decision_id','proposal_id','proposal_revision','proposal_digest','reviewed_fingerprint','payload','planned_break_authorization','producer','diversity_degradation','correction'])assert.deepEqual(record[key],request[key],key);
 assert.ok(JSON.stringify(request.catalog).length>100000,'the large fixture catalog is loaded: '+JSON.stringify(request.catalog).length);
 assert.ok(JSON.stringify(result.event).length<20000,String(JSON.stringify(result.event).length));
 const stored=readFileSync(join(f.root,'.gdd/goals',f.goal,'events.jsonl'),'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line)).find(event=>event.type==='proposal.assessed');
 assert.deepEqual(stored.payload.request,record);
});


// verifies: B-b3fdbbf3, B-9af66546
// Regression from /tmp/work0006-legacy-authority.mjs.
test('a legacy autonomous grant cannot change promises with or without an agreed session',()=>{
 const f=fixture(false,true,false);
 const claims=['--chose','Remove mandatory protection','--rejected','Keep protection|More work','--autonomous-reason','Makes delivery easier'];
 const operations=[['--retire-constraint','CON-0001'],['--retire-success','SC-0001'],['--amend-constraint','CON-0001=Protection optional'],['--amend-success','SC-0001=Delivery optional'],['--success','New check'],['--constraint','New protection'],['--clear-input-forms'],['--withdraw-resolves','anything'],['--withdraw-retires','anything'],['--preserves','anything'],['--retires','anything']];
 for(const live of [false,true]) {
  if(live) good(gdd(f,['session','start','--goal',f.goal,'--approved-by','Fixture Person']));
  const prior=snapshot(f);const history=readFileSync(join(f.root,'.gdd/goals',f.goal,'events.jsonl'),'utf8');
  for(const op of operations) assert.equal(gdd(f,['goal','amend','--goal',f.goal,...op,...claims]).code,'assessment_required');
  assert.equal(snapshot(f),prior);assert.equal(readFileSync(join(f.root,'.gdd/goals',f.goal,'events.jsonl'),'utf8'),history);
 }
 const amended=good(gdd(f,['goal','amend','--goal',f.goal,'--success','A person authorized another check','--approved-by','Fixture Person']));
 assert.equal(amended.event.payload.approved_by,'Fixture Person');assert.equal(amended.event.payload.decision,undefined);
});


// verifies: B-a119f104, B-c5b2d7dc
test('incomplete support selects correction and dispatches an independent assessment without a human answer',()=>{
 const f=fixture(false);const args=['proposal','assess','--goal',f.goal,'--proposal',f.proposal];
 assert.equal(gdd(f,args,{REPORT_MODE:'missing'}).code,'assessment_incomplete');
 assert.equal(good(gdd(f,['next','--goal',f.goal])).human_authorization_required,false);
 const corrected=good(gdd(f,args));assert.equal(corrected.result,'supported');good(resolve(f,corrected.assessment));
});


// verifies: B-a119f104, B-08aedf05, B-c5b2d7dc
test('a retained stop permits authenticated focused report correction but no fresh review or fabricated correction',()=>{
 const f=fixture(false);const reviewer=join(f.root,'.gdd/test-bin/report.mjs');
 writeFileSync(reviewer, 'import fs from "node:fs"; const text=fs.readFileSync(process.argv[2],"utf8").split("\\n"); const r=JSON.parse(text[text.indexOf("Report request:")+1]);'+
  'const evidence={kind:"command",reference:"fixture",input_origin:"Normal input",expected:"Delivery",observed:"Delivery"};'+
  'const report={protocol:r.protocol,phase:r.phase,request_id:r.request_id,subject_id:r.subject_id,corrects:r.corrects,complete:process.env.PARTIAL!=="1",coverage:r.check_ids.map(check_id=>({check_id,result:"met",finding_refs:[],rationale:"Checked delivery",evidence:[evidence]})),findings:[],assessments:[],proposed_verdict:null}; console.log("GDD_REPORT_BEGIN\\n"+JSON.stringify(report)+"\\nGDD_REPORT_END");');
 good(gdd(f,['certify','configure','--reviewer','fixture','--invoke',`"${process.execPath.replace(/\\/g,'/')}" "${reviewer.replace(/\\/g,'/')}" {brief}`,'--approved-by','Fixture Person']));
 const clockPath=join(f.root,'clock.mjs');if(existsSync(clockPath)){const clockText=readFileSync(clockPath,'utf8');if(!clockText.startsWith('// governs:'))writeFileSync(clockPath,`// governs: none\n${clockText}`);}
 for(const file of ['clock.mjs','gdd','gdd.cmd']) if(existsSync(join(f.root,file))) spawnSync('git',['-C',f.root,'add','--',file],{encoding:'utf8'});
 assert.equal(spawnSync('git',['-C',f.root,'-c','user.email=t@t','-c','user.name=t','commit','-qm','fixture'],{encoding:'utf8'}).status,0);
 good(gdd(f,['behavior','capture','--goal',f.goal,'--statement','Fixture shortcut is committed for certification.','--applies-to','gdd','--file-grain','gdd|GDD repository shortcut']));
 const partial=gdd(f,['certify','run','--goal',f.goal],{PARTIAL:'1'});assert.equal(partial.code,'certification_report_incomplete');
 assert.equal(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:'effect:breaking'}).code,'human_decision_required');
 assert.equal(gdd(f,['certify','run','--goal',f.goal]).code,'human_decision_required');
 assert.equal(gdd(f,['certify','run','--goal',f.goal,'--correct-report','invented']).code,'no_such_report');
 const corrected=good(gdd(f,['certify','run','--goal',f.goal,'--correct-report',partial.details.transcript_fingerprint]));
 assert.equal(corrected.phase,'review');assert.equal(JSON.parse(snapshot(f)).nodes.find(node=>node.id===f.decision).status,'pending');
});


// verifies: B-da39e2e2, B-ae66fe4b
test('authenticated retained stops start at assessment and end on human answer or supported reassessment',()=>{
 const at=seconds=>new Date(Date.parse(NOW)+seconds*1000).toISOString();
 for(const consequence of ['outcome_scope','destructive_irreversible','trust_regulated_data','breaking']) {
  const f=fixture(false);
  const assessment=gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:'effect:'+consequence},at(10));
  assert.equal(assessment.code,'human_decision_required');
  const status=good(gdd(f,['session','status','--session','SESSION-'],{},at(70)));
  assert.equal(status.human_wait_ms,60_000);assert.equal(status.elapsed_working_ms,10_000);
  assert.equal(status.remaining_ms,status.interval_ms-10_000);
  assert.equal(good(gdd(f,['next','--goal',f.goal],{},at(70))).human_authorization_required,true);
  good(gdd(f,['decide','answer','--goal',f.goal,'--node',f.decision,'--choice','Better check','--rationale','Human selected the check','--approved-by','Fixture human'],{},at(80)));
  const answered=good(gdd(f,['session','status','--session','SESSION-'],{},at(90)));
  assert.equal(answered.human_wait_ms,70_000);assert.equal(answered.elapsed_working_ms,20_000);
  assert.equal(Date.parse(answered.started_at),Date.parse(NOW));assert.equal(answered.remaining_ms,answered.interval_ms-20_000);
 }
 for(const mode of ['positive','incomplete','negative','extra','effect']) {
  const f=fixture(false);
  assert.equal(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:'effect'},at(10)).code,'human_decision_required');
  writeFileSync(join(f.root,'src.mjs'),'// revised evidence for reassessment');
  const supported=gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:mode},at(40));
  if(mode==='positive')good(resolve(f,good(supported).assessment,[],at(50)));
  const status=good(gdd(f,['session','status','--session','SESSION-'],{},at(60)));
  const wait=mode==='effect'?50_000:30_000;
  assert.equal(status.human_wait_ms,wait,mode);assert.equal(status.elapsed_working_ms,60_000-wait,mode);
  if(mode==='incomplete') {
   const corrected=good(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{},at(70)));
   good(resolve(f,corrected.assessment,[],at(80)));
   assert.equal(good(gdd(f,['session','status','--session','SESSION-'],{},at(90))).human_wait_ms,30_000);
  }
 }
});


// verifies: B-da39e2e2, B-b65aa9ac, B-ae66fe4b
test('all retained assessment waits begin at reviewer completion and preserve an overrun after the human answer',()=>{
 const at=ms=>new Date(Date.parse(NOW)+ms).toISOString();
 for(const consequence of ['outcome_scope','destructive_irreversible','trust_regulated_data','breaking']) {
  const f=fixture(false,false,false);
  const session=good(gdd(f,['session','start','--goal',f.goal,'--interval-seconds','61','--approved-by','Fixture human'])).session.session_id;
  good(gdd(f,['run','--goal',f.goal,'--role','coder']));
  f.proposal=JSON.parse(snapshot(f)).nodes.find(node=>node.attributes.protocol==='gdd-bound-proposal/1').id;
  const clock=join(f.root,'.gdd/review-clock');writeFileSync(clock,at(60_000));
  const preload=join(f.root,'clock.mjs');
  writeFileSync(preload,`import {readFileSync} from 'node:fs';Date.now=()=>Date.parse(readFileSync(${JSON.stringify(clock)},'utf8'));`);
  const reviewer=join(f.root,'.gdd/test-bin/claude');
  writeFileSync(reviewer,readFileSync(reviewer,'utf8').replace("console.log('GDD_REPORT_BEGIN",`require('node:fs').writeFileSync(${JSON.stringify(clock)},${JSON.stringify(at(62_250))});\nconsole.log('GDD_REPORT_BEGIN`));
  const assessed=gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:'effect:'+consequence},at(60_000));
  assert.equal(assessed.code,'human_decision_required',JSON.stringify(assessed));
  assert.equal(assessed.event.timestamp,at(62_250),consequence);
  const status=good(gdd(f,['session','status','--session',session],{},at(65_000)));
  assert.equal(status.human_wait_ms,2_750,consequence);
  assert.equal(status.elapsed_working_ms,62_250,consequence);
  assert.equal(status.remaining_ms,0,consequence);assert.equal(status.checkpoint_due,true,consequence);
  const history=readFileSync(join(f.root,'.gdd/goals',f.goal,'events.jsonl'),'utf8');
  assert.equal(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{},at(65_000)).applied,false);
  assert.equal(readFileSync(join(f.root,'.gdd/goals',f.goal,'events.jsonl'),'utf8'),history);
  good(gdd(f,['decide','answer','--goal',f.goal,'--node',f.decision,'--choice','Better check','--rationale','Human selected the check','--approved-by','Fixture human'],{},at(66_000)));
  const answered=good(gdd(f,['session','status','--session',session],{},at(66_000)));
  assert.equal(answered.human_wait_ms,3_750,consequence);
  assert.equal(answered.elapsed_working_ms,62_250,consequence);
  assert.equal(answered.checkpoint_due,true,consequence);
  assert.equal(good(gdd(f,['next','--goal',f.goal],{},at(66_000))).action,'checkpoint_report',consequence);
  assert.equal(gdd(f,['run','--goal',f.goal,'--role','coder'],{},at(66_000)).code,'checkpoint_due',consequence);
 }
});


// verifies: B-da39e2e2
test('retained assessments overlap legacy waits once and malformed assessment boundaries remain unknown',()=>{
 const f=fixture(false);
 const at=seconds=>new Date(Date.parse(NOW)+seconds*1000).toISOString();
 assert.equal(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:'effect'},at(10)).code,'human_decision_required');
 const second=good(gdd(f,['decide','request','--goal',f.goal,'--question','Person-routed human choice','--trigger','destructive_or_irreversible_effect','--option','Keep','--option','Change'],{},at(20))).event.payload.node_id;
 good(gdd(f,['decide','answer','--goal',f.goal,'--node',f.decision,'--choice','Better check','--rationale','Human selected the check','--approved-by','Fixture human'],{},at(30)));
 good(gdd(f,['decide','answer','--goal',f.goal,'--node',second,'--choice','Keep','--rationale','Keep legacy choice','--approved-by','Fixture human'],{},at(40)));
 const status=good(gdd(f,['session','status','--session','SESSION-'],{},at(60)));
 assert.equal(status.human_wait_ms,30_000);assert.equal(status.elapsed_working_ms,30_000);
 const path=join(f.root,'.gdd/goals',f.goal,'events.jsonl');const original=readFileSync(path,'utf8');
 for(const mutate of [p=>p.retained=['unknown_consequence'],p=>p.code='unknown_disposition',p=>p.stdout_fingerprint='wrong',p=>p.request.decision_id='DEC-9999',p=>p.provenance.reviewer.run_id=p.provenance.producer.run_id,p=>delete p.request]) {
  const events=original.trim().split('\n').map(JSON.parse);mutate(events.find(event=>event.type==='proposal.assessed').payload);
  writeFileSync(path,events.map(JSON.stringify).join('\n')+'\n');
  const unknown=good(gdd(f,['session','status','--session','SESSION-'],{},at(60)));
  assert.equal(unknown.timing,'unknown');assert.equal(unknown.human_wait_ms,null);assert.equal(unknown.remaining_ms,null);
 }
 writeFileSync(path,original);
});


// verifies: B-da39e2e2
test('a recorded assessment names its validator and is re-derived by that validator, not the working tree',()=>{
 const f=fixture(false);
 assert.equal(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:'effect'}).code,'human_decision_required');
 const path=join(f.root,'.gdd/goals',f.goal,'events.jsonl');const original=readFileSync(path,'utf8');
 const rewrite=mutate=>{const events=original.trim().split('\n').map(JSON.parse);mutate(events.find(event=>event.type==='proposal.assessed').payload);writeFileSync(path,events.map(JSON.stringify).join('\n')+'\n');};
 const recorded=original.trim().split('\n').map(JSON.parse).find(event=>event.type==='proposal.assessed').payload;
 assert.equal(recorded.validator,PROPOSAL_ASSESSMENT_VALIDATOR);
 const baseline=waitsOf(f);
 // An earlier validator judged this stdout differently from the working tree's: the recorded identity decides.
 const older='gdd-proposal-assessment-validator/older';
 PROPOSAL_ASSESSMENT_VALIDATORS.set(older,(root,stdout,request,previous)=>({...validateProposalAssessment(root,stdout,request,previous),code:'human_decision_required',positive:false,retained:recorded.retained}));
 try {
  const changed='GDD_REPORT_BEGIN\n{}\nGDD_REPORT_END\n';
  rewrite(p=>{p.validator=older;p.stdout=changed;p.stdout_fingerprint=fingerprint(changed);});
  assert.throws(()=>waitsOf(f),{code:'session_time_unknown'});
  PROPOSAL_ASSESSMENT_VALIDATORS.set(older,(root,stdout,request)=>({code:recorded.code,positive:recorded.positive,retained:recorded.retained,report:recorded.report}));
  assert.deepEqual(waitsOf(f),baseline);
 } finally { PROPOSAL_ASSESSMENT_VALIDATORS.delete(older); }
 // An identity this controller does not know is unreadable, never inferred.
 for(const validator of ['gdd-proposal-assessment-validator/unknown',null,7]){rewrite(p=>{p.validator=validator;});assert.throws(()=>waitsOf(f),{code:'session_time_unknown'});}
 writeFileSync(path,original);
});


// verifies: B-da39e2e2
test('a payload recorded before validator identities existed is admitted under the compatibility rule',()=>{
 const f=fixture(false);
 assert.equal(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:'effect'}).code,'human_decision_required');
 const path=join(f.root,'.gdd/goals',f.goal,'events.jsonl');const original=readFileSync(path,'utf8');
 const baseline=waitsOf(f);
 const rewrite=mutate=>{const events=original.trim().split('\n').map(JSON.parse);mutate(events.find(event=>event.type==='proposal.assessed').payload);writeFileSync(path,events.map(JSON.stringify).join('\n')+'\n');};
 // The working tree's validator no longer reproduces this old stdout; with no identity the recorded disposition stands.
 const drifted='no report frame here';
 rewrite(p=>{delete p.validator;p.stdout=drifted;p.stdout_fingerprint=fingerprint(drifted);});
 assert.deepEqual(waitsOf(f),baseline);
 // The same drift on a payload that names its validator is refused.
 rewrite(p=>{p.stdout=drifted;p.stdout_fingerprint=fingerprint(drifted);});
 assert.throws(()=>waitsOf(f),{code:'session_time_unknown'});
 // The compatibility rule admits a closed disposition only; authentication and shape still hold.
 for(const mutate of [p=>p.positive='yes',p=>p.retained='none',p=>p.retained=[1],p=>p.code=5,p=>p.stdout_fingerprint='wrong',p=>p.request.decision_id='DEC-9999',p=>delete p.provenance.reviewer,p=>p.retained=[],p=>p.positive=true,p=>{p.code='assessment_rejected';p.retained=[];p.positive=true;},p=>p.code='assessment_rejected',p=>p.retained=['not_an_effect']]){rewrite(p=>{delete p.validator;mutate(p);});assert.throws(()=>waitsOf(f),{code:'session_time_unknown'});}
 // The writer records review_stale with positive false when the basis changed during review: it keeps retained and may have no reviewer. Both were admitted before identities and open no wait.
 for(const mutate of [p=>{p.code='review_stale';p.positive=false;},p=>{p.code='review_stale';p.positive=false;p.retained=[];delete p.provenance.reviewer;}]){rewrite(p=>{delete p.validator;mutate(p);});assert.deepEqual(waitsOf(f),[]);}
 // review_stale is still a closed disposition: positive stays false and retained entries stay known effects.
 for(const mutate of [p=>{p.code='review_stale';p.positive=true;},p=>{p.code='review_stale';p.positive=false;p.retained=['not_an_effect'];},p=>{p.code='review_stale';p.positive=false;p.retained=[1];}]){rewrite(p=>{delete p.validator;mutate(p);});assert.throws(()=>waitsOf(f),{code:'session_time_unknown'});}
 writeFileSync(path,original);
});


// verifies: B-da39e2e2
test('two emitted retained assessment waits form one union through their independent answer boundaries',()=>{
 const f=fixture(false);const at=seconds=>new Date(Date.parse(NOW)+seconds*1000).toISOString();
 const second=good(gdd(f,['decide','request','--goal',f.goal,'--question','Second selected consequence','--trigger','material_intent_change','--option','Better check','--option','Keep old check'])).event.payload.node_id;
 const coder=join(f.root,'.gdd/test-bin/codex');writeFileSync(coder,readFileSync(coder,'utf8').replaceAll(f.decision,second));
 good(gdd(f,['run','--goal',f.goal,'--role','coder']));
 const proposal=JSON.parse(snapshot(f)).nodes.filter(node=>node.attributes.protocol==='gdd-bound-proposal/1').at(-1).id;
 assert.equal(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',f.proposal],{REPORT_MODE:'effect'},at(10)).code,'human_decision_required');
 assert.equal(gdd(f,['proposal','assess','--goal',f.goal,'--proposal',proposal],{REPORT_MODE:'effect:breaking'},at(20)).code,'human_decision_required');
 for(const [decision,seconds] of [[f.decision,30],[second,40]])good(gdd(f,['decide','answer','--goal',f.goal,'--node',decision,'--choice','Better check','--rationale','Human selected the check','--approved-by','Fixture human'],{},at(seconds)));
 const status=good(gdd(f,['session','status','--session','SESSION-'],{},at(60)));
 assert.equal(status.human_wait_ms,30_000);assert.equal(status.elapsed_working_ms,30_000);
});


function proposalsCase13(command) {
  const f=scopedFixture(command),before=snapshot(f);
  assert.equal(gdd(f,[...f.args.slice(0,-1),'Different payload']).code,'assessment_mismatch');
  good(gdd(f,[...f.args,'--dry-run']));assert.equal(snapshot(f),before);
  const args=[...f.args,'--operation-id','scoped-application'];good(gdd(f,args));const applied=snapshot(f);
  assert.equal(good(gdd(f,args,{},'2026-10-08T12:02:00Z')).replayed,true);assert.equal(snapshot(f),applied);
  assert.equal(gdd(f,[...f.args,'--operation-id','another-application'],{},'2026-10-08T12:00:20Z').code,'assessment_consumed');
  if(command==='behavior remove'){
   const record=JSON.parse(readFileSync(join(f.root,'.gdd/behaviors',f.subject+'.json')));
   assert.equal(record.retired.decision.proposal_id,f.proposal);assert.equal(record.retired.proposal_action.goal_id,f.goal);assert.equal(record.retired.approved_by,undefined);
   assert.deepEqual(validateAgainst(processRoot,'behavior.schema.json',record),[]);
   for(const mutate of [r=>r.retired.extra='unknown',r=>r.retired.decision.extra='unknown',r=>r.retired.proposal_action.command='invented',r=>r.retired.proposal_action.payload.extra='unknown',r=>delete r.retired.proposal_action,r=>r.retired.approved_by='invented human',r=>r.retired.decision.authorized_by_grant='AUT-0001']){
    const invalid=structuredClone(record);mutate(invalid);assert.ok(validateAgainst(processRoot,'behavior.schema.json',invalid).length);
   }
   const historical=structuredClone(record);delete historical.retired.proposal_action;historical.retired.decision={by:'agent',actor:'historic actor',authorized_by_grant:'AUT-0001',goal_id:f.goal,action:'retire',chose:'retire',rejected:[{option:'keep',why:'replaced'}],reason:'already replaced',at:NOW};
   assert.deepEqual(validateAgainst(processRoot,'behavior.schema.json',historical),[]);
   const brief=spawnSync(process.execPath,fixtureControllerArgs([controller,'--workspace',f.root,'certify','brief','--goal',f.goal]),{encoding:'utf8',env:{...process.env,...f.env}}).stdout;assert.ok(brief.includes(f.proposal));assert.ok(!brief.includes('under undefined'));
  }
 }


function proposalsCase14(command) {
  const f=scopedFixture(command),before=snapshot(f),now='2026-10-08T12:02:00Z',sessionBefore=sessionBytes(f);
  for(const extra of [[],['--dry-run']])assert.equal(gdd(f,[...f.args,...extra],{},now).code,'checkpoint_due');assert.equal(snapshot(f),before);assert.equal(sessionBytes(f),sessionBefore);
  good(gdd(f,['session','report','--session','SESSION-'],{},now));const waitingBytes=sessionBytes(f);
  for(const extra of [[],['--dry-run']])assert.equal(gdd(f,[...f.args,...extra],{},now).code,'checkpoint_waiting');assert.equal(snapshot(f),before);assert.equal(sessionBytes(f),waitingBytes);
 }


function proposalsCase15(command) {
  const f=scopedFixture(command),before=snapshot(f);const dir=join(f.root,'.gdd/sessions');
  const id=good(gdd(f,['session','status','--session','SESSION-'])).session_id;
  const path=join(dir,id,'session.json'),original=readFileSync(path,'utf8');let record=JSON.parse(original);
  record.active_action={id:'ACTION-fixture',goal_id:f.goal,started_at:record.recorded_at,owner_pid:process.pid,command:'run',role:'coder',subject:'WORK-fixture',delegated:false};
  writeFileSync(path,JSON.stringify(record));
  const stream=join(dir,'events.jsonl'),history=readFileSync(stream,'utf8'),rows=history.trim().split('\n').map(JSON.parse),{id:_discard,...lastBody}=rows.at(-1);
  const body={...lastBody,type:'session.updated',operation_id:'fixture-active',payload:{intent:'fixture active action',record,result:{}}};
  rows.push({...body,id:sessionEventId(body,rows.map(r=>r.id))});writeFileSync(stream,rows.map(JSON.stringify).join('\n')+'\n');
  assert.equal(gdd(f,f.args).code,'session_busy');assert.equal(snapshot(f),before);
  // The admitted owner stays alive; its exact supported result may finish at the deadline.
  good(gdd(f,f.args,{GDD_SESSION_ID:id,GDD_SESSION_ACTION:'ACTION-fixture'},'2026-10-08T12:02:00Z'));
  assert.equal(JSON.parse(readFileSync(path)).active_action.id,'ACTION-fixture');
  writeFileSync(path,original);writeFileSync(stream,history); // isolated fixture corruption never writes real state
  record=JSON.parse(original);record.interval_ms=0;writeFileSync(path,JSON.stringify(record));
  assert.equal(gdd(f,[...f.args,'--operation-id','unknown-clock']).code,'session_time_unknown');
 }


function proposalsCase16(command) {
  const f=scopedFixture(command);good(gdd(f,['work','add','--goal',f.goal,'--title','New required delivery check']));const before=snapshot(f);
  assert.equal(gdd(f,f.args).code,'review_stale');assert.equal(snapshot(f),before);
 }


function proposalsCase17(command) {
  const f=scopedFixture(command),before=snapshot(f),state=deliveryBytes(f);const behavior=command==='behavior remove'?join(f.root,'.gdd/behaviors',f.subject+'.json'):null;
  const bytes=behavior?readFileSync(behavior,'utf8'):null,preload=join(f.root,'.gdd/test-bin/fail-application.mjs');
  writeFileSync(preload,`import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';const original=fs.writeFileSync;fs.writeFileSync=(...args)=>{const target=String(args[0]).replace(/\\\\/g,'/');if(target.endsWith('/events.jsonl')&&target.includes('/goals/')&&args[2]?.flag==='a')throw Error('injected application append failure');return original(...args)};syncBuiltinESMExports();`);
  const failed=spawnSync(process.execPath,['--import',pathToFileURL(preload).href,...fixtureControllerArgs([controller,'--workspace',f.root,'--now',NOW,'--json',...f.args])],{encoding:'utf8',env:{...process.env,...f.env}});assert.notEqual(failed.status,0);assert.match(failed.stderr,/injected application append failure/);assert.equal(snapshot(f),before);assert.equal(deliveryBytes(f),state);if(behavior)assert.equal(readFileSync(behavior,'utf8'),bytes);
  good(gdd(f,f.args));
 }


// verifies: B-b3fdbbf3, B-b65aa9ac, B-1de3f85c, B-9af66546
test("work waive exact application previews, applies once, replays after deadline and rejects changed payload", () => proposalsCase13("work waive"));


// verifies: B-b3fdbbf3, B-b65aa9ac
test("work waive refuses due and waiting checkpoints including preview without consuming support", () => proposalsCase14("work waive"));


// verifies: B-b3fdbbf3, B-b65aa9ac
test("work waive refuses unknown and busy timing but drains the inherited coder action", () => proposalsCase15("work waive"));


// verifies: B-b3fdbbf3
test("work waive rejects stale support without changing delivery", () => proposalsCase16("work waive"));


// verifies: B-b3fdbbf3, B-9af66546
test("work waive rolls back a failed application and permits retry", () => proposalsCase17("work waive"));


// verifies: B-b3fdbbf3, B-b65aa9ac, B-1de3f85c, B-9af66546
test("finding waive exact application previews, applies once, replays after deadline and rejects changed payload", () => proposalsCase13("finding waive"));


// verifies: B-b3fdbbf3, B-b65aa9ac
test("finding waive refuses due and waiting checkpoints including preview without consuming support", () => proposalsCase14("finding waive"));


// verifies: B-b3fdbbf3, B-b65aa9ac
test("finding waive refuses unknown and busy timing but drains the inherited coder action", () => proposalsCase15("finding waive"));


// verifies: B-b3fdbbf3
test("finding waive rejects stale support without changing delivery", () => proposalsCase16("finding waive"));


// verifies: B-b3fdbbf3, B-9af66546
test("finding waive rolls back a failed application and permits retry", () => proposalsCase17("finding waive"));


// verifies: B-b3fdbbf3, B-b65aa9ac, B-1de3f85c, B-9af66546
test("behavior remove exact application previews, applies once, replays after deadline and rejects changed payload", () => proposalsCase13("behavior remove"));


// verifies: B-b3fdbbf3, B-b65aa9ac
test("behavior remove refuses due and waiting checkpoints including preview without consuming support", () => proposalsCase14("behavior remove"));


// verifies: B-b3fdbbf3, B-b65aa9ac
test("behavior remove refuses unknown and busy timing but drains the inherited coder action", () => proposalsCase15("behavior remove"));


// verifies: B-b3fdbbf3
test("behavior remove rejects stale support without changing delivery", () => proposalsCase16("behavior remove"));


// verifies: B-b3fdbbf3, B-9af66546
test("behavior remove rolls back a failed application and permits retry", () => proposalsCase17("behavior remove"));


function sessionBytes(f) {
 const id=good(gdd(f,['session','status','--session','SESSION-'])).session_id;
 return readFileSync(join(f.root,'.gdd/sessions',id,'session.json'),'utf8')+readFileSync(join(f.root,'.gdd/sessions/events.jsonl'),'utf8');
}

function proposalsCase18(command) {
  const f=scopedFixture(command,3600),before=deliveryBytes(f);
  assert.equal(gdd(f,f.args,{},'2026-10-08T12:31:00Z').code,'assessment_expired');assert.equal(deliveryBytes(f),before);
 }


// verifies: B-b3fdbbf3, B-b65aa9ac
test("work waive expired receipt refuses within an authorized longer stretch", () => proposalsCase18("work waive"));


// verifies: B-b3fdbbf3, B-b65aa9ac
test("finding waive expired receipt refuses within an authorized longer stretch", () => proposalsCase18("finding waive"));


// verifies: B-b3fdbbf3, B-b65aa9ac
test("behavior remove expired receipt refuses within an authorized longer stretch", () => proposalsCase18("behavior remove"));
