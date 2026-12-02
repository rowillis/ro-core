// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import { fixtureControllerArgs } from './session-fixture.mjs';
import { reportInvocation, finishFixtureReview } from './certification-fixture.mjs';
import { validateReviewReport } from '../lib/certification-report.mjs';
import { repositoryRevision } from '../lib/testruns.mjs';
import { registryGatePassed } from '../lib/test-registry.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));
const timePhrase = 'Time matters here: do not spend time that can be avoided, and the earlier a correct result is obtained, the better.';
// registry: a goal test registry instead of a legacy goal, one of 'pass', 'pending', 'fail', 'stale', 'missing'.
function fixture(gap, { realGates = false, failing = false, sweep = false, results = 'tap', mixed = false, registry = null, expectRefusal = false } = {}) {
  const root = fixtureDir('gdd-gap-routing-');
  const env = { ...process.env, GDD_GATES_RUNNING: '1' };
  delete env.GDD_CERTIFICATION_CONFIG;
  if (realGates) { delete env.GDD_GATES_RUNNING; delete env.NODE_TEST_CONTEXT; }
  const run = args => {
    const r = spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', root, ...args, '--json']), { encoding: 'utf8', env, maxBuffer: 20 * 1024 * 1024 });
    assert.ok(r.stdout, r.stderr);
    const result = JSON.parse(r.stdout);
    assert.equal(result.ok, true, JSON.stringify(result));
    return result;
  };
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q'); git('config', 'user.email', 'fixture@example.test'); git('config', 'user.name', 'Fixture');
  run(['init']);
  if (sweep) {
    const behavior = run(['behavior', 'capture', '--statement', 'Fixture rule returns true', '--applies-to', 'product.mjs']).behavior_id;
    const other = run(['behavior', 'capture', '--statement', 'Fixture rule returns a boolean', '--applies-to', 'product.mjs']).behavior_id;
    writeFileSync(join(root, 'product.mjs'), `// governs: ${behavior}, ${other}\nexport function rule() { return true; }\n`);
  }
  const sentinel = 'product.test.mjs::failing product sentinel';
  // A registry resolves a test by its declaration, so registry fixtures put each one on its own line.
  writeFileSync(join(root, 'product.test.mjs'), `import test from 'node:test';${registry ? '\n' : ' '}test('failing product sentinel', () => { ${failing || registry === 'fail' ? "throw Error('broken')" : ''} });\n`
    + (registry === 'pending' ? "test('second product sentinel', () => {});\n" : ''));
  // A registry scores each entry from a whole per-test report, so registry fixtures use the controller's node reporter.
  const reporter = new URL('../lib/node-test-reporter.mjs', import.meta.url).href;
  run(['test', 'configure', '--pattern', '*.test.mjs', ...(registry
    ? ['--command', `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`, '--results', 'node']
    : ['--command', 'node --test --test-reporter=tap {files}', '--results', results]), '--approved-by', 'Fixture']);
  if (mixed) {
    writeFileSync(join(root, 'other.check.mjs'), `import test from 'node:test'; test('other product sentinel', () => {});\n`);
    run(['test', 'configure', '--pattern', '*.check.mjs', '--command', 'node --test --test-reporter=tap {files}', '--results', 'tap', '--approved-by', 'Fixture']);
  }
  git('add', '-A'); git('commit', '-qm', 'base');
  const goalRoot = registry
    ? ['--from-defect', run(['behavior', 'capture', '--statement', 'The fixture has a defect.', '--defect', 'fixture defect']).behavior_id,
      '--input-form', 'none|Fixture accepts no external input forms', '--technical', 'Controller regression fixture without a user-facing outcome']
    : ['--legacy-source', 'fixture', '--approved-by', 'Test Approver'];
  const goal = run(['goal', 'start', '--title', 'Gap routing', '--outcome', 'Route certification gaps', '--success', 'Route each gap', ...goalRoot]).goal_id;
  if (registry && registry !== 'missing') {
    run(['test', 'registry', 'init', '--goal', goal, '--test', sentinel]);
    const tested = spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', root, 'test', 'run', '--goal', goal, '--json']), { encoding: 'utf8', env });
    assert.ok(tested.stdout, tested.stderr);
    if (registry === 'pending') run(['test', 'registry', 'add', '--goal', goal, '--test', 'product.test.mjs::second product sentinel']);
    if (registry === 'stale') writeFileSync(join(root, 'product.test.mjs'), "import test from 'node:test';\ntest('failing product sentinel', () => { /* edited */ });\n");
  }
  if (sweep) {
    run(['work', 'add', '--goal', goal, '--title', 'Sweep batch']);
    run(['work', 'start', '--goal', goal, '--node', 'WORK-0001']);
  }
  const output = `VERDICT: PASS\nGaps routed back\n${gap}\n`;
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const invoke = `printf %s ${quote(output)}`;
  run(['certify', 'configure', '--reviewer', 'fixture', '--invoke', sweep ? `${quote(process.execPath)} -e ${quote(`require('node:fs').copyFileSync(process.argv[1], ${JSON.stringify(join(root, 'reviewed-brief.md').replace(/\\/g, '/'))}); process.stdout.write(${JSON.stringify(output)})`)} {brief}` : reportInvocation(invoke), '--sweep-batch-chars', '100000', '--approved-by', 'Fixture']);
  git('add', '-A'); git('commit', '-qm', 'goal');
  const subject = sweep ? 'WORK-0001' : goal;
  const args = ['certify', 'run', '--goal', goal, ...(sweep ? ['--sweep', '--work', subject, '--sweep-batch', '1'] : [])];
  if (expectRefusal) {
    const refused = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, ...args, "--json"]), { encoding: "utf8", env });
    return { refusal: JSON.parse(refused.stdout) };
  }
  const result = finishFixtureReview(run(args), run, args, root);
  const receipt = JSON.parse(readFileSync(join(root, '.gdd/.certify-last.json')))[`${goal}:${subject}`];
  const record = () => run(['evidence', 'record', '--goal', goal, '--subject', subject, '--kind', 'certification', '--verdict', result.verdict.toLowerCase(), '--producer', 'producer', '--certifier', 'fixture', '--summary', 'Fixture certification', '--transcript-fingerprint', result.transcript_fingerprint, ...(result.verdict === 'PASS' ? ['--basis', 'verified'] : ['--repro-command', 'node product.test.mjs'])]);
  const graph = () => JSON.parse(readFileSync(join(root, '.gdd/goals', goal, 'graph.json')));
  return { root, goal, run, result, receipt, record, graph };
}
// verifies: B-59ad13e5, B-52bf3e6e
test('sweep reviewers receive initial authenticated controller gates within the measured batch frame', () => {
  for (const failing of [false, true]) {
    const f = fixture('', { sweep: true, realGates: true, failing });
    const brief = readFileSync(join(f.root, 'reviewed-brief.md'), 'utf8');
    assert.match(brief, /Gates at HEAD:/);
    assert.match(brief, /tests: RUN-[^;]+; \d+ passed, \d+ failed \(\d+ tests\); (?:pass|fail); evidence EVD-\d+/);
    assert.match(brief, failing ? /- not ok: failing product sentinel/ : /1 passed, 0 failed/);
    const graph = f.graph();
    assert.ok(graph.nodes.some(n => n.attributes.run_id && n.attributes.verdict === (failing ? 'fail' : 'pass')));
    const plan = f.run(['certify', 'brief', '--goal', f.goal, '--work', 'WORK-0001', '--sweep']);
    assert.ok(plan.batch_sizes[0] >= brief.length, JSON.stringify(plan));
    assert.ok(brief.length <= plan.sweep_batch_chars);
  }
});
// verifies: B-6b88b770, B-68fdf4ef
test('coder gaps override PASS, persist with owner and time phrase, and route to coder', () => {
  const f = fixture('- coder: SC-0002 has no test that fails without the change');
  assert.equal(f.receipt.gaps[0].owner, 'coder');
  assert.equal(f.result.verdict, 'FAIL');
  f.record();
  const findings = f.graph().nodes.filter(n => n.type === 'finding' && n.attributes.blocking);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].attributes.owner, 'coder');
  assert.ok(findings[0].attributes.summary.includes(timePhrase));
  const next = f.run(['next', '--goal', f.goal]);
  assert.equal(next.action, 'repair_finding'); assert.equal(next.role, 'coder');
});
// verifies: B-09eddbde
test('code-fence lines around a section are never gaps, and a line beside them still is', () => {
  const clean = fixture('```\n(none)\n```');
  assert.deepEqual(clean.receipt.gaps, []);
  assert.equal(clean.result.verdict, 'PASS');
  const tilde = fixture('~~~text\n- coder: inside a fence\n~~~');
  assert.deepEqual(tilde.receipt.gaps.map(gap => [gap.owner, gap.text]), [['coder', 'inside a fence']]);
  const notFence = fixture('- ``` not only a fence');
  assert.equal(notFence.receipt.gaps[0].unreadable, true);
});
// verifies: B-09eddbde
test('a fence line whose info string holds any characters is still never a gap', () => {
  for (const open of ['```c++', '```text title', '```js{1,3}', '```c#', '  ```  python  ', '~~~ text `quoted`', '````md']) {
    const close = open.trim().startsWith('~') ? '~~~' : '```';
    const clean = fixture(`${open}\n(none)\n${close}`);
    assert.deepEqual(clean.receipt.gaps, [], open);
    assert.equal(clean.result.verdict, 'PASS', open);
  }
  // A backtick fence's info string holds no backtick, so this line is inline code, an entry.
  const inline = fixture('```c++``` is not a fence');
  assert.equal(inline.receipt.gaps.length, 1);
  assert.equal(inline.receipt.gaps[0].unreadable, true);
  const beside = fixture('- ```c++ beside other text');
  assert.equal(beside.receipt.gaps[0].unreadable, true);
});
// verifies: B-6b88b770
test('a gap owner wrapped in backticks routes to that owner, not to a person', () => {
  for (const gap of ['- `coder:` SC-0002 has no test that fails without the change', '- `coder`: SC-0002 has no test that fails without the change']) {
    const f = fixture(gap);
    assert.deepEqual(f.receipt.gaps.map(g => [g.owner, g.text, g.unreadable]), [['coder', 'SC-0002 has no test that fails without the change', undefined]]);
    assert.equal(f.result.verdict, 'FAIL');
    f.record();
    const findings = f.graph().nodes.filter(n => n.type === 'finding' && n.attributes.blocking);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].attributes.owner, 'coder');
    assert.ok(!findings[0].attributes.summary.includes('gap_owner_unreadable'));
    assert.equal(f.run(['next', '--goal', f.goal]).role, 'coder');
  }
});
// verifies: B-6b88b770, B-68fdf4ef
test('sweep receipts route gaps and reject receipt edits that erase their canonical gaps', () => {
  const f = fixture('- coder: missing regression', { sweep: true });
  assert.equal(f.result.verdict, 'FAIL');
  assert.equal(f.receipt.gaps[0].owner, 'coder');
  const path = join(f.root, '.gdd/.certify-receipts.json');
  const receipts = JSON.parse(readFileSync(path));
  receipts[`${f.goal}:WORK-0001`].gaps = [];
  writeFileSync(path, JSON.stringify(receipts));
  assert.throws(f.record, /receipt_tampered/);
  receipts[`${f.goal}:WORK-0001`].gaps = f.receipt.gaps;
  writeFileSync(path, JSON.stringify(receipts));
  f.record();
  assert.equal(f.run(['next', '--goal', f.goal]).role, 'coder');
});
// verifies: B-6b88b770
test('unreadable report corrections retain gaps and adjacent headings do not leak into lists', () => {
  const request = { protocol: 'gdd-certification/1', phase: 'review', request_id: 'one', subject_id: 'GOAL-fixture', check_ids: [], impact_ids: [], finding_ids: [], known_findings: [], corrects: null };
  const first = validateReviewReport('GDD_REPORT_BEGIN\n{\nGDD_REPORT_END\nNotes (non-blocking)\n- small note\nGaps routed back\n- coder: missing regression\nEvidence traced\n- controller record', request);
  const rows = first.retained_observations.auxiliary;
  assert.deepEqual(rows.filter(row => row.section === 'gaps').map(row => row.value), ['coder: missing regression']);
  assert.deepEqual(rows.filter(row => row.section === 'notes').map(row => row.value), ['small note']);
  const next = validateReviewReport('GDD_REPORT_BEGIN\n{\nGDD_REPORT_END', { ...request, request_id: 'two', corrects: 'original', retained_observations: first.retained_observations });
  assert.deepEqual(next.retained_observations.auxiliary, rows);
});
// verifies: B-6b88b770
test('an AMENDMENT verdict line written under Gaps routed back is an amendment verdict, not a gap', () => {
  const request = { protocol: 'gdd-certification/1', phase: 'review', request_id: 'one', subject_id: 'GOAL-fixture', check_ids: [], impact_ids: [], finding_ids: [], known_findings: [], corrects: null };
  const read = validateReviewReport('GDD_REPORT_BEGIN\n{\nGDD_REPORT_END\nGaps routed back\n- None.\n\nAMENDMENT EVT-000093: SERVES — the amended criterion still states the outcome\nAMENDMENT EVT-000094: DOES NOT SERVE - drops the outcome\n- coder: missing regression\n', request);
  const rows = read.retained_observations.auxiliary;
  assert.deepEqual(rows.filter(row => row.section === 'gaps').map(row => row.value), ['coder: missing regression']);
  assert.deepEqual(rows.filter(row => row.section === 'amendment_verdicts').map(row => [row.value.event_id, row.value.verdict]), [['EVT-000093', 'SERVES'], ['EVT-000094', 'DOES NOT SERVE']]);
  const f = fixture('- None.\n\nAMENDMENT EVT-000093: SERVES — the amended criterion still states the outcome');
  assert.deepEqual(f.receipt.gaps, []);
  assert.equal(f.result.verdict, 'PASS');
});
// verifies: B-6b88b770, B-68fdf4ef
test('reviewer gaps route to advisor; absent, unknown and empty owners require a person', () => {
  for (const [line, owner] of [['reviewer: missing independent check', 'reviewer'], ['missing ownership', 'person'], ['alien: missing check', 'person'], ['coder:', 'person']]) {
    const f = fixture('- ' + line);
    assert.equal(f.receipt.gaps[0].owner, owner);
    if (owner === 'person') assert.equal(f.receipt.gaps[0].unreadable, true);
    f.record();
    const next = f.run(['next', '--goal', f.goal]);
    assert.equal(next.action, 'repair_finding');
    assert.equal(next.role ?? null, owner === 'reviewer' ? 'advisor' : null);
    assert.equal(next.human_authorization_required, owner === 'person');
  }
});
// verifies: B-f0d5f127, B-68fdf4ef
test('gates gaps rerun once, resolve on pass and route failing test names to coder', () => {
  for (const failing of [false, true]) {
    const f = fixture('- gates: missing current results\n- gates: confirm the same round', { realGates: true, failing });
    const gap = f.receipt.gaps[0];
    assert.deepEqual(f.receipt.gaps[1].gate_results, gap.gate_results, 'all gate gaps share exactly one fresh controller run');
    assert.ok(gap.gate_results.some(line => line.startsWith('tests: RUN-')), JSON.stringify(gap));
    if (failing) {
      assert.equal(gap.owner, 'coder'); assert.match(gap.text, /failing product sentinel/);
      assert.equal(f.result.verdict, 'FAIL');
    } else { assert.equal(gap.resolved_by, 'controller'); assert.equal(f.result.verdict, 'PASS'); }
    f.record();
    const routed = f.graph().nodes.filter(n => n.type === 'finding' && n.attributes.certification_gap);
    assert.equal(routed.length, failing ? 2 : 0);
  }
});
// verifies: B-f0d5f127, B-68fdf4ef
test('exit-only and mixed gates resolve passing gaps and retain failing gaps', async t => {
  for (const mixed of [false, true]) {
    for (const failing of [false, true]) {
      // verifies: B-f0d5f127, B-68fdf4ef
      await t.test(`${mixed ? 'mixed' : 'exit-only'} ${failing ? 'fail' : 'pass'}`, () => {
        const f = fixture('- gates: missing current results', { realGates: true, results: 'exit', mixed, failing });
        const gap = f.receipt.gaps[0];
        assert.ok(gap.gate_results.some(line => line.includes('exit-status-only ')), JSON.stringify(gap));
        assert.equal(gap.owner, failing ? 'coder' : 'gates', JSON.stringify(gap));
        assert.equal(gap.resolved_by, failing ? undefined : 'controller');
        assert.equal(f.result.verdict, failing ? 'FAIL' : 'PASS');
        f.record();
        assert.equal(f.graph().nodes.filter(n => n.type === 'finding' && n.attributes.certification_gap).length, failing ? 1 : 0);
      });
    }
  }
});
// verifies: B-f0d5f127, B-68fdf4ef
test('unavailable gate results remain unresolved coder gaps', () => {
  const f = fixture('- gates: missing current results');
  const gap = f.receipt.gaps[0];
  assert.equal(gap.owner, 'coder');
  assert.equal(gap.resolved_by, undefined);
  assert.ok(gap.gate_results.includes('tests: (unavailable: gates not run)'));
  assert.equal(f.result.verdict, 'FAIL');
});
// verifies: B-f0d5f127
test('a passing goal test registry resolves a gates gap; pending, failing, stale and unavailable registries stay coder gaps', async t => {
  for (const registry of ['pass', 'pending', 'fail', 'stale', 'missing']) {
    // verifies: B-f0d5f127, B-9eb0f797
    await t.test(registry, () => {
      if (registry !== 'pass') {
        // A registry goal close would refuse is refused before any reviewer runs, with close's own code.
        const { refusal } = fixture('- gates: missing current results', { realGates: true, registry, expectRefusal: true });
        assert.equal(refusal.ok, false, JSON.stringify(refusal));
        assert.equal(refusal.code, { pending: 'tests_pending', fail: 'tests_failed', stale: 'registry_stale', missing: 'registry_missing' }[registry], JSON.stringify(refusal));
        return;
      }
      const f = fixture('- gates: missing current results', { realGates: true, registry });
      const gap = f.receipt.gaps[0];
      const tests = gap.gate_results.filter(line => line.startsWith('tests: '));
      assert.equal(tests.length, 1, JSON.stringify(gap));
      assert.match(tests[0], /^tests: 1 required, 1 passed, 0 by exit code only, 0 pending, 0 failed;/);
      assert.equal(gap.owner, 'gates'); assert.equal(gap.resolved_by, 'controller');
      assert.equal(f.result.verdict, 'PASS');
    });
  }
});
// verifies: B-f0d5f127
test('only the closed registry tests line with consistent passing counts and no named entry passes', () => {
  const line = (counts, tail = '; registry revision 3, digest ' + 'a'.repeat(64) + '; .gdd/goals/GOAL-2026-11-x/registry.json') => `tests: ${counts}${tail}`;
  const passing = line('2 required, 2 passed, 1 by exit code only, 0 pending, 0 failed');
  assert.equal(registryGatePassed(['Gates at HEAD:', passing, 'surfaces check: ok']), true);
  for (const [label, results] of [
    ['pending', [line('2 required, 1 passed, 0 by exit code only, 1 pending, 0 failed')]],
    ['failed', [line('2 required, 1 passed, 0 by exit code only, 0 pending, 1 failed')]],
    ['passed short of required', [line('3 required, 2 passed, 0 by exit code only, 0 pending, 0 failed')]],
    ['passed beyond required', [line('1 required, 2 passed, 0 by exit code only, 0 pending, 0 failed')]],
    ['exit-only beyond passed', [line('1 required, 1 passed, 2 by exit code only, 0 pending, 0 failed')]],
    ['not passing named', [passing, '- not passing: T-00000000 a.test.mjs::x (selected)']],
    ['stale at HEAD named', [passing, '- stale at HEAD: T-00000000 a.test.mjs::x (run)']],
    ['stale with no commit', [passing, '- stale at HEAD: no commit to compare with']],
    ['unavailable', ['tests: (unavailable: registry not yet filled; gdd test registry init)']],
    ['malformed digest', [line('1 required, 1 passed, 0 by exit code only, 0 pending, 0 failed', '; registry revision 1, digest abc; .gdd/goals/G/registry.json')]],
    ['missing path', [line('1 required, 1 passed, 0 by exit code only, 0 pending, 0 failed', '; registry revision 1, digest ' + 'a'.repeat(64))]],
    ['trailing text', [passing + '; dirty']],
    ['two tests lines', [passing, passing]],
    ['no tests line', ['Gates at HEAD:', 'surfaces check: ok']],
    ['unrecognized wording', ['tests: all green']],
    ['legacy run line is not a registry line', ['tests: RUN-1; 1 passed, 0 failed (1 tests); pass; evidence EVD-1']],
  ]) assert.equal(registryGatePassed(results), false, label);
});
// verifies: B-b7618055
test('sealed certification records leave the checkout clean; edited, foreign and product files stay dirty', () => {
  const f = fixture('');
  const git = (...args) => execFileSync('git', ['-C', f.root, ...args], { encoding: 'utf8' });
  const untracked = git('status', '--porcelain', '--untracked-files=all');
  for (const path of ['.gdd/.certify-receipts.json', '.gdd/.certify-last.json']) assert.ok(untracked.includes(`?? ${path}`), untracked);
  const reviews = `.gdd/reviews/${f.goal}`;
  const written = readdirSync(join(f.root, reviews));
  assert.ok(written.some(name => name.endsWith('.stderr.log')) && written.some(name => name.endsWith('.report.json')), written.join());
  const clean = label => assert.equal(repositoryRevision(f.root, true).dirty, false, label);
  const dirty = label => assert.equal(repositoryRevision(f.root, true).dirty, true, label);
  // The fixture reviewer's own copy of the brief is not controller output.
  rmSync(join(f.root, '.gdd/fixture-brief.txt'), { force: true });
  clean('certify output at a clean commit');
  assert.equal(repositoryRevision(f.root).dirty, true, 'a whole-suite check still sees every uncommitted file');
  f.record();
  clean('receipt consumption is resealed');
  const receipts = join(f.root, '.gdd/.certify-receipts.json');
  const sealed = readFileSync(receipts, 'utf8');
  const edited = JSON.parse(sealed);
  edited[`${f.goal}:${f.goal}`].verdict = 'FAIL';
  writeFileSync(receipts, JSON.stringify(edited, null, 2) + '\n');
  dirty('edited receipt');
  writeFileSync(receipts, sealed);
  clean('restored receipt');
  git('add', '-f', '.gdd/.certify-receipts.json');
  writeFileSync(receipts, JSON.stringify(edited, null, 2) + '\n');
  git('add', '-f', '.gdd/.certify-receipts.json');
  writeFileSync(receipts, sealed);
  dirty('edited receipt staged behind the sealed bytes');
  git('reset', '-q', 'HEAD', '--', '.gdd/.certify-receipts.json');
  clean('index restored');
  const log = written.find(name => name.endsWith('.stderr.log'));
  for (const name of [log.replace('.stderr.log', '-copy.stderr.log'), 'notes.txt', 'forged.report.json']) {
    const path = join(f.root, reviews, name);
    if (name === 'notes.txt' || name === 'forged.report.json') writeFileSync(path, '{}\n'); else copyFileSync(join(f.root, reviews, log), path);
    dirty(`unrecognized ${name} beside the receipts`);
    rmSync(path);
    clean(`without ${name}`);
  }
  writeFileSync(join(f.root, 'product.test.mjs'), "import test from 'node:test'; test('changed', () => {});\n");
  dirty('product change beside the receipts');
  git('checkout', '--', 'product.test.mjs');
  clean('product restored');
  writeFileSync(join(f.root, '.gdd/.certify-last.json'), '{}\n');
  dirty('replaced last receipt');
});
// verifies: B-681b6643
test('certify receipt prints the live receipt fingerprint certify run wrote and writes nothing', () => {
  const f = fixture('');
  const snapshot = () => {
    const files = {};
    const walk = dir => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path); else files[path] = readFileSync(path, 'utf8');
      }
    };
    walk(join(f.root, '.gdd'));
    return files;
  };
  const before = snapshot();
  const written = JSON.parse(readFileSync(join(f.root, '.gdd/.certify-receipts.json')))[`${f.goal}:${f.goal}`];
  const answer = f.run(['certify', 'receipt', '--goal', f.goal]);
  assert.equal(answer.subject_id, f.goal);
  assert.equal(answer.transcript_fingerprint, written.transcript_fingerprint);
  assert.equal(answer.transcript_fingerprint, f.receipt.transcript_fingerprint);
  assert.equal(answer.transcript_fingerprint, f.result.transcript_fingerprint);
  assert.equal(f.run(['certify', 'receipt', '--goal', f.goal, '--subject', f.goal]).transcript_fingerprint, written.transcript_fingerprint);
  const refused = spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', f.root, 'certify', 'receipt', '--goal', f.goal, '--subject', 'SC-0001', '--json']), { encoding: 'utf8' });
  assert.equal(JSON.parse(refused.stdout).code, 'receipt_not_found', refused.stdout);
  assert.deepEqual(snapshot(), before);
  // The answer is the one evidence record accepts.
  f.record();
});
