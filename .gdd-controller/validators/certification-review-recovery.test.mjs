// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { recordChangeDirectly } from './recorded-change-fixture.mjs';
import { request, evidence, report, controller, gdd, fixture, graph, events, certificationReadyFixture } from "./certification-review-fixture.mjs";
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync } from 'node:fs';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

// verifies: B-7b5636b7
test('review carry retains explained disposition, certification sees it, and uncarry restores adjudication', () => {
  const { root, goalId } = fixture();
  const review = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_FINDINGS: '1' });
  const id = review.finding_ids[0];
  const behavior = gdd(root, ['behavior', 'capture', '--statement', 'Another fixture rule', '--applies-to', 'src/b.mjs']);
  assert.equal(gdd(root, ['finding', 'carry', '--goal', goalId, '--node', id, '--to-behavior', behavior.behavior_id, '--reason', 'Outside this goal; tracked as a catalog defect']).ok, true);
  const node = graph(root, goalId).nodes.find(n => n.id === id);
  assert.equal(node.attributes.adjudication?.disposition, 'carried');
  assert.match(node.attributes.adjudication.rationale, /Outside this goal/);
  assert.notEqual(gdd(root, ['next', '--goal', goalId]).action, 'adjudicate_finding');
  const certified = gdd(root, ['certify', 'run', '--goal', goalId], { ASSESS_DISPOSITION: 'carried', ASSESS_VERDICT: 'PASS' });
  assert.equal(certified.ok, true, JSON.stringify(certified));
  assert.match(readFileSync(join(root, '.gdd/brief-seen.txt'), 'utf8'), /Outside this goal/);
  assert.equal(gdd(root, ['finding', 'uncarry', '--goal', goalId, '--node', id]).ok, true);
  assert.equal(graph(root, goalId).nodes.find(n => n.id === id).attributes.adjudication, undefined);
  assert.equal(gdd(root, ['next', '--goal', goalId]).action, 'adjudicate_finding');
});

