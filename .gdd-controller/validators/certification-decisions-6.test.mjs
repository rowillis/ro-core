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
import { controller, gdd, graph, events, fixture, answer, revalidateCompletedRepairs } from './certification-decisions-fixture.mjs';

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs accepted goal ready repair", () => revalidateCompletedRepairs(2, "accepted", false, "repair", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs accepted goal active repair", () => revalidateCompletedRepairs(2, "accepted", false, "repair", "active"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs accepted goal done repair", () => revalidateCompletedRepairs(2, "accepted", false, "repair", "done"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs accepted goal ready criterion", () => revalidateCompletedRepairs(2, "accepted", false, "criterion", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs accepted goal ready constraint", () => revalidateCompletedRepairs(2, "accepted", false, "constraint", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs accepted work ready repair", () => revalidateCompletedRepairs(2, "accepted", true, "repair", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs accepted work active repair", () => revalidateCompletedRepairs(2, "accepted", true, "repair", "active"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs accepted work done repair", () => revalidateCompletedRepairs(2, "accepted", true, "repair", "done"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs accepted work ready criterion", () => revalidateCompletedRepairs(2, "accepted", true, "criterion", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs accepted work ready constraint", () => revalidateCompletedRepairs(2, "accepted", true, "constraint", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs accepted work ready reviewed-work", () => revalidateCompletedRepairs(2, "accepted", true, "reviewed-work", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs accepted work ready transitive", () => revalidateCompletedRepairs(2, "accepted", true, "transitive", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9d1b5da9
test('repair recovery dependency scope refuses forged bindings and unknown relations', async () => {
  const { repairRecoveryScope, graphDependents } = await import('../lib/audit.mjs');
  const repair = (id, decision_id) => ({ id, type: 'work_item', attributes: { required_repair: { decision_id, finding_id: 'FIND-0001', subject_id: 'WORK-0001', transcript_fingerprint: 'review' } } });
  const decision = (id, workId) => ({ id, type: 'decision', status: 'resolved', attributes: { choice: 'require a fix', repair_work_id: workId, ignore_disagreement: { finding_id: 'FIND-0001', subject_id: 'WORK-0001', transcript_fingerprint: 'review' } } });
  const graph = { nodes: [{ id: 'SC-0001' }, { id: 'SC-0002' }, { id: 'WORK-0001' }, repair('WORK-0002', 'DEC-0001'), repair('WORK-0003', 'DEC-0002'), decision('DEC-0001', 'WORK-0002'), decision('DEC-0002', 'WORK-0003')], edges: [
    { source: 'WORK-0001', target: 'SC-0001', relation: 'depends_on' },
    { source: 'WORK-0002', target: 'WORK-0001', relation: 'satisfies' },
    { source: 'WORK-0003', target: 'SC-0001', relation: 'constrained_by' },
    { source: 'WORK-0002', target: 'SC-0002', relation: 'unrecognized' },
    { source: 'SC-0001', target: 'WORK-0001', relation: 'derived_from' },
  ] };
  assert.deepEqual(graphDependents(graph, 'SC-0002'), []);
  assert.equal(repairRecoveryScope(graph).has('SC-0002'), false);
  assert.equal(repairRecoveryScope(graph).get('SC-0001'), true);
  const binding = graph.nodes.at(-1).attributes;
  for (const [field, value] of [['choice', 'accept the ignore'], ['repair_work_id', 'WORK-0002']]) {
    const saved = binding[field]; binding[field] = value;
    assert.equal(repairRecoveryScope(graph).get('SC-0001'), false);
    assert.equal(repairRecoveryScope(graph).get('WORK-0002'), true);
    binding[field] = saved;
  }
  for (const field of ['finding_id', 'subject_id', 'transcript_fingerprint']) {
    const saved = binding.ignore_disagreement[field]; binding.ignore_disagreement[field] = 'unrecognized';
    assert.equal(repairRecoveryScope(graph).get('SC-0001'), false);
    binding.ignore_disagreement[field] = saved;
  }
});

// verifies: B-1d2d9ff1
test('controller required repairs describe every identity without changing canonical repair records', () => {
  const f = fixture(1);
  const repair = answer(f, f.certified.decision_ids[0], 'require a fix');
  assert.equal(repair.ok, true, JSON.stringify(repair));
  const before = ['goal.json', 'graph.json', 'events.jsonl'].map(name => readFileSync(join(f.root, '.gdd/goals', f.goalId, name)));
  const machine = gdd(f.root, ['status', '--goal', f.goalId, '--full']);
  const result = spawnSync(process.execPath, [controller, '--workspace', f.root, 'status', '--goal', f.goalId, '--full', '--text'], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr);
  const section = result.stdout.split('  required repairs:')[1].split('  out of envelope:')[0];
  assert.ok(section.includes(`work id: Repair FIND-0001: Defect 0 (${repair.repair_work_id}) in Decision fixture (${f.goalId})`), section);
  assert.ok(section.includes(`finding id: Defect 0 (${f.findings[0]}) in Decision fixture (${f.goalId})`));
  assert.ok(section.includes(`decision id: FIND-0001: accept the coder's ignore or require a fix? (${f.certified.decision_ids[0]}) in Decision fixture (${f.goalId})`));
  assert.ok(section.includes(`subject id: Decision fixture (${f.goalId})`));
  assert.ok(section.includes(`transcript fingerprint: ${machine.required_repairs[0].transcript_fingerprint}`));
  const compact = spawnSync(process.execPath, [controller, "--workspace", f.root, "status", "--goal", f.goalId, "--text"], { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  assert.equal(compact.status, 0, compact.stderr);
  const compactSection = compact.stdout.split("  required repairs:")[1].split("  out of envelope:")[0];
  for (const expected of [`Repair FIND-0001: Defect 0 (${repair.repair_work_id})`, `Defect 0 (${f.findings[0]})`, `accept the coder's ignore or require a fix? (${f.certified.decision_ids[0]})`, `subject id: Decision fixture (${f.goalId})`]) assert.ok(compactSection.includes(expected), compactSection);
  assert.equal(machine.required_repairs.length, 1);
  assert.deepEqual(machine.required_repairs[0], { work_id: repair.repair_work_id, ...graph(f.root, f.goalId).nodes.find(n => n.id === repair.repair_work_id).attributes.required_repair, ready: false, evidence_id: null });
  assert.deepEqual(['goal.json', 'graph.json', 'events.jsonl'].map(name => readFileSync(join(f.root, '.gdd/goals', f.goalId, name))), before);
});

// verifies: B-1d2d9ff1
test('controller release cost heading uses the stored name and retains machine scope and rows', () => {
  const f = fixture(1);
  const release = gdd(f.root, ['release', 'create', '--name', 'Readable repair delivery', '--goal', f.goalId]);
  assert.equal(release.ok, true, JSON.stringify(release));
  const machine = gdd(f.root, ['cost', '--release', release.release_id]);
  const result = spawnSync(process.execPath, [controller, '--workspace', f.root, 'cost', '--release', release.release_id, '--text'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.split('\n')[0], `Cost: release Readable repair delivery (${release.release_id})`);
  assert.equal(machine.scope, `release ${release.release_id}`);
  assert.deepEqual(machine.rows.map(row => row.goal_id), [f.goalId]);
  assert.ok(result.stdout.includes(`Decision fixture (${f.goalId})`));
  assert.ok(result.stdout.includes('Totals over 1 goal(s)'));
});

// verifies: B-1d2d9ff1, B-398a9ed8, B-ae66fe4b
test('controller handoff checkpoint names the unavailable session description and its actual source', () => {
  const f = fixture(1);
  const machine = gdd(f.root, ['handoff', '--goal', f.goalId]);
  const result = spawnSync(process.execPath, [controller, '--workspace', f.root, 'handoff', '--goal', f.goalId], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const id = machine.checkpoint.session_id;
  assert.match(id, /^SESSION-[a-f0-9]{24}$/);
  assert.ok(result.stdout.includes(`Checkpoint: Description unavailable (${id}) — .gdd/sessions/${id}/session.json: no usable description recorded`), result.stdout);
  assert.ok(result.stdout.includes(`Run: ${machine.next.run}`));
  assert.ok(result.stdout.includes(`full record ${machine.decision_digest.full_record}`));
  assert.ok(Buffer.byteLength(result.stdout) < 6000);
});
