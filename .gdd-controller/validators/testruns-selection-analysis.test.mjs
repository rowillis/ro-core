// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { processRoot, nodeReporterCommand, controller, initRepo, write, commit, run, reportedTests, assertRunsWhole, unprovedPaths, testsPath, configure, bindCompleteResults, testRunIds } from "./testruns-fixture.mjs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fingerprint } from "../lib/core.mjs";
import { withSessionAction } from "../lib/sessions.mjs";
import { testRegistrationsIn, expandCommand, readTestRun, repositoryRevision, selectTargetedTests, runAllTests } from "../lib/testruns.mjs";

// verifies: B-b2f81460
test("targeted partial file filters exact names and never runs untraced siblings", (t) => {
  const workspace = initRepo(t,'gdd-targeted-filter-');
  assert.equal(run(workspace,['init']).status,0);
  const id = run(workspace,['behavior','capture','--statement','the operation returns correctly.','--applies-to','code.mjs']).body.behavior_id;
  write(workspace,'code.mjs',`// governs: ${id}\nexport function operation() { return 1; }\n`);
  write(workspace,'cases.test.mjs',`import test from 'node:test';\nimport assert from 'node:assert/strict';\nfunction sharedCase(value) { assert.equal(value > 0, true); }\n// verifies: ${id}\ntest('selected .*', () => sharedCase(1));\n// verifies: ${id}\ntest('selected sibling', () => sharedCase(2));\ntest('untraced', () => { throw Error('must not run'); });\n// verifies: none -- Independent literal sibling must remain unselected\ntest('selected .* suffix', () => { throw Error('must not run either'); });\n`);
  commit(workspace,'baseline');
  const goal = run(workspace,['goal','start','--title','partial tests','--outcome','only selected tests run','--success','selected tests pass','--legacy-source','fixture','--approved-by','Test Approver']).body.goal_id;
  write(workspace,'code.mjs',readFileSync(join(workspace,'code.mjs'),'utf8').replace('return 1','return 2'));
  assert.equal(configure(workspace,['--pattern','**/*.test.mjs','--command',nodeReporterCommand,'--results','node']).status,0);
  commit(workspace,'change');
  assert.equal(run(workspace,['test','run','--goal',goal]).body.code,'test_command_unconfigured');
  assert.equal(configure(workspace,['--pattern','**/*.test.mjs','--command',nodeReporterCommand.replace(' {files}',' --test-name-pattern={names} {files}'),'--results','node']).status,0);
  commit(workspace,'name filter');
  const before = readdirSync(join(workspace, '.gdd'), { recursive: true }).filter(path => statSync(join(workspace, '.gdd', path)).isFile()).sort().map(path => [path, readFileSync(join(workspace, '.gdd', path), 'utf8')]);
  const preview = run(workspace,['test','run','--goal',goal,'--dry-run']);
  const after = readdirSync(join(workspace, '.gdd'), { recursive: true }).filter(path => statSync(join(workspace, '.gdd', path)).isFile()).sort().map(path => [path, readFileSync(join(workspace, '.gdd', path), 'utf8')]);
  assert.deepEqual(after, before);
  assert.equal(preview.body.passed, null);
  assert.equal(preview.status,0,JSON.stringify(preview.body));
  const prepared = runAllTests(workspace,processRoot,{selection:preview.body,dryRun:true,now:'2026-10-07T00:00:00Z'});
  assert.equal(existsSync(join(workspace,'.gdd/test-runs')),false);
  const result = run(workspace,['test','run','--goal',goal]);
  assert.equal(result.status,0,JSON.stringify(result.body));
  assert.deepEqual(result.body.tests.map(item=>[item.title,item.result]),[['selected .*','pass'],['selected sibling','pass']]);
  assert.deepEqual(preview.body.tests.map(item=>[item.path,item.line,item.column,item.title]),result.body.tests.map(item=>[item.path,item.line,item.column,item.title]));
  assert.deepEqual(prepared.record.groups.map(group=>group.invocations.map(item=>item.command)),result.body.groups.map(group=>group.invocations.map(item=>item.command)));
  assert.deepEqual(reportedTests(result.body).filter(item=>item.outcome!=='skip').map(item=>item.title),['selected .*','selected sibling']);
  assert.deepEqual(result.body.untraced_skipped.map(item=>item.title),['untraced']);
});

// verifies: B-08bf4e79, B-b2f81460
test("certification decision cases retain all original names with isolatable literal registrations", () => {
  const workspace = fileURLToPath(new URL('../../', import.meta.url));
  // The cases are split across files so the runner can run them in parallel.
  const paths = [1, 2, 3, 4, 5, 6].map(part => `.gdd-controller/validators/certification-decisions-${part}.test.mjs`);
  const { registrations, diagnostics } = testRegistrationsIn(workspace, paths);
  assert.deepEqual(diagnostics, []);
  assert.equal(registrations.length, 141);
  assert.ok(registrations.every(site => site.metadata_valid && site.title !== null && !site.parent));
  const titles = registrations.map(site => site.title).sort();
  assert.equal(new Set(titles).size, titles.length);
  // Captured from Node's original registration calls without running callbacks, plus the regression routing a certifier-disputed ignore to assessment.
  assert.equal(createHash('sha256').update(JSON.stringify(titles)).digest('hex'), '8984ea188f9fbb15b697fedf12f8ed29159d5cf812a09a77f970dba8bdd24103');
});

// verifies: B-08bf4e79, B-b2f81460
test("certification review cases retain all original names with isolatable literal registrations", () => {
  const workspace = fileURLToPath(new URL('../../', import.meta.url));
  const paths = [
    '.gdd-controller/validators/certification-review.test.mjs',
    '.gdd-controller/validators/certification-review-recovery.test.mjs',
  ];
  const { registrations, diagnostics } = testRegistrationsIn(workspace, paths);
  assert.deepEqual(diagnostics, []);
  assert.equal(registrations.length, 82);
  assert.ok(registrations.every(site => site.metadata_valid && site.title !== null && !site.parent));
  const titles = registrations.map(site => site.title).sort();
  assert.equal(new Set(titles).size, titles.length);
  // Original inventory plus the regressions for settling repaired review gaps, recording a live certify receipt, keeping certifier reasons, re-planning a repeated certification cause, listing follow-up finding refs, a receipt's nonce and issued_at, certify-phase checks claimed by prior findings, B-fe00ae05's three live-receipt routing cases, six regressions for unreadable certifier reports (narrated begin line, spent ladder, same-rung correction, next-rung fallback, exhaustion marker), and updating the zero-finding provider-error title for single-pass promotion, and B-08aedf05's chronological correction-predecessor continuity regression.
  assert.equal(createHash('sha256').update(JSON.stringify(titles)).digest('hex'), 'a0b8a00721ca5f81681d53025322ed0c556888c621f31495debeac60ddb60eaa');
});

