// Process designer: Rodney Willis
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixtureDir } from './fixture-temp.mjs';
import { fixtureClock, fixtureControllerArgs } from './session-fixture.mjs';
import { preTargetedCloseFixture } from './legacy-close-fixture.mjs';
import { spawnSync, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, symlinkSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { controller, gdd, graph, events, receipt, fixture, answer, obsoletePendingCorrection, agentResolve, revalidateCompletedRepairs } from './certification-decisions-fixture.mjs';

// verifies: B-08aedf05
test("repository envelope changes obsolete a pending correction before invoking the reviewer", () => obsoletePendingCorrection("repository envelope"));

// verifies: B-08aedf05
test("goal envelope changes obsolete a pending correction before invoking the reviewer", () => obsoletePendingCorrection("goal envelope"));

// verifies: B-08aedf05
test("risk changes obsolete a pending correction before invoking the reviewer", () => obsoletePendingCorrection("risk"));

// verifies: B-08aedf05
test("linked outcome changes obsolete a pending correction before invoking the reviewer", () => obsoletePendingCorrection("linked outcome"));

// verifies: B-08aedf05
test("proposed outcome changes obsolete a pending correction before invoking the reviewer", () => obsoletePendingCorrection("proposed outcome"));

// verifies: B-c72d058d, B-08aedf05
test('repository envelope approval metadata alone does not stale a deferred assessment', () => {
  const f = fixture(1);
  const updated = gdd(f.root, ['envelope', 'set', '--entry', 'ENV-node|platform|Node.js 22.13 or later.', '--approved-by', 'another-fixture-author']);
  assert.equal(updated.ok, true, JSON.stringify(updated));
  const accepted = answer(f, f.certified.decision_ids[0], 'accept the ignore');
  assert.equal(accepted.certification?.verdict, 'PASS', JSON.stringify(accepted));
});

// verifies: B-d7b159f9, B-08aedf05, B-c72d058d, B-e9f7a55d
test('unresolved missed-bar correction precedes human acceptance and prevents premature PASS', () => {
  const f = fixture(2, false, false, false, () => ({ incomplete: true, extra: {
    DISPOSITIONS: JSON.stringify(['ignore_rejected', 'missed_bar']),
    BARS: JSON.stringify([{}, { reasonable: 'missed', impact: 'unresolved' }]),
  } }));
  const returned = f.certified;
  assert.deepEqual(returned.details.problems.map(p => p.path), ['/assessments/1/impact/status']);
  assert.equal(graph(f.root, f.goalId).nodes.filter(n => n.type === 'decision').length, 0);
  assert.equal(existsSync(join(f.root, '.gdd/.certify-receipts.json')), false);
  assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certification.answered').length, 0);
  const next = gdd(f.root, ['next', '--goal', f.goalId]);
  assert.equal(next.action, 'correct_certification_report');
  assert.ok(next.run.includes(returned.details.transcript_fingerprint));
  const corrected = gdd(f.root, ['certify', 'run', '--goal', f.goalId, '--correct-report', returned.details.transcript_fingerprint], {
    DISPOSITIONS: JSON.stringify(['ignore_rejected', 'missed_bar']),
  });
  assert.equal(corrected.verdict, null, JSON.stringify(corrected));
  assert.equal(corrected.decision_ids.length, 1);
  assert.equal(answer(f, corrected.decision_ids[0], 'accept the ignore').certification?.verdict, 'PASS');
  assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certification.answered').length, 1);
});

// verifies: B-d7b159f9, B-08aedf05, B-e9f7a55d, B-c72d058d
test('all seven unresolved siblings leave required repair independently unverified until focused correction', () => {
  const siblings = [
    ['fixed', 'unresolved', 'met'], ['fixed', 'met', 'unresolved'],
    ['fixed', 'unresolved', 'unresolved'], ['fixed', 'unresolved', 'missed'],
    ['fixed', 'missed', 'unresolved'], ['missed_bar', 'unresolved', 'missed'],
    ['missed_bar', 'missed', 'unresolved'],
  ];
  for (const [disposition, reasonable, impact] of siblings) {
    const f = fixture(2);
    const repair = answer(f, f.certified.decision_ids[0], 'require a fix');
    assert.ok(repair.repair_work_id);
    assert.equal(answer(f, f.certified.decision_ids[1], 'accept the ignore').certification?.verdict, undefined);
    assert.equal(gdd(f.root, ['work', 'start', '--goal', f.goalId, '--node', repair.repair_work_id]).ok, true);
    writeFileSync(join(f.root, 'repair.txt'), 'Actual repair');
    assert.equal(gdd(f.root, ['work', 'done', '--satisfies', 'SC-0001', '--claim', 'fixture work delivering the criterion this test asserts on', '--goal', f.goalId, '--node', repair.repair_work_id, '--changed', 'repair.txt']).ok, true);
    // Commit the repair before review, as close would, so the refused close below changes no reviewed code state.
    preTargetedCloseFixture(f.root, ['goal', 'close', '--goal', f.goalId]);
    const proof = gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', repair.repair_work_id, '--kind', 'test', '--verdict', 'pass', '--summary', 'Repair regression passes']);
    assert.equal(proof.ok, true, JSON.stringify(proof));
    const before = events(f.root, f.goalId).filter(e => e.type === 'certification.assessed').length;
    const extra = { DISPOSITIONS: JSON.stringify([disposition, 'ignore_rejected']), BARS: JSON.stringify([{ reasonable, impact }]) };
    const returned = gdd(f.root, ['certify', 'run', '--goal', f.goalId], extra);
    assert.equal(returned.code, 'certification_report_incomplete', JSON.stringify(returned));
    assert.deepEqual(returned.details.problems.map(p => p.path), ['impact', 'reasonable'].filter(name => ({ reasonable, impact })[name] === 'unresolved').map(name => '/assessments/0/' + name + '/status'));
    assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certification.assessed').length, before);
    assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certification.answered').length, 0);
    assert.equal(existsSync(join(f.root, '.gdd/.certify-receipts.json')), false);
    const finding = graph(f.root, f.goalId).nodes.find(n => n.id === f.findings[0]);
    assert.equal(finding.attributes.independent_assessment.repair_evidence_id, undefined);
    assert.equal(gdd(f.root, ['certify', 'run', '--goal', f.goalId]).code, 'report_correction_required');
    assert.equal(gdd(f.root, ['goal', 'close', '--goal', f.goalId]).ok, false);
    assert.equal(answer(f, f.certified.decision_ids[1], 'accept the ignore').certification?.verdict, undefined);
    const bars = { reasonable: reasonable === 'unresolved' ? 'met' : reasonable, impact: impact === 'unresolved' ? 'met' : impact };
    const corrected = gdd(f.root, ['certify', 'run', '--goal', f.goalId, '--correct-report', returned.details.transcript_fingerprint], {
      DISPOSITIONS: extra.DISPOSITIONS, BARS: JSON.stringify([bars]),
    });
    assert.equal(corrected.verdict, 'PASS', JSON.stringify(corrected));
    assert.equal(graph(f.root, f.goalId).nodes.find(n => n.id === f.findings[0]).attributes.independent_assessment.repair_evidence_id, proof.event.payload.node_id);
    assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certification.answered').length, 1);
  }
});

// verifies: B-c72d058d, B-a1038377, B-b3fdbbf3
test('supported agent ignore resolution finalizes the current assessment and authenticates agent provenance',()=>{
 const f=fixture(1);const id=f.certified.decision_ids[0];
 const result=agentResolve(f,id,'accept the ignore');assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.certification.verdict,'PASS');
 const r=receipt(f.root,f.goalId);assert.equal(r.assessment.human_decisions.length,0);assert.equal(r.assessment.agent_decisions[0].resolution.by,'agent');
 const path=join(f.root,'.gdd/goals',f.goalId,'graph.json');const original=readFileSync(path,'utf8');const changed=JSON.parse(original);changed.nodes.find(n=>n.id===id).attributes.agent_resolution.actor='fabricated';writeFileSync(path,JSON.stringify(changed));
 const args=['evidence','record','--goal',f.goalId,'--subject',f.goalId,'--kind','certification','--verdict','pass','--summary','Independent settled assessment','--producer','coder','--certifier','independent','--basis','verified','--transcript-fingerprint',r.transcript_fingerprint];
 assert.equal(gdd(f.root,args).code,'review_stale');writeFileSync(path,original);
 assert.equal(gdd(f.root,args).ok,true);
});

