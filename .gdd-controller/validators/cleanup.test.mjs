// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import { windowsGitBash } from './fakegit-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));
const now = '2026-10-18T12:00:00Z';
function gdd(root, ...args) {
  const run = spawnSync(process.execPath, [controller, '--workspace', root, '--now', now, ...args], { encoding: 'utf8' });
  assert.ok(run.stdout, run.stderr);
  return JSON.parse(run.stdout);
}
function git(root, ...args) {
  const run = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trim();
}
function snapshot(root) {
  const files = {};
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) files[path] = readFileSync(path).toString('base64');
    }
  }
  walk(root);
  return files;
}
function fixture(t) {
  const root = fixtureDir('gdd-cleanup-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(gdd(root, 'init').ok, true);
  git(root, 'init', '-qb', 'main');
  git(root, 'config', 'user.name', 'Fixture');
  git(root, 'config', 'user.email', 'fixture@example.invalid');
  writeFileSync(join(root, 'file'), 'initial');
  git(root, 'add', '.'); git(root, 'commit', '-qm', 'initial');
  return root;
}
function goal(root, title, date = now) {
  const started = gdd(root, 'goal', 'start', '--now', date, '--title', title, '--outcome', 'Fixture', '--success', 'Fixture', '--legacy-source', title, '--approved-by', 'Test Approver');
  assert.equal(started.ok, true, JSON.stringify(started));
  git(root, 'branch', started.goal.branch);
  return started;
}

// verifies: B-f5cabed5
test('cleanup inventories owned, cancelled, stale, ownerless and stash artifacts without writing', t => {
  const root = fixture(t);
  const merged = goal(root, 'Merged cleanup');
  const cancelled = goal(root, 'Cancelled cleanup');
  assert.equal(gdd(root, 'goal', 'cancel', '--goal', cancelled.goal_id, '--reason', 'Fixture cancellation', '--approved-by', 'Fixture person').ok, true);
  const old = goal(root, 'Old cleanup', '2026-10-03T12:00:00Z');
  // Give the old owner an old tip independent of the fixture's current commit time.
  const tree = git(root, 'rev-parse', 'HEAD^{tree}');
  const commit = spawnSync('git', ['-C', root, 'commit-tree', tree, '-m', 'old'], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: '2026-10-03T12:00:00Z', GIT_COMMITTER_DATE: '2026-10-03T12:00:00Z' } });
  assert.equal(commit.status, 0, commit.stderr);
  git(root, 'update-ref', `refs/heads/${old.goal.branch}`, commit.stdout.trim());
  git(root, 'tag', merged.goal.branch);
  git(root, 'branch', 'unknown/branch');
  git(root, 'branch', 'goal/not-a-record');
  const wt = join(root, 'checkout with spaces');
  git(root, 'worktree', 'add', wt, merged.goal.branch);
  writeFileSync(join(root, 'file'), 'stashed'); git(root, 'stash', 'push', '-m', 'unknown stash');
  git(wt, 'config', 'user.name', 'Fixture');
  git(wt, 'config', 'user.email', 'fixture@example.invalid');
  writeFileSync(join(wt, 'file'), 'owned stash'); git(wt, 'stash', 'push', '-m', 'owned stash');
  const before = snapshot(root);
  const report = gdd(root, 'cleanup');
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.deepEqual(snapshot(root), before);
  const branch = name => report.branches.find(row => row.branch === name);
  assert.equal(branch(merged.goal.branch).owner, merged.goal_id);
  assert.equal(branch(merged.goal.branch).status, 'active');
  assert.equal(branch(merged.goal.branch).merged, true);
  assert.equal(branch(merged.goal.branch).stale, false);
  assert.equal(branch(cancelled.goal.branch).stale, true);
  assert.equal(branch(old.goal.branch).stale, true);
  assert.equal(branch(old.goal.branch).merged, false);
  for (const name of ['unknown/branch', 'goal/not-a-record', 'main']) {
    assert.equal(branch(name).owner, null);
    assert.equal(branch(name).stale, true);
    assert.deepEqual(branch(name).git, []);
  }
  assert.deepEqual(branch(old.goal.branch).git, []);
  assert.ok(branch(merged.goal.branch).git.some(command => command.includes('branch -d')));
  assert.ok(branch(merged.goal.branch).git.some(command => command.includes('worktree remove')));
  const samePath = (a, b) => process.platform === 'win32'
    ? realpathSync.native(a).toLowerCase() === realpathSync.native(b).toLowerCase()
    : realpathSync(a) === realpathSync(b);
  assert.equal(report.worktrees.find(row => samePath(row.path, wt)).owner, merged.goal_id);
  assert.equal(report.stashes.length, 2);
  assert.equal(report.stashes[0].owner, merged.goal_id);
  assert.equal(report.stashes[1].owner, null);
  assert.ok(report.stashes.every(row => row.git.length === 0));
  assert.ok(report.git.length > 0);
});

