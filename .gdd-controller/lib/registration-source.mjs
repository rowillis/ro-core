// Process designer: Rodney Willis
import { isBuiltin } from 'node:module';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { escapesRoot, posixRelative } from './core.mjs';
import { splitDeclarations, lex } from './declarations.mjs';
import { isTestCaseDeclaration } from './anchors.mjs';
import { registrationLoadSource } from './registration-deferred.mjs';
import { exposesConstructorEvaluator, exposesModuleLoader } from './registration-capabilities.mjs';
import { TEST_RUNNER_IMPORTS, TEST_RUNNER_SPECIFIERS, registrationLexicalBindings, importStatements } from './registration-modules.mjs';
/** Closed load forms reuse splitter identities and lexer positions, never names of helpers. */
// governs: B-08bf4e79
export function moduleLoads(text, path, testSource = false, registrationSites) {
  const split = splitDeclarations(text, path);
  if (!split.ok) return null;
  // Deferred registration bodies are masked whenever the caller supplies the registration sites that identify them;
  // a caller with none (the rerun dependency walk) reads the whole source, as it did before.
  const scanned = lex(testSource || registrationSites ? registrationLoadSource(text, split.declarations, registrationSites) : text);
  if (!scanned.ok) return null;
  if (scanned.idents.some(token => ['eval', 'Function'].includes(token.name))) return null;
  const hooks = ['after', 'before', 'afterEach', 'beforeEach'];
  const declarations = split.declarations.flatMap(importStatements);
  const loads = staticModuleLoads(declarations, testSource, hooks, unreferencedImport(text, declarations));
  if (!loads) return null;
  const tokens = [...scanned.idents.map(token => ({ ...token, value: token.name })),
    ...scanned.puncts.map(token => ({ ...token, value: token.char })),
    ...scanned.strings.map(token => ({ ...token, literal: true }))].sort((a, b) => a.pos - b.pos);
  if (exposesConstructorEvaluator(tokens, declarations)) return null;
  if (exposesModuleLoader(declarations, tokens, text)) return null;
  for (let index = 0; index < tokens.length; index += 1) {
    if (!['require', 'import'].includes(tokens[index].name) || tokens[index + 1]?.value !== '(') continue;
    if (!tokens[index + 2]?.literal || tokens[index + 3]?.value !== ')') return null;
    // The repository fixture lifecycle reads a single hook from an awaited
    // literal import. This exact destructuring form cannot expose a runner.
    const before = tokens.slice(Math.max(0, index - 6), index).map(token => token.value);
    if (tokens[index].name === 'import' && ['node:test', 'test'].includes(tokens[index + 2].value)
      && before.length === 6 && before[0] === 'const' && before[1] === '{'
      && hooks.includes(before[2]) && before.slice(3).join(' ') === '} = await') continue;
    if (['module', 'process', 'vm'].includes(tokens[index + 2].value.replace(/^node:/, ''))) return null;
    loads.push(tokens[index + 2].value);
  }
  return loads;
}

// governs: B-08bf4e79
function staticModuleLoads(declarations, testSource, hooks, unreferenced) {
  const clauses = declarations.filter(decl => ['import', 'reexport'].includes(decl.kind));
  if (clauses.some(decl => !decl.binds_complete)) return null;
  return clauses.filter(decl => !(TEST_RUNNER_IMPORTS.includes(decl.name)
    && decl.entries?.length && (testSource || decl.entries.every(entry => hooks.includes(entry.imported)) || unreferenced(decl))))
    .map(decl => decl.name.replace(/^(import|reexport) /, ''));
}

/**
 * A helper's runner import is inert when no identifier token anywhere else in
 * the module spells one of its local names. Strings and comments are not
 * tokens; any other spelling, including a property key or a shadowing local,
 * keeps the import a runner load.
 */
// governs: B-08bf4e79
function unreferencedImport(text, declarations) {
  const scanned = lex(text);
  const lines = [0];
  for (const line of text.split('\n')) lines.push(lines.at(-1) + line.length + 1);
  return decl => {
    if (!scanned.ok) return false;
    const start = lines[decl.start_line - 1] + (decl.start_offset ?? 0), end = start + (decl.analysisText ?? decl.text).length;
    const locals = new Set(decl.entries.map(entry => entry.local));
    return !scanned.idents.some(token => locals.has(token.name) && (token.pos < start || token.pos >= end));
  };
}

