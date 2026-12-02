// Process designer: Rodney Willis
import { testDependencies, changedTestInputs } from './test-reruns.mjs';
import { readFileSync, readdirSync, realpathSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve, isAbsolute } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { invocationWords } from './registration-context.mjs';
import { escapesRoot, fingerprint, posixRelative } from './core.mjs';
import { resolveAdapterOption } from './platform.mjs';

// governs: B-a5f20cf6
const NATIVE_RETRY_OPTIONS = [
  { flags: /^(?:--(?:project|config|root|mode|dir|exclude|environment|pool)|-[cr])$/, values: /^(?!-).+$/ },
  { flags: /^--(?:maxWorkers|minWorkers|max-workers|min-workers|maxConcurrency|max-concurrency|testTimeout|hookTimeout|teardownTimeout|slowTestThreshold|bail|retry)$/, values: /^\d+(?:\.\d+)?$/ },
  { flags: /^--(?:globals|isolate|fileParallelism|file-parallelism|passWithNoTests|allowOnly|disableConsoleIntercept|silent|logHeapUsage|no-isolate|no-file-parallelism)$/, values: /^(?:true|false)$/, optional: true },
];

/** Count an entire recognized option, including its separate value when present. */
// governs: B-a5f20cf6
function nativeRetryOptionWidth(args, index) {
  const arg = args[index];
  if (!arg.startsWith('-') || arg === '--cache=false') return 1;
  const separator = arg.indexOf('=');
  const flag = separator < 0 ? arg : arg.slice(0, separator);
  let value = separator < 0 ? undefined : arg.slice(separator + 1);
  const profile = NATIVE_RETRY_OPTIONS.find(option => option.flags.test(flag));
  if (!profile) return 0;
  const separate = value === undefined && (!profile.optional || profile.values.test(args[index + 1]));
  if (separate) value = args[index + 1];
  if (value === undefined ? !profile.optional : !profile.values.test(value)) return 0;
  return separate ? 2 : 1;
}

/** The API retry bypasses CLI unknown-option checks; admit only proved forms. */
// governs: B-a5f20cf6
export function nativeVitestRetrySupported(args) {
  if (args[0] !== 'run' || args.some(arg => /[\r\n]/.test(arg))) return false;
  for (let index = 1; index < args.length;) {
    const width = nativeRetryOptionWidth(args, index);
    if (!width) return false;
    index += width;
  }
  return true;
}

/** Only local npm scripts and Vitest 4 run processes have a retry profile. */
// governs: B-a5f20cf6, B-e66944f0
export function nativeLeaf(cwd, words, options = {}) {
  const adapter = resolveAdapterOption(options);
  const script = adapter.kind === 'win32' ? words[1]?.replaceAll('\\', '/') : words[1];
  const directNode = words[0] === 'node' && script?.endsWith('/vitest.mjs');
  if (words[0] !== 'vitest' && !directNode) return null;
  const args = words.slice(directNode ? 2 : 1);
  if (args[0] !== 'run' || args.some(word => /^(?:--reporter|--outputFile|--testNamePattern|-t$|--watch|--changed|--related|--shard|--mergeReports)/.test(word)
    || word.startsWith('--cache') && word !== '--cache=false')) throw Error('unproved Vitest selection');
  const cli = directNode ? resolve(cwd, script) : join(dirname(createRequire(join(cwd, 'package.json')).resolve('vitest/package.json')), 'vitest.mjs');
  if (!/^4\./.test(JSON.parse(readFileSync(join(dirname(realpathSync(cli)), 'package.json'), 'utf8')).version)) throw Error('unsupported Vitest version');
  return { args, cli: realpathSync(cli) };
}

// governs: B-a5f20cf6
function nativeWorkspaces(root, manifest) {
  if (!Array.isArray(manifest.workspaces)) throw Error('unknown workspaces');
  const dirs = [];
  for (const pattern of manifest.workspaces) {
    if (typeof pattern !== 'string' || !/^[\w./-]+(?:\/\*)?$/.test(pattern) || pattern.includes('..')) throw Error('unknown workspace pattern');
    if (!pattern.endsWith('/*')) { dirs.push(join(root, pattern)); continue; }
    const base = join(root, pattern.slice(0, -2));
    dirs.push(...readdirSync(base, { withFileTypes: true }).filter(dir => dir.isDirectory()).map(dir => join(base, dir.name)));
  }
  return [...new Set(dirs)].filter(dir => existsSync(join(dir, 'package.json')));
}

