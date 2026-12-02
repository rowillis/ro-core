// Process designer: Rodney Willis
import './fixture-temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { preferRecordedRung, recordedRung } from '../lib/models.mjs';
// verifies: B-5257b547
test('preference accepts only exact closed identities and preserves rotated fallback order', () => {
  const hosted = { provider: 'codex', model: 'fixture', reasoning: 'high', reachable: true, command: 'codex' };
  const local = { provider: 'local', format: 'anthropic', endpoint: 'http://localhost:4000', model: 'fixture', reasoning: 'high', api_key_env: 'FIXTURE_KEY', reachable: false, command: null };
  const rungs = [hosted, local];
  assert.deepEqual(preferRecordedRung(rungs, JSON.stringify(recordedRung(local))), [local, hosted]);
  for (const text of ['unrecognized', 'null', '[]', 'true', '{}', JSON.stringify({ ...recordedRung(local), extra: true }), ...['format', 'endpoint', 'model', 'reasoning', 'api_key_env'].map(key => JSON.stringify({ ...recordedRung(local), [key]: 'changed' }))]) {
    assert.equal(preferRecordedRung(rungs, text), rungs, text);
  }
  assert.equal(preferRecordedRung(rungs, JSON.stringify(recordedRung(hosted))), rungs);
});
