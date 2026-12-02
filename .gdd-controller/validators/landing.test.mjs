// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import { preTargetedCloseFixture } from './legacy-close-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testShell } from '../lib/run.mjs';
const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));
// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here certifies with --manual, so it must not inherit that one.
delete process.env.GDD_CERTIFICATION_CONFIG;
function gdd(root, ...args) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [controller, '--workspace', root, ...args], { encoding: 'utf8', env });
  assert.ok(result.stdout, result.stderr);
  return JSON.parse(result.stdout);
}
function git(root, ...args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
function commit(root) { git(root, 'add', '.'); git(root, 'commit', '-qm', 'fixture'); return git(root, 'rev-parse', 'HEAD'); }
function fixture(t, close = true) {
  const root = fixtureDir('gdd-landing-');
  t.after(() => spawnSync('rm', ['-rf', root]));
  assert.equal(gdd(root, 'init').ok, true);
  git(root, 'init', '-qb', 'main');
  git(root, 'config', 'user.name', 'Fixture');
  git(root, 'config', 'user.email', 'fixture@example.invalid');
  commit(root);
  const start = gdd(root, 'goal', 'start', '--title', 'Landing fixture', '--outcome', 'Landing works', '--success', 'It works', '--legacy-source', 'landing fixture', '--approved-by', 'Test Approver');
  assert.equal(start.ok, true, JSON.stringify(start));
  const goal = start.goal_id;
  const branch = start.goal.branch;
  commit(root);
  git(root, 'checkout', '-qb', branch);
  const f = { root, goal, branch, start };
  if (close) satisfy(f);
  return f;
}
function satisfy(f) {
  assert.equal(gdd(f.root, 'evidence', 'record', '--goal', f.goal, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Fixture passed').ok, true);
  assert.equal(gdd(f.root, 'evidence', 'record', '--goal', f.goal, '--subject', f.goal, '--kind', 'certification', '--manual', '--approved-by', 'Rodney Willis', '--basis', 'verified', '--certifier', 'fixture person', '--producer', 'fixture/reasoning', '--verdict', 'pass', '--summary', 'Fixture certified').ok, true);
  preTargetedCloseFixture(f.root, ['goal', 'close', '--goal', f.goal]);
  const __closed = gdd(f.root, 'goal', 'close', '--goal', f.goal);
  assert.equal(__closed.ok, true, JSON.stringify(__closed));
  commit(f.root);
}
function state(f) { return git(f.root, 'status', '--porcelain') + readFileSync(join(f.root, `.gdd/goals/${f.goal}/events.jsonl`), 'utf8'); }
function refuse(f, args, code) { const before = state(f); assert.equal(gdd(f.root, ...args).code, code); assert.equal(state(f), before); }

// verifies: B-0acebc93, B-f3c7556c
test('the standing merge grant lets landing run without a person, and only landing', t => {
  const f = fixture(t);
  const autonomyPath = join(f.root, '.gdd/autonomy.json');
  const landing = () => gdd(f.root, 'next', '--goal', f.goal);
  // Without the grant, landing waits for a person.
  let next = landing();
  assert.equal(next.action, 'land_goal');
  assert.equal(next.human_authorization_required, true, JSON.stringify(next));
  assert.equal(next.merge_grant, null);
  // Enabling and revoking need a person and change nothing without one.
  assert.equal(gdd(f.root, 'autonomy', 'merge', 'enable').code, 'human_authorization_required');
  assert.equal(gdd(f.root, 'autonomy', 'merge', 'disable').code, 'human_authorization_required');
  assert.equal(gdd(f.root, 'autonomy', 'merge', 'disable', '--approved-by', 'Pat').code, 'not_enabled');
  assert.equal(gdd(f.root, 'autonomy', 'merge', 'enable', '--approved-by', 'Pat', '--dry-run').applied, false);
  assert.equal(landing().human_authorization_required, true);
  const enabled = gdd(f.root, 'autonomy', 'merge', 'enable', '--approved-by', 'Pat');
  assert.equal(enabled.ok, true, JSON.stringify(enabled));
  assert.equal(enabled.merge_grant.id, 'RMG-0001');
  assert.equal(enabled.merge_grant.approved_by, 'Pat');
  assert.deepEqual(enabled.merge_grant.covers, ['merge satisfied goals into the integration branch locally']);
  // One grant per repository.
  assert.equal(gdd(f.root, 'autonomy', 'merge', 'enable', '--approved-by', 'Pat').code, 'already_enabled');
  next = landing();
  assert.equal(next.action, 'land_goal');
  assert.equal(next.human_authorization_required, false, JSON.stringify(next));
  assert.equal(next.merge_grant, 'RMG-0001');
  assert.equal(next.session.end, false);
  // The merge grant is not the autonomous-run grant, and either survives the other's changes.
  const shown = gdd(f.root, 'autonomy');
  assert.equal(shown.grant, null);
  assert.equal(shown.merge_grant.id, 'RMG-0001');
  assert.equal(gdd(f.root, 'autonomy', 'enable', '--approved-by', 'Pat').ok, true);
  assert.equal(gdd(f.root, 'autonomy', 'disable', '--approved-by', 'Pat').ok, true);
  assert.equal(JSON.parse(readFileSync(autonomyPath, 'utf8')).merge_grant.id, 'RMG-0001');
  // Revoking moves it to history and landing waits for a person again.
  const revoked = gdd(f.root, 'autonomy', 'merge', 'disable', '--approved-by', 'Lee');
  assert.equal(revoked.ok, true, JSON.stringify(revoked));
  assert.equal(revoked.revoked.revoked_by, 'Lee');
  const stored = JSON.parse(readFileSync(autonomyPath, 'utf8'));
  assert.equal(stored.merge_grant, null);
  assert.deepEqual(stored.merge_history.map(row => row.id), ['RMG-0001']);
  assert.equal(stored.history.length, 1, 'the autonomous-run history is kept');
  assert.equal(landing().human_authorization_required, true);
  assert.equal(gdd(f.root, 'autonomy', 'merge', 'enable', '--approved-by', 'Pat').merge_grant.id, 'RMG-0002');
});

// verifies: B-0acebc93
test('an unreadable merge grant refuses rather than granting or withholding silently', t => {
  const f = fixture(t);
  writeFileSync(join(f.root, '.gdd/autonomy.json'), JSON.stringify({ schema_version: '1.0', grant: null, history: [], merge_grant: 'yes' }));
  assert.equal(gdd(f.root, 'next', '--goal', f.goal).code, 'unreadable_state');
  assert.equal(gdd(f.root, 'autonomy', 'merge', 'enable', '--approved-by', 'Pat').code, 'unreadable_state');
});

// verifies: B-0acebc93
test('autonomy merge refuses unknown words or extraneous per-sub-action flags and writes nothing', t => {
  const f = fixture(t);
  const autonomyPath = join(f.root, '.gdd/autonomy.json');
  for (const words of [[], ['unknown'], ['enable', 'now']]) {
    assert.equal(gdd(f.root, 'autonomy', 'merge', ...words, '--approved-by', 'Pat').code, 'invalid_value', words.join(' '));
  }
  assert.equal(gdd(f.root, 'autonomy', 'merge', 'enable', '--tier', 'local_main', '--approved-by', 'Pat').code, 'invalid_value');
  assert.equal(gdd(f.root, 'autonomy', 'merge', 'grant', '--goal', f.goal, '--tier', 'local_main', '--approved-by', 'Pat', '--dry-run').applied, false);
  assert.equal(readdirSync(join(f.root, '.gdd')).includes('autonomy.json'), false, autonomyPath);
});

// verifies: B-0acebc93, B-f3c7556c
test('autonomy merge grant lets a satisfied goal land locally and expires on goal land', t => {
  const f = fixture(t);
  const granted = gdd(f.root, 'autonomy', 'merge', 'grant', '--goal', f.goal, '--tier', 'local_main', '--approved-by', 'Pat');
  assert.equal(granted.ok, true, JSON.stringify(granted));
  assert.equal(granted.grant.id, 'SMG-0001');
  assert.equal(granted.grant.tier, 'local_main');
  assert.equal(granted.grant.force_push, false);
  const next = gdd(f.root, 'next', '--goal', f.goal);
  assert.equal(next.action, 'land_goal');
  assert.equal(next.human_authorization_required, false);
  assert.equal(next.merge_grant, 'SMG-0001');
  assert.equal(next.merge_tier, 'local_main');
  git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--ff-only', f.branch); git(f.root, 'branch', '-d', f.branch);
  const landed = gdd(f.root, 'goal', 'land', '--goal', f.goal);
  assert.equal(landed.ok, true, JSON.stringify(landed));
  const after = gdd(f.root, 'autonomy', '--goal', f.goal);
  assert.equal(after.scoped_merge_grants.length, 0);
  assert.equal(after.scoped_merge_history.length, 1);
  assert.equal(after.scoped_merge_history[0].status, 'expired');
  assert.equal(after.scoped_merge_history[0].expired_reason, 'goal.landed');
  assert.equal(after.merge_authority.tier, null);
});

// verifies: B-f3c7556c, B-0565c26a
test('satisfied goals select driver landing and acceptance refuses until landed', t => {
  const f = fixture(t);

  const next = gdd(f.root, 'next', '--goal', f.goal);
  assert.equal(next.action, 'land_goal');
  assert.equal(next.role, null);
  assert.equal(next.run, null);
  assert.ok(next.git.some(line => line.includes('merge') && line.includes(f.branch)));
  assert.ok(next.git.some(line => line.includes('branch -d')));
  assert.ok(next.git.every(line => typeof line === 'string')); 
});

// verifies: B-f3c7556c, B-0565c26a
test('acceptance refuses a satisfied unlanded goal', t => {
  const f = fixture(t);
  refuse(f, ['goal', 'accept', '--goal', f.goal, '--approved-by', 'tester'], 'goal_not_landed');
});

// verifies: B-f3c7556c, B-0565c26a
test('standalone goals record main as their integration branch', t => {
  const f = fixture(t, false);
  assert.equal(f.start.goal.integration_branch, 'main');
});

// verifies: B-f3c7556c, B-0565c26a
test('goal land refuses unmerged, present branch, then remaining worktree without writes', t => {
  const f = fixture(t);
  const land = ['goal', 'land', '--goal', f.goal];
  refuse(f, land, 'branch_not_merged');
  git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--ff-only', f.branch);
  refuse(f, land, 'branch_present');
  const wt = join(f.root, 'checkout');
  git(f.root, 'worktree', 'add', wt, f.branch);
  // Simulate a branch ref removed while its checkout still names it.
  git(f.root, 'update-ref', '-d', `refs/heads/${f.branch}`);
  refuse(f, land, 'worktree_present');
  git(wt, 'checkout', '--detach', git(f.root, 'rev-parse', 'main'));
  git(f.root, 'worktree', 'remove', wt);
  assert.equal(gdd(f.root, ...land).command, 'goal.landed');
  assert.equal(gdd(f.root, 'next', '--goal', f.goal).action, 'none');
  assert.equal(gdd(f.root, 'goal', 'accept', '--goal', f.goal, '--approved-by', 'tester').ok, true);
});

/** Rewrite the checkout's closing observation so its serialized form passes Linux's 128 KiB argument limit. */
function padClosingObservation(root, goal, tail) {
  const path = join(root, `.gdd/goals/${goal}/events.jsonl`);
  const lines = readFileSync(path, 'utf8').trimEnd().split('\n');
  const index = lines.findLastIndex(line => JSON.parse(line).type === 'goal.satisfied');
  const event = JSON.parse(lines[index]);
  event.payload.fixture_padding = 'p'.repeat(150 * 1024) + tail;
  lines[index] = JSON.stringify(event);
  writeFileSync(path, lines.join('\n') + '\n');
  assert.ok(Buffer.byteLength(lines[index]) > 128 * 1024);
  return lines[index];
}

// verifies: B-626c4f8f, B-f3c7556c
test('goal land proves a closing observation larger than one Linux argument merged', t => {
  const f = fixture(t);
  padClosingObservation(f.root, f.goal, 'whole');
  commit(f.root);
  const land = ['goal', 'land', '--goal', f.goal];
  refuse(f, land, 'branch_not_merged');
  git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--ff-only', f.branch);
  // branch_present is checked only after the observation is proven merged.
  refuse(f, land, 'branch_present');
  git(f.root, 'branch', '-d', f.branch);
  assert.equal(gdd(f.root, ...land).command, 'goal.landed');
});

// verifies: B-626c4f8f, B-f3c7556c
test('goal land finds a large closing observation that a commit rewrote from a line with the same leading bytes', t => {
  const f = fixture(t);
  padClosingObservation(f.root, f.goal, 'draft');
  commit(f.root);
  padClosingObservation(f.root, f.goal, 'final');
  commit(f.root);
  git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--ff-only', f.branch);
  git(f.root, 'branch', '-d', f.branch);
  assert.equal(gdd(f.root, 'goal', 'land', '--goal', f.goal).command, 'goal.landed');
});

// verifies: B-626c4f8f, B-f3c7556c
test('goal land refuses when the integration line holds only a large observation sharing the leading bytes', t => {
  const f = fixture(t);
  // main has the goal's code and close commit; only the final observation differs.
  git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--ff-only', f.branch); git(f.root, 'checkout', f.branch);
  const witness = padClosingObservation(f.root, f.goal, 'merged-elsewhere');
  commit(f.root);
  const wt = join(f.root, 'main-checkout');
  git(f.root, 'worktree', 'add', wt, 'main');
  const lookalike = padClosingObservation(wt, f.goal, 'only-a-lookalike');
  assert.equal(lookalike.slice(0, 16 * 1024), witness.slice(0, 16 * 1024));
  commit(wt);
  git(f.root, 'worktree', 'remove', wt);
  git(f.root, 'checkout', '-qb', 'driver'); git(f.root, 'branch', '-D', f.branch);
  refuse(f, ['goal', 'land', '--goal', f.goal], 'branch_not_merged');
});

// verifies: B-1456b9dd
test('a repository with no main branch is told so rather than that git is unreadable', t => {
  const f = fixture(t);
  // git init on Linux names the first branch master unless told otherwise.
  git(f.root, 'branch', '-m', 'main', 'master');
  refuse(f, ['goal', 'land', '--goal', f.goal], 'integration_branch_missing');
  const refused = gdd(f.root, 'goal', 'land', '--goal', f.goal);
  assert.match(refused.message, /no local branch named main/);
  assert.equal(refused.details.integration_branch, 'main');
});

// verifies: B-f3c7556c, B-0565c26a
test('deleting an unmerged branch or supplying an unknown Git form cannot establish landing', t => {
  const f = fixture(t);
  git(f.root, 'checkout', '-qb', 'driver'); git(f.root, 'branch', '-D', f.branch);
  refuse(f, ['goal', 'land', '--goal', f.goal], 'branch_not_merged');
  const path = join(f.root, `.gdd/goals/${f.goal}/goal.json`);
  const goal = JSON.parse(readFileSync(path)); goal.integration_branch = '--unknown'; writeFileSync(path, JSON.stringify(goal));
  refuse(f, ['goal', 'land', '--goal', f.goal], 'invalid_landing_branch');
});

for (const artifact of ['branch', 'checkout']) {
  for (const action of ['selection', 'acceptance', 'preview']) {
    // verifies: B-f3c7556c, B-c90c9fc0
    test(`goal ${action} requires renewed cleanup for a recreated ${artifact}`, t => {
      const f = fixture(t);
      git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--ff-only', f.branch);
      git(f.root, 'branch', '-d', f.branch);
      assert.equal(gdd(f.root, 'goal', 'land', '--goal', f.goal).ok, true);
      commit(f.root);
      git(f.root, 'branch', f.branch);
      const wt = join(f.root, 'recreated-checkout');
      if (artifact === 'checkout') {
        git(f.root, 'worktree', 'add', wt, f.branch);
        git(f.root, 'update-ref', '-d', `refs/heads/${f.branch}`);
      }
      if (action === 'selection') {
        const before = state(f);
        const next = gdd(f.root, 'next', '--goal', f.goal);
        assert.equal(next.action, 'land_goal');
        assert.equal(next.role, null);
        assert.ok(next.git.some(command => command.includes(artifact === 'branch' ? 'branch -d' : 'worktree remove')));
        assert.equal(state(f), before);
      } else {
        refuse(f, ['goal', 'accept', '--goal', f.goal, '--approved-by', 'tester',
          ...(action === 'preview' ? ['--dry-run'] : [])], 'goal_not_landed');
      }
      if (artifact === 'checkout') {
        git(wt, 'checkout', '--detach', 'refs/heads/main');
        git(f.root, 'worktree', 'remove', wt);
      } else git(f.root, 'branch', '-d', f.branch);
      assert.equal(gdd(f.root, 'goal', 'land', '--goal', f.goal).ok, true);
      assert.equal(gdd(f.root, 'next', '--goal', f.goal).action, 'none');
      assert.equal(gdd(f.root, 'goal', 'accept', '--goal', f.goal, '--approved-by', 'tester').ok, true);
      git(f.root, 'branch', f.branch);
      assert.equal(gdd(f.root, 'next', '--goal', f.goal).action, 'land_goal', 'accepted goals also recover cleanup');
    });
  }
}

// verifies: B-f3c7556c, B-0565c26a
test('release create and add-goal persist each member integration branch', t => {
  const f = fixture(t, false);
  const created = gdd(f.root, 'release', 'create', '--name', 'Landing release', '--goal', f.goal);
  assert.equal(created.release.branch, `release/${created.release_id.toLowerCase()}`);
  const goalPath = join(f.root, `.gdd/goals/${f.goal}/goal.json`);
  assert.equal(JSON.parse(readFileSync(goalPath)).integration_branch, created.release.branch);
  const second = gdd(f.root, 'goal', 'start', '--title', 'Second landing', '--outcome', 'It works', '--success', 'It works', '--legacy-source', 'fixture', '--approved-by', 'Test Approver');
  assert.equal(gdd(f.root, 'release', 'add-goal', '--release', created.release_id, '--goal', second.goal_id).ok, true);
  assert.equal(JSON.parse(readFileSync(join(f.root, `.gdd/goals/${second.goal_id}/goal.json`))).integration_branch, created.release.branch);
});

// verifies: B-f3c7556c, B-0565c26a
test('release land requires landed members, current verification, merged branch and cleanup', t => {
  const f = fixture(t, false);
  const created = gdd(f.root, 'release', 'create', '--name', 'Landing release', '--goal', f.goal);
  const rel = created.release_id;
  const branch = `release/${rel.toLowerCase()}`;
  git(f.root, 'branch', branch);
  satisfy(f);
  const land = ['release', 'land', '--release', rel];
  refuse(f, land, 'member_not_landed');
  git(f.root, 'checkout', branch); git(f.root, 'merge', '--ff-only', f.branch); git(f.root, 'branch', '-d', f.branch);
  const landed = gdd(f.root, 'goal', 'land', '--goal', f.goal);
  assert.equal(landed.ok, true, JSON.stringify(landed));
  refuse(f, land, 'composition_unverified');
  commit(f.root);
  const verified = gdd(f.root, 'release', 'verify', '--release', rel, '--summary', 'Fixture composition passed');
  assert.equal(verified.ok, true, JSON.stringify(verified));
  assert.equal(verified.release.composition_evidence.at(-1).full_run.source, 'gdd');
  commit(f.root);
  refuse(f, land, 'branch_not_merged');
  git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--ff-only', branch);
  refuse(f, land, 'branch_present');
  git(f.root, 'branch', '-d', branch);
  assert.equal(gdd(f.root, ...land).command, 'release.landed');
});

// verifies: B-1456b9dd
test('release land and a landed release\'s verification say plainly that main is missing', t => {
  const f = fixture(t, false);
  const rel = gdd(f.root, 'release', 'create', '--name', 'Missing main release', '--goal', f.goal).release_id;
  const branch = `release/${rel.toLowerCase()}`;
  git(f.root, 'branch', branch);
  satisfy(f);
  git(f.root, 'checkout', branch); git(f.root, 'merge', '--ff-only', f.branch); git(f.root, 'branch', '-d', f.branch);
  assert.equal(gdd(f.root, 'goal', 'land', '--goal', f.goal).ok, true);
  commit(f.root);
  const verify = ['release', 'verify', '--release', rel, '--summary', 'Fixture composition passed'];
  assert.equal(gdd(f.root, ...verify).ok, true);
  commit(f.root);
  git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--ff-only', branch); git(f.root, 'branch', '-d', branch);
  // git init on Linux names the first branch master unless told otherwise.
  git(f.root, 'branch', '-m', 'main', 'master');
  const land = ['release', 'land', '--release', rel];
  refuse(f, land, 'integration_branch_missing');
  git(f.root, 'branch', '-m', 'master', 'main');
  assert.equal(gdd(f.root, ...land).command, 'release.landed');
  commit(f.root);
  git(f.root, 'branch', '-m', 'main', 'master');
  const before = state(f);
  const refused = gdd(f.root, ...verify);
  assert.equal(refused.code, 'integration_branch_missing', JSON.stringify(refused));
  assert.match(refused.message, /no local branch named main/);
  assert.equal(state(f), before);
});

// verifies: B-0565c26a, B-b54ca945, B-013d0151
test('adding a member after release landing requires renewed landing and cleanup', t => {
  const f = fixture(t, false);
  const created = gdd(f.root, 'release', 'create', '--name', 'Growing landed release', '--goal', f.goal);
  const rel = created.release_id;
  const branch = created.release.branch;
  const path = join(f.root, `.gdd/releases/${rel}.json`);
  const read = () => JSON.parse(readFileSync(path));
  const verify = () => {
    const result = gdd(f.root, 'release', 'verify', '--release', rel, '--summary', 'Fixture composition passed');
    assert.equal(result.ok, true, JSON.stringify(result));
  };
  git(f.root, 'branch', branch);
  satisfy(f);
  git(f.root, 'checkout', branch); git(f.root, 'merge', '--ff-only', f.branch); git(f.root, 'branch', '-d', f.branch);
  assert.equal(gdd(f.root, 'goal', 'land', '--goal', f.goal).ok, true);
  commit(f.root); verify(); commit(f.root);
  git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--ff-only', branch); git(f.root, 'branch', '-d', branch);
  assert.equal(gdd(f.root, 'release', 'land', '--release', rel).ok, true);
  const originalLanding = read().landed_at;
  assert.ok(originalLanding);
  const second = gdd(f.root, 'goal', 'start', '--title', 'Late member', '--outcome', 'It works',
    '--success', 'It works', '--legacy-source', 'fixture', '--approved-by', 'Test Approver');
  assert.equal(second.ok, true, JSON.stringify(second));
  const member = { root: f.root, goal: second.goal_id, branch: second.goal.branch };
  commit(f.root); git(f.root, 'checkout', '-qb', member.branch); satisfy(member);
  git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--ff-only', member.branch); git(f.root, 'branch', '-d', member.branch);
  assert.equal(gdd(f.root, 'goal', 'land', '--goal', member.goal).ok, true);
  const add = ['release', 'add-goal', '--release', rel, '--goal', member.goal];
  assert.equal(gdd(f.root, ...add, '--dry-run').ok, true);
  assert.equal(read().landed_at, originalLanding);
  refuse(f, ['release', 'add-goal', '--release', rel, '--goal', f.goal], 'already_grouped');
  assert.equal(read().landed_at, originalLanding);
  const grown = gdd(f.root, ...add);
  assert.equal(grown.ok, true, JSON.stringify(grown));
  git(f.root, 'checkout', '-qb', branch);
  assert.equal(gdd(f.root, 'goal', 'land', '--goal', member.goal).ok, true);
  commit(f.root); verify();
  const ready = ['release', 'ready', '--release', rel];
  for (const flags of [[], ['--dry-run']]) refuse(f, [...ready, ...flags], 'release_not_landed');
  assert.equal(read().landed_at, undefined);
  assert.equal(grown.release.landed_at, undefined);
  commit(f.root);
  git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--ff-only', branch);
  refuse(f, ['release', 'land', '--release', rel], 'branch_present');
  git(f.root, 'branch', '-d', branch);
  assert.equal(gdd(f.root, 'release', 'land', '--release', rel).ok, true);
  commit(f.root);
  verify();
  assert.equal(gdd(f.root, ...ready).ok, true);
  assert.equal(gdd(f.root, 'release', 'deploy', '--release', rel, '--approved-by', 'Fixture person',
    '--record-deployment', '--reference', 'https://deploy.example.invalid/growth').ok, true);
});

for (const status of ['planned', 'ready']) {
  // verifies: B-0565c26a, B-b54ca945, B-07eb8570
  test(`fresh verification on a recreated ${status} release requires renewed landing`, t => {
    const f = fixture(t, false);
    const created = gdd(f.root, 'release', 'create', '--name', 'Reverified release', '--goal', f.goal);
    const rel = created.release_id;
    const branch = created.release.branch;
    const path = join(f.root, `.gdd/releases/${rel}.json`);
    const read = () => JSON.parse(readFileSync(path));
    const verify = ['release', 'verify', '--release', rel, '--summary', 'Fixture reverified'];
    git(f.root, 'branch', branch);
    satisfy(f);
    git(f.root, 'checkout', branch); git(f.root, 'merge', '--ff-only', f.branch); git(f.root, 'branch', '-d', f.branch);
    assert.equal(gdd(f.root, 'goal', 'land', '--goal', f.goal).ok, true);
    commit(f.root);
    assert.equal(gdd(f.root, ...verify).ok, true);
    commit(f.root);
    git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--ff-only', branch); git(f.root, 'branch', '-d', branch);
    assert.equal(gdd(f.root, 'release', 'land', '--release', rel).ok, true);
    commit(f.root);
    assert.equal(gdd(f.root, ...verify).ok, true);
    assert.ok(read().landed_at, 'verification on cleaned main preserves landing');
    if (status === 'ready') assert.equal(gdd(f.root, 'release', 'ready', '--release', rel).ok, true);
    commit(f.root);
    git(f.root, 'checkout', '-qb', branch);
    writeFileSync(join(f.root, 'retry-notes.txt'), 'Release retry notes\n');
    commit(f.root);
    const before = readFileSync(path, 'utf8');
    assert.equal(gdd(f.root, ...verify, '--dry-run').ok, true);
    assert.equal(readFileSync(path, 'utf8'), before);
    assert.equal(gdd(f.root, ...verify).ok, true);
    assert.equal(read().landed_at, undefined, 'old landing does not authorize the new baseline');
    const completion = status === 'planned'
      ? ['release', 'ready', '--release', rel]
      : ['release', 'deploy', '--release', rel, '--approved-by', 'Fixture person', '--record-deployment', '--reference', 'https://deploy.example.invalid/retry'];
    for (const flags of [[], ['--dry-run']]) refuse(f, [...completion, ...flags], 'release_not_landed');
    const land = ['release', 'land', '--release', rel];
    commit(f.root);
    refuse(f, land, 'branch_not_merged');
    git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--ff-only', branch);
    refuse(f, land, 'branch_present');
    git(f.root, 'branch', '-d', branch);
    assert.equal(gdd(f.root, ...land).ok, true);
    commit(f.root);
    assert.equal(gdd(f.root, ...verify).ok, true);
    assert.ok(read().landed_at);
    assert.equal(gdd(f.root, ...completion).ok, true);
  });
}

for (const status of ['planned', 'ready']) for (const artifact of ['branch', 'checkout']) for (const explicit of [false, true]) {
  // verifies: B-0565c26a, B-b54ca945, B-07eb8570, B-8d4fc5be
  test(`same-commit verification replay refreshes landing for recreated ${status} ${artifact} with ${explicit ? 'explicit' : 'derived'} operation ID`, t => {
    const f = fixture(t, false);
    const created = gdd(f.root, 'release', 'create', '--name', 'Replay release', '--goal', f.goal);
    const rel = created.release_id;
    const branch = created.release.branch;
    const path = join(f.root, `.gdd/releases/${rel}.json`);
    const read = () => JSON.parse(readFileSync(path));
    const verify = ['release', 'verify', '--release', rel, '--summary', 'Replay verification'];
    git(f.root, 'branch', branch);
    satisfy(f);
    git(f.root, 'checkout', branch); git(f.root, 'merge', '--ff-only', f.branch); git(f.root, 'branch', '-d', f.branch);
    assert.equal(gdd(f.root, 'goal', 'land', '--goal', f.goal).ok, true);
    commit(f.root);
    assert.equal(gdd(f.root, ...verify).ok, true);
    commit(f.root);
    git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--ff-only', branch); git(f.root, 'branch', '-d', branch);
    assert.equal(gdd(f.root, 'release', 'land', '--release', rel).ok, true);
    if (status === 'ready') {
      commit(f.root);
      assert.equal(gdd(f.root, ...verify).ok, true);
      assert.equal(gdd(f.root, 'release', 'ready', '--release', rel).ok, true);
    }
    commit(f.root);
    if (explicit) verify.push('--operation-id', 'replay-landing-regression');
    assert.equal(gdd(f.root, ...verify).ok, true);
    const original = read();
    const runs = readdirSync(join(f.root, '.gdd/test-runs'));
    assert.ok(original.landed_at);
    const replay = gdd(f.root, ...verify);
    assert.equal(replay.replayed, true, JSON.stringify(replay));
    assert.equal(read().landed_at, original.landed_at);
    const head = git(f.root, 'rev-parse', 'HEAD');
    const wt = join(f.root, 'recreated-checkout');
    git(f.root, 'branch', branch);
    if (artifact === 'checkout') {
      git(f.root, 'worktree', 'add', wt, branch);
      git(f.root, 'update-ref', '-d', `refs/heads/${branch}`);
    }
    const before = readFileSync(path, 'utf8');
    const completion = status === 'planned'
      ? ['release', 'ready', '--release', rel]
      : ['release', 'deploy', '--release', rel, '--approved-by', 'Fixture person', '--record-deployment', '--reference', 'https://deploy.example.invalid/replay'];
    for (const flags of [['--dry-run'], []]) {
      refuse(f, [...completion, ...flags], 'release_not_landed');
      assert.equal(readFileSync(path, 'utf8'), before, 'completion refusal preserves the release');
    }
    assert.equal(gdd(f.root, ...verify, '--dry-run').ok, true);
    assert.equal(readFileSync(path, 'utf8'), before);
    const refreshed = gdd(f.root, ...verify);
    assert.equal(refreshed.ok, true, JSON.stringify(refreshed));
    assert.equal(git(f.root, 'rev-parse', 'HEAD'), head);
    assert.equal(read().landed_at, undefined, 'replay must revoke obsolete landing');
    assert.deepEqual(read().composition_evidence, original.composition_evidence, 'replay retains the full-run observation');
    assert.deepEqual(readdirSync(join(f.root, '.gdd/test-runs')), runs, 'replay executes no tests');
    const afterRefresh = state(f) + readFileSync(path, 'utf8');
    assert.equal(gdd(f.root, ...verify).replayed, true);
    assert.equal(state(f) + readFileSync(path, 'utf8'), afterRefresh);
    for (const flags of [[], ['--dry-run']]) refuse(f, [...completion, ...flags], 'release_not_landed');
    if (artifact === 'checkout') {
      git(wt, 'checkout', '--detach', head);
      git(f.root, 'worktree', 'remove', wt);
    } else git(f.root, 'branch', '-d', branch);
    commit(f.root);
    const landed = gdd(f.root, 'release', 'land', '--release', rel);
    assert.equal(landed.ok, true, JSON.stringify(landed));
    commit(f.root);
    assert.equal(gdd(f.root, ...verify.slice(0, 6)).ok, true);
    const completed = gdd(f.root, ...completion);
    assert.equal(completed.ok, true, JSON.stringify(completed));
  });
}

for (const route of ['first landing', 'landing replay', 'ready', 'deploy']) for (const artifact of ['branch', 'checkout']) {
  // verifies: B-0565c26a, B-b54ca945, B-f3c7556c
  test(`release ${route} rejects recreated member ${artifact}`, t => {
    const f = fixture(t, false);
    const created = gdd(f.root, 'release', 'create', '--name', 'Member cleanup release', '--goal', f.goal);
    const rel = created.release_id;
    const branch = created.release.branch;
    const path = join(f.root, `.gdd/releases/${rel}.json`);
    const verify = ['release', 'verify', '--release', rel, '--summary', 'Fixture member cleanup'];
    const land = ['release', 'land', '--release', rel];
    git(f.root, 'branch', branch);
    satisfy(f);
    git(f.root, 'checkout', branch); git(f.root, 'merge', '--ff-only', f.branch); git(f.root, 'branch', '-d', f.branch);
    assert.equal(gdd(f.root, 'goal', 'land', '--goal', f.goal).ok, true);
    commit(f.root);
    assert.equal(gdd(f.root, ...verify).ok, true);
    commit(f.root);
    git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--ff-only', branch); git(f.root, 'branch', '-d', branch);
    const wt = join(f.root, 'recreated-member');
    const recreate = () => {
      git(f.root, 'branch', f.branch);
      if (artifact === 'checkout') {
        git(f.root, 'worktree', 'add', wt, f.branch);
        git(f.root, 'update-ref', '-d', `refs/heads/${f.branch}`);
      }
    };
    const clean = () => {
      if (artifact === 'checkout') {
        git(wt, 'checkout', '--detach', git(f.root, 'rev-parse', 'HEAD'));
        git(f.root, 'worktree', 'remove', wt);
      } else git(f.root, 'branch', '-d', f.branch);
    };
    const reject = args => {
      for (const flags of [['--dry-run'], []]) {
        const before = readFileSync(path, 'utf8');
        const result = gdd(f.root, ...args, ...flags);
        assert.equal(result.code, 'member_not_landed', JSON.stringify(result));
        assert.deepEqual(result.details.goal_ids, [f.goal]);
        assert.equal(readFileSync(path, 'utf8'), before);
      }
    };
    if (route === 'first landing') {
      recreate();
      reject(land);
      clean();
      assert.equal(gdd(f.root, ...land).ok, true);
      return;
    }
    assert.equal(gdd(f.root, ...land).ok, true);
    commit(f.root);
    assert.equal(gdd(f.root, ...verify).ok, true);
    if (route === 'deploy') {
      assert.equal(gdd(f.root, 'release', 'ready', '--release', rel).ok, true);
      commit(f.root);
      assert.equal(gdd(f.root, ...verify).ok, true);
    }
    const completion = route === 'landing replay' ? land : route === 'ready'
      ? ['release', 'ready', '--release', rel]
      : ['release', 'deploy', '--release', rel, '--approved-by', 'Fixture person', '--record-deployment', '--reference', 'https://deploy.example.invalid/member'];
    const head = git(f.root, 'rev-parse', 'HEAD');
    recreate();
    const before = state(f);
    assert.equal(gdd(f.root, 'next', '--goal', f.goal).action, 'land_goal');
    reject(completion);
    assert.equal(state(f), before, 'refusals preserve member events and repository files');
    assert.equal(git(f.root, 'rev-parse', 'HEAD'), head);
    clean();
    if (route === 'landing replay') commit(f.root);
    const completed = gdd(f.root, ...completion);
    assert.equal(completed.ok, true, JSON.stringify(completed));
  });
}

for (const route of ['create', 'add-goal']) {
  // verifies: B-f3c7556c, B-0565c26a
  test(`accepted members can land again after release ${route}`, t => {
    const f = fixture(t);
    git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--ff-only', f.branch); git(f.root, 'branch', '-d', f.branch);
    assert.equal(gdd(f.root, 'goal', 'land', '--goal', f.goal).ok, true);
    assert.equal(gdd(f.root, 'goal', 'accept', '--goal', f.goal, '--approved-by', 'Fixture person').ok, true);
    assert.equal(gdd(f.root, 'next', '--goal', f.goal).action, 'none');
    let member = f.goal;
    if (route === 'add-goal') {
      const seed = gdd(f.root, 'goal', 'start', '--title', 'Release seed', '--outcome', 'It works',
        '--success', 'It works', '--legacy-source', 'fixture', '--approved-by', 'Test Approver');
      assert.equal(seed.ok, true);
      member = seed.goal_id;
    }
    const created = gdd(f.root, 'release', 'create', '--name', 'Accepted landing release', '--goal', member);
    assert.equal(created.ok, true);
    if (route === 'add-goal') assert.equal(gdd(f.root, 'release', 'add-goal', '--release', created.release_id, '--goal', f.goal).ok, true);
    const goalPath = join(f.root, `.gdd/goals/${f.goal}/goal.json`);
    assert.equal(JSON.parse(readFileSync(goalPath)).landed_at, undefined);
    const next = gdd(f.root, 'next', '--goal', f.goal);
    const before = state(f);
    const unmerged = gdd(f.root, 'goal', 'land', '--goal', f.goal);
    assert.equal(state(f), before);
    assert.deepEqual({ action: next.action, refusal: unmerged.code }, { action: 'land_goal', refusal: 'branch_not_merged' });
    assert.equal(next.role, null);
    assert.equal(next.run, null);
    assert.equal(next.record, `./gdd goal land --goal ${f.goal}`);
    commit(f.root);
    for (const command of next.git) {
      const sh = testShell(command);
      const ran = spawnSync(sh.file, sh.args, { cwd: f.root, encoding: 'utf8' });
      assert.equal(ran.status, 0, `${command}: ${ran.stderr}`);
    }
    const recorded = gdd(f.root, 'goal', 'land', '--goal', f.goal);
    assert.equal(recorded.ok, true, JSON.stringify(recorded));
    const landed = JSON.parse(readFileSync(goalPath));
    assert.equal(landed.status, 'accepted');
    assert.equal(landed.integration_branch, created.release.branch);
    assert.ok(landed.landed_at);
    assert.equal(gdd(f.root, 'next', '--goal', f.goal).action, 'none');
    assert.equal(gdd(f.root, 'goal', 'land', '--goal', f.goal).replayed, true);
  });
}

for (const command of ['ready', 'deploy']) {
  // verifies: B-b54ca945
  test(`release ${command} refuses completion before landing, including dry runs`, t => {
    const f = fixture(t, false);
    const created = gdd(f.root, 'release', 'create', '--name', 'Completion release', '--goal', f.goal);
    const rel = created.release_id;
    const branch = created.release.branch;
    git(f.root, 'branch', branch);
    satisfy(f);
    git(f.root, 'checkout', branch); git(f.root, 'merge', '--ff-only', f.branch); git(f.root, 'branch', '-d', f.branch);
    assert.equal(gdd(f.root, 'goal', 'land', '--goal', f.goal).ok, true);
    // Model a release made ready by an older controller, before the landing gate.
    if (command === 'deploy') {
      const path = join(f.root, `.gdd/releases/${rel}.json`);
      const release = JSON.parse(readFileSync(path)); release.status = 'ready';
      writeFileSync(path, JSON.stringify(release, null, 2) + '\n');
    }
    const verify = () => {
      const result = gdd(f.root, 'release', 'verify', '--release', rel, '--summary', 'Fixture composition passed');
      assert.equal(result.ok, true, JSON.stringify(result));
    };
    commit(f.root); verify();
    const args = ['release', command, '--release', rel,
      ...(command === 'deploy' ? ['--approved-by', 'Fixture person', '--record-deployment', '--reference', 'https://deploy.example.invalid/1'] : [])];
    for (const flags of [[], ['--dry-run']]) refuse(f, [...args, ...flags], 'release_not_landed');
    commit(f.root);
    git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--ff-only', branch);
    for (const flags of [[], ['--dry-run']]) refuse(f, [...args, ...flags], 'release_not_landed');
    git(f.root, 'branch', '-d', branch);
    // Cleanup alone does not replace the controller's landing verification.
    refuse(f, [...args, '--dry-run'], 'release_not_landed');
    assert.equal(gdd(f.root, 'release', 'land', '--release', rel).ok, true);
    commit(f.root);
    verify();
    assert.equal(gdd(f.root, ...args, '--dry-run').ok, true);
    assert.equal(gdd(f.root, ...args).ok, true);
  });
}

for (const command of ['ready', 'deploy']) {
  // verifies: B-b54ca945, B-07eb8570, B-399112e4
  test(`release ${command} rechecks landing against the verified baseline, not the invoking checkout's HEAD`, t => {
    const f = fixture(t, false);
    const rel = gdd(f.root, 'release', 'create', '--name', 'Baseline release', '--goal', f.goal).release_id;
    const branch = `release/${rel.toLowerCase()}`;
    git(f.root, 'branch', branch);
    satisfy(f);
    git(f.root, 'checkout', branch); git(f.root, 'merge', '--ff-only', f.branch); git(f.root, 'branch', '-d', f.branch);
    assert.equal(gdd(f.root, 'goal', 'land', '--goal', f.goal).ok, true);
    commit(f.root);
    const verify = root => {
      const result = gdd(root, 'release', 'verify', '--release', rel, '--summary', 'Fixture composition passed');
      assert.equal(result.ok, true, JSON.stringify(result));
    };
    verify(f.root); commit(f.root);
    git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--ff-only', branch); git(f.root, 'branch', '-d', branch);
    if (command === 'deploy') {
      assert.equal(gdd(f.root, 'release', 'land', '--release', rel).ok, true);
      commit(f.root); verify(f.root);
      assert.equal(gdd(f.root, 'release', 'ready', '--release', rel).ok, true);
      commit(f.root); verify(f.root);
    }
    // A linked checkout on its own branch, fast-forwarded to main.
    const wt = join(fixtureDir('gdd-landing-wt-'), 'checkout');
    t.after(() => spawnSync('git', ['-C', f.root, 'worktree', 'remove', '--force', wt]));
    git(f.root, 'worktree', 'add', '-q', '-b', 'adopter', wt, 'main');
    if (command === 'ready') {
      const landed = gdd(wt, 'release', 'land', '--release', rel);
      assert.equal(landed.ok, true, JSON.stringify(landed));
    }
    // Commit what land rewrote (or anything else) on the checkout's branch; main has not moved.
    git(wt, 'add', '-A'); git(wt, 'commit', '-q', '--allow-empty', '-m', 'landing record');
    const wtPath = join(wt, `.gdd/releases/${rel}.json`);
    assert.ok(JSON.parse(readFileSync(wtPath)).landed_at);
    const args = ['release', command, '--release', rel,
      ...(command === 'deploy' ? ['--approved-by', 'Fixture person', '--record-deployment', '--reference', 'https://deploy.example.invalid/baseline'] : [])];
    // The landing record holds for the verified baseline, and a commit of controller records alone leaves the full run current (B-399112e4).
    const preview = gdd(wt, ...args, '--dry-run');
    assert.equal(preview.ok, true, JSON.stringify(preview));
    writeFileSync(join(wt, 'product.txt'), 'changed on the checkout after verification\n');
    git(wt, 'add', '-A'); git(wt, 'commit', '-q', '-m', 'product change');
    const moved = git(wt, 'rev-parse', 'HEAD');
    for (const flags of [['--dry-run'], []]) {
      const before = readFileSync(wtPath, 'utf8') + git(wt, 'status', '--porcelain');
      const refused = gdd(wt, ...args, ...flags);
      // What is stale is the full run: a product path changed after it.
      assert.equal(refused.code, 'full_run_wrong_commit', JSON.stringify(refused));
      assert.equal(refused.details.commit, moved);
      assert.equal(refused.details.path, 'product.txt');
      assert.equal(readFileSync(wtPath, 'utf8') + git(wt, 'status', '--porcelain'), before);
    }
    // Verifying an unmerged HEAD still clears landing (B-07eb8570), so completion still refuses.
    verify(wt);
    assert.equal(JSON.parse(readFileSync(wtPath)).landed_at, undefined);
    // Discard that verification; the committed landing record is intact.
    git(wt, 'reset', '-q', '--hard'); git(wt, 'clean', '-qfd');
    assert.ok(JSON.parse(readFileSync(wtPath)).landed_at);
    // Once the checkout's commit is on main, verification keeps landing and completion succeeds.
    git(f.root, 'merge', '--ff-only', 'adopter');
    verify(wt);
    assert.ok(JSON.parse(readFileSync(wtPath)).landed_at);
    const completed = gdd(wt, ...args);
    assert.equal(completed.ok, true, JSON.stringify(completed));
  });
}

// verifies: B-399112e4, B-0136909c, B-b54ca945
test('land, ready and deploy accept a full run when only controller records were committed since verification', t => {
  const f = fixture(t, false);
  const created = gdd(f.root, 'release', 'create', '--name', 'One checkout release', '--goal', f.goal);
  const rel = created.release_id;
  const branch = created.release.branch;
  git(f.root, 'branch', branch);
  satisfy(f);
  git(f.root, 'checkout', branch); git(f.root, 'merge', '--ff-only', f.branch); git(f.root, 'branch', '-d', f.branch);
  assert.equal(gdd(f.root, 'goal', 'land', '--goal', f.goal).ok, true);
  commit(f.root);
  const verified = gdd(f.root, 'release', 'verify', '--release', rel, '--summary', 'Fixture composition passed');
  assert.equal(verified.ok, true, JSON.stringify(verified));
  // Saving the verification record is a commit after the verified one; it changes only .gdd/.
  commit(f.root);
  git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--ff-only', branch); git(f.root, 'branch', '-d', branch);
  assert.equal(gdd(f.root, 'release', 'land', '--release', rel).ok, true);
  commit(f.root);
  // A product change after verification still refuses, naming the commit and path, and writes nothing.
  const productChange = () => { writeFileSync(join(f.root, 'product.txt'), `changed after verification ${Math.random()}\n`); return commit(f.root); };
  const releasePath = join(f.root, `.gdd/releases/${rel}.json`);
  const refuseMoved = args => {
    const moved = productChange();
    const before = state(f) + readFileSync(releasePath, 'utf8');
    for (const flags of [['--dry-run'], []]) {
      const refused = gdd(f.root, ...args, ...flags);
      assert.equal(refused.code, 'full_run_wrong_commit', JSON.stringify(refused));
      assert.equal(refused.details.commit, moved);
      assert.equal(refused.details.path, 'product.txt');
      assert.equal(state(f) + readFileSync(releasePath, 'utf8'), before);
    }
    git(f.root, 'reset', '-q', '--hard', 'HEAD~1');
  };
  const ready = ['release', 'ready', '--release', rel];
  const preview = gdd(f.root, ...ready, '--dry-run');
  assert.equal(preview.ok, true, JSON.stringify(preview));
  refuseMoved(ready);
  const readied = gdd(f.root, ...ready);
  assert.equal(readied.ok, true, JSON.stringify(readied));
  commit(f.root);
  const deploy = ['release', 'deploy', '--release', rel, '--approved-by', 'Fixture person', '--record-deployment', '--reference', 'https://deploy.example.invalid/1'];
  refuseMoved(deploy);
  const deployed = gdd(f.root, ...deploy);
  assert.equal(deployed.ok, true, JSON.stringify(deployed));
});

// verifies: B-f3c7556c, B-0565c26a
test('the driver commands merge and remove a linked goal worktree without force', t => {
  const f = fixture(t);
  git(f.root, 'checkout', 'main');
  const wt = join(f.root, 'goal checkout');
  git(f.root, 'worktree', 'add', wt, f.branch);
  const next = gdd(wt, 'next', '--goal', f.goal);
  assert.equal(next.action, 'land_goal');
  assert.ok(next.git.some(line => line.includes('worktree remove')));
  for (const command of next.git) {
    const shell = testShell(command);
    const ran = spawnSync(shell.file, shell.args, { cwd: f.root, encoding: 'utf8' });
    assert.equal(ran.status, 0, `${command}: ${ran.stderr}`);
  }
  assert.equal(gdd(f.root, 'goal', 'land', '--goal', f.goal).ok, true);
});

// verifies: B-f3c7556c, B-0565c26a
test('landing instructions resume after the merge and branch deletion', t => {
  const f = fixture(t);
  git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--ff-only', f.branch); git(f.root, 'branch', '-d', f.branch);
  const next = gdd(f.root, 'next', '--goal', f.goal);
  assert.equal(next.action, 'land_goal');
  assert.deepEqual(next.git, []);
});

for (const integration of ['main', 'existing release', 'new release']) {
  // verifies: B-f3c7556c, B-86bee9e5
  test(`landing commands ignore divergent tags with ${integration} integration`, t => {
    const f = fixture(t, false);
    let target = 'main';
    if (integration !== 'main') {
      const created = gdd(f.root, 'release', 'create', '--name', 'Ref collision', '--goal', f.goal);
      assert.equal(created.ok, true, JSON.stringify(created));
      target = created.release.branch;
      if (integration === 'existing release') git(f.root, 'branch', target, 'refs/heads/main');
    }
    writeFileSync(join(f.root, 'owned.txt'), 'owned code');
    const delta = gdd(f.root, 'behavior', 'capture', '--goal', f.goal, '--statement', 'The landing fixture carries an owned file.',
      '--applies-to', 'owned.txt', '--file-grain', 'owned.txt|a text file has no declaration to anchor onto');
    assert.equal(delta.ok, true, JSON.stringify(delta));
    satisfy(f);
    const owned = git(f.root, 'rev-parse', `refs/heads/${f.branch}`);
    git(f.root, 'switch', '-c', 'unrelated', 'refs/heads/main');
    writeFileSync(join(f.root, 'unrelated.txt'), 'unrelated code');
    commit(f.root);
    git(f.root, 'tag', f.branch);
    git(f.root, 'tag', 'main');
    if (target !== 'main') git(f.root, 'tag', target);
    const unrelated = git(f.root, 'rev-parse', 'HEAD');
    git(f.root, 'switch', f.branch);
    const next = gdd(f.root, 'next', '--goal', f.goal);
    assert.equal(next.action, 'land_goal');
    for (const command of next.git) {
      const sh = testShell(command);
      const ran = spawnSync(sh.file, sh.args, { cwd: f.root, encoding: 'utf8' });
      assert.equal(ran.status, 0, `${command}: ${ran.stderr}`);
    }
    assert.equal(git(f.root, 'rev-parse', `refs/heads/${target}`), owned);
    assert.equal(git(f.root, 'show', `refs/heads/${target}:owned.txt`), 'owned code');
    assert.equal(spawnSync('git', ['-C', f.root, 'cat-file', '-e', `refs/heads/${target}:unrelated.txt`]).status, 128);
    assert.equal(git(f.root, 'rev-parse', `refs/tags/${f.branch}`), unrelated);
    assert.equal(spawnSync('git', ['-C', f.root, 'show-ref', '--verify', `refs/heads/${f.branch}`]).status, 128);
  });
}
