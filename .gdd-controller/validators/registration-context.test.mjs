// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isBuiltin } from 'node:module';
import { splitDeclarations } from '../lib/declarations.mjs';
import { createPlatformAdapter } from '../lib/platform.mjs';
import { attemptInvocationContext, INVOCATION_CHECKS, invocationFacts, invocationWords, proveInvocationContext, recognizeDirectNodeTestCommand } from '../lib/registration-context.mjs';
import { analyzeRegistrationDemands } from '../lib/registration-demand.mjs';
import { expandCommand, shellQuote } from '../lib/testruns.mjs';

function fixture(sources, run) {
  const testContext = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  const workspace = realpathSync(fixtureDir('gdd context test-'));
  try {
    for (const [path, source] of sources) { mkdirSync(dirname(join(workspace, path)), { recursive: true }); writeFileSync(join(workspace, path), source); }
    const configPath = join(workspace, 'config.json');
    writeFileSync(configPath, '{}');
    const command = (files, flags = '') => expandCommand(`${shellQuote(process.execPath)} --test ${flags} {files}`, { files, titles: [] });
    const proof = (files = ['entry.test.mjs'], flags = '', env = process.env) => proveInvocationContext({ workspace, command: command(files, flags), files, sources, configPath, env });
    const analyze = (context, entry = 'entry.test.mjs') => analyzeRegistrationDemands(sources, entry, { invocationContext: context, moduleURL: path => pathToFileURL(join(workspace, path)).href });
    const actual = (entry = 'entry.test.mjs', options = [], env = process.env) => spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...options, join(workspace, entry)], { cwd: workspace, env, encoding: 'utf8' });
    run({ workspace, configPath, command, proof, analyze, actual });
  } finally { rmSync(workspace, { recursive: true, force: true }); if (testContext !== undefined) process.env.NODE_TEST_CONTEXT = testContext; }
}

const browser = 'function action() { console.log("EFFECT"); }\nif (typeof window !== "undefined") action();';
const main = 'import { pathToFileURL } from "node:url";\nfunction action() { console.log("EFFECT"); }\nif (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) action();';

// verifies: B-08bf4e79, B-a3669d30
test('context preserves concrete path guards without hiding direct entry or changed argv effects', () => {
  const guard = 'import { resolve, dirname, join } from "node:path";\nimport { fileURLToPath } from "node:url";\nfunction action() { console.log("EFFECT"); }\nconst own = fileURLToPath(import.meta.url);\nif (process.argv[1] && resolve(process.argv[1]) === join(dirname(own), "dep.mjs")) action();';
  for (const change of ['', 'import { fileURLToPath } from "node:url";\nprocess.argv[1] = fileURLToPath(new URL("./dep.mjs", import.meta.url));\n']) {
    fixture(new Map([['entry.test.mjs', change + 'await import("./dep.mjs");'], ['dep.mjs', guard]]), ({ proof, analyze, actual }) => {
      const result = analyze(proof());
      assert.equal(result.ok, change === '', JSON.stringify(result.diagnostics));
      const runtime = actual(); assert.equal(runtime.status, 0, runtime.stderr);
      if (change) assert.match(runtime.stdout, /EFFECT/);
      else assert.doesNotMatch(runtime.stdout, /EFFECT/);
      assert.equal(analyze(proof(['dep.mjs']), 'dep.mjs').ok, false);
      assert.match(actual('dep.mjs').stdout, /EFFECT/);
      assert.equal(analyze(null).ok, false, 'unknown argv must retain the guarded effects');
    });
  }
});

