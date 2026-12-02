// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkpointDigest } from '../lib/render.mjs';
import { oversightTiming } from '../lib/usage.mjs';
import { costSheet } from '../lib/cost.mjs';
import { walk } from '../lib/core.mjs';
import { sessionEventId } from '../lib/sessions.mjs';
const processRoot = fileURLToPath(new URL('..', import.meta.url));
const controller = join(processRoot, 'gdd.mjs');
const id = 'GOAL-2026-10-report';
const at = minute => `2026-10-08T12:${String(minute).padStart(2, '0')}:00Z`;
function command(root, args, minute = 0) {
  const result = spawnSync(process.execPath, [controller, '--workspace', root, '--now', at(minute), ...args], { encoding: 'utf8' });
  assert.ok(result.stdout, result.stderr);
  return JSON.parse(result.stdout);
}
function fixture() {
  const root = fixtureDir('checkpoint-report-');
  const path = join(root, '.gdd/goals', id);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'goal.json'), JSON.stringify({ id, status: 'active' }));
  writeFileSync(join(path, 'graph.json'), JSON.stringify({ nodes: [], edges: [] }));
  writeFileSync(join(path, 'events.jsonl'), '');
  return root;
}

// verifies: B-ae66fe4b, B-7aaef650
test('corrupt configuration refuses running, due, preview and replay reports with exact byte preservation', () => {
  for (const configuration of ['{', '{"unexpected":true}', '{"schema_version":"1.0","interval_ms":0,"approved_by":"Fixture human","recorded_at":"2026-10-08T12:00:00Z"}']) {
    for (const state of ['running', 'due', 'overrun', 'replay']) {
      const root = fixture();
      const started = command(root, ['session', 'start', '--goal', id, '--interval-seconds', '60', '--approved-by', 'Fixture human']);
      assert.equal(started.ok, true, JSON.stringify(started));
      const session = started.session.session_id;
      const args = ['session', 'report', '--session', session, '--operation-id', 'fixture-report-operation'];
      if (state === 'replay') assert.equal(command(root, args, 1).ok, true);
      if (state === 'overrun') {
        const snapshot = join(root, '.gdd/sessions', session, 'session.json');
        const record = JSON.parse(readFileSync(snapshot));
        record.active_action = { id: 'ACTION-fixture', goal_id: id, started_at: record.started_at, owner_pid: process.pid, command: 'run', role: 'coder', subject: null, delegated: false };
        writeFileSync(snapshot, JSON.stringify(record));
        const history = join(root, '.gdd/sessions/events.jsonl');
        const events = readFileSync(history, 'utf8').trim().split('\n').map(JSON.parse);
        const { id: _discard, ...lastBody } = events.at(-1);
        const body = { ...lastBody, type: 'session.updated', operation_id: 'fixture-admission-operation', payload: { intent: 'fixture admission', result: {}, record } };
        events.push({ ...body, id: sessionEventId(body, events.map(e => e.id)) });
        writeFileSync(history, events.map(JSON.stringify).join('\n') + '\n');
        const report = command(root, args, 2);
        assert.equal(report.ok, true, JSON.stringify(report));
        assert.equal(report.overrun_action.id, 'ACTION-fixture');
      }
      writeFileSync(join(root, '.gdd/checkpoints.json'), configuration);
      const files = walk(join(root, '.gdd'));
      const before = files.map(path => readFileSync(path));
      for (const extra of [[], ['--full'], ['--dry-run'], ['--full', '--dry-run']]) {
        const result = command(root, [...args, ...extra], state === 'running' ? 0 : 2);
        assert.equal(result.code, 'invalid_value', JSON.stringify(result));
        assert.deepEqual(walk(join(root, '.gdd')), files);
        assert.deepEqual(files.map(path => readFileSync(path)), before);
      }
    }
  }
});

