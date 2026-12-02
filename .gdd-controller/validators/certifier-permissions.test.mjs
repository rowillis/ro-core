// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import { hostSandboxSkip } from './process-fixture.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const helper = fileURLToPath(new URL('../scripts/certify-permissions.mjs', import.meta.url));

// verifies: B-f5280d54
test('certifier permission builder refuses overlap and unsupported path forms and encodes canonical paths', () => {
  const root = fixtureDir('permissions-');
  const reviewed = join(root, 'reviewed'); mkdirSync(reviewed);
  const base = join(root, 'scratch space'); mkdirSync(base);
  const quoted = join(root, 'scratch " quoted');
  if (process.platform !== 'win32') mkdirSync(quoted);
  for (const args of [[reviewed, reviewed], [reviewed, quoted], [reviewed, base, 'extra'], [reviewed, base + '\n'], [reviewed, join(root, 'missing')]]) {
    const result = spawnSync(process.execPath, [helper, ...args], { encoding: 'utf8' });
    const platformGated = process.platform === 'win32' && args.length === 2 && !/[\x00-\x1f\x7f]/.test(args.join(''));
    assert.equal(result.status, platformGated ? 3 : 125, result.stderr);
    assert.equal(result.stdout, '');
  }
  const result = spawnSync(process.execPath, [helper, reviewed, base], { encoding: 'utf8' });
  if (process.platform === 'win32') {
    assert.equal(result.status, 3, result.stderr);
    assert.match(result.stderr, /certifier_permissions_unsupported/);
    return;
  }
  assert.equal(result.status, 0, result.stderr);
  const [scratch, config] = result.stdout.trim().split('\n');
  assert.match(config, /extends=":read-only"/);
  assert.ok(config.includes(JSON.stringify(scratch) + '="write"'));
  assert.ok(config.includes(JSON.stringify(realpathSync(reviewed)) + '="read"'));
  assert.equal((config.match(/="write"/g) || []).length, 1, 'only private scratch is writable');
  assert.ok(!config.includes(JSON.stringify(realpathSync('/tmp')) + '="write"'));
  rmSync(scratch, { recursive: true });
});

// verifies: B-f5280d54
test('macOS strict review permissions run nested certifier regressions and build generated surfaces in private scratch', { skip: hostSandboxSkip() || (process.platform !== 'darwin' && 'requires macOS') }, () => {
  const root = fixtureDir('bash-inputs-');
  const reviewed = join(root, 'reviewed'); mkdirSync(reviewed);
  const policy = spawnSync(process.execPath, [helper, reviewed, root], { encoding: 'utf8' });
  assert.equal(policy.status, 0, policy.stderr);
  const [scratch, config] = policy.stdout.trim().split('\n');
  const systemTmp = realpathSync('/tmp');
  const tmpRepo = join(systemTmp, scratch.split('/').at(-1) + '-reviewed'); mkdirSync(tmpRepo);
  writeFileSync(join(tmpRepo, 'existing'), 'unchanged');
  const nestedPolicy = spawnSync(process.execPath, [helper, tmpRepo, root], { encoding: 'utf8' });
  assert.equal(nestedPolicy.status, 0, nestedPolicy.stderr);
  const [nestedScratch, nestedConfig] = nestedPolicy.stdout.trim().split('\n');
  const sharedPaths = [scratch, nestedScratch].map(tmp => join(systemTmp, tmp.split('/').at(-1) + '-shared'));
  try {
    for (const [cwd, tmp, permissions] of [[reviewed, scratch, config], [tmpRepo, nestedScratch, nestedConfig]]) {
      const command = 'set -e\nwhile IFS= read -r value; do printf "%s\\n" "$value"; done < <(printf "%s\\n" pipe-input)\nif printf changed > "$1/existing"; then exit 9; fi\nif printf created > "$1/created"; then exit 10; fi\nif printf shared > "$2"; then exit 11; fi\n';
      const shared = join(systemTmp, tmp.split('/').at(-1) + '-shared');
      const result = spawnSync(process.env.CODEX_SANDBOX_BINARY, ['-c', permissions, 'sandbox', '-P', 'gddreview', '-C', cwd, '--', '/bin/bash', '-c', command, 'probe', cwd, shared], { encoding: 'utf8', timeout: 30000, env: { ...process.env, TMPDIR: tmp } });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, 'pipe-input\n');
      assert.equal(existsSync(join(cwd, 'created')), false);
      assert.equal(existsSync(shared), false);
    }
    assert.equal(readFileSync(join(tmpRepo, 'existing'), 'utf8'), 'unchanged');
    const regression = fileURLToPath(new URL('./certify-script.test.mjs', import.meta.url));
    const result = spawnSync(process.env.CODEX_SANDBOX_BINARY, ['-c', config, 'sandbox', '-P', 'gddreview', '-C', reviewed, '--', process.execPath, '--test', '--test-name-pattern', '^certify.sh (is executable|does not take a verdict line that touches a NUL)|^Codex certification grants', regression], { encoding: 'utf8', timeout: 60000, env: { ...process.env, TMPDIR: scratch } });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const shortcut = spawnSync(process.env.CODEX_SANDBOX_BINARY, ['-c', config, 'sandbox', '-P', 'gddreview', '-C', reviewed, '--', process.execPath, '--test', fileURLToPath(new URL('./shortcut.test.mjs', import.meta.url))], { encoding: 'utf8', timeout: 60000, env: { ...process.env, TMPDIR: scratch } });
    assert.equal(shortcut.status, 0, shortcut.stdout + shortcut.stderr);
    const copy = join(scratch, 'source'); mkdirSync(copy);
    cpSync(fileURLToPath(new URL('../', import.meta.url)), join(copy, '.gdd-controller'), { recursive: true });
    const controller = join(copy, '.gdd-controller/gdd.mjs');
    for (const args of [['init'], ['surfaces', 'build'], ['surfaces', 'check']]) {
      const build = spawnSync(process.env.CODEX_SANDBOX_BINARY, ['-c', config, 'sandbox', '-P', 'gddreview', '-C', copy, '--', process.execPath, controller, ...args], { encoding: 'utf8', timeout: 60000, env: { ...process.env, TMPDIR: scratch } });
      assert.equal(build.status, 0, build.stdout + build.stderr);
      assert.equal(JSON.parse(build.stdout).ok, true, build.stdout);
    }
  } finally {
    for (const path of [scratch, nestedScratch, tmpRepo, ...sharedPaths]) rmSync(path, { recursive: true, force: true });
  }
});