// verifies: B-08bf4e79, B-a3669d30
test('path transfer preserves native literal results and refuses unknown coercion forms', async () => {
  const { invokeFiles } = await import('../lib/registration-invocations.mjs');
  const { primitive, scalar, originValue } = await import('../lib/registration-origins.mjs');
  const path = await import('node:path');
  const reject = missing => originValue('Unknown', { missing });
  for (const [name, args] of [['join', ['/a', 'b']], ['resolve', ['/a', '..', 'b']], ['dirname', ['/a/b']], ['basename', ['/a/b', '.txt']], ['extname', ['/a.txt']], ['relative', ['/a', '/b']], ['isAbsolute', ['/a']], ['normalize', ['/a/../b']]]) {
    const result = invokeFiles({ identity: 'path.' + name }, args.map(primitive), reject);
    if (name === 'resolve' && process.platform === 'win32') {
      assert.equal(result.abstract, true);
      continue;
    }
    assert.equal(result.kind, 'primitive');
    assert.equal(result.value, path[name](...args));
  }
  assert.equal(invokeFiles({ identity: 'path.resolve' }, [primitive('relative')], reject).abstract, true, 'cwd is not an analysis fact');
  assert.equal(invokeFiles({ identity: 'path.relative' }, [primitive('../a'), primitive('/b')], reject).abstract, true, 'relative paths need an authenticated cwd');
  assert.equal(invokeFiles({ identity: 'path.join' }, [scalar('text')], reject).abstract, true);
  assert.equal(invokeFiles({ identity: 'path.join' }, [primitive(null)], reject).kind, 'abrupt');
  assert.equal(invokeFiles({ identity: 'path.resolve' }, [originValue('Unknown', { missing: 'unrecognized path input' })], reject).kind, 'Unknown');
});

// verifies: B-08bf4e79, B-a3669d30
test('context proves plain dependency globals and distinct dependency versus direct entry argv', () => {
  fixture(new Map([['entry.test.mjs', 'import "./dep.mjs";'], ['dep.mjs', browser + '\n' + main.replace(/action/g, 'mainAction')]]), ({ proof, analyze, actual }) => {
    const context = proof(); assert.ok(context);
    assert.equal(analyze(context).ok, true);
    const dependency = actual(); assert.equal(dependency.status, 0, dependency.stderr); assert.doesNotMatch(dependency.stdout, /EFFECT/);
    const directContext = proof(['dep.mjs']); assert.ok(directContext);
    const direct = analyze(directContext, 'dep.mjs'); assert.equal(direct.ok, false); assert.equal(direct.invocations.length, 1);
    const runtime = actual('dep.mjs'); assert.equal(runtime.status, 0); assert.match(runtime.stdout, /EFFECT/);
    assert.equal(analyze(null).ok, false, 'unknown context cannot prune the guards');
  });
});

// verifies: B-08bf4e79, B-a3669d30
test('context refuses actual inherited and explicit preloads, wrappers, isolation and unknown flags', () => {
  fixture(new Map([['entry.test.mjs', 'import "./dep.mjs";'], ['dep.mjs', browser], ['preload.mjs', 'globalThis.window = {};'], ['preload.cjs', 'globalThis.window = {};'], ['wrapper.mjs', 'globalThis.window = {}; await import("./entry.test.mjs");']]), ({ workspace, proof, actual, analyze }) => {
    for (const flag of ['--import=./preload.mjs', '--require=./preload.cjs', '--test-isolation=none', '--preserve-symlinks', '--unknown-option']) assert.equal(proof(['entry.test.mjs'], flag), null, flag);
    for (const option of ['--import', '--require']) {
      const preload = join(workspace, option === '--import' ? 'preload.mjs' : 'preload.cjs');
      const preloadArg = option === '--import' ? pathToFileURL(preload).href : preload.replace(/\\/g, '/');
      const env = { ...process.env, NODE_OPTIONS: `${option}="${preloadArg}"` };
      assert.equal(proof(['entry.test.mjs'], '', env), null);
      const runtime = actual('entry.test.mjs', [], env); assert.equal(runtime.status, 0, runtime.stderr); assert.match(runtime.stdout, /EFFECT/);
      const explicit = actual('entry.test.mjs', [`${option}=${preloadArg}`]); assert.equal(explicit.status, 0); assert.match(explicit.stdout, /EFFECT/);
    }
    const wrapped = spawnSync(process.execPath, [join(workspace, 'wrapper.mjs')], { cwd: workspace, encoding: 'utf8' });
    assert.equal(wrapped.status, 0); assert.match(wrapped.stdout, /EFFECT/);
    assert.equal(analyze(null).ok, false);
    assert.equal(proveInvocationContext({ workspace, command: 'node wrapper.mjs entry.test.mjs', files: ['entry.test.mjs'], sources: new Map() }), null);
  });
});

