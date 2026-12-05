// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { childRunning, hostSandboxSkip } from "./process-fixture.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createServer } from "node:http";
import test, { after, afterEach } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { controller, processRoot, script, launch, terminate, terminateChildren, collect, CERTIFIER_WALK, fixture, fakeAt, helperOnPosix, setLadder, run, RACE_TIMEOUT, HANG, calls, registerChildTeardown } from "./certify-script-fixture.mjs";
import { windowsGitBash } from "./fakegit-fixture.mjs";
import { mockAgyBody } from "./run-fixture.mjs";

registerChildTeardown(afterEach, after);


// verifies: B-6f8ed47f
test("certify.sh refuses without both arguments", async () => {
  const f = fixture({});
  const result = await collect(launch(windowsGitBash(), [script, f.brief]));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /workspace root required/);
});


// The brief's kind is read off its first line, and only that kind's
// instructions reach the reviewer. The fake `codex` logs its argv, so the
// prompt the rung was actually given is what these assert against -- no
// reviewer runs and no tokens are spent.

const TEST_ORDER_SENTENCE = 'The order in which tests and code were written cannot be shown from controller evidence and is never a finding, a gap, NOT MET or a FAIL.';


for (const kind of ['Certification brief:', 'Consistency sweep brief:']) {
// verifies: B-8af370aa
test(`certify.sh requires a three-section judgment without test execution for ${kind}`, async () => {
  const f = fixture({ codex: 'echo "GDD_REPORT_BEGIN"; echo "{}"; echo "GDD_REPORT_END"; echo "VERDICT: PASS"' });
  writeFileSync(f.brief, `${kind} GOAL-fixture\n`);
  const result = await run(f);
  assert.equal(result.status, 0, result.stderr);
  const prompt = calls(f).find((line) => line.startsWith('codex '));
  assert.match(prompt, /Never run tests or a test runner/);
  for (const heading of ['Process followed', 'Evidence traced', 'Gaps routed back']) {
    assert.ok(prompt.includes(`'${heading}'`), `missing report section: ${heading}`);
  }
  assert.match(prompt, /controller-produced evidence/);
  assert.doesNotMatch(prompt, /failing without the change|failing-before-change|written before code/);
  assert.ok(prompt.includes(TEST_ORDER_SENTENCE), 'missing the test-order sentence');
  for (const owner of ['gates:', 'coder:', 'reviewer:']) assert.ok(prompt.includes(owner));
  assert.ok(prompt.includes('coder: for a criterion no test covers or an implementation repair'));
  assert.match(prompt, /outside the JSON frame/);
  assert.doesNotMatch(prompt, /node --test|run the tests/i);
  assert.ok(prompt.includes('Time matters here: do not spend time that can be avoided, and the earlier a correct result is obtained, the better.'));
});
}