// governs: B-a5f20cf6
function nativeNpmScript(words) {
  if (words[0] !== 'npm') throw Error('unknown native runner');
  const run = words[1] === 'run';
  if (!run && words[1] !== 'test') throw Error('unknown npm form');
  const name = run ? words[2] : 'test';
  const flags = words.slice(run ? 3 : 2);
  if (!name || flags.some(flag => !['--workspaces', '--if-present'].includes(flag))) throw Error('unknown npm option');
  return { name, flags };
}

// governs: B-a5f20cf6, B-e66944f0
function visitNativeNpm(state, cwd, words, options = {}) {
  const { name, flags } = nativeNpmScript(words);
  const manifest = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
  if (flags.includes('--workspaces')) {
    if (cwd !== state.root) throw Error('nested workspaces');
    for (const dir of nativeWorkspaces(state.root, manifest)) visitNativeScript(state, dir, 'npm run ' + name + (flags.includes('--if-present') ? ' --if-present' : ''), options);
    return;
  }
  if (manifest.scripts?.['pre' + name] || manifest.scripts?.['post' + name]) throw Error('unproved lifecycle hooks');
  const source = manifest.scripts?.[name];
  if (!source && flags.includes('--if-present')) return;
  if (typeof source !== 'string') throw Error('missing script');
  const key = cwd + ':' + name;
  if (state.visiting.has(key)) throw Error('recursive script');
  state.visiting.add(key);
  visitNativeScript(state, cwd, source, options);
  state.visiting.delete(key);
}

// governs: B-a5f20cf6, B-e5cfcea3, B-e66944f0
function visitNativeScript(state, cwd, script, options = {}) {
  for (const part of script.split(' && ')) {
    const words = invocationWords(part);
    if (!words?.length) throw Error('unknown shell form');
    const native = nativeLeaf(cwd, words, options);
    if (!native) { visitNativeNpm(state, cwd, words, options); continue; }
    const leaf = { cwd: posixRelative(state.root, cwd) || '.', ...native };
    leaf.id = fingerprint(leaf);
    if (state.leaves.some(item => item.id === leaf.id)) throw Error('duplicate native process context');
    state.leaves.push(leaf);
  }
}

/** Unknown script graphs retain configured coarse execution without inferred identities. */
// governs: B-a5f20cf6, B-e66944f0
export function nativeVitestPlan(workspace, command, options = {}) {
  const adapter = resolveAdapterOption(options);
  const state = { root: realpathSync(workspace), leaves: [], visiting: new Set() };
  try { visitNativeScript(state, state.root, command, { adapter }); return state.leaves.length ? state.leaves : null; }
  catch { return null; }
}

// governs: B-a5f20cf6
function nativeAffectedFiles(workspace, files, changed) {
  const affected = new Set();
  for (const file of files) {
    const dependencies = testDependencies(workspace, [file], true);
    if (!dependencies) return null;
    if (changed.some(path => dependencies.has(path))) affected.add(file);
  }
  return affected;
}

/** Selection preserves project and process context and uses literal full-name regexes. */
// governs: B-a5f20cf6
export function nativeSelection(workspace, previous, inputs, files) {
  if (!previous?.native_observation?.complete || !inputs || !previous.inputs) return null;
  if (inputs.environment !== previous.inputs.environment) return null;
  const changed = changedTestInputs(previous.inputs, inputs);
  // Source/configuration changes have unknown impact; a full native run restores proof.
  if (changed.some(path => !files.includes(path))) return null;
  if (changed.length && previous.native_observation.tests.some(item => item.isolated !== true)) return null;
  const affected = changed.length ? nativeAffectedFiles(workspace, files, changed) : new Set();
  if (!affected) return null;
  if (affected.size && previous.native_observation.file_inventory_complete !== true) return null;
  const pending = previous.native_observation.pending_files ?? [];
  return [...new Set([...pending.map(fingerprint), ...(previous.native_observation.full_files ?? []).filter(scope => affected.has(scope.file)).map(fingerprint), ...previous.native_observation.tests.flatMap(item => affected.has(item.file)
    ? [fingerprint(nativeFileScope(item))] : item.outcome === 'fail' && !pending.some(scope => fingerprint(scope) === fingerprint(nativeFileScope(item))) ? [item.id] : [])])];
}

/**
 * Why nativeSelection cannot prove a retry, in terms a person can act on: no
 * snapshot was recorded, the environment moved, or these inputs differ.
 */