// verifies: B-ae66fe4b, B-26094854
test('checkpoint report records a wait, dry run and replay grant no time, named continuation closes its measured span', () => {
  const root = fixture();
  const start = command(root, ['session', 'start', '--goal', id, '--interval-seconds', '60', '--approved-by', 'Fixture human']);
  assert.equal(start.ok, true, JSON.stringify(start));
  const session = start.session.session_id;
  const path = join(root, '.gdd/sessions', session, 'session.json');
  const mutation = { id: 'EVT-fixture', type: 'decision.answered', timestamp: at(0), payload: { node_id: 'DEC-0001', choice: 'Narrow the criterion', amended: ['SC-0001'] } };
  writeFileSync(join(root, '.gdd/goals', id, 'events.jsonl'), JSON.stringify(mutation) + '\n');
  const before = readFileSync(path, 'utf8');
  const dry = command(root, ['session', 'report', '--session', session, '--dry-run'], 1);
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(readFileSync(path, 'utf8'), before);
  const report = command(root, ['session', 'report', '--session', session, '--full'], 1);
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal(report.session.wait_reason, 'checkpoint_waiting');
  assert.equal(report.session.remaining_ms, 0);
  assert.equal(report.goals[0].decision_digest.full_record, `.gdd/goals/${id}/events.jsonl`);
  assert.deepEqual(report.goals[0].decision_digest.criterion_changes, [{ id: mutation.id, timestamp: mutation.timestamp, ...mutation.payload }]);
  assert.equal(report.records.length, 1);
  const saved = readFileSync(path, 'utf8');
  const replay = command(root, ['session', 'report', '--session', session, '--full'], 3);
  assert.equal(replay.replayed, true);
  assert.equal(readFileSync(path, 'utf8'), saved);
  assert.equal(command(root, ['session', 'resume', '--session', session], 3).code, 'human_authorization_required');
  const resume = command(root, ['session', 'resume', '--session', session, '--approved-by', 'Fixture human'], 3);
  assert.equal(resume.ok, true, JSON.stringify(resume));
  const timing = oversightTiming({ processRoot, workspace: root, now: at(4), intent: 'read', flags: new Map() }, id, [
    { type: 'goal.satisfied', timestamp: at(2) }, { type: 'goal.accepted', timestamp: at(4) },
  ]);
  assert.equal(timing.checkpoint_wait.total_ms, 120000);
  assert.equal(timing.voluntary_acceptance_span.ms, 120000);
  assert.equal(timing.voluntary_acceptance_span.open, false);
  writeFileSync(path, '{}');
  assert.equal(oversightTiming({ processRoot, workspace: root, now: at(4), intent: 'read', flags: new Map() }, id, []).checkpoint_wait, null);
});

// verifies: B-26094854
test('acceptance spans distinguish absent boundaries from unreadable or reversed recorded boundaries', () => {
  const root = fixture();
  const context = { processRoot, workspace: root, now: at(4), intent: 'read', flags: new Map() };
  const satisfied = { type: 'goal.satisfied', timestamp: at(2) };
  for (const timestamp of ['unrecognized', undefined, null, 0, '2026-02-30T12:00:00Z', at(1)]) {
    const timing = oversightTiming(context, id, [satisfied, { type: 'goal.accepted', timestamp }]);
    assert.equal(timing.voluntary_acceptance_span, null, String(timestamp));
    assert.ok(timing.unknown.some(row => row.measure === 'voluntary_acceptance_span' && row.reason.includes('boundary')));
  }
  const open = oversightTiming(context, id, [satisfied]);
  assert.deepEqual(open.voluntary_acceptance_span, { from: at(2), to: null, open: true, ms: 120000 });
  const closed = oversightTiming(context, id, [satisfied, { type: 'goal.accepted', timestamp: at(3) }]);
  assert.deepEqual(closed.voluntary_acceptance_span, { from: at(2), to: at(3), open: false, ms: 60000 });
  const resatisfied = oversightTiming(context, id, [
    { type: 'goal.satisfied', timestamp: at(0) }, { type: 'goal.accepted', timestamp: 'unrecognized' }, satisfied,
  ]);
  assert.deepEqual(resatisfied.voluntary_acceptance_span, open.voluntary_acceptance_span);
  const missingStart = oversightTiming(context, id, [{ ...satisfied, timestamp: 'unrecognized' }, { type: 'goal.accepted', timestamp: at(3) }]);
  assert.equal(missingStart.voluntary_acceptance_span, null);
});

// verifies: B-26094854
test('cost reports an unreadable acceptance boundary as unknown in JSON and text', () => {
  const root = fixture();
  writeFileSync(join(root, '.gdd/goals', id, 'events.jsonl'), [
    { type: 'goal.satisfied', timestamp: at(2) }, { type: 'goal.accepted', timestamp: 'unrecognized' },
  ].map(event => JSON.stringify(event)).join('\n') + '\n');
  const result = command(root, ['cost', '--goal', id], 4);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.oversight_timing.voluntary_acceptance_span, null);
  assert.ok(result.oversight_timing.unknown.some(row => row.measure === 'voluntary_acceptance_span'));
  const text = spawnSync(process.execPath, [controller, '--workspace', root, '--now', at(4), 'cost', '--goal', id, '--text'], { encoding: 'utf8' });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /voluntary_acceptance_span\s+unknown/);
});

