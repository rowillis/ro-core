// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { decodeLiteralBody } from '../lib/javascript-literals.mjs';
import { lex, splitDeclarations } from '../lib/declarations.mjs';
import { registrationSites } from '../lib/registration-sites.mjs';
import { IdentityParser, sourceTokens } from '../lib/registration-parser.mjs';
import { expandCommand } from '../lib/testruns.mjs';
import { analyzeRegistrationDemands } from '../lib/registration-demand.mjs';

// verifies: B-08bf4e79, B-b2f81460
test('registration literal values match JavaScript for escape and unchanged sibling forms', () => {
  literalValueCases();
});

// verifies: B-08bf4e79
test('registration templates cook escapes and normalize line endings like JavaScript', () => {
  for (const body of [String.raw`backslash \\n`, String.raw`\n\t\x41\u{1F600}\q`, 'first\r\nsecond\rthird', 'continued\\\r\nline']) {
    const literal = '`' + body + '`';
    const expected = runInNewContext(literal);
    const token = new IdentityParser(sourceTokens(literal)).expression();
    assert.equal(token.parts[0].text, expected, body);
    const source = 'import test from "node:test";\nif (' + literal + ' === ' + JSON.stringify(expected) + ') test("leaf", () => {}); else missing();';
    assert.equal(decodeLiteralBody(body, { template: true }), expected, body);
    if (/\r(?!\n)/.test(body)) continue; // The shared lexer explicitly refuses bare CR.
    assert.equal(analyzeRegistrationDemands(new Map([['entry.mjs', source]]), 'entry.mjs').ok, true, body);
  }
  const literal = '`before\\n${"x"}after\\t`';
  const expected = runInNewContext(literal);
  const source = 'import test from "node:test";\nif (' + literal + ' === ' + JSON.stringify(expected) + ') test("leaf", () => {}); else missing();';
  assert.equal(analyzeRegistrationDemands(new Map([['entry.mjs', source]]), 'entry.mjs').ok, true);
});

// verifies: B-08bf4e79, B-b2f81460
test('registration literals refuse malformed and unsupported strict escapes without guessed titles', () => {
  for (const body of [String.raw`\xZZ`, String.raw`\uXXXX`, String.raw`\u{110000}`, String.raw`\u{}`, String.raw`\1`, String.raw`\08`, String.raw`\8`]) {
    const literal = '"' + body + '"';
    assert.throws(() => sourceTokens(literal), /literal escape/, body);
    const source = 'test(' + literal + ', () => {});';
    assert.equal(decodeLiteralBody(body), null, body);
    assert.equal(lex(source).ok, true);
    const decl = { text: source, start_line: 1, end_line: 1, name: 'fixture' };
    assert.equal(registrationSites(decl, new Set(['test']))[0].title, null, body);
    assert.throws(() => new IdentityParser(sourceTokens('`' + body + '`')).expression(), /literal escape/, body);
    const rawLeaf = 'import test from "node:test";\ntest("raw leaf", () => { String.raw`' + body + '`; });';
    assert.equal(analyzeRegistrationDemands(new Map([['entry.mjs', rawLeaf]]), 'entry.mjs').ok, true, body);
  }
});

// verifies: B-08bf4e79, B-b2f81460, B-3a4c8236, B-406fadd1
test('targeted CLI executes exact literal callback across shell encoding: nul', async (t) => {
  await literalCallbackCase(t, 'nul', String.raw`nul\0title`);
});

// verifies: B-08bf4e79, B-b2f81460, B-3a4c8236, B-406fadd1
test('targeted CLI executes exact literal callback across shell encoding: lone-high', async (t) => {
  await literalCallbackCase(t, 'lone-high', String.raw`surrogate\uD800title`);
});

// verifies: B-08bf4e79, B-b2f81460, B-3a4c8236, B-406fadd1
test('targeted CLI executes exact literal callback across shell encoding: lone-low', async (t) => {
  await literalCallbackCase(t, 'lone-low', String.raw`surrogate\uDC00title`);
});

// verifies: B-08bf4e79, B-b2f81460, B-3a4c8236, B-406fadd1
test('targeted CLI executes exact literal callback across shell encoding: paired', async (t) => {
  await literalCallbackCase(t, 'paired', String.raw`surrogate\uD800\uDC00title`);
});