// verifies: B-7b5636b7, B-1b0a366b, B-82e2795b
test('receiving-goal cancellation restores pending review adjudication before and after acceptance', () => {
  for (const status of ['active', 'paused', 'satisfied', 'accepted']) {
    const { root, goalId } = fixture();
    const review = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_COUNT: '3' });
    const [id, elsewhere, fixed] = review.finding_ids;
    const target = gdd(root, ['goal', 'start', '--title', `Cancelled receiver ${status}`, '--outcome', 'Fixture receiver', '--success', 'Fixture observation', '--risk', 'lightweight', '--legacy-source', 'Cancellation regression fixture', '--approved-by', 'Test Approver']);
    assert.equal(target.ok, true, JSON.stringify(target));
    const behavior = gdd(root, ['behavior', 'capture', '--statement', 'Unrelated carry target', '--applies-to', 'src/elsewhere.mjs']);
    assert.equal(gdd(root, ['finding', 'carry', '--goal', goalId, '--node', id, '--to', target.goal_id, '--reason', 'Receiver owns the correction']).ok, true);
    assert.equal(gdd(root, ['finding', 'carry', '--goal', goalId, '--node', elsewhere, '--to-behavior', behavior.behavior_id]).ok, true);
    assert.equal(gdd(root, ['finding', 'resolve', '--goal', goalId, '--node', fixed, '--resolution', 'Independent fixture fix', '--evidence', 'Fixture regression']).ok, true);
    if (status === 'paused') assert.equal(gdd(root, ['goal', 'pause', '--goal', target.goal_id, '--reason', 'Fixture paused']).ok, true);
    if (['satisfied', 'accepted'].includes(status)) {
      assert.equal(gdd(root, ['evidence', 'record', '--goal', target.goal_id, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Fixture observation']).ok, true);
      const closed = gdd(root, ['goal', 'close', '--goal', target.goal_id]);
      assert.equal(closed.ok, true, JSON.stringify(closed));
    }
    if (status === 'accepted') {
      const accepted = gdd(root, ['goal', 'accept', '--goal', target.goal_id, '--approved-by', 'fixture-author']);
      assert.equal(accepted.ok, true, JSON.stringify(accepted));
      assert.equal(graph(root, goalId).nodes.find(n => n.id === id).attributes.adjudication.disposition, 'carried_resolved');
    }
    const before = graph(root, goalId);
    const cancel = ['goal', 'cancel', '--goal', target.goal_id, '--reason', 'Receiver cancelled'];
    assert.equal(gdd(root, cancel).code, 'human_authorization_required');
    assert.equal(gdd(root, [...cancel, '--dry-run']).ok, true);
    assert.deepEqual(graph(root, goalId), before);
    const cancelled = gdd(root, [...cancel, '--approved-by', 'fixture-author']);
    assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
    assert.deepEqual(cancelled.event.payload.carried_returned, [{ goal_id: goalId, finding_id: id }]);
    const after = graph(root, goalId);
    const node = after.nodes.find(n => n.id === id);
    assert.equal(node.status, 'pending', status);
    for (const attr of ['carried_to', 'carried_at', 'carry_reason', 'resolution', 'adjudication']) assert.equal(node.attributes[attr], undefined, `${status}: ${attr}`);
    for (const other of [elsewhere, fixed]) assert.deepEqual(after.nodes.find(n => n.id === other), before.nodes.find(n => n.id === other));
    assert.equal(gdd(root, ['next', '--goal', goalId]).action, 'adjudicate_finding');
    assert.ok(events(root, goalId).some(event => event.type === 'finding.carry_returned' && event.payload.finding_ids.includes(id)));
    assert.ok(events(root, goalId).some(event => event.type === 'finding.carried' && event.payload.node_id === id));
  }
});

function retirementFixture(status) {
  const { root, goalId } = fixture();
  const review = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_COUNT: '4' });
  const target = gdd(root, ['goal', 'start', '--title', 'Behavior establishing receiver', '--outcome', 'Fixture receiver', '--success', 'Fixture observation', '--risk', 'lightweight', '--legacy-source', 'Behavior retirement regression fixture', '--approved-by', 'Test Approver']);
  assert.equal(target.ok, true, JSON.stringify(target));
  const behaviorIds = ['first', 'second'].map(name => {
    const captured = gdd(root, ['behavior', 'capture', '--goal', target.goal_id, '--statement', `Receiver establishes ${name} rule`, '--applies-to', `src/${name}.mjs`]);
    assert.equal(captured.ok, true, JSON.stringify(captured));
    return captured.behavior_id;
  });
  const goalCarry = gdd(root, ['finding', 'carry', '--goal', goalId, '--node', review.finding_ids[2], '--to', target.goal_id, '--reason', 'Receiver owns separate repair']);
  assert.equal(goalCarry.ok, true, JSON.stringify(goalCarry));
  if (status !== 'active') {
    assert.equal(gdd(root, ['evidence', 'record', '--goal', target.goal_id, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Fixture receiver checked']).ok, true);
    const closed = gdd(root, ['goal', 'close', '--goal', target.goal_id]);
    assert.equal(closed.ok, true, JSON.stringify(closed));
  }
  if (status === 'accepted') assert.equal(gdd(root, ['goal', 'accept', '--goal', target.goal_id, '--approved-by', 'fixture-author']).ok, true);
  for (let i = 0; i < 2; i++) assert.equal(gdd(root, ['finding', 'carry', '--goal', goalId, '--node', review.finding_ids[i], '--to-behavior', behaviorIds[i]]).ok, true);
  assert.equal(gdd(root, ['finding', 'resolve', '--goal', goalId, '--node', review.finding_ids[3], '--resolution', 'Independent fixture fix', '--evidence', 'Fixture regression']).ok, true);
  return { root, goalId, targetId: target.goal_id, behaviorIds, findingIds: review.finding_ids };
}

// verifies: B-7b5636b7, B-7a5f84b4, B-1b0a366b
test('completed-goal cancellation resolves behavior carries while returning goal carries', () => {
  for (const status of ['active', 'satisfied', 'accepted']) {
    const { root, goalId, targetId, behaviorIds, findingIds } = retirementFixture(status);
    const before = graph(root, goalId);
    const beforeEvents = events(root, goalId);
    const behaviorBefore = behaviorIds.map(id => readFileSync(join(root, '.gdd/behaviors', `${id}.json`), 'utf8'));
    const cancel = ['goal', 'cancel', '--goal', targetId, '--reason', 'Withdraw receiver', '--operation-id', 'find47-cancellation'];
    const preview = gdd(root, [...cancel, '--dry-run']);
    assert.equal(preview.ok, true, JSON.stringify(preview));
    assert.deepEqual(graph(root, goalId), before);
    assert.deepEqual(events(root, goalId), beforeEvents);
    behaviorIds.forEach((id, i) => assert.equal(readFileSync(join(root, '.gdd/behaviors', `${id}.json`), 'utf8'), behaviorBefore[i]));
    const cancelled = gdd(root, [...cancel, '--approved-by', 'fixture-author']);
    assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
    const after = graph(root, goalId);
    behaviorIds.forEach((id, i) => {
      const behavior = JSON.parse(readFileSync(join(root, '.gdd/behaviors', `${id}.json`)));
      const node = after.nodes.find(n => n.id === findingIds[i]);
      if (status === 'active') {
        assert.equal(behavior.status, 'active');
        assert.ok(behavior.defect);
        assert.deepEqual(node, before.nodes.find(n => n.id === findingIds[i]));
      } else {
        assert.equal(behavior.status, 'retired');
        assert.equal(behavior.defect, undefined);
        assert.equal(node.status, 'resolved');
        assert.equal(node.attributes.carried_to, id);
        assert.equal(node.attributes.adjudication.disposition, 'carried_resolved');
        assert.match(node.attributes.resolution, /behavior retired/);
        assert.ok(events(root, goalId).some(e => e.type === 'finding.carry_resolved' && e.payload.finding_ids.includes(node.id)));
      }
    });
    assert.equal(after.nodes.find(n => n.id === findingIds[2]).status, 'pending');
    assert.deepEqual(after.nodes.find(n => n.id === findingIds[3]), before.nodes.find(n => n.id === findingIds[3]));
    assert.deepEqual(cancelled.event.payload.carried_returned, [{ goal_id: goalId, finding_id: findingIds[2] }]);
    assert.deepEqual(cancelled.event.payload.closed_carried, status === 'active' ? undefined : findingIds.slice(0, 2).map(finding_id => ({ goal_id: goalId, finding_id })));
    const next = gdd(root, ['next', '--goal', goalId]);
    assert.equal(next.action, 'adjudicate_finding');
    assert.deepEqual(next.node_ids, [findingIds[2]]);
  }
});

// verifies: B-7b5636b7, B-df169aee, B-1b0a366b
test('failed completed-goal cancellation rolls back every behavior and goal carry fan-out', { skip: process.getuid?.() === 0 }, () => {
  for (const failure of ['source-events', 'behavior-write', 'receiver-events']) {
    const { root, goalId, targetId, behaviorIds } = retirementFixture('satisfied');
    const paths = [goalId, targetId].flatMap(id => ['goal.json', 'graph.json', 'events.jsonl', 'goal.md'].map(name => join(root, '.gdd/goals', id, name)))
      .concat(behaviorIds.map(id => join(root, '.gdd/behaviors', `${id}.json`)));
    const before = paths.map(path => readFileSync(path, 'utf8'));
    const blocked = failure === 'behavior-write' ? join(root, '.gdd/behaviors') : join(root, '.gdd/goals', failure === 'source-events' ? goalId : targetId, 'events.jsonl');
    const winDirFault = process.platform === 'win32' && failure === 'behavior-write';
    let extraEnv = {};
    if (winDirFault) {
      const preload = join(root, 'behavior-write-fault.mjs');
      writeFileSync(preload, `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
        const prefix=${JSON.stringify(blocked + sep)};const write=fs.writeFileSync,open=fs.openSync,rename=fs.renameSync;
        const deny=(p)=>{if(String(p).startsWith(prefix)&&!fs.existsSync(p))throw Object.assign(new Error('EPERM: operation not permitted, open \\''+String(p)+'\\''),{code:'EPERM'});};
        const isWrite=(f)=>typeof f==='number'?(f&3)!==0:typeof f==='string'&&/[wa+]/.test(f);
        fs.writeFileSync=function(p,...r){deny(p);return write.call(this,p,...r);};
        fs.openSync=function(p,...r){if(isWrite(r[0]))deny(p);return open.call(this,p,...r);};
        fs.renameSync=function(a,b,...r){deny(a);deny(b);return rename.call(this,a,b,...r);};syncBuiltinESMExports();`);
      extraEnv = { NODE_OPTIONS: '--import=' + pathToFileURL(preload).href };
    } else {
      chmodSync(blocked, failure === 'behavior-write' ? 0o555 : 0o444);
    }
    let refused;
    try {
      refused = gdd(root, ['goal', 'cancel', '--goal', targetId, '--reason', 'Withdraw receiver', '--approved-by', 'fixture-author'], extraEnv);
    } finally {
      if (!winDirFault) chmodSync(blocked, failure === 'behavior-write' ? 0o755 : 0o644);
    }
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.code, failure === 'source-events' ? 'carried_rollback_incomplete' : 'cancel_failed', JSON.stringify(refused));
    assert.equal(refused.details.goal_id, targetId);
    assert.match(refused.details.error, process.platform === 'win32' ? /EPERM/ : /EACCES/);
    if (failure === 'source-events') {
      const writeError = process.platform === 'win32'
        ? `EPERM: operation not permitted, open '${blocked}'`
        : `EACCES: permission denied, open '${blocked}'`;
      const unrestored = [{ goal_id: goalId, file: 'events', path: blocked, error: writeError }];
      assert.equal(refused.details.cause, 'carried_rollback_incomplete');
      assert.deepEqual(refused.details.restored, []);
      assert.deepEqual(refused.details.unrestored, unrestored);
      const sourceReport = refused.details.cause_details;
      assert.equal(sourceReport.goal_id, goalId);
      assert.equal(sourceReport.cause, 'rollback_incomplete');
      assert.deepEqual(sourceReport.restored, []);
      assert.deepEqual(sourceReport.unrestored, unrestored);
      assert.deepEqual(sourceReport.cause_details, {
        goal_id: goalId, write_error: writeError, restored: ['goal', 'graph', 'document'],
        unrestored: [{ file: 'events', path: blocked, error: writeError }],
      });
    } else {
      // These failures restore exact bytes, retaining the clean cancel contract.
      assert.equal(refused.details.cause, undefined);
      assert.equal(refused.details.unrestored, undefined);
      assert.match(refused.message, /the goal is unchanged/);
      if (failure === 'receiver-events') assert.ok(refused.details.error.includes(blocked));
      else assert.ok(refused.details.error.includes(blocked + sep));
    }
    paths.forEach((path, i) => assert.equal(readFileSync(path, 'utf8'), before[i], `${failure}: ${path}`));
  }
});

// verifies: B-7b5636b7, B-c90c9fc0
test('returned transfers expose adjudication on satisfied and accepted source goals', () => {
  for (const sourceStatus of ['satisfied', 'accepted']) {
    for (const returnPath of ['cancel-active', 'cancel-accepted', 'uncarry']) {
      const { root, goalId } = fixture();
      const review = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_FINDINGS: '1' });
      const id = review.finding_ids[0];
      const target = gdd(root, ['goal', 'start', '--title', 'Returned transfer receiver', '--outcome', 'Fixture receiver', '--success', 'Fixture observation', '--risk', 'lightweight', '--legacy-source', 'Returned transfer regression fixture', '--approved-by', 'Test Approver']);
      assert.equal(target.ok, true, JSON.stringify(target));
      assert.equal(gdd(root, ['finding', 'carry', '--goal', goalId, '--node', id, '--to', target.goal_id, '--reason', 'Receiver owns the correction']).ok, true);
      const source = JSON.parse(readFileSync(join(root, '.gdd/goals', goalId, 'goal.json')));
      assert.equal(gdd(root, ['behavior', 'amend', '--behavior', source.origin.defect_behavior_id, '--statement', 'Fixture root now correct', '--resolves-defect', '--approved-by', 'fixture-author']).ok, true);
      assert.equal(gdd(root, ['evidence', 'record', '--goal', goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Fixture criterion checked']).ok, true);
      const certified = gdd(root, ['certify', 'run', '--goal', goalId], { ASSESS_DISPOSITION: 'carried', ASSESS_VERDICT: 'PASS' });
      assert.equal(certified.ok, true, JSON.stringify(certified));
      const recorded = gdd(root, ['evidence', 'record', '--goal', goalId, '--subject', goalId, '--kind', 'certification', '--verdict', 'pass', '--summary', 'Transfer independently assessed', '--producer', 'coder', '--certifier', 'fixture', '--basis', 'verified', '--transcript-fingerprint', certified.transcript_fingerprint]);
      assert.equal(recorded.ok, true, JSON.stringify(recorded));
      const closed = gdd(root, ['goal', 'close', '--goal', goalId]);
      assert.equal(closed.ok, true, JSON.stringify(closed));
      if (sourceStatus === 'accepted') {
        const accepted = gdd(root, ['goal', 'accept', '--goal', goalId, '--approved-by', 'fixture-author']);
        assert.equal(accepted.ok, true, JSON.stringify(accepted));
      }
      assert.equal(gdd(root, ['next', '--goal', goalId]).action, 'none');
      if (returnPath === 'cancel-accepted') {
        assert.equal(gdd(root, ['evidence', 'record', '--goal', target.goal_id, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Fixture receiver checked']).ok, true);
        assert.equal(gdd(root, ['goal', 'close', '--goal', target.goal_id]).ok, true);
        assert.equal(gdd(root, ['goal', 'accept', '--goal', target.goal_id, '--approved-by', 'fixture-author']).ok, true);
      }
      const returned = returnPath === 'uncarry'
        ? gdd(root, ['finding', 'uncarry', '--goal', goalId, '--node', id])
        : gdd(root, ['goal', 'cancel', '--goal', target.goal_id, '--reason', 'Receiver cancelled', '--approved-by', 'fixture-author']);
      assert.equal(returned.ok, true, JSON.stringify(returned));
      const next = gdd(root, ['next', '--goal', goalId]);
      assert.equal(next.action, 'adjudicate_finding', `${sourceStatus}: ${returnPath}: ${JSON.stringify(next)}`);
      assert.deepEqual(next.node_ids, [id]);
      assert.equal(next.capability, 'implement');
      assert.equal(next.human_authorization_required, false);
      assert.equal(JSON.parse(readFileSync(join(root, '.gdd/goals', goalId, 'goal.json'))).status, sourceStatus);
      const resolved = gdd(root, ['finding', 'resolve', '--goal', goalId, '--node', id, '--resolution', 'Returned finding repaired', '--evidence', 'Fixture regression checked']);
      assert.equal(resolved.ok, true, JSON.stringify(resolved));
      const assessment = gdd(root, ['next', '--goal', goalId]);
      assert.equal(assessment.action, 'produce_evidence');
      assert.equal(assessment.run, `./gdd certify run --goal ${goalId}`);
      const incomplete = gdd(root, ['certify', 'run', '--goal', goalId], { ASSESS_DISPOSITION: 'fixed', REPORT_MODE: 'early-stop' });
      assert.equal(incomplete.code, 'certification_report_incomplete', JSON.stringify(incomplete));
      const correction = gdd(root, ['next', '--goal', goalId]);
      assert.equal(correction.action, 'correct_certification_report');
      assert.equal(correction.run, `./gdd certify run --goal ${goalId} --correct-report ${incomplete.details.transcript_fingerprint}`);
      assert.equal(correction.role, 'certifier');
      assert.equal(correction.human_authorization_required, false);
      const corrected = gdd(root, ['certify', 'run', '--goal', goalId, '--correct-report', incomplete.details.transcript_fingerprint], { ASSESS_DISPOSITION: 'fixed', ASSESS_VERDICT: 'PASS' });
      assert.equal(corrected.verdict, 'PASS', JSON.stringify(corrected));
      assert.equal(gdd(root, ['next', '--goal', goalId]).action, 'none');
    }
  }
});

// verifies: B-08aedf05, B-7b5636b7, B-c90c9fc0
test('completed goal and work initial reviews expose correction, fresh review exits and assessment before terminal recovery', () => {
  for (const status of ['satisfied', 'accepted']) {
    for (const work of [false, true]) {
      for (const exit of ['correct', 'stale', 'unavailable']) {
        const { root } = fixture();
        const start = gdd(root, ['goal', 'start', '--title', 'Imported completed review', '--outcome', 'Imported purpose', '--success', 'Imported check', '--risk', 'lightweight', '--legacy-source', 'Historical completed goal', '--approved-by', 'Test Approver']);
        const goalId = start.goal_id;
        let workId;
        if (work) {
          workId = gdd(root, ['work', 'add', '--goal', goalId, '--title', 'Imported work', '--kind', 'engineering', '--capability', 'implement']).event.payload.node_id;
          assert.equal(gdd(root, ['work', 'start', '--goal', goalId, '--node', workId]).ok, true);
          assert.equal(gdd(root, ['work', 'done', '--satisfies', 'SC-0001', '--claim', 'fixture work delivering the criterion this test asserts on', '--goal', goalId, '--node', workId]).ok, true);
        }
        assert.equal(gdd(root, ['evidence', 'record', '--goal', goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Imported check holds']).ok, true);
        assert.equal(gdd(root, ['goal', 'close', '--goal', goalId]).ok, true);
        if (status === 'accepted') assert.equal(gdd(root, ['goal', 'accept', '--goal', goalId, '--approved-by', 'fixture-author']).ok, true);
        const args = ['certify', 'run', '--goal', goalId, ...(work ? ['--work', workId] : [])];
        const expectedRun = `./gdd certify run --goal ${goalId}${work ? ` --work ${workId}` : ''}`;
        const incomplete = gdd(root, args, { REPORT_MODE: 'early-stop' });
        assert.equal(incomplete.code, 'certification_report_incomplete', JSON.stringify(incomplete));
        const next = gdd(root, ['next', '--goal', goalId]);
        assert.equal(next.action, 'correct_certification_report');
        assert.equal(next.run, expectedRun + ' --correct-report ' + incomplete.details.transcript_fingerprint);
        assert.equal(next.role, 'certifier');
        assert.equal(next.human_authorization_required, false);
        assert.ok(next.ladder.length);
        assert.deepEqual(next.session, { end: false });
        assert.equal(gdd(root, args).code, 'report_correction_required');
        if (exit === 'stale') {
          writeFileSync(join(root, 'changed.txt'), 'Changed product bytes');
          assert.equal(gdd(root, ['behavior', 'capture', '--goal', goalId, '--statement', 'Changed product bytes are recorded', '--applies-to', 'changed.txt', '--file-grain', 'changed.txt|a plain data file with no declaration that decides a rule on its own']).ok, true);
        }
        if (exit === 'unavailable') writeFileSync(join(root, incomplete.details.report_path), '{}');
        const correction = gdd(root, [...args, '--correct-report', incomplete.details.transcript_fingerprint]);
        if (exit !== 'correct') {
          assert.equal(correction.code, exit === 'stale' ? 'certification_report_stale' : 'report_unavailable', JSON.stringify(correction));
          const fresh = gdd(root, ['next', '--goal', goalId]);
          assert.equal(fresh.action, 'produce_evidence');
          assert.equal(fresh.run, expectedRun);
          const rerun = gdd(root, args);
          assert.equal(rerun.phase, 'review');
          assert.equal(rerun.verdict, 'PASS');
          assert.equal(rerun.single_pass, true);
        } else {
          assert.equal(correction.phase, 'review', JSON.stringify(correction));
          assert.equal(correction.verdict, 'PASS', JSON.stringify(correction));
          assert.equal(correction.single_pass, true);
        }
        assert.equal(gdd(root, ['next', '--goal', goalId]).action, 'none');
        assert.equal(JSON.parse(readFileSync(join(root, '.gdd/goals', goalId, 'goal.json'))).status, status);
      }
    }
  }
});

// verifies: B-c90c9fc0, B-08aedf05, B-7b5636b7
test('review recovery preserves decision priority, ordinary selection metadata and stopped goals', () => {
  const { root, goalId } = fixture();
  const incomplete = gdd(root, ['certify', 'run', '--goal', goalId], { REPORT_MODE: 'early-stop' });
  assert.equal(incomplete.code, 'certification_report_incomplete');
  const ordinary = gdd(root, ['next', '--goal', goalId]);
  const goalPath = join(root, '.gdd/goals', goalId, 'goal.json');
  const original = JSON.parse(readFileSync(goalPath));
  for (const status of ['satisfied', 'accepted']) {
    writeFileSync(goalPath, JSON.stringify({ ...original, status }));
    assert.deepEqual(gdd(root, ['next', '--goal', goalId]), ordinary);
  }
  for (const status of ['paused', 'cancelled', 'migrated']) {
    writeFileSync(goalPath, JSON.stringify({ ...original, status }));
    const stopped = gdd(root, ['next', '--goal', goalId]);
    assert.equal(stopped.action, 'none');
    assert.equal(stopped.run, null);
    assert.equal(stopped.role, null);
    assert.deepEqual(stopped.ladder, []);
    assert.deepEqual(stopped.session, { end: false });
  }
  writeFileSync(goalPath, JSON.stringify(original));
  const requested = gdd(root, ['decide', 'request', '--goal', goalId, '--question', 'Does the review scope stand?', '--trigger', 'material_intent_change', '--option', 'Keep scope', '--option', 'Change scope']);
  assert.equal(requested.ok, true, JSON.stringify(requested));
  for (const status of ['active', 'satisfied', 'accepted']) {
    writeFileSync(goalPath, JSON.stringify({ ...original, status }));
    const decision = gdd(root, ['next', '--goal', goalId]);
    assert.equal(decision.action, 'correct_decision_proposal');
    assert.equal(decision.human_authorization_required, false);
    assert.match(decision.run, /run --role planner/);
    assert.equal(decision.session.end, false);
  }
});

function completedResidualReview(status, work, disposition) {
  const { root } = fixture();
  const start = gdd(root, ['goal', 'start', '--title', 'Completed residual review', '--outcome', 'Residual review purpose', '--success', 'Residual check', '--risk', 'lightweight', '--legacy-source', 'Historical completed goal', '--approved-by', 'Test Approver']);
  const goalId = start.goal_id;
  assert.equal(start.ok, true, JSON.stringify(start));
  let workId;
  if (work) {
    workId = gdd(root, ['work', 'add', '--goal', goalId, '--title', 'Completed residual work', '--kind', 'engineering', '--capability', 'implement']).event.payload.node_id;
    assert.equal(gdd(root, ['work', 'start', '--goal', goalId, '--node', workId]).ok, true);
    assert.equal(gdd(root, ['work', 'done', '--satisfies', 'SC-0001', '--claim', 'fixture work delivering the criterion this test asserts on', '--goal', goalId, '--node', workId]).ok, true);
  }
  assert.equal(gdd(root, ['evidence', 'record', '--goal', goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Historical check holds']).ok, true);
  assert.equal(gdd(root, ['goal', 'close', '--goal', goalId]).ok, true);
  if (status === 'accepted') assert.equal(gdd(root, ['goal', 'accept', '--goal', goalId, '--approved-by', 'fixture-author']).ok, true);
  const args = ['certify', 'run', '--goal', goalId, ...(work ? ['--work', workId] : [])];
  const review = gdd(root, args, { REVIEW_FINDINGS: '1' });
  assert.equal(review.ok, true, JSON.stringify(review));
  const id = review.finding_ids[0];
  if (disposition === 'fixed') {
    assert.equal(gdd(root, ['finding', 'resolve', '--goal', goalId, '--node', id, '--resolution', 'Claimed fixture repair', '--evidence', 'Fixture regression']).ok, true);
  } else if (disposition === 'waived') {
    const decision = gdd(root, ['decide', 'request', '--goal', goalId, '--question', 'Accept this review risk?', '--trigger', 'risk_acceptance_or_control_waiver', '--option', 'accept', '--option', 'reject']);
    assert.equal(decision.ok, true, JSON.stringify(decision));
    const decisionId = decision.event.payload.node_id;
    assert.equal(gdd(root, ['decide', 'answer', '--goal', goalId, '--node', decisionId, '--choice', 'accept', '--rationale', 'Accept fixture risk', '--approved-by', 'fixture-author']).ok, true);
    assert.equal(gdd(root, ['finding', 'waive', '--goal', goalId, '--node', id, '--decision', decisionId, '--approved-by', 'fixture-author']).ok, true);
  } else {
    const behavior = gdd(root, ['behavior', 'capture', '--statement', 'Residual carry target', '--applies-to', 'src/residual.mjs']);
    assert.equal(gdd(root, ['finding', 'carry', '--goal', goalId, '--node', id, '--to-behavior', behavior.behavior_id, '--reason', 'Target owns the reported repair']).ok, true);
    if (disposition === 'carried_resolved') assert.equal(gdd(root, ['behavior', 'amend', '--behavior', behavior.behavior_id, '--statement', 'Residual target corrected', '--resolves-defect']).ok, true);
  }
  assert.equal(graph(root, goalId).nodes.find(node => node.id === id).attributes.adjudication.disposition, disposition);
  const failed = gdd(root, args, { ASSESS_DISPOSITION: 'still_failing', ASSESS_VERDICT: 'FAIL', KNOWN_COVERAGE: '1', IMPACT_TARGET: goalId });
  assert.equal(failed.verdict, 'FAIL', JSON.stringify(failed));
  const next = gdd(root, ['next', '--goal', goalId]);
  assert.equal(next.action, 'produce_evidence', JSON.stringify(next));
  assert.equal(next.run, `./gdd certify run --goal ${goalId}${work ? ` --work ${workId}` : ''}`);
  assert.equal(next.role, 'certifier');
  assert.equal(next.human_authorization_required, false);
  assert.deepEqual(next.session, { end: false });
  assert.equal(JSON.parse(readFileSync(join(root, '.gdd/goals', goalId, 'goal.json'))).status, status);
  if (disposition === 'fixed') {
    const eventPath = join(root, '.gdd/goals', goalId, 'events.jsonl');
    const originalEvents = readFileSync(eventPath, 'utf8');
    // An assessment can remain current before its FAIL answer is written.
    writeFileSync(eventPath, events(root, goalId).filter(event => event.type !== 'certification.answered').map(event => JSON.stringify(event)).join('\n') + '\n');
    assert.equal(gdd(root, ['next', '--goal', goalId]).run, next.run);
    // Retained effective FAIL also blocks when the aggregate is absent.
    writeFileSync(eventPath, originalEvents);
    writeFileSync(eventPath, events(root, goalId).map(event => {
      if (event.type === 'certification.assessed') delete event.payload.failing;
      return JSON.stringify(event);
    }).join('\n') + '\n');
    assert.equal(gdd(root, ['next', '--goal', goalId]).run, next.run);
    writeFileSync(eventPath, originalEvents);
  }
  let recoveryArgs = args;
  if (work && disposition === 'fixed') {
    recoveryArgs = ['certify', 'run', '--goal', goalId];
    assert.equal(gdd(root, recoveryArgs).phase, 'review');
    const wholeGoalFail = gdd(root, recoveryArgs, { ASSESS_DISPOSITION: 'still_failing', ASSESS_VERDICT: 'FAIL', KNOWN_COVERAGE: '1', IMPACT_TARGET: goalId });
    assert.equal(wholeGoalFail.verdict, 'FAIL', JSON.stringify(wholeGoalFail));
    // Explicit goal assessment supersedes the nested review and owns recovery.
    assert.equal(gdd(root, ['next', '--goal', goalId]).run, `./gdd certify run --goal ${goalId}`);
  }
  const passed = gdd(root, recoveryArgs, { ASSESS_DISPOSITION: disposition, ASSESS_VERDICT: 'PASS', IMPACT_TARGET: goalId });
  assert.equal(passed.verdict, 'PASS', JSON.stringify(passed));
  assert.equal(gdd(root, ['next', '--goal', goalId]).action, 'none');
}

// verifies: B-c90c9fc0, B-7b5636b7, B-a1038377
test('completed satisfied goal residual FAIL remains actionable after fixed', () => completedResidualReview('satisfied', false, 'fixed'));

// verifies: B-c90c9fc0, B-7b5636b7, B-a1038377
test('completed satisfied goal residual FAIL remains actionable after carried', () => completedResidualReview('satisfied', false, 'carried'));

// verifies: B-c90c9fc0, B-7b5636b7, B-a1038377
test('completed satisfied goal residual FAIL remains actionable after carried_resolved', () => completedResidualReview('satisfied', false, 'carried_resolved'));

// verifies: B-c90c9fc0, B-7b5636b7, B-a1038377
test('completed satisfied goal residual FAIL remains actionable after waived', () => completedResidualReview('satisfied', false, 'waived'));

// verifies: B-c90c9fc0, B-7b5636b7, B-a1038377
test('completed satisfied work residual FAIL remains actionable after fixed', () => completedResidualReview('satisfied', true, 'fixed'));

// verifies: B-c90c9fc0, B-7b5636b7, B-a1038377
test('completed satisfied work residual FAIL remains actionable after carried', () => completedResidualReview('satisfied', true, 'carried'));

// verifies: B-c90c9fc0, B-7b5636b7, B-a1038377
test('completed satisfied work residual FAIL remains actionable after carried_resolved', () => completedResidualReview('satisfied', true, 'carried_resolved'));

// verifies: B-c90c9fc0, B-7b5636b7, B-a1038377
test('completed satisfied work residual FAIL remains actionable after waived', () => completedResidualReview('satisfied', true, 'waived'));

// verifies: B-c90c9fc0, B-7b5636b7, B-a1038377
test('completed accepted goal residual FAIL remains actionable after fixed', () => completedResidualReview('accepted', false, 'fixed'));

// verifies: B-c90c9fc0, B-7b5636b7, B-a1038377
test('completed accepted goal residual FAIL remains actionable after carried', () => completedResidualReview('accepted', false, 'carried'));

// verifies: B-c90c9fc0, B-7b5636b7, B-a1038377
test('completed accepted goal residual FAIL remains actionable after carried_resolved', () => completedResidualReview('accepted', false, 'carried_resolved'));

// verifies: B-c90c9fc0, B-7b5636b7, B-a1038377
test('completed accepted goal residual FAIL remains actionable after waived', () => completedResidualReview('accepted', false, 'waived'));

// verifies: B-c90c9fc0, B-7b5636b7, B-a1038377
test('completed accepted work residual FAIL remains actionable after fixed', () => completedResidualReview('accepted', true, 'fixed'));

// verifies: B-c90c9fc0, B-7b5636b7, B-a1038377
test('completed accepted work residual FAIL remains actionable after carried', () => completedResidualReview('accepted', true, 'carried'));

// verifies: B-c90c9fc0, B-7b5636b7, B-a1038377
test('completed accepted work residual FAIL remains actionable after carried_resolved', () => completedResidualReview('accepted', true, 'carried_resolved'));

// verifies: B-c90c9fc0, B-7b5636b7, B-a1038377
test('completed accepted work residual FAIL remains actionable after waived', () => completedResidualReview('accepted', true, 'waived'));


// verifies: B-7b5636b7
test('historical carry recovery preserves provenance and never fabricates repair or waiver', () => {
  const { root, goalId } = fixture();
  const review = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_COUNT: '3' });
  const [id, unresolved, waived] = review.finding_ids;
  const captured = gdd(root, ['behavior', 'capture', '--statement', 'Historical target', '--applies-to', 'src/history.mjs']);
  assert.equal(gdd(root, ['finding', 'carry', '--goal', goalId, '--node', id, '--to-behavior', captured.behavior_id, '--reason', 'Track this observation outside the source scope']).ok, true);
  const snapshotPath = join(root, '.gdd/goals', goalId, 'graph.json');
  const old = graph(root, goalId);
  delete old.nodes.find(n => n.id === id).attributes.adjudication;
  writeFileSync(snapshotPath, JSON.stringify(old));
  assert.match(gdd(root, ['next', '--goal', goalId]).reason, /finding recover/);
  assert.equal(gdd(root, ['finding', 'recover', '--goal', goalId, '--node', id]).ok, true);
  const recovered = graph(root, goalId).nodes.find(n => n.id === id);
  assert.equal(recovered.attributes.adjudication.disposition, 'carried');
  assert.equal(recovered.attributes.carried_to, captured.behavior_id);
  assert.equal(gdd(root, ['finding', 'recover', '--goal', goalId, '--node', unresolved]).code, 'invalid_value');
  const fake = graph(root, goalId);
  const fakeNode = fake.nodes.find(n => n.id === waived);
  fakeNode.status = 'waived';
  fakeNode.attributes.waived_by_decision = 'DEC-invented';
  writeFileSync(snapshotPath, JSON.stringify(fake));
  const before = readFileSync(snapshotPath, 'utf8');
  assert.equal(gdd(root, ['finding', 'recover', '--goal', goalId, '--node', waived]).code, 'invalid_value');
  assert.equal(readFileSync(snapshotPath, 'utf8'), before);
});

// verifies: B-7b5636b7
test('carried review resolves with its behavior and historical resolution can recover honestly', () => {
  const { root, goalId } = fixture();
  const review = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_FINDINGS: '1' });
  const id = review.finding_ids[0];
  const behavior = gdd(root, ['behavior', 'capture', '--statement', 'Resolved target', '--applies-to', 'src/resolved.mjs']);
  assert.equal(gdd(root, ['finding', 'carry', '--goal', goalId, '--node', id, '--to-behavior', behavior.behavior_id]).ok, true);
  const amended = gdd(root, ['behavior', 'amend', '--behavior', behavior.behavior_id, '--statement', 'Resolved target now correct', '--resolves-defect', '--approved-by', 'fixture-author']);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  const old = graph(root, goalId);
  const node = old.nodes.find(n => n.id === id);
  assert.equal(node.status, 'resolved');
  assert.equal(node.attributes.adjudication.disposition, 'carried_resolved');
  assert.notEqual(node.attributes.adjudication.disposition, 'fixed');
  delete node.attributes.adjudication;
  writeFileSync(join(root, '.gdd/goals', goalId, 'graph.json'), JSON.stringify(old));
  assert.equal(gdd(root, ['finding', 'recover', '--goal', goalId, '--node', id]).ok, true);
  assert.equal(graph(root, goalId).nodes.find(n => n.id === id).attributes.adjudication.disposition, 'carried_resolved');
});

// verifies: B-7b5636b7
test('goal carry, retarget and authorized waiver retain dispositions and waiver recovery retains authority', () => {
  const { root, goalId } = fixture();
  const review = gdd(root, ['certify', 'run', '--goal', goalId], { REVIEW_COUNT: '2' });
  const [id, waived] = review.finding_ids;
  const defect = gdd(root, ['behavior', 'capture', '--statement', 'Receiving goal defect', '--applies-to', 'src/target.mjs', '--defect', 'Needs correction']);
  const target = gdd(root, ['goal', 'start', '--title', 'Receiving goal', '--outcome', 'Fix elsewhere', '--success', 'Works', '--from-defect', defect.behavior_id, '--input-form', 'none|No uncontrolled inputs']);
  assert.equal(target.ok, true, JSON.stringify(target));
  assert.equal(gdd(root, ['finding', 'carry', '--goal', goalId, '--node', id, '--to', target.goal_id, '--reason', 'Receiving goal owns this separate scope']).ok, true);
  assert.equal(graph(root, goalId).nodes.find(n => n.id === id).attributes.adjudication.disposition, 'carried');
  assert.equal(gdd(root, ['finding', 'carry', '--goal', goalId, '--node', id, '--to-behavior', defect.behavior_id, '--reason', 'Catalog defect owns the remaining correction']).ok, true);
  assert.match(graph(root, goalId).nodes.find(n => n.id === id).attributes.adjudication.evidence[0], new RegExp(defect.behavior_id));
  assert.equal(gdd(root, ['finding', 'waive', '--goal', goalId, '--node', waived]).code, 'human_authorization_required');
  const decision = gdd(root, ['decide', 'request', '--goal', goalId, '--question', 'Accept this risk?', '--trigger', 'risk_acceptance_or_control_waiver', '--option', 'accept', '--option', 'reject']);
  const decisionId = decision.event.payload.node_id;
  assert.equal(gdd(root, ['decide', 'answer', '--goal', goalId, '--node', decisionId, '--choice', 'accept', '--rationale', 'Accept the documented fixture risk', '--approved-by', 'fixture-author']).ok, true);
  const waiver = gdd(root, ['finding', 'waive', '--goal', goalId, '--node', waived, '--decision', decisionId, '--approved-by', 'fixture-author']);
  assert.equal(waiver.ok, true, JSON.stringify(waiver));
  const old = graph(root, goalId);
  const node = old.nodes.find(n => n.id === waived);
  assert.equal(node.attributes.adjudication.disposition, 'waived');
  assert.match(node.attributes.adjudication.rationale, /fixture-author/);
  delete node.attributes.adjudication;
  writeFileSync(join(root, '.gdd/goals', goalId, 'graph.json'), JSON.stringify(old));
  assert.equal(gdd(root, ['finding', 'recover', '--goal', goalId, '--node', waived]).ok, true);
  assert.equal(graph(root, goalId).nodes.find(n => n.id === waived).attributes.adjudication.disposition, 'waived');
});

// verifies: B-df169aee, B-7a5f84b4
test('cancellation reports every residual source, catalog and projection restore after receiver failure', () => {
  for (const failure of ['clean', 'graph.json', 'goal.json', 'events.jsonl', 'goal.md', 'behavior', 'counterpart']) {
    const { root, goalId, targetId, behaviorIds } = retirementFixture('satisfied');
    const other = gdd(root, ['behavior', 'capture', '--statement', 'Cancellation counterpart retains its conflict', '--applies-to', 'src/first.mjs']).behavior_id;
    assert.equal(gdd(root, ['behavior', 'report-conflict', '--goal', goalId, '--behavior', behaviorIds[0], '--with', other, '--kind', 'contradiction', '--report', 'Synthetic opposed rules']).ok, true);
    // This sibling records the same path and must get its projection back too.
    assert.equal(gdd(root, ['work', 'add', '--goal', goalId, '--title', 'Observe governed path', '--capability', 'document']).ok, true);
    assert.equal(gdd(root, ['work', 'start', '--goal', goalId, '--node', 'WORK-0001']).ok, true);
    assert.equal(gdd(root, ['work', 'done', '--satisfies', 'SC-0001', '--claim', 'fixture work delivering the criterion this test asserts on', '--goal', goalId, '--node', 'WORK-0001']).ok, true);
    recordChangeDirectly(gdd, root, goalId, 'WORK-0001', ['src/first.mjs']);
    const files = [goalId, targetId].flatMap(id => ['goal.json', 'graph.json', 'events.jsonl', 'goal.md'].map(name => join(root, '.gdd/goals', id, name)))
      .concat([...behaviorIds, other].map(id => join(root, '.gdd/behaviors', id + '.json')));
    const before = new Map(files.map(path => [path, readFileSync(path, 'utf8')]));
    const receiver = join(root, '.gdd/goals', targetId, 'goal.json');
    const blocked = failure === 'clean' ? '' : failure === 'behavior' ? join(root, '.gdd/behaviors', behaviorIds[0] + '.json')
      : failure === 'counterpart' ? join(root, '.gdd/behaviors', other + '.json') : join(root, '.gdd/goals', goalId, failure);
    const preload = join(root, 'cancel-fault.mjs');
    writeFileSync(preload, `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
      let failed=false;const rename=fs.renameSync,write=fs.writeFileSync;
      fs.renameSync=function(a,b,...rest){if(!failed&&String(b)===${JSON.stringify(receiver)}){failed=true;throw Object.assign(new Error('injected receiver EIO'),{code:'EIO'});}return rename.call(this,a,b,...rest);};
      fs.writeFileSync=function(p,...rest){if(failed&&String(p)===${JSON.stringify(blocked)})throw Object.assign(new Error('injected restoration EIO'),{code:'EIO'});return write.call(this,p,...rest);};syncBuiltinESMExports();`);
    const result = gdd(root, ['goal', 'cancel', '--goal', targetId, '--approved-by', 'fixture-author', '--reason', 'Test cancellation rollback'], { NODE_OPTIONS: '--import=' + pathToFileURL(preload).href });
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.equal(result.code, failure === 'clean' ? 'cancel_failed' : 'carried_rollback_incomplete', JSON.stringify(result));
    if (failure !== 'clean') {
      assert.equal(result.details.cause, 'cancel_failed');
      assert.match(result.details.error, /injected receiver EIO/);
      assert.ok(result.details.unrestored.length);
      for (const entry of result.details.unrestored) {
        assert.equal(entry.path, blocked);
        assert.match(entry.error, /injected restoration EIO/);
        if (failure === 'behavior' || failure === 'counterpart') {
          assert.equal(entry.behavior_id, failure === 'behavior' ? behaviorIds[0] : other);
          assert.equal(entry.file, 'behavior');
        } else {
          assert.equal(entry.goal_id, goalId);
          assert.equal(entry.file, { 'graph.json': 'graph', 'goal.json': 'goal', 'events.jsonl': 'events', 'goal.md': 'document' }[failure]);
        }
      }
      assert.ok(!result.details.restored.includes(goalId) || failure === 'behavior' || failure === 'counterpart');
      assert.doesNotMatch(result.message, /nothing was left half-reverted|goal is unchanged/);
      assert.notEqual(readFileSync(blocked, 'utf8'), before.get(blocked));
    }
    for (const [path, bytes] of before) if (path !== blocked) assert.equal(readFileSync(path, 'utf8'), bytes, failure + ': ' + path);
  }
});

// verifies: B-df169aee, B-7a5f84b4
test('cancellation source rollback refuses unknown reports and contains thrown restores', () => {
  const source = readFileSync(new URL('../commands/goals-lifecycle.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('const undoSources = (handle) =>');
  const end = source.indexOf('// Undo retirement\'s projections before source rollback:', start);
  assert.ok(start > 0 && end > start);
  const paths = Object.fromEntries(['goal', 'graph', 'goalDocument', 'goalEvents'].map(name => [name, (root, id) => join(root, id, name)]));
  for (const result of [undefined, {}, { restored: [], unrestored: 'unknown' }, { restored: [null], unrestored: [] }, { restored: [], unrestored: [null] }, { restored: [], unrestored: [{ file: 'unknown' }] }, 'unknown', new Error('thrown restore')]) {
    const unrestored = [];
    const undo = new Function('paths', 'context', 'restored', 'unrestored', source.slice(start, end) + '; return undoSources;')(paths, { workspace: '/synthetic' }, new Set(), unrestored);
    undo({ affected: [{ goal_id: 'source' }], rollback() { if (result instanceof Error) throw result; return result; } });
    assert.equal(unrestored.length, 4);
    assert.deepEqual(unrestored.map(item => item.file), ['goal', 'graph', 'document', 'events']);
    for (const entry of unrestored) { assert.equal(entry.goal_id, 'source'); assert.ok(entry.path); assert.match(entry.error, /Unrecognized|thrown restore/); }
  }
});

/** Answers one FAIL round on the goal: a reviewed finding, its claimed repair, then the certifier's FAIL with `rationales` per check. */
function failRound(root, goalId, rationales, first = true) {
 const review=first?gdd(root,['certify','run','--goal',goalId],{REVIEW_FINDINGS:'1'}):{finding_ids:[]};
 if(first) assert.equal(review.result,'adjudication_required',JSON.stringify(review));
 for(const id of review.finding_ids) assert.equal(gdd(root,['finding','resolve','--resolution','Claimed repair','--goal',goalId,'--node',id,'--evidence','Observed regression run']).ok,true);
 const result=gdd(root,['certify','run','--goal',goalId],{ASSESS_DISPOSITION:'still_failing',ASSESS_VERDICT:'FAIL',KNOWN_COVERAGE:'1',COVERAGE_RATIONALES:JSON.stringify(rationales)});
 assert.equal(result.verdict,'FAIL',JSON.stringify(result));
 return events(root,goalId).filter(e=>e.type==='certification.answered').at(-1);
}

/** Four completed work items: WORK-0002 changes lib/a.mjs, which declares parseRow; WORK-0004 changes lib/b.mjs and completes last. */
function changedWork(root, goalId) {
 mkdirSync(join(root,'lib'),{recursive:true});
 const files=[['other.mjs','export const other = 1;\n'],['lib/a.mjs','export function parseRow(row) { return row; }\n'],['lib/c.mjs','export const c = 3;\n'],['lib/b.mjs','export const b = 2;\n']];
 // The work changes code, so the goal records the behavior delta its close gates ask for, anchored where it is decided.
 const captured=gdd(root,['behavior','capture','--goal',goalId,'--statement','Fixture parser keeps rows intact','--applies-to','lib/a.mjs']);assert.equal(captured.ok,true,JSON.stringify(captured));
 writeFileSync(join(root,'lib/a.test.mjs'),`import test from 'node:test';\n// verifies: ${captured.behavior_id}\ntest('parseRow keeps rows intact',()=>{});\n`);
 for(const [path,text] of files){
  writeFileSync(join(root,path),`// governs: ${path==='lib/a.mjs'?captured.behavior_id:'none'}\n`+text);
  const added=gdd(root,['work','add','--goal',goalId,'--title','Change '+path]);assert.equal(added.ok,true,JSON.stringify(added));
  const id=added.event.payload.node_id;
  assert.equal(gdd(root,['work','start','--goal',goalId,'--node',id]).ok,true);
  const done=gdd(root,['work','done','--satisfies','SC-0001','--claim','fixture work delivering the criterion this test asserts on','--goal',goalId,'--node',id,'--changed',path,'--reused','none|fixture file written fresh for this test']);assert.equal(done.ok,true,JSON.stringify(done));
 }
}

/** Adds a work item, derived from `from` when given. */
function addWork(root, goalId, title, from = null) {
 const added=gdd(root,['work','add','--goal',goalId,'--title',title,...(from?['--derived-from',from]:[])]);
 assert.equal(added.ok,true,JSON.stringify(added));
}

// verifies: B-589274ed
test('a second FAIL sharing a path cite records repeat_cause and selects one planner action until work derived from the item is added',()=>{
 const {root,goalId}=fixture();changedWork(root,goalId);
 const first=failRound(root,goalId,{'SC-0001':'`lib/a.mjs:12` breaks'});
 assert.equal(first.payload.repeat_cause,undefined);
 assert.notEqual(gdd(root,['next','--goal',goalId]).action,'replan_work');
 const second=failRound(root,goalId,{'SC-0001':'still lib/a.mjs wrong'},false);
 assert.deepEqual(second.payload.repeat_cause,[{id:'SC-0001',cites:[{kind:'path',value:'lib/a.mjs'}],work_item:'WORK-0002'}]);
 const planner=gdd(root,['next','--goal',goalId]);
 assert.equal(planner.action,'replan_work');assert.equal(planner.role,'planner');assert.equal(planner.capability,'plan');
 assert.deepEqual(planner.work_items,['WORK-0002']);assert.deepEqual(planner.node_ids,[]);
 assert.equal(planner.run,`./gdd run --role planner --goal ${goalId}`);
 addWork(root,goalId,'Unrelated work');
 addWork(root,goalId,'Replacement of another item','WORK-0004');
 assert.deepEqual(gdd(root,['next','--goal',goalId]).work_items,['WORK-0002']);
 addWork(root,goalId,'Re-planned lib/a.mjs change','WORK-0002');
 const resumed=gdd(root,['next','--goal',goalId]);
 assert.notEqual(resumed.action,'replan_work');assert.equal(resumed.role,'coder');
 addWork(root,goalId,'Later unrelated work');
 assert.notEqual(gdd(root,['next','--goal',goalId]).action,'replan_work');
});

// verifies: B-589274ed
test('a round repeating causes on two work items names both, and the planner stays selected for the one still owed',()=>{
 const {root,goalId}=fixture({success:['Works','Also works']});changedWork(root,goalId);
 failRound(root,goalId,{'SC-0001':'`lib/a.mjs` breaks','SC-0002':'`lib/b.mjs` breaks'});
 const second=failRound(root,goalId,{'SC-0001':'`lib/a.mjs:3` still breaks','SC-0002':'lib/b.mjs still breaks'},false);
 assert.deepEqual(second.payload.repeat_cause.map(entry=>[entry.id,entry.work_item]),[['SC-0001','WORK-0002'],['SC-0002','WORK-0004']]);
 const both=gdd(root,['next','--goal',goalId]);
 assert.equal(both.action,'replan_work');assert.equal(both.role,'planner');assert.deepEqual(both.work_items,['WORK-0002','WORK-0004']);
 assert.match(both.reason,/WORK-0002, WORK-0004/);
 addWork(root,goalId,'Re-planned lib/a.mjs change','WORK-0002');
 const one=gdd(root,['next','--goal',goalId]);
 assert.equal(one.role,'planner');assert.deepEqual(one.work_items,['WORK-0004']);
 addWork(root,goalId,'Re-planned lib/b.mjs change','WORK-0004');
 const resumed=gdd(root,['next','--goal',goalId]);
 assert.notEqual(resumed.action,'replan_work');assert.equal(resumed.role,'coder');
});

// verifies: B-589274ed
test('a shared symbol cite selects the work item that changed its declaring file; disjoint cites record no repeat_cause',()=>{
 const {root,goalId}=fixture();changedWork(root,goalId);
 failRound(root,goalId,{'SC-0001':'`parseRow` drops the last column'});
 const second=failRound(root,goalId,{'SC-0001':'`parseRow()` still drops it'},false);
 assert.deepEqual(second.payload.repeat_cause,[{id:'SC-0001',cites:[{kind:'symbol',value:'parseRow'}],work_item:'WORK-0002'}]);
 const disjoint=fixture();changedWork(disjoint.root,disjoint.goalId);
 failRound(disjoint.root,disjoint.goalId,{'SC-0001':'`lib/a.mjs` breaks'});
 const other=failRound(disjoint.root,disjoint.goalId,{'SC-0001':'`lib/b.mjs` breaks'},false);
 assert.equal(other.payload.repeat_cause,undefined);
 assert.notEqual(gdd(disjoint.root,['next','--goal',disjoint.goalId]).action,'replan_work');
});

// verifies: B-9eb0f797
test('a spent certifier ladder is not dispatched again until models.json or the head changes', async () => {
  const { reviewerExhaustionBasis, reviewerExhaustionPath } = await import('../lib/audit.mjs');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { dirname } = await import('node:path');
  const f = certificationReadyFixture();
  const marker = reviewerExhaustionPath(f.root, f.goalId, f.goalId);
  mkdirSync(dirname(marker), { recursive: true });
  const basis = reviewerExhaustionBasis(f.root);
  writeFileSync(marker, JSON.stringify(basis));
  const stopped = gdd(f.root, ['next', '--goal', f.goalId]);
  assert.equal(stopped.action, 'no_eligible_reviewer');
  assert.equal(stopped.run, null);
  writeFileSync(marker, JSON.stringify({ ...basis, models_fingerprint: 'sha256:other' }));
  assert.equal(gdd(f.root, ['next', '--goal', f.goalId]).action, 'certify_goal');
  writeFileSync(marker, JSON.stringify({ ...basis, head: 'deadbeef' }));
  assert.equal(gdd(f.root, ['next', '--goal', f.goalId]).action, 'certify_goal');
});

/** A two-rung certifier ladder whose reviewer announces the first rung not omitted and writes an unreadable report for its first `bad[model]` calls. */
function ladderReviewer(f, bad) {
  // Beside the fixture's own reviewer, outside the fixture repository, so the goal never counts it as a changed file.
  const wrapper = join(f.reviewer, '..', 'ladder-reviewer.mjs');
  const log = join(f.root, '.gdd/ladder-calls.log');
  writeFileSync(wrapper, `import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const omitted = JSON.parse(process.env.GDD_CERTIFY_OMIT_RUNGS || '[]').map(r => r.model);
const model = ['certifier-a', 'certifier-b'].find(m => !omitted.includes(m));
if (!model) process.exit(1);
const log = ${JSON.stringify(log)};
const seen = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\\n').filter(l => l === model).length : 0;
fs.appendFileSync(log, model + '\\n');
const unreadable = seen < (${JSON.stringify(bad)}[model] ?? 0);
const out = spawnSync(process.execPath, [${JSON.stringify(f.reviewer)}, process.argv[2]], { encoding: 'utf8', env: { ...process.env, ...(unreadable ? { REVIEW_INVALID: '1' } : {}) } });
process.stderr.write('certify.sh: answered by ' + (model === 'certifier-a' ? 'claude certifier-a high' : 'codex certifier-b high') + '\\n');
process.stdout.write(out.stdout);
`);
  assert.equal(gdd(f.root, ['models', 'set', '--role', 'certifier', '--rung', 'claude certifier-a high', '--rung', 'codex certifier-b high', '--approved-by', 'Fixture human']).ok, true);
  assert.equal(gdd(f.root, ['certify', 'configure', '--reviewer', 'ladder', '--invoke', `"${process.execPath.replace(/\\/g, '/')}" "${wrapper.replace(/\\/g, '/')}" {brief}`, '--approved-by', 'fixture-author']).ok, true);
  return () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
}

// verifies: B-9eb0f797, B-da0626f8
test('certify run hands an unreadable report back to the same rung once and takes the corrected report without a round or FAIL history', () => {
  const f = certificationReadyFixture();
  const calls = ladderReviewer(f, { 'certifier-a': 1 });
  const result = gdd(f.root, ['certify', 'run', '--goal', f.goalId]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.verdict, 'PASS');
  assert.equal(result.single_pass, true);
  assert.deepEqual(calls(), ['certifier-a', 'certifier-a']);
  const history = events(f.root, f.goalId);
  assert.equal(history.filter(row => row.type === 'certification.reviewed').length, 0);
  assert.equal(history.filter(row => row.type === 'certification.answered').length, 1);
  assert.equal(history.filter(row => row.type === 'certification.answered' && row.payload?.verdict === 'FAIL').length, 0);
});

// verifies: B-9eb0f797, B-5257b547
test('certify run launches the next rung after a second unreadable report from one rung, still recording no round', () => {
  const f = certificationReadyFixture();
  const calls = ladderReviewer(f, { 'certifier-a': 2 });
  const result = gdd(f.root, ['certify', 'run', '--goal', f.goalId]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.verdict, 'PASS');
  assert.equal(result.single_pass, true);
  assert.deepEqual(calls(), ['certifier-a', 'certifier-a', 'certifier-b']);
  const history = events(f.root, f.goalId);
  assert.equal(history.filter(row => row.type === 'certification.reviewed').length, 0);
  assert.equal(history.filter(row => row.type === 'certification.answered').length, 1);
  assert.equal(history.filter(row => row.type === 'certification.answered' && row.payload?.verdict === 'FAIL').length, 0);
});

// verifies: B-9eb0f797, B-5257b547
test('when every certifier rung stays unreadable certify run writes the exhaustion marker and next stops until models.json changes', () => {
  const f = certificationReadyFixture();
  const calls = ladderReviewer(f, { 'certifier-a': 2, 'certifier-b': 2 });
  const result = gdd(f.root, ['certify', 'run', '--goal', f.goalId]);
  assert.equal(result.code, 'no_eligible_reviewer', JSON.stringify(result));
  assert.deepEqual(calls(), ['certifier-a', 'certifier-a', 'certifier-b', 'certifier-b']);
  assert.equal(events(f.root, f.goalId).filter(row => row.type === 'certification.answered').length, 0);
  const stopped = gdd(f.root, ['next', '--goal', f.goalId]);
  assert.equal(stopped.action, 'no_eligible_reviewer');
  assert.equal(stopped.run, null);
  assert.equal(gdd(f.root, ['models', 'set', '--role', 'certifier', '--rung', 'claude certifier-a high', '--rung', 'codex certifier-b high', '--rung', 'codex certifier-c high', '--approved-by', 'Fixture human']).ok, true);
  const resumed = gdd(f.root, ['next', '--goal', f.goalId]);
  assert.equal(resumed.action, 'correct_certification_report');
  assert.match(resumed.run, /^\.\/gdd certify run --goal \S+ --correct-report sha256:/);
});

// verifies: B-08aedf05
test('prepareReview resolves correction predecessors strictly prior to the current event across byte-identical invalid transcripts while preserving cycle and missing-predecessor refusals', () => {
  // 1. No-rung reviewer returning byte-identical empty invalid transcripts advances across multiple --correct-report attempts.
  {
    const f = certificationReadyFixture();
    const wrapper = join(f.reviewer, '..', 'identical-invalid-reviewer.mjs');
    const modeFile = join(f.root, '.gdd/identical-mode.txt');
    writeFileSync(modeFile, 'empty\n');
    writeFileSync(wrapper, `import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
if (fs.readFileSync(${JSON.stringify(modeFile)}, 'utf8').trim() === 'empty') {
  process.stderr.write('identical runner stderr\\n');
  process.exit(0);
}
const out = spawnSync(process.execPath, [${JSON.stringify(f.reviewer)}, process.argv[2]], { encoding: 'utf8', env: process.env });
process.stdout.write(out.stdout);
process.stderr.write(out.stderr);
process.exit(out.status ?? 0);
`);
    assert.equal(gdd(f.root, ['certify', 'configure', '--reviewer', 'identical-fixture', '--invoke', `"${process.execPath.replace(/\\/g, '/')}" "${wrapper.replace(/\\/g, '/')}" {brief}`, '--approved-by', 'fixture-author']).ok, true);

    const a1 = gdd(f.root, ['certify', 'run', '--goal', f.goalId]);
    assert.equal(a1.code, 'certification_report_incomplete', JSON.stringify(a1));
    const fp = a1.details.transcript_fingerprint;

    const a2 = gdd(f.root, ['certify', 'run', '--goal', f.goalId, '--correct-report', fp]);
    assert.equal(a2.code, 'certification_report_incomplete', JSON.stringify(a2));
    assert.equal(a2.details.transcript_fingerprint, fp);

    // Attempt 3 previously failed with report_unavailable ("Correction continuity contains a cycle") before reaching the reviewer.
    const a3 = gdd(f.root, ['certify', 'run', '--goal', f.goalId, '--correct-report', fp]);
    assert.equal(a3.code, 'certification_report_incomplete', JSON.stringify(a3));
    assert.equal(a3.details.transcript_fingerprint, fp);

    writeFileSync(modeFile, 'valid\n');
    const pass = gdd(f.root, ['certify', 'run', '--goal', f.goalId, '--correct-report', fp]);
    assert.equal(pass.ok, true, JSON.stringify(pass));
    assert.equal(pass.verdict, 'PASS');
    assert.equal(pass.single_pass, true);
    assert.equal(events(f.root, f.goalId).filter((e) => e.type === 'certification.report-returned').length, 3);
    assert.equal(events(f.root, f.goalId).filter((e) => e.type === 'certification.answered').length, 1);
  }

  // 2. Rung-announcing ladder falls through from rung 1 to rung 2 even when rung 1 emits two byte-identical empty transcripts.
  {
    const f = certificationReadyFixture();
    const wrapper = join(f.reviewer, '..', 'identical-ladder-reviewer.mjs');
    const log = join(f.root, '.gdd/identical-ladder.log');
    writeFileSync(wrapper, `import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const omitted = JSON.parse(process.env.GDD_CERTIFY_OMIT_RUNGS || '[]').map((r) => r.model);
const model = ['certifier-a', 'certifier-b'].find((m) => !omitted.includes(m));
if (!model) process.exit(1);
fs.appendFileSync(${JSON.stringify(log)}, model + '\\n');
if (model === 'certifier-a') {
  process.stderr.write('certify.sh: answered by claude certifier-a high\\n');
  process.exit(0);
}
const out = spawnSync(process.execPath, [${JSON.stringify(f.reviewer)}, process.argv[2]], { encoding: 'utf8', env: process.env });
process.stderr.write('certify.sh: answered by codex certifier-b high\\n');
process.stdout.write(out.stdout);
`);
    assert.equal(gdd(f.root, ['models', 'set', '--role', 'certifier', '--rung', 'claude certifier-a high', '--rung', 'codex certifier-b high', '--approved-by', 'Fixture human']).ok, true);
    assert.equal(gdd(f.root, ['certify', 'configure', '--reviewer', 'identical-ladder', '--invoke', `"${process.execPath.replace(/\\/g, '/')}" "${wrapper.replace(/\\/g, '/')}" {brief}`, '--approved-by', 'fixture-author']).ok, true);

    const result = gdd(f.root, ['certify', 'run', '--goal', f.goalId]);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.verdict, 'PASS');
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['certifier-a', 'certifier-a', 'certifier-b']);
  }

  // 3. Phase 2 (certify) byte-identical invalid transcripts also advance cleanly after Phase 1 review findings.
  {
    const f = certificationReadyFixture();
    const reviewed = gdd(f.root, ['certify', 'run', '--goal', f.goalId], { REVIEW_FINDINGS: '1' });
    assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
    assert.equal(gdd(f.root, ['finding', 'resolve', '--goal', f.goalId, '--node', reviewed.finding_ids[0], '--resolution', 'Repaired defect', '--evidence', 'node probe.mjs']).ok, true);

    const wrapper = join(f.reviewer, '..', 'phase2-identical-reviewer.mjs');
    const modeFile = join(f.root, '.gdd/phase2-mode.txt');
    writeFileSync(modeFile, 'empty\n');
    writeFileSync(wrapper, `import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
if (fs.readFileSync(${JSON.stringify(modeFile)}, 'utf8').trim() === 'empty') {
  process.stderr.write('phase2 identical stderr\\n');
  process.exit(0);
}
const out = spawnSync(process.execPath, [${JSON.stringify(f.reviewer)}, process.argv[2]], { encoding: 'utf8', env: { ...process.env, ASSESS_DISPOSITION: 'fixed', ASSESS_VERDICT: 'PASS' } });
process.stdout.write(out.stdout);
process.stderr.write(out.stderr);
process.exit(out.status ?? 0);
`);
    assert.equal(gdd(f.root, ['certify', 'configure', '--reviewer', 'phase2-identical', '--invoke', `"${process.execPath.replace(/\\/g, '/')}" "${wrapper.replace(/\\/g, '/')}" {brief}`, '--approved-by', 'fixture-author']).ok, true);

    const c1 = gdd(f.root, ['certify', 'run', '--goal', f.goalId]);
    assert.equal(c1.code, 'certification_report_incomplete', JSON.stringify(c1));
    const fp = c1.details.transcript_fingerprint;
    const c2 = gdd(f.root, ['certify', 'run', '--goal', f.goalId, '--correct-report', fp]);
    assert.equal(c2.code, 'certification_report_incomplete', JSON.stringify(c2));
    assert.equal(c2.details.transcript_fingerprint, fp);
    writeFileSync(modeFile, 'valid\n');
    const c3 = gdd(f.root, ['certify', 'run', '--goal', f.goalId, '--correct-report', fp]);
    assert.equal(c3.ok, true, JSON.stringify(c3));
    assert.equal(c3.phase, 'certify');
    assert.equal(c3.verdict, 'PASS');
  }

  // 4. Rule 17: genuine duplicate request_id cycle, missing predecessor, and tampered predecessor still refuse report_unavailable.
  {
    const f = certificationReadyFixture();
    const a1 = gdd(f.root, ['certify', 'run', '--goal', f.goalId], { REVIEW_INVALID: '1' });
    const fp1 = a1.details.transcript_fingerprint;
    const a2 = gdd(f.root, ['certify', 'run', '--goal', f.goalId, '--correct-report', fp1], { REVIEW_INVALID: '1' });
    const fp2 = a2.details.transcript_fingerprint;
    const evPath = join(f.root, '.gdd/goals', f.goalId, 'events.jsonl');
    const rawEvents = readFileSync(evPath, 'utf8');
    const rows = rawEvents.trim().split('\n').map(JSON.parse);

    // 4a. Duplicate request_id along predecessor chain -> cycle refusal.
    const dupRows = structuredClone(rows);
    const returned = dupRows.filter((e) => e.type === 'certification.report-returned');
    returned[1].payload.request.request_id = returned[0].payload.request.request_id;
    writeFileSync(evPath, dupRows.map((e) => JSON.stringify(e)).join('\n') + '\n');
    const cycle = gdd(f.root, ['certify', 'run', '--goal', f.goalId, '--correct-report', fp2]);
    assert.equal(cycle.code, 'report_unavailable');
    assert.match(cycle.message, /Correction continuity contains a cycle/);

    // 4b. Missing predecessor fingerprint -> missing predecessor refusal.
    const missRows = structuredClone(rows);
    missRows.findLast((e) => e.type === 'certification.report-returned').payload.request.corrects = 'sha256:' + '0'.repeat(64);
    writeFileSync(evPath, missRows.map((e) => JSON.stringify(e)).join('\n') + '\n');
    const missing = gdd(f.root, ['certify', 'run', '--goal', f.goalId, '--correct-report', fp2]);
    assert.equal(missing.code, 'report_unavailable');
    assert.match(missing.message, /Correction predecessor is missing/);

    // 4c. Tampered predecessor report bytes -> fingerprint mismatch refusal.
    writeFileSync(evPath, rawEvents);
    const report1Path = join(f.root, a1.details.report_path);
    const report1 = JSON.parse(readFileSync(report1Path, 'utf8'));
    report1.stdout = 'tampered';
    writeFileSync(report1Path, JSON.stringify(report1));
    const tampered = gdd(f.root, ['certify', 'run', '--goal', f.goalId, '--correct-report', fp2]);
    assert.equal(tampered.code, 'report_unavailable');
    assert.match(tampered.message, /Retained report bytes do not match their fingerprint/);
  }
});