// verifies: B-ae66fe4b
test('digest retains every choice, provenance, amendments, ignored finding and pending obligation', () => {
  const nodes = Array.from({ length: 25 }, (_, i) => ({ id: `DEC-${i}`, type: 'decision', status: 'resolved', attributes: { question: `Question ${i}`, agent_resolution: { selected: 'Keep', rejected: [{ action: 'Drop', reason: 'delivery' }], assessment: 'EVD-1' } } }));
  nodes.push({ id: 'DEC-human', type: 'decision', status: 'resolved', attributes: { answered_by: 'Person', choice: 'Keep' } }, { id: 'DEC-pending', type: 'decision', status: 'pending', attributes: {} }, { id: 'FIND-ignored', type: 'finding', status: 'ignored', attributes: { adjudication: { rationale: 'retained' } } });
  const report = checkpointDigest({ id, status: 'active' }, { nodes }, [{ id: 'EVT-1', type: 'goal.amended', payload: { before: 'old', after: 'new' } }]);
  assert.equal(report.decisions.length, 27);
  assert.equal(report.decisions[0].provenance, 'agent');
  assert.equal(report.decisions[25].provenance, 'human');
  assert.equal(report.criterion_changes[0].before, 'old');
  assert.equal(report.ignored_findings.length, 1);
  assert.equal(report.unresolved_obligations[0].id, 'DEC-pending');
});

// verifies: B-26094854
test('missing history stays unknown and agent resolutions are excluded from human wait totals', () => {
  const root = fixture();
  const context = { processRoot, workspace: root, now: at(4), intent: 'read', flags: new Map() };
  const result = oversightTiming(context, id, []);
  assert.equal(result.checkpoint_wait, null);
  assert.equal(result.voluntary_acceptance_span, null);
  assert.equal(result.unknown.length, 2);
  const sheet = costSheet({ events: [], nodes: [{ type: 'decision', id: 'DEC-agent', created_at: at(0), attributes: { agent_resolution: { at: at(1) } } }], now: at(4) });
  assert.equal(sheet.human_wait.open, 0);
  assert.equal(sheet.human_wait.decisions.length, 0);
  mkdirSync(join(root, '.gdd/sessions'), { recursive: true });
  writeFileSync(join(root, '.gdd/sessions/events.jsonl'), 'unrecognized');
  assert.equal(oversightTiming(context, id, []).checkpoint_wait, null);
});

