// Process designer: Rodney Willis
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { isBuiltin } from 'node:module';
import { escapesRoot, fingerprint, posixRelative } from './core.mjs';
import { resolveAdapterOption } from './platform.mjs';
import { gitProcessEnv } from './refstore.mjs';
import { moduleLoads } from './registration-source.mjs';
import { splitDeclarations } from './declarations.mjs';
import { isRerunExemptMetadataPath } from './metadata-paths.mjs';
import { sourceTokens } from './registration-parser.mjs';
import { importStatements } from './registration-modules.mjs';

/**
 * Directory links include their physical inputs; cycles and outside targets are unknown.
 * `skip` is the snapshot's own exemption predicate over workspace-relative paths, applied to
 * what lies under a link as it is to the rest of the tree. A directory below the link with
 * nothing left in it, empty or emptied by the exclusions, is itself left out (null), as it is
 * outside a link where only files are listed, so a cache folder appearing mid-run is not a change.
 */
// governs: B-a5f20cf6, B-a3a1a8a4, B-e5cfcea3
function linkedInput(workspace, absolute, skip, ancestors = new Set()) {
  const physical = realpathSync(absolute);
  const local = posixRelative(workspace, physical);
  if (escapesRoot(local) || ancestors.has(physical)) throw Error('unsafe linked input: ' + absolute);
  const stat = lstatSync(absolute);
  const target = statSync(physical);
  if (target.isFile()) return fingerprint([stat.mode, target.mode, local, readFileSync(physical).toString('base64')]);
  if (!target.isDirectory()) throw Error('nonregular linked input');
  const next = new Set([...ancestors, physical]);
  const names = readdirSync(physical).sort();
  const kept = names.filter(name => !skip(posixRelative(workspace, join(physical, name))))
    .map(name => [name, linkedInput(workspace, join(physical, name), skip, next)]).filter(([, hash]) => hash !== null);
  if (ancestors.size && !kept.length) return null;
  return fingerprint([stat.mode, target.mode, local, kept]);
}

/** On win32, collapse paths inside NTFS directory junctions down to the junction itself, and include empty/ignored/dangling junctions. */
// governs: B-a5f20cf6, B-e5cfcea3, B-a3a1a8a4
function collapseDirectoryLinks(workspace, rawPaths) {
  const cache = new Map();
  const isLink = (prefix) => {
    let hit = cache.get(prefix);
    if (hit === undefined) {
      try { hit = lstatSync(join(workspace, prefix)).isSymbolicLink(); } catch { hit = false; }
      cache.set(prefix, hit);
    }
    return hit;
  };
  const collapsed = new Set();
  for (const path of rawPaths) {
    const parts = path.split('/');
    let current = path;
    for (let i = 1; i < parts.length; i++) {
      const prefix = parts.slice(0, i).join('/');
      if (isLink(prefix)) { current = prefix; break; }
    }
    collapsed.add(current);
  }
  let frontier = ['.'];
  while (frontier.length) {
    const nextFrontier = [];
    for (const dir of frontier) {
      let entries;
      try { entries = readdirSync(dir === '.' ? workspace : join(workspace, dir), { withFileTypes: true }); }
      catch { continue; }
      for (const entry of entries) {
        if (entry.name === '.git') continue;
        const rel = dir === '.' ? entry.name : `${dir}/${entry.name}`;
        if (entry.isSymbolicLink()) collapsed.add(rel);
        else if (entry.isDirectory()) nextFrontier.push(rel);
      }
    }
    frontier = nextFrontier;
  }
  return [...collapsed].sort();
}