// verifies: B-b2f81460, B-53ccee58
test("targeted nested partial files run whole, executing parent and child", (t) => {
  for (const results of ['node', 'tap']) {
    for (const selected of ['parent', 'child', 'parent-untraced', 'suite']) {
      const workspace = initRepo(t, 'gdd-targeted-nested-');
      assert.equal(run(workspace, ['init']).status, 0);
      const behavior = run(workspace, ['behavior', 'capture', '--statement', 'nested selection follows the changed operation.', '--applies-to', 'base.mjs']).body.behavior_id;
      const other = run(workspace, ['behavior', 'capture', '--statement', 'unrelated operation remains independent.', '--applies-to', 'other.mjs']).body.behavior_id;
      write(workspace, 'base.mjs', `// governs: ${behavior}\nexport const base = 1;\n`);
      const parentId = selected === 'child' ? other : behavior;
      const childAnchor = selected === 'parent-untraced' ? '' : `// verifies: ${selected === 'child' ? behavior : other}\n`;
      write(workspace, 'nested.test.mjs', `import { test, describe, it } from 'node:test';\nimport { appendFileSync } from 'node:fs';\n// verifies: ${parentId}\n${selected === 'suite' ? 'describe' : 'test'}('parent', async () => {\n  appendFileSync('executed.txt', 'parent\\n');\n  ${childAnchor}${selected === 'suite' ? 'it' : 'test'}('child', () => appendFileSync('executed.txt', 'child\\n'));\n});\n`);
      const command = results === 'node' ? nodeReporterCommand : 'node --test --test-reporter=tap {files}';
      assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', command.replace(' {files}', ' --test-name-pattern={names} {files}'), '--results', results]).status, 0);
      commit(workspace, 'nested baseline');
      const goal = run(workspace, ['goal', 'start', '--title', 'nested selection', '--outcome', 'only selected tests execute', '--success', 'unsafe filters refuse', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
      write(workspace, 'base.mjs', `// governs: ${behavior}\nexport const base = 2;\n`);
      commit(workspace, 'reach nested registration');
      const goalFiles = ['goal.json', 'graph.json', 'events.jsonl', 'goal.md'].map(file => join(workspace, '.gdd/goals', goal, file));
      const before = goalFiles.map(file => readFileSync(file, 'utf8'));
      const runsPath = join(workspace, '.gdd/test-runs');
      const runsBefore = existsSync(runsPath) ? readdirSync(runsPath) : [];
      // A title filter cannot isolate a nested partial file, so it runs whole (B-53ccee58).
      const dry = run(workspace, ['test', 'run', '--goal', goal, '--dry-run']);
      assertRunsWhole(dry, 'nested.test.mjs', true);
      assert.equal(dry.body.whole_files[0].proved, true, JSON.stringify(dry.body));
      assert.deepEqual(goalFiles.map(file => readFileSync(file, 'utf8')), before);
      assert.deepEqual(existsSync(runsPath) ? readdirSync(runsPath) : [], runsBefore);
      const result = run(workspace, ['test', 'run', '--goal', goal]);
      assertRunsWhole(result, 'nested.test.mjs', false, undefined);
      assert.equal(result.body.groups[0].invocations[0].command.includes("--test-name-pattern='.*'"), true, JSON.stringify(result.body));
      assert.deepEqual(readFileSync(join(workspace, 'executed.txt'), 'utf8').trim().split('\n').sort(), ['child', 'parent']);
      write(workspace, 'nested.test.mjs', `import { test, describe, it } from 'node:test';\n// verifies: ${behavior}\n${selected === 'suite' ? 'describe' : 'test'}('parent', async () => {\n  // verifies: ${behavior}\n  ${selected === 'suite' ? 'it' : 'test'}('child', () => {});\n});\n`);
      commit(workspace, 'fully selected nested file');
      const full = run(workspace, ['test', 'run', '--goal', goal]);
      // TAP does not supply source positions for these passing results.
      assert.equal(full.body.passed, results === 'node', JSON.stringify(full.body));
      assert.equal(full.body.groups[0].invocations[0].command.includes("--test-name-pattern='.*'"), true);
      assert.equal(full.body.groups[0].invocations[0].verdict, 'pass');
      if (results === 'node') {
        const instances = full.body.groups[0].invocations[0].instances;
        const parent = instances.find(item => item.title === 'parent');
        const child = instances.find(item => item.title === 'child');
        assert.equal(instances.length, 2);
        assert.equal(child.parent_id, parent.instance_id);
        assert.equal(parent.kind, 'container');
        assert.equal(child.kind, 'test');
        for (const site of full.body.tests) {
          const instance = instances.find(item => item.title === site.title);
          assert.equal(site.result, 'pass');
          assert.equal(instance.binding.status, 'bound');
          assert.deepEqual([instance.binding.source.path, instance.binding.source.line, instance.binding.source.column], [site.path, site.line, site.column]);
        }
      }
    }
  }
});

// verifies: B-b2f81460
test("targeted coverage rejects commands executing excluded or unknown registrations", (t) => {
  for (const extra of ['excluded', 'unknown']) {
    const workspace = initRepo(t, "gdd-targeted-extra-");
    assert.equal(run(workspace, ["init"]).status, 0);
    const behavior = run(workspace, ["behavior", "capture", "--statement", "selected operation runs alone.", "--applies-to", "base.mjs"]).body.behavior_id;
    write(workspace, "base.mjs", `// governs: ${behavior}\nexport const base = 1;\n`);
    write(workspace, "cases.test.mjs", `import test from "node:test";\n// verifies: ${behavior}\ntest("selected", ${extra === 'unknown' ? 'async () => { await import("./helper.mjs"); }' : '() => {}'});\n${extra === 'excluded' ? 'test("excluded", () => {});\n' : ''}`);
    if (extra === 'unknown') write(workspace, 'helper.mjs', 'import test from "node:test";\ntest("unknown", () => {});\n');
    const command = nodeReporterCommand.replace('{files}', "--test-name-pattern='.*|'{names} {files}");
    assert.equal(configure(workspace, ["--pattern", "**/*.test.mjs", "--command", command, "--results", "node"]).status, 0);
    commit(workspace, "baseline");
    const goal = run(workspace, ["goal", "start", "--title", "extra execution", "--outcome", "only selected registrations execute", "--success", "extra coverage fails", "--legacy-source", "fixture", "--approved-by", "Test Approver"]).body.goal_id;
    write(workspace, "base.mjs", `// governs: ${behavior}\nexport const base = 2;\n`);
    commit(workspace, "change");
    const result = run(workspace, ["test", "run", "--goal", goal]);
    assert.deepEqual(result.body.tests.map(site => site.result), ["pass"]);
    const invocation = result.body.groups[0].invocations[0];
    assert.equal(invocation.report_validity, 'valid');
    assert.equal(invocation.completion, 'complete');
    assert.equal(invocation.verdict, 'pass');
    const observation = reportedTests(result.body).find(item => item.title === extra);
    assert.equal(observation.outcome, 'pass');
    assert.equal(observation.binding.status === 'bound', extra === 'excluded');
    assert.equal(result.body.passed, false);
    assert.equal(result.status, 1);
  }
});

// verifies: B-b2f81460, B-fb64c266
test("targeted mixed files isolate partial filters from fully selected computed titles", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-mixed-');
  assert.equal(run(workspace, ['init']).status, 0);
  const behavior = run(workspace, ['behavior', 'capture', '--statement', 'mixed registrations execute independently.', '--applies-to', 'base.mjs']).body.behavior_id;
  write(workspace, 'base.mjs', `// governs: ${behavior}\nexport const base = 1;\n`);
  write(workspace, 'full.test.mjs', `import test from 'node:test';\nimport { appendFileSync } from 'node:fs';\nfor (const row of [1, 2]) {\n  // verifies: ${behavior}\n  test('computed ' + row, () => appendFileSync('executed.txt', 'full' + row + '\\n'));\n}\n`);
  for (const [file, selected, excluded] of [['a', 'selected .*', 'other'], ['b', 'other', 'selected .*']]) {
    write(workspace, `${file}.test.mjs`, `import test from 'node:test';\nimport { appendFileSync } from 'node:fs';\n// verifies: ${behavior}\ntest('${selected}', () => appendFileSync('executed.txt', '${file} selected\\n'));\ntest('${excluded}', () => appendFileSync('executed.txt', '${file} excluded\\n'));\n`);
  }
  const command = nodeReporterCommand.replace(' {files}', ' --test-name-pattern={names} {files}');
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', command, '--results', 'node']).status, 0);
  commit(workspace, 'mixed file baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'mixed files', '--outcome', 'selected registrations run', '--success', 'mixed files pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'base.mjs', `// governs: ${behavior}\nexport const base = 2;\n`);
  commit(workspace, 'reach selected registrations');
  const result = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(result.status, 0, JSON.stringify(result.body));
  assert.deepEqual(result.body.tests.map(site => site.result), ['pass', 'pass', 'pass']);
  assert.deepEqual(readFileSync(join(workspace, 'executed.txt'), 'utf8').trim().split('\n').sort(), ['a selected', 'b selected', 'full1', 'full2']);
  const invocations = result.body.groups[0].invocations;
  assert.deepEqual(invocations.map(item => item.files), [['full.test.mjs'], ['a.test.mjs'], ['b.test.mjs']]);
  assert.deepEqual(reportedTests(result.body).map(item => item.binding.status), ['bound', 'bound', 'bound', 'bound']);
  rmSync(join(workspace, 'executed.txt'));
  const all = run(workspace, ['test', 'all']);
  assert.equal(all.status, 0, JSON.stringify(all.body));
  assert.equal(all.body.groups[0].invocations.length, 1);
  assert.deepEqual(readFileSync(join(workspace, 'executed.txt'), 'utf8').trim().split('\n').sort(), ['a excluded', 'a selected', 'b excluded', 'b selected', 'full1', 'full2']);
});

// verifies: B-b2f81460
test("targeted coverage rejects missing loop instances and unknown reports; empty selection passes", (t) => {
  const workspace = initRepo(t,'gdd-targeted-completeness-');
  assert.equal(run(workspace,['init']).status,0);
  write(workspace,'base.mjs','export const base = 1;\n'); commit(workspace,'base');
  const goal = run(workspace,['goal','start','--title','complete tests','--outcome','coverage is complete','--success','selected tests pass','--legacy-source','fixture','--approved-by','Test Approver']).body.goal_id;
  assert.equal(configure(workspace,['--pattern','**/*.test.mjs','--command',nodeReporterCommand,'--results','node']).status,0);
  const empty = run(workspace,['test','run','--goal',goal]);
  assert.equal(empty.status,0,JSON.stringify(empty.body)); assert.deepEqual(empty.body.tests,[]);
  write(workspace,'loop.test.mjs',"import test from 'node:test';\nfor (const row of []) test(String(row), () => {});\n");
  assert.equal(configure(workspace,['--pattern','**/*.test.mjs','--command',nodeReporterCommand,'--results','node']).status,0);
  commit(workspace,'absent registration');
  const absent = run(workspace,['test','run','--goal',goal]);
  assert.equal(absent.status,1,JSON.stringify(absent.body)); assert.equal(absent.body.tests[0].result,'not_reported');
  assert.equal(configure(workspace,['--pattern','**/*.test.mjs','--command','node --test --test-reporter=tap {files}','--results','node']).status,0);
  const unknown = run(workspace,['test','run','--goal',goal]);
  assert.equal(unknown.status,1,JSON.stringify(unknown.body));
  assert.equal(unknown.body.groups[0].invocations[0].report_validity,'invalid');
  assert.equal(unknown.body.tests[0].result,'not_reported');
  write(workspace,'loop.test.mjs',"import test from 'node:test';\nfor (const row of []) { test(String(row), () => {}); test('other', () => {}); }\n");
  commit(workspace,'ambiguous registration ownership');
  const ambiguous = run(workspace,['test','run','--goal',goal,'--dry-run']);
  assert.equal(ambiguous.body.code,'test_selection_unavailable',JSON.stringify(ambiguous.body));
});

// verifies: B-3a4c8236, B-08bf4e79, B-7820a064
test("multi-registration loops keep each local annotation and reject shared ownership", (t) => {
  const workspace = initRepo(t, 'gdd-loop-ownership-');
  const files = ['local.test.mjs', 'shared.test.mjs', 'missing.test.mjs', 'malformed.test.mjs'];
  const local = [
    'for (const row of [1, 2]) {',
    '  // verifies: B-aaaaaaaa',
    '  test(String(row), () => {});',
    '  for (const child of [1]) {',
    '    // verifies: B-bbbbbbbb',
    '    test(String(child), () => {});',
    '  }',
    '  // verifies: none -- Checks registration infrastructure without a product rule',
    '  test("infrastructure", () => {});',
    '}',
  ].join('\n');
  write(workspace, files[0], local);
  write(workspace, files[1], '// verifies: B-cccccccc\n' + local);
  write(workspace, files[2], local.replace('  // verifies: B-aaaaaaaa\n', ''));
  write(workspace, files[3], local.replace('B-bbbbbbbb', 'unknown'));
  const { registrations, diagnostics } = testRegistrationsIn(workspace, files);
  assert.deepEqual(diagnostics, []);
  const own = registrations.filter(site => site.path === files[0]);
  assert.deepEqual(own.map(site => site.metadata_valid), [true, true, true]);
  assert.deepEqual(own.map(site => site.verifies), [['B-aaaaaaaa'], ['B-bbbbbbbb'], []]);
  assert.deepEqual(own.map(site => site.annotation), ['behaviors', 'behaviors', 'none']);
  assert.deepEqual(own.map(site => site.title), [null, null, 'infrastructure']);
  const points = [own[0], own[1], own[0], own[2]].map(site => ({ title: 'runtime title', outcome: 'pass', location: { file: site.path, line: site.line, column: site.column } }));
  const bound = bindCompleteResults(workspace, files, registrations, points);
  assert.deepEqual(bound.map(point => point.binding.status), ['bound', 'bound', 'bound', 'bound']);
  assert.deepEqual(bound.map(point => point.binding.source.verifies), [['B-aaaaaaaa'], ['B-bbbbbbbb'], ['B-aaaaaaaa'], []]);
  assert.ok(registrations.filter(site => site.path !== files[0]).every(site => !site.metadata_valid));
  const liveFiles = ['behaviordelta', ...[1, 2, 3, 4, 5, 6].map(part => `certification-decisions-${part}`), 'idea-rename', 'policy-sheets'].map(name => `.gdd-controller/validators/${name}.test.mjs`);
  const live = testRegistrationsIn(join(processRoot, '..'), liveFiles);
  assert.deepEqual(live.diagnostics, []);
  assert.deepEqual(live.registrations.filter(site => !site.metadata_valid), []);
});

// verifies: B-08bf4e79, B-b2f81460, B-3a4c8236, B-7820a064, B-bb4b7de4, B-53ccee58
test("targeted selection validates explained-none anchors per registration", (t) => {
  const workspace = initRepo(t, 'gdd-local-none-');
  assert.equal(run(workspace, ['init']).status, 0);
  const behavior = run(workspace, ['behavior', 'capture', '--statement', 'local none selection reaches this rule.', '--applies-to', 'base.mjs']).body.behavior_id;
  write(workspace, 'base.mjs', `// governs: ${behavior}\nexport const base = 1;\n`);
  const id = `// verifies: ${behavior}\n`;
  const none = '// verifies: none -- Registration infrastructure without a product assertion\n';
  const sources = [
    id + `test('parent', () => {\n${none}test('child', () => {});\n});\n`,
    none + `test('parent', () => {\n${id}test('child', () => {});\n});\n`,
    `for (const row of [1]) {\n${id}test('selected', () => {});\n${none}test('excluded', () => {});\n}\n`,
    `for (const row of [1]) {\n${none}test('first', () => {});\n${none}test('second', () => {});\n}\n`,
  ];
  sources.forEach((source, index) => write(workspace, `case${index}.test.mjs`, "import test from 'node:test';\n" + source));
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand.replace(' {files}', ' --test-name-pattern={names} {files}'), '--results', 'node']).status, 0);
  commit(workspace, 'local none baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'local none', '--outcome', 'local none anchors select safely', '--success', 'independent anchors accepted', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'base.mjs', `// governs: ${behavior}\nexport const base = 2;\n`);
  commit(workspace, 'reach annotated registrations');
  const selected = selectTargetedTests(workspace, processRoot, JSON.parse(readFileSync(join(workspace, '.gdd/goals', goal, 'goal.json'), 'utf8')));
  assert.deepEqual(selected.tests.map(site => [site.path, site.title]), [['case0.test.mjs', 'parent'], ['case1.test.mjs', 'child'], ['case2.test.mjs', 'selected']]);
  assert.deepEqual(selected.untraced_skipped, []);
  // Analysis accepts the annotations; a partial file with nested registrations
  // cannot be isolated by a title filter, so preview and execution run it whole (B-53ccee58).
  for (const extra of [['--dry-run'], []]) {
    const whole = run(workspace, ['test', 'run', '--goal', goal, ...extra]);
    assert.equal(whole.status, 0, JSON.stringify(whole.body));
    assert.deepEqual(whole.body.whole_files.map(row => [row.path, row.included, row.proved]), [['case0.test.mjs', 'holds a selected registration', true], ['case1.test.mjs', 'holds a selected registration', true]], JSON.stringify(whole.body));
    assert.ok(whole.body.whole_files.every(row => /nested registrations/.test(row.reason)), JSON.stringify(whole.body));
    if (!extra.length) {
      assert.deepEqual(whole.body.tests.map(site => [site.title, site.result]), [['parent', 'pass'], ['child', 'pass'], ['selected', 'pass']], JSON.stringify(whole.body));
      assert.deepEqual(reportedTests(whole.body).filter(site => site.result !== 'skip').map(site => site.title).sort(), ['child', 'child', 'selected']);
    }
  }
  rmSync(join(workspace, 'case0.test.mjs'));
  rmSync(join(workspace, 'case1.test.mjs'));
  commit(workspace, 'isolate loop selection');
  const executed = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(executed.status, 0, JSON.stringify(executed.body));
  assert.deepEqual(executed.body.tests.map(site => [site.title, site.result]), [['selected', 'pass']]);
  assert.deepEqual(reportedTests(executed.body).filter(site => site.result !== 'skip').map(site => site.title), ['selected']);
  // Conflicts within one registration and unowned/malformed comments still refuse.
  for (const source of [none + id + "test('bad', () => {});\n", none + none + "test('bad', () => {});\n", "// verifies: none -- short\ntest('bad', () => {});\n", "// verifies: unknown\ntest('bad', () => {});\n", `for (const row of [1]) {\n${none}const helper = 1;\n${id}test('bad', () => {});\n}\n`]) {
    write(workspace, 'case2.test.mjs', "import test from 'node:test';\n" + source);
    commit(workspace, 'invalid annotation ownership');
    assert.equal(run(workspace, ['test', 'run', '--goal', goal, '--dry-run']).body.code, 'anchor_malformed');
  }
  rmSync(join(workspace, 'case2.test.mjs'));
  commit(workspace, 'only independent none registrations');
  const empty = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(empty.status, 0, JSON.stringify(empty.body));
  assert.deepEqual(empty.body.tests, []);
  assert.deepEqual(empty.body.groups, []);
});

// verifies: B-08bf4e79, B-b2f81460, B-3a4c8236, B-7820a064, B-53ccee58
test("targeted loop registrations run with local anchors and unknown partial names run whole", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-loop-ownership-');
  assert.equal(run(workspace, ['init']).status, 0);
  const behavior = run(workspace, ['behavior', 'capture', '--statement', 'loop registrations keep local annotations.', '--applies-to', 'base.mjs']).body.behavior_id;
  write(workspace, 'base.mjs', `// governs: ${behavior}\nexport const base = 1;\n`);
  const source = `import test from 'node:test';\nfor (const row of [1, 2]) {\n  // verifies: ${behavior}\n  test('first ' + row, () => {});\n  // verifies: ${behavior}\n  test('second ' + row, () => {});\n}\n`;
  // The unselected sibling fails only when its marker exists, so the file's text stays unchanged.
  const sibling = "// verifies: none -- Infrastructure sibling without a product behavior\ntest('sibling', () => { if (existsSync('sibling.fail')) throw new Error('sibling regression'); });\n";
  write(workspace, 'loop.test.mjs', source.replace("import test from 'node:test';\n", "import test from 'node:test';\nimport { existsSync } from 'node:fs';\n") + sibling);
  const command = nodeReporterCommand.replace(' {files}', ' --test-name-pattern={names} {files}');
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', command, '--results', 'node']).status, 0);
  commit(workspace, 'partial file baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'local loop anchors', '--outcome', 'loops have unique annotation owners', '--success', 'selected loops run', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  assert.ok(goal);
  write(workspace, 'base.mjs', `// governs: ${behavior}\nexport const base = 2;\n`);
  commit(workspace, 'reach the loop behavior');
  // Computed partial titles cannot be isolated by a name filter, so the file runs whole (B-53ccee58).
  const preview = run(workspace, ['test', 'run', '--goal', goal, '--dry-run']);
  assert.equal(preview.status, 0, JSON.stringify(preview.body));
  assert.deepEqual(preview.body.whole_files.map(row => [row.path, row.proved]), [['loop.test.mjs', true]], JSON.stringify(preview.body));
  assert.match(preview.body.whole_files[0].reason, /computed or indistinguishable titles/);
  assert.equal(existsSync(join(workspace, '.gdd/test-runs')), false);
  const wholeRun = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(wholeRun.status, 0, JSON.stringify(wholeRun.body));
  assert.deepEqual(wholeRun.body.tests.map(site => site.result), ['pass', 'pass']);
  assert.equal(reportedTests(wholeRun.body).length, 5);
  // A failing unselected sibling in a whole file fails the targeted run.
  write(workspace, 'sibling.fail', 'fail\n');
  const broken = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(broken.body.passed, false, JSON.stringify(broken.body));
  assert.deepEqual(broken.body.tests.map(site => site.result), ['pass', 'pass']);
  assert.deepEqual(reportedTests(broken.body).filter(site => site.result === 'fail').map(site => site.title), ['sibling']);
  rmSync(join(workspace, 'sibling.fail'));
  write(workspace, 'loop.test.mjs', source);
  commit(workspace, 'select the full loop file');
  const selected = run(workspace, ['test', 'run', '--goal', goal, '--dry-run']);
  assert.equal(selected.status, 0, JSON.stringify(selected.body));
  assert.deepEqual(selected.body.tests.map(site => site.line), [4, 6]);
  const executed = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(executed.status, 0, JSON.stringify(executed.body));
  assert.deepEqual(executed.body.tests.map(site => site.result), ['pass', 'pass']);
  assert.equal(reportedTests(executed.body).length, 4);
});