// verifies: B-ae66fe4b, B-67003c84
test('status and handoff honor due checkpoints and satisfied goals advertise voluntary acceptance with agent review entries', () => {
  const root = fixtureDir('checkpoint-status-');
  assert.equal(command(root, ['init']).ok, true);
  const behavior = command(root, ['behavior', 'capture', '--statement', 'Fixture broken.', '--applies-to', 'src/example.mjs', '--defect', 'Repair fixture']).behavior_id;
  const started = command(root, ['goal', 'start', '--title', 'Report fixture', '--outcome', 'Fixture works', '--success', 'Fixture passes', '--input-form', 'none|fixture accepts no external input', '--from-defect', behavior]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goal = started.goal_id;
  const session = command(root, ['session', 'start', '--goal', goal, '--interval-seconds', '60', '--approved-by', 'Fixture person']).session.session_id;
  const status = command(root, ['status', '--goal', goal], 1);
  assert.equal(status.ok, true, JSON.stringify(status));
  assert.equal(status.next.action, 'checkpoint_report');
  assert.equal(status.checkpoint.remaining_ms, 0);
  const handoff = command(root, ['handoff', '--goal', goal, '--json'], 1);
  assert.match(handoff.next.run, /session report --session/);
  assert.equal(handoff.next.session.end, false);
  assert.equal(handoff.decision_digest.full_record, `.gdd/goals/${goal}/events.jsonl`);
  const path = join(root, '.gdd/goals', goal);
  const snapshot = JSON.parse(readFileSync(join(path, 'goal.json')));
  snapshot.status = 'satisfied';
  writeFileSync(join(path, 'goal.json'), JSON.stringify(snapshot));
  const graph = JSON.parse(readFileSync(join(path, 'graph.json')));
  graph.nodes.push({ type: 'decision', id: 'DEC-fixture', status: 'resolved', attributes: { question: 'Keep delivery?', agent_resolution: { actor: 'Fixture agent', selected: 'Keep', rationale: 'Supported', rejected: [{ action: 'Drop', reason: 'loses delivery' }], proposal_id: 'PRO-fixture', assessment: 'EVD-fixture' } } });
  writeFileSync(join(path, 'graph.json'), JSON.stringify(graph));
  const satisfied = command(root, ['status', '--goal', goal], 1);
  assert.equal(satisfied.acceptance_available, true);
  const entry = satisfied.before_you_accept.entries.find(row => row.source === 'DEC-fixture');
  assert.equal(entry.kind, 'agent_decision');
  assert.match(entry.text, /Fixture agent/);
  assert.match(entry.text, /PRO-fixture, assessment EVD-fixture/);
  assert.doesNotMatch(entry.text, /answered.*unrecorded/);
  assert.ok(satisfied.before_you_accept.entries.some(row => row.kind === 'checkpoint' && row.source.includes(session)));
  writeFileSync(join(root, '.gdd/checkpoints.json'), '{');
  const files = walk(join(root, '.gdd'));
  const before = files.map(path => readFileSync(path));
  for (const extra of [[], ['--full']]) {
    const corrupt = command(root, ['status', '--goal', goal, ...extra], 1);
    assert.equal(corrupt.ok, true, JSON.stringify(corrupt));
    assert.equal(corrupt.checkpoint.wait_reason, 'invalid_value');
    assert.deepEqual(files.map(path => readFileSync(path)), before);
  }
});

// verifies: B-ae66fe4b
test('digest compares zoned instants and retains criteria and legacy agent choices', () => {
  const graph = { nodes: [{ type: 'success_criterion', id: 'SC-1', status: 'pending' }] };
  const events = [
    { id: 'EVT-1', type: 'goal.amended', timestamp: '2026-10-08T08:01:00-04:00', payload: { decision: { action: 'Preserve delivery', chose: 'Keep', reason: 'Supported' } } },
    { id: 'EVT-2', type: 'goal.amended', timestamp: '2026-10-08T13:00:00+02:00', payload: {} },
  ];
  const report = checkpointDigest({ id, status: 'active' }, graph, events, at(0));
  assert.deepEqual(report.criterion_changes.map(row => row.id), ['EVT-1']);
  assert.equal(report.decisions[0].provenance, 'agent');
  assert.equal(report.unresolved_obligations[0].id, 'SC-1');
});

// verifies: B-ae66fe4b
test('digest retains decision criterion mutations in event order and excludes answers without mutations', () => {
  const events = [
    { id: 'EVT-old', type: 'decision.answered', timestamp: at(0), payload: { amended: ['SC-0001'] } },
    { id: 'EVT-amend', type: 'goal.amended', timestamp: at(1), payload: { amended: ['CON-0001'] } },
    { id: 'EVT-narrow', type: 'decision.answered', timestamp: at(1), payload: { node_id: 'DEC-1', choice: 'Narrow the criterion', answered_by: 'Person', amended: ['SC-0001'] } },
    { id: 'EVT-file', type: 'decision.answered', timestamp: at(2), payload: { node_id: 'DEC-2', choice: 'File the remainder as defects', amended: ['SC-0002'], defects_filed: ['B-fixture'] } },
    { id: 'EVT-wording', type: 'decision.answered', timestamp: at(3), payload: { node_id: 'DEC-3', choice: 'Change the wording as proposed', wording_changed: { id: 'CON-0001', old: 'old', new: 'new' } } },
    { id: 'EVT-continue', type: 'decision.answered', timestamp: at(3), payload: { choice: 'Continue', amended: [] } },
    { id: 'EVT-unread', type: 'decision.answered', timestamp: at(3), payload: { choice: 'Change the wording as proposed' } },
    { id: 'EVT-unknown', type: 'unrecognized', timestamp: at(3), payload: { amended: ['SC-0001'] } },
    { id: 'EVT-empty', type: 'decision.answered', timestamp: at(3) },
  ];
  const report = checkpointDigest({ id, status: 'active' }, { nodes: [] }, events, at(1));
  assert.deepEqual(report.criterion_changes, events.slice(1, 5).map(event => ({ id: event.id, timestamp: event.timestamp, ...event.payload })));
  assert.deepEqual(checkpointDigest({ id, status: 'active' }, { nodes: [] }, events).criterion_changes.map(row => row.id), events.slice(0, 5).map(event => event.id));
});

// verifies: B-da39e2e2, B-ae66fe4b, B-ebfa5577, B-53f5909b, B-7aaef650
// verifies: B-43b04114
test('coordination enrolls new and existing goals without dispatch, preserving waits and checkpoint records', () => {
  for (const route of ['new', 'switch', 'decision']) {
    const root = fixtureDir('checkpoint-enrollment-');
    assert.equal(command(root, ['init']).ok, true);
    const behavior = command(root, ['behavior', 'capture', '--statement', 'Enrollment fixture broken.', '--applies-to', 'src/example.mjs', '--defect', 'Repair fixture']).behavior_id;
    const create = title => command(root, ['goal', 'start', '--title', title, '--outcome', 'Fixture works', '--success', 'Fixture passes', '--input-form', 'none|fixture accepts no external input', '--from-defect', behavior]);
    const first = create('Enrollment first');
    assert.equal(first.ok, true, JSON.stringify(first));
    const existing = route === 'new' ? null : create('Enrollment second');
    if (existing) assert.equal(existing.ok, true, JSON.stringify(existing));
    const started = command(root, ['session', 'start', '--goal', first.goal_id, '--interval-seconds', '600', '--approved-by', 'Fixture human']);
    assert.equal(started.ok, true, JSON.stringify(started));
    const session = started.session.session_id;
    const sessionPath = join(root, '.gdd/sessions', session, 'session.json');
    const original = JSON.parse(readFileSync(sessionPath));
    const selected = route === 'new' ? create('Enrollment second') : existing;
    const second = selected.goal_id;
    if (route === 'decision') {
      const before = readFileSync(sessionPath, 'utf8');
      assert.equal(command(root, ['status', '--goal', second], 1).ok, true);
      assert.equal(readFileSync(sessionPath, 'utf8'), before);
      const refused = command(root, ['decide', 'request', '--goal', second, '--question', 'Invalid request', '--trigger', 'unrecognized', '--option', 'Keep', '--option', 'Change'], 1);
      assert.equal(refused.ok, false);
      assert.equal(readFileSync(sessionPath, 'utf8'), before);
    }
    if (route === 'switch') assert.equal(command(root, ['goal', 'switch', '--goal', second]).ok, true);
    const requestArgs = ['decide', 'request', '--goal', second, '--question', 'Keep fixture?', '--trigger', 'destructive_or_irreversible_effect', '--option', 'Keep', '--option', 'Change'];
    const beforePreview = readFileSync(sessionPath, 'utf8');
    assert.equal(command(root, [...requestArgs, '--dry-run'], 1).ok, true);
    assert.equal(readFileSync(sessionPath, 'utf8'), beforePreview);
    if (route === 'decision') {
      const loader = join(root, 'fail-enrollment.mjs');
      writeFileSync(loader, "import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module'; const rename = fs.renameSync; let failed = false; fs.renameSync = (source, target) => { if (!failed && target.replace(/\\\\/g, '/').endsWith('/.gdd/sessions/events.jsonl')) { failed = true; throw new Error('Fixture enrollment write failure'); } return rename(source, target); }; syncBuiltinESMExports();");
      const goalPath = join(root, '.gdd/goals', second);
      const beforeGoal = ['goal.json', 'graph.json', 'goal.md', 'events.jsonl'].map(name => readFileSync(join(goalPath, name), 'utf8'));
      const historyPath = join(root, '.gdd/sessions/events.jsonl');
      const beforeHistory = readFileSync(historyPath, 'utf8');
      const failed = spawnSync(process.execPath, [controller, '--workspace', root, '--now', at(1), ...requestArgs], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: (process.env.NODE_OPTIONS || '') + ' --import=' + pathToFileURL(loader).href } });
      assert.notEqual(failed.status, 0);
      assert.match(failed.stderr, /Fixture enrollment write failure/);
      assert.equal(readFileSync(sessionPath, 'utf8'), beforePreview);
      assert.equal(readFileSync(historyPath, 'utf8'), beforeHistory);
      assert.deepEqual(['goal.json', 'graph.json', 'goal.md', 'events.jsonl'].map(name => readFileSync(join(goalPath, name), 'utf8')), beforeGoal);
    }
    const requested = command(root, requestArgs, 1);
    assert.equal(requested.ok, true, JSON.stringify(requested));
    const joined = JSON.parse(readFileSync(sessionPath));
    assert.deepEqual(joined.goal_ids, [first.goal_id, second]);
    for (const key of ['started_at', 'agreed_at', 'approved_by', 'stretch', 'interval_ms', 'authorization_operation', 'active_action', 'waits']) assert.deepEqual(joined[key], original[key], key);
    const eventPath = join(root, '.gdd/sessions/events.jsonl');
    const savedEvents = readFileSync(eventPath, 'utf8');
    assert.equal(command(root, requestArgs, 2).replayed, true);
    assert.equal(readFileSync(eventPath, 'utf8'), savedEvents);
    const waiting = command(root, ['session', 'status', '--session', session], 3);
    assert.equal(waiting.human_wait_ms, 120000);
    assert.equal(waiting.elapsed_working_ms, 60000);
    const report = command(root, ['session', 'report', '--session', session, '--full'], 3);
    assert.equal(report.records.length, 2);
    assert.equal(report.records[1].goal.id, second);
    assert.ok(report.goals[1].decision_digest.unresolved_obligations.some(row => row.id === requested.event.payload.node_id));
    for (const read of [['status'], ['handoff', '--json'], ['next']]) {
      const result = command(root, [...read, '--goal', second], 3);
      assert.equal(result.ok, true, JSON.stringify(result));
      if (read[0] === 'next') {
        assert.equal(result.session.end, result.action === 'answer_decision', JSON.stringify(result));
        assert.notEqual(result.action, 'checkpoint_report');
      } else assert.equal(result.checkpoint.elapsed_working_ms, 60000, JSON.stringify(result));
    }
    const answered = command(root, ['decide', 'answer', '--goal', second, '--node', requested.event.payload.node_id, '--choice', 'Keep', '--rationale', 'Preserve fixture', '--approved-by', 'Fixture human'], 3);
    assert.equal(answered.ok, true, JSON.stringify(answered));
    const after = command(root, ['session', 'status', '--session', session], 4);
    assert.equal(after.human_wait_ms, 120000);
    assert.equal(after.elapsed_working_ms, 120000);
    assert.equal(after.remaining_ms, 480000);
    const finalReport = command(root, ['session', 'report', '--session', session, '--full'], 4);
    assert.equal(finalReport.goals[1].decision_digest.decisions[0].provenance, 'human');
    assert.equal(JSON.parse(readFileSync(sessionPath)).active_action, null);
    const due = command(root, ['next', '--goal', second], 12);
    assert.equal(due.action, 'checkpoint_report');
    assert.equal(due.session.end, false);
  }
});

