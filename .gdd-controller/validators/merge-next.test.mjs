// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import { captureFixtureDelta, preTargetedCloseFixture } from './legacy-close-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));
function env() {
  const merged = { ...process.env };
  delete merged.NODE_TEST_CONTEXT;
  return merged;
}
function gddRaw(root, ...args) {
  const result = spawnSync(process.execPath, [controller, '--workspace', root, '--actor', 'tester', ...args], { encoding: 'utf8', env: env() });
  assert.ok(result.stdout, result.stderr);
  return JSON.parse(result.stdout);
}
/** merge next as a person runs it: every case but the authority one names who authorized the landing. */
function withMergeApproval(args) {
  return args[0] === 'merge' && args[1] === 'next' ? [...args, '--approved-by', 'Fixture person'] : args;
}
function gdd(root, ...args) { return gddRaw(root, ...withMergeApproval(args)); }
function gddAsync(root, ...args) {
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, [controller, '--workspace', root, '--actor', 'tester', ...withMergeApproval(args)], { env: env() });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', failed);
    child.on('close', () => { try { done(JSON.parse(stdout)); } catch { failed(new Error(stderr || stdout)); } });
  });
}
function git(root, ...args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
function commit(root, message = 'fixture') {
  git(root, 'add', '-A');
  if (git(root, 'status', '--porcelain') !== '') git(root, 'commit', '-qm', message);
  return git(root, 'rev-parse', 'HEAD');
}
function goalAt(root, ref, goal) { return JSON.parse(git(root, 'show', `${ref}:.gdd/goals/${goal}/goal.json`)); }

/** Two members of one release, each closed on its own branch cut from the release branch. */
function fixture(t, { files = ['src/a.txt', 'src/b.txt'], contents = ['a\n', 'b\n'], order = false, remote = false, tests = false } = {}) {
  const root = realpathSync(fixtureDir('gdd-merge-next-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(gdd(root, 'init').ok, true);
  git(root, 'init', '-qb', 'main');
  git(root, 'config', 'user.name', 'Fixture');
  git(root, 'config', 'user.email', 'fixture@example.invalid');
  commit(root);
  const goals = [0, 1].map(i => {
    const start = gdd(root, 'goal', 'start', '--title', `Merge member ${i}`, '--outcome', 'Members land', '--success', 'It lands', '--legacy-source', `merge fixture ${i}`, '--approved-by', 'Test Approver');
    assert.equal(start.ok, true, JSON.stringify(start));
    return { id: start.goal_id, branch: start.goal.branch };
  });
  const created = gdd(root, 'release', 'create', '--name', 'Merge fixture', '--goal', goals[0].id, '--goal', goals[1].id);
  assert.equal(created.ok, true, JSON.stringify(created));
  const release = created.release_id;
  const branch = JSON.parse(readFileSync(join(root, `.gdd/releases/${release}.json`), 'utf8')).branch;
  if (order) assert.equal(gdd(root, 'release', 'order', '--release', release, '--goal', goals[0].id, '--after', goals[1].id).ok, true);
  commit(root);
  git(root, 'branch', branch);
  goals.forEach((goal, i) => {
    git(root, 'checkout', '-qb', goal.branch, branch);
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, files[i]), contents[i]);
    captureFixtureDelta(root, goal.id, `Merge member ${i} writes ${files[i]}.`, [files[i]]);
    commit(root);
    assert.equal(gdd(root, 'evidence', 'record', '--goal', goal.id, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Fixture passed').ok, true);
    const certified = gdd(root, 'evidence', 'record', '--goal', goal.id, '--subject', goal.id, '--kind', 'certification', '--manual', '--basis', 'verified', '--certifier', 'fixture person', '--producer', 'fixture/reasoning', '--verdict', 'pass', '--summary', 'Fixture certified', '--approved-by', 'fixture person');
    assert.equal(certified.ok, true, JSON.stringify(certified));
    preTargetedCloseFixture(root, ['goal', 'close', '--goal', goal.id]);
    const closed = gdd(root, 'goal', 'close', '--goal', goal.id);
    assert.equal(closed.ok, true, JSON.stringify(closed));
    commit(root);
  });
  git(root, 'checkout', '-q', branch);
  if (tests) {
    mkdirSync(join(root, 'test'), { recursive: true });
    writeFileSync(join(root, 'test/ok.test.mjs'), "import test from 'node:test';\n// verifies: none -- merge controller fixture without a behavior claim\ntest('fixture passes', () => {});\n");
    const reporter = new URL('../lib/node-test-reporter.mjs', import.meta.url).href;
    assert.equal(gdd(root, 'test', 'configure', '--pattern', 'test/**', '--command', `node --test --test-reporter='${reporter}' {files}`, '--results', 'node', '--approved-by', 'tester').ok, true);
    commit(root);
  }
  let origin = null;
  if (remote) {
    origin = realpathSync(fixtureDir('gdd-merge-next-origin-'));
    t.after(() => rmSync(origin, { recursive: true, force: true }));
    git(origin, 'init', '-q', '--bare');
    git(root, 'remote', 'add', 'origin', origin);
    git(root, 'push', '-q', 'origin', branch);
  }
  return { root, release, branch, goals, origin };
}
function landed(f, goal) { return Boolean(JSON.parse(readFileSync(join(f.root, `.gdd/goals/${goal.id}/goal.json`), 'utf8')).landed_at); }

// verifies: B-a32f2439, B-0acebc93
test('merge next lands nothing without the merge grant or --approved-by, and lands under either', t => {
  const f = fixture(t);
  const refused = gddRaw(f.root, 'merge', 'next', '--release', f.release);
  assert.equal(refused.code, 'human_authorization_required', JSON.stringify(refused));
  assert.equal(f.goals.some(goal => landed(f, goal)), false, 'a refused merge next lands nothing');
  assert.equal(git(f.root, 'status', '--porcelain'), '', 'a refused merge next writes nothing');
  const preview = gddRaw(f.root, 'merge', 'next', '--release', f.release, '--dry-run');
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.equal(preview.authority, null, 'the dry run says no authority is held');
  const named = gddRaw(f.root, 'merge', 'next', '--release', f.release, '--approved-by', 'Pat');
  assert.equal(named.ok, true, JSON.stringify(named));
  assert.deepEqual(named.authority, { approved_by: 'Pat' });
  assert.ok(named.landed);
  const enabled = gddRaw(f.root, 'autonomy', 'merge', 'enable', '--approved-by', 'Pat');
  assert.equal(enabled.ok, true, JSON.stringify(enabled));
  commit(f.root);
  const pushRefused = gddRaw(f.root, 'merge', 'next', '--release', f.release, '--push');
  assert.equal(pushRefused.code, 'human_authorization_required', 'the merge grant does not cover pushing');
  assert.equal(git(f.root, 'status', '--porcelain'), '', 'a refused push writes nothing');
  const granted = gddRaw(f.root, 'merge', 'next', '--release', f.release);
  assert.equal(granted.ok, true, JSON.stringify(granted));
  assert.deepEqual(granted.authority, { merge_grant: enabled.merge_grant.id });
  assert.ok(granted.landed);
  assert.notEqual(granted.landed, named.landed);
});

// verifies: B-a32f2439
test('merge next lands one closed member per invocation in release order', t => {
  const f = fixture(t, { order: true });
  const [second, first] = f.goals;
  const one = gdd(f.root, 'merge', 'next', '--release', f.release);
  assert.equal(one.ok, true, JSON.stringify(one));
  assert.equal(one.landed, first.id, 'the order edge puts the second-listed goal first');
  assert.equal(landed(f, first), true);
  assert.equal(landed(f, second), false);
  assert.equal(git(f.root, 'status', '--porcelain'), '', 'the landing is committed');
  assert.equal(spawnSync('git', ['-C', f.root, 'rev-parse', '--verify', '--quiet', `refs/heads/${first.branch}`]).status, 1);
  assert.notEqual(spawnSync('git', ['-C', f.root, 'rev-parse', '--verify', '--quiet', `refs/heads/${second.branch}`]).status, 1);
  const two = gdd(f.root, 'merge', 'next', '--release', f.release);
  assert.equal(two.landed, second.id, JSON.stringify(two));
  assert.equal(landed(f, second), true);
  const three = gdd(f.root, 'merge', 'next', '--release', f.release);
  assert.equal(three.ok, true, JSON.stringify(three));
  assert.equal(three.landed, null);
});

// verifies: B-a32f2439
test('merge next skips a member whose release predecessor has not closed', t => {
  const f = fixture(t, { order: true });
  const [later, earlier] = f.goals;
  // Reopen the earlier member on its branch: it is no longer closed.
  git(f.root, 'checkout', '-q', earlier.branch);
  assert.equal(gdd(f.root, 'work', 'add', '--goal', earlier.id, '--title', 'More work', '--kind', 'defect').ok, true);
  commit(f.root);
  git(f.root, 'checkout', '-q', f.branch);
  const out = gdd(f.root, 'merge', 'next', '--release', f.release);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.landed, null);
  assert.deepEqual(out.waiting.map(row => row.goal_id), [later.id]);
  assert.equal(landed(f, later), false);
});

// verifies: B-a32f2439
test('two merge next invocations started together land one member each, one after the other', async t => {
  const f = fixture(t);
  const results = await Promise.all([gddAsync(f.root, 'merge', 'next', '--release', f.release), gddAsync(f.root, 'merge', 'next', '--release', f.release)]);
  for (const result of results) assert.equal(result.ok, true, JSON.stringify(results));
  assert.deepEqual(results.map(result => result.landed).sort(), f.goals.map(goal => goal.id).sort());
  assert.ok(f.goals.every(goal => landed(f, goal)));
  assert.equal(git(f.root, 'status', '--porcelain'), '');
});

// verifies: B-a32f2439
test('a conflicting member is not landed: it gets defect work, reopens, and keeps its branch and checkout', t => {
  const f = fixture(t, { files: ['src/shared.txt', 'src/shared.txt'], contents: ['first\n', 'second\n'] });
  const [first, second] = f.goals;
  const checkout = join(f.root, '..', `${second.branch.replace(/^goal\//, '')}-checkout`);
  t.after(() => rmSync(checkout, { recursive: true, force: true }));
  git(f.root, 'worktree', 'add', '-q', checkout, second.branch);
  assert.equal(gdd(f.root, 'merge', 'next', '--release', f.release).landed, first.id);
  const head = git(f.root, 'rev-parse', 'HEAD');
  const out = gdd(f.root, 'merge', 'next', '--release', f.release);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.landed, null);
  assert.equal(out.conflict.goal_id, second.id);
  assert.deepEqual(out.conflict.paths, ['src/shared.txt']);
  assert.equal(git(f.root, 'rev-parse', 'HEAD'), head, 'the release branch is unchanged');
  assert.equal(git(f.root, 'status', '--porcelain'), '', 'the merge was aborted');
  assert.equal(landed(f, second), false);
  const reopened = goalAt(f.root, `refs/heads/${second.branch}`, second.id);
  assert.equal(reopened.status, 'active');
  const graph = JSON.parse(readFileSync(join(checkout, `.gdd/goals/${second.id}/graph.json`), 'utf8'));
  const defect = graph.nodes.find(node => node.id === out.conflict.node_id);
  assert.equal(defect.attributes.kind, 'defect');
  assert.deepEqual(defect.attributes.conflict_paths, ['src/shared.txt']);
  assert.equal(git(checkout, 'symbolic-ref', 'HEAD'), `refs/heads/${second.branch}`);
  assert.equal(git(checkout, 'status', '--porcelain'), '', 'the defect is committed on the goal branch');
  const again = gdd(f.root, 'merge', 'next', '--release', f.release);
  assert.equal(again.landed, null, 'an active member is not landed again');
  assert.equal(again.conflict, undefined);
});

// verifies: B-a32f2439
test('with --push each landing reaches the remote, and release verify runs after the last member', t => {
  const f = fixture(t, { remote: true, tests: true });
  const remoteHead = () => git(f.origin, 'rev-parse', `refs/heads/${f.branch}`);
  const one = gdd(f.root, 'merge', 'next', '--release', f.release, '--push');
  assert.equal(one.ok, true, JSON.stringify(one));
  assert.equal(remoteHead(), git(f.root, 'rev-parse', 'HEAD'));
  assert.equal(one.pushed.commit, remoteHead());
  assert.equal(one.verified, null);
  const two = gdd(f.root, 'merge', 'next', '--release', f.release, '--push');
  assert.equal(two.ok, true, JSON.stringify(two));
  assert.equal(remoteHead(), git(f.root, 'rev-parse', 'HEAD'));
  assert.equal(two.verified.verdict, 'pass', JSON.stringify(two.verified));
  const release = JSON.parse(readFileSync(join(f.root, `.gdd/releases/${f.release}.json`), 'utf8'));
  assert.equal(release.composition_evidence.length, 1);
  assert.equal(release.composition_evidence[0].verdict, 'pass');
  assert.equal(git(f.root, 'status', '--porcelain'), '', 'the verification record is committed and pushed');
  const three = gdd(f.root, 'merge', 'next', '--release', f.release, '--push');
  assert.equal(three.verified, null, 'a current verification is not repeated');
});

// verifies: B-a32f2439
test('merge next refuses outside the release checkout and on a dirty checkout', t => {
  const f = fixture(t);
  git(f.root, 'checkout', '-q', 'main');
  assert.equal(gdd(f.root, 'merge', 'next', '--release', f.release).code, 'wrong_checkout');
  git(f.root, 'checkout', '-q', f.branch);
  writeFileSync(join(f.root, 'stray.txt'), 'x');
  const dirty = gdd(f.root, 'merge', 'next', '--release', f.release);
  assert.equal(dirty.code, 'checkout_dirty');
  assert.ok(f.goals.every(goal => !landed(f, goal)));
});

// verifies: B-a32f2439
test('a member goal record on its branch that is not JSON refuses goal_unreadable and lands nothing', t => {
  const f = fixture(t);
  const [first] = f.goals;
  git(f.root, 'checkout', '-q', first.branch);
  writeFileSync(join(f.root, `.gdd/goals/${first.id}/goal.json`), 'not a goal record');
  commit(f.root);
  git(f.root, 'checkout', '-q', f.branch);
  const head = git(f.root, 'rev-parse', 'HEAD');
  const out = gdd(f.root, 'merge', 'next', '--release', f.release);
  assert.equal(out.code, 'goal_unreadable', JSON.stringify(out));
  assert.equal(git(f.root, 'rev-parse', 'HEAD'), head);
  assert.equal(git(f.root, 'status', '--porcelain'), '');
});