// verifies: B-08bf4e79, B-3a4c8236, B-7820a064
test("targeted body-local annotations select and bind existing regressions", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-body-anchors-');
  assert.equal(run(workspace, ['init']).status, 0);
  const behavior = run(workspace, ['behavior', 'capture', '--statement', 'body anchors retain regression coverage.', '--applies-to', 'base.mjs']).body.behavior_id;
  write(workspace, 'base.mjs', `// governs: ${behavior}\nexport const base = 1;\n`);
  write(workspace, 'body.test.mjs', `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { readFileSync } from 'node:fs';\ntest('body regression', () => {\n  // verifies: ${behavior}\n  assert.match(readFileSync(new URL('./base.mjs', import.meta.url), 'utf8'), /base = 1/);\n});\ntest('body none', () => {\n  // verifies: none -- Independent infrastructure fixture assertion\n  throw Error('excluded sibling must not execute');\n});\n`);
  write(workspace, 'loop-body.test.mjs', `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { readFileSync } from 'node:fs';\nfor (const row of [1, 2]) {\n  test('loop regression', () => {\n    // verifies: ${behavior}\n    assert.match(readFileSync(new URL('./base.mjs', import.meta.url), 'utf8'), /base = 1/);\n  });\n}\n`);
  const command = nodeReporterCommand.replace(' {files}', ' --test-name-pattern={names} {files}');
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', command, '--results', 'node']).status, 0);
  commit(workspace, 'body annotations baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'body annotations', '--outcome', 'body regressions execute', '--success', 'no empty pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'base.mjs', `// governs: ${behavior}\nexport const base = 2;\n`);
  commit(workspace, 'break governed operation');
  const selected = run(workspace, ['test', 'run', '--goal', goal, '--dry-run']);
  assert.equal(selected.status, 0, JSON.stringify(selected.body));
  assert.deepEqual(selected.body.tests.map(site => [site.title, site.verifies]), [['body regression', [behavior]], ['loop regression', [behavior]]]);
  assert.deepEqual(selected.body.untraced_skipped, []);
  const executed = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(executed.body.passed, false, JSON.stringify(executed.body));
  assert.deepEqual(executed.body.tests.map(site => site.result), ['fail', 'fail']);
  assert.deepEqual(reportedTests(executed.body).filter(site => site.result === 'fail').map(site => site.verifies), [[behavior], [behavior], [behavior]]);
  // Body ownership must not spread a nested child's annotation to its parent.
  write(workspace, 'nested.test.mjs', `import { describe, it } from 'node:test';\ndescribe('parent', () => {\n  // verifies: ${behavior}\n  it('child', () => {});\n});\n`);
  const sites = testRegistrationsIn(workspace, ['nested.test.mjs']).registrations;
  assert.deepEqual(sites.map(site => site.verifies), [[], [behavior]]);
  write(workspace, 'malformed.test.mjs', "import test from 'node:test';\ntest('malformed', () => {\n// verifies: unknown\n});\n");
  assert.equal(testRegistrationsIn(workspace, ['malformed.test.mjs']).registrations[0].metadata_valid, false);
});

// verifies: B-08bf4e79, B-0a5a789e, B-64c869dd, B-53ccee58
test("targeted selection refuses unsupported source and runs ambiguous partial titles whole", (t) => {
  const workspace = initRepo(t,'gdd-targeted-refusals-');
  assert.equal(run(workspace,['init']).status,0);
  write(workspace,'cases.test.mjs',"import test from 'node:test';\ntest('same', () => {});\ntest('same', () => {});\n");
  commit(workspace,'base');
  const goal = run(workspace,['goal','start','--title','safe selection','--outcome','unknown forms refuse','--success','refusals are safe','--legacy-source','fixture','--approved-by','Test Approver']).body.goal_id;
  write(workspace,'cases.test.mjs',"import test from 'node:test';\ntest('same', () => { console.log('changed'); });\ntest('same', () => {});\n");
  assert.equal(configure(workspace,['--pattern','**/*.test.mjs','--command',nodeReporterCommand.replace(' {files}',' --test-name-pattern={names} {files}'),'--results','node']).status,0);
  commit(workspace,'change');
  // A changed duplicate cannot be isolated by a name-only runner, so its file runs whole (B-53ccee58).
  const preview = run(workspace,['test','run','--goal',goal,'--dry-run']);
  assertRunsWhole(preview,'cases.test.mjs',true);
  assert.equal(existsSync(join(workspace,'.gdd/test-runs')),false);
  const result = run(workspace,['test','run','--goal',goal]);
  assertRunsWhole(result,'cases.test.mjs',false,false);
  assert.equal(reportedTests(result.body).length,2,JSON.stringify(result.body));
  assert.ok(result.body.groups[0].invocations[0].command.includes("--test-name-pattern='.*'"), JSON.stringify(result.body));
  // Targeted selection now holds, so the coarse route is unnecessary.
  assert.equal(run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse', '--dry-run']).body.code, 'coarse_run_unnecessary');
  write(workspace,'tests/example.py','def test_example():\n    assert True\n');
  assert.equal(configure(workspace,['--pattern','**/*.py','--command',nodeReporterCommand,'--results','exit']).status,0);
  commit(workspace,'unsupported test source');
  assert.equal(run(workspace,['test','run','--goal',goal,'--dry-run']).body.code,'test_selection_unavailable');
  rmSync(join(workspace, 'tests/example.py'));
  for (const path of ['fixtures/check.feature', 'fixtures/check.yaml', 'fixtures/check.test.json', 'fixtures/check.spec.md', 'tests/check.json', 'tests/check.md']) {
    write(workspace, path, 'unknown test framework or executable form\n');
    commit(workspace, 'unsupported form');
    const runIdsBefore = testRunIds(workspace);
    const refused = run(workspace, ['test', 'run', '--goal', goal, '--dry-run']);
    assert.equal(refused.body.code, 'test_selection_unavailable', JSON.stringify(refused.body));
    assert.deepEqual(refused.body.details.files, [path]);
    assert.deepEqual(testRunIds(workspace), runIdsBefore);
    rmSync(join(workspace, path));
  }
});

// verifies: B-08bf4e79, B-3a4c8236, B-53ccee58
test("targeted selection refuses unrecognized Node registration forms without empty passing evidence", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-node-forms-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'Node source forms', '--outcome', 'unsupported registrations refuse safely', '--success', 'no empty pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  const fail = "('must fail', () => { throw new Error('expected failure'); });";
  const sources = [
    "import { test as check } from 'node:test';\ncheck" + fail,
    "import check from 'node:test';\ncheck" + fail,
    "import * as runner from 'node:test';\nrunner.test" + fail,
    "import test from 'node:test';\nconst register = test;\nregister" + fail,
    "import test from 'node:test';\nfunction register() { test" + fail + " }\nregister();",
    "import test from 'node:test';\ntest['test']" + fail,
    "const { test: check } = await import('node:test');\ncheck" + fail,
    "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\nconst check = require('node:test');\ncheck" + fail,
    "const { test: check } = await import /* loader comment */ ('node:test');\ncheck" + fail,
    "import { describe } from './runner.mjs';\ndescribe" + fail,
    "import { describe as check } from './runner.mjs';\ncheck" + fail,
    "import { check } from './runner.mjs';\ncheck" + fail,
    "import { check as arbitrary } from './runner.mjs';\narbitrary" + fail,
    "import { check as format } from './runner.mjs';\nformat" + fail,
    "import { check as describe } from './runner.mjs';\ndescribe" + fail,
    "import test from './runner.mjs';\ntest" + fail,
    "import check from './runner.mjs';\ncheck" + fail,
    "import * as runner from './runner.mjs';\nrunner.test" + fail,
    "import runner from './namespace.mjs';\nrunner.test" + fail,
    "import test from 'node:test';\nimport { describe } from './runner.mjs';\ndescribe" + fail,
    ...['test', 'it', 'suite'].map(name => `import { ${name} } from './runner.mjs';\n${name}` + fail),
  ];
  write(workspace, 'runner.mjs', "export { test, test as default, test as describe, test as check, test as it, test as suite } from 'node:test';\n");
  write(workspace, 'namespace.mjs', "import * as runner from 'node:test';\nexport default runner;\n");
  const graphPath = join(workspace, '.gdd/goals', goal, 'graph.json');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  for (const source of sources) {
    write(workspace, 'forms.test.mjs', source + '\n');
    commit(workspace, 'unsupported executable registration');
    const direct = spawnSync(process.execPath, ['--test', 'forms.test.mjs'], { cwd: workspace, encoding: 'utf8', env });
    assert.equal(direct.status, 1, direct.stdout + direct.stderr);
    assert.match(direct.stdout, /must fail/, source);
    const before = readFileSync(graphPath, 'utf8');
    const runIdsBefore = testRunIds(workspace);
    for (const extra of [['--dry-run'], []]) {
      const result = run(workspace, ['test', 'run', '--goal', goal, ...extra]);
      assertRunsWhole(result, 'forms.test.mjs', extra.length > 0, true, source);
      if (extra.length) {
        assert.deepEqual(testRunIds(workspace), runIdsBefore);
        assert.equal(readFileSync(graphPath, 'utf8'), before);
      }
    }
  }
  // Recognized callees must execute their failure, never disappear into an empty pass.
  const supported = [
    "const describe = value => String(value);\nconst suite = { test: 'node:test' };\ntest",
    "await test", "if (true) test", "(test)", "test\n",
  ];
  for (const callee of supported) {
    write(workspace, 'forms.test.mjs', "import test from 'node:test';\n" + callee + fail + '\n');
    commit(workspace, 'supported registration');
    const selected = run(workspace, ['test', 'run', '--goal', goal, '--dry-run']);
    assert.equal(selected.body.tests.length, 1, JSON.stringify(selected.body));
    const executed = run(workspace, ['test', 'run', '--goal', goal]);
    assert.equal(executed.status, 1);
    assert.equal(executed.body.passed, false, JSON.stringify(executed.body));
    const result = executed.body.tests[0].result;
    assert.equal(result, 'fail', JSON.stringify(executed.body));
    assert.equal(executed.body.groups[0].invocations[0].instances[0].outcome, 'fail', JSON.stringify(executed.body));
  }
});

// verifies: B-08bf4e79, B-3a4c8236
test("targeted registration identity excludes ordinary local test-family helpers", (t) => {
  const helpers = [
    "const describe = value => String(value);",
    "function describe(value) { return String(value); }",
    "import { describe, format } from './helper.mjs';",
  ];
  for (const helper of helpers) {
    const workspace = initRepo(t, 'gdd-targeted-helper-identity-');
    assert.equal(run(workspace, ['init']).status, 0);
    const behavior = run(workspace, ['behavior', 'capture', '--statement', 'helper identity selects real registrations.', '--applies-to', 'base.mjs']).body.behavior_id;
    write(workspace, 'base.mjs', `// governs: ${behavior}\nexport const base = 1;\n`);
    write(workspace, 'helper.mjs', 'export const describe = value => String(value);\nexport const format = value => String(value);\n');
    assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand.replace('{files}', '--test-name-pattern={names} {files}'), '--results', 'node']).status, 0);
    write(workspace, 'identity.test.mjs', `import test from 'node:test';\n${helper.startsWith('import') ? '' : "import { format } from 'node:util';\n"}${helper}\nconst it = describe;\nconst suite = describe;\n// verifies: ${behavior}\ntest('selected', () => { describe(format('ordinary')); it('ordinary'); suite('ordinary'); });\n// verifies: none -- Checks excluded fixture registration independently\ntest('excluded', () => { throw Error('must not execute'); });\n`);
    commit(workspace, 'helper identity baseline');
    const goal = run(workspace, ['goal', 'start', '--title', `helper identity ${helpers.indexOf(helper)}`, '--outcome', 'only real selected registrations execute', '--success', 'helpers do not invent coverage', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
    write(workspace, 'base.mjs', `// governs: ${behavior}\nexport const base = 2;\n`);
    commit(workspace, 'reach selected behavior');
    const scanned = testRegistrationsIn(workspace, ['identity.test.mjs']);
    assert.deepEqual(scanned.registrations.map(site => site.title), ['selected', 'excluded']);
    const selected = run(workspace, ['test', 'run', '--goal', goal, '--dry-run']);
    assert.equal(selected.status, 0, JSON.stringify(selected.body));
    assert.equal(selected.body.tests.length, 1, JSON.stringify(selected.body));
    const executed = run(workspace, ['test', 'run', '--goal', goal]);
    assert.equal(executed.status, 0, JSON.stringify(executed.body));
    assert.equal(executed.body.passed, true);
    // Explicit suite imports still establish real nesting and runtime binding.
    write(workspace, 'identity.test.mjs', `import { describe, it } from 'node:test';\n// verifies: ${behavior}\ndescribe('parent', () => {\n  // verifies: ${behavior}\n  it('child', () => {});\n});\n`);
    const nested = testRegistrationsIn(workspace, ['identity.test.mjs']).registrations;
    assert.deepEqual(nested.map(site => site.title), ['parent', 'child']);
    assert.deepEqual(nested[1].parent, { line: nested[0].line, column: nested[0].column });
    // Legacy bare runner globals remain recognized unless locally bound.
    write(workspace, 'identity.test.mjs', `const describe = value => String(value);\n// verifies: ${behavior}\ntest('bare', () => describe('ordinary'));\n`);
    assert.deepEqual(testRegistrationsIn(workspace, ['identity.test.mjs']).registrations.map(site => site.title), ['bare']);
  }
});