// verifies: B-e9f7a55d, B-c72d058d, B-b3fdbbf3
test('supported require-a-fix creates scoped mandatory repair; accepting a different ignore cannot clear residual FAIL',()=>{
 const f=fixture(1);const result=agentResolve(f,f.certified.decision_ids[0],'require a fix');assert.equal(result.ok,true,JSON.stringify(result));
 assert.ok(result.repair_work_id);assert.equal(result.certification,undefined);assert.equal(gdd(f.root,['certify','run','--goal',f.goalId]).code,'repair_incomplete');
 const mixed=fixture(2,true);const accepted=agentResolve(mixed,graph(mixed.root,mixed.goalId).nodes.find(n=>n.attributes.ignore_disagreement).id,'accept the ignore');assert.equal(accepted.ok,true,JSON.stringify(accepted));assert.equal(accepted.certification,undefined);assert.equal(receipt(mixed.root,mixed.goalId).verdict,'FAIL');

});

// verifies: B-79881a88, B-9eb0f797
test('completed goals without recovery obligations refuse every runner role and malformed node forms', () => {
  const root = fixtureDir('gdd-dispatch-guards-');
  execFileSync('git', ['init', '-q'], { cwd: root });
  assert.equal(gdd(root, ['init']).ok, true);
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const shPath = value => value.replace(/\\/g, '/');
  const marker = join(root, 'launched');
  writeFileSync(join(bin, 'codex'), '#!/bin/sh\ntouch "' + shPath(marker) + '"\nexit 0\n', { mode: 0o755 });
  const env = { PATH: process.platform === 'win32' ? `${bin};${process.env.PATH || ''}` : `${bin}:/usr/bin:/bin` };
  for (const role of ['coder', 'planner', 'advisor', 'tasker', 'certifier']) {
    assert.equal(gdd(root, ['models', 'set', '--role', role, '--rung', 'codex fake high', '--approved-by', 'fixture-author'], env).ok, true);
  }
  const started = gdd(root, ['goal', 'start', '--title', 'No recovery obligation', '--outcome', 'Historical work complete', '--success', 'Works', '--legacy-source', 'Canonical completed runner regression', '--approved-by', 'Test Approver']);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goal = started.goal_id;
  assert.equal(gdd(root, ['evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Historical regression passed']).ok, true);
  assert.equal(gdd(root, ['goal', 'close', '--goal', goal]).ok, true);
  for (const status of ['satisfied', 'accepted']) {
    if (status === 'accepted') assert.equal(gdd(root, ['goal', 'accept', '--goal', goal, '--approved-by', 'fixture-author']).ok, true);
    const before = readFileSync(join(root, '.gdd/goals', goal, 'events.jsonl'), 'utf8');
    for (const role of ['coder', 'planner', 'advisor', 'tasker', 'certifier']) {
      for (const extra of [[], ['--dry-run'], ['--node', 'SC-0001'], ['--node', 'FIND-9999'], ['--node'], ['--node', ''], ['--node', 'false']]) {
        const result = gdd(root, ['run', '--role', role, '--goal', goal, ...extra], env);
        assert.equal(result.ok, false, JSON.stringify({status, role, extra, result}));
      }
    }
    for (const extra of [[], ['--role'], ['--role', ''], ['--role', 'unknown'], ['--role', 'false']]) {
      assert.equal(gdd(root, ['run', '--goal', goal, ...extra], env).ok, false);
    }
    assert.equal(readFileSync(join(root, '.gdd/goals', goal, 'events.jsonl'), 'utf8'), before);
    assert.equal(existsSync(marker), false);
  }
});