// verifies: B-08bf4e79, B-a3669d30
test('context preservation follows import, reexport, callback and global aliases without hiding mutation', () => {
  for (const change of [
    'globalThis.window = {};',
    'const alias = globalThis; alias.window = {};',
    'export function set() { globalThis.window = {}; }\nset();',
    'import { describe } from "node:test";\ndescribe("suite", () => { globalThis.window = {}; });',
    'Object.defineProperty(globalThis, "window", { value: {} });',
    'Object.prototype.window = {};',
  ]) fixture(new Map([['entry.test.mjs', 'import "./bridge.mjs";\nimport "./dep.mjs";'], ['bridge.mjs', 'export * as mutations from "./change.mjs";'], ['change.mjs', change], ['dep.mjs', browser]]), ({ proof, analyze, actual }) => {
    const result = analyze(proof()); assert.equal(result.ok, false, change);
    const runtime = actual(); assert.equal(runtime.status, 0, runtime.stderr); assert.match(runtime.stdout, /EFFECT/, change);
  });
});

// verifies: B-08bf4e79, B-a3669d30
test('context handles lexical shadowing and unrelated env writes precisely', () => {
  for (const source of [
    'process.env.CONTEXT_UNRELATED = "yes";\n' + browser,
    'Object.assign(process.env, { CONTEXT_UNRELATED: 1 });\n' + browser,
    'function shadow(window) { if (typeof window !== "undefined") return 1; return 0; }\nshadow({});\n' + browser,
    'const window = undefined;\n' + browser,
  ]) fixture(new Map([['entry.test.mjs', source]]), ({ proof, analyze, actual }) => {
    const result = analyze(proof()); assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const runtime = actual(); assert.equal(runtime.status, 0, runtime.stderr); assert.doesNotMatch(runtime.stdout, /EFFECT/);
  });
  fixture(new Map([['entry.test.mjs', 'const window = {};\n' + browser]]), ({ proof, analyze, actual }) => {
    assert.equal(analyze(proof()).ok, false); assert.match(actual().stdout, /EFFECT/);
  });
});

// verifies: B-08bf4e79, B-a3669d30
test('context retains argv alias and namespace reassignment effects with actual main controls', () => {
  for (const change of [
    'process.argv[1] = fileURLToPath(new URL("./dep.mjs", import.meta.url));',
    'const args = process.argv; args[1] = fileURLToPath(new URL("./dep.mjs", import.meta.url));',
    'process.argv = [process.execPath, fileURLToPath(new URL("./dep.mjs", import.meta.url))];',
  ]) fixture(new Map([['entry.test.mjs', 'import { fileURLToPath } from "node:url";\n' + change + '\nawait import("./dep.mjs");'], ['dep.mjs', main]]), ({ proof, analyze, actual }) => {
    assert.equal(analyze(proof()).ok, false, change);
    const runtime = actual(); assert.equal(runtime.status, 0, runtime.stderr); assert.match(runtime.stdout, /EFFECT/);
  });
});

