// Process designer: Rodney Willis
import { fixtureDir } from "../../.gdd-controller/validators/fixture-temp.mjs";
import { SERVED_FORMATS as controllerFormats, LOCAL_PROVIDER, MODEL_REASONING_LEVELS as controllerReasoning, PROVIDER_REASONING_LEVELS as controllerProviderReasoning, PROVIDERS, REASONING_LEVELS } from "../../.gdd-controller/lib/models.mjs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from 'node:test';
import assert from 'node:assert/strict';
import * as app from '../client/app.js';

// verifies: B-b1e43888, B-25a1bb77
test('Settings is one top-level models show destination', () => {
  const routes = app.makeRoutes();
  assert.equal(routes.find(r => r.path === 'settings')?.command, 'models show');
  assert.equal(routes.find(r => r.path === 'settings')?.label, 'Settings');
});

function ladder() {
  return { roles: Object.fromEntries(app.MODEL_ROLES.map(role => [role, [{provider:'codex', model:role, reasoning:'low'}, {provider:'claude', model:'other', reasoning:'high'}]])), rotate:{advisor:[1,0]} };
}

// verifies: B-25a1bb77
test('Settings draws five roles, local optional fields, rotation, and escaped text', () => {
  const models = ladder();
  models.roles.coder[0] = {provider:'local', model:'<model>', format:'openai', endpoint:'http://localhost:1234', api_key_env:'MODEL_KEY'};
  const html = app.modelsSettingsScreen({ok:true, models});
  for (const role of app.MODEL_ROLES) assert.match(html, new RegExp(`<h3>${role}</h3>`));
  assert.match(html, /<p>Current rotation: 1, 0<\/p>/);
  assert.doesNotMatch(html, /class="meta"/);
  const saveMatch = html.match(/<p class="actions">(<button\b[^>]*data-model-action="save"[^>]*>)[^<]*<\/button><\/p>/);
  assert.ok(saveMatch, 'models-settings renders save button inside .actions');
  assert.match(saveMatch[1], /\bclass="primary"/);
  assert.doesNotMatch(saveMatch[1], /\bstyle=/i);
  assert.doesNotMatch(html, /#4a46d8/i);
  assert.match(html, /data-field="format"/);
  assert.match(html, /data-field="api_key_env"/);
  assert.match(html, /&lt;model&gt;/);
  assert.doesNotMatch(html, /value="undefined"/);
  assert.deepEqual(app.MODEL_REASONING_LEVELS, controllerReasoning);
  assert.deepEqual(app.MODEL_PROVIDERS, [...PROVIDERS, LOCAL_PROVIDER]);
  assert.deepEqual(app.LOCAL_FORMATS, controllerFormats);
  assert.deepEqual(REASONING_LEVELS, ["low", "medium", "high", "xhigh"]);
  assert.doesNotMatch(html, /<datalist/);
  assert.match(html, /<select id="model-tasker-0-provider"[^>]*data-field="provider">/);
  for (const provider of app.MODEL_PROVIDERS) assert.match(html, new RegExp(`<option value="${provider}"(?: selected)?>${provider}</option>`));
  assert.match(html, /<option value="codex" selected>codex<\/option>/);
  assert.match(html, /<option value="local" selected>local<\/option>/);
  for (const format of app.LOCAL_FORMATS) assert.match(html, new RegExp(`<option value="${format}"(?: selected)?>${format}</option>`));
  assert.match(html, /<select id="model-tasker-0-reasoning"[^>]*data-field="reasoning">/);
  for (const level of app.MODEL_REASONING_LEVELS) assert.match(html, new RegExp(`<option value="${level}"(?: selected)?>${level}</option>`));
  assert.match(html, /<option value="low" selected>low<\/option>/);
  assert.match(html, /id="model-coder-0-reasoning"[^>]*><option value="" selected><\/option>/);
  const stored = app.modelsSettingsScreen({ ok: true, models: { ...models, roles: { ...models.roles, tasker: [{ provider: "custom-provider", model: "kept", reasoning: "custom-level" }] } } });
  assert.match(stored, /<option value="custom-provider" selected>custom-provider<\/option>/);
  assert.match(stored, /<option value="codex">codex<\/option>/);
  assert.match(stored, /<option value="custom-level" selected>custom-level<\/option>/);
  const refused = app.modelsSettingsScreen({ok:false, code:'malformed_models', message:'bad'});
  assert.match(refused, /malformed_models/);
  assert.doesNotMatch(refused, /data-model-action="save"/);
});

// verifies: B-9ffa5590
test('field edits preserve rotation, structural edits reset only the affected role', () => {
  const draft = app.modelDraft(ladder());
  draft.roles.advisor[0].model = 'edited';
  assert.deepEqual(app.modelFlags(draft, 'advisor').rotate, ['1','0']);
  assert.equal(app.modelFlags(draft, 'coder').rotate, undefined);
  assert.equal(app.editModelDraft(draft, 'advisor', 'down', 0), true);
  assert.deepEqual(app.modelFlags(draft, 'advisor').rotate, ['0','1']);
  app.editModelDraft(draft,'coder','add',0);
  assert.deepEqual(app.modelFlags(draft,'coder').rotate,['0','1','2']);
  app.editModelDraft(draft,'coder','remove',0);
  assert.deepEqual(app.modelFlags(draft,'coder').rotate,['0','1']);
  assert.equal(app.editModelDraft(draft,'coder','unexpected',0),false);
  assert.equal(app.editModelDraft(draft,'unknown','add',0),false);
  assert.equal(app.editModelDraft(draft,'coder','up',0),false);
});

// verifies: B-9ffa5590
test('undoing a move or an add keeps the stored rotation', () => {
  const moved = app.modelDraft(ladder());
  assert.equal(app.editModelDraft(moved, 'advisor', 'down', 0), true);
  assert.equal(app.editModelDraft(moved, 'advisor', 'up', 1), true);
  assert.deepEqual(app.modelFlags(moved, 'advisor').rotate, ['1', '0']);

  const movedNone = app.modelDraft(ladder());
  assert.equal(app.editModelDraft(movedNone, 'coder', 'down', 0), true);
  assert.equal(app.editModelDraft(movedNone, 'coder', 'up', 1), true);
  assert.equal(app.modelFlags(movedNone, 'coder').rotate, undefined);

  const added = app.modelDraft(ladder());
  assert.equal(app.editModelDraft(added, 'advisor', 'add', 0), true);
  assert.equal(app.editModelDraft(added, 'advisor', 'remove', 2), true);
  assert.deepEqual(app.modelFlags(added, 'advisor').rotate, ['1', '0']);

  const addedNone = app.modelDraft(ladder());
  assert.equal(app.editModelDraft(addedNone, 'coder', 'add', 0), true);
  assert.equal(app.editModelDraft(addedNone, 'coder', 'remove', 2), true);
  assert.equal(app.modelFlags(addedNone, 'coder').rotate, undefined);
});

// verifies: B-9ffa5590
test('local serialization omits blank optional fields and preserves controller validation input', () => {
  const draft = app.modelDraft(ladder());
  draft.roles.coder = [{provider:'local', model:'test-model',format:'openai', endpoint:'http://localhost:1234/', reasoning:' ',api_key_env:''}];
  assert.deepEqual(app.modelFlags(draft,'coder').rung,['local model=test-model format=openai endpoint=http://localhost:1234/']);
  draft.roles.coder[0].api_key_env=' KEY_NAME ';
  assert.match(app.modelFlags(draft,'coder').rung[0], /api_key_env=KEY_NAME$/);
  draft.roles.coder[0].provider='unknown';
  assert.match(app.modelFlags(draft,'coder').rung[0], /^unknown /);
});

// verifies: B-5784e0d5
test('a rung field containing whitespace is invalid_value and is not sent', async () => {
  const draft = app.modelDraft(ladder());
  draft.name = 'Ada';
  const poisoned = { provider: 'local', model: 'test reasoning=high', format: 'openai', endpoint: 'http://127.0.0.1:11234', reasoning: '', api_key_env: '' };
  draft.roles.coder = [{ ...poisoned }];
  assert.equal(app.modelFlags(draft, 'coder').code, 'invalid_value');
  draft.roles.coder[0].model = 'test api_key_env=SECRET_NAME';
  assert.equal(app.modelFlags(draft, 'coder').code, 'invalid_value');
  draft.roles.coder[0] = { ...poisoned, model: 'test', endpoint: 'http://127.0.0.1:11234 reasoning=high' };
  assert.equal(app.modelFlags(draft, 'coder').code, 'invalid_value');
  draft.roles.coder = [{ provider: 'codex', model: 'gpt test', reasoning: 'low' }];
  assert.equal(app.modelFlags(draft, 'coder').code, 'invalid_value');
  draft.roles.coder = [{ ...poisoned }];
  const posts = [];
  const post = async (path, body) => {
    posts.push(body.flags?.role);
    if (path === '/api/invoke') return { ok: true, card: { id: body.flags.role } };
    if (path === '/api/approvals/approve') return { ok: true, card: { id: body.card } };
    return { ok: true };
  };
  const batch = await app.prepareModelSave(post, draft);
  assert.equal(batch.results.find(row => row.role === 'coder').code, 'invalid_value');
  assert.equal(posts.includes('coder'), false);
  assert.ok(posts.includes('tasker') && posts.includes('certifier'));
});

// verifies: B-afe7a66c
test('the controller stores an injected reasoning key from a hand-built rung', () => {
  const root = fixtureDir('models-inject-');
  const gdd = fileURLToPath(new URL('../../.gdd-controller/gdd.mjs', import.meta.url));
  const run = (args) => spawnSync(process.execPath, [gdd, ...args, '--workspace', root], { encoding: 'utf8' });
  assert.equal(run(['init']).status, 0);
  const set = run(['models', 'set', '--role', 'coder', '--rung', 'local model=test reasoning=high format=openai endpoint=http://127.0.0.1:11234', '--approved-by', 'Ada']);
  assert.equal(set.status, 0, set.stderr);
  const show = JSON.parse(run(['models', 'show']).stdout);
  assert.equal(show.models.roles.coder[0].model, 'test');
  assert.equal(show.models.roles.coder[0].reasoning, 'high');
});

// verifies: B-afe7a66c
test('models set accepts the documented reasoning levels and refuses an unknown one', () => {
  const root = fixtureDir('models-reasoning-');
  const gdd = fileURLToPath(new URL('../../.gdd-controller/gdd.mjs', import.meta.url));
  const run = (args) => spawnSync(process.execPath, [gdd, ...args, '--workspace', root], { encoding: 'utf8' });
  assert.equal(run(['init']).status, 0);
  for (const level of ['none', 'minimal', 'max']) {
    const set = run(['models', 'set', '--role', 'coder', '--rung', `codex gpt-6 ${level}`, '--approved-by', 'Ada']);
    assert.equal(set.status, 0, set.stderr || set.stdout);
    const show = JSON.parse(run(['models', 'show']).stdout);
    assert.equal(show.models.roles.coder[0].reasoning, level);
  }
  const ultra = run(['models', 'set', '--role', 'coder', '--rung', 'codex gpt-6 ultra', '--approved-by', 'Ada']);
  assert.notEqual(ultra.status, 0);
  assert.match(`${ultra.stdout}${ultra.stderr}`, /invalid_value/);
  const kept = JSON.parse(run(['models', 'show']).stdout);
  assert.equal(kept.models.roles.coder[0].reasoning, 'max');
});

// verifies: B-3424c468
test('invalid names never prepare or execute any command', async () => {
  const draft=app.modelDraft(ladder());
  for (const [name,code] of [[' ','approval_required'],['Test\nName','invalid_approver'],['Test\x7f','invalid_approver']]) {
    draft.name=name;
    assert.equal((await app.prepareModelSave(() => assert.fail('request made'),draft)).code,code);
  }
});

// verifies: B-3424c468
test('one confirmation quotes every prepared card, skips empty roles and continues after refusals', async () => {
  const calls=[];
  const post=async (path, body) => {
    calls.push({path,body});
    if (path==='/api/invoke') return {ok:true,card:{id:body.flags.role}};
    if (path==='/api/approvals/approve') return {ok:true,card:{id:body.card,spawn_argv:['gdd','models','set','--role',body.card,'--approved-by',body.approved_by]}};
    if (body.card==='coder') return {ok:false,answered_by:'controller',code:'invalid_value',message:'bad model'};
    return {ok:true,answered_by:'controller'};
  };
  const draft=app.modelDraft(ladder()); draft.name=' Test Person '; draft.roles.planner=[];
  const batch=await app.prepareModelSave(post,draft);
  assert.equal(calls.some(c=>c.path==='/api/approvals/run'),false);
  assert.deepEqual(batch.prepared.map(r=>r.role),['tasker','coder','advisor','certifier']);
  assert.equal(batch.results[0].code,'missing_argument');
  assert.ok(calls.filter(c=>c.path==='/api/approvals/approve').every(c=>c.body.approved_by==='Test Person'));
  const results=await app.executeModelSave(post,batch);
  assert.deepEqual(calls.filter(c=>c.path==='/api/approvals/run').map(c=>c.body.card),['tasker','coder','advisor','certifier']);
  assert.equal(results.find(r=>r.role==='coder').code,'invalid_value');
  assert.equal(results.find(r=>r.role==='certifier').ok,true);
  assert.ok(calls.every(c=> !c.path.includes('resolve') && c.path.startsWith('/api/')));
});

// verifies: B-25a1bb77, B-3424c468, B-1a29c758
test('Settings UI edits a local provider, reviews cards, confirms once and rereads', async () => {
  const elements = new Map();
  function element(id) {
    const listeners = {};
    return { id, innerHTML:'', value:'', className:'', disabled:false,
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      async dispatch(type, target=this) { for (const fn of listeners[type] || []) await fn({target}); },
    };
  }
  const root=element('root'), main=element('main'), header=element('header'), overlay=element('overlay');
  const doc={
    querySelector() { return main; },
    getElementById(id) {
      if (id==='root') return root;
      if (id==='header') return header;
      if (id==='overlay') return overlay;
      if (![root,main,header,overlay].some(e=>e.innerHTML.includes(`id="${id}"`))) return null;
      if (!elements.has(id)) elements.set(id,element(id));
      return elements.get(id);
    },
  };
  let reads=0; const calls=[];
  const fetchImpl=async (url,opts) => {
    if (!opts) { assert.equal(decodeURIComponent(url),'/api/models show'); reads++; return {json:async()=>({ok:true,models:ladder()})}; }
    const body=JSON.parse(opts.body); calls.push({url,body});
    return {json:async()=> url==='/api/invoke' ? {ok:true,card:{id:body.flags.role}} : url==='/api/approvals/approve' ? {ok:true,card:{id:body.card,spawn_argv:['gdd','models','set','--role',body.card]}} : {ok:true,answered_by:'controller'}};
  };
  const instance=app.createApp({doc,fetchImpl});
  await instance.loadRoute(instance.routes.find(r=>r.path==='settings'));
  const input={dataset:{modelRole:'coder',index:'0',field:'provider'},value:'local'};
  await main.dispatch('input',input);
  assert.match(main.innerHTML,/model-coder-0-format/);
  await main.dispatch('change',{dataset:{modelRole:'coder',index:'0',field:'reasoning'},value:'max'});
  await main.dispatch('input',{id:'models-approver',value:'Test Person'});
  const action={dataset:{modelAction:'save'},closest(selector) {return selector==='[data-model-action]'?this:null;}};
  await main.dispatch('click',action);
  assert.equal(calls.filter(c=>c.url==='/api/approvals/run').length,0);
  assert.match(overlay.innerHTML,/id="models-confirm-title" tabindex="-1"/);
  assert.match(overlay.innerHTML,/aria-labelledby="models-confirm-title"/);
  assert.match(overlay.innerHTML,/Confirm model ladder save/);
  assert.match(overlay.innerHTML,/Rung 1: provider local, model coder, reasoning max/);
  assert.doesNotMatch(overlay.innerHTML,/<pre>|spawn_argv|&quot;gdd&quot;/);
  await doc.getElementById('models-run').dispatch('click');
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(calls.filter(c=>c.url==='/api/approvals/run').length,5);
  assert.equal(reads,2);
  assert.match(overlay.innerHTML,/Model ladder save results/);
});

// verifies: B-3424c468
test('a refused save leaves the entered values in place', async () => {
  const elements = new Map();
  function element(id) {
    const listeners = {};
    return { id, innerHTML:'', value:'', className:'', disabled:false,
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      async dispatch(type, target=this) { for (const fn of listeners[type] || []) await fn({target}); },
    };
  }
  const root=element('root'), main=element('main'), header=element('header'), overlay=element('overlay');
  const doc={
    querySelector() { return main; },
    getElementById(id) {
      if (id==='root') return root;
      if (id==='header') return header;
      if (id==='overlay') return overlay;
      if (![root,main,header,overlay].some(e=>e.innerHTML.includes(`id="${id}"`))) return null;
      if (!elements.has(id)) elements.set(id,element(id));
      return elements.get(id);
    },
  };
  let reads=0;
  const fetchImpl=async (url,opts) => {
    if (!opts) { assert.equal(decodeURIComponent(url),'/api/models show'); reads++; return {json:async()=>({ok:true,models:ladder()})}; }
    const body=JSON.parse(opts.body);
    return {json:async()=> url==='/api/invoke' ? {ok:true,card:{id:body.flags.role}} : url==='/api/approvals/approve' ? {ok:true,card:{id:body.card,spawn_argv:['gdd','models','set']}} : {ok:body.card!=='coder',code:body.card==='coder'?'invalid_value':undefined,message:body.card==='coder'?'bad model':undefined,answered_by:'controller'}};
  };
  const instance=app.createApp({doc,fetchImpl});
  await instance.loadRoute(instance.routes.find(r=>r.path==='settings'));
  await main.dispatch('input',{dataset:{modelRole:'coder',index:'0',field:'model'},value:'kept-model'});
  await main.dispatch('input',{dataset:{modelRole:'advisor',index:'0',field:'model'},value:'kept-advisor'});
  await main.dispatch('input',{id:'models-approver',value:'Test Person'});
  const action={dataset:{modelAction:'save'},closest(selector) {return selector==='[data-model-action]'?this:null;}};
  await main.dispatch('click',action);
  await doc.getElementById('models-run').dispatch('click');
  assert.equal(reads,1);
  assert.match(main.innerHTML,/value="kept-model"/);
  assert.match(main.innerHTML,/value="kept-advisor"/);
  assert.match(overlay.innerHTML,/invalid_value/);
});

// verifies: B-3424c468
test('confirmation names each rung as plain fields', () => {
  const draft = app.modelDraft(ladder());
  draft.roles.coder = [{ provider: 'local', model: 'test-model', format: 'openai', endpoint: 'http://localhost:1234', reasoning: '', api_key_env: 'MODEL_KEY' }];
  const html = app.modelConfirmMarkup(draft, [{ role: 'coder' }, { role: 'advisor' }]);
  assert.match(html, /<h3>coder<\/h3><p>Rung 1: provider local, model test-model, format openai, endpoint http:\/\/localhost:1234, api_key_env MODEL_KEY<\/p>/);
  assert.match(html, /<h3>advisor<\/h3><p>Rung 1: provider codex, model advisor, reasoning low<\/p><p>Rung 2: provider claude, model other, reasoning high<\/p>/);
  assert.doesNotMatch(html, /[\[\]{}]|spawn_argv/);
});

// verifies: B-25a1bb77, B-5784e0d5
test('a gemini rung offers and saves only the levels agy --effort takes', async () => {
  assert.ok(app.MODEL_PROVIDERS.includes('gemini'));
  assert.deepEqual(app.PROVIDER_REASONING_LEVELS, controllerProviderReasoning);
  assert.deepEqual(app.reasoningLevelsFor('gemini'), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(app.reasoningLevelsFor('codex'), app.MODEL_REASONING_LEVELS);
  const models = ladder();
  models.roles.coder[0] = { provider: 'gemini', model: 'gemini-4-neon-high', reasoning: 'high' };
  const html = app.modelsSettingsScreen({ ok: true, models });
  const select = html.match(/<select id="model-coder-0-reasoning"[^>]*>(.*?)<\/select>/)[1];
  assert.equal(select, ['low', 'medium', 'high', 'xhigh', 'max'].map(level => `<option value="${level}"${level === 'high' ? ' selected' : ''}>${level}</option>`).join(''));
  assert.match(html, /<option value="gemini" selected>gemini<\/option>/);
  models.roles.coder[0].reasoning = 'none';
  const kept = app.modelsSettingsScreen({ ok: true, models }).match(/<select id="model-coder-0-reasoning"[^>]*>(.*?)<\/select>/)[1];
  assert.match(kept, /^<option value="none" selected>none<\/option><option value="low">/);
  assert.doesNotMatch(kept, /value="minimal"/);
  const draft = app.modelDraft(ladder());
  draft.name = 'Ada';
  for (const reasoning of ['none', 'minimal', '', 'custom']) {
    draft.roles.coder = [{ provider: 'gemini', model: 'gemini-4-neon-high', reasoning }];
    const refused = app.modelFlags(draft, 'coder');
    assert.equal(refused.code, 'invalid_value', reasoning);
    assert.match(refused.message, /low, medium, high, xhigh, max/);
  }
  draft.roles.coder = [{ provider: 'gemini', model: 'gemini-4-neon-high', reasoning: 'none' }];
  const posts = [];
  const post = async (path, body) => {
    posts.push(body.flags?.role);
    if (path === '/api/invoke') return { ok: true, card: { id: body.flags.role } };
    if (path === '/api/approvals/approve') return { ok: true, card: { id: body.card } };
    return { ok: true };
  };
  const batch = await app.prepareModelSave(post, draft);
  assert.equal(batch.results.find(row => row.role === 'coder').code, 'invalid_value');
  assert.equal(posts.includes('coder'), false);
  for (const reasoning of ['low', 'medium', 'high', 'xhigh', 'max']) {
    draft.roles.coder = [{ provider: 'gemini', model: 'gemini-4-neon-high', reasoning }];
    assert.deepEqual(app.modelFlags(draft, 'coder').rung, [`gemini gemini-4-neon-high ${reasoning}`]);
  }
});

// verifies: B-25a1bb77
test('switching a rung to gemini redraws its reasoning choices', async () => {
  const main = { innerHTML: '', listeners: {}, addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    async dispatch(type, target) { for (const fn of this.listeners[type] || []) await fn({ target }); } };
  const other = { innerHTML: '', addEventListener() {} };
  const doc = { querySelector() { return main; }, getElementById() { return other; } };
  const fetchImpl = async () => ({ json: async () => ({ ok: true, models: ladder() }) });
  const instance = app.createApp({ doc, fetchImpl });
  await instance.loadRoute(instance.routes.find(r => r.path === 'settings'));
  assert.match(main.innerHTML, /id="model-coder-0-reasoning"[^>]*>(?:(?!<\/select>).)*value="minimal"/);
  await main.dispatch('change', { dataset: { modelRole: 'coder', index: '0', field: 'provider' }, value: 'gemini' });
  const select = main.innerHTML.match(/<select id="model-coder-0-reasoning"[^>]*>(.*?)<\/select>/)[1];
  assert.doesNotMatch(select, /value="(?:none|minimal|)"/);
  assert.match(select, /<option value="low" selected>low<\/option>/);
});
