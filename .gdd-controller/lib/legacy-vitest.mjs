// Process designer: Rodney Willis
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { escapesRoot, fingerprint, lf, posixRelative } from './core.mjs';
import { resolveAdapterOption } from './platform.mjs';
import { gitProcessEnv } from './refstore.mjs';
import { nativeVitestPlan } from './native-vitest.mjs';
import { distributionPathPrefixes, installMode, SOURCE_MARKER } from './bundle.mjs';
import { BUNDLE_MANIFEST_PATH, contentDigest } from './contract.mjs';
import { validateAgainst } from './schema.mjs';
import { fileURLToPath } from 'node:url';
import { changedTestInputs } from './test-reruns.mjs';

/** Inventory only regular distribution-owned Git blobs. */
// governs: B-a5f20cf6, B-93c406a3, B-e66944f0
export function retainedBundleBlobs(workspace, revision, owns, options = {}) {
  const adapter = resolveAdapterOption(options);
  const entries = retainedGit(workspace, ['ls-tree', '-r', '-z', revision]).split('\0').filter(Boolean);
  const blobs = [];
  for (const entry of entries) {
    const match = /^(100644|100755) blob ([a-f0-9]{40,64})\t([^\0]+)$/.exec(entry);
    const path = entry.slice(entry.indexOf('\t') + 1);
    if (path === SOURCE_MARKER) throw Error('process-source changes cannot recover legacy evidence');
    if (!owns(path)) continue;
    const expectedMode = '100' + installMode(path).toString(8);
    if (!match || (match[1] !== expectedMode && !(adapter.kind === 'win32' && expectedMode === '100755' && match[1] === '100644'))) throw Error('unsupported bundle tree entry');
    blobs.push({ path, oid: match[2] });
  }
  return blobs;
}

/** Read committed bundle bytes, including binary assets, without trusting installed code. */
// governs: B-a5f20cf6, B-93c406a3, B-e66944f0
function retainedBundleFiles(workspace, revision, owns, options = {}) {
  const blobs = retainedBundleBlobs(workspace, revision, owns, options);
  const files = {};
  const result = spawnSync('git', ['-C', workspace, 'cat-file', '--batch'], {
    input: blobs.map(item => item.oid + '\n').join(''), env: gitProcessEnv(), maxBuffer: 128 * 1024 * 1024,
  });
  if (result.status !== 0) throw Error('bundle blobs unavailable');
  let offset = 0;
  for (const item of blobs) {
    const end = result.stdout.indexOf(10, offset);
    const header = result.stdout.subarray(offset, end).toString('ascii');
    const match = /^([a-f0-9]{40,64}) blob (\d+)$/.exec(header);
    if (!match || match[1] !== item.oid) throw Error('bundle blob framing differs');
    const size = Number(match[2]);
    offset = end + 1;
    files[item.path] = result.stdout.subarray(offset, offset + size);
    offset += size;
    if (result.stdout[offset++] !== 10) throw Error('bundle blob incomplete');
  }
  return files;
}

/** Nonshipped files remain application inputs, never exempt upgrade changes. */
// governs: B-a5f20cf6, B-93c406a3
function retainedAdopterInputs(files, manifest, processRoot, owns) {
  const legacy = JSON.parse(readFileSync(join(processRoot, 'compat/bundle-11.0.0.json'), 'utf8'));
  const inventory = files['.gdd-controller/manifests/bundle-files.json'];
  const shipped = inventory ? JSON.parse(inventory.toString('utf8'))
    : manifest.content_digest.value === legacy.content_digest ? legacy.files : Object.keys(files);
  if (!Array.isArray(shipped) || shipped.some(path => typeof path !== 'string' || !owns(path))
    || new Set(shipped).size !== shipped.length) throw Error('bundle inventory is unverified');
  const adopterInputs = {};
  for (const path of Object.keys(files)) {
    if (path === '.gdd-controller/' + BUNDLE_MANIFEST_PATH || shipped.includes(path)) continue;
    adopterInputs[path] = fingerprint(files[path].toString('base64'));
    delete files[path];
  }
  return adopterInputs;
}