// verifies: B-08bf4e79, B-b2f81460, B-3a4c8236, B-406fadd1
test('targeted CLI executes exact literal callback across shell encoding: controls', async (t) => {
  await literalCallbackCase(t, 'controls', String.raw`control\n\r\t\b\f\v\x01title`);
});

// verifies: B-08bf4e79, B-b2f81460, B-3a4c8236, B-406fadd1
test('targeted CLI executes exact literal callback across shell encoding: literal-backslash-u', async (t) => {
  await literalCallbackCase(t, 'literal-backslash-u', String.raw`surrogate\\uD800title`);
});

// verifies: B-08bf4e79, B-b2f81460, B-3a4c8236, B-406fadd1
test('targeted CLI executes exact literal callback across shell encoding: literal-backslash-n', async (t) => {
  await literalCallbackCase(t, 'literal-backslash-n', String.raw`literal \\n`);
});

// verifies: B-08bf4e79, B-b2f81460, B-3a4c8236, B-406fadd1
test('targeted CLI executes exact literal callback across shell encoding: literal-invalid-unicode-text', async (t) => {
  await literalCallbackCase(t, 'literal-invalid-unicode-text', String.raw`literal \\uXXXX`);
});

// verifies: B-08bf4e79, B-b2f81460, B-3a4c8236, B-406fadd1
test('targeted CLI executes exact literal callback across shell encoding: bracket-quotes', async (t) => {
  await literalCallbackCase(t, 'bracket-quotes', String.raw`state[\"push\"]`);
});

// verifies: B-08bf4e79, B-b2f81460, B-3a4c8236, B-406fadd1
test('targeted CLI executes exact literal callback across shell encoding: identity-escape', async (t) => {
  await literalCallbackCase(t, 'identity-escape', String.raw`identity \q`);
});

// verifies: B-08bf4e79, B-b2f81460, B-3a4c8236, B-406fadd1
test('targeted CLI executes exact literal callback across shell encoding: regex-quotes', async (t) => {
  await literalCallbackCase(t, 'regex-quotes', String.raw`state[\"push\"] .*+?^$(){}| 'quote'`);
});

// verifies: B-08bf4e79, B-b2f81460, B-3a4c8236, B-406fadd1
test('targeted CLI executes exact literal callback across shell encoding: plain', async (t) => {
  await literalCallbackCase(t, 'plain', 'plain title');
});

