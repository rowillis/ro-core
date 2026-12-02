// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fixtureControllerArgs } from './session-fixture.mjs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { certificationReportSkeleton } from '../lib/certification-report.mjs';
import { proposalReportSkeleton } from '../lib/proposals.mjs';

const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));

// verifies: B-da0626f8
test('skeletons carry the round and the goal evidence in the closed part', () => {
  const request = { protocol: 'gdd-certification/1', phase: 'certify', request_id: 'r', subject_id: 'G', check_ids: ['SC-0001'], corrects: null };
  const known = [{ id: 'FIND-0001', check_ids: ['SC-0001'], adjudication: { disposition: 'fixed', evidence: ['EVD-0003'] } }];
  const { closed } = certificationReportSkeleton(request, known, ['O-1'], { round: 3, goalEvidenceIds: ['EVD-0001'] });
  assert.equal(closed.round, 3);
  assert.deepEqual(closed.evidence_ids, ['EVD-0001', 'EVD-0003']);
  const proposalRequest = { request_id: 'REQ-1', goal_id: 'G', decision_id: 'D', proposal_id: 'P', proposal_revision: 1, proposal_digest: 'x', reviewed_fingerprint: 'y', payload: { evidence_refs: [] } };
  assert.equal(proposalReportSkeleton(proposalRequest, 2).closed.round, 2);
});

// verifies: B-da0626f8
test('the brief certify run hands over carries the skeleton with round and recorded goal evidence', (t) => {
  const root = fixtureDir('gdd-skeleton-brief-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.GDD_GATES_RUNNING;
  delete env.GDD_CERTIFICATION_CONFIG;
  const run = (...args) => {
    const result = spawnSync(process.execPath, [controller, '--workspace', root, ...args], { encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout;
  };
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('config', 'user.email', 'fixture@example.test');
  git('config', 'user.name', 'Fixture');
  run('init');
  writeFileSync(join(root, 'product.test.mjs'), "import test from 'node:test'; test('product result', () => {});\n");
  run('test', 'configure', '--pattern', '*.test.mjs', '--command', 'node --test --test-reporter=tap {files}', '--results', 'tap', '--approved-by', 'Fixture');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'base');
  const goal = JSON.parse(run('goal', 'start', '--title', 'Skeleton brief', '--outcome', 'Reports are valid', '--success', 'Skeleton is in the brief', '--legacy-source', 'fixture', '--approved-by', 'Test Approver')).goal_id;
  git('add', '-A');
  git('commit', '--quiet', '-m', 'goal');
  run('evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'skeleton fixture evidence');
  const revDir = fixtureDir('gdd-skeleton-rev-');
  t.after(() => rmSync(revDir, { recursive: true, force: true }));
  const saved = join(revDir, 'saved-brief.md');
  const reviewer = join(revDir, 'stub-reviewer.mjs');
  writeFileSync(reviewer, `import { copyFileSync } from 'node:fs'; copyFileSync(process.argv[2], ${JSON.stringify(saved)}); process.exit(1);\n`);
  run('certify', 'configure', '--reviewer', 'stub', '--invoke', `'${process.execPath}' '${reviewer}' {brief}`, '--approved-by', 'fixture');
  const ran = spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', root, 'certify', 'run', '--goal', goal, '--json']), { encoding: 'utf8', env });
  assert.ok(existsSync(saved), ran.stdout + ran.stderr);
  const text = readFileSync(saved, 'utf8');
  const line = text.split('Report skeleton (')[1]?.split('\n')[1];
  assert.ok(line, text);
  const { closed, report } = JSON.parse(line);
  assert.equal(closed.round, 1);
  assert.ok(closed.evidence_ids.some(id => id.startsWith('EVD-')), JSON.stringify(closed));
  assert.equal(report.subject_id, goal);
  assert.equal(report.proposed_verdict, null);
});