// verifies: B-08bf4e79, B-53ccee58
test("targeted selection refuses unresolved named runner identities without inferring from names", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-unresolved-names-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'Unresolved named imports', '--outcome', 'unknown callable identities refuse', '--success', 'no name-based helper assumption', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  const graphPath = join(workspace, '.gdd/goals', goal, 'graph.json');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  write(workspace, 'runner.mjs', "import './helper.mjs';\nexport { test as check } from 'node:test';\n");
  for (const module of [
    "export { test as check } from 'node:test';\n",
    "export { check } from './runner.mjs';\n",
    "export { check } from 'unknown-runner';\n",
    "export { check } from './missing.mjs';\n",
    "export const check = await import(process.env.RUNNER);\n",
    "const api = await import('node:test');\nexport const check = api.test;\n",
    "export const check = (...args) => require('node:test').test(...args);\n",
  ]) {
    write(workspace, 'helper.mjs', module);
    for (const [binding, local] of [['check', 'check'], ['check as arbitrary', 'arbitrary'], ['check as format', 'format']]) {
      write(workspace, 'names.test.mjs', `import { ${binding} } from './helper.mjs';\n${local}('must fail', () => { throw Error('expected failure'); });\n`);
      commit(workspace, 'unresolved callable identity');
      const direct = spawnSync(process.execPath, ['--test', 'names.test.mjs'], { cwd: workspace, encoding: 'utf8', env });
      assert.equal(direct.status, 1, direct.stdout + direct.stderr);
      const before = readFileSync(graphPath, 'utf8');
      const runIdsBefore = testRunIds(workspace);
      for (const extra of [['--dry-run'], []]) {
        const result = run(workspace, ['test', 'run', '--goal', goal, ...extra]);
        assertRunsWhole(result, 'names.test.mjs', extra.length > 0, true, binding);
        if (extra.length) {
          assert.deepEqual(testRunIds(workspace), runIdsBefore);
          assert.equal(readFileSync(graphPath, 'utf8'), before);
        }
      }
    }
  }
});

// verifies: B-08bf4e79, B-b2f81460
test("targeted literal Node tests retain ordinary product and helper module imports", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-ordinary-imports-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  write(workspace, 'helper.mjs', "import { base } from './base.mjs';\nimport './bridge.mjs';\nimport { before } from 'node:test';\nif (process.env.NODE_TEST_CONTEXT) { const { after } = await import('node:test'); after(() => {}); }\nexport const check = value => value === base;\nexport default check;\n");
  write(workspace, 'bridge.mjs', "export { check, default } from './helper.mjs';\n");
  commit(workspace, 'ordinary modules');
  const goal = run(workspace, ['goal', 'start', '--title', 'Ordinary module identity', '--outcome', 'literal Node tests importing helpers execute', '--success', 'failing test remains selected', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  for (const imports of [
    "import { base } from './base.mjs';\nconst check = value => value === base;",
    "import { check } from './bridge.mjs';",
    "import { check as describe } from './bridge.mjs';\nconst check = describe;",
    "import check from './bridge.mjs';",
    "import * as helpers from './bridge.mjs';\nconst check = helpers.check;",
    "import './bridge.mjs';\nconst { check } = await import('./helper.mjs');",
  ]) {
    write(workspace, 'ordinary.test.mjs', `import test from 'node:test';\n${imports}\ntest('must fail', () => { if (check(1)) throw Error('ordinary product failure'); });\n`);
    commit(workspace, 'literal registration');
    const selected = run(workspace, ['test', 'run', '--goal', goal, '--dry-run']);
    assert.equal(selected.status, 0, JSON.stringify(selected.body));
    assert.deepEqual(selected.body.tests.map(site => site.title), ['must fail']);
    const executed = run(workspace, ['test', 'run', '--goal', goal]);
    assert.equal(executed.status, 1, JSON.stringify(executed.body));
    assert.equal(executed.body.passed, false);
    assert.deepEqual(executed.body.tests.map(site => site.result), ['fail']);
  }
});

// verifies: B-08bf4e79, B-53ccee58
test("targeted test-source preflight checks all loads and requires executable registrations", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-source-preflight-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  write(workspace, 'runner.mjs', "import test from 'node:test';\ntest('hidden failure', () => { throw Error('must fail'); });\n");
  commit(workspace, 'baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'Closed test source preflight', '--outcome', 'unsafe executable sources refuse', '--success', 'no empty evidence', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  const recognized = "import test from 'node:test';\ntest('recognized', () => {});\n";
  const hidden = "import('node:test').then(({test}) => test('hidden failure', () => { throw Error('must fail'); }))";
  for (const source of [
    "import './runner.mjs';\n",
    "await import('./runner.mjs');\n",
    recognized + "import './runner.mjs';\n",
    recognized + "await import('./runner.mjs');\n",
    recognized + "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\nrequire('./runner.mjs');\n",
    recognized + "await import(process.env.RUNNER);\n",
    recognized + "import 'unknown-runner';\n",
    recognized + "test('options', { timeout: (() => import(process.env.RUNNER))() }, () => {});\n",
    "import test, { describe } from 'node:test';\ntest('recognized', () => {});\ndescribe('suite', () => { return import(process.env.RUNNER); });\n",
    recognized + `await eval(${JSON.stringify(hidden)});\n`,
    recognized + `await Function(${JSON.stringify('return ' + hidden)})();\n`,
    recognized + "export { check } from './runner.mjs';\n",
    `await eval(${JSON.stringify(hidden)});\n`,
    `await Function(${JSON.stringify('return ' + hidden)})();\n`,
    "console.log('unrecognized executable source');\n",
  ]) {
    write(workspace, 'forms.test.mjs', source);
    commit(workspace, 'source preflight case');
    const graphPath = join(workspace, '.gdd/goals', goal, 'graph.json');
    const before = readFileSync(graphPath, 'utf8');
    const runIdsBefore = testRunIds(workspace);
    for (const extra of [['--dry-run'], []]) {
      const result = run(workspace, ['test', 'run', '--goal', goal, ...extra]);
      assertRunsWhole(result, 'forms.test.mjs', extra.length > 0, undefined, source);
      if (extra.length) {
        assert.deepEqual(testRunIds(workspace), runIdsBefore);
        assert.equal(readFileSync(graphPath, 'utf8'), before);
      }
    }
  }
});

// verifies: B-08bf4e79, B-53ccee58
test("targeted own tests compare duplicate titles as a text multiset", (t) => {
  const workspace = initRepo(t,'gdd-targeted-duplicates-');
  assert.equal(run(workspace,['init']).status,0);
  const source = "import test from 'node:test';\ntest('same', () => { console.log('first'); });\ntest('same', () => { console.log('second'); });\n";
  write(workspace,'same.test.mjs',source); commit(workspace,'base');
  const goal = run(workspace,['goal','start','--title','duplicate selection','--outcome','changed duplicates are selected','--success','one case selected','--legacy-source','fixture','--approved-by','Test Approver']).body.goal_id;
  write(workspace,'same.test.mjs',source.replace("console.log('second')","console.log('changed')")); commit(workspace,'change');
  assert.equal(configure(workspace,['--pattern','**/*.test.mjs','--command',nodeReporterCommand,'--results','node']).status,0);
  const selected = selectTargetedTests(workspace, processRoot, JSON.parse(readFileSync(join(workspace, '.gdd/goals', goal, 'goal.json'), 'utf8')));
  assert.deepEqual(selected.tests.map(site=>site.line),[3]);
  // Indistinguishable titles need no name filter: the file runs whole (B-53ccee58).
  assertRunsWhole(run(workspace,['test','run','--goal',goal,'--dry-run']),'same.test.mjs',true);
  assert.equal(configure(workspace,['--pattern','**/*.test.mjs','--command',nodeReporterCommand.replace(' {files}',' --test-name-pattern={names} {files}'),'--results','node']).status,0);
  for (const extra of [['--dry-run'], []]) {
    const refused = run(workspace,['test','run','--goal',goal,...extra]);
    assertRunsWhole(refused, 'same.test.mjs', extra.length > 0, false, '');
    if (extra.length) {
      assert.equal(existsSync(join(workspace,'.gdd/test-runs')),false);
    }
  }
});

// verifies: B-e58b8f35
test("manual test_run evidence is refused without mutating the graph", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-owned-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n'); commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'owned evidence', '--outcome', 'only controller evidence counts', '--success', 'manual runs refuse', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  const graphPath = join(workspace, '.gdd/goals', goal, 'graph.json');
  const before = readFileSync(graphPath, 'utf8');
  const result = run(workspace, ['evidence', 'record', '--goal', goal, '--subject', goal, '--kind', 'test_run', '--verdict', 'pass', '--summary', 'claimed pass']);
  assert.equal(result.body.code, 'controller_owned_kind', JSON.stringify(result.body));
  assert.equal(readFileSync(graphPath, 'utf8'), before);
});

