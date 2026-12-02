// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { shellQuote } from '../lib/testruns.mjs';

function checkedCommand(executable, args) {
  const result = spawnSync(executable, args, { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout;
}

function preflightFixture(processRoot, run) {
  const workspace = realpathSync(fixtureDir('gdd-preflight-fixture-'));
  try {
    const git = args => checkedCommand('git', ['-C', workspace, ...args]);
    const cli = args => checkedCommand(process.execPath, [join(processRoot, 'gdd.mjs'), '--workspace', workspace, ...args]);
    git(['init', '--quiet']);
    git(['config', 'user.email', 'fixture@example.test']);
    git(['config', 'user.name', 'Fixture']);
    cli(['init']);
    const dependency = 'function action(){console.log("EFFECT");}\nif(typeof window !== "undefined") action();';
    writeFileSync(join(workspace, 'dep.mjs'), dependency);
    writeFileSync(join(workspace, 'entry.test.mjs'), 'import "./dep.mjs";\nimport test from "node:test";\n// verifies: none — Diagnostic fixture selected case\ntest("selected",()=>{});');
    writeFileSync(join(workspace, 'preload.mjs'), 'globalThis.window={};');
    const configure = command => cli(['test', 'configure', '--pattern', '**/*.test.mjs', '--command', command, '--results', 'tap', '--approved-by', 'Fixture']);
    configure(`${shellQuote(process.execPath)} --test --test-reporter=tap {files}`);
    git(['add', '-A']);
    git(['commit', '--quiet', '-m', 'fixture']);
    run({ workspace, dependency, configure });
  } finally { rmSync(workspace, { recursive: true, force: true }); }
}

// verifies: B-08bf4e79, B-a3669d30
test('execution rechecks prepared configuration source and environment before running the actual command', async () => {
  const processRoot = join(process.cwd(), '.gdd-controller');
  const copy = fixtureDir('gdd-preflight-code-');
  const testContext = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try {
    cpSync(join(processRoot, 'lib'), join(copy, 'lib'), { recursive: true });
    const path = join(copy, 'lib/testruns.mjs');
    let code = readFileSync(path, 'utf8');
    const guard = '      if (selection && !listed && !(selection.registry && entry.results === "exit")) {';
    assert.ok(code.includes(guard));
    assert.ok(code.includes('      const exited = runShell('));
    // Observe the actual runner, changing only its test seam and execution flag.
    code = code.replace(guard, `      globalThis.__registrationPreflightHook();\n${guard}`);
    code = code.replace('      const exited = runShell(', '      globalThis.__registrationPreflightExecuted = true;\n      const exited = runShell(');
    writeFileSync(path, code);
    const { runAllTests, testRegistrationsIn } = await import(pathToFileURL(path));
    for (const mode of ['baseline', 'source', 'environment', 'configuration', 'removed', 'malformed']) {
      preflightFixture(processRoot, ({ workspace, dependency, configure }) => {
        const selection = { tests: testRegistrationsIn(workspace, ['entry.test.mjs']).registrations };
        const oldOptions = process.env.NODE_OPTIONS;
        globalThis.__registrationPreflightExecuted = false;
        globalThis.__registrationPreflightHook = () => {
          if (mode === 'source') writeFileSync(join(workspace, 'dep.mjs'), 'globalThis.window={};\n' + dependency);
          if (mode === 'environment') process.env.NODE_OPTIONS = `--import=${pathToFileURL(join(workspace, 'preload.mjs')).href}`;
          if (mode === 'configuration') configure(`${shellQuote(process.execPath)} --test --import=./preload.mjs {files}`);
          if (mode === 'removed') unlinkSync(join(workspace, '.gdd/tests.json'));
          if (mode === 'malformed') writeFileSync(join(workspace, '.gdd/tests.json'), '{');
        };
        try {
          const execute = () => runAllTests(workspace, processRoot, { selection, now: new Date().toISOString() });
          if (mode === 'baseline') {
            assert.equal(execute().passed, true);
            assert.equal(globalThis.__registrationPreflightExecuted, true);
          } else {
            assert.throws(execute, { code: 'test_selection_unavailable' }, mode);
            assert.equal(globalThis.__registrationPreflightExecuted, false, mode);
          }
        } finally {
          delete globalThis.__registrationPreflightHook;
          delete globalThis.__registrationPreflightExecuted;
          if (oldOptions === undefined) delete process.env.NODE_OPTIONS;
          else process.env.NODE_OPTIONS = oldOptions;
        }
      });
    }
  } finally {
    rmSync(copy, { recursive: true, force: true });
    if (testContext !== undefined) process.env.NODE_TEST_CONTEXT = testContext;
  }
});

// verifies: B-08bf4e79
test('registration scanner boundaries reveal helper aliases while deferring only leaf bodies', async () => {
  const { moduleLoads } = await import('../lib/registration-source.mjs');
  const { registrationSites } = await import('../lib/registration-sites.mjs');
  const scan = text => moduleLoads(text,'entry.test.mjs',true,registrationSites);
  for(const body of [
    'function helper(){import(target);}\ntest("leaf",()=>{helper();});',
    'function helper(){import(target);}\nfunction transitive(){helper();}\ntest("leaf",()=>{transitive();});',
    'test("leaf",()=>{import(target);});',
  ]) assert.deepEqual(scan('import test from "node:test";\n'+body),[],body);
  for(const body of [
    'function helper(){import(target);}\nconst alias=helper;\ntest("leaf",()=>{});',
    'function helper(){import(target);}\nfunction transitive(){helper();}\nconst alias=transitive;\ntest("leaf",()=>{});',
    'test("leaf",(value=import(target))=>{});',
    'test("leaf",{skip:import(target)},()=>{});',
    'describe("suite",()=>{import(target);});',
  ]) assert.equal(scan('import {test,describe} from "node:test";\n'+body),null,body);
  for(const load of ['import "./dep.mjs";','const dep=await import("./dep.mjs");','const dep=require("./dep.mjs");']) assert.deepEqual(scan(load),['./dep.mjs']);
  for(const load of ['import(target);','require(target);','const load=require;','import("node:module");','import("node:vm");','process.getBuiltinModule("vm");','const load=process.getBuiltinModule;']) assert.equal(scan(load),null,load);
});

// verifies: B-08bf4e79
test('registration capability boundaries keep metadata local shadows and refuse origin escapes', async () => {
  const { moduleLoads } = await import('../lib/registration-source.mjs');
  const { registrationSites } = await import('../lib/registration-sites.mjs');
  const scan = text => moduleLoads(text,'entry.test.mjs',true,registrationSites);
  for(const source of [
    'function ordinary(process){return process.value;}\nordinary({value:1});',
    'const box={process:1};box.process;',
    'function fn(){}\nfn.constructor.name;',
    'function fn(){}\nReflect.get(fn,"name");',
    'import vm from "node:vm";\nnew vm.Script("1");',
    'import vm from "node:vm";\nvm.createContext({});',
  ]) assert.notEqual(scan(source),null,source);
  for(const source of [
    'const alias=globalThis.process;',
    'function ordinary(process=globalThis.process){return process;}\nordinary();',
    'function fn(){}\nconst alias=fn.constructor;',
    'function fn(){}\nconst alias=Reflect.get(fn,"constructor");',
    'function fn(){}\nconst value=fn[unknown];',
    'const alias=Reflect;alias.get({},key);',
    'import vm from "node:vm";\nconst compiled=new vm.Script("1");',
    'import vm from "node:vm";\nvm.runInThisContext("1");',
    'const receiver=globalThis[unknown];',
  ]) assert.equal(scan(source),null,source);
});

// verifies: B-08bf4e79, B-3a4c8236, B-b2f81460
test('registration site boundaries retain per site offsets and annotation ownership', async () => {
  const { splitDeclarations } = await import('../lib/declarations.mjs');
  const { registrationNames } = await import('../lib/registration-modules.mjs');
  const { registrationSites } = await import('../lib/registration-sites.mjs');
  const source='import {describe,test} from "node:test";\n// verifies: B-08bf4e79\ndescribe("parent",()=>{\n  // verifies: B-3a4c8236\n  test("first",()=>{});\n  // verifies: none — ordinary diagnostic sibling\n  test("second",()=>{});\n});';
  const split=splitDeclarations(source,'entry.test.mjs');assert.equal(split.ok,true);
  const names=registrationNames(split.declarations);
  const sites=split.declarations.flatMap(decl=>registrationSites(decl,names));
  assert.deepEqual(sites.map(s=>[s.title,s.line,s.column,s.verifies,s.parent]),[
    ['parent',3,1,['B-08bf4e79'],null],
    ['first',5,3,['B-3a4c8236'],{line:3,column:1}],
    ['second',7,3,[],{line:3,column:1}],
  ]);
  assert.match(sites[2].none_reason,/ordinary diagnostic sibling/);
  assert.ok(sites.every(s=>s.metadata_valid));
  const local=splitDeclarations('test("only",()=>{\n// verifies: B-08bf4e79\n});','entry.test.mjs');
  assert.deepEqual(registrationSites(local.declarations[0],new Set(['test']))[0].verifies,['B-08bf4e79']);
});
