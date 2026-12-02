// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fingerprint, walk } from '../lib/core.mjs';
import { sessionEventId } from '../lib/sessions.mjs';

const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));
const NOW = Date.parse('2026-10-08T12:00:00Z');
function at(seconds) { return new Date(NOW + seconds * 1000).toISOString(); }
function command(root, args, seconds = 0, env = {}) {
  const result = spawnSync(process.execPath, [controller, '--workspace', root, '--now', at(seconds), ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  if (!result.stdout && env.NODE_OPTIONS) {
    assert.notEqual(result.status, 0); assert.match(result.stderr, /fixture write failure/);
    return { ok: false, code: 'fixture_write_failure' };
  }
  assert.ok(result.stdout, result.stderr);
  return JSON.parse(result.stdout);
}
function ok(root, args, seconds = 0) {
  const result = command(root, args, seconds);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}
function fixture() {
  const root = fixtureDir('gdd-safety-answer-');
  assert.equal(spawnSync('git', ['init', '-q', root]).status, 0);
  ok(root, ['init']);
  const behavior = ok(root, ['behavior', 'capture', '--statement', 'Isolated safety fixture is broken', '--applies-to', 'fixture.mjs', '--defect', 'Repair fixture']).behavior_id;
  const goal = ok(root, ['goal', 'start', '--title', 'Safety timing verification', '--outcome', 'Isolated fixture works', '--success', 'Fixture passes', '--input-form', 'none|isolated controller rehearsal', '--from-defect', behavior]).goal_id;
  const session = ok(root, ['session', 'start', '--goal', goal, '--interval-seconds', '600', '--approved-by', 'Fixture human']).session.session_id;
  return { root, goal, session };
}
function decision(f, seconds = 10) {
  return ok(f.root, ['decide', 'request', '--goal', f.goal, '--question', `Allow destructive fixture action at ${seconds}?`, '--trigger', 'destructive_or_irreversible_effect', '--option', 'Allow', '--option', 'Refuse'], seconds).event.payload.node_id;
}
function answer(f, node, extra = []) {
  return ['decide', 'answer', '--goal', f.goal, '--node', node, '--choice', 'Allow', '--rationale', 'Simulated human authorization', '--approved-by', 'Answering human', ...extra];
}
function record(f) { return JSON.parse(readFileSync(join(f.root, '.gdd/sessions', f.session, 'session.json'))); }
function status(f, seconds) { return ok(f.root, ['session', 'status', '--session', f.session], seconds); }
function digest(root) { return fingerprint(walk(join(root, '.gdd')).map(path => [path, readFileSync(path, 'utf8')])); }
function saveSession(f, record) {
  writeFileSync(join(f.root, '.gdd/sessions', f.session, 'session.json'), JSON.stringify(record));
  const path = join(f.root, '.gdd/sessions/events.jsonl');
  const events = readFileSync(path, 'utf8').trim().split('\n').map(JSON.parse);
  const { id: _discard, ...lastBody } = events.at(-1);
  const body = { ...lastBody, type: 'session.updated', timestamp: record.recorded_at, operation_id: `fixture-${events.length}`, payload: { intent: 'Fixture state', record, result: {} } };
  events.push({ ...body, id: sessionEventId(body, events.map(e => e.id)) });
  writeFileSync(path, events.map(JSON.stringify).join('\n') + '\n');
}

// verifies: B-da39e2e2, B-ebfa5577, B-53f5909b
test('default safety answer resumes unused time and preserves named authority without a timing authorization', () => {
  const f = fixture(); const node = decision(f); const before = record(f);
  const result = ok(f.root, answer(f, node), 70);
  assert.deepEqual(record(f), before);
  assert.equal(status(f, 70).remaining_ms, 590000);
  assert.equal(status(f, 80).remaining_ms, 580000);
  assert.equal(result.event.payload.answered_by, 'Answering human');
  assert.equal(result.timing_authorization, undefined);
});

// verifies: B-da39e2e2, B-ebfa5577, B-7aaef650, B-53f5909b
test('restart alone, override alone and both start a fresh stretch with separate authorization; dry run and replay do not renew time', () => {
  for (const [extra, interval] of [[['--restart-interval'], 600000], [['--interval-seconds', '1200'], 1200000], [['--restart-interval', '--interval-seconds', '1200'], 1200000]]) {
    const f = fixture(); const node = decision(f); const args = answer(f, node, extra); const before = digest(f.root);
    assert.equal(ok(f.root, [...args, '--dry-run'], 70).dry_run, true);
    assert.equal(digest(f.root), before);
    const result = ok(f.root, args, 70);
    const actual = status(f, 70);
    assert.equal(actual.interval_ms, interval); assert.equal(actual.remaining_ms, interval);
    assert.equal(actual.started_at, at(70)); assert.equal(actual.stretch, 2);
    assert.equal(result.timing_authorization.approved_by, 'Answering human');
    assert.equal(result.timing_authorization.decision_id, node);
    const events = readFileSync(join(f.root, '.gdd/sessions/events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(events.at(-1).type, 'session.resumed');
    assert.deepEqual(events.at(-1).payload.result.timing_authorization, result.timing_authorization);
    const after = digest(f.root);
    assert.equal(ok(f.root, args, 100).replayed, true); assert.equal(digest(f.root), after);
    assert.equal(status(f, 100).remaining_ms, interval - 30000);
  }
});

// verifies: B-7aaef650, B-ebfa5577, B-53f5909b
test('invalid forms, unknown flags, duplicates and absent human authority refuse before mutation', () => {
  const f = fixture(); const node = decision(f); const before = digest(f.root);
  const invalid = ['0', '-1', '+1', '1.2', '1e3', 'Infinity', 'NaN', ' 1', '1 ', '9007199254741', 'nonsense'];
  for (const extra of [...invalid.map(value => ['--interval-seconds', value]), ['--interval-seconds'], ['--restart-interval=maybe'], ['--unknown-timing'], ['--restart-interval', '--restart-interval'], ['--interval-seconds', '1', '--interval-seconds', '2'], ['--rounds', '2'], ['--approved-by', 'Another human']]) {
    assert.equal(command(f.root, answer(f, node, extra), 70).ok, false, JSON.stringify(extra));
    assert.equal(digest(f.root), before);
  }
  const args = answer(f, node, ['--restart-interval']); args.splice(args.indexOf('--approved-by'), 2);
  assert.equal(command(f.root, args, 70).code, 'human_authorization_required'); assert.equal(digest(f.root), before);
  const result = ok(f.root, answer(f, node, ['--restart-interval=false']), 70);
  assert.equal(result.timing_authorization, undefined); assert.equal(status(f, 70).stretch, 1);
});

// verifies: B-b65aa9ac, B-da39e2e2, B-ebfa5577, B-53f5909b
test('active action ownership survives default answers and blocks restart; unknown timing needs separate recovery', () => {
  for (const unknown of [false, true]) {
    const f = fixture(); const node = decision(f);
    const active = { id: 'ACTION-fixture', goal_id: f.goal, command: 'run', role: 'coder', subject: 'WORK-0001', owner_pid: process.pid, started_at: at(0), delegated: false };
    saveSession(f, unknown ? { ...record(f), state: 'recovery_wait', started_at: null } : { ...record(f), active_action: active });
    const before = digest(f.root);
    assert.equal(command(f.root, answer(f, node, ['--restart-interval']), 70).code, unknown ? 'session_time_unknown' : 'session_busy');
    assert.equal(digest(f.root), before);
    ok(f.root, answer(f, node), 70);
    if (unknown) assert.equal(status(f, 70).timing, 'unknown');
    else assert.deepEqual(record(f).active_action, active);
  }
});

// verifies: B-ebfa5577, B-da39e2e2, B-53f5909b
test('due and reported checkpoints survive safety answers, defaults changes and process restart', () => {
  for (const report of [false, true]) {
    const f = fixture();
    if (report) ok(f.root, ['session', 'report', '--session', f.session], 600);
    const node = decision(f, 610); const before = digest(f.root);
    assert.equal(command(f.root, answer(f, node, ['--interval-seconds', '1200']), 670).code, report ? 'checkpoint_waiting' : 'checkpoint_due');
    assert.equal(digest(f.root), before);
    ok(f.root, answer(f, node), 670);
    ok(f.root, ['checkpoint', 'configure', '--interval-seconds', '1200', '--approved-by', 'Fixture human'], 680);
    assert.equal(status(f, 680).checkpoint_due, true); assert.equal(status(f, 680).stretch, 1);
    const second = ok(f.root, ['goal', 'start', '--title', 'Another goal', '--outcome', 'Another fixture works', '--success', 'Fixture passes', '--input-form', 'none|isolated controller rehearsal', '--legacy-source', 'fixture', '--approved-by', 'Test Approver'], 680).goal_id;
    assert.equal(command(f.root, ['session', 'start', '--goal', second, '--approved-by', 'Fixture human'], 680).code, report ? 'checkpoint_waiting' : 'checkpoint_due');
    ok(f.root, ['session', 'resume', '--session', f.session, '--approved-by', 'Continuing human'], 690);
    assert.equal(status(f, 690).stretch, 2);
  }
});

// verifies: B-ebfa5577, B-79881a88, B-53f5909b
test('failed goal or session writes roll back answer and timing; explicit operation replay after intervening events preserves the authorization', () => {
  for (const suffix of ['/goal.json', '/sessions/' + 'SESSION', '/sessions/events.jsonl']) {
    const f = fixture(); const node = decision(f); const before = digest(f.root);
    const preload = join(f.root, 'fail-write.cjs');
    const target = suffix === '/sessions/SESSION' ? `/sessions/${f.session}/session.json` : suffix;
    writeFileSync(preload, `const fs=require('node:fs');const original=fs.renameSync;let failed=false;fs.renameSync=function(a,b){if(!failed&&String(b).replaceAll('\\\\','/').endsWith(${JSON.stringify(target)})){failed=true;fs.unlinkSync(a);throw new Error('fixture write failure');}return original(a,b);};require('node:module').syncBuiltinESMExports();`);
    assert.equal(command(f.root, answer(f, node, ['--restart-interval']), 70, { NODE_OPTIONS: `--require=${preload}` }).ok, false);
    assert.equal(digest(f.root), before);
    assert.equal(ok(f.root, answer(f, node, ['--restart-interval']), 70).ok, true);
  }
  const f = fixture(); const node = decision(f); const args = answer(f, node, ['--restart-interval', '--operation-id', 'explicit-safety-answer']);
  ok(f.root, args, 70);
  decision(f, 80);
  const before = digest(f.root);
  assert.equal(ok(f.root, args, 100).replayed, true); assert.equal(digest(f.root), before);
  assert.equal(record(f).started_at, at(70));
});

// verifies: B-da39e2e2, B-ebfa5577, B-7aaef650, B-53f5909b
test('corrupt snapshots, regressed clocks and corrupt defaults cannot authorize a fresh stretch', () => {
  for (const form of ['snapshot', 'regressed', 'configuration']) {
    const f = fixture(); const node = decision(f);
    if (form === 'snapshot') writeFileSync(join(f.root, '.gdd/sessions', f.session, 'session.json'), '{');
    if (form === 'regressed') saveSession(f, { ...record(f), recorded_at: at(100) });
    if (form === 'configuration') writeFileSync(join(f.root, '.gdd/checkpoints.json'), '{');
    const before = digest(f.root);
    const result = command(f.root, answer(f, node, ['--interval-seconds', '1200']), 70);
    assert.equal(result.code, form === 'configuration' ? 'invalid_value' : 'session_time_unknown');
    assert.equal(digest(f.root), before);
  }
});

// verifies: B-da39e2e2, B-ebfa5577, B-53f5909b
test('a fresh stretch retains other pending human waits and restart alone retains the agreed interval despite changed defaults', () => {
  const f = fixture(); const first = decision(f); const second = decision(f, 20);
  ok(f.root, ['checkpoint', 'configure', '--interval-seconds', '1200', '--approved-by', 'Fixture human'], 30);
  ok(f.root, answer(f, first, ['--restart-interval']), 70);
  assert.equal(status(f, 100).interval_ms, 600000);
  assert.equal(status(f, 100).remaining_ms, 600000);
  ok(f.root, answer(f, second), 100);
  assert.equal(status(f, 110).remaining_ms, 590000);
});