// governs: B-4a48f0b2
export function nativeSelectionRefusal(previous, inputs) {
  if (!previous?.native_observation) return { reason: 'no_previous_run' };
  if (!previous.native_observation.complete) return { reason: 'observation_incomplete' };
  if (!inputs) return { reason: 'inputs_unavailable' };
  if (!previous.inputs) return { reason: 'no_input_snapshot' };
  if (inputs.environment !== previous.inputs.environment) return { reason: 'environment_changed' };
  const changed = changedTestInputs(previous.inputs, inputs);
  return changed.length
    ? { reason: 'inputs_changed', changed_total: changed.length, changed_inputs: changed.slice(0, 20) }
    : { reason: 'unprovable_isolation' };
}

/** Full-file identities deliberately omit names so edits can establish a new inventory. */
// governs: B-a5f20cf6
function nativeFileScope({ leaf, file, project }) {
  return { leaf, file, project };
}

/** Expand authenticated selection hashes into exact files or literal test names. */
// governs: B-a5f20cf6
export function nativeSelectionEntries(parent, selected) {
  const entries = new Map();
  for (const scope of [...(parent.full_files ?? []), ...(parent.pending_files ?? [])]) {
    if (selected.includes(fingerprint(scope))) entries.set(fingerprint(scope), scope);
  }
  for (const item of parent.tests) {
    const scope = nativeFileScope(item);
    const id = fingerprint(scope);
    if (selected.includes(id)) entries.set(id, scope);
    else if (selected.includes(item.id)) entries.set(item.id, item);
  }
  return [...entries.values()];
}

/** Supply a private fresh report directory; keep the repository command and cwd intact. */
// governs: B-a5f20cf6
export function nativeVitestEnvironment(scratch, plan, selected, parent) {
  const control = join(scratch, 'native-control.json');
  writeFileSync(control, JSON.stringify({ plan, selected, parent: parent?.native_observation ?? null, scratch }));
  const preload = fileURLToPath(new URL('./native-vitest-preload.mjs', import.meta.url));
  return { ...process.env, GDD_NATIVE_VITEST_CONTROL: control,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim() };
}

// governs: B-a5f20cf6, B-b926a28c, B-e5cfcea3
function nativeReportTests(workspace, report, leaf) {
  if (report.leaf !== leaf.id || report.complete !== true || !Array.isArray(report.tests)) throw Error('incomplete native report');
  return mergeExecutedNativeRepeats(report.tests.map(item => {
    const local = posixRelative(realpathSync(workspace), item.file);
    if (typeof item.name !== 'string' || typeof item.project !== 'string' || typeof item.isolated !== 'boolean' || escapesRoot(local)
      || !['pass', 'fail', 'skip', 'todo'].includes(item.outcome)) throw Error('invalid native identity');
    const identity = { leaf: leaf.id, file: local, project: item.project, name: item.name };
    return { ...identity, id: fingerprint(identity), isolated: item.isolated, outcome: item.outcome };
  }));
}

/**
 * Instances of one title that all ran are a single observation, failed when any
 * instance failed: a literal full-name retry reruns every instance together.
 * Skipped or todo instances, and executed instances mixed with them, are left as
 * they are so the identity check keeps its existing rules for them.
 */
// governs: B-a5f20cf6, B-b926a28c
function mergeExecutedNativeRepeats(tests) {
  const executed = item => item.outcome === 'pass' || item.outcome === 'fail';
  const firstByIdentity = new Map();
  return tests.filter(item => {
    const first = firstByIdentity.get(item.id);
    if (first === undefined) {
      firstByIdentity.set(item.id, item);
      return true;
    }
    if (!executed(first) || !executed(item)) return true;
    if (item.outcome === 'fail') first.outcome = 'fail';
    return false;
  });
}

/** Accept only complete, repository-local native file/project scope reports. */
// governs: B-a5f20cf6, B-b926a28c, B-e5cfcea3
function nativeReportFullFiles(workspace, report, leaf) {
  if (report.full_files === undefined) return [];
  if (!Array.isArray(report.full_files)) throw Error('invalid full-file report');
  return report.full_files.map(scope => {
    const file = posixRelative(realpathSync(workspace), scope.file);
    if (scope.leaf !== leaf.id || typeof scope.project !== 'string' || !file || escapesRoot(file)) throw Error('invalid full-file scope');
    return { leaf: leaf.id, file, project: scope.project };
  });
}

