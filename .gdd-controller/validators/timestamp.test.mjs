// Process designer: Rodney Willis
import './fixture-temp.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readTimestamp, compareInstants, compareTimestamps } from '../lib/timestamp.mjs';

// verifies: B-ee9a918c, B-26dbc5fd, B-5bd1287f
test('timestamp comparisons retain arbitrary fractional precision, offsets and pre-epoch instants', () => {
  for (const [early, late] of [
    ['2026-10-04T10:00:00.0001Z', '2026-10-04T10:00:00.0009Z'],
    ['2026-10-04T11:00:00.00010+01:00', '2026-10-04T10:00:00.0001001Z'],
    ['1969-12-31T23:59:59.9991Z', '1969-12-31T23:59:59.9999Z'],
    ['2026-10-04T10:00:00.00000000000000000001Z', '2026-10-04T10:00:00.00000000000000000002Z'],
    ['2026-10-04T10:00:00.999999Z', '2026-10-04T10:00:01Z'],
  ]) {
    assert.equal(compareInstants(early, late), -1);
    assert.equal(compareInstants(late, early), 1);
    assert.equal(compareTimestamps(early, late), -1);
    assert.deepEqual([late, early].sort(compareTimestamps), [early, late]);
  }
  for (const equivalent of ['2026-10-04T10:00:00.000100Z', '2026-10-04T11:00:00.0001+01:00']) {
    assert.equal(compareInstants('2026-10-04T10:00:00.0001Z', equivalent), 0);
    assert.equal(compareTimestamps('2026-10-04T10:00:00.0001Z', equivalent), '2026-10-04T10:00:00.0001Z'.localeCompare(equivalent));
  }
  assert.equal(readTimestamp('2026-10-04T10:00:00.0009Z'), Date.parse('2026-10-04T10:00:00Z'));
  for (const invalid of [null, 'unrecognized', '2026-02-30T10:00:00.0001Z', '2026-10-04T10:00:00.0001+24:00']) {
    assert.equal(readTimestamp(invalid), null);
    assert.equal(compareInstants(invalid, '2026-10-04T10:00:00Z'), null);
    assert.equal(compareTimestamps(invalid, '2026-10-04T10:00:00Z'), -1);
  }
});
