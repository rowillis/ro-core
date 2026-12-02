// Process designer: Rodney Willis
import "./fixture-temp.mjs";
import assert from 'node:assert/strict';
import test from 'node:test';
import { certifierReasons, repeatedCites } from '../lib/certification-report.mjs';

// Stands in for the changed-path rule: refuses `..` segments and absolute paths.
const validPath = path => !path.startsWith('/') && !path.split('/').some(segment => segment === '' || segment === '.' || segment === '..');
const noKnown = () => undefined;
const report = (rows, findings = []) => ({ coverage: rows, findings });

// verifies: B-f1507ffb
test('a rationale records trimmed text with its path and symbol cites, sorted', () => {
  const reasons = certifierReasons(report([{ check_id: 'SC-0001', rationale: ' \n`lib/a.mjs:12` breaks `parseRow`\t', finding_refs: [] }]), ['SC-0001'], noKnown, validPath);
  assert.deepEqual(reasons, { 'SC-0001': [{ text: '`lib/a.mjs:12` breaks `parseRow`', cites: [{ kind: 'path', value: 'lib/a.mjs' }, { kind: 'symbol', value: 'parseRow' }], missing: false }] });
});

// verifies: B-f1507ffb
test('a cite past 2,000 characters is still recorded and the text is truncated to 2,000 code units', () => {
  const rationale = `${'x'.repeat(2100)} see src/late.json and \`lateCall()\``;
  const [entry] = certifierReasons(report([{ check_id: 'CON-0002', rationale, finding_refs: [] }]), ['CON-0002'], noKnown, validPath)['CON-0002'];
  assert.equal(entry.text.length, 2000);
  assert.deepEqual(entry.cites, [{ kind: 'path', value: 'src/late.json' }, { kind: 'symbol', value: 'lateCall' }]);
});

// verifies: B-f1507ffb
test('tokens outside the closed cite forms record no cite', () => {
  const [entry] = certifierReasons(report([{ check_id: 'SC-0002', rationale: 'Only `lib/a.py`, `../x` and `a b` here, plus lib/b.py and ../y.mjs and plain words.', finding_refs: [] }]), ['SC-0002'], noKnown, validPath)['SC-0002'];
  assert.deepEqual(entry.cites, []);
  assert.equal(entry.missing, false);
});

// verifies: B-f1507ffb
test('cite forms: backticked bare-name path, dotted symbol, bare path at a sentence end, duplicates collapse', () => {
  const [entry] = certifierReasons(report([{ check_id: 'SC-0003', rationale: '`gdd.mjs` calls `obj.method` in lib/z.md. Again lib/z.md and `gdd.mjs:4`.', finding_refs: [] }]), ['SC-0003'], noKnown, validPath)['SC-0003'];
  assert.deepEqual(entry.cites, [{ kind: 'path', value: 'gdd.mjs' }, { kind: 'path', value: 'lib/z.md' }, { kind: 'symbol', value: 'obj.method' }]);
});

// verifies: B-f1507ffb
test('finding refs add one entry each from report findings or known findings, in order', () => {
  const reasons = certifierReasons(report([{ check_id: 'SC-0001', rationale: 'Two failures', finding_refs: ['bug-0', 'FIND-0003'] }], [{ key: 'bug-0', summary: 'Breaks `lib/q.mjs`' }]), ['SC-0001'], ref => ref === 'FIND-0003' ? 'Known summary' : undefined, validPath);
  assert.deepEqual(reasons['SC-0001'].map(entry => entry.text), ['Two failures', 'Breaks `lib/q.mjs`', 'Known summary']);
  assert.deepEqual(reasons['SC-0001'][1].cites, [{ kind: 'path', value: 'lib/q.mjs' }]);
});

// verifies: B-f1507ffb
test('an id with no rationale and no finding refs, or no report at all, records one missing entry', () => {
  const missing = [{ text: null, cites: [], missing: true }];
  assert.deepEqual(certifierReasons(report([{ check_id: 'SC-0001', rationale: '  ', finding_refs: [] }]), ['SC-0001'], noKnown, validPath), { 'SC-0001': missing });
  assert.deepEqual(certifierReasons(null, ['SC-0001', 'WORK-0002'], noKnown, validPath), { 'SC-0001': missing, 'WORK-0002': missing });
  assert.deepEqual(certifierReasons(report([{ check_id: 'SC-0001', rationale: 42, finding_refs: 'bug-0' }]), ['SC-0001'], noKnown, validPath), { 'SC-0001': missing });
});

// verifies: B-f1507ffb
test('no NOT MET ids gives no reasons field', () => {
  assert.equal(certifierReasons(report([]), [], noKnown, validPath), undefined);
});

const failed = (reasons, notMet = Object.keys(reasons)) => ({ verdict: 'FAIL', not_met: notMet, reasons });
const present = (...cites) => [{ text: 'Reason', cites: cites.map(([kind, value]) => ({ kind, value })), missing: false }];
const missingEntry = [{ text: null, cites: [], missing: true }];

// verifies: B-589274ed
test('repeated cites are the shared cites of an id NOT MET in consecutive FAIL rounds, sorted', () => {
  const now = { 'SC-0001': present(['symbol', 'parseRow'], ['path', 'lib/a.mjs'], ['path', 'lib/z.mjs']), 'SC-0002': present(['path', 'lib/b.mjs']) };
  assert.deepEqual(repeatedCites(failed({ 'SC-0001': present(['path', 'lib/z.mjs'], ['symbol', 'parseRow']), 'SC-0002': present(['path', 'lib/c.mjs']) }), ['SC-0001', 'SC-0002'], now),
    [{ id: 'SC-0001', cites: [{ kind: 'path', value: 'lib/z.mjs' }, { kind: 'symbol', value: 'parseRow' }] }]);
});

// verifies: B-589274ed
test('a missing entry, an older round without reasons, a PASS before, an id not in both, or an unknown cite form records no repeat', () => {
  const now = { 'SC-0001': present(['path', 'lib/a.mjs']) };
  for (const previous of [
    failed({ 'SC-0001': missingEntry }),
    { verdict: 'FAIL', not_met: ['SC-0001'] },
    { ...failed({ 'SC-0001': present(['path', 'lib/a.mjs']) }), verdict: 'PASS' },
    failed({ 'SC-0002': present(['path', 'lib/a.mjs']) }),
    failed({ 'SC-0001': [{ text: 'Reason', cites: [{ kind: 'file', value: 'lib/a.mjs' }], missing: false }] }),
    failed({ 'SC-0001': 'lib/a.mjs' }),
    null,
  ]) assert.deepEqual(repeatedCites(previous, ['SC-0001'], now), [], JSON.stringify(previous));
  assert.deepEqual(repeatedCites(failed({ 'SC-0001': present(['path', 'lib/a.mjs']) }), ['SC-0001'], { 'SC-0001': missingEntry }), []);
  assert.deepEqual(repeatedCites(failed({ 'SC-0001': present(['path', 'lib/a.mjs']) }), ['SC-0001'], undefined), []);
});
