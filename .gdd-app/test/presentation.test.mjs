// Process designer: Rodney Willis
import '../../.gdd-controller/validators/fixture-temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { goalDetailScreen } from '../client/goal-detail.js';
import { escapeHtml } from '../client/render.js';
import { buildPresentationFixture } from '../../.gdd-controller/test-support/presentation-fixture.mjs';
import { acceptForm, runBatch } from '../client/accept.js';

// verifies: B-4b7c0ae2
test('owned work descriptions precede colliding local IDs and missing descriptions explain their source', () => {
  for (const [goal_id, title] of [['GOAL-a', 'Build alpha'], ['GOAL-b', 'Build beta']]) {
    const html = goalDetailScreen({ok:true, goal_id, title, work:[{id:'WORK-0001',title:'Install widget',status:'In Progress'},{id:'WORK-0002',status:'Not Started'}]});
    assert.ok(html.includes('Install widget</span> (<code>WORK-0001</code>)'));
    assert.match(html, new RegExp(`Install widget[^]*WORK-0001[^]*${title}[^]*${goal_id}`));
    assert.match(html, /Description unavailable[^]*WORK-0002[^]*status.work/);
  }
});

// verifies: B-67003c84, B-5dfcd159
test('detail and batch preserve the complete canonical review text including whitespace', () => {
  const review={digest:'sha256:'+ 'a'.repeat(64),entries:[{kind:'note',source:'EVD-1',text:'entry'}],text:'Goal title (GOAL-a)\n\nHeading:\n-  entry\n  continuation'};
  const data={ok:true,goal_id:'GOAL-a',title:'Goal title',status:'satisfied',before_you_accept:review};
  assert.ok(goalDetailScreen(data).includes(`<pre class="review-text">${review.text}</pre>`));
  assert.ok(acceptForm({goals:[{id:'GOAL-a',status:'satisfied'}],goalIds:['GOAL-a'],from:'list',outcomes:{'GOAL-a':data}}).includes(review.text));
});

// verifies: B-4b7c0ae2, B-6b1e11a2
test('goal detail retains identity, all choices, sourced advice and unknown attributes literally', () => {
  const attributes={question:'Which rollout?',options:['slow','fast'],recommendation:'slow',recommendation_reason:'Allows observation',consequences:[{choice:'slow',impact:'Takes two days'},{choice:'fast',impact:'Finishes today'}],surprise:{html:'<img onerror="evil()">'}};
  const decision={id:'DEC-0001',...attributes,recorded_context:{goal_id:'GOAL-a',decision_id:'DEC-0001',graph_path:'.gdd/goals/GOAL-a/graph.json',updated_at:'now',attributes}};
  const status={ok:true,goal_id:'GOAL-a',title:'Roll out alpha',pending_decisions:[decision]};
  for(const html of [goalDetailScreen(status)]) {
    for(const text of ['DEC-0001','Roll out alpha','slow','fast','Takes two days','Finishes today','Allows observation','Independent confirmation unknown','surprise','&lt;img']) assert.ok(html.includes(text),text);
    assert.ok(!html.includes('<img'));
  }
});