// verifies: B-08bf4e79, B-a3669d30
test('context gives each root its own argv and rejects stale source config environment and symlink proofs', () => {
  const sources = new Map([['entry.test.mjs', 'import "./dep.mjs";'], ['other.test.mjs', 'import "./dep.mjs";'], ['dep.mjs', main]]);
  fixture(sources, ({ workspace, configPath, proof, analyze, actual }) => {
    const context = proof(['entry.test.mjs', 'other.test.mjs']); assert.ok(context);
    assert.equal(analyze(context).ok, true); assert.equal(analyze(context, 'other.test.mjs').ok, true);
    for (const entry of ['entry.test.mjs', 'other.test.mjs']) { assert.equal(actual(entry).status, 0); assert.doesNotMatch(actual(entry).stdout, /EFFECT/); }
    assert.equal(invocationFacts({ profile: 'node-test-process/1' }, sources, 'entry.test.mjs'), null);
    writeFileSync(configPath, '{"changed":true}'); assert.equal(analyze(context).ok, false); writeFileSync(configPath, '{}');
    writeFileSync(join(workspace, 'dep.mjs'), browser); assert.equal(analyze(context).ok, false); writeFileSync(join(workspace, 'dep.mjs'), main);
    const prior = process.env.CONTEXT_STALE; process.env.CONTEXT_STALE = 'changed';
    try { assert.equal(analyze(context).ok, false); } finally { if (prior === undefined) delete process.env.CONTEXT_STALE; else process.env.CONTEXT_STALE = prior; }
    if (process.platform === 'win32') {
      mkdirSync(join(workspace, 'sub'));
      writeFileSync(join(workspace, 'sub', 'dep.mjs'), main);
      symlinkSync(join(workspace, 'sub'), join(workspace, 'alias-dir'), 'junction');
      assert.equal(proof(['alias-dir/dep.mjs']), null);
    } else {
      symlinkSync(join(workspace, 'dep.mjs'), join(workspace, 'alias.mjs'));
      assert.equal(proof(['alias.mjs']), null);
    }
  });
});

// verifies: B-08bf4e79, B-a3669d30
test('context literal shell boundary preserves quoted regex and refuses expansion', () => {
  const command = expandCommand('node --test --test-name-pattern={names} {files}', { files: ["a'b.test.mjs"], namesPattern: '^(one|two)$', titles: [] });
  assert.deepEqual(invocationWords(command), ['node', '--test', '--test-name-pattern=^(one|two)$', "a'b.test.mjs"]);
  for (const command of ['NODE_OPTIONS=x node --test a', 'node --test *.mjs', 'node --test a; node evil', 'node --test "$FILE"', 'node --test $(evil)', 'node --test\na']) assert.equal(proveInvocationContext({ workspace: process.cwd(), command, files: ['a'], sources: new Map() }), null, command);
});

// verifies: B-08bf4e79, B-a3669d30
test('registration context normalizes only actual builtin aliases and retains evaluator negatives', () => {
  for (const spelling of ['module', 'node:module']) {
    const result = analyzeRegistrationDemands(new Map([['entry.mjs', `import { isBuiltin } from "${spelling}";\nisBuiltin("node:path");`]]), 'entry.mjs');
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  }
  for (const source of ['import { createRequire } from "module"; createRequire(import.meta.url);', 'import { runInThisContext } from "vm"; runInThisContext("1");', 'import x from "not-a-builtin"; x();', 'import x from "test"; x();']) assert.equal(analyzeRegistrationDemands(new Map([['entry.mjs', source]]), 'entry.mjs').ok, false, source);
});

// verifies: B-08bf4e79, B-a3669d30
test('context admits the actual app and shortcut dependency guards under standard invocation', () => {
  const repository = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const sources = new Map([['entry.test.mjs', 'import "./.gdd-app/client/app.js";\nimport "./.gdd-app/lib/shortcut-probe.mjs";']]);
  const pending = ['.gdd-app/client/app.js', '.gdd-app/lib/shortcut-probe.mjs'];
  while (pending.length) {
    const path = pending.pop();
    if (sources.has(path)) continue;
    const source = readFileSync(join(repository, path), 'utf8'); sources.set(path, source);
    for (const declaration of splitDeclarations(source, path).declarations.filter(item => ['import', 'reexport'].includes(item.kind))) {
      const specifier = declaration.name.replace(/^(?:import|reexport) /, '');
      if (!isBuiltin(specifier)) pending.push(relative(repository, resolve(repository, dirname(path), specifier)).replace(/\\/g, '/'));
    }
  }
  fixture(sources, ({ proof, analyze, actual }) => {
    const context = proof(); assert.ok(context);
    const result = analyze(context); assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const runtime = actual(); assert.equal(runtime.status, 0, runtime.stderr);
    assert.equal(analyze(null).ok, false, 'real guards retain their obligations without execution proof');
  });
});