/** Unknown or nonregular inputs disable reuse; hashes never retain input contents. */
// governs: B-a5f20cf6, B-e5cfcea3, B-a3a1a8a4, B-e66944f0
export function testInputSnapshot(workspace, bookkeeping, onProblem = null, options = {}) {
  const adapter = resolveAdapterOption(options);
  const listed = spawnSync('git', ['-C', workspace, 'ls-files', '--cached', '--others', '-z'], { encoding: 'utf8', env: gitProcessEnv(), maxBuffer: 64 * 1024 * 1024 });
  if (listed.status !== 0) { onProblem?.('input inventory unavailable: ' + (listed.error?.message ?? listed.stderr)); return null; }
  const files = Object.create(null);
  let current = null;
  try {
    const root = realpathSync(workspace);
    const entries = [];
    const links = [];
    const rawPaths = [...new Set(listed.stdout.split('\0').filter(Boolean))];
    const inputPaths = adapter.kind === 'win32' ? collapseDirectoryLinks(workspace, rawPaths) : rawPaths.sort();
    for (const path of inputPaths) {
      current = path;
      const exemptOwn = bookkeeping(path);
      let stat;
      let physical;
      try { stat = lstatSync(join(workspace, path)); physical = realpathSync(join(workspace, path)); }
      catch (error) { if (exemptOwn) continue; throw error; } // an exempt path that cannot be read is not an input
      const local = posixRelative(root, physical);
      if (escapesRoot(local)) { if (exemptOwn) continue; throw Error('external input: ' + path); }
      const directoryLink = stat.isSymbolicLink() && statSync(physical).isDirectory();
      // Links are found among exempt paths too: a link a pattern names still reaches its files by its path.
      if (directoryLink && local) links.push({ path, local: local.normalize('NFC') });
      if (!exemptOwn) entries.push({ path, stat, physical, local, directoryLink });
    }
    // A file is named by its own path and by the path through any chain of directory links that
    // reaches it, so an exemption may use any of them; the exemption predicate sees them all.
    // A chain follows each link at most once, so a link that points above itself ends the chain
    // instead of extending it forever; a layout with an absurd number of chains is unknown input.
    const aliases = path => {
      const own = path.normalize('NFC');
      const found = new Set([own]);
      for (let frontier = [{ known: own, used: [] }]; frontier.length;) {
        const next = [];
        for (const { known, used } of frontier) {
          for (const link of links) {
            if (used.includes(link) || (known !== link.local && !known.startsWith(link.local + '/'))) continue;
            const alias = link.path + known.slice(link.local.length);
            if (found.has(alias)) continue;
            if (found.size >= 1000) throw Error('too many directory-link paths reach ' + path);
            found.add(alias);
            next.push({ known: alias, used: [...used, link] });
          }
        }
        frontier = next;
      }
      found.delete(own);
      return [...found];
    };
    const exempt = path => bookkeeping(path) || aliases(path).some(bookkeeping);
    for (const entry of entries) {
      current = entry.path;
      if (aliases(entry.path).some(bookkeeping)) continue;
      if (entry.directoryLink) {
        files[entry.path] = linkedInput(root, join(workspace, entry.path), exempt);
        continue;
      }
      if (!statSync(entry.physical).isFile()) throw Error('nonregular input: ' + entry.path);
      files[entry.path] = fingerprint([entry.stat.mode, statSync(entry.physical).mode, entry.local, readFileSync(entry.physical).toString('base64')]);
    }
    return { environment: fingerprint({ env: stableRerunEnv(process.env), runtime: process.version, executable: realpathSync(process.execPath), workspace: realpathSync(workspace) }), files,
      ...environmentVariableDigests(workspace, process.env) };
  } catch (error) { onProblem?.(error.message, current); return null; } // Unknown inputs cannot supply reuse proof.
}

/**
 * Closed-set ASCII case-insensitive prefix for volatile IDE/agent session tokens
 * excluded from `--rerun-failed` environment snapshots (`B-a3a1a8a4`, `B-7cd683c7`, `B-a5f20cf6`).
 * Every other variable (`PATH`, `NODE_*`, `GDD_*`, `TZ`, `LC_*`, and all unrecognized keys) stays hashed.
 */
// governs: B-a3a1a8a4, B-7cd683c7, B-a5f20cf6
const VOLATILE_RERUN_ENV_PREFIX = /^ANTIGRAVITY_/i;

/** Return an environment copy omitting only keys matching `VOLATILE_RERUN_ENV_PREFIX`. */
// governs: B-a3a1a8a4, B-7cd683c7, B-a5f20cf6
function stableRerunEnv(env) {
  const kept = Object.create(null);
  for (const name of Object.keys(env)) {
    if (!VOLATILE_RERUN_ENV_PREFIX.test(name)) kept[name] = env[name];
  }
  return kept;
}

/**
 * One digest per environment variable, keyed by name, so a later snapshot can say which variable
 * changed. Each is an HMAC-SHA-256 of the name and value under this checkout's own key, which never
 * enters a record, so a record does not let anyone guess a short value; `variables_key` identifies
 * the key without revealing it. Without a key nothing is digested and no variable can be named.
 */
// governs: B-a3a1a8a4, B-7cd683c7, B-a5f20cf6
function environmentVariableDigests(workspace, env) {
  const key = variableDigestKey(workspace);
  if (!key) return {};
  const filtered = stableRerunEnv(env);
  return { variables: Object.fromEntries(Object.keys(filtered).sort().map(name => [name, createHmac('sha256', key.bytes).update(JSON.stringify([name, filtered[name]])).digest('hex')])),
    variables_key: key.id };
}

