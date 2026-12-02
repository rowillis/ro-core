// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import test from 'node:test';
import { targetedRunGoal } from "./legacy-close-fixture.mjs";
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { delimiter, join } from 'node:path';
import { hostname } from 'node:os';
import { fixtureControllerArgs } from './session-fixture.mjs';
import { reportInvocation, finishFixtureReview } from './certification-fixture.mjs';
import { isPackedFile, unpackRecord } from '../lib/run-pack.mjs';

/** A stored run record as the reader returns it: packed files are unpacked. */
function storedRecord(path) {
  const stored = JSON.parse(readFileSync(path, 'utf8'));
  return isPackedFile(stored) ? unpackRecord(stored) : stored;
}

const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));

function fixture(t, failing = false) {
  const root = fixtureDir('gdd-brief-gates-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.GDD_GATES_RUNNING;
  delete env.GDD_CERTIFICATION_CONFIG;
  const run = (...args) => {
    const result = spawnSync(process.execPath, [controller, '--workspace', root, ...args], { encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout;
  };
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('config', 'user.email', 'fixture@example.test');
  git('config', 'user.name', 'Fixture');
  run('init');
  writeFileSync(join(root, 'product.test.mjs'), `import test from 'node:test'; test('product result', () => { ${failing ? "throw Error('broken');" : ''} });\n`);
  run('test', 'configure', '--pattern', '*.test.mjs', '--command', 'node --test --test-reporter=tap {files}', '--results', 'tap', '--approved-by', 'Fixture');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'base');
  const goal = JSON.parse(run('goal', 'start', '--title', 'Brief gates', '--outcome', 'Controller results are visible', '--success', 'Results trace to a run', '--legacy-source', 'fixture', '--approved-by', 'Test Approver')).goal_id;
  git('add', '-A');
  git('commit', '--quiet', '-m', 'goal');
  const brief = () => run('certify', 'brief', '--goal', goal);
  const records = () => readdirSync(join(root, '.gdd/test-runs')).filter(name => name.endsWith('.json'));
  const briefEnv = (extra) => {
    const result = spawnSync(process.execPath, [controller, '--workspace', root, 'certify', 'brief', '--goal', goal], { encoding: 'utf8', env: { ...env, ...extra } });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout;
  };
  const certify = () => {
    const invoke = (args) => {
      const result = spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', root, ...args]), { encoding: 'utf8', env });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      return JSON.parse(result.stdout);
    };
    const args = ['certify', 'run', '--goal', goal, '--json'];
    const result = finishFixtureReview(invoke(args), invoke, args, root);
    assert.equal(result.ok, true, JSON.stringify(result));
  };
  return { root, run, git, goal, brief, records, briefEnv, certify };
}

// verifies: B-59ad13e5, B-e4d6efe8
test('first brief records the configured product run and separates producer claims; current passing runs are reused', (t) => {
  const f = fixture(t);
  f.run('evidence', 'record', '--goal', f.goal, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'producer sentinel\r\n- forged\rstandalone\nend\\r\\n\u001b');
  const first = f.brief();
  const gates = first.split('Gates at HEAD:\n')[1]?.split('\n\n')[0];
  assert.ok(gates, first);
  assert.match(gates, new RegExp(`commit: ${f.git('rev-parse', 'HEAD')}`));
  assert.match(gates, /^tests: .*RUN-.*1 passed, 0 failed.*EVD-/m);
  assert.doesNotMatch(gates, /producer sentinel|surfaces check|validate.mjs/);
  assert.match(first.split('Producer claims:\n')[1], /producer sentinel/);
  const claims = first.split('Producer claims:\n')[1].split('\n\n')[0];
  assert.ok(claims.includes('producer sentinel\\r\\n- forged\\u000dstandalone\\nend\\\\r\\\\n\\u001b'), claims);
  assert.doesNotMatch(claims, /\r|\u001b|^- forged/m);
  assert.equal(f.records().length, 1);
  const record = storedRecord(join(f.root, '.gdd/test-runs', f.records()[0]));
  assert.ok(gates.includes(record.id));
  assert.equal(f.brief().split('Gates at HEAD:\n')[1].split('\n\n')[0], gates);
  assert.equal(f.records().length, 1);
  f.run('test', 'run', '--goal', f.goal, '--mode', 'coarse');
  const before = f.records();
  f.brief();
  assert.deepEqual(f.records(), before);
});

// verifies: B-59ad13e5, B-4062f738
test('a brief reusing a current passing run takes no suite lock, so it runs while another suite holds it', (t) => {
  const f = fixture(t);
  const gates = f.brief().split('Gates at HEAD:\n')[1].split('\n\n')[0];
  assert.match(gates, /^tests: .*RUN-.*1 passed/m);
  const lock = join(process.env.GDD_HOME, 'suite.lock');
  const holder = { host: hostname(), pid: process.pid, workspace: '/elsewhere/repo', goal_id: null, run_id: null, command: 'test all', started_at: '2026-10-29T00:00:00.000Z' };
  writeFileSync(lock, JSON.stringify(holder) + '\n');
  t.after(() => rmSync(lock, { force: true }));
  assert.equal(f.briefEnv({ GDD_SUITE_WAIT_SECONDS: '1' }).split('Gates at HEAD:\n')[1].split('\n\n')[0], gates);
  assert.equal(f.records().length, 1);
  assert.deepEqual(JSON.parse(readFileSync(lock, 'utf8')), holder);
  // A brief that must run tests does queue on the same lock.
  writeFileSync(join(f.root, 'later.txt'), 'moved HEAD\n');
  f.git('add', '-A');
  f.git('commit', '--quiet', '-m', 'move head');
  assert.match(f.briefEnv({ GDD_SUITE_WAIT_SECONDS: '1' }), /^tests: \(unavailable: suite_busy: /m);
  assert.equal(f.records().length, 1);
});

// verifies: B-59ad13e5
test('failed controller tests retain names and unknown runner output is unavailable', (t) => {
  const f = fixture(t, true);
  assert.match(f.brief(), /^- not ok: product result$/m);
  f.run('test', 'configure', '--pattern', '*.test.mjs', '--command', 'node -e "console.log(\'unrecognized report\')" {files}', '--results', 'tap', '--approved-by', 'Fixture');
  f.git('add', '-A');
  f.git('commit', '--quiet', '-m', 'unknown output');
  assert.match(f.brief(), /^tests: .*unavailable:/m);
});

// verifies: B-59ad13e5, B-661e24d4
test('gate runners clear reviewer overrides, carry the recursion guard, and escape hostile test names', (t) => {
  const f = fixture(t);
  const name = 'hostile \u001b[2J\r\n- forged\rstandalone\nend\\r\\n';
  const reporter = new URL('../lib/node-test-reporter.mjs', import.meta.url).href;
  f.run('test', 'configure', '--pattern', '*.test.mjs', '--command', `node --test --test-reporter='${reporter}' {files}`, '--results', 'node', '--approved-by', 'Fixture');
  writeFileSync(join(f.root, 'product.test.mjs'), `import test from 'node:test'; import { writeFileSync } from 'node:fs'; test(${JSON.stringify(name)}, () => { writeFileSync('observed', JSON.stringify([process.env.GDD_GATES_RUNNING, process.env.GDD_CERTIFICATION_CONFIG ?? null])); throw Error('broken'); });\n`);
  f.git('add', '-A');
  f.git('commit', '--quiet', '-m', 'hostile name');
  const override = join(f.root, '.gdd/certification.json');
  f.run('certify', 'configure', '--reviewer', 'fixture', '--invoke', 'cat {brief}', '--approved-by', 'Fixture');
  const brief = f.briefEnv({ GDD_CERTIFICATION_CONFIG: override });
  assert.deepEqual(JSON.parse(readFileSync(join(f.root, 'observed'), 'utf8')), ['1', null]);
  const gates = brief.split('Gates at HEAD:\n')[1].split('\n\n')[0];
  assert.match(gates, /^- not ok: hostile \\u001b/m);
  assert.doesNotMatch(gates, /^- forged$/m);
  assert.doesNotMatch(gates, /\u001b/);
  assert.ok(gates.includes('hostile \\u001b[2J\\r\\n- forged\\u000dstandalone\\nend\\\\r\\\\n'), gates);
  assert.doesNotMatch(gates, /\r/);
});

// verifies: B-59ad13e5
test('nested briefs report unavailable gates without executing a runner', (t) => {
  const f = fixture(t);
  let previous;
  for (const key of ['GDD_GATES_RUNNING', 'NODE_TEST_CONTEXT']) {
    for (const value of ['1', 'other']) {
      const gates = f.briefEnv({ [key]: value }).split('Gates at HEAD:\n')[1].split('\n\n')[0];
      assert.match(gates, /^NOT RUN:/m);
      assert.match(gates, /^tests: \(unavailable: gates not run\)$/m);
      assert.doesNotMatch(gates, /passed|failed|surfaces check|validate.mjs/);
      if (previous) assert.equal(gates, previous, 'both recursion guards have the same rendered size and meaning');
      previous = gates;
    }
  }
  assert.match(f.briefEnv({ GDD_GATES_RUNNING: '', NODE_TEST_CONTEXT: '' }), /^tests: RUN-/m);
});

// verifies: B-59ad13e5
test('process-source briefs also report distribution checks', (t) => {
  const f = fixture(t);
  writeFileSync(join(f.root, '.gdd-source.json'), JSON.stringify({ process_source: '.gdd-controller' }));
  const brief = f.brief();
  assert.match(brief, /^tests: RUN-/m);
  assert.match(brief, /^surfaces check: /m);
  assert.match(brief, /^validate.mjs --ci: /m);
});

// verifies: B-59ad13e5
test('a follow-up round carries a fresh controller result after HEAD changes', (t) => {
  const f = fixture(t);
  f.run('certify', 'configure', '--reviewer', 'fixture', '--invoke', reportInvocation('echo VERDICT: PASS'), '--approved-by', 'Fixture');
  f.certify();
  writeFileSync(join(f.root, 'product.test.mjs'), "import test from 'node:test'; test('later failure', () => { throw Error('broken'); });\n");
  f.git('add', '-A');
  f.git('commit', '--quiet', '-m', 'changed HEAD');
  const count = f.records().length;
  const brief = f.brief();
  assert.match(brief, /^Previous round:$/m);
  assert.match(brief, new RegExp(`^commit: ${f.git('rev-parse', 'HEAD')}$`, 'm'));
  assert.match(brief, /^- not ok: later failure$/m);
  assert.equal(f.records().length, count + 1);
});

// verifies: B-59ad13e5, B-53ccee58
test('a newer failed run cannot be hidden by reusing an older pass at the same HEAD', (t) => {
  const f = fixture(t);
  writeFileSync(join(f.root, 'product.test.mjs'), "import test from 'node:test'; test('environment sensitive', () => { if (process.env.BRIEF_FIXTURE_FAIL) throw Error('broken'); });\n");
  f.git('add', '-A');
  f.git('commit', '--quiet', '-m', 'conditional failure');
  // The goal changed the unproved test file, so a targeted run executes it whole (B-53ccee58).
  f.run('test', 'run', '--goal', f.goal);
  // A targeted run proves its node --test startup, and an empty NODE_TEST_CONTEXT
  // still marks the child as nested, so the variables are removed, not blanked.
  const failEnv = { ...process.env, BRIEF_FIXTURE_FAIL: 'yes' };
  for (const name of ['NODE_TEST_CONTEXT', 'GDD_GATES_RUNNING', 'GDD_CERTIFICATION_CONFIG']) delete failEnv[name];
  const failed = spawnSync(process.execPath, [controller, '--workspace', f.root, 'test', 'run', '--goal', f.goal], {
    encoding: 'utf8', env: failEnv,
  });
  assert.equal(JSON.parse(failed.stdout).passed, false, failed.stdout + failed.stderr);
  const count = f.records().length;
  f.brief();
  assert.equal(f.records().length, count + 1, 'the controller must make a new observation after the newer failure');
});

// verifies: B-59ad13e5
test('a provable Node goal uses targeted execution rather than refusing an unnecessary coarse run', (t) => {
  const f = fixture(t);
  const behavior = JSON.parse(f.run('behavior', 'capture', '--statement', 'The product returns a value', '--applies-to', 'product.mjs', '--defect', 'The returned value needs correction')).behavior_id;
  writeFileSync(join(f.root, 'product.mjs'), `// governs: ${behavior}\nexport function value() { return 1; }\n`);
  writeFileSync(join(f.root, 'product.test.mjs'), `import test from 'node:test';\n// verifies: ${behavior}\ntest('product value', () => {});\n`);
  const reporter = new URL('../lib/node-test-reporter.mjs', import.meta.url).href;
  f.run('test', 'configure', '--pattern', '*.test.mjs', '--command', `node --test --test-reporter='${reporter}' {files}`, '--results', 'node', '--approved-by', 'Fixture');
  f.git('add', '-A');
  f.git('commit', '--quiet', '-m', 'annotated Node product');
  const goal = JSON.parse(f.run('goal', 'start', '--title', 'Targeted brief', '--outcome', 'The value is corrected', '--success', 'Two is returned', '--from-defect', behavior, '--input-form', 'none|This fixture accepts no uncontrolled inputs')).goal_id;
  targetedRunGoal(f.root, goal);
  f.run('work', 'add', '--goal', goal, '--title', 'Correct value');
  f.run('work', 'start', '--goal', goal, '--node', 'WORK-0001');
  writeFileSync(join(f.root, 'product.mjs'), `// governs: ${behavior}\nexport function value() { return 2; }\n`);
  f.git('add', '-A');
  f.git('commit', '--quiet', '-m', 'correct value');
  f.run('work', 'done', '--satisfies', 'SC-0001', '--claim', 'fixture work delivering the criterion this test asserts on', '--goal', goal, '--node', 'WORK-0001', '--changed', 'product.mjs');
  f.run('test', 'run', '--goal', goal, '--dry-run');
  const brief = f.run('certify', 'brief', '--goal', goal);
  assert.match(brief, /^tests: RUN-.*1 passed, 0 failed/m);
  const record = storedRecord(join(f.root, '.gdd/test-runs', f.records()[0]));
  assert.equal(record.kind, 'targeted');
});

// verifies: B-9eb0f797
test('an advisor brief on a dirty checkout records only a targeted run, labelled dirty and not certification', (t) => {
  const f = fixture(t);
  const behavior = JSON.parse(f.run('behavior', 'capture', '--statement', 'The product returns a value', '--applies-to', 'product.mjs', '--defect', 'The returned value needs correction')).behavior_id;
  writeFileSync(join(f.root, 'product.mjs'), `// governs: ${behavior}\nexport function value() { return 1; }\n`);
  writeFileSync(join(f.root, 'product.test.mjs'), `import test from 'node:test';\n// verifies: ${behavior}\ntest('product value', () => {});\n`);
  const reporter = new URL('../lib/node-test-reporter.mjs', import.meta.url).href;
  f.run('test', 'configure', '--pattern', '*.test.mjs', '--command', `node --test --test-reporter='${reporter}' {files}`, '--results', 'node', '--approved-by', 'Fixture');
  f.git('add', '-A');
  f.git('commit', '--quiet', '-m', 'annotated Node product');
  const goal = JSON.parse(f.run('goal', 'start', '--title', 'Targeted advisor brief', '--outcome', 'The value is corrected', '--success', 'Two is returned', '--from-defect', behavior, '--input-form', 'none|This fixture accepts no uncontrolled inputs')).goal_id;
  targetedRunGoal(f.root, goal);
  f.run('work', 'add', '--goal', goal, '--title', 'Correct value');
  f.run('work', 'start', '--goal', goal, '--node', 'WORK-0001');
  // A fake advisor rung: it only has to exit 0 so the brief is written.
  const bin = join(f.root, 'fake-bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'codex'), '#!/bin/sh\necho reviewed\n');
  chmodSync(join(bin, 'codex'), 0o755);
  f.run('models', 'set', '--role', 'advisor', '--rung', 'codex some-model high', '--approved-by', 'Fixture');
  f.git('add', '-A');
  f.git('commit', '--quiet', '-m', 'advisor ladder');
  writeFileSync(join(f.root, 'product.mjs'), `// governs: ${behavior}\nexport function value() { return 2; }\n`);
  f.git('add', '-A');
  f.git('commit', '--quiet', '-m', 'correct value');
  f.run('work', 'done', '--satisfies', 'SC-0001', '--claim', 'fixture work delivering the criterion this test asserts on', '--goal', goal, '--node', 'WORK-0001', '--changed', 'product.mjs');
  // Left uncommitted: the checkout the advisor is briefed on is dirty.
  writeFileSync(join(f.root, 'notes.txt'), 'scratch\n');
  const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` };
  delete env.NODE_TEST_CONTEXT;
  delete env.GDD_GATES_RUNNING;
  delete env.GDD_CERTIFICATION_CONFIG;
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', f.root, '--json', 'run', '--role', 'advisor', '--goal', goal]), { encoding: 'utf8', env });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const prompt = readFileSync(join(f.root, JSON.parse(result.stdout).stdout_path, '../brief.md'), 'utf8');
  const gates = prompt.split('Gates at HEAD:\n')[1].split('\n\n')[0];
  assert.match(gates, /^tests: RUN-.*1 passed, 0 failed.*; dirty checkout$/m);
  assert.match(gates, /^scope: a targeted run of the tests this goal's changes affect, recorded for this brief$/m);
  assert.match(gates, /^These results do not by themselves meet certification or goal close, which make their own checks\.$/m);
  assert.equal(f.records().length, 1);
  assert.equal(storedRecord(join(f.root, '.gdd/test-runs', f.records()[0])).kind, 'targeted');
});

/** The Gates at HEAD block of a brief. */
function gatesOf(brief) {
  const gates = brief.split('Gates at HEAD:\n')[1]?.split('\n\n')[0];
  assert.ok(gates, brief);
  return gates;
}

// verifies: B-59ad13e5, B-a3a1a8a4
test('a brief on an unchanged dirty checkout reuses the passing run, and names the file or variable that changed', (t) => {
  const f = fixture(t);
  f.run('certify', 'configure', '--reviewer', 'fixture', '--invoke', reportInvocation('echo VERDICT: PASS'), '--approved-by', 'Fixture');
  f.git('add', '-A');
  f.git('commit', '--quiet', '-m', 'reviewer');
  // Left uncommitted: every pass below briefs a dirty checkout.
  writeFileSync(join(f.root, 'notes.txt'), 'draft\n');
  const first = gatesOf(f.brief());
  assert.equal(f.records().length, 1);
  assert.match(first, /^tests: RUN-.*; dirty checkout$/m);
  assert.doesNotMatch(first, /^test reuse:/m, 'nothing earlier to reuse');
  const run = /^tests: (RUN-[^;]+);/m.exec(first)[1];
  const second = gatesOf(f.brief());
  assert.equal(f.records().length, 1, 'the review pass is not run again');
  assert.match(second, new RegExp(`^tests: ${run}; .*; dirty checkout$`, 'm'));
  assert.match(second, new RegExp(`^test reuse: ${run} reused on a dirty checkout: commit, selection, inputs and environment are unchanged since it ran$`, 'm'));
  // certify run's review and certification passes. The stand-in reviewer copies its brief into
  // .gdd/fixture-brief.txt, an ordinary file a real read-only reviewer never writes, so it is
  // removed after each reviewer call; while it exists the brief names it as a changed input.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.GDD_GATES_RUNNING;
  delete env.GDD_CERTIFICATION_CONFIG;
  const dirtyCertify = spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', f.root, 'certify', 'run', '--goal', f.goal, '--json']), { encoding: 'utf8', env });
  assert.notEqual(dirtyCertify.status, 0, dirtyCertify.stdout + dirtyCertify.stderr);
  const dirtyBody = JSON.parse(dirtyCertify.stdout);
  assert.equal(dirtyBody.code, 'dirty_working_tree', JSON.stringify(dirtyBody));
  assert.ok(dirtyBody.details?.non_gdd_paths?.includes('notes.txt'), JSON.stringify(dirtyBody));
  assert.equal(f.records().length, 1, 'refused dirty certify run records no new test run');
  f.git('add', 'notes.txt');
  f.git('commit', '--quiet', '-m', 'notes');
  f.run('behavior', 'capture', '--goal', f.goal, '--statement', 'Fixture notes are tracked.', '--applies-to', 'notes.txt', '--file-grain', 'notes.txt|Plain text fixture notes');
  const clean = gatesOf(f.brief());
  const cleanRun = /^tests: (RUN-[^;]+);/m.exec(clean)[1];
  assert.equal(f.records().length, 2);
  const invoke = (args) => {
    const result = spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', f.root, ...args]), { encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const brief = join(f.root, '.gdd/fixture-brief.txt');
    if (args[0] === 'certify') {
      const gates = gatesOf(readFileSync(brief, 'utf8'));
      assert.match(gates, new RegExp(`^tests: ${cleanRun}; `, 'm'));
      assert.match(gates, new RegExp(`^test reuse: ${cleanRun} reused on a dirty checkout`, 'm'));
      rmSync(brief);
    }
    return JSON.parse(result.stdout);
  };
  const args = ['certify', 'run', '--goal', f.goal, '--json'];
  const certified = finishFixtureReview(invoke(args), invoke, args, f.root);
  assert.equal(certified.ok, true, JSON.stringify(certified));
  assert.equal(f.records().length, 2, 'both certification passes reuse the clean passing run');
  writeFileSync(join(f.root, 'notes.txt'), 'edited\n');
  const edited = gatesOf(f.brief());
  assert.equal(f.records().length, 3);
  assert.match(edited, new RegExp(`^test reuse: ${cleanRun} not reused: 1 inputs changed: notes\\.txt; recorded (targeted|coarse) run RUN-\\S+$`, 'm'));
  const variable = gatesOf(f.briefEnv({ GDD_FIXTURE_VARIABLE: 'fixture-value-8812' }));
  assert.equal(f.records().length, 4);
  assert.match(variable, /^test reuse: RUN-\S+ not reused: environment changed: GDD_FIXTURE_VARIABLE; recorded (targeted|coarse) run RUN-\S+$/m);
  assert.doesNotMatch(variable, /fixture-value-8812/);
});

// verifies: B-59ad13e5, B-23f6b36f
test('a dirty run that stored no input snapshot is not reused, and the brief says so', (t) => {
  const f = fixture(t);
  // The test writes a file while it runs, so the snapshot before differs from the one after.
  writeFileSync(join(f.root, 'product.test.mjs'), "import test from 'node:test'; import { writeFileSync } from 'node:fs';\ntest('product result', () => { writeFileSync('during-run.txt', String(process.hrtime.bigint())); });\n");
  // Reuse asks whether the stored run passed, and a passing run needs a reported
  // position for every selected registration (B-b2f81460). TAP reports none, so
  // this fixture configures the reporter that does.
  const reporter = new URL('../lib/node-test-reporter.mjs', import.meta.url).href;
  f.run('test', 'configure', '--pattern', '*.test.mjs', '--command', `node --test --test-reporter='${reporter}' {files}`, '--results', 'node', '--approved-by', 'Fixture');
  f.git('add', '-A');
  f.git('commit', '--quiet', '-m', 'writes during the run');
  writeFileSync(join(f.root, 'notes.txt'), 'draft\n');
  const first = gatesOf(f.brief());
  const run = /^tests: (RUN-[^;]+);/m.exec(first)[1];
  const stored = storedRecord(join(f.root, '.gdd/test-runs', run + '.json'));
  assert.equal(stored.dirty, true);
  assert.equal(stored.inputs, null, 'a snapshot that moved during the run is not kept');
  const second = gatesOf(f.brief());
  assert.equal(f.records().length, 2);
  assert.match(second, new RegExp(`^test reuse: ${run} not reused: it stored no input snapshot; recorded (targeted|coarse) run RUN-\\S+$`, 'm'));
});

// verifies: B-59ad13e5, B-a3a1a8a4
test('a brief whose current snapshot cannot be taken says the inputs could not be read and records a fresh run', (t) => {
  const f = fixture(t);
  writeFileSync(join(f.root, 'notes.txt'), 'draft\n');
  const run = /^tests: (RUN-[^;]+);/m.exec(gatesOf(f.brief()))[1];
  writeFileSync(join(f.root, '.gdd/test-inputs.json'), '{ not json');
  const second = gatesOf(f.brief());
  assert.equal(f.records().length, 2);
  assert.match(second, new RegExp(`^test reuse: ${run} not reused: inputs could not be read: \\.gdd/test-inputs\\.json does not parse: .*; recorded (targeted|coarse) run RUN-\\S+$`, 'm'));
});

// verifies: B-59ad13e5
test('a dirty run recorded directly with test run is not reused by a brief, which names GDD_GATES_RUNNING', (t) => {
  const f = fixture(t);
  writeFileSync(join(f.root, 'notes.txt'), 'draft\n');
  const direct = JSON.parse(f.run('test', 'run', '--goal', f.goal, '--mode', 'coarse'));
  assert.equal(direct.passed, true, JSON.stringify(direct));
  const gates = gatesOf(f.brief());
  assert.equal(f.records().length, 2);
  assert.match(gates, new RegExp(`^test reuse: ${direct.id} not reused: environment changed: GDD_GATES_RUNNING; recorded (targeted|coarse) run RUN-\\S+$`, 'm'));
});