// verifies: B-8af370aa
test("certify.sh sends goal-certification instructions for a brief whose first line names a goal", async () => {
  const f = fixture({ codex: 'echo "VERDICT: PASS"' });
  writeFileSync(f.brief, [
    "Certification brief: GOAL-2026-09-fixture",
    "",
    "Behaviors this goal wrote, and their neighbours:",
    "  B-00000001 shares .gdd-controller/gdd.mjs:1 with B-00000002",
    "",
    "What to hunt:",
    "  a case the wording covers but the implementation misses",
  ].join("\n") + "\n");
  const result = await run(f);
  assert.equal(result.status, 0, result.stderr);
  const prompt = calls(f).find((line) => line.startsWith("codex "));
  assert.match(prompt, /This brief is a GOAL certification/);
  assert.match(prompt, /EVERY success criterion and EVERY constraint/);
  // The shape that misled the reviewer is named as context, not as a reason
  // to skip a criterion, and the reviewer is never asked to decide the kind.
  assert.match(prompt, /never a reason to leave a criterion unscored/);
  assert.doesNotMatch(prompt, /This brief is ONE BATCH/);
  assert.doesNotMatch(prompt, /If the brief is a consistency-sweep batch/);
  assert.match(prompt, /Complete every requested check, continue after discovering a defect/);
  assert.match(prompt, /report all discovered findings together without a numeric cap/);
  assert.match(prompt, /relative paths, absolute paths, temporary files, product interactions and commands absent from .gdd\/tests.json/);
  assert.match(prompt, /technical goal's stated purpose or constraints/);
  assert.match(prompt, /ignore_rejected for a person to decide/);
  assert.match(prompt, /DEFER never excuses unfinished checks/);
  assert.match(prompt, /return one complete replacement report rather than a patch/);
  assert.match(prompt, /Keep reviewer permissions read-only/);
  assert.doesNotMatch(prompt, /End your reply with a single final line/);
});


// verifies: B-8af370aa
test("certify.sh keeps historical records non-blocking in goal and sweep prompts", async () => {
  for (const first of ["Certification brief: GOAL-2026-09-fixture", "Consistency sweep brief: GOAL-2026-09-fixture, batch 1 of 1"]) {
    const f = fixture({ codex: first.startsWith('Certification') ? 'echo "GDD_REPORT_BEGIN"' : 'echo "VERDICT: PASS"' });
    writeFileSync(f.brief, first + "\n");
    const result = await run(f);
    assert.equal(result.status, 0, result.stderr);
    const prompt = calls(f).find((line) => line.startsWith("codex "));
    if (first.startsWith("Certification")) {
      assert.match(prompt, /Evidence summaries and prior resolutions are observations at their recorded commits/);
      assert.match(prompt, /A misplaced governs or verifies anchor blocks only when it changes which behavior goal close checks/);
      assert.doesNotMatch(prompt, /End your reply with a single final line/);
    } else {
      assert.match(prompt, /Evidence summaries, finding resolutions, and the text of earlier rounds are history/);
      assert.match(prompt, /name the behavior that would be skipped/);
    }
  }
});


// verifies: B-8af370aa
test("certify.sh sends sweep-batch instructions for a brief whose first line names a sweep batch", async () => {
  const f = fixture({ codex: 'echo "VERDICT: PASS"' });
  writeFileSync(f.brief, [
    "Consistency sweep brief: GOAL-2026-09-fixture (work item WORK-0001), batch 2 of 7",
    "",
    "What to hunt:",
    "  contradictions, duplicates, misplaced anchors",
  ].join("\n") + "\n");
  const result = await run(f);
  assert.equal(result.status, 0, result.stderr);
  const prompt = calls(f).find((line) => line.startsWith("codex "));
  assert.match(prompt, /This brief is ONE BATCH of a consistency sweep/);
  assert.match(prompt, /It carries no success criteria and no constraints/);
  assert.doesNotMatch(prompt, /This brief is a GOAL certification/);
  assert.doesNotMatch(prompt, /EVERY success criterion/);
  // The first-round / follow-up-round rules are the goal brief's: a sweep
  // batch carries no 'Previous round' section for them to apply to.
  assert.doesNotMatch(prompt, /FOLLOW-UP ROUND/);
});


// verifies: B-8af370aa
test("certify.sh exits 3 on a brief whose first line names neither kind, without invoking a rung", async () => {
  const f = fixture({ codex: 'echo "VERDICT: PASS"' });
  writeFileSync(f.brief, "# brief\nSuccess criteria:\n  SC-0001 something\n");
  const result = await run(f);
  assert.equal(result.status, 3, result.stdout + result.stderr);
  assert.match(result.stderr, /unrecognised brief at/);
  assert.match(result.stderr, /first line: # brief/);
  assert.match(result.stderr, /expected it to begin 'Certification brief:' or 'Consistency sweep brief:'/);
  // No reviewer ran, so no tokens were spent guessing.
  assert.deepEqual(calls(f), []);
  assert.doesNotMatch(result.stdout, /VERDICT/);
});


// What earns a FAIL is the same rule for both kinds: substance fails, wording
// is a non-blocking note, and each item is read with its obviously implied
// bounds rather than letter by letter.

const judgementRules = (prompt) => {
  assert.match(prompt, /Reserve NOT MET, and VERDICT: FAIL, for substantive defects only/);
  assert.match(prompt, /behavior that is missing or incorrect, a required test that is missing, a constraint actually violated, or a claim that is false/);
  assert.match(prompt, /under a heading reading exactly 'Notes \(non-blocking\)'/);
  assert.match(prompt, /Notes never change an item's verdict or the final verdict/);
  assert.match(prompt, /by its reasonable reading/);
  assert.doesNotMatch(prompt, /AS WORDED/);
  // The shared frame survives around the rule.
  assert.match(prompt, /You are an adversarial certifier/);
  assert.match(prompt, /End your reply with a single final line reading exactly VERDICT: PASS or VERDICT: FAIL\./);
};


// verifies: B-8af370aa
test("certify.sh's goal-certification prompt scores each item by its reasonable reading and fails only substantive defects", async () => {
  const f = fixture({ codex: 'echo "VERDICT: PASS"' });
  writeFileSync(f.brief, "Certification brief: GOAL-2026-09-fixture\n\nSuccess criteria:\n  SC-0001 accepts any positive integer\n");
  const result = await run(f);
  assert.equal(result.status, 0, result.stderr);
  const prompt = calls(f).find((line) => line.startsWith("codex "));
  assert.match(prompt, /Judge substantive behavior by its reasonable reading inside the Operating envelope/);
  assert.match(prompt, /must satisfy both bars to block/);
  assert.match(prompt, /A review phase has no verdict and no assessments/);
  assert.match(prompt, /Propose FAIL only for still_failing findings with both bars met/);
  assert.doesNotMatch(prompt, /End your reply with a single final line reading exactly VERDICT/);
  assert.match(prompt, /EVERY constraint the brief lists is actually met by its reasonable reading/);
  assert.match(prompt, /including the bounds it obviously implies: a platform integer limit such as Number\.MAX_SAFE_INTEGER on 'any positive integer'/);
});


// verifies: B-8af370aa
test("certify.sh's sweep-batch prompt fails only substantive defects and keeps wording issues as non-blocking notes", async () => {
  const f = fixture({ codex: 'echo "VERDICT: PASS"' });
  writeFileSync(f.brief, "Consistency sweep brief: GOAL-2026-09-fixture (work item WORK-0001), batch 1 of 1\n");
  const result = await run(f);
  assert.equal(result.status, 0, result.stderr);
  const prompt = calls(f).find((line) => line.startsWith("codex "));
  judgementRules(prompt);
  assert.match(prompt, /This brief is ONE BATCH of a consistency sweep/);
});


// verifies: B-6f8ed47f
test("certify.sh does not carry a tokens used count that is not digits in thousands groups", async () => {
  const f = fixture({ codex: 'echo "VERDICT: PASS"; printf "tokens used\n1,5\n" >&2' });
  const result = await run(f);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /tokens used\n1,5\s*$/);
});


// verifies: B-92c801c6, B-0cca830e
test('CRLF goal and work report starts survive crashes and timeouts without fallback', async () => {
  for (const brief of ['Certification brief: fixture\n', 'Certification brief: fixture (work item WORK-0001)\n']) {
    for (const ending of ['exit 1', HANG]) {
      const output = 'review commentary\r\nGDD_REPORT_BEGIN\r\n{}\r\nGDD_REPORT_END\r\n';
      const f = fixture({ codex: `printf 'review commentary\\r\\nGDD_REPORT_BEGIN\\r\\n{}\\r\\nGDD_REPORT_END\\r\\n'; ${ending}`, claude: 'echo should-not-run' });
      writeFileSync(f.brief, brief);
      const result = await run(f, { GDD_CERTIFY_RUNG_TIMEOUT: RACE_TIMEOUT });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, output);
      assert.match(result.stderr, /answered by codex/);
      assert.deepEqual(calls(f).map(line => line.split(' ')[0]), ['codex']);
    }
  }
});


// verifies: B-92c801c6, B-0cca830e
test('report markers retain exact line and NUL boundaries with LF and CRLF', async () => {
  for (const marker of [
    'GDD_REPORT_BEGIN\\n{', 'GDD_REPORT_BEGIN', 'GDD_REPORT_BEGIN\\r\\n{',
    'noise\\000discard\\r\\nGDD_REPORT_BEGIN\\r\\n{',
    'Checked. GDD_REPORT_BEGIN\\n{', ' GDD_REPORT_BEGIN\\r\\n{',
  ]) {
    const f = fixture({ codex: `printf '${marker}'; exit 1`, claude: 'echo should-not-run' });
    writeFileSync(f.brief, 'Certification brief: fixture\n');
    const result = await run(f);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /answered by codex/, marker);
    assert.deepEqual(calls(f).map(line => line.split(' ')[0]), ['codex']);
  }
  for (const marker of [
    'GDD_REPORT_BEGIN \\r\\n', 'GDD_REPORT_BEGIN suffix\\r\\n',
    'gdd_report_begin\\r\\n', 'GDD_REPORT_BEGIN\\r\\r\\n', 'GDD_REPORT_BEGIN\\r',
    'GDD_REPORT_BEGIN\\r\\000\\n', 'noise\\000GDD_REPORT_BEGIN\\r\\n',
  ]) {
    const f = fixture({ codex: `printf '${marker}'; exit 1`, claude: 'echo fallback' });
    writeFileSync(f.brief, 'Certification brief: fixture\n');
    const result = await run(f);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /answered by claude/, marker);
    assert.deepEqual(calls(f).map(line => line.split(' ')[0]), ['codex', 'claude']);
  }
});