/**
 * The key, 32 random bytes as hex in `git rev-parse --git-path gdd/test-input-key`, which git never
 * lists and no commit carries, created on first use by linking a finished file into place so two
 * runs never read a half-written key. null outside git or when the key cannot be read or written.
 */
// governs: B-a3a1a8a4
function variableDigestKey(workspace) {
  const found = spawnSync('git', ['-C', workspace, 'rev-parse', '--path-format=absolute', '--git-path', 'gdd/test-input-key'], { encoding: 'utf8', env: gitProcessEnv() });
  const file = found.status === 0 ? found.stdout.trim() : '';
  if (!file) return null;
  const read = () => {
    try { const text = readFileSync(file, 'utf8'); return /^[0-9a-f]{64}$/.test(text) ? text : null; }
    catch (error) { if (error.code === 'ENOENT') return undefined; return null; }
  };
  let text = read();
  if (text === undefined) {
    const draft = file + '.' + process.pid + '.' + randomBytes(6).toString('hex');
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(draft, randomBytes(32).toString('hex'), { mode: 0o600 });
      try { linkSync(draft, file); } catch (error) { if (error.code !== 'EEXIST') return null; }
    } catch { return null; } finally { rmSync(draft, { force: true }); }
    text = read();
  }
  return text ? { bytes: Buffer.from(text, 'hex'), id: createHash('sha256').update('gdd test-input key ' + text).digest('hex') } : null;
}

/**
 * Whether two snapshots describe the same inputs, and if not, what differs. Sameness is
 * `environment` and `files` alone, so a snapshot recorded before per-variable digests existed
 * compares exactly as it always did; `variables` only names what changed. Files come first.
 */
// governs: B-a3a1a8a4
export function compareTestInputs(previous, current) {
  const changed = changedTestInputs(previous, current).sort();
  if (changed.length) return { reason: 'inputs_changed', changed_total: changed.length, changed_inputs: changed.slice(0, 20) };
  if (previous.environment !== current.environment) {
    const comparable = previous.variables_key && previous.variables_key === current.variables_key;
    return { reason: 'environment_changed', changed_variables: comparable ? changedVariables(previous.variables, current.variables) : [] };
  }
  return { reason: 'same' };
}

/** Names whose digest differs, appeared or disappeared, between digests taken under the same key. */
// governs: B-a3a1a8a4
function changedVariables(previous, current) {
  if (!previous || !current) return [];
  return [...new Set([...Object.keys(previous), ...Object.keys(current)])].filter(name => previous[name] !== current[name]).sort();
}

/** Preserve runtime hierarchy when a retained invocation joins a new run. */
// governs: B-a5f20cf6
export function reuseInvocation(source, invocation_id, run_id) {
  const ids = new Map(source.instances.map(item => [item.instance_id, `${invocation_id}:${item.ordinal}`]));
  return { ...source, invocation_id, reused_from: { run_id, invocation_id: source.invocation_id },
    instances: source.instances.map(item => ({ ...item, instance_id: ids.get(item.instance_id), parent_id: ids.get(item.parent_id) ?? null })) };
}

