// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import { populateToolBin, withPath } from './fakegit-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, rmSync, readdirSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sessionEventId } from '../lib/sessions.mjs';
const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));
const NOW = '2026-10-08T12:00:00Z';
function gdd(f, args, now = readFileSync(f.clock, 'utf8')) {
  const r = spawnSync(process.execPath, [controller, '--workspace', f.root, '--actor', 'fixture-agent', '--now', now, '--json', ...args], {encoding:'utf8', env:f.env});
  assert.equal(r.error, undefined);
  return JSON.parse(r.stdout);
}
function fixture({ createGoal = true } = {}) {
  const root = fixtureDir('timed-actions-'); const bin = join(root,'bin'); mkdirSync(bin);
  // Only fixture providers are reachable, including when a rung fails.
  const pathDirs = populateToolBin(bin, ['git','sh','bash','node','env','cat']);
  writeFileSync(join(bin,'codex'), '#!/bin/sh\nprintf launched >> "'+join(root,'calls').replace(/\\/g, '/')+'"\n', {mode:0o755});
  // A shared clock advances only at asserted lifecycle boundaries. Real CPU
  // contention must not make nested --now values precede recorded_at.
  const clock = join(root, 'clock'); writeFileSync(clock, NOW);
  const preload = join(root, 'clock.mjs');
  writeFileSync(preload, `import {readFileSync} from 'node:fs';Date.now=()=>Date.parse(readFileSync(${JSON.stringify(clock)},'utf8'));`);
  // A suite run inside a gdd worker inherits its GDD_* variables, such as
  // GDD_CERTIFICATION_CONFIG and GDD_SESSION_ID; they would replace the
  // fixture's reviewer and session, so none reach a fixture controller.
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GDD_')));
  const f = {root,bin,clock,env:withPath({...inherited, GDD_GATES_RUNNING:'1', NODE_OPTIONS:`${process.env.NODE_OPTIONS || ''} --import=${JSON.stringify(pathToFileURL(preload).href)}`}, pathDirs.join(delimiter))};
  assert.equal(spawnSync('git',['init','-q',root]).status,0);
  assert.equal(gdd(f,['init']).ok,true);
  if (createGoal) {
    const b=gdd(f,['behavior','capture','--statement','Fixture probe','--applies-to','src/probe.mjs','--defect','Fixture defect']);
    assert.equal(b.ok,true,JSON.stringify(b));
    const goal=gdd(f,['goal','start','--title','Clock probe','--outcome','Probe works','--success','Probe succeeds','--from-defect',b.behavior_id,'--input-form','none|Fixture no uncontrolled inputs']);
    assert.equal(goal.ok,true,JSON.stringify(goal));f.goal=goal.goal_id;
    // Certification runs close's gates first (test registry included), so the fixture goal states that it has no tests.
    const registry=gdd(f,['test','registry','init','--goal',f.goal,'--empty','--reason','Fixture goal has no tests to run']);
    assert.equal(registry.ok,true,JSON.stringify(registry));
  }
  const configured=gdd(f,['models','set','--role','coder','--rung','codex fixture high','--approved-by','Fixture human']);
  assert.equal(configured.ok,true,JSON.stringify(configured));
  return f;
}
function start(f) { const result=gdd(f,['session','start','--goal',f.goal,'--interval-seconds','1','--approved-by','Fixture human']);assert.equal(result.ok,true,JSON.stringify(result));return result.session.session_id; }
function events(f) {return readFileSync(join(f.root,'.gdd/sessions/events.jsonl'),'utf8').trim().split('\n').map(JSON.parse);}

