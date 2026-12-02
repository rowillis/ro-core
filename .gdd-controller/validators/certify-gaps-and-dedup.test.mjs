// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import { fixtureControllerArgs } from './session-fixture.mjs';
import { reportInvocation, finishFixtureReview } from './certification-fixture.mjs';
import { fixture as reviewFixture, gdd as reviewGdd, graph as reviewGraph, events as reviewEvents, report as reviewReport, frame as reviewFrame, evidence as reviewEvidence } from './certification-review-fixture.mjs';
import { auxiliaryObservations, validateReviewReport } from '../lib/certification-report.mjs';
import { canonicalDecisionKey, canonicalDecisionText } from '../lib/envelope.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));
const reporter = new URL('../lib/node-test-reporter.mjs', import.meta.url).href;

function realGatesFixture(gapBlock, { sweep = false, failing = false } = {}) {
  const root = fixtureDir('gdd-multiline-gaps-');
  const env = { ...process.env };
  delete env.GDD_GATES_RUNNING;
  delete env.NODE_TEST_CONTEXT;
  delete env.GDD_CERTIFICATION_CONFIG;
  const run = (args) => {
    const r = spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', root, ...args, '--json']), {
      encoding: 'utf8',
      env,
      maxBuffer: 20 * 1024 * 1024,
    });
    assert.ok(r.stdout, r.stderr);
    const parsed = JSON.parse(r.stdout);
    assert.equal(parsed.ok, true, JSON.stringify(parsed));
    return parsed;
  };
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.email', 'fixture@example.test');
  git('config', 'user.name', 'Fixture');
  run(['init']);
  if (sweep) {
    const b1 = run(['behavior', 'capture', '--statement', 'Fixture rule A holds.', '--applies-to', 'product.mjs']).behavior_id;
    const b2 = run(['behavior', 'capture', '--statement', 'Fixture rule B holds.', '--applies-to', 'product.mjs']).behavior_id;
    writeFileSync(join(root, 'product.mjs'), `// governs: ${b1}, ${b2}\nexport function rule() { return true; }\n`);
  }
  writeFileSync(join(root, 'product.test.mjs'), `import test from 'node:test';\ntest('product sentinel', () => { ${failing ? "throw Error('broken')" : ''} });\n`);
  run(['test', 'configure', '--pattern', '*.test.mjs', '--command', `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`, '--results', 'node', '--approved-by', 'Fixture']);
  git('add', '-A');
  git('commit', '-qm', 'base');
  const defectId = run(['behavior', 'capture', '--statement', 'Fixture initially fails.', '--defect', 'initial defect']).behavior_id;
  const goalId = run([
    'goal', 'start',
    '--title', 'Multi-line gap routing fixture',
    '--outcome', 'Multi-line gaps route cleanly',
    '--success', 'Multi-line gaps route cleanly without spurious person failures',
    '--from-defect', defectId,
    '--input-form', 'none|Fixture accepts no external inputs',
    '--technical', 'Controller multi-line gap regression fixture',
  ]).goal_id;
  const workId = run(['work', 'add', '--goal', goalId, '--title', 'Deliver fixture', '--kind', 'engineering', '--capability', 'implement']).event.payload.node_id;
  run(['work', 'start', '--goal', goalId, '--node', workId]);
  run(['work', 'done', '--goal', goalId, '--node', workId, '--satisfies', 'SC-0001', '--claim', 'Delivered multi-line gap fixture work']);
  run(['test', 'registry', 'init', '--goal', goalId, '--test', 'product.test.mjs::product sentinel']);
  git('add', '-A');
  git('commit', '-qm', 'goal setup');
  const tested = spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', root, 'test', 'run', '--goal', goalId, '--json']), { encoding: 'utf8', env });
  assert.equal(JSON.parse(tested.stdout).ok, true, tested.stdout);
  run(['evidence', 'record', '--goal', goalId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Unit check passed']);
  run(['behavior', 'amend', '--behavior', defectId, '--statement', 'Fixture defect resolved.', '--resolves-defect', '--goal', goalId]);
  const output = `VERDICT: PASS\nGaps routed back\n${gapBlock}\n`;
  const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  const invoke = sweep
    ? `: "{brief}"; printf %s ${quote(output)}`
    : reportInvocation(`printf %s ${quote(output)}`);
  run(['certify', 'configure', '--reviewer', 'fixture', '--invoke', invoke, '--sweep-batch-chars', '100000', '--approved-by', 'Fixture']);
  git('add', '-A');
  git('commit', '-qm', 'configured');
  const args = ['certify', 'run', '--goal', goalId, ...(sweep ? ['--sweep', '--work', workId, '--sweep-batch', '1'] : [])];
  const result = finishFixtureReview(run(args), run, args, root);
  const subject = sweep ? workId : goalId;
  const receipt = JSON.parse(readFileSync(join(root, '.gdd/.certify-last.json'), 'utf8'))[`${goalId}:${subject}`];
  const record = () => run([
    'evidence', 'record', '--goal', goalId, '--subject', subject, '--kind', 'certification',
    '--verdict', result.verdict.toLowerCase(), '--producer', 'coder', '--certifier', 'fixture',
    '--summary', 'Fixture certification', '--transcript-fingerprint', result.transcript_fingerprint,
    ...(result.verdict === 'PASS' ? ['--basis', 'verified'] : ['--repro-command', 'node product.test.mjs']),
  ]);
  const graph = () => JSON.parse(readFileSync(join(root, '.gdd/goals', goalId, 'graph.json'), 'utf8'));
  return { root, goalId, workId, result, receipt, record, graph };
}

// verifies: B-6b88b770, B-f0d5f127
test('multi-line Gaps routed back continuations attach to preceding recognized owner and Rule 17 preserves standalone/unknown forms', () => {
  const req = { protocol: 'gdd-certification/1', phase: 'review', request_id: 'r1', subject_id: 'GOAL-fixture', check_ids: ['SC-0001'], impact_ids: ['GOAL-fixture'], finding_ids: [], known_findings: [], corrects: null };
  const body = [
    '',
    'Gaps routed back',
    '- `gates:` Verify current HEAD passes all gates:',
    '  - `surfaces check`',
    '  - `validate.mjs`',
    '  - `contract.json`',
    '  - targeted tests',
    '  Needed: run controller gates at HEAD.',
    '- coder: Missing regression tests for empty input:',
    '  - surfaces: stale',
    '  across review and certify phases.',
    'Needed: add tests and verify at https://example.test/docs and src/foo.mjs:12.',
    '- reviewer: Missing independent check:',
    '  - check `validateReviewReport`',
    'Evidence needed: record independent assessment.',
    '',
  ].join('\n');
  const gapsAux = auxiliaryObservations(reviewFrame(reviewReport()) + body, req).filter((row) => row.section === 'gaps').map((row) => row.value);
  assert.equal(gapsAux.length, 3, JSON.stringify(gapsAux));
  assert.match(gapsAux[0], /^`gates:` Verify current HEAD passes all gates:\n- `surfaces check`\n- `validate\.mjs`\n- `contract\.json`\n- targeted tests\nNeeded: run controller gates at HEAD\.$/);
  assert.match(gapsAux[1], /^coder: Missing regression tests for empty input:\n- surfaces: stale\nacross review and certify phases\.\nNeeded: add tests and verify at https:\/\/example\.test\/docs and src\/foo\.mjs:12\.$/);
  assert.match(gapsAux[2], /^reviewer: Missing independent check:\n- check `validateReviewReport`\nEvidence needed: record independent assessment\.$/);

  // Unindented Needed: directly under gates: + indented bullets, and unbulleted gates:
  const unindentedNeeded = [
    'Gaps routed back',
    'gates: Verify current HEAD passes:',
    '  - `surfaces check`',
    'Needed: run controller gates at HEAD.',
  ].join('\n');
  assert.deepEqual(
    auxiliaryObservations(unindentedNeeded, req).filter((row) => row.section === 'gaps').map((row) => row.value),
    ['gates: Verify current HEAD passes:\n- `surfaces check`\nNeeded: run controller gates at HEAD.'],
  );

  // Rule 17 negative forms: leading non-owner, sibling top-level bullet, unknown word: prefix, empty/wrong-case owner, unindented line after blank line.
  const negative = [
    'Gaps routed back',
    '- Needed: leading non-owner before any recognized gap',
    '- `gates:` Verify gates',
    '  - item 1',
    '- unknown sibling bullet',
    '- gates: Second valid gap',
    'triage: explicit unknown owner without bullet',
    '- gates: Third valid gap',
    '`triage:` backticked unknown owner',
    '- gates: Fourth valid gap',
    'Coder: wrong-case recognized owner',
    '- gates: Fifth valid gap',
    '- coder:',
    '- gates: Sixth valid gap',
    '',
    'unindented stray line after blank line',
  ].join('\n');
  const negativeAux = auxiliaryObservations(negative, req).filter((row) => row.section === 'gaps').map((row) => row.value);
  assert.equal(negativeAux.length, 13, JSON.stringify(negativeAux));
  assert.equal(negativeAux[0], 'Needed: leading non-owner before any recognized gap');
  assert.equal(negativeAux[1], '`gates:` Verify gates\n- item 1');
  assert.equal(negativeAux[2], 'unknown sibling bullet');
  assert.equal(negativeAux[4], 'triage: explicit unknown owner without bullet');
  assert.equal(negativeAux[6], '`triage:` backticked unknown owner');
  assert.equal(negativeAux[8], 'Coder: wrong-case recognized owner');
  assert.equal(negativeAux[10], 'coder:');
  assert.equal(negativeAux[12], 'unindented stray line after blank line');

  // Indented continuation after a blank line still attaches inside its list item.
  const blankThenIndented = [
    'Gaps routed back',
    '- gates: Verify current HEAD passes:',
    '  - item 1',
    '',
    '  Needed: run controller gates at HEAD.',
  ].join('\n');
  assert.equal(
    auxiliaryObservations(blankThenIndented, req).filter((row) => row.section === 'gaps').length,
    1,
  );

  // End-to-end single-pass and sweep: multi-line gates: resolves cleanly to PASS (no spurious FAIL!).
  for (const sweep of [false, true]) {
    const f = realGatesFixture([
      '- `gates:` Verify the current HEAD passes all gates:',
      '  - `surfaces check`',
      '  - `validate.mjs`',
      '  - `contract.json`',
      '  - targeted tests',
      '  Needed: run controller gates at HEAD.',
    ].join('\n'), { sweep });
    assert.equal(f.result.verdict, 'PASS', `${sweep ? 'sweep' : 'single-pass'}: ${JSON.stringify(f.result)}`);
    assert.equal(f.receipt.gaps.length, 1, JSON.stringify(f.receipt.gaps));
    assert.equal(f.receipt.gaps[0].owner, 'gates');
    assert.equal(f.receipt.gaps[0].resolved_by, 'controller');
    f.record();
    assert.equal(f.graph().nodes.filter((n) => n.type === 'finding' && n.attributes.certification_gap).length, 0);
  }

  // End-to-end coder multi-line gap creates 1 coder finding, and unknown triage: prefix after gates: fails as unreadable person gap.
  const coderFixture = realGatesFixture([
    '- coder: SC-0001 missing regression test:',
    '  - empty case',
    '  - malformed case',
    '  Needed: add unit tests.',
  ].join('\n'));
  assert.equal(coderFixture.result.verdict, 'FAIL');
  assert.equal(coderFixture.receipt.gaps.length, 1);
  assert.equal(coderFixture.receipt.gaps[0].owner, 'coder');
  assert.match(coderFixture.receipt.gaps[0].text, /SC-0001 missing regression test:\n- empty case\n- malformed case\nNeeded: add unit tests\./);
  coderFixture.record();
  const coderFindings = coderFixture.graph().nodes.filter((n) => n.type === 'finding' && n.attributes.certification_gap);
  assert.equal(coderFindings.length, 1);
  assert.equal(coderFindings[0].attributes.owner, 'coder');

  const triageFixture = realGatesFixture([
    '- `gates:` Verify current HEAD passes:',
    '  - targeted tests',
    'triage: check external reviewer routing',
  ].join('\n'));
  assert.equal(triageFixture.result.verdict, 'FAIL');
  assert.equal(triageFixture.receipt.gaps.length, 2, JSON.stringify(triageFixture.receipt.gaps));
  assert.equal(triageFixture.receipt.gaps[0].resolved_by, 'controller');
  assert.equal(triageFixture.receipt.gaps[1].owner, 'person');
  assert.equal(triageFixture.receipt.gaps[1].unreadable, true);

  // FIND-0001 & Minor finding: indented lowercase word: lines, indented gates:/coder:/reviewer: sub-bullets,
  // and indented continuations after unbulleted AMENDMENT verdicts behave cleanly.
  const indentedOwnerFixture = realGatesFixture([
    '- `gates:` Verify current HEAD passes all gates:',
    '  - `coder:` sub-case mention in bullet',
    '  needed: run controller gates at HEAD.',
    '  surfaces: clean',
    '  evidence: EVD-0003',
  ].join('\n'));
  assert.equal(indentedOwnerFixture.result.verdict, 'PASS', JSON.stringify(indentedOwnerFixture.result));
  assert.equal(indentedOwnerFixture.receipt.gaps.length, 1, JSON.stringify(indentedOwnerFixture.receipt.gaps));
  assert.equal(indentedOwnerFixture.receipt.gaps[0].owner, 'gates');
  assert.equal(indentedOwnerFixture.receipt.gaps[0].resolved_by, 'controller');

  const indentedSubOwnerInCoder = realGatesFixture([
    '- coder: Fix multi-line sub-bullet edge cases:',
    '  - `gates:` with indented sub-bullets',
    '  - `reviewer:` nested note',
    '  needed: keep whole coder gap intact.',
  ].join('\n'));
  assert.equal(indentedSubOwnerInCoder.result.verdict, 'FAIL');
  assert.equal(indentedSubOwnerInCoder.receipt.gaps.length, 1, JSON.stringify(indentedSubOwnerInCoder.receipt.gaps));
  assert.equal(indentedSubOwnerInCoder.receipt.gaps[0].owner, 'coder');
  assert.match(indentedSubOwnerInCoder.receipt.gaps[0].text, /needed: keep whole coder gap intact\.$/);

  const afterUnbulletedAmendment = [
    'Gaps routed back',
    '- gates: Verify HEAD',
    'AMENDMENT EVT-0001: SERVES',
    '  - stray indented bullet after amendment',
  ].join('\n');
  const postAmendGaps = auxiliaryObservations(afterUnbulletedAmendment, req).filter((row) => row.section === 'gaps').map((row) => row.value);
  assert.deepEqual(postAmendGaps, ['gates: Verify HEAD', 'stray indented bullet after amendment']);
});

// verifies: B-1f2cb8d1, B-5ee48c5d
test('canonicalDecisionText and canonicalDecisionKey ignore backtick spans while preserving tokens, edge forms, and scope-gap deduplication', () => {
  // Paired backticks strip cleanly while preserving inner symbol/path/flag/number verbatim.
  assert.equal(
    canonicalDecisionText('Rewrite of `/api/jobs*` is out of scope.'),
    'rewrite of /api/jobs* is out of scope',
  );
  assert.equal(
    canonicalDecisionText('Rewrite of `/api/jobs*` is out of scope.'),
    canonicalDecisionText('Rewrite of /api/jobs* is out of scope'),
  );
  assert.equal(
    canonicalDecisionKey('scope_gap', 'Rewrite of `/api/jobs*` is out of scope.'),
    canonicalDecisionKey('scope_gap', 'Rewrite of /api/jobs* is out of scope'),
  );
  assert.equal(
    canonicalDecisionKey('scope_gap', 'Missing `--DryRun` for `SC-0001` in `src/Foo.ts`.'),
    canonicalDecisionKey('scope_gap', 'missing --DryRun for SC-0001 in src/Foo.ts'),
  );

  // Inner code-span casing and punctuation inside code spans stay distinct.
  assert.notEqual(canonicalDecisionKey('scope_gap', 'Check `FooBar` symbol'), canonicalDecisionKey('scope_gap', 'Check `foobar` symbol'));
  assert.notEqual(canonicalDecisionKey('scope_gap', 'Check `foo.`'), canonicalDecisionKey('scope_gap', 'Check `foo`'));

  // Rule 17 edge forms: unmatched backticks, empty `` spans, and non-string inputs never throw.
  assert.equal(canonicalDecisionText('Missing `foo in bar'), 'missing `foo in bar');
  assert.equal(canonicalDecisionText('Check `Foo` and `bar'), 'check Foo and `bar');
  assert.equal(canonicalDecisionText('``'), '');
  assert.equal(canonicalDecisionText('Check `` in scope.'), 'check in scope');
  assert.equal(canonicalDecisionText('Check ``.'), 'check');
  for (const nonString of [null, undefined, 123, {}, [], true, Symbol('s')]) {
    assert.equal(canonicalDecisionText(nonString), '');
  }
  assert.throws(() => canonicalDecisionKey('unknown_kind', 'anything'), (err) => err?.code === 'invalid_value');

  // End-to-end across certification rounds: backticked and plain scope gaps share one decision.
  const f = reviewFixture();
  const addScopeGaps = (gaps) => {
    const src = readFileSync(f.reviewer, 'utf8');
    const marker = '// SCOPE_GAP_HOOK';
    const base = src.includes(marker) ? src.split(marker)[0] : src;
    writeFileSync(f.reviewer, `${base}${marker}\nif (process.env.SCOPE_GAPS) console.log('Scope gaps (for decision)\\n' + process.env.SCOPE_GAPS);\n`);
    const run = reviewGdd(f.root, ['certify', 'run', '--goal', f.goalId], { SCOPE_GAPS: gaps.join('\n') });
    assert.equal(run.ok, true, JSON.stringify(run));
    return reviewGdd(f.root, [
      'evidence', 'record', '--goal', f.goalId, '--subject', f.goalId,
      '--kind', 'certification', '--verdict', 'pass', '--basis', 'verified',
      '--producer', 'coder', '--certifier', 'fixture',
      '--transcript-fingerprint', run.transcript_fingerprint,
      '--summary', 'Round passed with scope gaps',
    ]);
  };
  const r1 = addScopeGaps(['- Rewrite of `/api/jobs*` is out of scope.']);
  assert.equal(r1.event.payload.decision_ids.length, 1);
  const dec1 = r1.event.payload.decision_ids[0];

  const r2 = addScopeGaps(['- Rewrite of /api/jobs* is out of scope']);
  assert.equal(r2.event.payload.decision_ids, undefined, JSON.stringify(r2));

  assert.equal(reviewGdd(f.root, [
    'decide', 'answer', '--goal', f.goalId, '--node', dec1,
    '--choice', 'The scope stands as stated', '--rationale', 'Bounded scope', '--approved-by', 'Fixture Person',
  ]).ok, true);

  const r3 = addScopeGaps([
    '- rewrite of `/api/jobs*` is out of scope.',
    '- Rewrite of /api/users* is out of scope',
  ]);
  assert.equal(r3.event.payload.decision_ids.length, 1, JSON.stringify(r3));
  assert.equal(reviewGraph(f.root, f.goalId).nodes.filter((n) => n.type === 'decision').length, 2);
});
