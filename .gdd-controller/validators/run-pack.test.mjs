// Process designer: Rodney Willis
// The packed storage form of a goal test-run record (lib/run-pack.mjs): every
// lossless step reads back to exactly the record the writer built, a value a
// step cannot reproduce stays in its logical form, a file that is not exactly
// the packed form is refused `test_run_unreadable`, and the packed form of a
// large native run is a small fraction of the plain one.
//
// The opt-in test at the end replays real record files: set GDD_RUN_PACK_RECORDS
// to a directory of RUN-*.json files to pack and unpack each one and print its
// sizes and timings.
import './fixture-temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { deflateSync } from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fingerprint } from '../lib/core.mjs';
import { RunPackError, isPackedFile, packRecord, unpackRecord } from '../lib/run-pack.mjs';
import { nativeRuntimeReport, runtimeInstances } from '../lib/testruns.mjs';

const RUN_ID = 'RUN-20261018T010940Z-c40f0a4b';
const processRoot = fileURLToPath(new URL('../', import.meta.url));

/* ------------------------------------------------------------- fixtures */

function hex(label) {
  return fingerprint(label);
}

function viaDisk(value) {
  return JSON.parse(JSON.stringify(value));
}

function planOf(count) {
  return Array.from({ length: count }, (_, index) => {
    const leaf = { cwd: '/work/package-' + index, args: ['run', '--project', 'node'], cli: '/work/node_modules/vitest/vitest.mjs' };
    return { id: fingerprint(leaf), ...leaf };
  });
}

function nativeTest(leaf, file, project, name, outcome = 'pass', isolated = true) {
  return { id: fingerprint({ leaf, file, project, name }), leaf, file, project, name, outcome, isolated };
}

function countsOf(instances) {
  const counts = { leaves: 0, containers: 0, outcomes: { pass: 0, fail: 0, skip: 0, todo: 0 }, attribution: { bound: 0, unavailable: 0, ambiguous: 0, invalid: 0 } };
  for (const item of instances) {
    if (item.kind === 'container') counts.containers += 1;
    else {
      counts.leaves += 1;
      counts.outcomes[item.outcome] += 1;
      counts.attribution[item.binding.status] += 1;
    }
  }
  return counts;
}

/** A native invocation exactly as the writer builds it: instances come from the writer's own derivation. */
function nativeInvocation(invocationId, observation, extra = {}) {
  const instances = runtimeInstances(null, [], [], nativeRuntimeReport(observation), invocationId);
  return { invocation_id: invocationId, files: ['src/a.test.ts'], command: 'npx vitest run', exit_code: 0, signal: null,
    native_observation: observation, completion: observation.complete ? 'complete' : 'incomplete',
    report_validity: observation.complete ? 'valid' : 'invalid',
    reasons: observation.complete ? [] : ['results_unreadable: native report incomplete or retry identities differ'],
    verdict: observation.complete && !instances.some(item => item.outcome === 'fail') ? 'pass' : 'fail',
    instances, runtime_counts: countsOf(instances), ...extra };
}

function groupOf(results, invocations) {
  return { pattern: '**/*.test.ts', command: 'npx vitest run', results, completion: invocations[0].completion,
    verdict: invocations.every(item => item.verdict === 'pass') ? 'pass' : 'fail', invocations };
}

function recordOf(groups, extra = {}) {
  return { schema_version: '2.0', id: RUN_ID, kind: 'coarse', goal: 'GOAL-2026-10-example', commit: 'a'.repeat(40), dirty: false,
    started_at: '2026-10-18T01:09:40.000Z', duration_ms: 1500, groups, unconfigured: [],
    static_annotation_coverage: { declarations: 0, annotated: 0, unannotated: 0, explicit_none: 0, diagnostics: [] }, inputs: null, ...extra };
}

/** A node --test style invocation: containers, parents, a bound failure and a diagnostic. */
function nodeInvocation(invocationId) {
  const unbound = { status: 'unavailable', reason: 'no recognized registration at the reported position', candidates: [], source: null };
  const bound = { status: 'bound', reason: 'exact unique registration position', candidates: ['src/a.test.mjs:3:1'],
    source: { path: 'src/a.test.mjs', line: 3, column: 1, verifies: ['B-0123abcd'], annotation: 'behaviors', none_reason: null } };
  const instances = [
    { instance_id: invocationId + ':1', ordinal: 1, title: 'suite', outcome: 'pass', kind: 'container', parent_id: null, context: [], native_id: null, diagnostic: null, location: { file: 'src/a.test.mjs', line: 1, column: 1 }, binding: unbound },
    { instance_id: invocationId + ':2', ordinal: 2, title: 'case', outcome: 'fail', kind: 'test', parent_id: invocationId + ':1', context: ['suite'], native_id: null, diagnostic: 'AssertionError: expected 1\n    at src/a.test.mjs:3:1', location: { file: 'src/a.test.mjs', line: 3, column: 1 }, binding: bound },
    { instance_id: invocationId + ':3', ordinal: 3, title: 'other', outcome: 'todo', kind: 'test', parent_id: invocationId + ':1', context: ['suite'], native_id: 'n-3', diagnostic: null, location: null, binding: unbound },
  ];
  return { invocation_id: invocationId, files: ['src/a.test.mjs'], command: 'node --test src/a.test.mjs', exit_code: 1, signal: null,
    completion: 'complete', report_validity: 'valid', reasons: [], verdict: 'fail', instances, runtime_counts: countsOf(instances) };
}

function inputsOf(paths, environment = hex('environment')) {
  return { environment, files: Object.fromEntries(paths.map(path => [path, hex(path)])) };
}

/** A packed native record that exercises every step: derived instances, test rows, a deflated report and input rows. */
function richRecord() {
  const leaves = planOf(2);
  const tests = [
    nativeTest(leaves[0].id, 'src/a.test.ts', 'node', 'adds numbers'),
    nativeTest(leaves[0].id, 'src/a.test.ts', 'node', 'subtracts numbers', 'fail'),
    nativeTest(leaves[1].id, 'src/b.test.ts', '', 'parses', 'skip', false),
  ];
  const observation = { plan: leaves, complete: false, tests,
    rejected_reports: [{ leaf: leaves[1].id, raw: '{"complete":false}\n', reason: 'invalid native test identity' }] };
  return recordOf([groupOf('vitest', [nativeInvocation(RUN_ID + ':inv-1', observation)])], { inputs: inputsOf(['a/b.js', 'a/c.js', 'z.js']) });
}

function packedRich() {
  return viaDisk(packRecord(viaDisk(richRecord())));
}

const firstInvocation = file => file.body.groups[0].invocations[0];

/* -------------------------------------------------------------- helpers */