// verifies: B-da0626f8
test('goal report start retains malformed attempted answer after nonzero exit without fallback', async () => {
  const f = fixture({codex:"printf 'GDD_REPORT_BEGIN\\n{'; exit 1",claude:'echo should-not-run'});
  writeFileSync(f.brief, "Certification brief: GOAL-2026-09-fixture\n");
  const result=await run(f);
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/GDD_REPORT_BEGIN/);
  assert.doesNotMatch(readFileSync(f.log,'utf8'),/claude/);
  assert.match(readFileSync(f.log,'utf8'),/Complete every requested check/);
});

// verifies: B-da0626f8, B-92c801c6
test('sweep verdict answer survives nonzero exit with its original transport', async () => {
 const f=fixture({codex:'echo "VERDICT: FAIL"; exit 1',claude:'echo should-not-run'});
 writeFileSync(f.brief,'Consistency sweep brief: fixture\n');
 const result=await run(f);assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/VERDICT: FAIL/);assert.doesNotMatch(readFileSync(f.log,'utf8'),/claude/);
});


// verifies: B-6f8ed47f, B-da0626f8, B-0cca830e
test('review and certify phases invoke every hosted reviewer with read-only permissions', async () => {
  const aux = fixtureDir('gdd-prompt-grok-acp-');
  const grokAcp = mockAgyBody(aux, { filename: 'mock-grok-acp.mjs' });
  const probeOut = join(aux, 'grok-probe.json');
  for (const phase of ['review', 'certify']) {
    for (const [provider, rung, permission] of [
      ['codex', 'codex fixture high', /default_permissions=gddreview/],
      ['claude', 'claude fixture high', /^claude --print --model fixture --effort high --permission-mode plan /],
      ['grok', 'grok fixture high', /^grok --permission-mode plan agent --no-leader stdio$/],
      ['copilot', 'copilot fixture high', /--deny-tool.*write/],
    ]) {
      const f = fixture({});
      if (provider === 'codex') helperOnPosix(f);
      f.log = join(fixtureDir('gdd-prompt-log-'), 'calls.log');
      for (const args of [['init', '-q'], ['add', 'gdd', 'gdd.cmd'], ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture']]) {
        const done = spawnSync('git', ['-C', f.root, ...args], { encoding: 'utf8' });
        assert.equal(done.status, 0, done.stderr);
      }
      fakeAt(f, join(f.bin, provider), provider, provider === 'grok' ? grokAcp : 'printf "GDD_REPORT_BEGIN\\n{}\\nGDD_REPORT_END\\n"');
      setLadder(f, [rung]);
      writeFileSync(f.brief, `Certification brief: GOAL-2026-10-fixture\nReport request:\n${JSON.stringify({ protocol: 'gdd-certification/1', phase })}\n`);
      const result = await run(f, provider === 'grok' ? {
        GDD_MOCK_AGY_REPLY: 'GDD_REPORT_BEGIN\n{}\nGDD_REPORT_END\n',
        GDD_MOCK_AGY_PROBE_OUT: probeOut,
      } : {});
      assert.equal(result.status, 0, result.stderr);
      const call = calls(f).find(line => line.startsWith(provider + ' '));
      assert.match(call, permission, `${phase}: ${call}`);
      assert.doesNotMatch(call, /--permission-mode (acceptEdits|bypassPermissions|default)(?: |$)|-s workspace-write|--sandbox workspace-write/);
      const promptPayload = provider === 'grok' ? JSON.parse(readFileSync(probeOut, 'utf8')).promptText : call;
      assert.match(promptPayload, /review phase has no verdict and no assessments/);
      assert.match(promptPayload, /certify phase assesses every supplied finding and coder adjudication/);
    }
  }
});