// verifies: B-08bf4e79, B-a3669d30
test('context preserves deleted globals, imported setter calls and lexical temporal shadow boundaries', () => {
  fixture(new Map([['entry.test.mjs', 'globalThis.window = {}; delete globalThis.window;\n' + browser]]), ({ proof, analyze, actual }) => {
    const result = analyze(proof()); assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.doesNotMatch(actual().stdout, /EFFECT/);
  });
  fixture(new Map([['entry.test.mjs', 'import { set } from "./bridge.mjs";\nset();\n' + browser], ['bridge.mjs', 'export { set } from "./change.mjs";'], ['change.mjs', 'export function set() { const alias = globalThis; alias.window = {}; }']]), ({ proof, analyze, actual }) => {
    const result = analyze(proof()); assert.equal(result.ok, false); assert.match(actual().stdout, /EFFECT/);
  });
  fixture(new Map([['entry.test.mjs', 'function shadow() { if (typeof window !== "undefined") action(); }\nfunction action() { console.log("EFFECT"); }\nshadow();\nconst window = {};']]), ({ proof, analyze, actual }) => {
    assert.equal(analyze(proof()).ok, false, 'later lexical window must shadow the global before initialization');
    assert.notEqual(actual().status, 0);
  });
  fixture(new Map([['entry.test.mjs', 'const window = {};\nfunction shadow() { if (typeof window !== "undefined") action(); const window = {}; }\nfunction action() { console.log("EFFECT"); }\nshadow();']]), ({ proof, analyze, actual }) => {
    assert.equal(analyze(proof()).ok, false, 'function-local TDZ must shadow outer bindings'); assert.notEqual(actual().status, 0);
  });
});

// verifies: B-08bf4e79, B-a3669d30
test('context preserves argv native sequence mutations before dependency main guards', () => {
  for (const change of [
    'process.argv.shift(); process.argv.shift(); process.argv.push("node", fileURLToPath(new URL("./dep.mjs", import.meta.url)));',
    'process.argv.pop(); process.argv.push(fileURLToPath(new URL("./dep.mjs", import.meta.url)));',
    'process.argv.unshift(fileURLToPath(new URL("./dep.mjs", import.meta.url))); process.argv.shift(); process.argv[1] = fileURLToPath(new URL("./dep.mjs", import.meta.url));',
    'process.argv = process.argv.slice(1); process.argv.unshift("node"); process.argv[1] = fileURLToPath(new URL("./dep.mjs", import.meta.url));',
  ]) fixture(new Map([['entry.test.mjs', 'import { fileURLToPath } from "node:url";\n' + change + '\n' + main.replaceAll('import.meta.url ===', 'new URL("./dep.mjs", import.meta.url).href ===')]]), ({ proof, analyze, actual }) => {
    const result = analyze(proof()); assert.equal(result.ok, false, change);
    const runtime = actual(); assert.equal(runtime.status, 0, runtime.stderr); assert.match(runtime.stdout, /EFFECT/);
  });
});

// verifies: B-08bf4e79, B-a3669d30
test('context retains native environment coercion mutations beside unrelated primitive writes', () => {
  fixture(new Map([['entry.test.mjs', 'process.env.CONTEXT_VALUE = { toString() { globalThis.window = {}; return "yes"; } };\n' + browser]]), ({ proof, analyze, actual }) => {
    const result = analyze(proof()); assert.equal(result.ok, false); assert.match(actual().stdout, /EFFECT/);
  });
  fixture(new Map([['entry.test.mjs', 'Object.assign(process.env, { CONTEXT_VALUE: { toString() { globalThis.window = {}; return "yes"; } } });\n' + browser]]), ({ proof, analyze, actual }) => {
    assert.equal(analyze(proof()).ok, false); assert.match(actual().stdout, /EFFECT/);
  });
});

// verifies: B-08bf4e79, B-a3669d30
test('context retains global compound coercion and argv compound mutation effects', () => {
  fixture(new Map([['entry.test.mjs', 'globalThis.window = { toString() { globalThis.document = {}; return "yes"; } }; globalThis.window += "";\nfunction action() { console.log("EFFECT"); }\nif (typeof document !== "undefined") action();']]), ({ proof, analyze, actual }) => {
    assert.equal(analyze(proof()).ok, false); assert.match(actual().stdout, /EFFECT/);
  });
  fixture(new Map([['entry.test.mjs', 'import { fileURLToPath } from "node:url";\nprocess.argv[1] = fileURLToPath(new URL("./dep", import.meta.url)); process.argv[1] += ".mjs";\n' + main.replaceAll('import.meta.url ===', 'new URL("./dep.mjs", import.meta.url).href ===')]]), ({ proof, analyze, actual }) => {
    assert.equal(analyze(proof()).ok, false); assert.match(actual().stdout, /EFFECT/);
  });
});