// verifies: B-6b1e11a2
test('goal detail selects nonblank supported reasons without hiding conflicts or literal source', () => {
  const forms = [
    { name: 'absent' },
    { name: 'null', value: null },
    { name: 'empty', value: '' },
    { name: 'whitespace', value: ' \t\n ' },
    { name: 'number', value: 42 },
    { name: 'boolean', value: false },
    { name: 'object', value: { reason: 'Unrecognized explanation' } },
    { name: 'array', value: ['Unrecognized explanation'] },
    { name: 'supported', value: 'Allows observation', supported: true },
    { name: 'padded', value: ' Allows observation ', supported: true },
    { name: 'different', value: 'Finishes sooner', supported: true },
    { name: 'hostile', value: '<img src=x onerror="evil()"> & "recorded"', supported: true },
  ];
  for (const primary of forms) for (const legacy of forms) {
    const expected = primary.supported && legacy.supported && primary.value !== legacy.value
      ? undefined : primary.supported ? primary.value : legacy.supported ? legacy.value : undefined;
    const attributes = {
      options: ['Slow rollout', 'Fast rollout'], recommendation: 'Slow rollout',
      ...(primary.name === 'absent' ? {} : { recommendation_reason: primary.value }),
      ...(legacy.name === 'absent' ? {} : { rationale: legacy.value }),
    };
    const decision = { id: 'DEC-0001', question: 'Which rollout?', recorded_context: {
      goal_id: 'GOAL-legacy', decision_id: 'DEC-0001', graph_path: '.gdd/goals/GOAL-legacy/graph.json',
      updated_at: 'recorded-time', attributes,
    } };
    const views = [
      goalDetailScreen({ ok: true, goal_id: 'GOAL-legacy', title: 'Legacy rollout', pending_decisions: [decision] }),
    ];
    for (const html of views) {
      const label = `${primary.name} recommendation_reason / ${legacy.name} rationale`;
      if (expected === undefined) {
        assert.match(html, /No supported recommendation is available/, label);
        assert.ok(!html.includes('Recorded recommendation:'), label);
      } else {
        assert.ok(html.includes(`Recorded recommendation: Slow rollout — ${escapeHtml(expected)}. Independent confirmation unknown.`), label);
        assert.ok(!html.includes('No supported recommendation is available'), label);
      }
      assert.ok(html.includes(`<pre>${escapeHtml(JSON.stringify(attributes, null, 2))}</pre>`), label);
      for (const text of ['GOAL-legacy', 'DEC-0001', 'Legacy rollout', '.gdd/goals/GOAL-legacy/graph.json', 'recorded-time', 'Current truth and independent confirmation are unknown.']) assert.ok(html.includes(text), label);
      assert.equal((html.match(/<li><strong>/g) || []).length, 2, label);
      for (const choice of attributes.options) assert.ok(html.includes(`<strong>${choice}</strong>: consequence unknown`), label);
      assert.doesNotMatch(html, /<img |<script>| onerror="evil/, label);
    }
  }
});

// verifies: B-ca00cb4d
test('an unsupported success response remains unknown rather than accepted', async () => {
  const result=await runBatch({goals:[{id:'GOAL-a',status:'satisfied'}],goalIds:['GOAL-a'],approvedBy:'Fixture Reviewer',post:async(path)=>path.includes('/run')?{ok:true,mystery:true}:{ok:true,card:{id:'card',spawn_argv:['gdd','goal','accept','--goal','GOAL-a']}}});
  assert.equal(result.succeeded.length,0);
  assert.equal(result.unknown.length,1);
});

// verifies: B-200d1033, B-635a1443
test('two ideas with no goals qualify every colliding nested item with its actual idea', async () => {
  const {ideaDetailScreen}=await import('../client/idea-detail.js');
  for(const [idea_id,title]of [['IDEA-a','Investigate alpha'],['IDEA-b','Investigate beta']]) {
    const html=ideaDetailScreen({ok:true,ideas:[{idea_id,title,status:'open',revision:2,need:'Need',desired_outcomes:[],signals:[{id:'SIG-0001',statement:'A signal'}],assumptions:[{id:'ASM-0001',statement:'An assumption'}],open_questions:[{id:'Q-0001',question:'Who owns this?'}],solution_options:[{id:'OPT-0001',title:'A possible solution'}],evaluations:[{id:'EVAL-0001',focus:'Check value',dimensions:[],idea_revision:1}],constraints:[],risks:[],plan_ids:[],goal_ids:[]}]});
    for(const [label,id]of [['A signal','SIG-0001'],['An assumption','ASM-0001'],['Who owns this?','Q-0001'],['A possible solution','OPT-0001'],['Check value','EVAL-0001']]) {
      assert.ok(html.includes(`${label}</span> (<code>${id}</code>) <span class="meta">in <span>${title}</span> (<code>${idea_id}</code>)`));
    }
    assert.ok(!html.includes('GOAL-'));
  }
});

// verifies: B-4b7c0ae2, B-6b1e11a2
test('legacy, unknown, conflicting and unmatched explanations never invent advice or choices', async () => {
  const {decisionDetails}=await import('../client/render.js');
  const owner={id:'GOAL-a',title:'Alpha'};
  for(const attributes of [
    {options:['one','two']},
    {options:['one','two'],consequences:{one:'unknown-shape'},recommendation:{choice:'one'}},
    {options:['one','two'],consequences:[{choice:'one',impact:'First'},{choice:'one',impact:'Contradictory'},{choice:'ghost',impact:'Unallowed'}],recommendation:'ghost',recommendation_reason:'Wrong option'},
    {options:['one','two'],consequences:[{choice:'one',impact:''}],recommendation:'one',recommendation_reason:''},
    {options:['one','two'],recommendation:'one',recommendation_reason:'First reason',rationale:'Conflicting reason'},
  ]) {
    const html=decisionDetails({id:'DEC-0001',recorded_context:{goal_id:'GOAL-a',decision_id:'DEC-0001',attributes}},owner);
    assert.match(html,/No supported recommendation/);
    assert.match(html,/consequence unknown/);
    assert.equal((html.match(/<li><strong>/g)||[]).length,2);
    assert.ok(html.includes(JSON.stringify(attributes,null,2).replaceAll('"','&quot;')));
  }
  assert.match(decisionDetails({id:'DEC-0001',recorded_context:{goal_id:'GOAL-b',decision_id:'DEC-0001',attributes:{options:['wrong','owner']}}},owner),/exact selected identity/);
});

// verifies: B-7d8a5ec9, B-102732a5, B-3ff8e058
 test('hostile labels remain literal while exact routes survive across portfolio and linked items', async () => {
  const {itemReference,escapeHtml}=await import('../client/render.js');
  const {planDetailScreen}=await import('../client/plan-detail.js');
  const labels=['<script>evil()</script>','<img src=x onerror="evil()">','"\n onclick="evil()"','[click](javascript:evil())','gdd goal accept --goal GOAL-other','%%{init: {securityLevel:"loose"}}%%'];
  for(const title of labels) {
    for(const html of [planDetailScreen({ok:true,plan:'plan.md',title,idea:'IDEA-a',goals:['GOAL-a'],sections:{concept:{},workflows:{},specifications:{}}})]) {
      assert.ok(html.includes(escapeHtml(title)));
      assert.doesNotMatch(html,/<script>|<img | onclick="evil/);
    }
    assert.match(planDetailScreen({ok:true,plan:'plan.md',title,idea:'IDEA-a',goals:['GOAL-a'],sections:{concept:{},workflows:{},specifications:{}}}),/href="#\/goal\/GOAL-a"/);
  }
  assert.match(itemReference('Q-0001',undefined,{owner:{id:'IDEA-a'},source:'ideas.open_questions'}),/Description unavailable[^]*Q-0001[^]*ideas.open_questions[^]*IDEA-a/);
});

// verifies: B-ca00cb4d, B-d12c8443
 test('blank authority runs nothing and malformed run answers cannot confirm acceptance', async () => {
  for(const approvedBy of [undefined,'','  ']) {
    let calls=0;const result=await runBatch({goals:[{id:'GOAL-a',status:'satisfied'}],goalIds:['GOAL-a'],approvedBy,post:async()=>{calls++;}});
    assert.equal(calls,0);assert.equal(result.unsent[0].code,'approval_required');
  }
  for(const answer of [null,'unknown',{}, {ok:true,goal:{id:'GOAL-b',status:'accepted'}}]) {
    const result=await runBatch({goals:[{id:'GOAL-a',status:'satisfied'}],goalIds:['GOAL-a'],approvedBy:'Fixture Reviewer',post:async path=>path.includes('/run')?answer:{ok:true,card:{id:'card',spawn_argv:['gdd','goal','accept']}}});
    assert.equal(result.succeeded.length,0);assert.equal(result.unknown.length,1);
  }
});

// verifies: B-d12c8443
 test('displayed accept commands preserve hostile names as one literal shell argument', async () => {
  const {acceptLine}=await import('../client/accept.js');
  const {testShell}=await import('../../.gdd-controller/lib/run.mjs');
  const {spawnSync}=await import('node:child_process');const {tmpdir}=await import('node:os');
  const {file:sh}=testShell('true');
  for(const name of ['Fixture Reviewer',"Fixture's reviewer",'$(printf expanded)', '`echo surprise`','a\\b','a\nb','"quoted"']) {
    const line=acceptLine('GOAL-fixture',name);
    const result=spawnSync(sh,['-c','gdd() { printf "%s\\0" "$@"; }; '+line],{encoding:'utf8',cwd:tmpdir()});
    assert.equal(result.status,0,result.stderr||result.error?.message);
    assert.deepEqual(result.stdout.split('\0').slice(0,-1),['goal','accept','--goal','GOAL-fixture','--approved-by',name]);
  }
});

// verifies: B-df19dd19, B-6b1e11a2, B-200d1033
 test('real disposable controller fixtures retain selected identity and actual owners on goal detail', async t => {
  const {invoke}=await import('../lib/commands.mjs');
  const {ideaDetailScreen}=await import('../client/idea-detail.js');
  const {rmSync}=await import('node:fs');
  const fixture=buildPresentationFixture({acceptance:false});t.after(()=>rmSync(fixture.root,{recursive:true,force:true}));
  for(const expected of fixture.expected.goals) {
    const status=invoke(fixture.root,'status',['--goal',expected.id,'--full']);assert.equal(status.ok,true,JSON.stringify(status));
    assert.equal(status.pending_decisions[0].id,'DEC-0001');
    assert.equal(status.pending_decisions[0].recorded_context.goal_id,expected.id);
    for(const html of [goalDetailScreen(status)]) {
      for(const text of [expected.title,expected.question,expected.id,'DEC-0001',...fixture.expected.consequences,fixture.expected.recommendationReason])assert.ok(html.includes(text),text);
    }
    assert.ok(goalDetailScreen(status).includes(expected.work));
  }
  for(const expected of fixture.expected.ideas) {
    const data=invoke(fixture.root,'ideas',['--idea',expected.id]);assert.equal(data.ok,true,JSON.stringify(data));
    const html=ideaDetailScreen(data);
    assert.ok(html.includes(`${expected.question}</span> (<code>Q-0001</code>) <span class="meta">in <span>${expected.title}</span> (<code>${expected.id}</code>)`));
    assert.deepEqual(data.ideas[0].goal_ids,[]);
  }
});

// verifies: B-5dfcd159, B-67003c84
 test('malformed, empty and unreadable reviews cannot supply a reviewed acceptance token', () => {
  for(const before_you_accept of [undefined, null, {digest:'sha256:bad',entries:[],text:'Text'}, {digest:'sha256:'+ 'a'.repeat(64),entries:[],text:''}, {digest:'sha256:'+ 'a'.repeat(64),entries:null,text:'Text'}]) {
    const html=goalDetailScreen({ok:true,goal_id:'GOAL-a',status:'satisfied',before_you_accept});
    assert.ok(!html.includes(' data-reviewed='));
    assert.match(html,/Complete controller review unavailable/);
  }
});

// verifies: B-6b1e11a2, B-5dfcd159, B-67003c84
 test('disposable manifest supplies all decision variants and three genuinely satisfied acceptance owners', async t => {
  const {rmSync}=await import('node:fs');
  const {invoke}=await import('../lib/commands.mjs');
  const {escapeHtml}=await import('../client/render.js');
  const f=buildPresentationFixture();t.after(()=>rmSync(f.root,{recursive:true,force:true}));
  assert.equal(f.expected.decisions?.length,9,'nine independently described decision scenarios');
  assert.equal(f.expected.acceptance?.length,3,'single plus two batch acceptance owners');
  const {createApprovals}=await import('../lib/approvals.mjs');
  const {approvalCard}=await import('../client/write-surface.js');
  const owner=f.expected.goals[0];
  const held=createApprovals().preview(f.root,'work start',['--goal',owner.id,'--node','WORK-0001']);
  assert.equal(held.ok,true,JSON.stringify(held));
  const card=approvalCard(held.card,{references:{[owner.id]:{title:owner.title},[owner.id+'/WORK-0001']:{title:owner.work}}});
  assert.ok(card.includes(owner.title));assert.ok(card.includes(owner.work));
  assert.ok(!card.includes(f.expected.goals[1].work));
  const legacyStatus=invoke(f.root,'status',['--goal',owner.id,'--full']);
  assert.match(goalDetailScreen(legacyStatus),/Description unavailable[^]*WORK-0002[^]*status.work/);
  for(const expected of f.expected.decisions) {
    const status=invoke(f.root,'status',['--goal',expected.owner,'--full']);
    const decision=status.pending_decisions.find(row=>row.id===expected.id);
    assert.deepEqual(decision.options,expected.options);
    const invalid=invoke(f.root,'decide answer',['--goal',expected.owner,'--node',expected.id,'--choice','Unlisted rollout','--rationale','Disposable negative-choice test'],{approvedBy:'Disposable Fixture Tester'});
    assert.equal(invalid.code,'invalid_choice');
    assert.equal(decision.recorded_context.goal_id,expected.owner);
    for(const html of [goalDetailScreen(status)]) {
      for(const observation of expected.visible) assert.ok(html.includes(escapeHtml(observation)),`${expected.name}: ${observation}`);
      assert.ok(html.includes(escapeHtml(JSON.stringify(decision.recorded_context.attributes,null,2))));
      assert.doesNotMatch(html,/<img |<script>/);
    }
  }
  for(const expected of f.expected.acceptance) {
    const status=invoke(f.root,'status',['--goal',expected.id,'--full']);
    assert.equal(status.status,'satisfied');
    assert.equal(status.title,expected.title);
    const review=status.before_you_accept;
    assert.ok(review.entries.some(e=>e.kind==='minor_finding'));
    assert.ok(review.entries.some(e=>e.kind==='note'));
    assert.ok(review.text.includes(expected.title));
    // The structured render shows every line the controller gave, in its order
    // and with its wording, on both surfaces that show the list.
    for(const html of [goalDetailScreen(status),acceptForm({goals:[{id:expected.id,status:'satisfied'}],goalIds:[expected.id],from:'list',outcomes:{[expected.id]:status}})]) {
      assert.ok(html.includes('class="review-rows"'),html);
      assert.ok(!html.includes('class="review-text"'),html);
      let at=0;
      for(const line of review.text.split('\n').filter(line=>line.trim())) {
        const shown=escapeHtml(line.replace(/^- /,'').replace(/ \((\d+)\):$/,''));
        const found=html.indexOf(shown,at);
        assert.ok(found>=0,`${line} missing or out of order`);
        at=found;
      }
    }
  }
 });
