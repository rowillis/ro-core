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
import { controller, gdd, graph, events, receipt, fixture, answer, reviewRejectedIgnore, checkDeferredAdjudications, refuseLaterReceipt, settleNestedAssessment } from './certification-decisions-fixture.mjs';

// verifies: B-26109b60, B-8df4ebe5, B-e9f7a55d
test('deferred certification and later human finalization retain exact fractional boundaries', () => {
  const start = '2030-10-10T12:00:00.250Z';
  const completion = '2030-10-10T12:00:00.700Z';
  let clock;
  const f = fixture(1, false, false, false, root => {
    ({ clock } = fixtureClock(root, start));
    const reviewer = join(root, 'reviewer.mjs');
    writeFileSync(reviewer, readFileSync(reviewer, 'utf8') + `\nif(process.env.REVIEW_CLOCK_PATH) fs.writeFileSync(process.env.REVIEW_CLOCK_PATH,${JSON.stringify(completion)});\n`);
    return { reviewOnly: true };
  });
  const result = gdd(f.root, ['certify', 'run', '--goal', f.goalId, '--now', start], {
    REVIEW_CLOCK_PATH: clock,
  });
  assert.equal(result.result, 'awaiting_decision', JSON.stringify(result));
  const history = events(f.root, f.goalId);
  assert.equal(history.findLast(event => event.type === 'certify.started').timestamp, start);
  const assessed = history.findLast(event => event.type === 'certification.assessed');
  const deferred = history.findLast(event => event.type === 'certification.deferred');
  assert.equal(assessed.timestamp, completion);
  assert.equal(deferred.timestamp, completion);
  assert.equal(deferred.payload.receipt.created_at, completion);
  assert.equal(deferred.payload.receipt.expires_at, '2030-10-10T12:30:00.700Z');
  assert.equal(existsSync(join(f.root, '.gdd/.certify-receipts.json')), false);
  const finalization = '2030-10-10T12:00:00.900Z';
  const accepted = answer(f, result.decision_ids[0], 'accept the ignore', finalization);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  const finalized = receipt(f.root, f.goalId);
  assert.equal(finalized.created_at, finalization);
  assert.equal(finalized.expires_at, '2030-10-10T12:30:00.900Z');
  assert.equal(Date.parse(finalized.expires_at) - Date.parse(finalized.created_at), 1800000);
});


// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797
test('completed recovery dispatch launches review and required repairs and records both run events', () => {
  for (const status of ['satisfied', 'accepted']) {
    for (const scopedWork of [false, true]) {
      const f = fixture(1, false, scopedWork, false, () => ({ reviewOnly: true, adjudicate: () => true }));
      const unrelated = gdd(f.root, ['work', 'add', '--goal', f.goalId, '--title', 'Unrelated', '--capability', 'implement']);
      const bin = join(f.root, 'bin');
      mkdirSync(bin);
      const shPath = value => value.replace(/\\/g, '/');
      const workerScript = join(f.root, 'codex-worker.mjs');
      writeFileSync(workerScript, `import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
writeFileSync(process.env.DISPATCH_LAUNCHED, 'yes');
if (process.env.DISPATCH_FAIL === '1') process.exit(3);
const commands = JSON.parse(process.env.DISPATCH_COMMANDS || '[]');
for (const args of commands) execFileSync(process.execPath, [${JSON.stringify(controller)}, '--workspace', ${JSON.stringify(f.root)}, ...args, '--json']);
`);
      const worker = join(bin, 'codex');
      writeFileSync(worker, `#!/bin/sh\nexec "${shPath(process.execPath)}" "${shPath(workerScript)}" "$@"\n`);
      chmodSync(worker, 0o755);
      const env = { PATH: process.platform === 'win32' ? `${bin};${process.env.PATH || ''}` : `${bin}:/usr/bin:/bin`, DISPATCH_LAUNCHED: join(f.root, 'launched') };
      assert.equal(gdd(f.root, ['models', 'set', '--role', 'coder', '--rung', 'codex fake high', '--approved-by', 'fixture-author'], env).ok, true);
      assert.equal(gdd(f.root, ['models', 'set', '--role', 'planner', '--rung', 'codex fake high', '--approved-by', 'fixture-author'], env).ok, true);
      const goalPath = join(f.root, '.gdd/goals', f.goalId, 'goal.json');
      const goal = JSON.parse(readFileSync(goalPath));
      goal.status = status;
      goal.landed_at = goal.updated_at;
      writeFileSync(goalPath, JSON.stringify(goal));
      for (const role of ['coder', 'planner', 'advisor', 'tasker', 'certifier']) {
        assert.equal(gdd(f.root, ['models', 'set', '--role', role, '--rung', 'codex fake high', '--approved-by', 'fixture-author'], env).ok, true);
        if (role !== 'coder') assert.equal(gdd(f.root, ['run', '--role', role, '--goal', f.goalId, '--node', f.findings[0]], env).code, 'goal_immutable');
        assert.equal(gdd(f.root, ['run', '--role', role, '--goal', f.goalId], env).code, 'goal_immutable');
      }
      const selected = gdd(f.root, ['next', '--goal', f.goalId]);
      assert.equal(selected.action, 'adjudicate_finding', JSON.stringify(selected));
      env.DISPATCH_COMMANDS = JSON.stringify([['finding', 'ignore', '--goal', f.goalId, '--node', f.findings[0], '--rationale', 'Checked ordinary input', '--evidence', 'Regression observation']]);
      const reviewed = gdd(f.root, selected.run.split(' ').slice(1), env);
      assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
      assert.equal(reviewed.status, 'succeeded');
      assert.equal(readFileSync(env.DISPATCH_LAUNCHED, 'utf8'), 'yes');
      const liveReview = gdd(f.root, ['run', '--role', 'advisor', '--goal', f.goalId], { ...env, DISPATCH_FAIL: '1' });
      assert.equal(liveReview.code, 'goal_immutable', JSON.stringify(liveReview));
      const assessed = gdd(f.root, ['certify', 'run', '--goal', f.goalId, ...(scopedWork ? ['--work', f.workId] : [])]);
      const repair = answer(f, assessed.decision_ids[0], 'require a fix');
      assert.ok(repair.repair_work_id, JSON.stringify(repair));
      writeFileSync(join(f.root, 'repair.txt'), 'Actual repair');
      env.DISPATCH_COMMANDS = JSON.stringify([
        ['work', 'start', '--goal', f.goalId, '--node', repair.repair_work_id],
        ['work', 'done', '--satisfies', 'SC-0001', '--claim', 'fixture work delivering the criterion this test asserts on', '--goal', f.goalId, '--node', repair.repair_work_id, '--changed', 'repair.txt'],
      ]);
      const next = gdd(f.root, ['next', '--goal', f.goalId]);
      assert.equal(next.node_ids[0], repair.repair_work_id, JSON.stringify(next));
      const repaired = gdd(f.root, next.run.split(' ').slice(1), env);
      assert.equal(repaired.ok, true, JSON.stringify(repaired));
      assert.equal(repaired.status, 'succeeded');
      const runs = events(f.root, f.goalId).filter(e => ['run.started','run.finished'].includes(e.type));
      assert.deepEqual(runs.map(e => e.type), ['run.started', 'run.finished', 'run.started', 'run.finished']);
      assert.deepEqual(runs.map(e => e.payload.node), [f.findings[0], f.findings[0], repair.repair_work_id, repair.repair_work_id]);
      for (let index = 0; index < runs.length; index += 2) assert.equal(runs[index + 1].payload.start_event_id, runs[index].id);
      assert.equal(JSON.parse(readFileSync(goalPath)).status, status);
      const graphPath = join(f.root, '.gdd/goals', f.goalId, 'graph.json');
      const bound = readFileSync(graphPath, 'utf8');
      const unbound = JSON.parse(bound);
      unbound.nodes.find(n => n.id === assessed.decision_ids[0]).attributes.repair_work_id = unrelated.event.payload.node_id;
      writeFileSync(graphPath, JSON.stringify(unbound));
      assert.equal(gdd(f.root, ['run', '--role', 'coder', '--goal', f.goalId, '--node', repair.repair_work_id], env).code, 'goal_immutable');
      writeFileSync(graphPath, bound);
      const before = events(f.root, f.goalId).length;
      const denied = gdd(f.root, ['run', '--role', 'coder', '--goal', f.goalId, '--node', unrelated.event.payload.node_id], env);
      assert.equal(denied.code, 'goal_immutable', JSON.stringify(denied));
      assert.equal(events(f.root, f.goalId).length, before);
      assert.equal(gdd(f.root, ['work', 'start', '--goal', f.goalId, '--node', unrelated.event.payload.node_id]).code, 'goal_immutable');
      env.DISPATCH_COMMANDS = '[]';
      const decisionRun = gdd(f.root, ['run', '--role', 'planner', '--goal', f.goalId, '--node', assessed.decision_ids[0]], env);
      assert.equal(decisionRun.code, 'goal_immutable', JSON.stringify(decisionRun));
      assert.equal(gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', repair.repair_work_id, '--kind', 'test', '--verdict', 'pass', '--summary', 'Actual repair regression passes']).ok, true);
      env.DISPATCH_COMMANDS = JSON.stringify([['certify', 'run', '--goal', f.goalId, ...(scopedWork ? ['--work', f.workId] : [])]]);
      const assessmentNext = gdd(f.root, ['next', '--goal', f.goalId]);
      const assessmentDispatch = gdd(f.root, assessmentNext.run.split(' ').slice(1), { ...env, DISPOSITIONS: '["fixed"]' });
      assert.equal(assessmentDispatch.ok, true, JSON.stringify(assessmentDispatch));
      assert.equal(gdd(f.root, ['next', '--goal', f.goalId]).action, 'none');
      const assessedRuns = events(f.root, f.goalId).filter(e => ['run.started','run.finished'].includes(e.type));
      assert.equal(assessedRuns.at(-1).payload.start_event_id, assessedRuns.at(-2).id);
      env.DISPATCH_COMMANDS = '[]';
      for (const role of ['coder', 'planner', 'advisor', 'tasker', 'certifier']) {
        assert.equal(gdd(f.root, ['models', 'set', '--role', role, '--rung', 'codex fake high', '--approved-by', 'fixture-author'], env).ok, true);
        const before = events(f.root, f.goalId).length;
        assert.equal(gdd(f.root, ['run', '--role', role, '--goal', f.goalId], env).code, 'goal_immutable');
        assert.equal(gdd(f.root, ['run', '--role', role, '--goal', f.goalId, '--node', f.findings[0]], env).code, 'goal_immutable');
        assert.equal(events(f.root, f.goalId).length, before);
      }
      goal.status = 'cancelled';
      writeFileSync(goalPath, JSON.stringify(goal));
      assert.equal(gdd(f.root, ['run', '--role', 'planner', '--goal', f.goalId], env).code, 'goal_immutable');
      goal.status = 'migrated';
      writeFileSync(goalPath, JSON.stringify(goal));
      assert.equal(gdd(f.root, ['run', '--role', 'planner', '--goal', f.goalId], env).code, 'goal_immutable');
    }
  }
});

// verifies: B-79881a88, B-c90c9fc0, B-e9f7a55d, B-c72d058d, B-a1038377
test("satisfied goal review defers rejected ignore and completes accept the ignore", () => reviewRejectedIgnore("satisfied", false, "accept the ignore"));

// verifies: B-79881a88, B-c90c9fc0, B-e9f7a55d, B-c72d058d, B-a1038377
test("satisfied goal review defers rejected ignore and completes require a fix", () => reviewRejectedIgnore("satisfied", false, "require a fix"));

// verifies: B-79881a88, B-c90c9fc0, B-e9f7a55d, B-c72d058d, B-a1038377
test("satisfied work review defers rejected ignore and completes accept the ignore", () => reviewRejectedIgnore("satisfied", true, "accept the ignore"));

// verifies: B-79881a88, B-c90c9fc0, B-e9f7a55d, B-c72d058d, B-a1038377
test("satisfied work review defers rejected ignore and completes require a fix", () => reviewRejectedIgnore("satisfied", true, "require a fix"));

// verifies: B-79881a88, B-c90c9fc0, B-e9f7a55d, B-c72d058d, B-a1038377
test("accepted goal review defers rejected ignore and completes accept the ignore", () => reviewRejectedIgnore("accepted", false, "accept the ignore"));

// verifies: B-79881a88, B-c90c9fc0, B-e9f7a55d, B-c72d058d, B-a1038377
test("accepted goal review defers rejected ignore and completes require a fix", () => reviewRejectedIgnore("accepted", false, "require a fix"));

// verifies: B-79881a88, B-c90c9fc0, B-e9f7a55d, B-c72d058d, B-a1038377
test("accepted work review defers rejected ignore and completes accept the ignore", () => reviewRejectedIgnore("accepted", true, "accept the ignore"));

// verifies: B-79881a88, B-c90c9fc0, B-e9f7a55d, B-c72d058d, B-a1038377
test("accepted work review defers rejected ignore and completes require a fix", () => reviewRejectedIgnore("accepted", true, "require a fix"));

// verifies: B-c72d058d, B-a1038377
test("deferred goal acceptance checks all adjudications after unchanged", () => checkDeferredAdjudications(false, "unchanged"));

// verifies: B-c72d058d, B-a1038377
test("deferred goal acceptance checks all adjudications after receipt uncarry", () => checkDeferredAdjudications(false, "receipt uncarry"));

// verifies: B-c72d058d, B-a1038377
test("deferred goal acceptance checks all adjudications after goal retarget", () => checkDeferredAdjudications(false, "goal retarget"));

// verifies: B-c72d058d, B-a1038377
test("deferred goal acceptance checks all adjudications after behavior retarget", () => checkDeferredAdjudications(false, "behavior retarget"));

// verifies: B-c72d058d, B-a1038377
test("deferred goal acceptance checks all adjudications after defect resolution", () => checkDeferredAdjudications(false, "defect resolution"));

// verifies: B-c72d058d, B-a1038377
test("deferred goal acceptance checks all adjudications after retirement", () => checkDeferredAdjudications(false, "retirement"));

// verifies: B-c72d058d, B-a1038377
test("deferred goal acceptance checks all adjudications after uncarry", () => checkDeferredAdjudications(false, "uncarry"));

// verifies: B-c72d058d, B-a1038377
test("deferred goal acceptance checks all adjudications after target cancellation", () => checkDeferredAdjudications(false, "target cancellation"));

// verifies: B-c72d058d, B-a1038377
test("deferred work acceptance checks all adjudications after unchanged", () => checkDeferredAdjudications(true, "unchanged"));

// verifies: B-c72d058d, B-a1038377
test("deferred work acceptance checks all adjudications after receipt uncarry", () => checkDeferredAdjudications(true, "receipt uncarry"));

// verifies: B-c72d058d, B-a1038377
test("deferred work acceptance checks all adjudications after goal retarget", () => checkDeferredAdjudications(true, "goal retarget"));

// verifies: B-c72d058d, B-a1038377
test("deferred work acceptance checks all adjudications after behavior retarget", () => checkDeferredAdjudications(true, "behavior retarget"));

// verifies: B-c72d058d, B-a1038377
test("deferred work acceptance checks all adjudications after defect resolution", () => checkDeferredAdjudications(true, "defect resolution"));

// verifies: B-c72d058d, B-a1038377
test("deferred work acceptance checks all adjudications after retirement", () => checkDeferredAdjudications(true, "retirement"));

// verifies: B-c72d058d, B-a1038377
test("deferred work acceptance checks all adjudications after uncarry", () => checkDeferredAdjudications(true, "uncarry"));

// verifies: B-c72d058d, B-a1038377
test("deferred work acceptance checks all adjudications after target cancellation", () => checkDeferredAdjudications(true, "target cancellation"));

// verifies: B-e9f7a55d, B-c72d058d
test('goal review includes nested work disagreements and incomplete repairs before invoking a reviewer', () => {
  const f = fixture(1, false, true);
  const before = events(f.root, f.goalId).filter(e => e.type === 'certify.started').length;
  assert.equal(gdd(f.root, ['certify', 'run', '--goal', f.goalId]).code, 'decision_pending');
  const required = answer(f, f.certified.decision_ids[0], 'require a fix');
  assert.equal(required.ok, true, JSON.stringify(required));
  assert.equal(gdd(f.root, ['certify', 'run', '--goal', f.goalId]).code, 'repair_incomplete');
  assert.equal(events(f.root, f.goalId).filter(e => e.type === 'certify.started').length, before);
  const other = gdd(f.root, ['work', 'add', '--goal', f.goalId, '--title', 'Unrelated work']).event.payload.node_id;
  assert.equal(gdd(f.root, ['certify', 'run', '--goal', f.goalId, '--work', other]).ok, true);
});

// verifies: B-e9f7a55d, B-a1038377, B-c72d058d
test('goal PASS receipt consumption refuses later nested work decisions and repairs', () => {
  for (const mode of ['decision', 'repair']) {
    const f = fixture(1, false, true, true);
    const reviewed = gdd(f.root, ['certify', 'run', '--goal', f.goalId]);
    assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
    for (const id of reviewed.finding_ids) assert.equal(gdd(f.root, ['finding', 'ignore', '--goal', f.goalId, '--node', id, '--rationale', 'Does not meet the bar', '--evidence', 'Independent reproduction']).ok, true);
    const passed = gdd(f.root, ['certify', 'run', '--goal', f.goalId], { DISPOSITIONS: '["missed_bar","missed_bar"]' });
    assert.equal(passed.verdict, 'PASS', JSON.stringify(passed));
    const disputed = gdd(f.root, ['certify', 'run', '--goal', f.goalId, '--work', f.workId]);
    assert.equal(disputed.result, 'awaiting_decision', JSON.stringify(disputed));
    if (mode === 'repair') assert.equal(answer(f, disputed.decision_ids[0], 'require a fix').ok, true);
    const recorded = gdd(f.root, ['evidence', 'record', '--goal', f.goalId, '--subject', f.goalId, '--kind', 'certification', '--verdict', 'pass', '--summary', 'Old goal receipt', '--producer', 'coder', '--certifier', 'independent', '--basis', 'verified', '--transcript-fingerprint', passed.transcript_fingerprint]);
    assert.equal(recorded.code, 'review_stale', JSON.stringify(recorded));
    assert.ok(!receipt(f.root, f.goalId).consumed_by_operation_id);
  }
});

// verifies: B-a1038377, B-e9f7a55d
test("goal PASS receipt refuses later pending-adjudication", () => refuseLaterReceipt("pending-adjudication"));

// verifies: B-a1038377, B-e9f7a55d
test("goal PASS receipt refuses later nested-fail", () => refuseLaterReceipt("nested-fail"));

// verifies: B-a1038377, B-e9f7a55d
test("goal PASS receipt refuses later nested-incomplete", () => refuseLaterReceipt("nested-incomplete"));

// verifies: B-a1038377, B-e9f7a55d
test("goal PASS receipt refuses later goal-incomplete", () => refuseLaterReceipt("goal-incomplete"));

// verifies: B-a1038377, B-e9f7a55d, B-c72d058d
test("later goal assessment settles nested finding for receipt consumption", () => settleNestedAssessment("finding"));

// verifies: B-a1038377, B-e9f7a55d, B-c72d058d
test("later goal assessment settles nested failure for receipt consumption", () => settleNestedAssessment("failure"));

// verifies: B-a1038377, B-e9f7a55d, B-c72d058d
test("later goal assessment settles nested repair for receipt consumption", () => settleNestedAssessment("repair"));

// verifies: B-e9f7a55d, B-df5a75f5
test('a certifier-disputed ignore opens routed to assessment, leaving the goal active with next preparing decide propose', () => {
  const f = fixture(1, false, false, false, () => ({ reviewOnly: true }));
  const disputed = gdd(f.root, ['certify', 'run', '--goal', f.goalId]);
  assert.equal(disputed.result, 'awaiting_decision', JSON.stringify(disputed));
  const decision = graph(f.root, f.goalId).nodes.find(node => node.id === disputed.decision_ids[0]);
  assert.equal(decision.attributes.routing, 'assessment');
  assert.equal(JSON.parse(readFileSync(join(f.root, '.gdd/goals', f.goalId, 'goal.json'), 'utf8')).status, 'active');
  const next = gdd(f.root, ['next', '--goal', f.goalId]);
  assert.equal(next.action, 'correct_decision_proposal', JSON.stringify(next));
  assert.match(next.propose, /^decide propose --node DEC-/);
});