// verifies: B-da39e2e2, B-b65aa9ac
test('a reported checkpoint where the only goal waits on a person names the goal and the waiting decision', () => {
  const root = fixtureDir('checkpoint-waiting-names-');
  assert.equal(command(root, ['init']).ok, true);
  const behavior = command(root, ['behavior', 'capture', '--statement', 'Fixture broken.', '--applies-to', 'src/example.mjs', '--defect', 'Repair fixture']).behavior_id;
  const started = command(root, ['goal', 'start', '--title', 'Waiting fixture', '--outcome', 'Fixture works', '--success', 'Fixture passes', '--input-form', 'none|fixture accepts no external input', '--from-defect', behavior]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goal = started.goal_id;
  const session = command(root, ['session', 'start', '--goal', goal, '--interval-seconds', '60', '--approved-by', 'Fixture person']).session.session_id;
  assert.equal(command(root, ['session', 'report', '--session', session], 1).ok, true);
  const requested = command(root, ['decide', 'request', '--goal', goal, '--question', 'Does the scope stand?', '--trigger', 'destructive_or_irreversible_effect', '--option', 'Keep scope', '--option', 'Change scope'], 1);
  assert.equal(requested.ok, true, JSON.stringify(requested));
  const next = command(root, ['next', '--goal', goal], 1);
  assert.equal(next.action, 'checkpoint_report');
  assert.equal(next.reason, 'checkpoint_waiting');
  assert.equal(next.human_authorization_required, true);
  assert.deepEqual(next.waiting_goals, [goal]);
  assert.equal(next.node_ids.length, 1, JSON.stringify(next));
  assert.match(next.node_ids[0], /^DEC-/);
});