/** Unrecognized loads and non-test built-ins have unknown cross-file effects. */
// governs: B-a5f20cf6, B-e5cfcea3
function localTestLoads(workspace, path, native = false) {
  const loads = moduleLoads(readFileSync(join(workspace, path), 'utf8'), path);
  if (!loads) return null;
  const local = [];
  for (const specifier of loads) {
    if (native && specifier === 'vitest') continue;
    if (['node:test', 'test', 'node:assert', 'assert', 'node:assert/strict', 'assert/strict'].includes(specifier)) continue;
    if (isBuiltin(specifier) || !/^\.\.?\//.test(specifier)) return null;
    const dependency = posixRelative(realpathSync(workspace), realpathSync(resolve(workspace, dirname(path), specifier)));
    if (escapesRoot(dependency)) return null;
    local.push(dependency);
  }
  return local;
}

/** Only closed local Node imports can isolate changes to another test file. */
// governs: B-a5f20cf6
export function testDependencies(workspace, files, native = false) {
  const pending = [...files];
  const visited = new Set();
  try {
    while (pending.length) {
      const path = pending.pop();
      if (visited.has(path)) continue;
      visited.add(path);
      const loads = localTestLoads(workspace, path, native);
      if (!loads) return null;
      pending.push(...loads);
    }
    return visited;
  } catch { return null; }
}

/** Native/unknown impact reruns the complete invocation; shared inputs affect all. */
// governs: B-a5f20cf6
export function unaffectedInvocation(workspace, previous, inputs, invocation, { targeted, testFiles }) {
  if (!inputs || !previous.inputs || previous.dirty || invocation.verdict !== 'pass') return false;
  if (inputs.environment !== previous.inputs.environment) return false;
  const changed = changedTestInputs(previous.inputs, inputs);
  if (!changed.length) return true;
  if (!targeted || changed.some(path => !testFiles.includes(path))) return false;
  const dependencies = testDependencies(workspace, invocation.files);
  return dependencies !== null && changed.every(path => !dependencies.has(path));
}

// governs: B-a5f20cf6
export function changedTestInputs(previous, current) {
  return [...new Set([...Object.keys(current.files), ...Object.keys(previous.files)])].filter(path => current.files[path] !== previous.files[path]);
}

/** A snapshot that cannot be retaken names the inputs that are gone and the one it could not read. */
// governs: B-23f6b36f
export function unreadableTestInputs(workspace, previous, problem) {
  const gone = Object.keys(previous.files).filter(path => {
    try { lstatSync(join(workspace, path)); return false; } catch { return true; }
  });
  return [...new Set([...gone, ...(problem?.path ? [problem.path] : [])])].sort();
}

/** Find the matching closing parenthesis index, or -1 if unbalanced. */
// governs: B-a5f20cf6
function matchingParenIndex(tokens, openIndex) {
  if (tokens[openIndex]?.value !== '(') return -1;
  let depth = 1;
  for (let i = openIndex + 1; i < tokens.length; i += 1) {
    if (tokens[i].type !== 'punct') continue;
    if (tokens[i].value === '(') depth += 1;
    else if (tokens[i].value === ')' && --depth === 0) return i;
  }
  return -1;
}

/** Match `new URL('literal-rel', import.meta.url)[.href|.toString()]` inside `import(...)`. */
// governs: B-a5f20cf6
function constantImportUrlSpecifier(inner) {
  if (inner.length < 11) return null;
  const base = inner[0]?.value === 'new' && inner[1]?.value === 'URL' && inner[2]?.value === '('
    && inner[3]?.type === 'string' && inner[4]?.value === ','
    && inner[5]?.value === 'import' && inner[6]?.value === '.' && inner[7]?.value === 'meta'
    && inner[8]?.value === '.' && inner[9]?.value === 'url' && inner[10]?.value === ')';
  if (!base) return null;
  if (inner.length === 11) return inner[3].value;
  if (inner.length === 13 && inner[11]?.value === '.' && inner[12]?.value === 'href') return inner[3].value;
  if (inner.length === 15 && inner[11]?.value === '.' && inner[12]?.value === 'toString' && inner[13]?.value === '(' && inner[14]?.value === ')') return inner[3].value;
  return null;
}

/** Match `createRequire(<expr>).resolve('<literal-ending-in-/package.json>')` where `require` is never invoked. */
// governs: B-a5f20cf6
function isCreateRequirePackageJsonResolve(tokens, callTokenIndex) {
  const close = matchingParenIndex(tokens, callTokenIndex + 1);
  if (close < 0) return false;
  return tokens[close + 1]?.value === '.' && tokens[close + 2]?.type === 'id' && tokens[close + 2]?.value === 'resolve'
    && tokens[close + 3]?.value === '(' && tokens[close + 4]?.type === 'string'
    && tokens[close + 4].value.endsWith('/package.json') && tokens[close + 5]?.value === ')';
}

/** Inspect tokenized non-import source for dynamic import/require/createRequire forms. */
// governs: B-a5f20cf6
function scanTokensForDynamicLoads(tokens, { createRequireLocals, moduleNamespaces, getBuiltinModuleLocals }, result) {
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.type === 'template') {
      for (const part of token.parts ?? []) {
        if (part.tokens?.length) scanTokensForDynamicLoads(part.tokens, { createRequireLocals, moduleNamespaces, getBuiltinModuleLocals }, result);
      }
      continue;
    }
    if (token.type !== 'id') continue;
    const prev = tokens[i - 1]?.value;
    const isMember = prev === '.' || prev === '?.';
    const isObjKey = (prev === '{' || prev === ',') && tokens[i + 1]?.value === ':';
    if (token.value === 'import') {
      if (isMember || isObjKey || tokens[i + 1]?.value === '.') continue;
      if (tokens[i + 1]?.value !== '(') continue;
      const close = matchingParenIndex(tokens, i + 1);
      if (close < 0) { result.hasUnisolatedDynamicLoader = true; continue; }
      const inner = tokens.slice(i + 2, close);
      if (inner.length === 1 && inner[0].type === 'string') {
        const spec = inner[0].value;
        if (spec === 'node:module' || spec === 'module') result.hasUnisolatedDynamicLoader = true;
        result.specifiers.push(spec);
        continue;
      }
      if (inner[0]?.type === 'string' && /^data:(?:text|application)\/javascript[,;]/i.test(inner[0].value)
        && (inner.length === 1 || inner[1]?.value === '+')) {
        continue;
      }
      const urlSpec = constantImportUrlSpecifier(inner);
      if (urlSpec !== null) {
        if (urlSpec === 'node:module' || urlSpec === 'module') result.hasUnisolatedDynamicLoader = true;
        result.specifiers.push(urlSpec);
        continue;
      }
      result.hasUnisolatedDynamicLoader = true;
      continue;
    }
    if (token.value === 'require') {
      if (isMember || isObjKey || ['const', 'let', 'var', 'function', 'class'].includes(prev)) continue;
      if (tokens[i + 1]?.value === '(') {
        if (tokens[i + 2]?.type === 'string' && tokens[i + 3]?.value === ')') {
          const spec = tokens[i + 2].value;
          if (spec === 'node:module' || spec === 'module') result.hasUnisolatedDynamicLoader = true;
          result.specifiers.push(spec);
        } else result.hasUnisolatedDynamicLoader = true;
      } else {
        result.hasUnisolatedDynamicLoader = true;
      }
      continue;
    }
    if (!isMember && !isObjKey && createRequireLocals.has(token.value)) {
      if (tokens[i + 1]?.value !== '(' || !isCreateRequirePackageJsonResolve(tokens, i)) {
        result.hasUnisolatedDynamicLoader = true;
      }
      continue;
    }
    if (!isMember && !isObjKey && moduleNamespaces.has(token.value)) {
      const sep = tokens[i + 1]?.value;
      const member = tokens[i + 2]?.value;
      if ((sep === '.' || sep === '?.') && member === 'createRequire') {
        if (tokens[i + 3]?.value !== '(' || !isCreateRequirePackageJsonResolve(tokens, i + 2)) {
          result.hasUnisolatedDynamicLoader = true;
        }
      } else if ((sep === '.' || sep === '?.') && member === 'isBuiltin' && tokens[i + 3]?.value === '(') {
        // Pure static builtin predicate; does not load modules.
      } else {
        result.hasUnisolatedDynamicLoader = true;
      }
      continue;
    }
    if (token.value === 'getBuiltinModule' || (!isMember && !isObjKey && getBuiltinModuleLocals.has(token.value))) {
      const safeMemberCall = isMember
        && token.value === 'getBuiltinModule'
        && tokens[i + 1]?.value === '('
        && tokens[i + 2]?.type === 'string'
        && tokens[i + 3]?.value === ')'
        && !['module', 'node:module'].includes(tokens[i + 2].value);
      if (!safeMemberCall) result.hasUnisolatedDynamicLoader = true;
    }
  }
}