/** Unknown or duplicate file scopes cannot establish a registration inventory. */
// governs: B-a5f20cf6, B-b926a28c
function nativeFullFilesProblem(files, leaves) {
  const scopes = new Set();
  for (const scope of files) {
    const id = fingerprint(scope);
    if (!leaves.has(scope.leaf) || typeof scope.file !== 'string' || !scope.file || isAbsolute(scope.file)
      || scope.file.split('/').includes('..') || typeof scope.project !== 'string' || scopes.has(id)) return 'invalid native full-file scope';
    scopes.add(id);
  }
  return null;
}

/** A full inventory covers even modules with no leaf registrations. */
// governs: B-a5f20cf6, B-b926a28c
function nativeInventoryCoversTests(scopes, tests) {
  const ids = new Set(scopes.map(fingerprint));
  return tests.every(item => ids.has(fingerprint(nativeFileScope(item))));
}

// governs: B-a5f20cf6, B-b926a28c
function nativeEmptyLeavesFields(empty_leaves = []) {
  return empty_leaves.length ? { empty_leaves } : {};
}

// governs: B-a5f20cf6, B-b926a28c
function nativeLeafObservation(workspace, raw, leaf) {
  const report = JSON.parse(raw);
  const tests = nativeReportTests(workspace, report, leaf);
  const full_files = nativeReportFullFiles(workspace, report, leaf);
  const empty_leaves = report.empty === true ? [leaf.id] : [];
  if (report.empty !== undefined && report.empty !== true) throw Error('invalid empty native report');
  const problem = nativeObservationProblem({ plan: [leaf], complete: true, tests, full_files, ...nativeEmptyLeavesFields(empty_leaves) });
  if (problem) throw Error(problem);
  return { tests, full_files, empty_leaves };
}

/**
 * Why a process report was rejected, in words a person can act on: a report
 * the process never wrote, an incomplete one with the causes its reporter
 * recorded, or the reader's own refusal.
 */
// governs: B-b926a28c
function nativeRejectionReason(error, raw) {
  if (raw === null) {
    return error?.code === 'ENOENT' ? 'missing native report: the process never wrote one, so it did not start or ended before Vitest finished' : 'unreadable native report: ' + error.message;
  }
  if (error.message !== 'incomplete native report') return error.message;
  let report;
  try { report = JSON.parse(raw); } catch { return 'incomplete native report; causes unreadable'; }
  const causes = report?.incomplete;
  if (!Array.isArray(causes) || !causes.length || causes.some(cause => !NATIVE_CAUSE_KINDS.has(cause?.kind))) return 'incomplete native report; causes unreadable';
  const shown = causes.slice(0, 3).map(nativeCauseText);
  const more = causes.length - shown.length + (Number.isSafeInteger(report.incomplete_omitted) ? report.incomplete_omitted : 0);
  return 'incomplete native report: ' + shown.join('; ') + (more > 0 ? `; and ${more} more` : '');
}

/** The cause kinds this bundle's reporter writes. */
// governs: B-b926a28c
const NATIVE_CAUSE_KINDS = new Set(['run_reason', 'run_errors', 'module_state', 'module_errors', 'tests_without_outcome', 'unrecognized']);

/** One recorded cause as a short line; values come from the report and are quoted as data. */
// governs: B-b926a28c
function nativeCauseText(cause) {
  const where = typeof cause.file === 'string' ? ` in ${JSON.stringify(cause.file)}` : '';
  const first = Array.isArray(cause.messages) && typeof cause.messages[0] === 'string' ? ': ' + JSON.stringify(cause.messages[0].slice(0, 200)) : '';
  if (cause.kind === 'run_reason') return `run ended ${JSON.stringify(String(cause.reason))}`;
  if (cause.kind === 'run_errors') return `${cause.count} unhandled run error(s)${first}`;
  if (cause.kind === 'module_state') return `module ended ${JSON.stringify(String(cause.state))}${where}`;
  if (cause.kind === 'module_errors') return `${cause.count} module error(s)${where}${first}`;
  if (cause.kind === 'tests_without_outcome') return `${cause.count} test(s) without an outcome${where}`;
  return `unrecognized reporter state${where}: ${JSON.stringify(String(cause.message).slice(0, 200))}`;
}