async function literalCallbackCase(t, label, body) {
  const { fixtureControllerArgs } = await import('./session-fixture.mjs');
  const { spawnSync } = await import('node:child_process');
  const { writeFileSync, readFileSync, existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const workspace = fixtureDir('gdd-literal-cli-');
  const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));
  const reporter = new URL('../lib/node-test-reporter.mjs', import.meta.url).href;
  const env = { ...process.env, GDD_GATES_RUNNING: '1' };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  delete env.GDD_CERTIFICATION_CONFIG;
  const cli = (args, check = true) => {
    const result = spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', workspace, ...args]), { cwd: workspace, env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    if (check) assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout ? JSON.parse(result.stdout) : { processStatus: result.status, stderr: result.stderr };
  };
  const git = args => {
    const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  git(['init', '-q']);
  git(['config', 'user.name', 'Fixture']);
  git(['config', 'user.email', 'fixture@example.invalid']);
  cli(['init']);
  const path = join(workspace, 'cases.test.mjs');
  const title = runInNewContext('"' + body + '"');
  const siblingTitles = [...new Set([
    'untraced sibling', title + ' extra', 'extra ' + title,
    'nul', 'surrogate\uFFFDtitle', 'surrogate\\uD800title', 'surrogate\\uDC00title',
    'statep X quote', 'state["push"] .*+?^$(){}| "quote"',
  ])].filter(value => value !== title);
  const sibling = 'import test from "node:test";\nimport { writeFileSync } from "node:fs";\n' +
    siblingTitles.map(value => 'test(' + JSON.stringify(value) + ', () => { writeFileSync("sibling.marker", "executed"); throw Error("must not execute"); });').join('\n') + '\n';
  writeFileSync(path, sibling);
  git(['add', '.']);
  git(['commit', '-qm', 'Isolated fixture baseline']);
  const goal = cli(['goal', 'start', '--title', 'Literal fixture', '--outcome', 'Literal selections execute', '--success', 'Selected registrations report pass', '--legacy-source', 'Isolated regression fixture', '--approved-by', 'Test Approver']).goal_id;
  writeFileSync(path, sibling + 'test("' + body + '", () => { writeFileSync("selected.marker", "executed"); });\n');
  cli(['test', 'configure', '--pattern', '*.test.mjs', '--command', 'node --test --test-reporter=' + expandCommand('{files}', { files: [reporter], titles: [] }) + ' --test-name-pattern={names} {files}', '--results', 'node', '--approved-by', 'Fixture human']);
  const dry = cli(['test', 'run', '--goal', goal, '--dry-run']);
  assert.deepEqual(dry.tests.map(row => row.title), [title]);
  assert.deepEqual(dry.untraced_skipped.map(row => row.title), siblingTitles);
  const result = cli(['test', 'run', '--goal', goal], false);
  const selectedMarker = existsSync(join(workspace, 'selected.marker'));
  const siblingMarker = existsSync(join(workspace, 'sibling.marker'));
  const instances = result.groups?.flatMap(group => group.invocations.flatMap(invocation => invocation.instances)) ?? [];
  t.diagnostic(JSON.stringify({ label, selectedMarker, siblingMarker, passed: result.passed, code: result.code, stderr: result.stderr,
    tests: result.tests, instances: instances.map(row => ({ title: row.title, outcome: row.outcome, binding: row.binding })) }));
  assert.equal(selectedMarker, true, label + ': actual selected callback marker required');
  assert.equal(readFileSync(join(workspace, 'selected.marker'), 'utf8'), 'executed');
  assert.equal(siblingMarker, false, 'untraced throwing callback must not execute');
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.deepEqual(result.tests.map(row => [row.title, row.result]), [[title, 'pass']]);
  assert.equal(instances.length, 1, JSON.stringify(instances));
  assert.equal(instances[0].title, title);
  assert.equal(instances[0].outcome, 'pass');
  assert.equal(instances[0].binding.status, 'bound');
  assert.deepEqual(instances[0].binding.source, {
    path: 'cases.test.mjs', line: dry.tests[0].line, column: dry.tests[0].column,
    verifies: [], annotation: 'unannotated', none_reason: null,
  });
  assert.equal(readFileSync(path, 'utf8').startsWith(sibling), true);
}

function literalValueCases() {
  const bodies = [
    'plain sibling', String.raw`backslash \\n`, String.raw`backslash \\uXXXX`,
    String.raw`state[\"push\"]`, String.raw`single \' and double \"`,
    String.raw`\\\"`, String.raw`\\\\`, String.raw`\n\r\t\b\f\v\0`,
    String.raw`\x41\u0042\u{1F600}`, String.raw`\uD800\uDC00`,
    String.raw`\q\$\/`, 'line\\\ncontinuation', 'line\\\r\ncontinuation',
    'line\\\rcontinuation', 'line\\\u2028continuation', 'line\\\u2029continuation',
  ];
  for (const quote of ['"', "'"]) for (const body of bodies) {
    const literal = quote + body + quote;
    const expected = runInNewContext('"use strict"; ' + literal);
    const source = 'import test from "node:test";\n// verifies: B-08bf4e79\ntest(' + literal + ', () => {});';
    const split = splitDeclarations(source, 'entry.mjs');
    assert.equal(decodeLiteralBody(body), expected, body);
    if (/[\r\u2028\u2029]/.test(body.replaceAll('\r\n', ''))) {
      assert.equal(split.ok, false, 'existing lexer refuses unsupported line terminators');
      continue;
    }
    assert.equal(split.ok, true, body);
    const sites = split.declarations.flatMap(decl => registrationSites(decl, new Set(['test'])));
    assert.equal(sites.length, 1, body);
    assert.equal(sites[0].title, expected, body);
    assert.equal(sourceTokens(literal)[0].value, expected, body);
    const equivalent = JSON.stringify(expected);
    assert.equal(sourceTokens(equivalent)[0].value, expected, 'unescaped differential: ' + body);
    const result = analyzeRegistrationDemands(new Map([['entry.mjs', 'import test from "node:test";\nif (' + literal + ' === ' + equivalent + ') test("leaf", () => {}); else missing();']]), 'entry.mjs');
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.deferred.length, 1, body);
  }
}