// verifies: B-b7618055
test("targeted provenance authenticates exact session artifacts and protects staged and adjacent inputs", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-sessions-');
  assert.equal(run(workspace, ['init']).body.ok, true);
  write(workspace, '.gitignore', '.gdd/sessions/SESSION-*/session.json\n.gdd/.sessions.lock\n');
  const goal = run(workspace, ['goal', 'start', '--title', 'session provenance', '--outcome', 'session bookkeeping is clean', '--success', 'authenticated only', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  commit(workspace, 'goal baseline');
  const started = run(workspace, ['session', 'start', '--goal', goal, '--approved-by', 'Fixture human']).body;
  assert.equal(started.ok, true, JSON.stringify(started));
  const id = started.session.session_id;
  const snapshot = `.gdd/sessions/${id}/session.json`;
  const journal = '.gdd/sessions/events.jsonl';
  assert.equal(repositoryRevision(workspace, true).dirty, false, 'valid untracked session');
  commit(workspace, 'track session journal');
  withSessionAction({ workspace, processRoot, now: '2026-10-07T00:00:01Z', nowReadMs: Date.now(), flags: new Map([['now', ['2026-10-07T00:00:01Z']]]), actor: 'tester', intent: 'fixture admitted role', dryRun: false }, goal,
    { command: 'run', role: 'coder', subject: null }, () => {});
  assert.equal(repositoryRevision(workspace, true).dirty, false, 'authenticated admission and completion');
  assert.equal(repositoryRevision(workspace).dirty, true, 'full run still sees session edits');
  const valid = new Map([snapshot, journal].map(path => [path, readFileSync(join(workspace, path), 'utf8')]));
  // Tracked journal retains staged/forged/deleted checks.
  write(workspace, journal, '{');
  assert.equal(repositoryRevision(workspace, true).dirty, true, `malformed ${journal}`);
  execFileSync('git', ['-C', workspace, 'add', journal]);
  write(workspace, journal, valid.get(journal));
  assert.equal(repositoryRevision(workspace, true).dirty, true, `forged index hidden by valid working ${journal}`);
  execFileSync('git', ['-C', workspace, 'reset', '--quiet', 'HEAD', '--', journal]);
  rmSync(join(workspace, journal));
  assert.equal(repositoryRevision(workspace, true).dirty, true, `deleted ${journal}`);
  write(workspace, journal, valid.get(journal));
  execFileSync('git', ['-C', workspace, 'add', journal]);
  assert.equal(repositoryRevision(workspace, true).dirty, false, `valid staged ${journal}`);
  // Disposable snapshot stays clean if removed or valid untracked, but dirty if malformed, staged, symlinked, forged, or copied.
  write(workspace, snapshot, '{');
  assert.equal(repositoryRevision(workspace, true).dirty, true, `malformed ${snapshot}`);
  rmSync(join(workspace, snapshot));
  assert.equal(repositoryRevision(workspace, true).dirty, false, `absent disposable ${snapshot} is clean`);
  write(workspace, snapshot, valid.get(snapshot));
  assert.equal(repositoryRevision(workspace, true).dirty, false, `valid untracked ${snapshot}`);
  execFileSync('git', ['-C', workspace, 'add', '-f', snapshot]);
  assert.equal(repositoryRevision(workspace, true).dirty, true, `staged disposable ${snapshot} is dirty`);
  execFileSync('git', ['-C', workspace, 'reset', '--quiet', 'HEAD', '--', snapshot]);
  const forged = JSON.parse(valid.get(snapshot));
  forged.approved_by = 'Forged human';
  write(workspace, snapshot, JSON.stringify(forged));
  assert.equal(repositoryRevision(workspace, true).dirty, true, 'schema-valid snapshot without journal authentication');
  write(workspace, snapshot, valid.get(snapshot));
  const events = valid.get(journal).trim().split('\n').map(JSON.parse);
  delete events.at(-1).payload.result.finished_action;
  write(workspace, journal, events.map(JSON.stringify).join('\n') + '\n');
  assert.equal(repositoryRevision(workspace, true).dirty, true, 'unauthenticated action completion');
  write(workspace, journal, valid.get(journal));
  rmSync(join(workspace, snapshot));
  if (process.platform === 'win32') {
    const hash = execFileSync('git', ['-C', workspace, 'hash-object', '-w', '--stdin'], { input: valid.get(snapshot), encoding: 'utf8' }).trim();
    execFileSync('git', ['-C', workspace, 'update-index', '--add', '--cacheinfo', `120000,${hash},${snapshot}`]);
  } else {
    symlinkSync(valid.get(snapshot), join(workspace, snapshot));
    execFileSync('git', ['-C', workspace, 'add', '-f', snapshot]);
  }
  rmSync(join(workspace, snapshot), { force: true });
  write(workspace, snapshot, valid.get(snapshot));
  assert.equal(repositoryRevision(workspace, true).dirty, true, 'index symlink cannot hide behind identical valid regular snapshot');
  execFileSync('git', ['-C', workspace, 'reset', '--quiet', 'HEAD', '--', snapshot]);
  const copy = `.gdd/sessions/SESSION-${'f'.repeat(24)}/session.json`;
  write(workspace, copy, valid.get(snapshot));
  assert.equal(repositoryRevision(workspace, true).dirty, true, 'copied valid snapshot has no authenticated identity');
  rmSync(join(workspace, copy));
  for (const path of ['.gdd/checkpoints.json', '.gdd/sessions/config.json', '.gdd/sessions/session.json',
    `.gdd/sessions/${id}/config.json`, `.gdd/sessions/${id}/nested/session.json`,
    `.gdd/sessions/SESSION-unknown/session.json`, 'product.txt']) {
    write(workspace, path, '{}');
    assert.equal(repositoryRevision(workspace, true).dirty, true, path);
    execFileSync('git', ['-C', workspace, 'add', '-f', path]);
    assert.equal(repositoryRevision(workspace, true).dirty, true, `staged ${path}`);
    execFileSync('git', ['-C', workspace, 'reset', '--quiet', 'HEAD', '--', path]);
    rmSync(join(workspace, path));
  }
  assert.equal(repositoryRevision(workspace, true).dirty, false);
});

// verifies: B-b7618055
test("disposable gitignored session.json stays clean when absent or stale pre-pull, and dirty when tracked, staged, symlinked, conflicted, forged, or foreign", (t) => {
  const workspace = initRepo(t, 'gdd-disposable-session-bk-');
  assert.equal(run(workspace, ['init']).body.ok, true);
  write(workspace, '.gitignore', '.gdd/sessions/SESSION-*/session.json\n.gdd/.sessions.lock\n.gdd/test-runs/\n');
  write(workspace, 'ready.test.mjs', "import test from 'node:test';\n// verifies: none — Fixture assertion for disposable session bookkeeping\ntest('ok', () => {});\n");
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  commit(workspace, 'baseline before goal start');
  const goalRes = run(workspace, ['goal', 'start', '--title', 'Session Bookkeeping', '--outcome', 'Bookkeeping stays clean', '--success', 'Checks pass', '--legacy-source', 'bk-1', '--approved-by', 'Test Approver']).body;
  assert.equal(goalRes.ok, true, JSON.stringify(goalRes));
  const goal = goalRes.goal_id;
  const started = run(workspace, ['session', 'start', '--goal', goal, '--approved-by', 'Rodney Willis']).body;
  assert.equal(started.ok, true, JSON.stringify(started));
  const id = started.session.session_id;
  const snapRel = `.gdd/sessions/${id}/session.json`;
  const journalRel = '.gdd/sessions/events.jsonl';
  commit(workspace, 'baseline with tracked events.jsonl and gitignored session.json');
  assert.equal(execFileSync('git', ['-C', workspace, 'ls-files', '--', snapRel], { encoding: 'utf8' }).trim(), '');

  // 1. Absent local session.json on clean checkout -> dirty: false and test run clean.
  const staleSnapBytes = readFileSync(join(workspace, snapRel), 'utf8');
  rmSync(join(workspace, '.gdd/sessions', id), { recursive: true, force: true });
  assert.equal(repositoryRevision(workspace, true).dirty, false, 'absent local session.json is clean');
  const cleanRunNoSnap = run(workspace, ['test', 'run', '--goal', goal]).body;
  assert.equal(cleanRunNoSnap.passed, true, JSON.stringify(cleanRunNoSnap));
  assert.equal(cleanRunNoSnap.dirty, false, JSON.stringify(cleanRunNoSnap));

  // 2. Stale pre-pull cache (matches earlier event in events.jsonl) -> dirty: false and exempt from inputs.
  const goal2Res = run(workspace, ['goal', 'start', '--title', 'Second Bookkeeping', '--outcome', 'Second stays clean', '--success', 'Second passes', '--legacy-source', 'bk-2', '--approved-by', 'Test Approver']).body;
  assert.equal(goal2Res.ok, true, JSON.stringify(goal2Res));
  const goal2 = goal2Res.goal_id;
  commit(workspace, 'enroll goal2');
  const freshSnapBytes = readFileSync(join(workspace, snapRel), 'utf8');
  write(workspace, snapRel, staleSnapBytes);
  assert.equal(repositoryRevision(workspace, true).dirty, false, 'stale pre-pull cache matching earlier event stays clean');
  const staleCacheRun = run(workspace, ['test', 'run', '--goal', goal]).body;
  assert.equal(staleCacheRun.dirty, false, JSON.stringify(staleCacheRun));
  write(workspace, snapRel, freshSnapBytes);

  // 3. Rule 17 negative checks under gitignored .gdd/sessions/SESSION-*/session.json:
  // 3a. Conflict-marked session.json
  write(workspace, snapRel, `<<<<<<< HEAD\n${freshSnapBytes}=======\n${freshSnapBytes}>>>>>>> side\n`);
  assert.equal(repositoryRevision(workspace, true).dirty, true, 'gitignored conflicted session.json is dirty');
  // 3b. Malformed JSON session.json
  write(workspace, snapRel, '{');
  assert.equal(repositoryRevision(workspace, true).dirty, true, 'gitignored malformed session.json is dirty');
  // 3c. Forged session.json (schema-valid but not in events.jsonl)
  const forged = JSON.parse(freshSnapBytes);
  forged.approved_by = 'Forged Human';
  write(workspace, snapRel, JSON.stringify(forged));
  assert.equal(repositoryRevision(workspace, true).dirty, true, 'gitignored forged session.json is dirty');
  // 3d. Mismatched-id foreign session.json -> dirty: true; valid gitignored leftover/retired projection -> dirty: false (unignored -> dirty: true)
  write(workspace, snapRel, freshSnapBytes);
  const foreignId = `SESSION-${'f'.repeat(24)}`;
  const foreignRel = `.gdd/sessions/${foreignId}/session.json`;
  write(workspace, foreignRel, freshSnapBytes);
  assert.equal(repositoryRevision(workspace, true).dirty, true, 'gitignored foreign SESSION-* dir with mismatched id is dirty');
  const validLeftover = { ...JSON.parse(freshSnapBytes), id: foreignId };
  write(workspace, foreignRel, JSON.stringify(validLeftover));
  assert.equal(repositoryRevision(workspace, true).dirty, false, 'valid gitignored leftover SESSION-* projection is clean');
  write(workspace, foreignRel, `<<<<<<< HEAD\n${JSON.stringify(validLeftover)}\n=======\n${JSON.stringify(validLeftover)}\n>>>>>>> side\n`);
  assert.equal(repositoryRevision(workspace, true).dirty, true, 'conflict-marked leftover SESSION-* projection is dirty');
  rmSync(join(workspace, '.gdd/sessions', foreignId), { recursive: true, force: true });
  // 3e. Non-hex SESSION-bad/session.json hidden by gitignore glob
  write(workspace, '.gdd/sessions/SESSION-bad/session.json', '{}');
  assert.equal(repositoryRevision(workspace, true).dirty, true, 'gitignored SESSION-bad/session.json is dirty');
  rmSync(join(workspace, '.gdd/sessions/SESSION-bad'), { recursive: true, force: true });
  // 3f. Symlinked session.json or SESSION-* dir
  if (process.platform !== 'win32') {
    rmSync(join(workspace, snapRel));
    symlinkSync(join(workspace, journalRel), join(workspace, snapRel));
    assert.equal(repositoryRevision(workspace, true).dirty, true, 'gitignored symlinked session.json is dirty');
    rmSync(join(workspace, snapRel));
    write(workspace, snapRel, freshSnapBytes);

    rmSync(join(workspace, '.gdd/sessions', id), { recursive: true, force: true });
    const outsideDir = fixtureDir('gdd-session-symlink-target-');
    writeFileSync(join(outsideDir, 'session.json'), freshSnapBytes);
    symlinkSync(outsideDir, join(workspace, '.gdd/sessions', id));
    assert.equal(repositoryRevision(workspace, true).dirty, true, 'gitignored symlinked SESSION-* dir is dirty');
    rmSync(join(workspace, '.gdd/sessions', id));
    write(workspace, snapRel, freshSnapBytes);
  }
  // 3g. Staged/tracked session.json (`git add -f`) -> dirty: true
  execFileSync('git', ['-C', workspace, 'add', '-f', snapRel]);
  assert.equal(repositoryRevision(workspace, true).dirty, true, 'staged session.json is dirty');
  execFileSync('git', ['-C', workspace, 'reset', '--quiet', 'HEAD', '--', snapRel]);
  assert.equal(repositoryRevision(workspace, true).dirty, false, 'restored clean untracked session.json');
});

// verifies: B-b7618055
test("targeted provenance ignores exact bookkeeping identities and keeps unknown paths dirty", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-identities-');
  write(workspace, 'base.txt', 'base'); commit(workspace, 'base');
  const hash = 'a'.repeat(64);
  const artifacts = [
    ...['goal.json', 'graph.json', 'events.jsonl', 'goal.md'].map(name => `.gdd/goals/GOAL-2026-10-fixture/${name}`),
    '.gdd/goals/GOAL-0001/graph.json',
    '.gdd/test-runs/RUN-20261009T123456Z-0123abcd.json',
    '.gdd/test-runs/RUN-20261009T123456Z-0123abcd-2.log',
    ...['goal', 'plan', 'idea', 'overhead', 'unattributed'].map(kind => `.gdd/usage/${kind}/fixture/${hash}.json`),
    '.gdd/close-attempts/20261022T153012345Z-3fa9c2d1.json',
  ];
  for (const path of artifacts) write(workspace, path, 'controller output');
  assert.equal(repositoryRevision(workspace, true).dirty, false, 'untracked controller output');
  assert.equal(repositoryRevision(workspace).dirty, true, 'full suite retains all dirtiness');
  commit(workspace, 'bookkeeping');
  for (const path of artifacts) {
    write(workspace, path, 'modified output');
    assert.equal(repositoryRevision(workspace, true).dirty, false, path);
    execFileSync('git', ['-C', workspace, 'add', path]);
    assert.equal(repositoryRevision(workspace, true).dirty, false, path);
    rmSync(join(workspace, path));
    assert.equal(repositoryRevision(workspace, true).dirty, false, path);
    execFileSync('git', ['-C', workspace, 'restore', '--source=HEAD', '--staged', '--worktree', path]);
  }
  const unknown = [
    '.gdd/goals/not-a-goal/graph.json', '.gdd/goals/GOAL-0001-extra/goal.md',
    '.gdd/goals/GOAL-2026-10-fixture/nested/goal.json',
    '.gdd/goals/GOAL-2026-10-fixture/config.json', '.gdd/test-runs/RUN-custom.json',
    '.gdd/test-runs/RUN-20261009T123456Z-0123abcd-extra.log',
    '.gdd/test-runs/RUN-20261009T123457Z-0123abcd.json/extra',
    `.gdd/usage/unknown/fixture/${hash}.json`, '.gdd/usage/goal/fixture/config.json',
    `.gdd/usage/goal/bad subject/${hash}.json`, `.gdd/usage/goal/${'a'.repeat(201)}/${hash}.json`,
    `.gdd/usage/goal/fixture/${'B'.repeat(64)}.json`,
    '.gdd/close-attempts/custom.json', '.gdd/close-attempts/20261022T153012345Z-ABCDEF12.json',
    '.gdd/close-attempts/20261022T153012345Z-3fa9c2d1.json.bak', '.gdd/close-attempts/nested/20261022T153012345Z-3fa9c2d1.json',
    '.gdd/close-attempts/20261022T153012346Z-3fa9c2d1.json/extra',
    '.gdd/.certify-receipts.json', '.gdd/.certify-last.json', '.gdd/reviews/GOAL-0001/goal-20261027T000000Z.stderr.log',
    '.gdd/reviews/GOAL-0001/request.report.json', '.gdd/reviews/not-a-goal/request.report.json',
    '.gdd/tests.json', '.gdd/custom-input.json', process.platform === 'win32' ? 'product with spaces and quotes.txt' : 'product with spaces\nand newline.txt',
  ];
  for (const path of unknown) {
    write(workspace, path, 'unrecognized input');
    assert.equal(repositoryRevision(workspace, true).dirty, true, path);
    execFileSync('git', ['-C', workspace, 'add', path]);
    assert.equal(repositoryRevision(workspace, true).dirty, true, `staged ${path}`);
    execFileSync('git', ['-C', workspace, 'reset', '--quiet', 'HEAD', '--', path]);
    rmSync(join(workspace, path), { recursive: true });
    assert.equal(repositoryRevision(workspace, true).dirty, false, path);
  }
});

// verifies: B-b7618055
test("targeted provenance checks both endpoints of bookkeeping renames", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-renames-');
  const pairs = [
    ['.gdd/goals/GOAL-0001/goal.md', process.platform === 'win32' ? 'product with spaces and quotes.txt' : 'product with spaces\nand newline.txt', '.gdd/goals/GOAL-0002/goal.md'],
    ['.gdd/test-runs/RUN-20261009T123456Z-0123abcd.json', '.gdd/test-runs/RUN-custom.json', '.gdd/test-runs/RUN-20261009T123456Z-0123abcd-2.json'],
    [`.gdd/usage/goal/fixture/${'a'.repeat(64)}.json`, '.gdd/usage/goal/fixture/config.json', `.gdd/usage/plan/fixture/${'b'.repeat(64)}.json`],
  ];
  write(workspace, 'base.txt', 'base');
  commit(workspace, 'rename baseline');
  for (const [artifact, product, otherArtifact] of pairs) {
    for (const [from, to, dirty] of [[artifact, product, true], [product, artifact, true], [artifact, otherArtifact, false]]) {
      write(workspace, from, 'renamed content');
      mkdirSync(join(workspace, to, '..'), { recursive: true });
      commit(workspace, 'rename source');
      execFileSync('git', ['-C', workspace, 'mv', from, to]);
      const status = execFileSync('git', ['-C', workspace, 'status', '--porcelain', '-z']);
      assert.match(status.toString(), /R /, 'fixture must exercise a rename');
      assert.equal(repositoryRevision(workspace, true).dirty, dirty, `${from} -> ${to}`);
      execFileSync('git', ['-C', workspace, 'reset', '--hard', '--quiet', 'HEAD']);
      assert.equal(repositoryRevision(workspace, true).dirty, false);
      rmSync(join(workspace, from));
      commit(workspace, 'remove rename source');
    }
  }
});