/**
 * Scan one workspace JS/TS module for static and provably-constant dynamic module
 * dependencies without rejecting harmless eval/Function fixture strings.
 */
// governs: B-a5f20cf6, B-e5cfcea3
export function scanModuleSpecifiersForIsolation(workspace, filePath) {
  if (!/\.(?:[cm]?[jt]s)$/.test(filePath)) {
    return { ok: false, reason: `unsupported module extension for isolation scan: ${filePath}` };
  }
  const root = realpathSync(workspace);
  let text;
  try {
    text = readFileSync(join(root, filePath), 'utf8');
  } catch (error) {
    return { ok: false, reason: `unreadable module ${filePath}: ${error.message}` };
  }
  const split = splitDeclarations(text, filePath);
  if (!split.ok) return { ok: false, reason: `syntax error in ${filePath}: ${split.reason}` };
  const specifiers = [];
  const createRequireLocals = new Set();
  const moduleNamespaces = new Set();
  const getBuiltinModuleLocals = new Set();
  let unisolatedModuleImport = false;
  for (const decl of split.declarations.flatMap(importStatements)) {
    if (!['import', 'reexport'].includes(decl.kind)) continue;
    if (!decl.binds_complete || decl.name.endsWith(' ?')) {
      return { ok: false, reason: `incomplete static import/reexport in ${filePath}` };
    }
    const spec = decl.name.replace(/^(?:import|reexport) /, '');
    specifiers.push(spec);
    if (spec === 'node:module' || spec === 'module') {
      if (decl.kind === 'reexport') {
        unisolatedModuleImport = true;
      } else if (decl.kind === 'import') {
        for (const entry of decl.entries ?? []) {
          if (entry.imported === 'createRequire') createRequireLocals.add(entry.local);
          else if (entry.imported === '*' || entry.imported === 'default') moduleNamespaces.add(entry.local);
          else if (!['isBuiltin', 'syncBuiltinESMExports'].includes(entry.imported)) unisolatedModuleImport = true;
        }
      }
    } else if (spec === 'node:process' || spec === 'process') {
      if (decl.kind === 'reexport') {
        unisolatedModuleImport = true;
      } else if (decl.kind === 'import') {
        for (const entry of decl.entries ?? []) {
          if (entry.imported === 'getBuiltinModule') getBuiltinModuleLocals.add(entry.local);
        }
      }
    }
  }
  const dynamic = { specifiers, hasUnisolatedDynamicLoader: unisolatedModuleImport };
  try {
    for (const decl of split.declarations) {
      if (['import', 'reexport'].includes(decl.kind)) continue;
      const tokens = sourceTokens(decl.analysisText ?? decl.text);
      scanTokensForDynamicLoads(tokens, { createRequireLocals, moduleNamespaces, getBuiltinModuleLocals }, dynamic);
    }
  } catch (error) {
    return { ok: false, reason: `tokenization failed in ${filePath}: ${error.message}` };
  }
  const localDeps = [];
  for (const spec of dynamic.specifiers) {
    if (isBuiltin(spec) || /^data:(?:text|application)\/javascript[,;]/i.test(spec)) continue;
    if (!/^\.\.?\//.test(spec)) {
      return { ok: false, reason: `unresolvable non-relative module specifier ${JSON.stringify(spec)} in ${filePath}` };
    }
    let resolved;
    try {
      resolved = realpathSync(resolve(root, dirname(filePath), spec));
    } catch {
      return { ok: false, reason: `unreadable relative dependency ${JSON.stringify(spec)} in ${filePath}` };
    }
    const local = posixRelative(root, resolved);
    if (!local || escapesRoot(local)) {
      return { ok: false, reason: `escaping dependency ${JSON.stringify(spec)} in ${filePath}` };
    }
    localDeps.push(local);
  }
  return { ok: true, localDeps: [...new Set(localDeps)], hasUnisolatedDynamicLoader: dynamic.hasUnisolatedDynamicLoader };
}