/** The record a plain file holds, packed, written and read back: equal in value and in fingerprint. */
function assertRoundTrip(logical) {
  const original = viaDisk(logical);
  const before = viaDisk(original);
  const packed = packRecord(original);
  assert.deepStrictEqual(original, before, 'packing must not modify its input');
  const unpacked = unpackRecord(viaDisk(packed));
  assert.deepStrictEqual(unpacked, original);
  assert.equal(fingerprint(unpacked), fingerprint(original));
  return viaDisk(packed);
}

/** `unpackRecord` refuses `file` with `test_run_unreadable`, and the message says why. */
function assertRefused(file, pattern, label = 'file') {
  let refusal = null;
  try {
    unpackRecord(file);
  } catch (error) {
    refusal = error;
  }
  assert.ok(refusal, label + ' was not refused');
  assert.ok(refusal instanceof RunPackError, label + ' raised ' + refusal);
  assert.equal(refusal.code, 'test_run_unreadable', label);
  assert.match(refusal.message, pattern, label);
}

/* ---------------------------------------------------- lossless round trips */

// verifies: B-8434a42f
test('a native run with rejected reports and an input snapshot reads back identically', () => {
  const [one, two] = planOf(2);
  const tests = [
    nativeTest(one.id, 'src/a.test.ts', 'node', 'adds numbers'),
    nativeTest(one.id, 'src/a.test.ts', 'node', 'subtracts numbers', 'fail'),
    nativeTest(one.id, 'src/a.test.ts', 'node', 'skipped here', 'skip', false),
    nativeTest(one.id, 'src/b.test.ts', 'node', 'in another file'),
    nativeTest(one.id, 'src/a.test.ts', 'node', 'back in the first file', 'todo'),
    nativeTest(two.id, 'src/a.test.ts', 'node', 'same file, other process'),
    nativeTest(two.id, 'src/a.test.ts', '', 'same file, other project'),
    nativeTest(two.id, 'src/ünïcode/测试.test.ts', 'node', 'names with ☃ and an astral 𝒳 character'),
  ];
  const observation = { plan: [one, two], complete: false, tests, full_files: [{ leaf: one.id, file: 'src/a.test.ts', project: 'node' }],
    rejected_reports: [
      { leaf: one.id, raw: JSON.stringify({ tests: Array.from({ length: 50 }, (_, index) => ({ name: 'case ' + index })) }, null, 2), reason: 'invalid native test identity' },
      { leaf: two.id, raw: null, reason: 'report file missing' },
      { leaf: two.id, raw: '', reason: 'empty report' },
      { leaf: two.id, raw: '﻿BOM, CRLF\r\n and 𝒳 😀 text', reason: 'not json' },
    ] };
  const logical = recordOf([groupOf('vitest', [nativeInvocation(RUN_ID + ':inv-1', observation)])], {
    inputs: inputsOf(['node_modules/a/index.js', 'node_modules/a/lib/x.js', 'src/a.ts', 'src/a.test.ts', 'src/ä/ß.ts', 'src/😀.ts', '10', '9', 'Z', '__proto__']) });
  const packed = assertRoundTrip(logical);

  assert.deepEqual(Object.keys(packed).sort(), ['body', 'storage']);
  assert.equal(packed.storage, 'packed-1');
  const invocation = firstInvocation(packed);
  assert.equal('instances' in invocation, false);
  assert.equal(invocation.instances_derived, true);
  assert.equal('tests' in invocation.native_observation, false);
  assert.deepEqual(invocation.native_observation.test_rows.map(row => row.slice(0, 4)), [
    [0, 'src/a.test.ts', 'node', true], [0, 'src/a.test.ts', 'node', false], [0, 'src/b.test.ts', 'node', true],
    [0, 'src/a.test.ts', 'node', true], [1, 'src/a.test.ts', 'node', true], [1, 'src/a.test.ts', '', true], [1, 'src/ünïcode/测试.test.ts', 'node', true]]);
  assert.deepEqual(invocation.native_observation.test_rows[0][4], [['adds numbers', 'pass'], ['subtracts numbers', 'fail']]);
  const reports = invocation.native_observation.rejected_reports;
  assert.equal('raw' in reports[0], false);
  assert.equal(reports[0].raw_deflated[0], Buffer.byteLength(logical.groups[0].invocations[0].native_observation.rejected_reports[0].raw));
  assert.equal(reports[1].raw, null);
  assert.equal('raw_deflated' in reports[1], false);
  assert.ok(reports[2].raw_deflated);
  assert.ok(reports[3].raw_deflated);
  assert.deepEqual(packed.body.inputs.file_rows.map(([shared, suffix]) => [shared, suffix]), [
    [0, '10'], [0, '9'], [0, 'Z'], [0, '__proto__'], [0, 'node_modules/a/index.js'], [15, 'lib/x.js'], [0, 'src/a.test.ts'], [7, 's'], [4, 'ä/ß.ts'], [4, '😀.ts']]);
  assert.ok(packed.body.inputs.file_rows.every(row => /^[A-Za-z0-9_-]{43}$/.test(row[2])));
  assert.equal('files' in packed.body.inputs, false);
  assert.equal(packed.body.inputs.environment, logical.inputs.environment);
  assert.ok(Object.hasOwn(unpackRecord(packed).inputs.files, '__proto__'));
});

// verifies: B-8434a42f
test('a node --test style run keeps its instances and packs its input snapshot', () => {
  const logical = recordOf([{ pattern: 'src/**/*.test.mjs', command: 'node --test {files}', results: 'node', completion: 'complete', verdict: 'fail',
    invocations: [nodeInvocation(RUN_ID + ':inv-1')] }], {
    inputs: inputsOf(['src/a.test.mjs', 'src/a.mjs', 'package.json']) });
  const packed = assertRoundTrip(logical);
  const invocation = firstInvocation(packed);
  assert.equal(invocation.instances.length, 3);
  assert.equal('instances_derived' in invocation, false);
  assert.deepEqual(packed.body.inputs.file_rows.map(row => row[1]), ['package.json', 'src/a.mjs', 'test.mjs']);
  assert.deepEqual(packed.body.inputs.file_rows.map(row => row[0]), [0, 0, 6]);
});