/** Structured reports are complete only when every planned process ends honestly. */
// governs: B-a5f20cf6, B-b926a28c
export function readNativeVitest(workspace, scratch, plan, selected, parent) {
  const tests = [];
  const full_files = [];
  const rejected_reports = [];
  const empty_leaves = [];
  let fileInventoryComplete = !selected;
  for (const leaf of plan) {
    if (selected && !nativeSelectionEntries(parent, selected).some(item => item.leaf === leaf.id)) continue;
    let raw = null;
    try {
      raw = readFileSync(join(scratch, leaf.id + '.json'), 'utf8');
      const { tests: observed, full_files: scopes, empty_leaves: empty } = nativeLeafObservation(workspace, raw, leaf);
      if (!nativeInventoryCoversTests(scopes, observed)) fileInventoryComplete = false;
      empty_leaves.push(...empty);
      full_files.push(...scopes);
      tests.push(...observed);
    } catch (error) {
      // Untrusted observations stay verbatim in failed evidence, never in the
      // authenticated identity set. In particular, do not deduplicate tests.
      rejected_reports.push({ leaf: leaf.id, raw, reason: nativeRejectionReason(error, raw) });
    }
  }
  return { plan, complete: (tests.length + full_files.length + empty_leaves.length > 0) && rejected_reports.length === 0, tests,
    ...(fileInventoryComplete && rejected_reports.length === 0 ? { file_inventory_complete: true } : {}),
    ...(full_files.length ? { full_files } : {}),
    ...nativeEmptyLeavesFields(empty_leaves),
    ...(rejected_reports.length ? { rejected_reports } : {}) };
}

/**
 * The tests a fresh narrowed report actually executed. A narrowed Vitest run still
 * reports every test it filtered out, as a skip; only a test inside a fully re-run
 * file, or one with a real outcome, was executed here.
 */
// governs: B-7cd683c7
export function nativeExecuted(fresh) {
  const scopes = new Set((fresh?.full_files ?? []).map(fingerprint));
  return (fresh?.tests ?? []).filter(item => scopes.has(fingerprint(nativeFileScope(item)))
    || item.outcome !== 'skip' && item.outcome !== 'todo');
}

/** Missing, extra, duplicate and skipped selected identities cannot complete a retry. */
// governs: B-a5f20cf6, B-b926a28c
export function nativeComposite(parent, fresh, selected) {
  if (!parent?.complete || !fresh.complete || nativeObservationProblem(fresh) || fingerprint(parent.plan) !== fingerprint(fresh.plan)) return null;
  const scopes = nativeSelectionEntries(parent, selected).filter(item => item.name === undefined);
  const scopeIds = new Set(scopes.map(fingerprint));
  const inScope = item => scopeIds.has(fingerprint(nativeFileScope(item)));
  const reported = (fresh.full_files ?? []).map(fingerprint);
  if (reported.length !== scopeIds.size || new Set(reported).size !== reported.length || reported.some(id => !scopeIds.has(id))) return null;
  const actual = fresh.tests.filter(item => !inScope(item) && item.outcome !== 'skip' && item.outcome !== 'todo');
  const names = selected.filter(id => !scopeIds.has(id));
  const selectedIds = new Set(names);
  const actualById = new Map(actual.map(item => [item.id, item]));
  const parentIds = new Set(parent.tests.map(item => item.id));
  if (actual.length !== names.length || new Set(selected).size !== selected.length
    || actual.some(item => !selectedIds.has(item.id)) || names.some(id => !actualById.has(id))) return null;
  // Filtered-out skips must be known unchanged parent registrations.
  if (fresh.tests.some(item => !inScope(item) && !parentIds.has(item.id) && !(parent.legacy && item.outcome === 'skip'
    && parent.tests.some(known => known.leaf === item.leaf && known.file === item.file && known.project === item.project)))) return null;
  const tests = [...parent.tests.filter(item => !inScope(item)).map(item => actualById.get(item.id) ?? item), ...fresh.tests.filter(inScope)];
  const pending_files = parent.pending_files?.filter(scope => !scopeIds.has(fingerprint(scope)));
  const full_files = [...(parent.full_files ?? []).filter(scope => !scopeIds.has(fingerprint(scope))), ...(fresh.full_files ?? [])];
  return { plan: fresh.plan, complete: true, tests, ...(full_files.length ? { full_files } : {}),
    ...nativeEmptyLeavesFields(parent.empty_leaves),
    ...(parent.file_inventory_complete ? { file_inventory_complete: true } : {}),
    ...(pending_files?.length ? { pending_files } : {}), ...(parent.legacy ? { legacy: parent.legacy } : {}) };
}

