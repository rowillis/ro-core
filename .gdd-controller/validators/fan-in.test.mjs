// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { hostname } from 'node:os';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));
/** The controller's argv and options for one invocation, with the extra variables and outside the caller's test context. */
function invocation(root, extra, args) {
  const env = { ...process.env, ...extra };
  delete env.NODE_TEST_CONTEXT;
  return [process.execPath, [controller, '--workspace', root, '--actor', 'tester', ...args], { encoding: 'utf8', env }];
}
function gdd(root, extra, ...args) {
  const result = spawnSync(...invocation(root, extra, args));
  assert.ok(result.stdout, result.stderr);
  return result.stdout.startsWith('{') ? JSON.parse(result.stdout) : assert.fail(result.stdout);
}
function gddText(root, extra, ...args) {
  const result = spawnSync(...invocation(root, extra, args));
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
function gddAsync(root, extra, ...args) {
  return new Promise((done, failed) => {
    const child = spawn(...invocation(root, extra, args));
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
}

/** A release of two goals pushed to a bare origin, and two clones of it standing for two machines. */
function fixture(t) {
  const root = realpathSync(fixtureDir('gdd-fan-in-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  mkdirSync(home);
  const origin = join(root, 'origin.git');
  const seed = join(root, 'seed');
  mkdirSync(seed);
  assert.equal(gdd(seed, {}, 'init').ok, true);
  git(seed, 'init', '-qb', 'main');
  git(seed, 'config', 'user.name', 'Fixture');
  git(seed, 'config', 'user.email', 'fixture@example.invalid');
  const goals = [0, 1].map(i => {
    const start = gdd(seed, {}, 'goal', 'start', '--title', `Fan-in member ${i}`, '--outcome', 'Members show', '--success', 'It shows', '--legacy-source', `fan-in fixture ${i}`, '--approved-by', 'Test Approver');
    assert.equal(start.ok, true, JSON.stringify(start));
    return start.goal_id;
  });
  const created = gdd(seed, {}, 'release', 'create', '--name', 'Fan-in fixture', '--goal', goals[0], '--goal', goals[1]);
  assert.equal(created.ok, true, JSON.stringify(created));
  commit(seed);
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(seed, 'remote', 'add', 'origin', origin);
  git(seed, 'push', '-q', 'origin', 'main');
  const clones = ['a', 'b'].map(name => {
    const clone = join(root, `clone-${name}`);
    git(root, 'clone', '-q', origin, clone);
    git(clone, 'config', 'user.name', 'Fixture');
    git(clone, 'config', 'user.email', 'fixture@example.invalid');
    return clone;
  });
  return { root, home, origin, seed, goals, release: created.release_id, clones };
}
const machine = name => ({ GDD_CLAIM_HOST: name });

// verifies: B-3a31cffb
test('two clones claiming one goal at once: exactly one wins and the other refuses claim_taken naming the winner', async t => {
  const f = fixture(t);
  const [a, b] = f.clones;
  const results = await Promise.all([
    gddAsync(a, machine('machine-a'), 'goal', 'claim', '--goal', f.goals[0]),
    gddAsync(b, machine('machine-b'), 'goal', 'claim', '--goal', f.goals[0]),
  ]);
  const won = results.filter(result => result.ok);
  const lost = results.filter(result => !result.ok);
  assert.equal(won.length, 1, JSON.stringify(results));
  assert.equal(lost.length, 1, JSON.stringify(results));
  assert.equal(lost[0].code, 'claim_taken', JSON.stringify(lost[0]));
  assert.equal(lost[0].details.holder.host, won[0].claim.host);
  assert.match(lost[0].message, new RegExp(won[0].claim.host));
  const stored = JSON.parse(git(f.origin, 'show', `refs/gdd/claims/${f.goals[0]}:claim.json`));
  assert.equal(stored.host, won[0].claim.host);
  assert.equal(typeof stored.at, 'string');
});

// verifies: B-3a31cffb
test('a claim is taken over only with --take-over once older than --stale-after, recording the old holder', t => {
  const f = fixture(t);
  const [a, b] = f.clones;
  const goal = f.goals[0];
  const first = gdd(a, machine('machine-a'), '--now', '2026-10-01T00:00:00Z', 'goal', 'claim', '--goal', goal);
  assert.equal(first.ok, true, JSON.stringify(first));
  const again = gdd(a, machine('machine-a'), '--now', '2026-10-01T00:00:10Z', 'goal', 'claim', '--goal', goal);
  assert.equal(again.ok, true, 'the holder re-claiming its own goal is not refused');
  assert.equal(again.renewed, true);
  assert.equal(again.claim.at, '2026-10-01T00:00:10Z', 'the holder re-claiming renews its claim');
  const taken = gdd(b, machine('machine-b'), '--now', '2026-10-01T00:00:30Z', 'goal', 'claim', '--goal', goal);
  assert.equal(taken.code, 'claim_taken');
  const fresh = gdd(b, machine('machine-b'), '--now', '2026-10-01T00:00:30Z', 'goal', 'claim', '--goal', goal, '--take-over', '--stale-after', '3600');
  assert.equal(fresh.code, 'claim_taken', 'a claim younger than --stale-after is not taken over');
  const bare = gdd(b, machine('machine-b'), 'goal', 'claim', '--goal', goal, '--take-over');
  assert.equal(bare.code, 'missing_argument');
  const over = gdd(b, machine('machine-b'), '--now', '2026-10-01T02:00:00Z', 'goal', 'claim', '--goal', goal, '--take-over', '--stale-after', '3600');
  assert.equal(over.ok, true, JSON.stringify(over));
  assert.deepEqual(over.taken_over, { host: 'machine-a', at: '2026-10-01T00:00:10Z' });
  const stored = JSON.parse(git(f.origin, 'show', `refs/gdd/claims/${goal}:claim.json`));
  assert.deepEqual(stored, { host: 'machine-b', at: '2026-10-01T02:00:00Z', taken_over: { host: 'machine-a', at: '2026-10-01T00:00:10Z' } });
  const back = gdd(a, machine('machine-a'), '--now', '2026-10-01T02:00:05Z', 'goal', 'claim', '--goal', goal);
  assert.equal(back.code, 'claim_taken', 'the old holder now sees the new one');
  assert.equal(back.details.holder.host, 'machine-b');
});

// verifies: B-3a31cffb
test('a claim ref holding anything but the claim form refuses claim_unreadable and is never taken over without --take-over', t => {
  const f = fixture(t);
  const [a, b] = f.clones;
  const goal = f.goals[1];
  const blob = spawnSync('git', ['-C', a, 'hash-object', '-w', '--stdin'], { input: '{"host":7}\n', encoding: 'utf8' }).stdout.trim();
  const tree = spawnSync('git', ['-C', a, 'mktree'], { input: `100644 blob ${blob}\tclaim.json\n`, encoding: 'utf8' }).stdout.trim();
  const forged = git(a, 'commit-tree', tree, '-m', 'forged');
  git(a, 'push', '-q', 'origin', `${forged}:refs/gdd/claims/${goal}`);
  const refused = gdd(b, machine('machine-b'), 'goal', 'claim', '--goal', goal);
  assert.equal(refused.code, 'claim_unreadable', JSON.stringify(refused));
  const over = gdd(b, machine('machine-b'), 'goal', 'claim', '--goal', goal, '--take-over', '--stale-after', '1');
  assert.equal(over.ok, true, JSON.stringify(over));
  assert.deepEqual(over.taken_over, { commit: forged });
});

// verifies: B-3a31cffb
test('GDD_CLAIM_HOST must name a machine', t => {
  const f = fixture(t);
  const refused = gdd(f.clones[0], machine(' bad\nname'), 'goal', 'claim', '--goal', f.goals[0]);
  assert.equal(refused.code, 'invalid_value');
  assert.equal(refused.details.variable, 'GDD_CLAIM_HOST');
});

// verifies: B-222c536d
test('release status prints one row per member with status, claimant, checkout, next action, goal-lock holder and suite-lock holder', t => {
  const f = fixture(t);
  const [a] = f.clones;
  assert.equal(gdd(a, machine('machine-a'), '--now', '2026-10-01T00:00:00Z', 'goal', 'claim', '--goal', f.goals[0]).ok, true);
  const lock = join(a, `.gdd/goals/${f.goals[1]}/.write.lock`);
  writeFileSync(lock, `${process.pid}\n`);
  const holder = { host: hostname(), pid: process.pid, workspace: f.seed, goal_id: f.goals[1], run_id: null, command: 'test all', started_at: '2026-10-01T00:00:00Z' };
  writeFileSync(join(f.home, 'suite.lock'), JSON.stringify(holder) + '\n');
  const home = { GDD_HOME: f.home };
  const out = gdd(a, home, 'release', 'status', '--release', f.release);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(out.members.map(row => row.goal_id), f.goals);
  const [first, second] = out.members;
  for (const row of out.members) {
    assert.equal(row.status, 'active');
    assert.equal(row.checkout, null);
    assert.equal(typeof row.next.action, 'string');
    assert.deepEqual(row.suite_lock, { state: 'held', holder });
  }
  assert.deepEqual(first.claimant, { host: 'machine-a', at: '2026-10-01T00:00:00Z' });
  assert.equal(second.claimant, null);
  assert.equal(first.goal_lock, null);
  assert.deepEqual(second.goal_lock, { pid: process.pid, path: lock });
  assert.equal(second.suite_lock_member, true);
  assert.equal(first.suite_lock_member, false);
  const text = gddText(a, home, 'release', 'status', '--release', f.release, '--text');
  for (const column of ['Goal', 'Status', 'Claimant', 'Checkout', 'Next', 'Goal lock', 'Suite lock']) assert.match(text, new RegExp(column));
  assert.match(text, /machine-a/);
  assert.match(text, new RegExp(`pid ${process.pid}`));
});

// verifies: B-222c536d
test('release status shows an unreadable claim or suite lock as unreadable rather than guessing a holder', t => {
  const f = fixture(t);
  const [a] = f.clones;
  const blob = spawnSync('git', ['-C', a, 'hash-object', '-w', '--stdin'], { input: 'not json', encoding: 'utf8' }).stdout.trim();
  const tree = spawnSync('git', ['-C', a, 'mktree'], { input: `100644 blob ${blob}\tclaim.json\n`, encoding: 'utf8' }).stdout.trim();
  git(a, 'push', '-q', 'origin', `${git(a, 'commit-tree', tree, '-m', 'forged')}:refs/gdd/claims/${f.goals[0]}`);
  writeFileSync(join(f.home, 'suite.lock'), '{"host":"x"}');
  const out = gdd(a, { GDD_HOME: f.home }, 'release', 'status', '--release', f.release);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(out.members[0].claimant, { state: 'unreadable' });
  assert.deepEqual(out.members[0].suite_lock, { state: 'unreadable', path: join(f.home, 'suite.lock') });
  assert.equal(out.claims_source, 'remote');
  git(f.seed, 'remote', 'remove', 'origin');
  const free = gdd(f.seed,{ GDD_HOME: join(f.root, 'empty-home') }, 'release', 'status', '--release', f.release);
  assert.equal(free.ok, true, JSON.stringify(free));
  assert.deepEqual(free.members[0].suite_lock, { state: 'free' });
  assert.equal(free.claims_source, 'local', 'a checkout with no origin reads the claims it already has');
  assert.equal(JSON.parse(readFileSync(join(f.seed, `.gdd/releases/${f.release}.json`), 'utf8')).id, f.release);
});

// verifies: B-74179418
test('release status --remote takes only a remote this checkout has configured, never a URL or path', async t => {
  const f = fixture(t);
  const [a] = f.clones;
  const claimed = gdd(a, machine('machine-a'), '--now', '2026-10-01T00:00:00Z', 'goal', 'claim', '--goal', f.goals[0]);
  assert.equal(claimed.ok, true, JSON.stringify(claimed));
  const claimRef = `refs/gdd/claims/${f.goals[0]}`;
  const evil = join(f.root, 'evil.git');
  git(f.root, 'init', '-q', '--bare', evil);
  git(a, 'push', '-q', evil, `${claimRef}:refs/gdd/claims/GOAL-EVIL`);
  const claims = () => git(a, 'for-each-ref', '--format=%(refname)', 'refs/gdd/claims/');
  assert.equal(claims(), claimRef);
  let requests = 0;
  const server = createServer((request, response) => { requests += 1; response.statusCode = 404; response.end(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const http = `http://127.0.0.1:${server.address().port}/pwn.git`;
  for (const remote of [`file://${evil}`, evil, http]) {
    const refused = await gddAsync(a, { GDD_HOME: f.home }, 'release', 'status', '--release', f.release, '--remote', remote);
    assert.equal(refused.ok, false, `${remote}: ${JSON.stringify(refused)}`);
    assert.equal(refused.code, 'invalid_remote', JSON.stringify(refused));
    assert.equal(claims(), claimRef, `${remote} rewrote refs/gdd/claims`);
  }
  assert.equal(requests, 0, 'an http --remote was fetched');
  const named = gdd(a, { GDD_HOME: f.home }, 'release', 'status', '--release', f.release, '--remote', 'origin');
  assert.equal(named.ok, true, JSON.stringify(named));
  assert.equal(named.claims_source, 'remote');
  assert.deepEqual(named.members[0].claimant, { host: 'machine-a', at: '2026-10-01T00:00:00Z' });
});