// verifies: B-b7618055, B-fb64c266
test("targeted provenance exempts only its currently held untracked goal writer lock", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-owned-lock-');
  write(workspace, 'base.txt', 'baseline'); commit(workspace, 'base');
  const goalId = 'GOAL-2026-10-owned-lock';
  const path = join(workspace, '.gdd/goals', goalId, '.write.lock');
  mkdirSync(join(path, '..'), { recursive: true });
  const fd = openSync(path, 'wx');
  t.after(() => closeSync(fd));
  writeFileSync(fd, `${process.pid}\n`);
  const lock = { goalId, path, fd };
  assert.equal(repositoryRevision(workspace, true).dirty, true, 'PID alone confers no ownership');
  assert.equal(repositoryRevision(workspace, true, lock).dirty, false);
  assert.equal(repositoryRevision(workspace, false, lock).dirty, true, 'whole suite remains dirty');
  for (const invalid of [null, { ...lock, fd: -1 }, { ...lock, goalId: 'invalid' }, { ...lock, path: path + '.fake' }]) {
    assert.equal(repositoryRevision(workspace, true, invalid).dirty, true, 'invalid ownership stays dirty');
  }
  writeFileSync(path, 'malformed');
  assert.equal(repositoryRevision(workspace, true, lock).dirty, true, 'changed contents');
  writeFileSync(path, `${process.pid}\n`);
  execFileSync('git', ['-C', workspace, 'add', path]);
  assert.equal(repositoryRevision(workspace, true, lock).dirty, true, 'staged lock');
  execFileSync('git', ['-C', workspace, 'rm', '--cached', path]);
  const foreign = '.gdd/goals/GOAL-2026-10-foreign-lock/.write.lock';
  write(workspace, foreign, `${process.pid}\n`);
  assert.equal(repositoryRevision(workspace, true, lock).dirty, true, 'foreign PID-shaped lock');
  rmSync(join(workspace, foreign));
  assert.equal(repositoryRevision(workspace, true, lock).dirty, false);
  rmSync(path);
  assert.equal(repositoryRevision(workspace, true, lock).dirty, false, 'no status entry to exempt');
  writeFileSync(path, `${process.pid}\n`);
  assert.equal(repositoryRevision(workspace, true, lock).dirty, true, 'replacement inode is not held');
  rmSync(path);
  if (process.platform === 'win32') {
    const linkDir = join(workspace, 'link-dir');
    mkdirSync(linkDir, { recursive: true });
    writeFileSync(join(linkDir, 'x.txt'), 'x');
    symlinkSync(linkDir, path, 'junction');
  } else symlinkSync(join(workspace, 'base.txt'), path);
  assert.equal(repositoryRevision(workspace, true, lock).dirty, true, 'symlink is not an owned regular lock');
});

// verifies: B-b7618055, B-fb64c266
test("targeted provenance authenticates held carry ownership without exempting foreign or staged locks", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-carry-lock-');
  write(workspace, 'base.txt', 'baseline'); commit(workspace, 'base');
  mkdirSync(join(workspace, '.gdd'), { recursive: true });
  const path = join(workspace, '.gdd/.carry.lock');
  const fd = openSync(path, 'wx');
  t.after(() => closeSync(fd));
  writeFileSync(fd, `${process.pid}\n`);
  const carry = { kind: 'carry', path, fd };
  assert.equal(repositoryRevision(workspace, true).dirty, true, 'PID alone grants no ownership');
  assert.equal(repositoryRevision(workspace, true, { carry }).dirty, false);
  assert.equal(repositoryRevision(workspace, false, { carry }).dirty, true);
  for (const invalid of [{ ...carry, kind: 'unknown' }, { ...carry, fd: -1 }, { ...carry, path: path + '.fake' }]) {
    assert.equal(repositoryRevision(workspace, true, { carry: invalid }).dirty, true);
  }
  writeFileSync(path, 'unrecognized owner');
  assert.equal(repositoryRevision(workspace, true, { carry }).dirty, true);
  writeFileSync(path, `${process.pid}\n`);
  execFileSync('git', ['-C', workspace, 'add', path]);
  assert.equal(repositoryRevision(workspace, true, { carry }).dirty, true, 'staged lock');
  execFileSync('git', ['-C', workspace, 'rm', '--cached', path]);
  rmSync(path);
  writeFileSync(path, `${process.pid}\n`);
  assert.equal(repositoryRevision(workspace, true, { carry }).dirty, true, 'replacement inode');
  rmSync(path);
  if (process.platform === 'win32') {
    const linkDir = join(workspace, 'carry-link-dir');
    mkdirSync(linkDir, { recursive: true });
    writeFileSync(join(linkDir, 'x.txt'), 'x');
    symlinkSync(linkDir, path, 'junction');
  } else symlinkSync(join(workspace, 'base.txt'), path);
  assert.equal(repositoryRevision(workspace, true, { carry }).dirty, true, 'symlink');
});