/**
 * Walk every configured test file across all groups for Condition C2 isolation:
 * zero untouched test files may statically or transitively import any edited file in `delta`,
 * transitive production modules must have valid syntax and zero unisolated dynamic loaders, and
 * untouched test files with unisolated dynamic loaders promote to whole-file re-execution.
 */
// governs: B-a5f20cf6
function scanCrossGroupIsolation(workspace, allTestFiles, delta) {
  const allTestSet = new Set(allTestFiles);
  const deltaSet = new Set(delta);
  const cache = new Map();
  const scanCached = (path) => {
    if (!cache.has(path)) cache.set(path, scanModuleSpecifiersForIsolation(workspace, path));
    return cache.get(path);
  };
  for (const edited of delta) {
    const editedScan = scanCached(edited);
    if (!editedScan.ok) return { ok: false, reason: 'unprovable_isolation', detail: editedScan.reason, blocking_files: [edited] };
    const pending = [...editedScan.localDeps];
    const visited = new Set([edited]);
    while (pending.length) {
      const dep = pending.pop();
      if (visited.has(dep)) continue;
      visited.add(dep);
      const depScan = scanCached(dep);
      if (!depScan.ok) return { ok: false, reason: 'unprovable_isolation', detail: depScan.reason, blocking_files: [edited] };
      pending.push(...depScan.localDeps);
    }
  }
  const promotedDynamicFiles = new Set();
  for (const testFile of allTestFiles) {
    if (deltaSet.has(testFile)) continue;
    const rootScan = scanCached(testFile);
    if (!rootScan.ok) return { ok: false, reason: 'unprovable_isolation', detail: rootScan.reason, blocking_files: [testFile] };
    let hitsDynamicTest = rootScan.hasUnisolatedDynamicLoader;
    const pending = [...rootScan.localDeps];
    const visited = new Set([testFile]);
    while (pending.length) {
      const dep = pending.pop();
      if (deltaSet.has(dep)) {
        return { ok: false, reason: 'unprovable_isolation', detail: `${testFile} transitively imports edited test file ${dep}`, blocking_files: [testFile, dep] };
      }
      if (visited.has(dep)) continue;
      visited.add(dep);
      const depScan = scanCached(dep);
      if (!depScan.ok) return { ok: false, reason: 'unprovable_isolation', detail: depScan.reason, blocking_files: [testFile] };
      if (depScan.hasUnisolatedDynamicLoader) {
        if (allTestSet.has(dep)) hitsDynamicTest = true;
        else {
          return { ok: false, reason: 'unprovable_isolation', detail: `${testFile} imports module ${dep} with an unisolated dynamic loader`, blocking_files: [testFile, dep] };
        }
      }
      pending.push(...depScan.localDeps);
    }
    if (hitsDynamicTest) promotedDynamicFiles.add(testFile);
  }
  return { ok: true, promotedDynamicFiles };
}