/** Resolve only built-ins and explicit local source files within the workspace. */
// governs: B-08bf4e79, B-e5cfcea3
function ordinaryModuleLoads(root, load, sources, registrationSites) {
  if (TEST_RUNNER_SPECIFIERS.includes(load.specifier)) return null;
  if (isBuiltin(load.specifier)) return [];
  if (!/^\.\.?\//.test(load.specifier) || !/\.(?:[cm]?[jt]s|[jt]sx)$/.test(load.specifier)) return null;
  let absolute;
  try { absolute = realpathSync(resolve(root, dirname(load.path), load.specifier)); }
  catch { return null; }
  const local = posixRelative(root, absolute);
  if (escapesRoot(local)) return null;
  if (!sources.has(local)) {
    try { sources.set(local, moduleLoads(readFileSync(absolute, 'utf8'), local, false, registrationSites)); }
    catch { sources.set(local, null); }
  }
  const loads = sources.get(local);
  return loads?.map(specifier => ({ path: local, specifier })) ?? null;
}

/** Accept built-ins other than node:test, or local source graphs containing only closed loads.
 * Unknown packages, paths, source forms and loads retain unresolved identity. Cycles are
 * visited once per root; only a complete root traversal is cached as ordinary.
 */
// governs: B-08bf4e79
export function ordinaryModuleIdentity(workspace, registrationSites) {
  const root = realpathSync(workspace);
  const sources = new Map();
  const identities = new Map();
  return (path, specifier) => {
    const key = `${path}\t${specifier}`;
    if (identities.has(key)) return identities.get(key);
    const pending = [{ path, specifier }];
    const visited = new Set();
    while (pending.length) {
      const load = pending.pop();
      const identity = `${load.path}\t${load.specifier}`;
      if (visited.has(identity)) continue;
      visited.add(identity);
      const loads = ordinaryModuleLoads(root, load, sources, registrationSites);
      if (!loads) return false;
      pending.push(...loads);
    }
    identities.set(key, true);
    return true;
  };
}

/** The closed scanner grammar must account for executable references before filtering declarations. */
// governs: B-08bf4e79, B-f73707b0
export function unsupportedRegistrationSource(decl, names, ordinaryModule, registrationSites) {
  const statements = importStatements(decl);
  if (statements[0] !== decl) return statements.some(statement => unsupportedRegistrationSource(statement, names, ordinaryModule, registrationSites));
  const text = decl.analysisText ?? decl.text;
  const scanned = lex(text);
  const family = ['test', 'it', 'describe', 'suite'];
  if (decl.kind === 'import') {
    if (!TEST_RUNNER_IMPORTS.includes(decl.name)) {
      if (!decl.binds_complete || !decl.entries) return true;
      return decl.entries.length > 0 && !ordinaryModule(decl.name.slice('import '.length));
    }
    return !decl.binds_complete || !decl.entries || decl.entries.some(entry =>
      entry.imported === '*' || (entry.imported === 'default' && entry.local !== 'test')
      || (family.includes(entry.imported) && entry.local !== entry.imported));
  }
  const tokens = [...scanned.idents.map(token => ({ ...token, value: token.name })),
    ...scanned.puncts.map(token => ({ ...token, value: token.char })),
    ...scanned.strings.map(token => ({ ...token, literal: true }))].sort((a, b) => a.pos - b.pos);
  // require()/import() are not static imports with enumerated bindings.
  if (tokens.some((token, index) => token.literal && TEST_RUNNER_SPECIFIERS.includes(token.value)
    && tokens[index - 1]?.value === '(' && ['require', 'import'].includes(tokens[index - 2]?.name))) return true;
  const sites = registrationSites(decl, names);
  const bindings = registrationLexicalBindings(text, names);
  if (sites.length && !isTestCaseDeclaration(decl)) return true;
  const positions = new Set(sites.map(site => `${site.line}\t${site.column}`));
  return tokens.some((token, index) => {
    if (!names.has(token.name)) return false;
    let next = index + 1;
    while (tokens[next]?.value === '.' && tokens[next + 1]?.name) next += 2;
    if (!['(', '['].includes(tokens[next]?.value) && tokens[index - 1]?.value !== '=') return false;
    // A runner hook called from the test export registers no test; its effects are proved by the demand analysis.
    if (next === index + 3 && tokens[next].value === '(' && ['after', 'before', 'afterEach', 'beforeEach'].includes(tokens[index + 2].name)) return false;
    if (!bindings.eligible(token, tokens[index - 1])) return false;
    if (decl.kind === 'binding' && bindings.deferredAt(token.pos)) return false;
    const before = text.slice(0, token.pos);
    const line = decl.start_line + before.split('\n').length - 1;
    const column = token.pos - before.lastIndexOf('\n');
    return !positions.has(`${line}\t${column}`);
  });
}