// verifies: B-48bb2bf9, B-e58b8f35, B-b7618055
test("close gates new goals on newest clean current targeted evidence and exempts legacy goals", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-close-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n'); commit(workspace, 'base');
  const behavior = run(workspace, ['behavior', 'capture', '--statement', 'the fixture operation fails.', '--defect', 'fixture defect']).body.behavior_id;
  const created = run(workspace, ['goal', 'start', '--title', 'close gate', '--outcome', 'targeted tests gate closure', '--success', 'closure requires a current pass', '--from-defect', behavior, '--input-form', 'none|Fixture accepts no external input forms', '--technical', 'Controller regression fixture without a user-facing outcome']);
  assert.equal(created.status, 0, JSON.stringify(created.body));
  const goal = created.body.goal_id;
  assert.equal(JSON.parse(readFileSync(join(workspace, '.gdd/goals', goal, 'goal.json'))).targeted_run_required, true);
  const close = (extra = []) => run(workspace, ['goal', 'close', '--goal', goal, '--json', ...extra]);
  // Completion predicates still run first; satisfy them through public commands.
  assert.equal(run(workspace, ['behavior', 'amend', '--behavior', behavior, '--resolves-defect', '--goal', goal]).status, 0);
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--summary', 'fixture criterion exercised']).status, 0);
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', goal, '--kind', 'certification', '--producer', 'opus/reasoning', '--certifier', 'fixture person', '--manual', '--approved-by', 'Rodney Willis', '--basis', 'verified', '--summary', 'fixture certified']).status, 0);
  assert.equal(close().body.code, 'targeted_run_missing');
  const session = run(workspace, ['session', 'start', '--goal', goal, '--interval-seconds', '315360000', '--approved-by', 'Fixture human']).body;
  assert.equal(session.ok, true, JSON.stringify(session));
  const sessionPath = `.gdd/sessions/${session.session.session_id}/session.json`;
  const work = run(workspace, ['work', 'add', '--goal', goal, '--title', 'isolated admitted role', '--capability', 'implement']).body.event.payload.node_id;
  assert.equal(run(workspace, ['models', 'set', '--role', 'coder', '--rung', 'codex fixture-model high', '--approved-by', 'Fixture human']).body.ok, true);
  const providerRoot = fixtureDir('gdd-targeted-role-');
  t.after(() => rmSync(providerRoot, { recursive: true, force: true }));
  const quotedController = expandCommand('{files}', { files: [controller], titles: [] });
  const quotedWorkspace = expandCommand('{files}', { files: [workspace], titles: [] });
  write(providerRoot, 'codex', `#!/bin/sh\nnode ${quotedController} --workspace ${quotedWorkspace} work start --goal ${goal} --node ${work} >/dev/null || exit 11\nnode ${quotedController} --workspace ${quotedWorkspace} work done --goal ${goal} --node ${work} --satisfies SC-0001 --claim 'fixture work delivering the criterion this test asserts on' >/dev/null || exit 12\n`);
  chmodSync(join(providerRoot, 'codex'), 0o755);
  write(workspace, '.gitignore', '.gdd/runs/\n.gdd/sessions/SESSION-*/session.json\n.gdd/.sessions.lock\n');
  write(workspace, 'ready.txt', 'ready baseline');
  write(workspace, 'ready.test.mjs', "import test from 'node:test';\n// verifies: none — Fixture assertion for targeted close coverage\ntest('ready', () => {});\n");
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  commit(workspace, 'ready');
  // Close refuses a certification whose head product code has since left
  // (certification_head_mismatch), so each product commit is certified again.
  const certify = () => assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', goal, '--kind', 'certification', '--producer', 'opus/reasoning', '--certifier', 'fixture person', '--manual', '--approved-by', 'Rodney Willis', '--basis', 'verified', '--summary', 'fixture certified at the closing head']).status, 0);
  certify();
  assert.equal(run(workspace, ['test', 'run', '--goal', goal]).body.passed, true);
  // Commit the first run so later runs modify tracked output as well as creating records.
  commit(workspace, 'track controller run and evidence');
  const admitted = run(workspace, ['run', '--role', 'coder', '--goal', goal, '--node', work, '--json'], {
    PATH: `${providerRoot}${delimiter}${process.env.PATH}`, GDD_CODEX_SESSION_ROOT: providerRoot,
  }).body;
  assert.equal(admitted.status, 'succeeded', JSON.stringify(admitted));
  assert.equal(run(workspace, ['usage', 'record', '--goal', goal, '--role', 'coder', '--subject', work, '--provider', 'codex', '--model', 'fixture-model',
    '--reasoning', 'high', '--started', '2026-10-07T00:00:00Z', '--ended', '2026-10-07T00:00:01Z', '--tokens', 'input=0', '--tokens', 'output=0']).body.ok, true);
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', work, '--kind', 'test', '--summary', 'isolated role recorded work completion']).body.ok, true);
  const sessionEvents = readFileSync(join(workspace, '.gdd/sessions/events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(sessionEvents.some(event => event.payload.result.active_action?.role === 'coder'));
  assert.ok(sessionEvents.some(event => event.payload.result.finished_action?.role === 'coder'));
  assert.equal(JSON.parse(readFileSync(join(workspace, sessionPath))).active_action, null);
  const explicit = ['test', 'run', '--goal', goal, '--operation-id', 'fixture-targeted-observation'];
  const cleanRun = run(workspace, explicit).body;
  assert.equal(cleanRun.passed, true);
  assert.equal(cleanRun.dirty, false, execFileSync('git', ['-C', workspace, 'status', '--porcelain'], { encoding: 'utf8' }));
  assert.equal(existsSync(join(workspace, '.gdd/goals', goal, '.write.lock')), false, 'CLI released its writer lock');
  const bookkeeping = execFileSync('git', ['-C', workspace, 'status', '--porcelain'], { encoding: 'utf8' });
  assert.match(bookkeeping, / M .*\/graph\.json/);
  assert.match(bookkeeping, / M .*\/events\.jsonl/);
  assert.doesNotMatch(bookkeeping, /test-runs\//, 'run records are ignored, so they are not even listed');
  assert.doesNotMatch(bookkeeping, /session\.json/, 'disposable session.json is gitignored');
  assert.match(bookkeeping, / M \.gdd\/sessions\/events\.jsonl/);
  const previewClose = close(['--dry-run']).body;
  assert.equal(previewClose.ok, true, JSON.stringify(previewClose));
  assert.equal(run(workspace, ['test', 'all']).body.dirty, false);
  assert.equal(run(workspace, ['test', 'all', '--path', 'ready.test.mjs']).body.dirty, true);
  for (const path of ['.gdd/checkpoints.json', `.gdd/sessions/${session.session.session_id}/config.json`, '.gdd/sessions/unknown.json', 'staged-product.txt']) {
    write(workspace, path, '{}');
    execFileSync('git', ['-C', workspace, 'add', path]);
    assert.equal(close().body.code, 'targeted_run_stale', `staged ${path}`);
    execFileSync('git', ['-C', workspace, 'reset', '--quiet', 'HEAD', '--', path]);
    rmSync(join(workspace, path));
    assert.equal(close(['--dry-run']).body.ok, true, `restored ${path}`);
  }
  const runsBeforeReplay = readdirSync(join(workspace, '.gdd/test-runs')).sort();
  assert.equal(run(workspace, explicit).body.replayed, true);
  assert.deepEqual(readdirSync(join(workspace, '.gdd/test-runs')).sort(), runsBeforeReplay);
  const cleanSelection = run(workspace, ['test', 'run', '--goal', goal, '--dry-run']).body;
  assert.deepEqual(cleanSelection.tests.map(site => site.title), ['ready']);
  const cleanHead = execFileSync('git', ['-C', workspace, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  for (const contents of [String(process.pid), 'malformed']) {
    const foreign = '.gdd/goals/GOAL-2026-10-foreign-lock/.write.lock';
    write(workspace, foreign, contents);
    assert.equal(close().body.code, 'targeted_run_stale', 'foreign lock blocks real close');
    assert.equal(run(workspace, ['test', 'run', '--goal', goal]).body.dirty, true, 'foreign lock taints real run');
    rmSync(join(workspace, foreign));
    assert.equal(run(workspace, ['test', 'run', '--goal', goal]).body.dirty, false, 'own transient lock is exempt');
    assert.equal(close(['--dry-run']).body.ok, true);
  }
  for (const change of ['unstaged', 'staged', 'deleted', 'untracked', 'gdd-input']) {
    if (change === 'untracked') write(workspace, 'untracked.txt', 'untested product input');
    else if (change === 'gdd-input') write(workspace, '.gdd/custom-input.json', '{}');
    else if (change === 'deleted') rmSync(join(workspace, 'base.mjs'));
    else write(workspace, 'base.mjs', 'export const base = 2;\n');
    if (change === 'staged') execFileSync('git', ['-C', workspace, 'add', 'base.mjs']);
    const changedSelection = run(workspace, ['test', 'run', '--goal', goal, '--dry-run']).body;
    assert.equal(changedSelection.fingerprint, cleanSelection.fingerprint, change);
    assert.deepEqual(changedSelection.tests, cleanSelection.tests, change);
    assert.equal(execFileSync('git', ['-C', workspace, 'rev-parse', 'HEAD'], { encoding: 'utf8' }), cleanHead, change);
    const refused = close();
    assert.equal(refused.body.code, 'targeted_run_stale', `${change}: ${JSON.stringify(refused.body)}`);
    assert.equal(refused.body.details.current_dirty, true, change);
    assert.equal(refused.body.details.dirty, false, change);
    if (change === 'untracked') rmSync(join(workspace, 'untracked.txt'));
    else if (change === 'gdd-input') rmSync(join(workspace, '.gdd/custom-input.json'));
    else execFileSync('git', ['-C', workspace, 'restore', '--source=HEAD', '--staged', '--worktree', 'base.mjs']);
    assert.equal(close(['--dry-run']).body.ok, true, change);
  }
  // Formatting changes leave selection and command meaning intact but are still config edits.
  for (const change of ['unstaged', 'staged', 'deleted']) {
    if (change === 'deleted') rmSync(testsPath(workspace));
    else writeFileSync(testsPath(workspace), readFileSync(testsPath(workspace), 'utf8') + '\n');
    if (change === 'staged') execFileSync('git', ['-C', workspace, 'add', '.gdd/tests.json']);
    const dry = run(workspace, ['test', 'run', '--goal', goal, '--dry-run']);
    if (change === 'deleted') assert.equal(dry.body.code, 'test_command_unconfigured');
    else assert.equal(dry.body.fingerprint, cleanSelection.fingerprint);
    assert.equal(close().body.code, 'targeted_run_stale', `tests.json ${change}`);
    execFileSync('git', ['-C', workspace, 'restore', '--source=HEAD', '--staged', '--worktree', '.gdd/tests.json']);
    assert.equal(close(['--dry-run']).body.ok, true);
  }
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', 'node --test {files}', '--results', 'node']).status, 0);
  assert.equal(run(workspace, ['test', 'run', '--goal', goal, '--dry-run']).body.fingerprint, cleanSelection.fingerprint);
  assert.equal(close().body.code, 'targeted_run_stale', 'changed runner command');
  execFileSync('git', ['-C', workspace, 'restore', '--source=HEAD', '--worktree', '.gdd/tests.json']);
  assert.equal(close(['--dry-run']).body.ok, true);
  write(workspace, 'later.txt', 'later commit');
  commit(workspace, 'later commit');
  certify();
  assert.equal(close().body.code, 'targeted_run_stale');
  write(workspace, 'dirty.txt', 'uncommitted input');
  const dirty = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(dirty.body.dirty, true);
  assert.equal(close().body.code, 'targeted_run_stale');
  rmSync(join(workspace, 'dirty.txt'));
  assert.equal(close().body.code, 'targeted_run_stale');
  // A current pass cannot cover a changed selection, even on the same HEAD.
  assert.equal(run(workspace, ['test', 'run', '--goal', goal]).body.passed, true);
  write(workspace, 'new.test.mjs', "import test from 'node:test';\n// verifies: none — Fixture assertion for targeted close coverage\ntest('new', () => { if (process.env.GDD_FIXTURE_TARGETED_FAIL) throw Error('fixture failure'); });\n");
  execFileSync('git', ['-C', workspace, 'add', 'new.test.mjs']);
  assert.equal(close().body.code, 'targeted_run_stale');
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  commit(workspace, 'new selected test');
  certify();
  // A newer failure supersedes a pass on the same commit and selection.
  assert.equal(run(workspace, ['test', 'run', '--goal', goal]).body.passed, true);
  process.env.GDD_FIXTURE_TARGETED_FAIL = '1';
  t.after(() => { delete process.env.GDD_FIXTURE_TARGETED_FAIL; });
  const failed = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(failed.body.passed, false);
  assert.equal(close().body.code, 'targeted_run_failed');
  delete process.env.GDD_FIXTURE_TARGETED_FAIL;
  const graph = JSON.parse(readFileSync(join(workspace, '.gdd/goals', goal, 'graph.json')));
  const failedEvidence = graph.nodes.findLast(node => node.attributes?.kind === 'test_run');
  assert.equal(run(workspace, ['evidence', 'inadmissible', '--goal', goal, '--node', failedEvidence.id, '--reason', 'fixture withdraws this observation']).status, 0);
  assert.equal(close(['--dry-run']).body.ok, true);
  assert.equal(run(workspace, ['test', 'run', '--goal', goal]).body.passed, true);
  const closed = close();
  assert.equal(closed.body.ok, true, JSON.stringify(closed.body));
});

// verifies: B-48bb2bf9
test("legacy imports and older goal snapshots retain the pre-targeted close contract", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-legacy-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n'); commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'legacy close', '--outcome', 'legacy closes as before', '--success', 'legacy criterion passes', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  const goalPath = join(workspace, '.gdd/goals', goal, 'goal.json');
  assert.equal(JSON.parse(readFileSync(goalPath)).targeted_run_required, false);
  // Historical snapshots lack the field entirely.
  const old = JSON.parse(readFileSync(goalPath)); delete old.targeted_run_required;
  writeFileSync(goalPath, JSON.stringify(old));
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--summary', 'legacy criterion exercised']).status, 0);
  const closed = run(workspace, ['goal', 'close', '--goal', goal, '--json']);
  assert.equal(closed.body.ok, true, JSON.stringify(closed.body));
});

// verifies: B-08bf4e79, B-b2f81460
test("targeted selection accepts pure helper files and deferred operations but rejects unknown skipped registrations", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-deferred-');
  assert.equal(run(workspace, ['init']).status, 0);
  const behavior = run(workspace, ['behavior', 'capture', '--statement', 'Deferred fixture operations preserve selection.', '--applies-to', 'base.mjs']).body.behavior_id;
  write(workspace, 'base.mjs', `// governs: ${behavior}\nexport const base = 1;\n`);
  write(workspace, 'tests/helper.mjs', "import { basename } from 'node:path';\nexport function format(value) { const delimiter = '}'; return basename(value) + delimiter; }\n");
  write(workspace, 'loaded.mjs', 'export const value = 1;\n');
  write(workspace, 'hidden.mjs', "import test from 'node:test';\ntest.skip('unknown skipped', () => {});\n");
  write(workspace, 'cases.test.mjs', `import test from 'node:test';\nimport { pathToFileURL, fileURLToPath } from 'node:url';\nfunction load(path) { return import(pathToFileURL(path).href); }\n// verifies: ${behavior}\ntest('selected', async () => { const path = new URL('./loaded.mjs', import.meta.url); await load(fileURLToPath(path)); await import(path.href); });\n// verifies: none -- Independent excluded fixture must remain skipped\ntest('excluded', () => { throw Error('must not run'); });\n`);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand.replace('{files}', '--test-name-pattern={names} {files}'), '--results', 'node']).status, 0);
  assert.equal(configure(workspace, ['--pattern', 'tests/helper.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  commit(workspace, 'baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'Deferred loads', '--outcome', 'ordinary operations retain targeted selection', '--success', 'unknown registrations fail', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'base.mjs', `// governs: ${behavior}\nexport const base = 2;\n`);
  commit(workspace, 'change');
  const selected = run(workspace, ['test', 'run', '--goal', goal, '--dry-run']);
  assert.equal(selected.status, 0, JSON.stringify(selected.body));
  assert.deepEqual(selected.body.tests.map(site => site.title), ['selected']);
  const executed = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(executed.status, 0, JSON.stringify(executed.body));
  const source = readFileSync(join(workspace, 'cases.test.mjs'), 'utf8');
  write(workspace, 'cases.test.mjs', source.replace("'./loaded.mjs'", "'./hidden.mjs'"));
  const unknown = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(unknown.body.passed, false, JSON.stringify(unknown.body));
  assert.equal(unknown.status, 1);
  assert.ok(unknown.body.groups.flatMap(group => group.invocations).flatMap(invocation => invocation.instances).some(instance => instance.outcome === 'skip' && instance.binding.status !== 'bound'));
});

// verifies: B-08bf4e79, B-53ccee58
test("targeted preflight keeps registration-phase helper bodies visible", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-helper-phase-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  write(workspace, 'runner.mjs', "import test from 'node:test';\ntest('hidden failure', () => { throw Error('registration helper failure'); });\n");
  const baseline = "import test from 'node:test';\ntest('baseline', () => {});\n";
  write(workspace, 'cases.test.mjs', baseline);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  commit(workspace, 'baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'Registration helper phase', '--outcome', 'registration helpers cannot hide failures', '--success', 'unsafe helpers refuse', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  const helper = "async function register() { const path = './runner.mjs'; await import(path); }\n";
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID;
  for (const invocation of [
    'await register();',
    'register();',
    'const invoke = register; await invoke();',
    'async function outer() { await register(); }\nawait outer();',
    "test('deferred sibling', async () => { await register(); });\nawait register();",
    'await (() => register())();',
  ]) {
    write(workspace, 'cases.test.mjs', baseline + helper + invocation + '\n');
    commit(workspace, 'registration phase invocation');
    const direct = spawnSync(process.execPath, ['--test', 'cases.test.mjs'], { cwd: workspace, encoding: 'utf8', env });
    assert.equal(direct.status, 1, direct.stdout + direct.stderr);
    assert.match(direct.stdout + direct.stderr, /registration helper failure/);
    const graphPath = join(workspace, '.gdd/goals', goal, 'graph.json');
    const before = readFileSync(graphPath, 'utf8');
    const runIdsBefore = testRunIds(workspace);
    for (const extra of [['--dry-run'], []]) {
      const targeted = run(workspace, ['test', 'run', '--goal', goal, ...extra]);
      assertRunsWhole(targeted, 'cases.test.mjs', extra.length > 0, true, invocation);
      if (extra.length) {
        assert.deepEqual(testRunIds(workspace), runIdsBefore);
        assert.equal(readFileSync(graphPath, 'utf8'), before);
      }
    }
  }
});

// verifies: B-08bf4e79, B-b2f81460, B-53ccee58
test("targeted preflight refuses imported module loader identities before empty passing evidence", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-loader-identity-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  write(workspace, 'hidden.cjs', "const { test } = require('node:test');\ntest('hidden failure', () => { throw Error('loader identity failure'); });\n");
  const baseline = "import test from 'node:test';\ntest('baseline', () => {});\n";
  write(workspace, 'cases.test.mjs', baseline);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  commit(workspace, 'baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'Loader identity', '--outcome', 'loader aliases cannot hide failures', '--success', 'no empty pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID;
  const fail = "('hidden failure', () => { throw Error('loader identity failure'); });\n";
  for (const source of [
    "import './ambient.cjs';\n",
    "process.getBuiltinModule('module').createRequire(import.meta.url)('node:test').test" + fail,
    "global.process.getBuiltinModule('node:module').createRequire(import.meta.url)('./hidden.cjs');\n",
    "globalThis.process.getBuiltinModule('module').createRequire(import.meta.url)('./hidden.cjs');\n",
    "const ambient = globalThis.global; ambient.process.getBuiltinModule('module').createRequire(import.meta.url)('./hidden.cjs');\n",
    "const ambient = global.globalThis; ambient.process.getBuiltinModule('module').createRequire(import.meta.url)('./hidden.cjs');\n",
    "const ambient = globalThis.globalThis; ambient.process.getBuiltinModule('module').createRequire(import.meta.url)('./hidden.cjs');\n",
    "global.global.globalThis.process.getBuiltinModule('module').createRequire(import.meta.url)('./hidden.cjs');\n",
    "globalThis['global']['process'].getBuiltinModule('module').createRequire(import.meta.url)('./hidden.cjs');\n",
    "const { process: p } = globalThis.global; p.getBuiltinModule('module').createRequire(import.meta.url)('./hidden.cjs');\n",
    "const { getBuiltinModule: get } = global.globalThis.process; get('module').createRequire(import.meta.url)('./hidden.cjs');\n",
    "const p = process; const again = p; const load = again.getBuiltinModule('module').createRequire(import.meta.url); load('./hidden.cjs');\n",
    "const { getBuiltinModule: get } = globalThis.process; const alias = get; alias('module').createRequire(import.meta.url)('./hidden.cjs');\n",
    "const get = process.getBuiltinModule; get('module').createRequire(import.meta.url)('./hidden.cjs');\n",
    "const get = process.getBuiltinModule; get.call(process, 'module').createRequire(import.meta.url)('./hidden.cjs');\n",
    "process['get' + 'BuiltinModule']('module').createRequire(import.meta.url)('./hidden.cjs');\n",
    "globalThis['process'].getBuiltinModule('module').createRequire(import.meta.url)('./hidden.cjs');\n",
    "import p from 'node:process'; p.getBuiltinModule('module').createRequire(import.meta.url)('./hidden.cjs');\n",
    "import * as p from 'process'; p.getBuiltinModule('module').createRequire(import.meta.url)('./hidden.cjs');\n",
    "import { getBuiltinModule as get } from 'node:process'; const alias = get; alias('module').createRequire(import.meta.url)('./hidden.cjs');\n",
    "import { getBuiltinModule as get } from 'process'; get('node:test').test" + fail,
    "import p from 'node:process'; const alias = p; alias.getBuiltinModule('module').createRequire(import.meta.url)('./hidden.cjs');\n",
    "import { p } from './process-bridge.mjs'; p.getBuiltinModule('module').createRequire(import.meta.url)('./hidden.cjs');\n",
    "const p = await import('node:process'); p.getBuiltinModule('module').createRequire(import.meta.url)('./hidden.cjs');\n",
    "const kind = 'module'; process.getBuiltinModule(kind).createRequire(import.meta.url)('./hidden.cjs');\n",
    "import { createRequire } from 'node:module';\nconst load = createRequire(import.meta.url);\nload('node:test').test" + fail,
    "import { createRequire as factory } from 'module';\nconst load = factory(import.meta.url);\nload('./hidden.cjs');\n",
    "import { createRequire as factory } from 'node:module';\nconst load = factory.call(process, import.meta.url);\nload('./hidden.cjs');\n",
    "import { createRequire as factory } from 'node:module';\nconst alias = factory; const again = alias;\nconst load = again(import.meta.url); const invoke = load;\ninvoke('./hidden.cjs');\n",
    "import * as api from 'node:module';\nconst load = api.createRequire(import.meta.url);\nload('./hidden.cjs');\n",
    "import api from 'node:module';\nconst { createRequire: factory } = api;\nconst load = factory(import.meta.url);\nload('./hidden.cjs');\n",
    "import * as api from 'module';\nconst alias = api;\nconst load = alias['create' + 'Require'](import.meta.url);\nload('./hidden.cjs');\n",
    "import { factory } from './bridge.mjs';\nconst load = factory(import.meta.url);\nload('./hidden.cjs');\n",
    "import { wrapped } from './wrapper.mjs';\nwrapped('./hidden.cjs');\n",
    "const api = await import('node:module');\nconst load = api.createRequire(import.meta.url);\nload('./hidden.cjs');\n",
  ]) {
    write(workspace, 'ambient.cjs', "const load = require; const alias = load; alias('./hidden.cjs');\n");
    write(workspace, 'process-bridge.mjs', "export { default as p } from 'node:process';\n");
    write(workspace, 'bridge.mjs', "export { createRequire as factory } from 'node:module';\n");
    write(workspace, 'wrapper.mjs', "import { createRequire as factory } from 'node:module';\nconst load = factory(import.meta.url);\nexport function wrapped(path) { return load(path); }\n");
    write(workspace, 'cases.test.mjs', baseline + source);
    commit(workspace, 'loader alias');
    const direct = spawnSync(process.execPath, ['--test', 'cases.test.mjs'], { cwd: workspace, encoding: 'utf8', env });
    assert.equal(direct.status, 1, source + direct.stdout + direct.stderr);
    assert.match(direct.stdout + direct.stderr, /loader identity failure/);
    const graphPath = join(workspace, '.gdd/goals', goal, 'graph.json');
    const before = readFileSync(graphPath, 'utf8');
    const runIdsBefore = testRunIds(workspace);
    for (const extra of [['--dry-run'], []]) {
      const result = run(workspace, ['test', 'run', '--goal', goal, ...extra]);
      assertRunsWhole(result, 'cases.test.mjs', extra.length > 0, true, source);
      if (extra.length) {
        assert.deepEqual(testRunIds(workspace), runIdsBefore);
        assert.equal(readFileSync(graphPath, 'utf8'), before);
      }
    }
  }
});

// verifies: B-08bf4e79, B-b2f81460
test("targeted module loader guard preserves ordinary members and deferred factory uses", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-safe-module-');
  assert.equal(run(workspace, ['init']).status, 0);
  const behavior = run(workspace, ['behavior', 'capture', '--statement', 'Loader fixture ordinary members execute.', '--applies-to', 'base.mjs']).body.behavior_id;
  write(workspace, 'base.mjs', `// governs: ${behavior}\nexport const base = 1;\n`);
  const source = `import test from 'node:test';
import { createRequire as factory, isBuiltin } from 'node:module';
import * as api from 'module';
import { basename } from 'node:path';
import proc, { getBuiltinModule as builtin, cwd } from 'node:process';
import * as processApi from 'process';
import vm, { runInThisContext as evaluate, compileFunction, Script, createContext, isContext } from 'node:vm';
import * as vmApi from 'vm';
import { base } from './base.mjs';
const ordinary = api.isBuiltin('node:path') && api.builtinModules.length > 0
  && process.cwd() === cwd() && proc.pid === processApi.pid
  && global.process.env && globalThis.process.version
  && process.getBuiltinModule('node:path').basename('/a') === 'a'
  && builtin('path').basename('/a') === 'a'
  && isContext(createContext({})) && vm.isContext(vmApi.createContext({}));
new vm.Script('throw Error("compiled source must not execute")');
new Script('throw Error("compiled source must not execute")');
function ordinaryReceiver() {
  const captured = process.cwd;
  return captured.call(process, undefined);
}
function importedReceiver() {
  const captured = proc.cwd;
  return captured.call(proc, undefined);
}
const receiverResult = ordinaryReceiver() === importedReceiver();
// verifies: ${behavior}
test('selected', () => { const load = factory(import.meta.url); const deferred = proc.getBuiltinModule('module').createRequire(import.meta.url); if (!receiverResult || evaluate('1 + 1') !== 2 || compileFunction('return 2')() !== 2 || new Script('2').runInThisContext() !== 2 || proc.getBuiltinModule('vm').runInThisContext('2') !== 2 || !deferred('node:path').basename || !load('node:path').basename || !isBuiltin('node:path') || !ordinary || basename('/a') !== 'a' || base !== 2) throw Error('ordinary import failure'); });
`;
  write(workspace, 'cases.test.mjs', source);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  commit(workspace, 'baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'Ordinary module members', '--outcome', 'ordinary members preserve selection', '--success', 'selected executes', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'base.mjs', `// governs: ${behavior}\nexport const base = 2;\n`);
  commit(workspace, 'product change');
  const dry = run(workspace, ['test', 'run', '--goal', goal, '--dry-run']);
  assert.equal(dry.status, 0, JSON.stringify(dry.body));
  assert.deepEqual(dry.body.tests.map(site => site.title), ['selected']);
  const live = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(live.status, 0, JSON.stringify(live.body));
  assert.equal(live.body.passed, true);
  const loaded = readTestRun(workspace, processRoot, live.body.id);
  assert.equal(loaded.status, 'available');
  const record = loaded.record;
  assert.ok(record.groups.flatMap(group => group.invocations.flatMap(invocation => invocation.instances))
    .every(instance => instance.binding.status === 'bound' && instance.binding.source.verifies.includes(behavior)));
});

// verifies: B-08bf4e79, B-b2f81460
test("targeted selection accepts actual repository compatibility dependencies", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-repository-receiver-');
  assert.equal(run(workspace, ['init']).status, 0);
  // Preserve the exact repository dependency, including the warning wrapper.
  write(workspace, 'declarations.mjs', readFileSync(join(processRoot, 'lib/declarations.mjs'), 'utf8'));
  // Copy the actual browser dependency graph and contract dependency graph.
  for (const directory of ['.gdd-app/client', '.gdd-app/lib', '.gdd-controller/lib']) {
    for (const file of readdirSync(join(processRoot, '..', directory))) {
      if (/\.(?:js|mjs)$/.test(file)) write(workspace, `${directory}/${file}`, readFileSync(join(processRoot, '..', directory, file), 'utf8'));
    }
  }
  write(workspace, 'package.json', '{"type":"module"}\n');
  const baseline = "import test from 'node:test';\nimport { splitDeclarations } from './declarations.mjs';\ntest('baseline', () => {});\n";
  write(workspace, 'cases.test.mjs', baseline);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand.replace('{files}', '--test-name-pattern={names} {files}'), '--results', 'node']).status, 0);
  commit(workspace, 'repository dependency');
  const goal = run(workspace, ['goal', 'start', '--title', 'Repository process receiver', '--outcome', 'ordinary receiver dependency selects', '--success', 'new test executes', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'cases.test.mjs', baseline + `import { renderMarkdown } from './.gdd-app/client/formatting.js';
import { generateContract } from './.gdd-controller/lib/contract.mjs';
import { surfaceManifest } from './.gdd-controller/lib/surfaces.mjs';
// verifies: none — Regression of actual repository compatibility dependency selection
test('repository splitter', () => { if (!splitDeclarations('const x: number = 1;', 'case.ts').ok || renderMarkdown('plain') !== '<p>plain</p>' || typeof generateContract !== 'function' || surfaceManifest().codex.skills !== '.codex/skills') throw Error('compatibility failed'); });
`);
  commit(workspace, 'new splitter test');
  const dry = run(workspace, ['test', 'run', '--goal', goal, '--dry-run']);
  assert.equal(dry.status, 0, JSON.stringify(dry.body));
  assert.deepEqual(dry.body.tests.map(site => site.title), ['repository splitter']);
  assert.deepEqual(dry.body.untraced_skipped.map(site => site.title), ['baseline']);
  const live = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(live.status, 0, JSON.stringify(live.body));
  assert.equal(live.body.passed, true);
});