// verifies: B-8434a42f
test('a retry composite packs both its observation and its fresh observation', () => {
  const [one, two] = planOf(2);
  const parentTests = [nativeTest(one.id, 'src/a.test.ts', 'node', 'adds'), nativeTest(two.id, 'src/b.test.ts', 'node', 'parses')];
  const fresh = { plan: [one, two], complete: true, tests: [nativeTest(two.id, 'src/b.test.ts', 'node', 'parses')], full_files: [{ leaf: two.id, file: 'src/b.test.ts', project: 'node' }] };
  const composite = { plan: [one, two], complete: true, tests: parentTests, file_inventory_complete: true,
    full_files: [{ leaf: one.id, file: 'src/a.test.ts', project: 'node' }, { leaf: two.id, file: 'src/b.test.ts', project: 'node' }],
    legacy: { provenance: { commit: 'b'.repeat(40), run_blob: 'c'.repeat(40), log_blob: 'd'.repeat(40), basis: 'git-retained-terminal-summaries; no historical environment or input snapshot' },
      summaries: [{ leaf: one.id, version: '4.0.1', files: { passed: 1, failed: 0, skipped: 0, todo: 0 }, tests: { passed: 1, failed: 0, skipped: 0, todo: 0 } }] } };
  const invocation = nativeInvocation(RUN_ID + ':inv-1', composite, {
    rerun_of: { run_id: 'RUN-20261017T030025Z-c5d59f47', invocation_id: 'RUN-20261017T030025Z-c5d59f47:inv-1' },
    native_fresh: fresh, native_selected: [fingerprint({ leaf: two.id, file: 'src/b.test.ts', project: 'node' })], scope_fingerprint: hex('scope') });
  const packed = assertRoundTrip(recordOf([groupOf('vitest', [invocation])], { inputs: inputsOf(['src/a.test.ts', 'src/b.test.ts']) }));
  const stored = firstInvocation(packed);
  assert.equal(stored.instances_derived, true);
  assert.equal(stored.native_observation.test_rows.length, 2);
  assert.equal(stored.native_fresh.test_rows.length, 1);
  assert.equal('tests' in stored.native_fresh, false);
  assert.deepEqual(stored.native_observation.legacy, composite.legacy);
  assert.deepEqual(stored.rerun_of, invocation.rerun_of);
});

// verifies: B-8434a42f
test('a targeted run with a reused invocation, no instances and no input snapshot reads back identically', () => {
  const reused = { ...nodeInvocation(RUN_ID + ':inv-2'), reused_from: { run_id: 'RUN-20261017T030025Z-c5d59f47', invocation_id: 'RUN-20261017T030025Z-c5d59f47:inv-1' }, scope_fingerprint: hex('scope') };
  const exit = { invocation_id: RUN_ID + ':inv-3', files: ['scripts/check.sh'], command: 'sh scripts/check.sh', exit_code: 0, signal: null, completion: 'coarse', report_validity: 'unavailable', reasons: [], verdict: 'pass', instances: [], runtime_counts: countsOf([]) };
  const logical = recordOf([
    { pattern: 'src/**/*.test.mjs', command: 'node --test {files}', results: 'node', completion: 'complete', verdict: 'fail', invocations: [nodeInvocation(RUN_ID + ':inv-1'), reused] },
    { pattern: 'scripts/*.sh', command: 'sh {files}', results: 'exit', completion: 'coarse', verdict: 'pass', invocations: [exit] },
  ], { kind: 'targeted', unconfigured: ['docs/readme.md'] });
  const packed = assertRoundTrip(logical);
  assert.equal(packed.body.inputs, null);
  assert.equal(packed.body.groups[1].invocations[0].instances.length, 0);
  const withoutInputs = { ...logical };
  delete withoutInputs.inputs;
  assertRoundTrip(withoutInputs);
});

// verifies: B-8434a42f
test('derived instances are exactly what the writer builds for a complete and an incomplete observation', () => {
  const [leaf] = planOf(1);
  const add = nativeTest(leaf.id, 'src/a.test.ts', 'node', 'adds');
  const skip = nativeTest(leaf.id, 'src/a.test.ts', 'node', 'skips', 'skip');
  const instance = (ordinal, test, binding) => ({ instance_id: RUN_ID + ':inv-1:' + ordinal, ordinal, title: test.name, outcome: test.outcome, kind: 'test',
    parent_id: null, context: [leaf.id, 'node'], native_id: test.id, diagnostic: null, location: { file: 'src/a.test.ts' }, binding });
  const complete = { status: 'unavailable', reason: 'runner reported a result without a source registration', candidates: [], source: null };
  const incomplete = { status: 'invalid', reason: 'report is not valid and complete', candidates: [], source: null };
  for (const [observationComplete, binding] of [[true, complete], [false, incomplete]]) {
    const observation = { plan: [leaf], complete: observationComplete, tests: [add, skip], full_files: [{ leaf: leaf.id, file: 'src/a.test.ts', project: 'node' }],
      ...(observationComplete ? {} : { rejected_reports: [{ leaf: leaf.id, raw: null, reason: 'missing' }] }) };
    const literal = [instance(1, add, binding), instance(2, skip, binding)];
    const invocation = { ...nativeInvocation(RUN_ID + ':inv-1', observation), instances: literal };
    const packed = assertRoundTrip(recordOf([groupOf('vitest', [invocation])]));
    assert.equal(firstInvocation(packed).instances_derived, true, 'the writer derivation changed: packed records written before it would no longer read back');
    assert.deepStrictEqual(unpackRecord(packed).groups[0].invocations[0].instances, literal);
  }
});

/* ------------------------------------------------ values that stay logical */

// verifies: B-8434a42f
test('instances that are not exactly the derivation are kept as they are', () => {
  const [leaf] = planOf(1);
  const observation = { plan: [leaf], complete: true, tests: [nativeTest(leaf.id, 'src/a.test.ts', 'node', 'adds'), nativeTest(leaf.id, 'src/a.test.ts', 'node', 'subtracts', 'fail')] };
  const derived = nativeInvocation(RUN_ID + ':inv-1', observation).instances;
  const variants = {
    'a changed title': derived.map((item, index) => index ? { ...item, title: 'something else' } : item),
    'a missing instance': derived.slice(1),
    'an extra instance': [...derived, { ...derived[0], ordinal: 3, instance_id: RUN_ID + ':inv-1:3' }],
    'reordered instances': [...derived].reverse(),
    'a different binding': derived.map(item => ({ ...item, binding: { ...item.binding, reason: 'a reason the writer never gives' } })),
    'an extra field': derived.map(item => ({ ...item, extra: true })),
    'a diagnostic': derived.map(item => ({ ...item, diagnostic: 'AssertionError' })),
    'no instances': [],
  };
  for (const [label, instances] of Object.entries(variants)) {
    const invocation = { ...nativeInvocation(RUN_ID + ':inv-1', observation), instances };
    const packed = assertRoundTrip(recordOf([groupOf('vitest', [invocation])]));
    assert.equal('instances_derived' in firstInvocation(packed), false, label);
    assert.deepStrictEqual(firstInvocation(packed).instances, instances, label);
    assert.ok(firstInvocation(packed).native_observation.test_rows, label + ': the tests are still packed');
  }
  const mixed = recordOf([groupOf('vitest', [nativeInvocation(RUN_ID + ':inv-1', observation), { ...nativeInvocation(RUN_ID + ':inv-2', observation), instances: [] }])]);
  const packed = assertRoundTrip(mixed);
  assert.equal(packed.body.groups[0].invocations[0].instances_derived, true);
  assert.equal('instances_derived' in packed.body.groups[0].invocations[1], false);
  assert.deepEqual(packed.body.groups[0].invocations[1].instances, []);
});