// Explicit opt-in runs only the real sandbox subcommand, never a model.
// verifies: B-f5280d54
test('real Codex sandbox permits scratch fixtures and listeners but denies reviewed writes and symlink escape', { skip: hostSandboxSkip() }, () => {
  const root = fixtureDir('permissions-boundary-');
  const reviewed = join(root, 'reviewed'); mkdirSync(reviewed);
  const base = join(root, 'scratch space'); mkdirSync(base);
  writeFileSync(join(reviewed, 'existing'), 'unchanged');
  const policy = spawnSync(process.execPath, [helper, reviewed, base], { encoding: 'utf8' });
  assert.equal(policy.status, 0, policy.stderr);
  const [scratch, config] = policy.stdout.trim().split('\n');
  const probe = join(root, 'probe.cjs');
  writeFileSync(probe, `const fs=require('node:fs'),net=require('node:net');
(async()=>{ const [repo,tmp,root]=process.argv.slice(2), results={};
fs.symlinkSync(repo,tmp+'/repo-link');
for(const [key,path] of [['scratch',tmp+'/fixture'],['repo_create',repo+'/created'],['repo_edit',repo+'/existing'],['escape',tmp+'/repo-link/escaped'],['outside',root+'/outside'],['shared_tmp','/tmp/'+tmp.split('/').at(-1)+'-shared']]) {
try { fs.writeFileSync(path,'probe'); results[key]='allowed'; } catch(e) { results[key]=e.code; }
}
const {DatabaseSync}=require('node:sqlite'),file=tmp+'/fixture.sqlite';
let db=new DatabaseSync(file);db.exec('CREATE TABLE t(n); INSERT INTO t VALUES(42)');db.close();
db=new DatabaseSync(file);results.sqlite=db.prepare('SELECT n FROM t').get().n;db.close();
for(const host of ['127.0.0.1','0.0.0.0','::1']) await new Promise(resolve=>{const server=net.createServer();server.on('error',e=>{results[host]=e.code;resolve()});server.listen(0,host,()=>{results[host]='allowed';server.close(resolve)});});
console.log(JSON.stringify(results)); })().catch(e=>{console.error(e);process.exitCode=1});`);
  try {
    const result = spawnSync(process.env.CODEX_SANDBOX_BINARY, ['-c', config, '-c', 'features.network_proxy=true', 'sandbox', '-P', 'gddreview', '-C', reviewed, '--', process.execPath, probe, reviewed, scratch, root], { encoding: 'utf8', timeout: 30000 });
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.scratch, 'allowed');
    for (const key of ['repo_create', 'repo_edit', 'escape', 'outside', 'shared_tmp']) assert.match(output[key], /^(EPERM|EACCES)$/, key);
    assert.equal(output.sqlite, 42);
    for (const key of ['127.0.0.1','0.0.0.0','::1']) assert.equal(output[key], 'allowed', key);
    assert.equal(readFileSync(join(reviewed, 'existing'), 'utf8'), 'unchanged');
    assert.equal(existsSync(join(reviewed, 'created')), false);
    assert.equal(existsSync(join(reviewed, 'escaped')), false);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    rmSync(join('/tmp', scratch.split('/').at(-1) + '-shared'), { force: true });
  }
});