// verifies: B-08bf4e79, B-53ccee58
test("targeted preflight distinguishes scoped local globals from ambient aliases", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-local-global-');
  assert.equal(run(workspace, ['init']).status, 0);
  const baseline = "import test from 'node:test';\ntest('baseline', () => {});\n";
  write(workspace, 'cases.test.mjs', baseline);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  commit(workspace, 'baseline');
  const goal = JSON.parse(readFileSync(join(workspace, '.gdd/goals', run(workspace, ['goal', 'start', '--title', 'Scoped local globals', '--outcome', 'local bindings preserve selection', '--success', 'aliases refuse', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id, 'goal.json'), 'utf8'));
  for (const source of [
    'function flags(global = {}) { return global.name; }\nflags({});',
    'function flags() { const global = {}; return global.name; }\nflags();',
    'const object = { global: "ordinary" };\nobject.global;',
  ]) {
    write(workspace, 'cases.test.mjs', baseline + source);
    const local = selectTargetedTests(workspace, processRoot, goal);
    write(workspace, 'cases.test.mjs', baseline + source.replaceAll('global', 'settings'));
    assert.deepEqual(selectTargetedTests(workspace, processRoot, goal), local, 'a local binding name cannot change selection');
  }
  for (const source of [
    'function flags(global = {}) { return global.name; }\nconst escaped = global;',
    'function flags() { { const global = {}; } return global; }\nflags();',
    'const global = globalThis;\nglobal.process.getBuiltinModule("module");',
    'function flags(global = globalThis) { return global; }\nflags();',
    'const view = doc.defaultView || globalThis;\nconst alias = view;',
    'const view = doc.defaultView || globalThis;\nview.process.getBuiltinModule("module");',
    'const view = doc.defaultView || globalThis;\nview[key]();',
    'const view = doc.defaultView || globalThis;\nview[library.global]();',
    'function resolve(value) {}\nfunction read(library) { const view = doc.defaultView || globalThis; resolve(view[library.global]); }\nread({});',
    'const view = other || globalThis;\nview.process;',
    'const alias = globalThis;\nalias.process;',
    'const alias = globalThis.global;\nalias.process.getBuiltinModule("module");',
    'const alias = global.globalThis;\nalias.process.getBuiltinModule("module");',
    'const alias = globalThis.globalThis;\nalias.process.getBuiltinModule("module");',
    'global.global.globalThis.process.getBuiltinModule("module");',
    'globalThis["global"].process.getBuiltinModule("module");',
    'global["globalThis"].process.getBuiltinModule("module");',
    'globalThis.global[key].getBuiltinModule("module");',
    'const { process: alias } = globalThis.global;\nalias.getBuiltinModule("module");',
    'const { globalThis: alias } = globalThis.global;\nalias.process.getBuiltinModule("module");',
    'const { getBuiltinModule: load } = global.globalThis.process;\nload("module");',
    'const alias = globalThis.global;\nconst { process: p } = alias;\np.getBuiltinModule("module");',
    'const alias = globalThis.global;\nalias["require"]("node:test");',
    'const load = globalThis.require;\nload("node:test");',
    'const api = global.module;\napi.createRequire(import.meta.url);',
    'const alias = flag ? globalThis : {};\nalias.process;',
    'import p from "node:process";\nconst alias = flag ? p : {};\nalias.getBuiltinModule("module");',
    'const { process: alias } = globalThis;\nalias.getBuiltinModule("module");',
  ]) {
    write(workspace, 'cases.test.mjs', baseline + source);
    assert.deepEqual(unprovedPaths(selectTargetedTests(workspace, processRoot, goal)), ['cases.test.mjs'], source);
  }
});

// verifies: B-08bf4e79
test("targeted selection accepts real repository formatting and contract test graphs", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-repository-graphs-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, '.gdd-source.json', '{"process_source":".gdd-controller"}\n');
  for (const directory of ['.gdd-app/client', '.gdd-app/lib', '.gdd-controller/lib']) {
    for (const file of readdirSync(join(processRoot, '..', directory))) {
      if (/\.(?:js|mjs)$/.test(file)) write(workspace, `${directory}/${file}`, readFileSync(join(processRoot, '..', directory, file), 'utf8'));
    }
  }
  const formattingPath = '.gdd-app/test/formatting.test.mjs';
  const contractPath = '.gdd-controller/validators/contract.test.mjs';
  for (const path of [formattingPath, contractPath, '.gdd-controller/validators/fixture-temp.mjs', '.gdd-controller/validators/capture-paths-fixture.mjs']) {
    write(workspace, path, readFileSync(join(processRoot, '..', path), 'utf8'));
  }
  write(workspace, 'package.json', '{"type":"module"}\n');
  for (const path of [formattingPath, contractPath]) {
    assert.equal(configure(workspace, ['--pattern', path, '--command', nodeReporterCommand.replace('{files}', '--test-name-pattern={names} {files}'), '--results', 'node']).status, 0);
  }
  commit(workspace, 'ordinary repository graphs baseline');
  const goal = { id: 'repository-identity-regression', base_commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace, encoding: 'utf8' }).trim() };
  assert.deepEqual(selectTargetedTests(workspace, processRoot, goal).tests, []);
  const baseline = readFileSync(join(workspace, formattingPath), 'utf8');
  write(workspace, formattingPath, baseline + `\n// verifies: none — Fixture registration proves selection through the ordinary formatting dependency graph
test('repository graph selection probe', () => { assert.equal(renderMarkdown('plain'), '<p>plain</p>'); });\n`);
  commit(workspace, 'bounded literal registration change');
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: workspace, encoding: 'utf8' }), '');
  const selection = selectTargetedTests(workspace, processRoot, goal);
  assert.deepEqual(selection.tests.map(site => ({ path: site.path, title: site.title })), [{ path: formattingPath, title: 'repository graph selection probe' }]);
  assert.deepEqual(selection.untraced_skipped, []);
  write(workspace, contractPath, readFileSync(join(workspace, contractPath), 'utf8') + '\nconst escaped = globalThis;\nescaped.process.getBuiltinModule("module");\n');
  assert.deepEqual(unprovedPaths(selectTargetedTests(workspace, processRoot, goal)), [contractPath]);
});

// verifies: B-08bf4e79, B-53ccee58
test('targeted dependency helpers defer unused capability bodies but refuse demanded and unknown forms', (t) => {
  const workspace = initRepo(t, 'gdd-targeted-dependency-helpers-');
  assert.equal(run(workspace, ['init']).status, 0);
  const baseline = 'import test from "node:test";\n// verifies: none — Existing independent baseline\ntest("baseline", () => {});\n';
  write(workspace, 'cases.test.mjs', baseline);
  write(workspace, 'dep.mjs', 'export function inspect(value) { return Reflect.getOwnPropertyDescriptor(value, "name"); }\n');
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  commit(workspace, 'dependency baseline');
  const goal = { id: 'dependency-helper-regression', base_commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace, encoding: 'utf8' }).trim() };
  const added = '\n// verifies: none — New selected case exercises the deferred dependency helper\ntest("selected helper", () => { if (inspect(function named() {}).value !== "named") throw Error("helper failed"); });\n';
  write(workspace, 'cases.test.mjs', 'import { inspect } from "./dep.mjs";\n' + baseline + added);
  const selection = selectTargetedTests(workspace, processRoot, goal);
  assert.deepEqual(selection.tests.map(site => site.title), ['selected helper']);
  const runtime = spawnSync(process.execPath, ['--test', join(workspace, 'cases.test.mjs')], { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: '' } });
  assert.equal(runtime.status, 0, runtime.stdout + runtime.stderr);
  for (const source of [
    'export function inspect(value) { return value.constructor("return 1")(); }\n',
    'export function inspect(value) { return unknownForm(value); }\n',
    'export function inspect(value) { return import(value); }\n',
  ]) {
    write(workspace, 'dep.mjs', source);
    write(workspace, 'cases.test.mjs', 'import { inspect } from "./dep.mjs";\n' + baseline + '\ninspect(() => {});\n' + added);
    assert.deepEqual(unprovedPaths(selectTargetedTests(workspace, processRoot, goal)), ['cases.test.mjs'], source);
  }
});
