// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { omitRecordedRungs } from '../lib/models.mjs';
import { walkLadder } from '../lib/run.mjs';

const processRoot = fileURLToPath(new URL('..', import.meta.url));
const rung = (provider) => ({ provider, model: 'm', reasoning: null, reachable: true });

/** A launcher answering each call from `answers` in order, recording the prompt it was handed. */
function scripted(answers, prompts) {
  return ({ prompt, stdoutPath, stderrPath }) => {
    prompts.push(prompt);
    writeFileSync(stdoutPath, answers[prompts.length - 1]);
    writeFileSync(stderrPath, '');
    return { status: 0 };
  };
}

const run = (rungs, answers, prompts) => {
  const dir = join(fixtureDir('gdd-correct-'), 'run');
  const validate = ({ stdoutPath }) => (readFileSync(stdoutPath, 'utf8').startsWith('BAD') ? { diagnostics: ['line 1: BAD is not a report'] } : null);
  return walkLadder({ processRoot, workspace: dir, rungs, sandbox: 'read-only', prompt: 'brief', timeout: null, dir, validate, launch: scripted(answers, prompts) });
};

// verifies: B-9eb0f797
test('an unreadable report goes back to the same rung once with the rejected line, and the corrected report is taken', () => {
  const prompts = [];
  const walk = run([rung('claude'), rung('codex')], ['BAD one', 'GOOD'], prompts);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /Rejected:\n- line 1: BAD is not a report/);
  assert.match(prompts[1], /Previous report:\nBAD one/);
  assert.equal(readFileSync(walk.answered.stdoutPath, 'utf8'), 'GOOD');
  assert.equal(walk.answered.rung.provider, 'claude');
  assert.equal(walk.unreadable, null);
});

// verifies: B-9eb0f797
test('a second unreadable report from a rung launches the next rung, which is not handed the first correction', () => {
  const prompts = [];
  const walk = run([rung('claude'), rung('codex')], ['BAD one', 'BAD two', 'GOOD'], prompts);
  assert.equal(prompts.length, 3);
  assert.equal(prompts[2], 'brief');
  assert.equal(walk.answered.rung.provider, 'codex');
});

// verifies: B-9eb0f797
test('when every rung stays unreadable the last unreadable report is kept with its diagnostics', () => {
  const prompts = [];
  const walk = run([rung('claude')], ['BAD one', 'BAD two'], prompts);
  assert.equal(walk.answered, null);
  assert.equal(prompts.length, 2);
  assert.deepEqual(walk.unreadable.diagnostics, ['line 1: BAD is not a report']);
  assert.equal(readFileSync(walk.unreadable.stdoutPath, 'utf8'), 'BAD two');
});

// verifies: B-5257b547
test('omitRecordedRungs drops only the exact recorded identities and ignores anything it cannot read', () => {
  const rungs = [rung('claude'), rung('codex')];
  const recorded = { provider: 'claude', model: 'm', reasoning: null };
  const kept = omitRecordedRungs(rungs, JSON.stringify([recorded]));
  assert.deepEqual(kept.map((item) => item.provider), ['codex']);
  assert.equal(omitRecordedRungs(rungs, 'not json'), rungs);
  assert.equal(omitRecordedRungs(rungs, '{"provider":"claude"}'), rungs);
  assert.equal(omitRecordedRungs(rungs, JSON.stringify([{ provider: 'claude' }])).length, 2);
});