/**
 * Read every tree/blob mode under `.gdd` at `commit` via `git ls-tree -z -r -t`.
 * Returns `null` when `commit` is missing or unreadable so callers fail closed.
 */
// governs: B-7cd683c7, B-a5f20cf6, B-fb64c266, B-8d4fc5be
export function readCommitGddTreeModes(workspace, commit) {
  if (typeof commit !== 'string' || !/^[0-9a-f]{40,64}$/.test(commit)) return null;
  const listed = spawnSync('git', ['-C', workspace, 'ls-tree', '-z', '-r', '-t', commit, '--', '.gdd'], {
    encoding: 'utf8',
    env: gitProcessEnv(),
    maxBuffer: 64 * 1024 * 1024,
  });
  if (listed.status !== 0) return null;
  const modes = new Map();
  for (const record of listed.stdout.split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    if (tab < 0) return null;
    const meta = record.slice(0, tab).split(' ');
    const entryPath = record.slice(tab + 1);
    if (meta.length < 2) return null;
    modes.set(entryPath, { mode: meta[0], type: meta[1] });
  }
  return modes;
}

/**
 * Verify `path` in a committed `.gdd` tree map has only `040000` `tree` prefixes
 * and either is absent or is a regular non-symlink `blob` (`100644` / `100755`).
 */
// governs: B-7cd683c7, B-a5f20cf6, B-fb64c266, B-8d4fc5be
export function isCommitMetadataPathSafe(modes, path) {
  if (!modes || !isRerunExemptMetadataPath(path)) return false;
  const parts = path.split('/');
  for (let i = 1; i < parts.length; i += 1) {
    const prefix = parts.slice(0, i).join('/');
    const entry = modes.get(prefix);
    if (entry !== undefined) {
      if (entry.mode !== '040000' || entry.type !== 'tree') return false;
    } else if (modes.has(path)) {
      return false;
    }
  }
  const leaf = modes.get(path);
  if (leaf === undefined) return true;
  return leaf.type === 'blob' && (leaf.mode === '100644' || leaf.mode === '100755');
}

/**
 * Verify a changed path is a safe, regular, non-symlink controller-owned metadata record
 * at the live working tree (walking every directory prefix from `.gdd` down to the leaf via `lstatSync`)
 * and, when `previousCommit` is supplied, also in `previousCommit`'s Git tree.
 */
