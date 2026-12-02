// Process designer: Rodney Willis
// A closed invocation profile supplies initial facts; analysis owns their preservation.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { accessSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { posixRelative } from './core.mjs';
import { hostPlatformAdapter, resolveAdapterOption } from './platform.mjs';

// governs: B-08bf4e79, B-a3669d30
const proofs = new WeakMap();
// governs: B-08bf4e79, B-a3669d30
const profiles = new Map();
// The shipped reporter runs in the runner parent, never in a test child.
// governs: B-08bf4e79, B-a3669d30
const reporter = fileURLToPath(new URL('./node-test-reporter.mjs', import.meta.url));
// governs: B-08bf4e79, B-a3669d30
const reporterSource = readFileSync(reporter, 'utf8');

// governs: B-08bf4e79, B-a3669d30
function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** Only literal shell words with their exact byte/character spans. No expansion, operators, assignments or wrappers. */
// governs: B-08bf4e79, B-a3669d30
export function invocationWordSpans(command) {
  if (typeof command !== 'string') return null;
  const words = [];
  const literal = /(?:'[^']*'|"'"|\\'|[^\s'"\\$`;|&<>()*?\[\]{}~])+/y;
  let at = 0;
  while (at < command.length) {
    if (command[at] === '\n' || command[at] === '\r') return null;
    if (/\s/.test(command[at])) { at++; continue; }
    literal.lastIndex = at;
    const match = literal.exec(command);
    if (!match) return null;
    words.push({
      word: match[0].replace(/'([^']*)'|"'"|\\'/g, (_, quoted) => quoted ?? "'"),
      start: at,
      end: literal.lastIndex,
    });
    at = literal.lastIndex;
  }
  return words;
}

/** Only literal shell words. No expansion, operators, assignments or wrappers. */
// governs: B-08bf4e79, B-a3669d30
export function invocationWords(command) {
  return invocationWordSpans(command)?.map(item => item.word) ?? null;
}

// governs: B-a3669d30, B-a5f20cf6
export const NODE_TEMPLATE_FILES_SENTINEL = '__GDD_NODE_RERUN_FILES__';
// governs: B-a3669d30, B-a5f20cf6
export const NODE_TEMPLATE_NAMES_SENTINEL = '__GDD_NODE_RERUN_NAMES__';

/** Closed positive safe-integer `--<flag>=<N>` check (rejects 0, leading zeros, negatives, floats, unsafe ints). */
// governs: B-a3669d30, B-a5f20cf6
export function isPositiveIntFlagValue(flag, prefix) {
  if (typeof flag !== 'string' || !flag.startsWith(prefix)) return false;
  const raw = flag.slice(prefix.length);
  if (!/^[1-9][0-9]*$/.test(raw)) return false;
  return Number.isSafeInteger(Number(raw));
}

/** Whether `word` identifies the direct Node executable via the platform adapter. */
// governs: B-a3669d30, B-a5f20cf6, B-e66944f0
export function isDirectNodeExecutableWord(word, workspace, options = {}) {
  if (typeof word !== 'string' || !word.length) return false;
  const adapter = resolveAdapterOption(options);
  if (adapter.kind === 'win32') {
    const lower = word.toLowerCase();
    if (lower === 'node' || lower === 'node.exe') return true;
  } else if (word === 'node') {
    return true;
  }
  const execPath = options.execPath ?? process.execPath;
  const pathApi = options.path ?? adapter.path;
  const realpath = options.realpathSync ?? realpathSync;
  try {
    const resolvedWord = pathApi.isAbsolute(word)
      ? word
      : pathApi.resolve(options.canonicalRoot ?? realpath(workspace ?? '.'), word);
    return adapter.sameCanonicalPath(realpath(resolvedWord), realpath(execPath));
  } catch {
    return false;
  }
}

/**
 * Shared direct `node --test` command recognizer for both placeholder-substituted
 * templates and post-`expandCommand` literal commands.
 */
// governs: B-a3669d30, B-a5f20cf6, B-e66944f0
export function recognizeDirectNodeTestCommand(command, options = {}) {
  const { workspace, substitutePlaceholders = false, ...rest } = options;
  const adapter = resolveAdapterOption(rest);
  if (typeof command !== 'string') return { ok: false, reason: 'not_literal' };
  if (substitutePlaceholders && (command.includes(NODE_TEMPLATE_FILES_SENTINEL) || command.includes(NODE_TEMPLATE_NAMES_SENTINEL))) {
    return { ok: false, reason: 'not_literal' };
  }
  const text = substitutePlaceholders
    ? command
        .replace(/\{(?:files|literal_files|file_regex)\}/g, NODE_TEMPLATE_FILES_SENTINEL)
        .replace(/\{names\}/g, NODE_TEMPLATE_NAMES_SENTINEL)
    : command;
  const spans = invocationWordSpans(text);
  if (!spans || spans.length < 2) return { ok: false, reason: 'not_literal' };
  const words = spans.map(item => item.word);
  if (!isDirectNodeExecutableWord(words[0], workspace, { ...rest, adapter }) || words[1] !== '--test') {
    return { ok: false, reason: 'not_node_test' };
  }
  return { ok: true, spans, words, adapter };
}

// governs: B-08bf4e79, B-a3669d30
function environmentIdentity(env) {
  return digest(Object.keys(env).sort().map(key => [key, env[key]]));
}

// governs: B-08bf4e79, B-a3669d30, B-5128306f
function isWinDrivePath(value) {
  return /^[A-Za-z]:/.test(value);
}

// governs: B-08bf4e79, B-a3669d30, B-5128306f, B-e66944f0
function sameCanonicalPath(a, b, adapter = hostPlatformAdapter()) {
  return adapter.sameCanonicalPath(a, b);
}

/** The first executable the shell would run for `word`, and whether it is this Node. */
// governs: B-08bf4e79, B-a3669d30, B-5128306f, B-e66944f0
export function executableResolution(word, workspace, env, probe = {}) {
  const adapter = resolveAdapterOption(probe);
  const pathApi = probe.path ?? adapter.path;
  const execPath = probe.execPath ?? process.execPath;
  const access = probe.accessSync ?? accessSync;
  const stat = probe.statSync ?? statSync;
  const realpath = probe.realpathSync ?? realpathSync;
  const dirs = adapter.isDirectCommandPath(word)
    ? [pathApi.resolve(workspace, word)]
    : (probe.delimiter !== undefined
        ? String(adapter.envLookup(env, 'PATH') ?? '').split(probe.delimiter)
        : adapter.pathEntries(env))
      .map(dir => pathApi.resolve(workspace, dir, word));
  const exts = adapter.pathextExtensions(env);
  const candidates = dirs.flatMap(base => exts.map(ext => `${base}${ext}`));
  let canonicalExec;
  try { canonicalExec = realpath(execPath); } catch { return { resolved: false, executable: null }; }
  for (const candidate of candidates) {
    try {
      access(candidate, adapter.executableAccessMode);
      if (!stat(candidate).isFile()) continue;
      const resolvedExec = realpath(candidate);
      return { resolved: true, executable: sameCanonicalPath(resolvedExec, canonicalExec, adapter) ? resolvedExec : null };
    } catch { /* Search the next PATH/PATHEXT candidate, as the shell does. */ }
  }
  return { resolved: false, executable: null };
}

/** Verify the actual runtime's test-child globals, entry argv and parent isolation. */
// governs: B-08bf4e79, B-a3669d30, B-5128306f, B-e66944f0
function runtimeProfile(executable, env, workspace, adapter = hostPlatformAdapter()) {
  const key = digest([executable, createHash('sha256').update(readFileSync(executable)).digest('hex'), process.version, environmentIdentity(env), resolve(workspace), realpathSync(workspace)]);
  if (profiles.has(key)) return profiles.get(key);
  const suppliedDirectory = mkdtempSync(join(workspace, '.gdd-context-'));
  const directory = realpathSync(suppliedDirectory);
  const entry = join(directory, 'context.test.mjs');
  try {
    // Base64-encode JSON so TAP diagnostic escaping does not double backslashes in Windows paths.
    writeFileSync(entry, 'console.log("GDD_CONTEXT="+Buffer.from(JSON.stringify({window:typeof window,document:typeof document,windowAbsent:!("window" in globalThis),documentAbsent:!("document" in globalThis),argv:process.argv[1],argc:process.argv.length,pid:process.pid})).toString("base64"));');
    const suppliedEntry = join(suppliedDirectory, 'context.test.mjs');
    const run = spawnSync(executable, ['--test', '--test-reporter=tap', relative(workspace, suppliedEntry)], { cwd: workspace, env, encoding: 'utf8', timeout: 10000 });
    const match = run.stdout?.match(/^# GDD_CONTEXT=([A-Za-z0-9+/=]+)$/m);
    const value = match ? JSON.parse(Buffer.from(match[1], 'base64').toString('utf8')) : null;
    const ok = run.status === 0 && value?.window === 'undefined' && value.document === 'undefined' && value.windowAbsent && value.documentAbsent && sameCanonicalPath(value.argv, entry, adapter) && value.argc === 2 && value.pid !== process.pid;
    profiles.set(key, ok); return ok;
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

/** Startup environment forms with unproved effects supply no initial facts: the set variables
 * that change how Node or its shell starts, by name, sorted. */
// governs: B-08bf4e79, B-a3669d30, B-5128306f, B-e66944f0
function startupVariables(env, adapter = hostPlatformAdapter()) {
  return Object.keys(env).filter(key => {
    const upper = adapter.startupEnvKey(key);
    return ['NODE_OPTIONS', 'NODE_PATH'].includes(upper) ? env[key]?.trim()
      : upper === 'NODE_TEST_CONTEXT' ? env[key]
      : /^(?:LD_PRELOAD|DYLD_|BASH_FUNC_|BASH_ENV$|ENV$)/.test(upper) && env[key];
  }).sort();
}

// governs: B-08bf4e79, B-a3669d30, B-5128306f, B-e66944f0
export function ordinaryReporter(flag, workspace, adapter = hostPlatformAdapter()) {
  const value = flag.slice('--test-reporter='.length);
  if (isWinDrivePath(value)) return false;
  let path;
  if (value.startsWith('file://')) {
    try {
      const parsed = new URL(value);
      if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') return false;
      path = fileURLToPath(parsed);
    } catch { return false; }
  } else {
    path = resolve(workspace, value);
  }
  return sameCanonicalPath(realpathSync(path), path, adapter) && readFileSync(path, 'utf8') === reporterSource;
}

/** Closed flags belong to the runner parent; every remaining word is an entry. The entry words,
 * or the check the runner words failed and what failed it. */
// governs: B-08bf4e79, B-a3669d30
function invocationEntryWords(words, workspace, adapter = hostPlatformAdapter()) {
  if (words[1] !== '--test') return { check: 'runner_not_node_test', detail: { word: words[1] ?? null } };
  let at = 2;
  for (; at < words.length && words[at].startsWith('--'); at++) {
    const flag = words[at];
    if (/^--test-name-pattern=/.test(flag) || /^--test-reporter=(?:tap|spec|dot)$/.test(flag) || isPositiveIntFlagValue(flag, '--test-concurrency=')) continue;
    if (!flag.startsWith('--test-reporter=') || !ordinaryReporter(flag, workspace, adapter)) return { check: 'runner_flag_unsupported', detail: { flag } };
  }
  return { entries: words.slice(at) };
}

/** Source identity is exact bytes at canonical paths, not caller assertions. */
// governs: B-08bf4e79, B-a3669d30
function sourceIdentities(root, sources, files, adapter = hostPlatformAdapter()) {
  const identities = [];
  for (const [path, source] of sources) {
    const absolute = resolve(root, path);
    if (!sameCanonicalPath(realpathSync(absolute), absolute, adapter) || readFileSync(absolute, 'utf8') !== source) return null;
    identities.push([absolute, source]);
  }
  for (const path of files) if (!sameCanonicalPath(realpathSync(resolve(root, path)), resolve(root, path), adapter)) return null;
  return identities;
}

/**
 * Why a startup command supplies no facts: one check from a closed set, each with the sentence a
 * person reads and the words that failed it. The order is the order the proof checks them.
 */
// governs: B-08bf4e79, B-a3669d30
export const INVOCATION_CHECKS = Object.freeze({
  command_not_literal: 'the command is not plain literal words: it uses shell operators, expansions, globs, unbalanced quotes or a newline',
  environment_not_ordinary: 'the environment sets variables that change how Node or its shell starts',
  executable_not_node: 'the command does not start the Node executable that runs the controller',
  runner_not_node_test: 'the command does not run node --test',
  runner_flag_unsupported: 'the command passes a runner flag other than --test-name-pattern=, --test-reporter= (tap, spec, dot or the shipped reporter), or --test-concurrency=<N>',
  files_not_entries: 'the command passes arguments other than the test files assigned to it',
  source_identity_unproved: 'a test source is not at its canonical path, for example through a link',
  runtime_profile_failed: 'node --test did not start a probe test file in an isolated child with the expected globals and argv',
  unreadable: 'a source, the test configuration or the executable could not be read',
  no_configured_command: 'the test file is assigned to no configured command',
});

/** Unrecognized forms return no facts and leave the configured command untouched. */
// governs: B-08bf4e79, B-a3669d30
export function proveInvocationContext(args) {
  return attemptInvocationContext(args).proof ?? null;
}

/** `{ proof }`, or `{ check, detail }` naming the first failed check from INVOCATION_CHECKS. */
// governs: B-08bf4e79, B-a3669d30, B-e66944f0
export function attemptInvocationContext(options) {
  const { workspace, command, files, sources, configPath, env = process.env } = options;
  const adapter = resolveAdapterOption(options);
  const refused = (check, detail = {}) => ({ check, detail });
  const words = invocationWords(command);
  if (!words?.length) return refused('command_not_literal');
  const variables = startupVariables(env, adapter);
  if (variables.length) return refused('environment_not_ordinary', { variables });
  const { resolved, executable } = executableResolution(words[0], workspace, env, { adapter });
  if (!executable) return refused('executable_not_node', { executable: words[0], resolved });
  try {
    const runner = invocationEntryWords(words, workspace, adapter);
    if (!runner.entries) return refused(runner.check, runner.detail);
    if (digest(runner.entries) !== digest(files)) return refused('files_not_entries');
    const root = realpathSync(workspace);
    const identities = sourceIdentities(root, sources, files, adapter);
    if (!identities) return refused('source_identity_unproved');
    if (!runtimeProfile(executable, env, workspace, adapter)) return refused('runtime_profile_failed');
    const proof = Object.freeze({ profile: 'node-test-process/1' });
    proofs.set(proof, { root, suppliedRoot: resolve(workspace), command, files: [...files], identities, configPath, config: configPath ? readFileSync(configPath, 'utf8') : null, environment: environmentIdentity(env), executable, runtime: process.version, executableBytes: createHash('sha256').update(readFileSync(executable)).digest('hex') });
    return { proof };
  } catch (error) { return refused('unreadable', { message: error.message }); }
}

/** Authenticate against current source, configuration, environment and runtime bytes. */
// governs: B-08bf4e79, B-a3669d30, B-e5cfcea3
export function invocationFacts(proof, sources, entry) {
  const value = proofs.get(proof);
  if (!value || value.runtime !== process.version || value.environment !== environmentIdentity(process.env) || !value.files.includes(entry)) return null;
  try {
    if (!sameCanonicalPath(realpathSync(value.suppliedRoot), value.root)) return null;
    if (createHash('sha256').update(readFileSync(value.executable)).digest('hex') !== value.executableBytes) return null;
    if (value.configPath && readFileSync(value.configPath, 'utf8') !== value.config) return null;
    if (value.identities.length !== sources.size || value.identities.some(([path, source]) => !sameCanonicalPath(realpathSync(path), path) || readFileSync(path, 'utf8') !== source || sources.get(posixRelative(value.root, path)) !== source)) return null;
    return { entry: resolve(value.root, entry), executable: value.executable };
  } catch { return null; }
}

/** Shared cells are explicit: aliases hold these origins, never copies of facts. */
// governs: B-08bf4e79, B-a3669d30
function initialGlobals(facts, origin) {
  if (!facts) return null;
  // governs: B-08bf4e79, B-a3669d30
  const absent = () => origin('primitive', { value: undefined, absentGlobal: true });
  return origin('record', { properties: new Map([['window', absent()], ['document', absent()]]), contextGlobal: true, index: origin('Unknown', { missing: 'unproved ambient property' }) });
}

// governs: B-08bf4e79, B-a3669d30
function initialArgv(facts, origin) {
  // governs: B-08bf4e79, B-a3669d30
  const text = () => origin('primitive', { abstract: true, category: 'text' });
  const executable = origin('primitive', { value: facts?.executable ?? process.execPath });
  const entry = facts ? origin('primitive', { value: facts.entry }) : text();
  return origin('sequence', { elements: [executable, entry], contextArgv: !!facts, ...(facts ? {} : { element: text() }) });
}

// governs: B-08bf4e79, B-a3669d30
function lookupGlobal(globals, origin, name, typeofOnly) {
  if (!globals || !['window', 'document', 'global', 'globalThis'].includes(name)) return null;
  if (globals.invalidated) return origin('Unknown', { missing: 'invalidated invocation globals' });
  if (['global', 'globalThis'].includes(name)) return typeofOnly ? origin('primitive', { value: 'object' }) : globals;
  const value = globals.properties.get(name);
  if (!value || value.absentGlobal) return typeofOnly ? origin('primitive', { value: 'undefined' }) : origin('abrupt');
  if (!typeofOnly) return value;
  return value.kind === 'primitive' && !value.abstract ? origin('primitive', { value: typeof value.value }) : null;
}

// governs: B-08bf4e79, B-a3669d30
function writeGlobal(globals, name, value, uncertain, joinValues) {
  const prior = globals?.properties.get(name);
  if (!['window', 'document'].includes(name) || !prior || prior.absentGlobal) return false;
  globals.properties.set(name, uncertain ? joinValues([prior, value]) : value);
  return true;
}

/** Structural changes cannot be approximated by per-slot joins: lengths, missing
 * properties and aliases must agree on the no-write alternative. Until those
 * states can be joined relationally, refuse the whole uncertain effect.
 */
// governs: B-08bf4e79, B-a3669d30
export function uncertainStructuralMutation(uncertain, operation) {
  return uncertain ? `unproved uncertain shared-state ${operation} effects` : null;
}

// governs: B-08bf4e79, B-a3669d30
function invalidateContext(state, origin) {
  if (state.globals) state.globals.invalidated = true;
  state.argv.elements[1] = origin('Unknown', { missing: 'invalidated invocation argv' });
}

/** Failure invalidates facts; ordinary slot writes join the prior value. Structural
 * mutation must pass uncertainStructuralMutation before modifying a shared cell.
 */
// governs: B-08bf4e79, B-a3669d30
export function registrationContextState(facts, origin) {
  const state = { globals: initialGlobals(facts, origin), argv: initialArgv(facts, origin) };
  // governs: B-08bf4e79, B-a3669d30
  const lookup = (name, typeofOnly = false) => lookupGlobal(state.globals, origin, name, typeofOnly);
  // governs: B-08bf4e79, B-a3669d30
  const write = (name, value, uncertain, joinValues) => writeGlobal(state.globals, name, value, uncertain, joinValues);
  // governs: B-08bf4e79, B-a3669d30
  const invalidate = () => invalidateContext(state, origin);
  return { ...state, lookup, write, invalidate };
}