// verifies: B-79881a88, B-9eb0f797, B-7ec52ea3
test('runner finishes its recorded start across completed source transitions and retains cancellation guards', () => {
  for (const [from, to] of [['active', 'satisfied'], ['active', 'accepted'], ['satisfied', 'accepted'], ['accepted', 'satisfied'], ['satisfied', 'cancelled'], ['accepted', 'migrated']]) {
    const f = fixture(1, false, false, false, () => ({ reviewOnly: true, adjudicate: () => true }));
    const bin = join(f.root, 'bin');
    mkdirSync(bin);
    const goalPath = join(f.root, '.gdd/goals', f.goalId, 'goal.json');
    const goal = JSON.parse(readFileSync(goalPath));
    goal.status = from;
    writeFileSync(goalPath, JSON.stringify(goal));
    const shPath = value => value.replace(/\\/g, '/');
    const runnerScript = join(f.root, 'codex-transition.mjs');
    writeFileSync(runnerScript,
      'import fs from "node:fs";import {execFileSync} from "node:child_process"; const p=' + JSON.stringify(goalPath) + '; const g=JSON.parse(fs.readFileSync(p));g.status=' + JSON.stringify(to) + ';fs.writeFileSync(p,JSON.stringify(g));' +
      (['satisfied', 'accepted'].includes(to) ? 'execFileSync(process.execPath,' + JSON.stringify([controller, '--workspace', f.root, 'decide', 'request', '--goal', f.goalId, '--question', 'Review authority after dispatch?', '--trigger', 'risk_acceptance_or_control_waiver', '--option', 'Allow', '--option', 'Stop']) + ');' : '') + '\n');
    writeFileSync(join(bin, 'codex'), `#!/bin/sh\nexec "${shPath(process.execPath)}" "${shPath(runnerScript)}"\n`, { mode: 0o755 });
    const env = { PATH: process.platform === 'win32' ? `${bin};${process.env.PATH || ''}` : `${bin}:/usr/bin:/bin` };
    assert.equal(gdd(f.root, ['models', 'set', '--role', 'coder', '--rung', 'codex fake high', '--approved-by', 'fixture-author'], env).ok, true);
    const result = gdd(f.root, ['run', '--role', 'coder', '--goal', f.goalId, '--node', f.findings[0]], env);
    const runs = events(f.root, f.goalId).filter(e => ['run.started','run.finished'].includes(e.type));
    if (['cancelled', 'migrated'].includes(to)) {
      assert.equal(result.code, 'goal_immutable', JSON.stringify(result));
      assert.deepEqual(runs.map(e => e.type), ['run.started']);
    } else {
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.deepEqual(runs.map(e => e.type), ['run.started', 'run.finished']);
      assert.equal(runs[1].payload.start_event_id, runs[0].id);
      const pending = gdd(f.root, ['next', '--goal', f.goalId]);
      assert.equal(pending.action, 'correct_decision_proposal');
      assert.match(pending.run, /run --role planner/);
      assert.equal(pending.session.end, false);
      const marker = join(f.root, 'planner-launched');
      writeFileSync(join(bin, 'codex'), '#!/bin/sh\ntouch "' + shPath(marker) + '"\nexit 0\n', { mode: 0o755 });
      assert.equal(gdd(f.root, ['models', 'set', '--role', 'planner', '--rung', 'codex fake high', '--approved-by', 'fixture-author'], env).ok, true);
      const selected = pending.run.split(' ').slice(1);
      const before = events(f.root, f.goalId);
      assert.equal(gdd(f.root, [...selected, '--dry-run'], env).ok, true);
      assert.deepEqual(events(f.root, f.goalId), before);
      assert.equal(existsSync(marker), false);
      for (const role of ['coder', 'advisor']) {
        assert.equal(gdd(f.root, ['run', '--role', role, '--goal', f.goalId, '--node', pending.node_ids[0]], env).code, 'goal_immutable');
      }
      assert.equal(gdd(f.root, ['run', '--role', 'planner', '--goal', f.goalId, '--node', f.findings[0]], env).code, 'goal_immutable');
      assert.equal(gdd(f.root, selected, env).ok, true);
      assert.equal(existsSync(marker), true);
      const plannerRuns = events(f.root, f.goalId).filter(e => ['run.started', 'run.finished'].includes(e.type) && e.payload.role === 'planner');
      assert.deepEqual(plannerRuns.map(e => e.type), ['run.started', 'run.finished']);
      assert.equal(plannerRuns[0].payload.node, pending.node_ids[0]);
      assert.equal(plannerRuns[1].payload.start_event_id, plannerRuns[0].id);
    }
    assert.equal(JSON.parse(readFileSync(goalPath)).status, to);
  }
});

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs satisfied goal ready repair", () => revalidateCompletedRepairs(1, "satisfied", false, "repair", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs satisfied goal active repair", () => revalidateCompletedRepairs(1, "satisfied", false, "repair", "active"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs satisfied goal done repair", () => revalidateCompletedRepairs(1, "satisfied", false, "repair", "done"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs satisfied goal ready criterion", () => revalidateCompletedRepairs(1, "satisfied", false, "criterion", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs satisfied goal ready constraint", () => revalidateCompletedRepairs(1, "satisfied", false, "constraint", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs satisfied work ready repair", () => revalidateCompletedRepairs(1, "satisfied", true, "repair", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs satisfied work active repair", () => revalidateCompletedRepairs(1, "satisfied", true, "repair", "active"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs satisfied work done repair", () => revalidateCompletedRepairs(1, "satisfied", true, "repair", "done"));