// verifies: B-8434a42f
test('tests whose identity cannot be rebuilt are kept as they are, and so is anything else unexpected', () => {
  const [one, two] = planOf(2);
  const good = nativeTest(one.id, 'src/a.test.ts', 'node', 'adds');
  const variants = {
    'a stored id that is not the fingerprint': { ...good, id: hex('other') },
    'a leaf outside the plan': nativeTest(hex('unplanned'), 'src/a.test.ts', 'node', 'adds'),
    'an extra key': { ...good, extra: 1 },
    'a missing key': (({ isolated, ...rest }) => rest)(good),
    'a name that is not text': { ...good, name: 5 },
    'an outcome outside the closed set': { ...good, outcome: 'weird' },
    'a flag that is not boolean': { ...good, isolated: 'yes' },
    'a test that is not an object': null,
  };
  for (const [label, odd] of Object.entries(variants)) {
    const observation = { plan: [one, two], complete: true, tests: [good, odd] };
    const invocation = { ...nativeInvocation(RUN_ID + ':inv-1', { plan: [one, two], complete: true, tests: [good] }), native_observation: observation, instances: [] };
    const packed = assertRoundTrip(recordOf([groupOf('vitest', [invocation])]));
    assert.equal('test_rows' in firstInvocation(packed).native_observation, false, label);
    assert.deepStrictEqual(firstInvocation(packed).native_observation.tests, observation.tests, label);
  }
  for (const [label, observation] of Object.entries({
    'no tests list': { plan: [one], complete: true },
    'tests that are not a list': { plan: [one], complete: true, tests: 'none' },
    'no plan': { complete: true, tests: [good] },
  })) {
    const invocation = { ...nativeInvocation(RUN_ID + ':inv-1', { plan: [one], complete: true, tests: [] }), native_observation: observation, instances: [] };
    const packed = assertRoundTrip(recordOf([groupOf('vitest', [invocation])]));
    assert.equal('test_rows' in firstInvocation(packed).native_observation, false, label);
    assert.equal('instances_derived' in firstInvocation(packed), false, label);
  }
});

// verifies: B-8434a42f
test('an empty tests list packs to no rows and reads back as an empty list', () => {
  const [leaf] = planOf(1);
  const observation = { plan: [leaf], complete: true, tests: [], empty_leaves: [leaf.id] };
  const packed = assertRoundTrip(recordOf([groupOf('vitest', [nativeInvocation(RUN_ID + ':inv-1', observation)])]));
  assert.deepEqual(firstInvocation(packed).native_observation.test_rows, []);
  assert.equal(firstInvocation(packed).instances_derived, true);
});