/** Verify the full shipped digest, reconstructing only exact optional workflow bytes. */
// governs: B-a5f20cf6, B-93c406a3, B-e66944f0
export function retainedBundle(workspace, revision, owns, options = {}) {
  const adapter = resolveAdapterOption(options);
  const files = retainedBundleFiles(workspace, revision, owns, { adapter });
  const inputs = Object.fromEntries(Object.entries(files).map(([path, bytes]) => {
    const mode = adapter.kind === 'win32' ? 0o100666 : (0o100000 + installMode(path));
    return [path, fingerprint([mode, mode, path, bytes.toString('base64')])];
  }));
  const manifest = JSON.parse(files['.gdd-controller/' + BUNDLE_MANIFEST_PATH]?.toString('utf8') ?? 'null');
  const processRoot = fileURLToPath(new URL('../', import.meta.url));
  if (validateAgainst(processRoot, 'bundle-manifest.schema.json', manifest, 'bundle.json').length) throw Error('bundle identity is unverified');
  const adopterInputs = retainedAdopterInputs(files, manifest, processRoot, owns);
  const workflow = files['.github/workflows/gdd.yml'];
  const reconstructed = contentDigest(files) !== manifest.content_digest.value;
  if (reconstructed) {
    const expected = files['.gdd-controller/manifests/bundle-workflow.yml']
      ?? readFileSync(join(processRoot, 'compat/gdd-workflow-11.0.0.yml'));
    files['.github/workflows/gdd.yml'] = expected;
    if (contentDigest(files) !== manifest.content_digest.value) throw Error('bundle identity is unverified');
  }
  return { manifest, reconstructed, workflow: workflow?.toString('base64') ?? null, adopterInputs, inputs };
}

/** Only digest-verified, committed adopter bundle transitions can replace tool inputs. */
// governs: B-a5f20cf6, B-93c406a3, B-e66944f0
function legacyUpgradeChanges(workspace, revision, changes, currentRevision = 'HEAD', options = {}) {
  const adapter = resolveAdapterOption(options);
  const processRoot = fileURLToPath(new URL('../', import.meta.url));
  const { prefixes, files } = distributionPathPrefixes(processRoot);
  const owns = path => files.includes(path) || prefixes.some(prefix => path.startsWith(prefix));
  if (changes.some(path => !owns(path))) throw Error('application or shared configuration changed since legacy run');
  const before = retainedBundle(workspace, revision, owns, { adapter });
  const after = retainedBundle(workspace, currentRevision, owns, { adapter });
  // Substituted bytes prove the archive, never ownership of the adopter's CI.
  if ((before.reconstructed || after.reconstructed) && before.workflow !== after.workflow) throw Error('adopter workflow changed since legacy run');
  if (fingerprint(before.adopterInputs) !== fingerprint(after.adopterInputs)) throw Error('adopter inputs changed since legacy run');
  const previous = before.manifest.version.split('.').map(BigInt);
  const current = after.manifest.version.split('.').map(BigInt);
  const first = current.findIndex((part, index) => part !== previous[index]);
  if (first < 0 || current[first] <= previous[first] || before.manifest.content_digest.value === after.manifest.content_digest.value) throw Error('legacy recovery requires a newer verified bundle');
  return { before, after, owns };
}

/** Replace only verified bundle inputs; application and environment differences remain visible. */
// governs: B-a5f20cf6, B-93c406a3, B-e66944f0
export function nativeUpgradeInputs(workspace, previous, inputs, revision = 'HEAD', options = {}) {
  const adapter = resolveAdapterOption(options);
  const prior = previous.inputs;
  if (!prior || !inputs || prior.environment !== inputs.environment) return prior;
  const changes = changedTestInputs(prior, inputs);
  if (!changes.length) return prior;
  try {
    const { before, after, owns } = legacyUpgradeChanges(workspace, previous.commit, changes, revision, { adapter });
    // Compare the entire inventory, including unshipped adopter files, to both
    // real snapshots. A digest alone cannot prove current bytes or modes.
    for (const [snapshot, bundle] of [[prior, before], [inputs, after]]) {
      const actual = Object.fromEntries(Object.entries(snapshot.files).filter(([path]) => owns(path)));
      if (fingerprint(actual) !== fingerprint(bundle.inputs)) return prior;
    }
    return inputs;
  } catch { return prior; } // Unverified transitions retain ordinary impact checks.
}

/** Accept only Vitest's closed terminal count forms, never an exit-code inferred pass. */
// governs: B-a5f20cf6
function legacyCounts(text) {
  const match = /^(.*?) \((\d+)\)$/.exec(text.trim());
  if (!match) throw Error('missing Vitest totals');
  const counts = { passed: 0, failed: 0, skipped: 0, todo: 0 };
  const seen = new Set();
  for (const part of match[1].split(' | ')) {
    const row = /^(\d+) (passed|failed|skipped|todo)$/.exec(part);
    if (!row || seen.has(row[2])) throw Error('unknown Vitest totals');
    seen.add(row[2]);
    counts[row[2]] = Number(row[1]);
  }
  if (!Number.isSafeInteger(Number(match[2])) || Object.values(counts).reduce((a, b) => a + b, 0) !== Number(match[2])) throw Error('inconsistent Vitest totals');
  return counts;
}