// verifies: B-f5cabed5
test('cleanup uses both tip and owner activity, strictly beyond fourteen days, and release ownership', t => {
  const root = fixture(t);
  const active = goal(root, 'Recent event', '2026-10-03T12:00:00Z');
  const release = gdd(root, 'release', 'create', '--name', 'Cleanup release', '--goal', active.goal_id);
  assert.equal(release.ok, true, JSON.stringify(release));
  git(root, 'branch', release.release.branch);
  const boundaryOwner = goal(root, 'Boundary cleanup', '2026-10-03T12:00:00Z');
  const tree = git(root, 'rev-parse', 'HEAD^{tree}');
  const commit = spawnSync('git', ['-C', root, 'commit-tree', tree, '-m', 'boundary'], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: '2026-10-04T12:00:00Z', GIT_COMMITTER_DATE: '2026-10-04T12:00:00Z' } });
  assert.equal(commit.status, 0, commit.stderr);
  git(root, 'update-ref', `refs/heads/${active.goal.branch}`, commit.stdout.trim());
  git(root, 'update-ref', `refs/heads/${boundaryOwner.goal.branch}`, commit.stdout.trim());
  let report = gdd(root, 'cleanup');
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal(report.branches.find(row => row.branch === boundaryOwner.goal.branch).stale, false);
  assert.equal(report.branches.find(row => row.branch === active.goal.branch).stale, false);
  assert.equal(report.branches.find(row => row.branch === release.release.branch).owner, release.release_id);
  assert.equal(report.branches.find(row => row.branch === active.goal.branch).integration_branch, release.release.branch);
  assert.equal(gdd(root, 'work', 'add', '--goal', active.goal_id, '--title', 'Recent activity', '--kind', 'engineering', '--capability', 'implement').ok, true);
  report = gdd(root, 'cleanup', '--now', '2026-10-19T12:00:00Z');
  assert.equal(report.branches.find(row => row.branch === boundaryOwner.goal.branch).stale, true);
  assert.equal(report.branches.find(row => row.branch === active.goal.branch).stale, false);
});

// verifies: B-f5cabed5
test('cleanup refuses unreadable Git state without creating workspace files', t => {
  const root = fixtureDir('gdd-cleanup-nonrepo-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const before = snapshot(root);
  assert.equal(gdd(root, 'cleanup').code, 'git_state_unreadable');
  assert.deepEqual(snapshot(root), before);
});

for (const owner of ['goal', 'release']) {
  // verifies: B-f5cabed5, B-f3c7556c, B-86bee9e5
  test(`cleanup commands ignore a divergent tag named for the owned ${owner} branch`, t => {
    const root = fixture(t);
    const started = goal(root, 'Ref collision');
    let branch = started.goal.branch;
    if (owner === 'release') {
      const created = gdd(root, 'release', 'create', '--name', 'Ref collision', '--goal', started.goal_id);
      assert.equal(created.ok, true, JSON.stringify(created));
      branch = created.release.branch;
      git(root, 'branch', branch);
    }
    git(root, 'add', '.'); git(root, 'commit', '-qm', 'owner records');
    const before = git(root, 'rev-parse', 'refs/heads/main');
    git(root, 'switch', '-c', 'unrelated');
    writeFileSync(join(root, 'unrelated.txt'), 'unrelated code');
    git(root, 'add', '.'); git(root, 'commit', '-qm', 'unrelated code');
    git(root, 'tag', branch);
    const unrelated = git(root, 'rev-parse', 'HEAD');
    git(root, 'switch', 'main');
    const report = gdd(root, 'cleanup');
    assert.equal(report.ok, true, JSON.stringify(report));
    const row = report.branches.find(row => row.branch === branch);
    assert.equal(row.merged, true);
    assert.ok(row.git.length > 0);
    for (const command of row.git) {
      const ran = spawnSync(windowsGitBash(), ['-c', command], { cwd: root, encoding: 'utf8' });
      assert.equal(ran.status, 0, `${command}: ${ran.stderr}`);
    }
    assert.equal(git(root, 'rev-parse', 'refs/heads/main'), before);
    assert.equal(git(root, 'rev-parse', `refs/tags/${branch}`), unrelated);
    assert.equal(spawnSync('git', ['-C', root, 'show-ref', '--verify', `refs/heads/${branch}`]).status, 128);
  });
}