// verifies: B-8434a42f
test('an input snapshot that is not made of lowercase SHA-256 hashes is kept as it is', () => {
  for (const hash of ['A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), 5, null, 'not a hash']) {
    const logical = recordOf([groupOf('exit', [nodeInvocation(RUN_ID + ':inv-1')])], { inputs: { environment: hex('e'), files: { 'a.js': hex('a'), 'b.js': hash } } });
    const packed = assertRoundTrip(logical);
    assert.deepStrictEqual(packed.body.inputs, logical.inputs, String(hash));
  }
  const empty = assertRoundTrip(recordOf([groupOf('exit', [nodeInvocation(RUN_ID + ':inv-1')])], { inputs: { environment: hex('e'), files: {} } }));
  assert.deepStrictEqual(empty.body.inputs.file_rows, []);
  for (const odd of [{ environment: hex('e') }, { environment: hex('e'), files: ['a.js'] }, { environment: hex('e'), files: 'a.js' }, 'inputs', 7]) {
    const packed = assertRoundTrip(recordOf([groupOf('exit', [nodeInvocation(RUN_ID + ':inv-1')])], { inputs: odd }));
    assert.deepStrictEqual(packed.body.inputs, odd);
  }
});

// verifies: B-8434a42f
test('report text with a lone surrogate cannot be deflated losslessly and is kept as it is', () => {
  const [leaf] = planOf(1);
  const raw = 'before \uD800 after';
  const observation = { plan: [leaf], complete: false, tests: [], rejected_reports: [{ leaf: leaf.id, raw, reason: 'unreadable' }, { leaf: leaf.id, raw: 'fine', reason: 'unreadable' }] };
  const packed = assertRoundTrip(recordOf([groupOf('vitest', [nativeInvocation(RUN_ID + ':inv-1', observation)])]));
  const [lone, fine] = firstInvocation(packed).native_observation.rejected_reports;
  assert.equal(lone.raw, raw);
  assert.equal('raw_deflated' in lone, false);
  assert.ok(fine.raw_deflated);
});

// verifies: B-8434a42f
test('parts of a record that no step recognizes pass through untouched', () => {
  for (const odd of [
    recordOf([]),
    recordOf('not a list'),
    recordOf([null, 'group', { invocations: 'none' }, { invocations: [null, 4, 'x', { native_observation: 'no', native_fresh: null }] }]),
  ]) assertRoundTrip(odd);
  assertRoundTrip({ schema_version: '1.0', id: RUN_ID, kind: 'all', tests: [] });
  assert.throws(() => packRecord(null), RunPackError);
  assert.throws(() => packRecord([]), RunPackError);
  assert.throws(() => packRecord('record'), RunPackError);
});

// verifies: B-8434a42f
test('a record that already uses a name the packed form reserves cannot read back equal, so the writer notices', () => {
  const clash = viaDisk(richRecord());
  clash.groups[0].invocations[0].native_observation.test_rows = 'taken';
  const unpacked = unpackRecord(viaDisk(packRecord(clash)));
  assert.notDeepEqual(unpacked, clash);
  const raw = viaDisk(richRecord());
  raw.groups[0].invocations[0].native_observation.rejected_reports[0].raw_deflated = 'taken';
  assert.notDeepEqual(unpackRecord(viaDisk(packRecord(raw))), raw);
  const inputs = viaDisk(richRecord());
  inputs.inputs.file_rows = 'taken';
  assert.notDeepEqual(unpackRecord(viaDisk(packRecord(inputs))), inputs);
  const derived = viaDisk(richRecord());
  derived.groups[0].invocations[0].instances_derived = false;
  assert.notDeepEqual(unpackRecord(viaDisk(packRecord(derived))), derived);
});

/* ---------------------------------------------------------------- routing */

// verifies: B-69856dc1
test('isPackedFile claims every object that names a storage form and nothing else', () => {
  assert.equal(isPackedFile({ storage: 'packed-1', body: {} }), true);
  assert.equal(isPackedFile({ storage: 'packed-9' }), true);
  assert.equal(isPackedFile({ storage: undefined }), true);
  assert.equal(isPackedFile({ storage: null, body: {} }), true);
  assert.equal(isPackedFile(JSON.parse('{"storage":"anything"}')), true);
  assert.equal(isPackedFile(richRecord()), false);
  assert.equal(isPackedFile(packRecord(richRecord())), true);
  for (const other of [null, undefined, 'storage', 5, true, [], ['storage'], {}, { body: {} }, { Storage: 'packed-1' }]) assert.equal(isPackedFile(other), false);
  assert.equal(isPackedFile(Object.create({ storage: 'inherited' })), false);
});

/* --------------------------------------------------------------- refusals */

// verifies: B-69856dc1
test('a small crafted file cannot expand past what one record may hold', () => {
  const fileWith = body => ({ storage: 'packed-1', body });
  const invocation = extra => ({ invocation_id: RUN_ID + ':inv-1', native_observation: { plan: [{ id: hex('leaf') }], complete: true, ...extra } });
  // Reports whose stated text adds up past the record limit are refused before any of it is inflated.
  const report = { leaf: hex('leaf'), reason: 'invalid native test identity', raw_deflated: [100 * 1024 * 1024, 'AAAA'] };
  assert.throws(() => unpackRecord(fileWith({ groups: [{ invocations: [invocation({ rejected_reports: [report, report, report] })] }] })),
    error => error instanceof RunPackError && /state 314572800 bytes of text, over the 268435456 byte limit for a record/.test(error.message));
  // More tests than a record may hold.
  const pairs = Array.from({ length: 500001 }, () => ['', 'pass']);
  assert.throws(() => unpackRecord(fileWith({ groups: [{ invocations: [invocation({ test_rows: [[0, 'a.test.js', 'node', true, pairs]] })] }] })),
    error => error instanceof RunPackError && /more than 500000 tests in all/.test(error.message));
  const half = pairs.slice(0, 250001);
  assert.throws(() => unpackRecord(fileWith({ groups: [{ invocations: [invocation({ test_rows: [[0, 'a.test.js', 'node', true, half], [0, 'b.test.js', 'node', true, half]] })] }] })),
    error => error instanceof RunPackError && /more than 500000 tests in all/.test(error.message), 'the limit is for the whole record, not one row');
  // A path that grows one character per row is cut at the path limit, not expanded without end.
  const rows = [[0, 'a', 'A'.repeat(43)]];
  for (let length = 1; length <= 4097; length++) rows.push([length, 'a', 'A'.repeat(43)]);
  assert.throws(() => unpackRecord(fileWith({ inputs: { environment: hex('e'), file_rows: rows } })),
    error => error instanceof RunPackError && /characters, over the 4096 character limit/.test(error.message));
});

// verifies: B-69856dc1
test('the unmodified packed fixture is itself readable', () => {
  assert.deepStrictEqual(unpackRecord(packedRich()), viaDisk(richRecord()));
});

// verifies: B-69856dc1
test('a file that is not exactly the packed storage form is refused', () => {
  const cases = [
    ['a storage form other than packed-1', f => { f.storage = 'packed-2'; }, /storage is "packed-2", not "packed-1"/],
    ['a missing storage form', f => { delete f.storage; }, /storage is undefined/],
    ['a null storage form', f => { f.storage = null; }, /storage is null/],
    ['a storage form of another type', f => { f.storage = 1; }, /storage is 1/],
    ['a key beyond storage and body', f => { f.extra = 1; }, /not exactly storage and body/],
    ['no body', f => { delete f.body; }, /not exactly storage and body/],
    ['a body that is null', f => { f.body = null; }, /body is not an object/],
    ['a body that is a list', f => { f.body = []; }, /body is not an object/],
    ['a body that is text', f => { f.body = 'text'; }, /body is not an object/],
  ];
  for (const [label, change, pattern] of cases) {
    const file = packedRich();
    change(file);
    assertRefused(file, pattern, label);
  }
  for (const other of [null, undefined, [], 'packed-1', 7, true]) assertRefused(other, /not a JSON object/);
  assertRefused(richRecord(), /storage is undefined/);
});

// verifies: B-69856dc1
test('derived instances are refused unless they can be derived', () => {
  const cases = [
    ['instances_derived false', i => { i.instances_derived = false; }, /instances_derived is not true/],
    ['instances_derived as text', i => { i.instances_derived = 'true'; }, /instances_derived is not true/],
    ['instances_derived as a number', i => { i.instances_derived = 1; }, /instances_derived is not true/],
    ['instances beside instances_derived', i => { i.instances = []; }, /both instances and instances_derived/],
    ['no native observation', i => { delete i.native_observation; }, /derives instances without/],
    ['a native observation that is not an object', i => { i.native_observation = null; }, /derives instances without/],
    ['no invocation id', i => { delete i.invocation_id; }, /derives instances without/],
    ['an invocation id that is not text', i => { i.invocation_id = 7; }, /derives instances without/],
    ['an observation with no tests to derive from', i => { delete i.native_observation.test_rows; }, /derives instances without/],
  ];
  for (const [label, change, pattern] of cases) {
    const file = packedRich();
    change(firstInvocation(file));
    assertRefused(file, pattern, label);
  }
});

// verifies: B-69856dc1
test('packed test rows are refused unless every row is exactly the packed shape', () => {
  const observation = file => firstInvocation(file).native_observation;
  const cases = [
    ['rows that are not a list', o => { o.test_rows = {}; }, /test_rows is not an array/],
    ['rows as text', o => { o.test_rows = 'rows'; }, /test_rows is not an array/],
    ['tests beside test_rows', o => { o.tests = []; }, /both tests and test_rows/],
    ['no plan to resolve against', o => { delete o.plan; }, /no plan to resolve/],
    ['a plan that is not a list', o => { o.plan = {}; }, /no plan to resolve/],
    ['a row that is not a list', o => { o.test_rows[0] = {}; }, /test_rows\[0\] is not \[leaf index/],
    ['a row with four members', o => { o.test_rows[0].pop(); }, /test_rows\[0\] is not \[leaf index/],
    ['a row with six members', o => { o.test_rows[0].push(1); }, /test_rows\[0\] is not \[leaf index/],
    ['a leaf index past the plan', o => { o.test_rows[0][0] = o.plan.length; }, /leaf index 2, outside the 2 process plan/],
    ['a negative leaf index', o => { o.test_rows[0][0] = -1; }, /leaf index -1/],
    ['a fractional leaf index', o => { o.test_rows[0][0] = 0.5; }, /leaf index 0.5/],
    ['a leaf index that is text', o => { o.test_rows[0][0] = '0'; }, /leaf index "0"/],
    ['a leaf index that is null', o => { o.test_rows[0][0] = null; }, /leaf index null/],
    ['a leaf index beyond safe integers', o => { o.test_rows[0][0] = 2 ** 60; }, /outside the 2 process plan/],
    ['a leaf id instead of an index', o => { o.test_rows[0][0] = o.plan[0].id; }, /leaf index "/],
    ['a plan entry with no id', o => { delete o.plan[0].id; }, /outside the 2 process plan/],
    ['a file that is not text', o => { o.test_rows[0][1] = 5; }, /wrong type/],
    ['a project that is not text', o => { o.test_rows[0][2] = null; }, /wrong type/],
    ['an isolation flag that is text', o => { o.test_rows[0][3] = 'true'; }, /wrong type/],
    ['an isolation flag that is a number', o => { o.test_rows[0][3] = 1; }, /wrong type/],
    ['tests that are not a list', o => { o.test_rows[0][4] = 'tests'; }, /wrong type/],
    ['a test that is not a list', o => { o.test_rows[0][4][0] = 'adds numbers'; }, /not \[name, outcome\]/],
    ['a test with one member', o => { o.test_rows[0][4][0] = ['adds numbers']; }, /not \[name, outcome\]/],
    ['a test with three members', o => { o.test_rows[0][4][0] = ['adds numbers', 'pass', 'extra']; }, /not \[name, outcome\]/],
    ['a test name that is not text', o => { o.test_rows[0][4][0][0] = 5; }, /not \[name, outcome\]/],
    ['an outcome outside the closed set', o => { o.test_rows[0][4][0][1] = 'passed'; }, /outcome "passed", outside pass, fail, skip, todo/],
    ['an upper case outcome', o => { o.test_rows[0][4][0][1] = 'PASS'; }, /outcome "PASS"/],
    ['an outcome that is null', o => { o.test_rows[0][4][0][1] = null; }, /outcome null/],
    ['an outcome that is a number', o => { o.test_rows[0][4][0][1] = 1; }, /outcome 1/],
  ];
  for (const [label, change, pattern] of cases) {
    const file = packedRich();
    change(observation(file));
    assertRefused(file, pattern, label);
  }
  const fresh = packedRich();
  firstInvocation(fresh).native_fresh = { plan: planOf(1), complete: true, test_rows: [[3, 'a.ts', '', true, []]] };
  assertRefused(fresh, /native_fresh.test_rows\[0\] names leaf index 3/);
});

// verifies: B-69856dc1
test('every outcome the schema allows is accepted and nothing else is', () => {
  const schema = JSON.parse(readFileSync(join(processRoot, 'schemas/test-run.schema.json'), 'utf8'));
  const allowed = schema.$defs.native_observation.properties.tests.items.properties.outcome.enum;
  assert.deepEqual(allowed, ['pass', 'fail', 'skip', 'todo']);
  for (const outcome of allowed) {
    const file = packedRich();
    firstInvocation(file).native_observation.test_rows[0][4][0][1] = outcome;
    delete firstInvocation(file).instances_derived;
    firstInvocation(file).instances = [];
    assert.equal(unpackRecord(file).groups[0].invocations[0].native_observation.tests[0].outcome, outcome);
  }
});

// verifies: B-69856dc1
test('deflated report text is refused unless it inflates to exactly what it states', () => {
  const report = file => firstInvocation(file).native_observation.rejected_reports[0];
  const deflate = bytes => deflateSync(bytes).toString('base64');
  const text = Buffer.from('{"complete":false}\n');
  const good = [text.length, deflate(text)];
  const cases = [
    ['a pair that is not a list', r => { r.raw_deflated = 'text'; }, /raw_deflated is not \[byte length, base64\]/],
    ['a pair with one member', r => { r.raw_deflated = [3]; }, /is not \[byte length, base64\]/],
    ['a pair with three members', r => { r.raw_deflated = [...good, 1]; }, /is not \[byte length, base64\]/],
    ['a negative length', r => { r.raw_deflated = [-1, good[1]]; }, /wrong type/],
    ['a fractional length', r => { r.raw_deflated = [1.5, good[1]]; }, /wrong type/],
    ['a length that is text', r => { r.raw_deflated = ['19', good[1]]; }, /wrong type/],
    ['data that is not text', r => { r.raw_deflated = [text.length, 5]; }, /wrong type/],
    ['a length over the limit', r => { r.raw_deflated = [256 * 1024 * 1024 + 1, good[1]]; }, /over the 268435456 byte limit/],
    ['data that is not base64', r => { r.raw_deflated = [text.length, '***not base64***']; }, /not canonical base64/],
    ['base64 with its last character cut off', r => { r.raw_deflated = [text.length, good[1].slice(0, -1)]; }, /not canonical base64/],
    ['base64 broken by a line break', r => { r.raw_deflated = [text.length, good[1].slice(0, 8) + '\n' + good[1].slice(8)]; }, /not canonical base64/],
    ['bytes after the end of the deflate stream', r => { r.raw_deflated = [text.length, Buffer.concat([Buffer.from(good[1], 'base64'), Buffer.from('trailing')]).toString('base64')]; }, /bytes after the end of its deflate stream/],
    ['a second deflate stream after the first', r => { r.raw_deflated = [text.length, Buffer.concat([Buffer.from(good[1], 'base64'), Buffer.from(good[1], 'base64')]).toString('base64')]; }, /bytes after the end of its deflate stream/],
    ['base64 of bytes that are not deflate',r => { r.raw_deflated = [3, Buffer.from('abc').toString('base64')]; }, /does not inflate/],
    ['data that is empty', r => { r.raw_deflated = [0, '']; }, /does not inflate/],
    ['a deflate stream cut short', r => { r.raw_deflated = [text.length, deflate(text).slice(0, 8)]; }, /not canonical base64|does not inflate/],
    ['a length longer than the text', r => { r.raw_deflated = [text.length + 1, good[1]]; }, /inflates to 19 bytes, not its stated 20/],
    ['a length shorter than the text', r => { r.raw_deflated = [text.length - 1, good[1]]; }, /inflates to more than its stated 18 bytes/],
    ['a zero length for text', r => { r.raw_deflated = [0, good[1]]; }, /inflates to more than its stated 0 bytes/],
    ['text beside deflated text', r => { r.raw = 'text'; }, /both raw and raw_deflated/],
    ['bytes that are not UTF-8', r => { r.raw_deflated = [3, deflate(Buffer.from([0xff, 0xfe, 0xfd]))]; }, /not UTF-8/],
  ];
  for (const [label, change, pattern] of cases) {
    const file = packedRich();
    change(report(file));
    assertRefused(file, pattern, label);
  }
  const empty = packedRich();
  report(empty).raw_deflated = [0, deflate(Buffer.alloc(0))];
  assert.equal(unpackRecord(empty).groups[0].invocations[0].native_observation.rejected_reports[0].raw, '');
});

// verifies: B-69856dc1
test('deflated report text cannot expand beyond what it states', () => {
  const file = packedRich();
  const bomb = deflateSync(Buffer.alloc(64 * 1024 * 1024)).toString('base64');
  firstInvocation(file).native_observation.rejected_reports[0].raw_deflated = [1000, bomb];
  const started = performance.now();
  assertRefused(file, /inflates to more than its stated 1000 bytes/);
  assert.ok(performance.now() - started < 5000, 'the output limit must stop the inflation early');
});

// verifies: B-69856dc1
test('packed input rows are refused unless they are path-sorted, prefix-coded and carry canonical hashes', () => {
  const inputs = file => file.body.inputs;
  const row = file => inputs(file).file_rows;
  const cases = [
    ['rows that are not a list', f => { inputs(f).file_rows = {}; }, /file_rows is not an array/],
    ['files beside file_rows', f => { inputs(f).files = {}; }, /both files and file_rows/],
    ['a row that is not a list', f => { row(f)[1] = 'a/c.js'; }, /file_rows\[1\] is not \[shared prefix length/],
    ['a row with two members', f => { row(f)[1].pop(); }, /file_rows\[1\] is not/],
    ['a row with four members', f => { row(f)[1].push(1); }, /file_rows\[1\] is not/],
    ['a shared length past the previous path', f => { row(f)[1][0] = 7; }, /shares 7 characters with a previous path of 6/],
    ['a negative shared length', f => { row(f)[1][0] = -1; }, /shares -1/],
    ['a fractional shared length', f => { row(f)[1][0] = 1.5; }, /shares 1.5/],
    ['a shared length that is text', f => { row(f)[1][0] = '2'; }, /shares "2"/],
    ['a shared length on the first row', f => { row(f)[0][0] = 1; }, /shares 1 characters with a previous path of 0/],
    ['a path suffix that is not text', f => { row(f)[1][1] = 5; }, /path suffix is not a string/],
    ['a hash that is not text', f => { row(f)[1][2] = 5; }, /not a canonical 43 character base64url/],
    ['a hash that is too short', f => { row(f)[1][2] = row(f)[1][2].slice(1); }, /not a canonical 43 character base64url/],
    ['a hash that is too long', f => { row(f)[1][2] += 'A'; }, /not a canonical 43 character base64url/],
    ['a hash in hex', f => { row(f)[1][2] = hex('a/c.js'); }, /not a canonical 43 character base64url/],
    ['a hash with a base64 character outside base64url', f => { row(f)[1][2] = row(f)[1][2].slice(0, 42) + '+'; }, /not a canonical 43 character base64url/],
    ['a path that repeats the previous one', f => { row(f)[1][0] = 6; row(f)[1][1] = ''; }, /does not follow the previous path/],
    ['a path that sorts before the previous one', f => { row(f)[2] = [0, 'A.js', row(f)[2][2]]; }, /does not follow the previous path/],
  ];
  for (const [label, change, pattern] of cases) {
    const file = packedRich();
    change(file);
    assertRefused(file, pattern, label);
  }
  // The last of 43 base64url characters carries 4 data bits and 2 padding bits that must be zero:
  // another character with the same data bits decodes to the same hash but is not what the writer writes.
  const strayBits = packedRich();
  const original = row(strayBits)[1][2];
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const sameData = alphabet[alphabet.indexOf(original.at(-1)) + 1];
  assert.equal(Buffer.from(original.slice(0, 42) + sameData, 'base64url').toString('hex'), Buffer.from(original, 'base64url').toString('hex'));
  row(strayBits)[1][2] = original.slice(0, 42) + sameData;
  assertRefused(strayBits, /not a canonical 43 character base64url/);
});

/* ------------------------------------------------------------ module loading */

// verifies: B-8434a42f
test('the packing module and the run writer module load in either order', () => {
  const pack = pathToFileURL(join(processRoot, 'lib/run-pack.mjs')).href;
  const runs = pathToFileURL(join(processRoot, 'lib/testruns.mjs')).href;
  const [leaf] = planOf(1);
  const record = recordOf([groupOf('vitest', [nativeInvocation(RUN_ID + ':inv-1', { plan: [leaf], complete: true, tests: [] })])]);
  const script = 'const [first, text] = process.argv.slice(1); await import(first); const mod = await import(' + JSON.stringify(pack) + ');'
    + ' const record = JSON.parse(text); const packed = mod.packRecord(record);'
    + ' if (packed.body.groups[0].invocations[0].instances_derived !== true) throw Error("instances not derived");'
    + ' const back = mod.unpackRecord(JSON.parse(JSON.stringify(packed)));'
    + ' if (JSON.stringify(back.groups[0].invocations[0].instances) !== "[]") throw Error("instances not rebuilt");';
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  for (const first of [pack, runs]) {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script, first, JSON.stringify(record)], { encoding: 'utf8', env });
    assert.equal(result.status, 0, first + ': ' + result.stderr);
  }
});

/* -------------------------------------------------------------------- size */

/** Deterministic pseudo-random numbers so the large fixture is the same on every run. */
function randomSource(seed) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const AREAS = ['renderer', 'parser', 'bridge', 'selection', 'clipboard', 'history', 'toolbar', 'schema', 'importer', 'exporter'];
const BEHAVIOURS = ['keeps the cursor inside the block', 'restores the previous selection', 'rejects a malformed web address', 'preserves nested quotes in order',
  'reports the position of the first error', 'falls back to plain text for an unknown tag', 'does not mutate the document it is given', 'handles an empty selection'];

function testNameFor(fileNumber, caseNumber) {
  const area = AREAS[fileNumber % AREAS.length];
  return `${area} module ${fileNumber} — ${BEHAVIOURS[caseNumber % BEHAVIOURS.length]} when the input is the ${caseNumber}th variant of the upstream fixture`;
}

/** About `bytes` of compact reporter JSON for one process, tests in file order with absolute paths: what a rejected report holds. */
function reporterText(bytes, leaf, offset) {
  const tests = [];
  let length = 0;
  for (let index = 0; length < bytes; index += 1) {
    const fileNumber = offset + Math.floor(index / 50);
    const entry = { file: `/Users/dev/work/app/packages/package-${fileNumber % 40}/src/${AREAS[fileNumber % AREAS.length]}/module-${fileNumber}.test.ts`, project: '',
      name: testNameFor(fileNumber, index), isolated: true, outcome: 'pass' };
    tests.push(entry);
    length += JSON.stringify(entry).length + 1;
  }
  return JSON.stringify({ leaf, complete: true, tests });
}

/** Paths in the proportions of a real snapshot: most under node_modules, an average length near 70. */
function inputPaths(count, random) {
  const paths = new Set();
  while (paths.size < count) {
    const number = Math.floor(random() * 1e9);
    const area = AREAS[number % AREAS.length];
    paths.add(random() < 0.65
      ? `node_modules/.pnpm/pkg-${number % 1500}@1.${number % 7}.0/node_modules/pkg-${number % 1500}/${area}/chunk-${number}.js`
      : `packages/package-${number % 40}/src/${area}/module-${number}.ts`);
  }
  return [...paths];
}

/** 20,000 passing tests, three rejected reports of about 2 MB each and a 50,000 file input snapshot. */
function largeNativeRecord() {
  const random = randomSource(20261018);
  const leaves = planOf(8);
  const tests = Array.from({ length: 20000 }, (_, index) => {
    const fileNumber = Math.floor(index / 50);
    return nativeTest(leaves[fileNumber % leaves.length].id, `packages/package-${fileNumber % 40}/src/${AREAS[fileNumber % AREAS.length]}/module-${fileNumber}.test.ts`, 'node', testNameFor(fileNumber, index));
  });
  tests.sort((left, right) => leaves.findIndex(leaf => leaf.id === left.leaf) - leaves.findIndex(leaf => leaf.id === right.leaf));
  const observation = { plan: leaves, complete: false, tests,
    rejected_reports: leaves.slice(0, 3).map((leaf, index) => ({ leaf: leaf.id, raw: reporterText(2 * 1024 * 1024, leaf.id, index * 100), reason: 'invalid native test identity' })) };
  return recordOf([groupOf('vitest', [nativeInvocation(RUN_ID + ':inv-1', observation)])], { inputs: inputsOf(inputPaths(50000, random)) });
}

// Test names and paths here are as long as a real adopter's (about 117 and 70 characters). The input snapshot
// cannot shrink below its hashes: 50,000 SHA-256 values are 1.6 MB of entropy, 2.15 MB as base64url, 6.4% of
// the 33.7 MB plain record before a single path or test is stored. So the plan's 12% holds for the tests and
// the reports (10.4% here) and not for a record that also carries a 50,000 file snapshot (19.1% here).
// verifies: B-8434a42f
test('a large native run is stored in a small fraction of its plain size', t => {
  const plain = viaDisk(largeNativeRecord());
  const sizes = record => {
    const packed = packRecord(record);
    return { plain: JSON.stringify(record).length, packed: JSON.stringify(packed).length, file: viaDisk(packed) };
  };
  assert.equal(plain.groups[0].invocations[0].native_observation.tests.length, 20000);
  assert.equal(plain.groups[0].invocations[0].native_observation.rejected_reports.length, 3);
  assert.equal(Object.keys(plain.inputs.files).length, 50000);

  const withoutInputs = sizes({ ...plain, inputs: null });
  t.diagnostic(`20,000 tests and 3 reports: plain ${withoutInputs.plain} bytes, packed ${withoutInputs.packed} bytes, ${(withoutInputs.packed / withoutInputs.plain * 100).toFixed(2)}%`);
  assert.ok(withoutInputs.packed <= 0.12 * withoutInputs.plain, 'tests and reports alone must pack to 12% or less');

  const whole = sizes(plain);
  t.diagnostic(`with 50,000 input files: plain ${whole.plain} bytes, packed ${whole.packed} bytes, ${(whole.packed / whole.plain * 100).toFixed(2)}%`);
  // Not deepStrictEqual: on a record this size a mismatch would spend minutes building its diff.
  const unpacked = unpackRecord(whole.file);
  assert.ok(isDeepStrictEqual(unpacked, plain), 'the large record must read back equal');
  assert.ok(whole.packed <= 0.2 * whole.plain, 'the whole record must pack to 20% or less');

  const inputsOnly = sizes({ ...plain, groups: [], inputs: plain.inputs });
  t.diagnostic(`50,000 input files alone: plain ${inputsOnly.plain} bytes, packed ${inputsOnly.packed} bytes, ${(inputsOnly.packed / inputsOnly.plain * 100).toFixed(2)}%`);
  assert.ok(inputsOnly.packed <= 0.55 * inputsOnly.plain, 'the input snapshot must pack to 55% or less');
});

/* ------------------------------------------------------------ opt-in replay */

const REPLAY_DIRECTORY = process.env.GDD_RUN_PACK_RECORDS;

// verifies: B-8434a42f, B-69856dc1
test('every real run record in GDD_RUN_PACK_RECORDS packs and unpacks to itself', { skip: REPLAY_DIRECTORY ? false : 'set GDD_RUN_PACK_RECORDS to a directory of RUN-*.json files' }, t => {
  const names = readdirSync(REPLAY_DIRECTORY).filter(name => /^RUN-.*\.json$/.test(name)).sort();
  assert.ok(names.length > 0, 'no RUN-*.json files in ' + REPLAY_DIRECTORY);
  let replayed = 0;
  for (const name of names) {
    const text = readFileSync(join(REPLAY_DIRECTORY, name), 'utf8');
    const record = JSON.parse(text);
    if (record.schema_version === '1.0') {
      t.diagnostic(`${name}: skipped, schema 1.0`);
      continue;
    }
    const packStart = performance.now();
    const packed = packRecord(record);
    const packMs = Math.round(performance.now() - packStart);
    const minified = JSON.stringify(packed);
    const pretty = JSON.stringify(packed, null, 2) + '\n';
    const unpackStart = performance.now();
    const unpacked = unpackRecord(JSON.parse(minified));
    const unpackMs = Math.round(performance.now() - unpackStart);
    assert.ok(isDeepStrictEqual(unpacked, record), name + ' does not read back equal');
    assert.equal(fingerprint(unpacked), fingerprint(record), name + ' changed fingerprint');
    const original = Buffer.byteLength(text);
    t.diagnostic(`${name}: original ${original} B, packed minified ${Buffer.byteLength(minified)} B (${(Buffer.byteLength(minified) / original * 100).toFixed(1)}%), packed pretty ${Buffer.byteLength(pretty)} B (${(Buffer.byteLength(pretty) / original * 100).toFixed(1)}%), pack ${packMs} ms, unpack ${unpackMs} ms`);
    replayed += 1;
  }
  assert.ok(replayed > 0, 'every file was schema 1.0');
});