/** Each native process must end once, in the configured order. */
// governs: B-a5f20cf6, B-e66944f0
export function legacySummaries(workspace, stdout, plan, options = {}) {
  const adapter = resolveAdapterOption(options);
  const runs = [...stdout.matchAll(/^ RUN  v(4\.\d+\.\d+) (.+)$/gm)];
  if (runs.length !== plan.length || (stdout.match(/^ RUN /gm) ?? []).length !== runs.length) throw Error('missing or extra Vitest process');
  return runs.map((run, index) => {
    const leaf = plan[index];
    const expectedDir = join(workspace, leaf.cwd);
    if (adapter.kind === 'win32' ? run[2].replaceAll('\\', '/') !== expectedDir.replaceAll('\\', '/') : run[2] !== expectedDir) throw Error('Vitest process order or directory differs');
    const block = stdout.slice(run.index + run[0].length, runs[index + 1]?.index);
    const totals = [...block.matchAll(/^ Test Files  (.+)\n      Tests  (.+)\n   Start at  \d{2}:\d{2}:\d{2}\n   Duration  [^\n]+$/gm)];
    if (totals.length !== 1 || (block.match(/^ Test Files /gm) ?? []).length !== 1) throw Error('missing Vitest completion');
    const files = legacyCounts(totals[0][1]);
    const tests = legacyCounts(totals[0][2]);
    if (!Object.values(files).some(Boolean) || !Object.values(tests).some(Boolean) || Boolean(files.failed) !== Boolean(tests.failed)) throw Error('unknown suite completion');
    return { leaf: leaf.id, version: run[1], files, tests };
  });
}

// governs: B-a5f20cf6, B-e5cfcea3
function legacyFailureIdentity(workspace, row, leaf, files) {
  const parts = row[2].split(' > ');
  if (parts.length < 2 || parts.some(part => !part || part.trim() !== part)) throw Error('ambiguous failure name');
  const file = posixRelative(workspace, join(workspace, leaf.cwd, parts.shift()));
  if (escapesRoot(file) || !files.includes(file)) throw Error('unknown failure file');
  const identity = { leaf: leaf.id, file, project: row[1] ?? '', name: parts.join(' ') };
  return { ...identity, id: fingerprint(identity), isolated: false, outcome: 'fail' };
}

// governs: B-a5f20cf6
function legacyFailureGroup(workspace, block, { group, summary, leaf, files }) {
  if (Number(group[1]) !== summary.tests.failed) throw Error('failure group total differs');
  const rows = [...block.matchAll(/^ FAIL  (?:\|([^|\n]+)\| )?([^\n]+)$/gm)];
  if (rows.length !== summary.tests.failed || (block.match(/^ FAIL /gm) ?? []).length !== rows.length) throw Error('missing or malformed failure identities');
  const tests = rows.map(row => legacyFailureIdentity(workspace, row, leaf, files));
  if (new Set(tests.map(item => item.file)).size !== summary.files.failed) throw Error('failed file total differs');
  return tests;
}