// verifies: B-08bf4e79, B-a3669d30
test('context native env cells store strings before callbacks inspect assigned primitive values', () => {
  for (const change of ['process.env.CONTEXT_VALUE = 1;', 'Object.assign(process.env, { CONTEXT_VALUE: 1 });']) fixture(new Map([['entry.test.mjs', change + '\nfunction action() { console.log("EFFECT"); }\nif (process.env.CONTEXT_VALUE === "1") action();']]), ({ proof, analyze, actual }) => {
    assert.equal(analyze(proof()).ok, false); assert.match(actual().stdout, /EFFECT/);
  });
});

// verifies: B-08bf4e79, B-a3669d30
test('context refuses uncertain structural mutations across shared aliases imports and callbacks', () => {
  const mutations = [
    ['globalThis.window = {};', 'delete globalThis.window;', browser],
    ['globalThis.window = {}; const alias = globalThis;', 'delete alias.window;', browser],
    ['', 'process.argv = ["node", "other"];', main],
    ['const alias = process;', 'alias.argv = ["node", "other"];', main],
    ['const alias = process.argv;', 'alias.shift();', main],
    ['', 'process.argv.pop();', main],
    ['', 'process.argv.unshift("other");', main],
    ['', 'process.argv.push("other");', main],
    ['const state = { live: true };', 'delete state.live;', 'function action(){console.log("EFFECT");}\nif(state.live) action();'],
    ['const state = { live: true };', 'Object.assign(state, { live: false });', 'function action(){console.log("EFFECT");}\nif(state.live) action();'],
  ];
  for (const [setup, mutation, guard] of mutations) {
    for (const invocation of ['inline', 'helper', 'imported', 'timer']) {
      const body = `if (process.env.GDD_CONTEXT_UNCERTAIN) { ${mutation} }`;
      const sources = new Map([['entry.test.mjs', setup + '\n' + (invocation === 'inline' ? body : invocation === 'helper' ? `function change(){${body}} change();` : invocation === 'timer' ? `setTimeout(() => { ${body} }, 0);` : 'import { change } from "./change.mjs"; change();') + '\n' + guard]]);
      if (invocation === 'imported') {
        // Imported state must be the same origin, including aliases retained by exports.
        sources.set('state.mjs', setup + '\nexport { ' + (setup.includes('const alias') ? 'alias' : setup.includes('const state') ? 'state' : '') + ' };');
        sources.set('entry.test.mjs', (setup.includes('const state') ? 'import { state } from "./state.mjs";\n' : 'import "./state.mjs";\n') + 'import { change } from "./change.mjs"; change();\n' + guard);
        sources.set('change.mjs', (setup.includes('const alias') ? 'import { alias } from "./state.mjs";\n' : setup.includes('const state') ? 'import { state } from "./state.mjs";\n' : '') + `export function change(){${body}}`);
      }
      fixture(sources, ({ proof, analyze, actual }) => {
        const runtime = actual(); assert.equal(runtime.status, 0, runtime.stderr); assert.match(runtime.stdout, /EFFECT/);
        let result;
        try { result = analyze(proof()); } catch (error) { throw new Error(`${invocation}: ${mutation}: ${JSON.stringify([...sources])}`, { cause: error }); }
        assert.equal(result.ok, false, `${invocation}: ${mutation} must refuse unsupported uncertain mutation`);
      });
    }
  }
});

// verifies: B-08bf4e79, B-a3669d30
test('context unknown invocation retains browser-only obligations independently of argv', () => {
  const result = analyzeRegistrationDemands(new Map([['entry.mjs', browser]]), 'entry.mjs');
  assert.equal(result.ok, false);
});

