// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));
function gdd(root, args, env = {}) {
  const merged = { ...process.env, ...env };
  delete merged.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [controller, '--workspace', root, ...args], { encoding: 'utf8', env: merged });
  assert.ok(result.stdout, result.stderr);
  return JSON.parse(result.stdout);
}
function git(root, ...args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
function commit(root) { git(root, 'add', '.'); git(root, 'commit', '-qm', 'fixture'); }
function fixture(t, { lfs = true } = {}) {
  const root = realpathSync(fixtureDir('gdd-checkout-'));
  const trees = realpathSync(fixtureDir('gdd-checkout-trees-'));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(trees, { recursive: true, force: true }); });
  assert.equal(gdd(root, ['init']).ok, true);
  git(root, 'init', '-qb', 'main');
  git(root, 'config', 'user.name', 'Fixture');
  git(root, 'config', 'user.email', 'fixture@example.invalid');
  if (lfs) {
    git(root, 'lfs', 'install', '--local');
    writeFileSync(join(root, '.gitattributes'), '.gdd/sessions/events.jsonl filter=lfs diff=lfs merge=lfs -text\n');
  }
  commit(root);
  const start = gdd(root, ['goal', 'start', '--title', 'Checkout fixture', '--outcome', 'Checkout works', '--success', 'It works', '--legacy-source', 'checkout fixture', '--approved-by', 'Test Approver']);
  assert.equal(start.ok, true, JSON.stringify(start));
  const session = gdd(root, ['session', 'start', '--goal', start.goal_id, '--interval-seconds', '600', '--approved-by', 'Fixture human']);
  assert.equal(session.ok, true, JSON.stringify(session));
  commit(root);
  return { root, trees, goal: start.goal_id, session: session.session.session_id, branch: start.goal.branch, slug: start.goal.branch.replace(/^goal\//, '') };
}
function events(f) { return readFileSync(join(f.root, `.gdd/goals/${f.goal}/events.jsonl`), 'utf8'); }
function state(f) { return git(f.root, 'status', '--porcelain') + git(f.root, 'worktree', 'list', '--porcelain') + events(f); }
// The placeholder a fresh worktree holds until the journal is fetched.
const SKIP_SMUDGE = { GIT_LFS_SKIP_SMUDGE: '1' };

// verifies: B-4358f541
test('goal checkout creates the goal worktree from its integration branch with a readable session journal', t => {
  const f = fixture(t);
  const out = gdd(f.root, ['goal', 'checkout', '--goal', f.goal, '--root', f.trees], SKIP_SMUDGE);
  assert.equal(out.ok, true, JSON.stringify(out));
  const path = join(f.trees, f.slug);
  assert.equal(out.path, path);
  assert.equal(git(path, 'symbolic-ref', 'HEAD'), `refs/heads/${f.branch}`);
  assert.equal(git(f.root, 'rev-parse', f.branch), git(f.root, 'rev-parse', 'main'));
  assert.equal(JSON.parse(readFileSync(join(f.root, `.gdd/goals/${f.goal}/goal.json`), 'utf8')).checkout, path);
  assert.ok(events(f).includes('"goal.checked-out"'));
  assert.doesNotMatch(readFileSync(join(path, '.gdd/sessions/events.jsonl'), 'utf8'), /^version https:\/\/git-lfs/);
  const status = gdd(path, ['session', 'status', '--session', f.session]);
  assert.equal(status.ok, true, JSON.stringify(status));
  assert.equal(status.timing, 'known', JSON.stringify(status));
});

// verifies: B-4358f541
test('goal checkout again prints the same path and changes nothing', t => {
  const f = fixture(t);
  const first = gdd(f.root, ['goal', 'checkout', '--goal', f.goal, '--root', f.trees]);
  assert.equal(first.ok, true, JSON.stringify(first));
  commit(f.root);
  const before = state(f);
  const again = gdd(f.root, ['goal', 'checkout', '--goal', f.goal, '--root', f.trees]);
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.path, first.path);
  assert.equal(again.applied, false);
  assert.equal(state(f), before);
});

// verifies: B-4358f541
test('goal checkout refuses worktree_conflict when the path holds another branch', t => {
  const f = fixture(t);
  git(f.root, 'worktree', 'add', '-q', '-b', 'other', join(f.trees, f.slug), 'main');
  const before = state(f);
  const out = gdd(f.root, ['goal', 'checkout', '--goal', f.goal, '--root', f.trees]);
  assert.equal(out.code, 'worktree_conflict', JSON.stringify(out));
  assert.equal(state(f), before);
});