/** Failures stay exact identities; unaffected passes remain explicitly aggregate evidence. */
// governs: B-a5f20cf6, B-e66944f0
export function parseLegacyVitest(workspace, log, plan, files, options = {}) {
  const adapter = resolveAdapterOption(options);
  const text = log.replace(/\x1b\[[0-9;]*m/g, '');
  const streams = text.split('\n# stderr\n');
  if (streams.length !== 2) throw Error('unknown legacy log framing');
  const summaries = legacySummaries(workspace, streams[0], plan, { adapter });
  const failed = summaries.filter(summary => summary.tests.failed);
  const groups = [...streams[1].matchAll(/^⎯+ Failed Tests (\d+) ⎯+$/gm)];
  if (groups.length !== failed.length || /Unhandled Errors|Failed Suites|Test Files|Tests  \d/.test(streams[1])) throw Error('unknown legacy failure or completion');
  const tests = groups.flatMap((group, index) => legacyFailureGroup(workspace,
    streams[1].slice(group.index + group[0].length, groups[index + 1]?.index),
    { group, summary: failed[index], leaf: plan.find(item => item.id === failed[index].leaf), files }));
  if (!tests.length || new Set(tests.map(item => item.id)).size !== tests.length
    || (text.match(/^ FAIL /gm) ?? []).length !== tests.length) throw Error('duplicate or extra failures');
  return { summaries, tests };
}

// governs: B-a5f20cf6
function retainedGit(workspace, args) {
  const result = spawnSync('git', ['-C', workspace, ...args], { encoding: 'utf8', env: gitProcessEnv(), maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw Error('legacy Git provenance unavailable');
  return result.stdout;
}

// governs: B-a5f20cf6, B-93c406a3, B-e5cfcea3, B-e66944f0
function legacyRetainedReport(workspace, record, invocation, bookkeeping, options = {}) {
  const adapter = resolveAdapterOption(options);
  const base = '.gdd/test-runs/' + record.id;
  const commits = retainedGit(workspace, ['log', '--format=%H', '--diff-filter=A', '--', base + '.json']).trim().split('\n');
  if (commits.length !== 1 || !/^[a-f0-9]{40,64}$/.test(commits[0])) throw Error('legacy run lacks unique retained Git origin; commit its record and log with git add -f .gdd/test-runs, because run records are ignored once a run has written the exclude lines');
  const commit = commits[0];
  const retained = retainedGit(workspace, ['show', commit + ':' + base + '.json']);
  if (lf(retained) !== lf(readFileSync(join(workspace, base + '.json'), 'utf8')) || fingerprint(JSON.parse(retained)) !== fingerprint(record)) throw Error('legacy run differs from retained bytes');
  const log = retainedGit(workspace, ['show', commit + ':' + base + '.log']);
  if (lf(log) !== lf(readFileSync(join(workspace, base + '.log'), 'utf8'))) throw Error('legacy log differs from retained bytes');
  if (!log.startsWith(`# ${record.groups[0].pattern}\n# ${invocation.command}\n# exit 1 signal null\n`)) throw Error('legacy log command differs');
  const changes = retainedGit(workspace, ['diff', '--name-only', '-z', record.commit, 'HEAD']).split('\0').filter(Boolean);
  const sourceChanges = changes.filter(path => !bookkeeping(path));
  if (sourceChanges.length) legacyUpgradeChanges(workspace, record.commit, sourceChanges, 'HEAD', { adapter });
  // Also bind the retained controller event to the immutable run; no new receipt is claimed.
  const events = retainedGit(workspace, ['show', `${commit}:.gdd/goals/${record.goal}/events.jsonl`]).trim().split('\n').map(line => JSON.parse(line));
  if (!events.some(event => event.type === 'evidence.recorded' && event.payload?.run_fingerprint === fingerprint(record)
    && event.payload.subject_id === record.goal && event.payload.kind === 'test_run' && event.payload.verdict === 'fail')) throw Error('legacy run lacks retained controller receipt');
  const provenance = { commit, run_blob: retainedGit(workspace, ['rev-parse', commit + ':' + base + '.json']).trim(),
    log_blob: retainedGit(workspace, ['rev-parse', commit + ':' + base + '.log']).trim(),
    basis: 'git-retained-terminal-summaries; no historical environment or input snapshot' };
  return { log, provenance };
}

/** No historical environment/input hash is invented: provenance names what Git retained. */
// governs: B-a5f20cf6, B-e66944f0
export function recoverLegacyVitest(workspace, record, inputs, bookkeeping, options = {}) {
  const adapter = resolveAdapterOption(options);
  if (!inputs || record.dirty || record.kind !== 'coarse' || record.inputs) throw Error('legacy recovery requires a clean exit-only run');
  const invocations = record.groups.flatMap(group => group.invocations);
  if (record.groups.length !== 1 || record.groups[0].results !== 'exit' || invocations.length !== 1) throw Error('unsupported legacy invocation graph');
  const invocation = invocations[0];
  if (invocation.native_observation || invocation.exit_code !== 1 || invocation.signal !== null || invocation.instances.length || invocation.verdict !== 'fail') throw Error('unsupported legacy result');
  const { log, provenance } = legacyRetainedReport(workspace, record, invocation, bookkeeping, { adapter });
  const plan = nativeVitestPlan(workspace, invocation.command, { adapter });
  if (!plan) throw Error('legacy native process plan is unknown');
  const parsed = parseLegacyVitest(realpathSync(workspace), log, plan, invocation.files, { adapter });
  for (const summary of parsed.summaries) {
    const leaf = plan.find(item => item.id === summary.leaf);
    if (JSON.parse(readFileSync(join(leaf.cli, '..', 'package.json'), 'utf8')).version !== summary.version) throw Error('legacy Vitest version changed');
  }
  return { invocation: { ...invocation, native_observation: { plan, complete: true, tests: parsed.tests, legacy: { provenance, summaries: parsed.summaries } } }, inputs, provenance };
}