// verifies: B-08bf4e79, B-a3669d30
test('context refuses incomplete lexical enumeration before borrowing invocation globals', () => {
  fixture(new Map([
    ['entry.test.mjs', 'import "./state.mjs";\nimport { state } from "./state.mjs";\n' + browser],
    ['state.mjs', 'export const state = true;'],
  ]), ({ proof, analyze, actual }) => {
    const runtime = actual(); assert.equal(runtime.status, 0, runtime.stderr);
    const result = analyze(proof());
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.some(item => item.missing.includes('unproved lexical bindings')));
  });
});

// verifies: B-08bf4e79, B-a3669d30
test('context authenticates supplied workspace aliases and canonical child entry identity', () => {
  const inherited = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  const supplied = fixtureDir('gdd-context-alias-');
  const canonical = realpathSync(supplied);
  const sources = new Map([
    ['entry.test.mjs', 'import "./dep.mjs";'],
    ['dep.mjs', 'import {pathToFileURL} from "node:url";\nfunction action(){throw Error("EFFECT");}\nif(import.meta.url===pathToFileURL(process.argv[1]).href)action();'],
  ]);
  try {
    for (const [path, source] of sources) writeFileSync(join(supplied, path), source);
    const configPath = join(canonical, 'config.json'); writeFileSync(configPath, '{}');
    for (const workspace of new Set([canonical, supplied])) {
      for (const entry of ['entry.test.mjs', 'dep.mjs']) {
        const files = [entry];
        const command = expandCommand(`${shellQuote(process.execPath)} --test --test-reporter=tap {files}`, {files, titles:[]});
        const proof = proveInvocationContext({workspace, command, files, sources, configPath});
        assert.ok(proof, workspace);
        assert.equal(invocationFacts(proof, sources, entry).entry, join(canonical, entry));
        const result = analyzeRegistrationDemands(sources, entry, {invocationContext:proof, moduleURL:path => pathToFileURL(join(canonical,path)).href});
        const actual = spawnSync(process.execPath, ['--test','--test-reporter=tap',entry], {cwd:workspace,encoding:'utf8'});
        if (entry === 'entry.test.mjs') {
          assert.equal(actual.status,0,actual.stderr); assert.equal(result.ok,true,JSON.stringify(result.diagnostics)); assert.equal(result.invocations.length,0);
        } else {
          assert.notEqual(actual.status,0); assert.match(actual.stdout + actual.stderr,/EFFECT/); assert.ok(result.invocations.some(row=>row.identity.includes(':action@')));
        }
        assert.equal(proveInvocationContext({workspace,command:command.replace('--test ','--test --preserve-symlinks '),files,sources,configPath}),null);
      }
    }
  } finally { rmSync(supplied,{recursive:true,force:true}); if(inherited!==undefined)process.env.NODE_TEST_CONTEXT=inherited; }
});

// verifies: B-08bf4e79, B-a3669d30
test('context requires authenticated startup before native constants prune effects', () => {
  for (const body of [
    'if(Number.MAX_SAFE_INTEGER<0)action();',
    'const alias=Number;if(alias.MAX_SAFE_INTEGER<0)action();',
    'const {MAX_SAFE_INTEGER:n}=Number;if(n<0)action();',
  ]) {
    const source='function action(){}\n'+body;
    fixture(new Map([['entry.test.mjs',source]]), ({analyze,proof,workspace,actual}) => {
      assert.equal(analyze(null).ok,false);
      const ordinary=analyze(proof());assert.equal(ordinary.ok,true,JSON.stringify(ordinary.diagnostics));
      assert.equal(ordinary.invocations.length,0);
      writeFileSync(join(workspace,'preload.mjs'),'globalThis.Number={MAX_SAFE_INTEGER:-1};');
      assert.equal(proof(['entry.test.mjs'],'--import=./preload.mjs'),null);
      const instrumented=source.replace('action(){}','action(){console.log("EFFECT");}');
      writeFileSync(join(workspace,'entry.test.mjs'),instrumented);
      const native=actual('entry.test.mjs',['--import=./preload.mjs']);assert.equal(native.status,0);assert.match(native.stdout,/EFFECT/);
    });
  }
});