// governs: B-7cd683c7, B-a5f20cf6, B-fb64c266
export function isSafeMetadataRerunDelta(workspace, path, { previousCommit = null, commitModesCache = null } = {}) {
  if (!isRerunExemptMetadataPath(path)) return false;
  const parts = path.split('/');
  for (let i = 1; i < parts.length; i += 1) {
    const prefix = parts.slice(0, i).join('/');
    let stat;
    try {
      stat = lstatSync(join(workspace, prefix));
    } catch (error) {
      if (error?.code === 'ENOENT') {
        try {
          lstatSync(join(workspace, path));
          return false;
        } catch (leafError) {
          if (leafError?.code !== 'ENOENT') return false;
          break;
        }
      }
      return false;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
  }
  try {
    const leaf = lstatSync(join(workspace, path));
    if (leaf.isSymbolicLink() || !leaf.isFile()) return false;
  } catch (error) {
    if (error?.code !== 'ENOENT') return false;
  }
  if (previousCommit !== null && previousCommit !== undefined) {
    let modes = commitModesCache?.get(previousCommit);
    if (modes === undefined) {
      modes = readCommitGddTreeModes(workspace, previousCommit);
      commitModesCache?.set(previousCommit, modes);
    }
    return isCommitMetadataPathSafe(modes, path);
  }
  return true;
}

/**
 * Closed three-way `narrowing_basis` classifier for `release verify --rerun-failed` and `test all --rerun-failed`:
 * `unchanged-inputs` -> `closed-local-imports` -> `test-file-only`, failing closed
 * with `test_rerun_stale` on environment changes, non-test edits (exempting verified
 * non-symlink controller-owned metadata only when `allowTestFileOnly === true`),
 * Condition C1/C2 violations, or unparseable source.
 */
// governs: B-a5f20cf6, B-7cd683c7, B-fb64c266, B-4a48f0b2
export function classifyNodeRerunInputs(workspace, { previous, inputs, allTestFiles, failingFiles, allowTestFileOnly = false }) {
  if (!previous) return { ok: false, reason: 'no_previous_run' };
  if (!inputs) return { ok: false, reason: 'inputs_unavailable' };
  if (!previous.inputs) return { ok: false, reason: 'no_input_snapshot', log: `.gdd/test-runs/${previous.id}.log` };
  if (previous.dirty) return { ok: false, reason: 'observation_incomplete' };
  if (inputs.environment !== previous.inputs.environment) {
    const compared = compareTestInputs(previous.inputs, inputs);
    return { ok: false, reason: 'environment_changed', ...(compared.changed_variables ? { changed_variables: compared.changed_variables } : {}) };
  }
  const delta = changedTestInputs(previous.inputs, inputs).sort();
  if (!delta.length) {
    return { ok: true, narrowing_basis: 'unchanged-inputs', delta: [], ...(allowTestFileOnly ? { metadata_exempted: [] } : {}), affectedFiles: new Set(), promotedDynamicFiles: new Set() };
  }
  const allTestSet = new Set(allTestFiles);
  const commitModesCache = allowTestFileOnly ? new Map() : null;
  const exemptMetadata = [];
  const effectiveDelta = [];
  for (const path of delta) {
    if (allowTestFileOnly && !allTestSet.has(path)
      && isSafeMetadataRerunDelta(workspace, path, { previousCommit: previous.commit ?? null, commitModesCache })) {
      exemptMetadata.push(path);
    } else {
      effectiveDelta.push(path);
    }
  }
  const nonTest = effectiveDelta.filter(path => !allTestSet.has(path));
  if (nonTest.length) {
    return { ok: false, reason: 'inputs_changed', changed_total: delta.length, changed_inputs: delta.slice(0, 20), non_test_inputs: nonTest.slice(0, 20) };
  }
  if (!effectiveDelta.length) {
    return { ok: true, narrowing_basis: 'unchanged-inputs', delta: [], metadata_exempted: exemptMetadata, affectedFiles: new Set(), promotedDynamicFiles: new Set() };
  }
  const depsByFile = new Map();
  let closedLocal = true;
  for (const file of allTestFiles) {
    const deps = testDependencies(workspace, [file]);
    if (!deps) { closedLocal = false; break; }
    depsByFile.set(file, deps);
  }
  if (closedLocal) {
    const affectedFiles = new Set(allTestFiles.filter(file => effectiveDelta.some(edited => depsByFile.get(file).has(edited))));
    return { ok: true, narrowing_basis: 'closed-local-imports', delta: effectiveDelta, ...(allowTestFileOnly ? { metadata_exempted: exemptMetadata } : {}), affectedFiles, promotedDynamicFiles: new Set() };
  }
  if (!allowTestFileOnly) {
    return { ok: false, reason: 'unprovable_isolation', detail: 'test-file-only narrowing is only permitted on release verify --rerun-failed' };
  }
  const nonFailingEdits = effectiveDelta.filter(path => !failingFiles.has(path));
  if (nonFailingEdits.length) {
    return { ok: false, reason: 'unprovable_isolation', detail: 'edited test file did not fail in parent run: ' + nonFailingEdits.join(', '), blocking_files: nonFailingEdits };
  }
  const isolation = scanCrossGroupIsolation(workspace, allTestFiles, effectiveDelta);
  if (!isolation.ok) return isolation;
  return { ok: true, narrowing_basis: 'test-file-only', delta: effectiveDelta, metadata_exempted: exemptMetadata, affectedFiles: new Set([...effectiveDelta, ...isolation.promotedDynamicFiles]), promotedDynamicFiles: isolation.promotedDynamicFiles };
}