// verifies: B-4358f541
test('goal checkout refuses worktree_conflict when the path holds something that is not a worktree', t => {
  const f = fixture(t);
  mkdirSync(join(f.trees, f.slug), { recursive: true });
  writeFileSync(join(f.trees, f.slug, 'stray.txt'), 'not a checkout\n');
  const before = state(f);
  const out = gdd(f.root, ['goal', 'checkout', '--goal', f.goal, '--root', f.trees]);
  assert.equal(out.code, 'worktree_conflict', JSON.stringify(out));
  assert.equal(state(f), before);
});

function noLfsEnv(t) {
  if (process.platform !== 'win32') return { PATH: '/usr/bin:/bin' };
  const fake = fixtureDir('gdd-no-lfs-');
  writeFileSync(join(fake, 'git-lfs.exe'), '');
  t.after(() => rmSync(fake, { recursive: true, force: true }));
  return { GIT_EXEC_PATH: fake };
}

// verifies: B-4358f541
test('goal checkout refuses lfs_unavailable with the pull command when Git LFS is missing', t => {
  const f = fixture(t);
  const env = noLfsEnv(t);
  if (spawnSync('git', ['lfs', 'version'], { env: { ...process.env, ...env } }).status === 0) return t.skip('git-lfs is on the base PATH');
  const before = state(f);
  const out = gdd(f.root, ['goal', 'checkout', '--goal', f.goal, '--root', f.trees], env);
  assert.equal(out.code, 'lfs_unavailable', JSON.stringify(out));
  assert.match(out.details.command, /lfs pull --include=\.gdd\/sessions\/events\.jsonl/);
  assert.equal(state(f), before);
});

// verifies: B-4358f541
test('goal checkout dry run writes nothing', t => {
  const f = fixture(t);
  const before = state(f);
  const out = gdd(f.root, ['goal', 'checkout', '--goal', f.goal, '--root', f.trees, '--dry-run']);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.path, join(f.trees, f.slug));
  assert.equal(state(f), before);
});

// verifies: B-4358f541
test('goal checkout needs no Git LFS when the session journal is ordinary Git content', t => {
  const f = fixture(t, { lfs: false });
  assert.equal(git(f.root, 'check-attr', 'filter', '--', '.gdd/sessions/events.jsonl'), '.gdd/sessions/events.jsonl: filter: unspecified');
  const env = noLfsEnv(t);
  if (spawnSync('git', ['lfs', 'version'], { env: { ...process.env, ...env } }).status === 0) return t.skip('git-lfs is on the base PATH');
  const out = gdd(f.root, ['goal', 'checkout', '--goal', f.goal, '--root', f.trees], env);
  assert.equal(out.ok, true, JSON.stringify(out));
  const path = join(f.trees, f.slug);
  assert.equal(git(path, 'symbolic-ref', 'HEAD'), `refs/heads/${f.branch}`);
  const status = gdd(path, ['session', 'status', '--session', f.session], env);
  assert.equal(status.ok, true, JSON.stringify(status));
});

// verifies: B-4358f541
test('goal checkout refuses goal_immutable for a cancelled or migrated goal', t => {
  const f = fixture(t);
  for (const legacyStatus of ['cancelled', 'migrated']) {
    const start = gdd(f.root, ['goal', 'start', '--title', `Ended ${legacyStatus}`, '--outcome', 'Ended', '--success', 'Ended', '--legacy-source', `ended ${legacyStatus}`, '--approved-by', 'Test Approver', '--legacy-status', legacyStatus]);
    assert.equal(start.ok, true, JSON.stringify(start));
    assert.equal(start.goal.status, legacyStatus);
    commit(f.root);
    const before = state(f) + readFileSync(join(f.root, `.gdd/goals/${start.goal_id}/events.jsonl`), 'utf8');
    const out = gdd(f.root, ['goal', 'checkout', '--goal', start.goal_id, '--root', f.trees]);
    assert.equal(out.code, 'goal_immutable', JSON.stringify(out));
    assert.equal(out.details.status, legacyStatus);
    assert.equal(state(f) + readFileSync(join(f.root, `.gdd/goals/${start.goal_id}/events.jsonl`), 'utf8'), before);
  }
});

// verifies: B-4358f541
test('goal checkout refuses integration_branch_missing when the integration branch does not exist', t => {
  const f = fixture(t);
  git(f.root, 'branch', '-m', 'main', 'trunk');
  const before = state(f);
  const out = gdd(f.root, ['goal', 'checkout', '--goal', f.goal, '--root', f.trees]);
  assert.equal(out.code, 'integration_branch_missing', JSON.stringify(out));
  assert.equal(out.details.integration_branch, 'main');
  assert.equal(state(f), before);
});