/** Only complete exact per-process results replace selected pending identities. */
// governs: B-a5f20cf6, B-b926a28c
export function nativeRetryBasis(parent, fresh, selected) {
  const entries = nativeSelectionEntries(parent, selected);
  const pendingFiles = new Set(entries.filter(item => item.name === undefined).map(fingerprint));
  let basis = { ...parent, ...(pendingFiles.size ? { pending_files: entries.filter(item => item.name === undefined) } : {}),
    tests: parent.tests.map(item => selected.includes(item.id) || pendingFiles.has(fingerprint(nativeFileScope(item))) ? { ...item, outcome: 'fail' } : item) };
  for (const leaf of parent.plan) {
    const pending = selected.filter(id => entries.some(item => item.leaf === leaf.id && (item.id ?? fingerprint(item)) === id));
    if (!pending.length || fresh.rejected_reports?.some(report => report.leaf === leaf.id)) continue;
    const tests = fresh.tests.filter(item => item.leaf === leaf.id);
    const full_files = fresh.full_files?.filter(item => item.leaf === leaf.id);
    basis = nativeComposite(basis, { plan: fresh.plan, complete: true, tests, ...(full_files?.length ? { full_files } : {}) }, pending) ?? basis;
  }
  return basis;
}

/** Repeated skips/todos describe no execution; any executed duplicate is ambiguous. */
// governs: B-a5f20cf6, B-b926a28c
function ambiguousNativeDuplicate(ids, item) {
  return ids.has(item.id) && (!['skip', 'todo'].includes(ids.get(item.id)) || !['skip', 'todo'].includes(item.outcome));
}

/** Rejected reports retain raw bytes and cannot claim completion. */
// governs: B-a5f20cf6, B-b926a28c
function nativeRejectedReportsProblem(observation, leaves) {
  if (observation.rejected_reports && (observation.complete || !observation.rejected_reports.length
    || observation.rejected_reports.some(report => !leaves.has(report.leaf) || !report.reason
      || typeof report.reason !== 'string' || report.raw !== null && typeof report.raw !== 'string'))) return 'invalid rejected native report';
  return null;
}

/** Empty completion identifies a terminal process, never a missing test or file. */
// governs: B-a5f20cf6, B-b926a28c
function nativeEmptyLeavesProblem(observation, leaves) {
  const empty = observation.empty_leaves ?? [];
  if (!Array.isArray(empty) || !empty.length && observation.empty_leaves !== undefined
    || new Set(empty).size !== empty.length || empty.some(leaf => !leaves.has(leaf)
      || observation.tests.some(item => item.leaf === leaf) || observation.full_files?.some(scope => scope.leaf === leaf))) return 'invalid empty native process';
  return null;
}

/** A complete inventory accounts for every planned process, including empty ones. */
// governs: B-a5f20cf6, B-b926a28c
function nativeFileInventoryProblem(observation, leaves) {
  const empty = observation.empty_leaves ?? [];
  if (observation.file_inventory_complete !== undefined && (observation.file_inventory_complete !== true
    || !nativeInventoryCoversTests(observation.full_files ?? [], observation.tests)
    || [...leaves].some(leaf => !empty.includes(leaf) && !observation.full_files?.some(scope => scope.leaf === leaf)))) return 'incomplete native file inventory';
  return null;
}

/** A runtime identity is a checked file, project, process context and full name. */
// governs: B-a5f20cf6, B-b926a28c
export function nativeObservationProblem(observation) {
  const leaves = new Set();
  for (const leaf of observation.plan) {
    if (leaf.id !== fingerprint({ cwd: leaf.cwd, args: leaf.args, cli: leaf.cli }) || leaves.has(leaf.id)) return 'invalid native process identity';
    leaves.add(leaf.id);
  }
  const reportProblem = nativeRejectedReportsProblem(observation, leaves);
  if (reportProblem) return reportProblem;
  const empty = observation.empty_leaves ?? [];
  const ids = new Map();
  const scopeProblem = nativeFullFilesProblem(observation.full_files ?? [], leaves)
    || nativeEmptyLeavesProblem(observation, leaves) || nativeFileInventoryProblem(observation, leaves);
  if (scopeProblem) return scopeProblem;
  for (const item of observation.tests) {
    const { id, outcome, isolated, ...identity } = item;
    if (id !== fingerprint(identity) || ambiguousNativeDuplicate(ids, item) || !leaves.has(item.leaf)
      || isAbsolute(item.file) || item.file.split('/').includes('..')) return 'invalid native test identity';
    ids.set(id, outcome);
  }
  if (observation.complete && !observation.tests.length && !observation.full_files?.length && !empty.length) return 'empty native completion';
  return null;
}