// verifies: B-da39e2e2, B-53f5909b, B-b65aa9ac
test('fractional decision boundaries preserve safety-answer time and checkpoint equality',()=>{
  for (const [started, requested, answered] of [[50,100,800],[250,900,1100]]) {
    const f=fixture();
    const at=ms=>new Date(Date.parse(NOW)+ms).toISOString();
    writeFileSync(f.clock,at(started));
    const id=start(f);
    const request=gdd(f,['decide','request','--goal',f.goal,'--trigger','destructive_or_irreversible_effect','--question','Fixture safety choice','--option','Continue','--option','Stop'],at(requested));
    assert.equal(request.ok,true,JSON.stringify(request));
    const decision=request.event.payload.node_id;
    const answerArgs=['decide','answer','--goal',f.goal,'--node',decision,'--choice','Continue','--rationale','Fixture human answer','--approved-by','Fixture human'];
    const answer=gdd(f,answerArgs,at(answered));
    assert.equal(answer.ok,true,JSON.stringify(answer));
    const status=gdd(f,['session','status','--session',id],at(answered));
    assert.equal(status.timing,'known');
    assert.equal(status.human_wait_ms,answered-requested);
    assert.equal(status.elapsed_working_ms,requested-started);
    assert.equal(status.remaining_ms,1000-(requested-started));
    for (const command of ['status','handoff']) {
      const projection=gdd(f,[command,'--goal',f.goal],at(answered));
      assert.equal(projection.ok,true,JSON.stringify(projection));
      assert.equal(projection.checkpoint.remaining_ms,status.remaining_ms,command);
    }
    const deadline=answered+status.remaining_ms;
    assert.equal(gdd(f,['session','status','--session',id],at(deadline-1)).remaining_ms,1);
    assert.notEqual(gdd(f,['next','--goal',f.goal],at(deadline-1)).action,'checkpoint_report');
    assert.equal(gdd(f,['session','status','--session',id],at(deadline)).checkpoint_due,true);
    assert.equal(gdd(f,['next','--goal',f.goal],at(deadline)).action,'checkpoint_report');
    assert.equal(gdd(f,['run','--role','coder','--goal',f.goal],at(deadline)).code,'checkpoint_due');
    assert.equal(existsSync(join(f.root,'calls')),false);
    const history=readFileSync(join(f.root,'.gdd/goals',f.goal,'events.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(history.find(e=>e.type==='decision.requested').timestamp,at(requested));
    assert.equal(history.find(e=>e.type==='decision.answered').timestamp,at(answered));
    const before=history.length;
    assert.equal(gdd(f,answerArgs,at(deadline+500)).replayed,true);
    assert.equal(readFileSync(join(f.root,'.gdd/goals',f.goal,'events.jsonl'),'utf8').trim().split('\n').length,before);
  }
});

function gateScript(f) {
  return `import fs from 'node:fs';
    const root=${JSON.stringify(f.root)};
    function gate(name){fs.writeFileSync(root+'/'+name+'-ready','');const until=performance.now()+60000;while(!fs.existsSync(root+'/'+name+'-release')){if(performance.now()>until)throw new Error('Gate timed out: '+name);Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);}}
  `;
}

function runWorker(f, role, t, action=['run','--role',role,'--goal',f.goal]) {
  const child=spawn(process.execPath,[controller,'--workspace',f.root,'--now',readFileSync(f.clock,'utf8'),'--json',...action],{env:f.env});
  let stdout=''; let stderr='';
  child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
  const completed=new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',code=>resolve({code,stdout,stderr}));});
  t.after(async()=>{for(const name of ['worker','reviewer','reviewed'])writeFileSync(join(f.root,name+'-release'),'');if(child.exitCode===null)child.kill();await completed;});
  return {child,completed};
}

async function waitForGate(f, name, worker) {
  const until=performance.now()+60000;
  while(!existsSync(join(f.root,name+'-ready'))){
    assert.equal(worker.child.exitCode,null,'Worker exited before '+name);
    assert.equal(worker.child.signalCode,null,'Worker was killed before '+name);
    assert.ok(performance.now()<until,'Gate timed out: '+name);
    await new Promise(resolve=>setTimeout(resolve,10));
  }
}

function releaseGate(f, name) { writeFileSync(join(f.root,name+'-release'),''); }

function installWorker(f, script) {
  const worker=join(f.root,'worker.mjs');writeFileSync(worker,gateScript(f)+script);
  writeFileSync(join(f.bin,'codex'),`#!/bin/sh\nexec "${process.execPath.replace(/\\/g,'/')}" "${worker.replace(/\\/g,'/')}"\n`,{mode:0o755});
}

function planAction(f) {
  const plan = '.gdd/plans/review.md';
  writeFileSync(join(f.root, plan), 'Plan: Review\n===========\n> Status: Specifying\n\n## Concept\nA person sees the time.\n\n## Workflows\nRun the time command.\n\n## Specifications\nThe output shows the time.\n');
  const configured = gdd(f, ['models','set','--role','advisor','--rung','codex fixture high','--approved-by','Fixture human']);
  assert.equal(configured.ok, true, JSON.stringify(configured));
  return ['run','--role','advisor','--plan',plan];
}

// verifies: B-8c1a97fd, B-b65aa9ac, B-ebfa5577, B-e90af5b0, B-ae66fe4b
test('first plan review uses a goal-free human agreement and retains due and waiting checkpoints', () => {
  const f = fixture({ createGoal: false }); const action = planAction(f);
  const args = ['session','start','--interval-seconds','1','--approved-by','Fixture human'];
  assert.equal(gdd(f, action).details.recovery, 'gdd session start --approved-by WHO');
  assert.equal(gdd(f, ['session','start']).code, 'human_authorization_required');
  assert.equal(gdd(f, [...args, '--goal', 'unknown']).code, 'no_such_goal');
  assert.equal(gdd(f, [...args, '--unrecognized']).code, 'unknown_flag');
  assert.equal(gdd(f, [...args, '--dry-run']).ok, true);
  assert.equal(existsSync(join(f.root, '.gdd/sessions')), false);
  const started = gdd(f, [...args, '--operation-id', 'first-plan-session']);
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.deepEqual(started.session.goal_ids, []);
  const id = started.session.session_id;
  const report = { schema_version: '1.0', subject: action.at(-1), reviewed_content: 'Time display plan',
    origin: { kind: 'need', statement: 'A person sees the time.' },
    reviewer: { provider: 'codex', model: 'fixture', reasoning: 'high' },
    checks: ['origin_scope','outcome_fulfillment','repository_claims','acceptance_observability','input_contracts','behavior_promises','downstream_ambiguities'].map(id => ({ id, status: 'checked', summary: `Reviewed ${id}` })),
    findings: [], prior_findings: [], complete: true };
  const output = join(f.root, 'report.txt');
  writeFileSync(output, `GDD_PLAN_REVIEW_BEGIN\n${JSON.stringify(report)}\nGDD_PLAN_REVIEW_END\n`);
  writeFileSync(join(f.bin, 'codex'), `#!/bin/sh\nprintf launched >> "${join(f.root, 'calls').replace(/\\/g, '/')}"\ncat "${output.replace(/\\/g, '/')}"\n`, { mode: 0o755 });
  const reviewed = gdd(f, action);
  assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
  assert.equal(reviewed.review.ready, true, JSON.stringify(reviewed));
  assert.equal(gdd(f, ['session','status','--session',id]).active_action, null);
  assert.deepEqual(events(f).find(e => e.payload.record.active_action).payload.record.goal_ids, []);
  assert.deepEqual(readdirSync(join(f.root, '.gdd/goals')), []);
  assert.equal(JSON.parse(readFileSync(join(f.root, '.gdd/context.json'))).active_goal, null);
  writeFileSync(f.clock, '2026-10-08T12:00:01Z');
  assert.equal(gdd(f, [...args, '--operation-id', 'first-plan-session']).replayed, true);
  assert.equal(gdd(f, args).code, 'checkpoint_due');
  for (const extra of [[], ['--dry-run']]) assert.equal(gdd(f, [...action, ...extra]).code, 'checkpoint_due');
  const due = gdd(f, ['session','report','--session',id,'--full']);
  assert.equal(due.ok, true, JSON.stringify(due));
  assert.deepEqual(due.goals, []); assert.deepEqual(due.records, []);
  assert.equal(due.session.state, 'checkpoint_wait');
  assert.equal(gdd(f, args).code, 'checkpoint_waiting');
  for (const extra of [[], ['--dry-run']]) assert.equal(gdd(f, [...action, ...extra]).code, 'checkpoint_waiting');
  assert.equal(readFileSync(join(f.root, 'calls'), 'utf8'), 'launched');
  const resumed = gdd(f, ['session','resume','--session',id,'--approved-by','Fixture human']);
  assert.equal(resumed.ok, true, JSON.stringify(resumed));
  assert.equal(resumed.session.stretch, 2);
  assert.equal(gdd(f, action).review.ready, true);
  assert.deepEqual(readdirSync(join(f.root, '.gdd/goals')), []);
});

// verifies: B-b65aa9ac, B-da39e2e2, B-ebfa5577, B-e90af5b0
test('plan advisor admission refuses missing, unknown, due and waiting sessions without launching or mutating previews', () => {
  const f = fixture(); const action = planAction(f);
  for (const extra of [[], ['--dry-run']]) {
    assert.equal(gdd(f, [...action, ...extra]).code, 'session_required');
  }
  assert.equal(existsSync(join(f.root, '.gdd/sessions')), false);
  const id = start(f);
  const snapshot = join(f.root, '.gdd/sessions', id, 'session.json');
  const saved = readFileSync(snapshot, 'utf8');
  const history = readFileSync(join(f.root, '.gdd/sessions/events.jsonl'), 'utf8');
  assert.equal(gdd(f, [...action, '--dry-run']).ok, true);
  assert.equal(readFileSync(snapshot, 'utf8'), saved);
  assert.equal(readFileSync(join(f.root, '.gdd/sessions/events.jsonl'), 'utf8'), history);
  writeFileSync(snapshot, '{');
  assert.equal(gdd(f, action).code, 'session_time_unknown');
  writeFileSync(snapshot, saved);
  writeFileSync(f.clock, '2026-10-08T12:00:01Z');
  for (const extra of [[], ['--dry-run']]) assert.equal(gdd(f, [...action, ...extra]).code, 'checkpoint_due');
  assert.equal(gdd(f, ['session','report','--session',id]).ok, true);
  for (const extra of [[], ['--dry-run']]) assert.equal(gdd(f, [...action, ...extra]).code, 'checkpoint_waiting');
  assert.equal(existsSync(join(f.root, 'calls')), false);
  assert.equal(existsSync(join(f.root, '.gdd/runs/plans')), false);
});

// verifies: B-b65aa9ac, B-e90af5b0
test('plan advisor uses the agreed repository session with no goal selected', () => {
  const f = fixture(); const action = planAction(f); const id = start(f);
  rmSync(join(f.root, '.gdd/context.json'));
  const result = gdd(f, action);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.status, 'incomplete');
  assert.equal(readFileSync(join(f.root, 'calls'), 'utf8'), 'launched');
  assert.equal(gdd(f, ['session','status','--session',id]).active_action, null);
  const admitted = events(f).find(e => e.payload.record.active_action)?.payload.record;
  assert.equal(admitted.active_action.goal_id, null);
  assert.deepEqual(admitted.goal_ids, [f.goal]);
  assert.equal(existsSync(join(f.root, '.gdd/context.json')), false);
});

// verifies: B-b65aa9ac, B-da39e2e2, B-ebfa5577, B-e90af5b0
test('plan advisor registers a goal-independent action, inherits identity and records overrun work across a human wait', async(t) => {
  const f = fixture(); const action = planAction(f); const id = start(f);
  const requested = gdd(f, ['decide','request','--goal',f.goal,'--trigger','material_intent_change','--question','Fixture safety choice','--option','Continue','--option','Stop']);
  assert.equal(requested.ok, true, JSON.stringify(requested));
  const goalHistory = readFileSync(join(f.root, '.gdd/goals', f.goal, 'events.jsonl'), 'utf8');
  installWorker(f, `gate('worker');fs.writeFileSync(root+'/identity',JSON.stringify({session:process.env.GDD_SESSION_ID,action:process.env.GDD_SESSION_ACTION}));`);
  const worker = runWorker(f, 'advisor', t, action); await waitForGate(f, 'worker', worker);
  const status = gdd(f, ['session','status','--session',id]);
  assert.equal(status.active_action.goal_id, null);
  assert.equal(status.active_action.subject, action.at(-1));
  assert.deepEqual(status.goal_ids, [f.goal]);
  assert.equal(gdd(f, action).code, 'session_busy');
  writeFileSync(f.clock, '2026-10-08T12:00:04Z'); releaseGate(f, 'worker');
  const completed = await worker.completed; assert.equal(completed.code, 0, completed.stderr);
  assert.equal(JSON.parse(completed.stdout).status, 'incomplete');
  assert.deepEqual(JSON.parse(readFileSync(join(f.root, 'identity'), 'utf8')), {session:id,action:status.active_action.id});
  const finished = gdd(f, ['session','status','--session',id]);
  assert.equal(finished.active_action, null);
  assert.equal(finished.elapsed_working_ms, 4000);
  assert.equal(finished.human_wait_ms, 0);
  assert.equal(finished.checkpoint_due, true);
  assert.equal(gdd(f, action).code, 'checkpoint_due');
  assert.equal(readFileSync(join(f.root, '.gdd/goals', f.goal, 'events.jsonl'), 'utf8'), goalHistory);
  assert.equal(events(f).filter(e => e.payload.record.active_action).length, 1);
});

// verifies: B-b65aa9ac, B-ebfa5577
test('dispatch needs actual session agreement; dry runs never initialize one',()=>{
  const f=fixture();
  const result=gdd(f,['run','--role','coder','--goal',f.goal,'--dry-run']);
  assert.equal(result.code,'session_required');
  assert.equal(existsSync(join(f.root,'calls')),false);
  assert.equal(existsSync(join(f.root,'.gdd/sessions')),false);
});

// verifies: B-b65aa9ac, B-da39e2e2, B-ebfa5577
test('deadline at equality stops direct dispatch; admitted action records its result and releases registration',()=>{
  const f=fixture(); const id=start(f);
  const ran=gdd(f,['run','--role','coder','--goal',f.goal]);
  assert.equal(ran.ok,true,JSON.stringify(ran));
  assert.equal(gdd(f,['session','status','--session',id]).active_action,null);
  assert.equal(events(f).filter(e=>e.payload.record.active_action).length,1);
  const due=gdd(f,['run','--role','coder','--goal',f.goal], '2026-10-08T12:00:01Z');
  assert.equal(due.code,'checkpoint_due');
  assert.equal(readFileSync(join(f.root,'calls'),'utf8'),'launched');
});

// verifies: B-b65aa9ac, B-da39e2e2, B-ebfa5577
test('an admitted overrun finishes and records its result, then next reports the checkpoint',async(t)=>{
  const f=fixture(); const id=start(f);
  installWorker(f, `gate('worker');fs.writeFileSync(root+'/calls','launched');`);
  const worker=runWorker(f,'coder',t);await waitForGate(f,'worker',worker);
  writeFileSync(f.clock,'2026-10-08T12:00:04Z');releaseGate(f,'worker');
  const completed=await worker.completed;assert.equal(completed.code,0,completed.stderr);
  const ran=JSON.parse(completed.stdout);
  assert.equal(ran.status,'succeeded',JSON.stringify(ran));
  const status=gdd(f,['session','status','--session',id],'2026-10-08T12:00:04Z');
  assert.equal(status.checkpoint_due,true); assert.equal(status.active_action,null);
  const next=gdd(f,['next','--goal',f.goal],'2026-10-08T12:00:04Z');
  assert.equal(next.action,'checkpoint_report'); assert.match(next.run,/session report --session/); assert.equal(next.session.end,false);
  assert.equal(gdd(f,['run','--role','coder','--goal',f.goal],'2026-10-08T12:00:04Z').code,'checkpoint_due');
  const history=readFileSync(join(f.root,'.gdd/goals',f.goal,'events.jsonl'),'utf8');
  assert.match(history,/run.finished/);
});

// verifies: B-b65aa9ac, B-ebfa5577, B-da39e2e2
test('unknown or waiting timing blocks dispatch, and corrupt configuration cannot be overridden',()=>{
  const f=fixture(); const id=start(f);
  const snapshot=join(f.root,'.gdd/sessions',id,'session.json'); const saved=readFileSync(snapshot,'utf8');
  writeFileSync(snapshot,'{');
  assert.equal(gdd(f,['run','--role','coder','--goal',f.goal]).code,'session_time_unknown');
  writeFileSync(snapshot,saved);
  writeFileSync(join(f.root,'.gdd/checkpoints.json'),JSON.stringify({unexpected:true}));
  assert.equal(gdd(f,['run','--role','coder','--goal',f.goal]).code,'invalid_value');
  assert.equal(existsSync(join(f.root,'calls')),false);
});

// verifies: B-b65aa9ac, B-ebfa5577, B-da39e2e2
test('direct reviewer dispatch cannot launch after the deadline, including dry run',()=>{
  const f=fixture(); start(f);
  gdd(f,['certify','configure','--reviewer','fixture','--invoke',`echo invoked > ${join(f.root,'review-called')}; cat {brief}`,'--approved-by','Fixture human']);
  for(const extra of [[],['--dry-run']]) {
    assert.equal(gdd(f,['certify','run','--goal',f.goal,...extra],'2026-10-08T12:00:01Z').code,extra.length ? 'certification_dry_run_unsupported' : 'checkpoint_due');
  }
  assert.equal(existsSync(join(f.root,'review-called')),false);
});

// verifies: B-b65aa9ac, B-ebfa5577, B-da39e2e2
test('a certifier run delegates its assigned reviewer once across the deadline, without admitting another worker',async(t)=>{
  const f=fixture(); const id=start(f);
  assert.equal(gdd(f,['models','set','--role','certifier','--rung','codex fixture high','--approved-by','Fixture human']).ok,true);
  const reviewer=join(f.root,'.gdd','reviewer.mjs');
  writeFileSync(reviewer,gateScript(f)+`gate('reviewer');const lines=fs.readFileSync(process.argv[2],'utf8').split('\\n');const r=JSON.parse(lines[lines.indexOf('Report request:')+1]);const evidence={kind:'command',reference:'node probe.mjs',input_origin:'ordinary input',expected:'correct result',observed:'correct result'};console.log('GDD_REPORT_BEGIN\\n'+JSON.stringify({protocol:r.protocol,request_id:r.request_id,subject_id:r.subject_id,phase:r.phase,corrects:r.corrects,complete:true,coverage:r.check_ids.map(check_id=>({check_id,result:'met',finding_refs:[],rationale:'Independent probe checked',evidence:[evidence]})),findings:[],assessments:[],proposed_verdict:null})+'\\nGDD_REPORT_END');`);
  gdd(f,['certify','configure','--reviewer','fixture','--invoke',`"${process.execPath.replace(/\\/g,'/')}" "${reviewer.replace(/\\/g,'/')}" {brief}`,'--approved-by','Fixture human']);
  installWorker(f, `import {spawnSync} from 'node:child_process';gate('worker');
    function invoke(args,name,now=null){
      const clockPath=${JSON.stringify(f.clock)};
      const prev=now!==null?fs.readFileSync(clockPath,'utf8'):null;
      if(now!==null)fs.writeFileSync(clockPath,now);
      try{
        const r=spawnSync(process.execPath,[${JSON.stringify(controller)},'--workspace',root,'--json',...args],{encoding:'utf8'});
        if(r.error)throw r.error;fs.writeFileSync(root+'/'+name,r.stdout);
      }finally{if(prev!==null)fs.writeFileSync(clockPath,prev);}
    }
    invoke(['certify','run','--goal',${JSON.stringify(f.goal)}],'delegated.json');gate('reviewed');
    invoke(['certify','run','--goal',${JSON.stringify(f.goal)}],'stale-review.json','2026-10-08T12:00:01Z');
    invoke(['certify','run','--goal',${JSON.stringify(f.goal)}],'second-review.json');
    invoke(['run','--role','coder','--goal',${JSON.stringify(f.goal)}],'second-worker.json');
  `);
  const worker=runWorker(f,'certifier',t);await waitForGate(f,'worker',worker);
  writeFileSync(f.clock,'2026-10-08T12:00:02Z');releaseGate(f,'worker');
  await waitForGate(f,'reviewer',worker);
  let status=gdd(f,['session','status','--session',id]);
  assert.equal(status.timing,'known');assert.equal(status.checkpoint_due,true);assert.equal(status.active_action.delegated,true);
  assert.equal(status.active_action.owner_pid,worker.child.pid);
  assert.equal(events(f).at(-1).timestamp,'2026-10-08T12:00:02.000Z');
  assert.equal(gdd(f,['run','--role','coder','--goal',f.goal]).code,'checkpoint_due');
  assert.equal(gdd(f,['certify','run','--goal',f.goal]).code,'checkpoint_due');
  // Force reviewer completion well after admission; no elapsed-time guess.
  writeFileSync(f.clock,'2026-10-08T12:00:04Z');releaseGate(f,'reviewer');
  await waitForGate(f,'reviewed',worker);
  const read=name=>JSON.parse(readFileSync(join(f.root,name)));
  assert.equal(read('delegated.json').ok,true,JSON.stringify(read('delegated.json')));
  status=gdd(f,['session','status','--session',id]);assert.equal(status.active_action.delegated,true);
  assert.equal(gdd(f,['next','--goal',f.goal]).action,'finish_admitted_action');
  releaseGate(f,'reviewed');
  const completed=await worker.completed;assert.equal(completed.code,0,completed.stderr);
  assert.equal(JSON.parse(completed.stdout).status,'succeeded');
  assert.equal(read('stale-review.json').code,'session_time_unknown');
  assert.equal(read('second-review.json').code,'checkpoint_due');assert.equal(read('second-worker.json').code,'checkpoint_due');
  status=gdd(f,['session','status','--session',id]);assert.equal(status.active_action,null);assert.equal(status.checkpoint_due,true);
  assert.equal(events(f).filter(e=>e.payload.record.active_action?.delegated).length,1);
  assert.equal(events(f).at(-1).timestamp,'2026-10-08T12:00:04.000Z');
  const history=readFileSync(join(f.root,'.gdd/goals',f.goal,'events.jsonl'),'utf8');assert.match(history,/run.finished/);
  const next=gdd(f,['next','--goal',f.goal]);assert.equal(next.action,'checkpoint_report');assert.match(next.run,/session report/);
  assert.equal(gdd(f,['run','--role','coder','--goal',f.goal]).code,'checkpoint_due');
  assert.equal(gdd(f,['certify','run','--goal',f.goal]).code,'checkpoint_due');
});

// verifies: B-b65aa9ac, B-ebfa5577, B-da39e2e2
test('an exited action owner has unknown timing and needs explicit human recovery',()=>{
  const f=fixture(); const id=start(f);
  const child=spawnSync(process.execPath,['-e',''],{encoding:'utf8'});
  const snapshot=join(f.root,'.gdd/sessions',id,'session.json');
  const record=JSON.parse(readFileSync(snapshot));record.active_action={id:'orphaned-action',goal_id:f.goal,started_at:record.started_at,owner_pid:child.pid,command:'run',role:'coder',subject:f.goal,delegated:false};
  writeFileSync(snapshot,JSON.stringify(record));
  const stream=join(f.root,'.gdd/sessions/events.jsonl');const prior=events(f);const {id:_discard,...lastBody}=prior.at(-1);
  const body={...lastBody,type:'session.updated',operation_id:'fixture-orphaned-owner',payload:{intent:'fixture action owner exit',record,result:{}}};
  prior.push({...body,id:sessionEventId(body,prior.map(e=>e.id))});writeFileSync(stream,prior.map(JSON.stringify).join('\n')+'\n');
  assert.equal(gdd(f,['session','status','--session',id]).timing,'unknown');
  assert.equal(gdd(f,['run','--role','coder','--goal',f.goal]).code,'session_time_unknown');
  assert.equal(gdd(f,['session','resume','--session',id]).code,'human_authorization_required');
  const recovered=gdd(f,['session','resume','--session',id,'--approved-by','Fixture human'],'2026-10-08T12:00:01Z');assert.equal(recovered.ok,true,JSON.stringify(recovered));assert.equal(recovered.session.active_action,null);
});

// verifies: B-b65aa9ac, B-ebfa5577, B-da39e2e2
test('another process cannot race a running action; due selection only finishes the admitted invocation',async(t)=>{
  const f=fixture(); const id=start(f);
  installWorker(f, `gate('worker');fs.writeFileSync(root+'/calls','launched');`);
  const worker=runWorker(f,'coder',t);await waitForGate(f,'worker',worker);
  writeFileSync(f.clock,'2026-10-08T12:00:00.500Z');
  assert.equal(gdd(f,['run','--role','coder','--goal',f.goal]).code,'session_busy');
  writeFileSync(f.clock,'2026-10-08T12:00:01Z');
  const due=gdd(f,['next','--goal',f.goal]);
  assert.equal(due.action,'finish_admitted_action');assert.equal(due.run,null);assert.equal(due.session.end,false);
  assert.equal(gdd(f,['run','--role','coder','--goal',f.goal]).code,'checkpoint_due');
  releaseGate(f,'worker');const completed=await worker.completed;assert.equal(completed.code,0,completed.stderr);
  assert.equal(JSON.parse(completed.stdout).status,'succeeded');assert.equal(readFileSync(join(f.root,'calls'),'utf8'),'launched');
  assert.equal(gdd(f,['session','status','--session',id]).active_action,null);
  assert.equal(gdd(f,['next','--goal',f.goal]).action,'checkpoint_report');
  assert.equal(gdd(f,['run','--role','coder','--goal',f.goal]).code,'checkpoint_due');
});

// verifies: B-b65aa9ac, B-ebfa5577, B-da39e2e2
test('a failed admitted worker drains its result and releases at the deadline',async(t)=>{
  const f=fixture();const id=start(f);
  installWorker(f, `gate('worker');process.exit(7);`);
  const worker=runWorker(f,'coder',t);await waitForGate(f,'worker',worker);
  writeFileSync(f.clock,'2026-10-08T12:00:01Z');releaseGate(f,'worker');
  const completed=await worker.completed;const result=JSON.parse(completed.stdout);
  assert.equal(result.status,'failed',JSON.stringify(result));
  assert.deepEqual(result.tried.map(item=>item.outcome),['exited 7']);
  assert.equal(gdd(f,['session','status','--session',id]).active_action,null);
  assert.equal(events(f).at(-1).timestamp,'2026-10-08T12:00:01.000Z');
  const history=readFileSync(join(f.root,'.gdd/goals',f.goal,'events.jsonl'),'utf8');assert.match(history,/run.finished/);
  assert.equal(gdd(f,['run','--role','coder','--goal',f.goal]).code,'checkpoint_due');
});

// verifies: B-b65aa9ac, B-ebfa5577, B-da39e2e2
test('a direct reviewer error releases the admitted action at the deadline',async(t)=>{
  const f=fixture();const id=start(f);
  const reviewer=join(f.root,'reviewer.mjs');writeFileSync(reviewer,gateScript(f)+`gate('reviewer');process.exit(7);`);
  assert.equal(gdd(f,['certify','configure','--reviewer','fixture','--invoke',`"${process.execPath.replace(/\\/g,'/')}" "${reviewer.replace(/\\/g,'/')}" {brief}`,'--approved-by','Fixture human']).ok,true);
  const worker=runWorker(f,'certifier',t,['certify','run','--goal',f.goal]);
  await waitForGate(f,'reviewer',worker);
  writeFileSync(f.clock,'2026-10-08T12:00:01Z');
  assert.equal(gdd(f,['run','--role','coder','--goal',f.goal]).code,'checkpoint_due');
  releaseGate(f,'reviewer');const completed=await worker.completed;
  assert.equal(JSON.parse(completed.stdout).code,'certifier_unreachable',completed.stderr);
  assert.equal(gdd(f,['session','status','--session',id]).active_action,null);
  assert.equal(events(f).at(-1).timestamp,'2026-10-08T12:00:01.000Z');
  assert.equal(gdd(f,['certify','run','--goal',f.goal]).code,'checkpoint_due');
  assert.equal(gdd(f,['next','--goal',f.goal]).action,'checkpoint_report');
});