// verifies: B-08bf4e79, B-a3669d30
test('context authenticates positive native constants and their ordinary aliases', () => {
  const source='function action(){} const alias=Number; const {MAX_SAFE_INTEGER:n}=alias; if(n>0 && alias.POSITIVE_INFINITY>0 && Number.NEGATIVE_INFINITY<0)action();';
  fixture(new Map([['entry.test.mjs',source]]),({analyze,proof})=>{
    const result=analyze(proof());assert.equal(result.ok,true,JSON.stringify(result.diagnostics));
    assert.equal(result.invocations.filter(row=>row.identity.includes(':action@')).length,1);
    assert.equal(analyze(null).ok,false);
  });
});

// verifies: B-a3669d30, B-e66944f0
test('context admits positive integer --test-concurrency=<N> and shared recognizer validates direct node --test commands', () => {
  assert.match(INVOCATION_CHECKS.runner_flag_unsupported, /--test-concurrency=<N>/);

  fixture(new Map([['entry.test.mjs', 'import "./dep.mjs";'], ['dep.mjs', browser]]), ({ workspace, proof, analyze }) => {
    for (const flag of ['--test-concurrency=1', '--test-concurrency=4', '--test-concurrency=16']) {
      const ctx = proof(['entry.test.mjs'], flag);
      assert.ok(ctx, `${flag} must prove invocation context`);
      assert.equal(analyze(ctx).ok, true, `${flag} must preserve context analysis`);
    }
    for (const badFlag of [
      '--test-concurrency=0',
      '--test-concurrency=08',
      '--test-concurrency=-1',
      '--test-concurrency=1.5',
      '--test-concurrency=abc',
      '--test-concurrency=',
      '--test-concurrency',
      '--test-concurrency=99999999999999999',
    ]) {
      assert.equal(proof(['entry.test.mjs'], badFlag), null, `${badFlag} must not prove context`);
      const refused = attemptInvocationContext({
        workspace,
        command: `${shellQuote(process.execPath)} --test ${badFlag} 'entry.test.mjs'`,
        files: ['entry.test.mjs'],
        sources: new Map([['entry.test.mjs', 'import "./dep.mjs";'], ['dep.mjs', browser]]),
        env: process.env,
      });
      assert.equal(refused.check, 'runner_flag_unsupported', `${badFlag}: ${JSON.stringify(refused)}`);
      assert.equal(refused.detail.flag, badFlag);
    }
  });

  const posixAdapter = createPlatformAdapter('linux');
  const winAdapter = createPlatformAdapter('win32');
  const posixTpl = recognizeDirectNodeTestCommand('node --test --test-reporter=./rep.mjs --test-name-pattern={names} {files}', {
    substitutePlaceholders: true,
    adapter: posixAdapter,
  });
  assert.equal(posixTpl.ok, true);
  assert.equal(recognizeDirectNodeTestCommand('node.exe --test {files}', { substitutePlaceholders: true, adapter: posixAdapter }).ok, false);

  for (const exe of ['node', 'node.exe', 'NODE.EXE']) {
    const winMatch = recognizeDirectNodeTestCommand(`${exe} --test --test-reporter=./rep.mjs {literal_files}`, {
      substitutePlaceholders: true,
      adapter: winAdapter,
    });
    assert.equal(winMatch.ok, true, `${exe} must match on win32`);
  }

  const winCanonical = recognizeDirectNodeTestCommand("'c:/Program Files/nodejs/node.exe' --test 'test/a.test.mjs'", {
    workspace: 'C:\\repo',
    adapter: winAdapter,
    execPath: 'C:\\Program Files\\nodejs\\node.exe',
    realpathSync: (p) => p,
  });
  assert.equal(winCanonical.ok, true);

  for (const rejected of [
    'node --import=./preload.mjs --test {files}',
    'node runner.cjs {files}',
    'node --test {files} && echo evil',
    'node --test __GDD_NODE_RERUN_FILES__',
  ]) {
    assert.equal(recognizeDirectNodeTestCommand(rejected, { substitutePlaceholders: true, adapter: posixAdapter }).ok, false, rejected);
  }
});
