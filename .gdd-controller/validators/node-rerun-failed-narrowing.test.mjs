// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isPackedFile, packRecord, unpackRecord } from "../lib/run-pack.mjs";
import { parseTestRunRecord } from "../lib/testruns.mjs";
import { scanModuleSpecifiersForIsolation } from "../lib/test-reruns.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("..", import.meta.url));
const reporter = process.platform === "win32" ? new URL("../lib/node-test-reporter.mjs", import.meta.url).href : fileURLToPath(new URL("../lib/node-test-reporter.mjs", import.meta.url));
delete process.env.GDD_CERTIFICATION_CONFIG;

function storedRecord(path) {
  const stored = JSON.parse(readFileSync(path, "utf8"));
  return isPackedFile(stored) ? unpackRecord(stored) : stored;
}

function gdd(root, args, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", ...args], { encoding: "utf8", env });
  assert.ok(result.stdout, `stderr: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

function git(root, ...args) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function commit(root) {
  git(root, "add", ".");
  if (git(root, "status", "--short") !== "") git(root, "commit", "-qm", "fixture baseline");
  return git(root, "rev-parse", "HEAD");
}

function fixture(t, count = 1, changedPath = null) {
  const root = fixtureDir("gdd-node-rerun-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(gdd(root, ["init"]).ok, true);
  git(root, "init", "-q", "--initial-branch=main");
  git(root, "config", "user.name", "Fixture");
  git(root, "config", "user.email", "fixture@example.invalid");
  const members = [];
  for (let i = 0; i < count; i += 1) {
    const b = gdd(root, ["behavior", "capture", "--statement", `Fixture rule ${i} is broken.`, "--applies-to", `src/${i}.mjs`, "--defect", "fixture defect"]);
    const started = gdd(root, ["goal", "start", "--title", `Member ${i}`, "--outcome", "The fixture works", "--success", "It works", "--from-defect", b.behavior_id, "--input-form", "none|This fixture consumes no external input"]);
    assert.equal(started.ok, true, JSON.stringify(started));
    const goal = started.goal_id;
    gdd(root, ["behavior", "amend", "--behavior", b.behavior_id, "--resolves-defect", "--statement", `Fixture rule ${i} works.`]);
    gdd(root, ["evidence", "record", "--goal", goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Fixture passed"]);
    gdd(root, ["evidence", "record", "--goal", goal, "--subject", goal, "--kind", "certification", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--certifier", "fixture person", "--producer", "fixture/reasoning", "--verdict", "pass", "--summary", "Fixture certified"]);
    preTargetedCloseFixture(root, ["goal", "close", "--goal", goal]);
    const closed = gdd(root, ["goal", "close", "--goal", goal]);
    assert.equal(closed.ok, true, JSON.stringify(closed));
    if (changedPath) {
      const graphPath = join(root, `.gdd/goals/${goal}/graph.json`);
      const graph = JSON.parse(readFileSync(graphPath, "utf8"));
      const at = graph.nodes[0].created_at;
      graph.nodes.push({ id: "SRC-0001", type: "source_change", title: changedPath, status: "done",
        attributes: { paths: [changedPath] }, created_at: at, updated_at: at });
      graph.next_sequences.SRC = 2;
      writeFileSync(graphPath, JSON.stringify(graph));
    }
    members.push({ goal, behavior: b.behavior_id });
  }
  const rel = gdd(root, ["release", "create", "--name", "Node rerun fixture", ...members.flatMap(m => ["--goal", m.goal])]).release_id;
  for (const { goal } of members) preTargetedCloseFixture(root, ["next", "--goal", goal]);
  const releasePath = join(root, `.gdd/releases/${rel}.json`);
  const release = JSON.parse(readFileSync(releasePath));
  release.landed_at = release.created_at;
  writeFileSync(releasePath, JSON.stringify(release, null, 2) + "\n");
  const head = commit(root);
  return { root, members, rel, head };
}

function verify(f, flags = [], extraEnv = {}) {
  return gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "Full suite observed", ...flags], extraEnv);
}

function configureNode(root, pattern = "test/**", command = `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`, results = "node") {
  const res = gdd(root, ["test", "configure", "--pattern", pattern, "--command", command, "--results", results, "--approved-by", "tester"]);
  assert.equal(res.ok, true, JSON.stringify(res));
}

// verifies: B-a5f20cf6, B-7cd683c7, B-b16a6272
test("unchanged-inputs: release verify --rerun-failed runs per-file failing names, keeps results node, and carries passes forward", t => {
  const f = fixture(t);
  const sentinel = join(tmpdir(), `gdd-node-flake-${Math.random().toString(36).slice(2)}`);
  const marker = join(tmpdir(), `gdd-node-ran-${Math.random().toString(36).slice(2)}`);
  t.after(() => { rmSync(sentinel, { force: true }); rmSync(marker, { force: true }); });
  mkdirSync(join(f.root, "test"), { recursive: true });
  writeFileSync(join(f.root, "test/suite.test.mjs"),
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { existsSync, appendFileSync, writeFileSync } from 'node:fs';\n"
    + `// verifies: none -- unaffected flake fixture test\ntest('alpha', () => { appendFileSync(${JSON.stringify(marker)}, 'alpha\\n'); });\n`
    + `// verifies: none -- failing flake fixture test without behavior claim\ntest('flaky (beta)', () => { appendFileSync(${JSON.stringify(marker)}, 'beta\\n'); if (existsSync(${JSON.stringify(sentinel)})) return; writeFileSync(${JSON.stringify(sentinel)}, '1'); assert.fail('transient'); });\n`);
  writeFileSync(join(f.root, "test/other.test.mjs"),
    `import test from 'node:test';\nimport { appendFileSync } from 'node:fs';\n// verifies: none -- unaffected file fixture test\ntest('gamma', () => { appendFileSync(${JSON.stringify(marker)}, 'gamma\\n'); });\n`);
  configureNode(f.root);
  f.head = commit(f.root);

  const failed = verify(f);
  assert.equal(failed.ok, true, JSON.stringify(failed));
  const parentEntry = failed.release.composition_evidence.at(-1);
  assert.equal(parentEntry.verdict, "fail");
  assert.deepEqual(parentEntry.counts, { pass: 2, fail: 1, skip: 0, todo: 0, available: true });
  commit(f.root);

  rmSync(marker, { force: true });
  const retried = verify(f, ["--rerun-failed"]);
  assert.equal(retried.ok, true, JSON.stringify(retried));
  const entry = retried.release.composition_evidence.at(-1);
  assert.equal(entry.verdict, "pass");
  assert.deepEqual(entry.counts, { pass: 3, fail: 0, skip: 0, todo: 0, available: true });
  assert.equal(entry.narrowed.parent_run, parentEntry.full_run.id_or_url);
  assert.equal(entry.narrowed.narrowing_basis, "unchanged-inputs");
  assert.deepEqual(entry.narrowed.reran, ["flaky (beta)"]);
  assert.deepEqual(entry.narrowed.carried_forward, { pass: 2, fail: 0, skip: 0, todo: 0 });
  assert.deepEqual(readFileSync(marker, "utf8").trim().split("\n"), ["beta"]);

  const runRec = storedRecord(join(f.root, `.gdd/test-runs/${entry.full_run.id_or_url}.json`));
  assert.equal(runRec.groups[0].results, "node");
  assert.equal(runRec.selected_tests, 3);
  assert.equal(runRec.total_tests, 3);
  assert.equal(runRec.total_from_run, null);
  const inv = runRec.groups[0].invocations[0];
  assert.equal(inv.narrowing_basis, "unchanged-inputs");
  assert.deepEqual(inv.node_selected, [{ file: "test/suite.test.mjs", mode: "names", names: ["flaky (beta)"] }]);
  assert.equal(inv.node_fresh.complete, true);
  assert.ok(inv.instances.every(inst => inst.binding.status === "bound"));
  assert.equal(gdd(f.root, ["release", "ready", "--release", f.rel]).ok, true);
});

// verifies: B-a5f20cf6, B-7cd683c7
test("unchanged-inputs: falls back to whole-file mode for nested subtests, duplicate titles, computed titles, unbound hookFailed, single-file crash, and commands without {names}", async t => {
  const cases = [
    {
      name: "nested subtests",
      code: "import { describe, it } from 'node:test';\n// verifies: none -- nested suite fixture\ndescribe('grp', () => { it('pass', () => {}); it('fail', () => { throw Error('x'); }); });\n",
      command: `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`,
    },
    {
      name: "duplicate titles",
      code: "import test from 'node:test';\n// verifies: none -- duplicate title fixture 1\ntest('dup', () => {});\n// verifies: none -- duplicate title fixture 2\ntest('dup', () => { throw Error('x'); });\n",
      command: `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`,
    },
    {
      name: "computed title",
      code: "import test from 'node:test';\nconst k = 1;\n// verifies: none -- computed title fixture\ntest(`case ${k}`, () => { throw Error('x'); });\n",
      command: `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`,
    },
    {
      name: "unbound hookFailed",
      code: "import test, { after } from 'node:test';\n// verifies: none -- hook failure fixture\ntest('ok', () => {});\nafter(() => { throw Error('hook boom'); });\n",
      command: `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`,
    },
    {
      name: "single-file crash",
      code: "import test from 'node:test';\n// verifies: none -- module crash fixture\ntest('ok', () => {});\nthrow Error('module crash');\n",
      command: `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`,
    },
    {
      name: "command without {names}",
      code: "import test from 'node:test';\n// verifies: none -- literal files fixture 1\ntest('ok', () => {});\n// verifies: none -- literal files fixture 2\ntest('bad', () => { throw Error('x'); });\n",
      command: `node --test --test-reporter='${reporter}' {literal_files}`,
    },
  ];
  for (const c of cases) {
    // verifies: B-a5f20cf6
    await t.test(c.name, t => {
      const f = fixture(t);
      mkdirSync(join(f.root, "test"), { recursive: true });
      writeFileSync(join(f.root, "test/case.test.mjs"), c.code);
      configureNode(f.root, "test/**", c.command);
      f.head = commit(f.root);
      const first = verify(f);
      assert.equal(first.release.composition_evidence.at(-1).verdict, "fail");
      commit(f.root);
      const preview = verify(f, ["--rerun-failed", "--dry-run"]);
      assert.equal(preview.ok, true, JSON.stringify(preview));
      assert.equal(preview.narrowed_preview.narrowing_basis, "unchanged-inputs");
      assert.deepEqual(preview.narrowed_preview.groups[0].rerun_invocations[0].node_selected, [{ file: "test/case.test.mjs", mode: "file" }]);
    });
  }
});

// verifies: B-a5f20cf6, B-b16a6272
test("mode names strips unselected --test-name-pattern skips while keeping selected intentional skips", t => {
  const f = fixture(t);
  const sentinel = join(tmpdir(), `gdd-skip-strip-${Math.random().toString(36).slice(2)}`);
  t.after(() => rmSync(sentinel, { force: true }));
  mkdirSync(join(f.root, "test"), { recursive: true });
  writeFileSync(join(f.root, "test/skips.test.mjs"),
    "import test from 'node:test';\nimport { existsSync, writeFileSync } from 'node:fs';\n"
    + "// verifies: none -- unselected pass fixture case\ntest('unselected pass', () => {});\n"
    + "// verifies: none -- unselected skip fixture case\ntest('unselected skip', { skip: 'ignored' }, () => {});\n"
    + `// verifies: none -- failing target fixture case\ntest('target fail', () => { if (existsSync(${JSON.stringify(sentinel)})) return; writeFileSync(${JSON.stringify(sentinel)}, '1'); throw Error('boom'); });\n`);
  configureNode(f.root);
  f.head = commit(f.root);
  const first = verify(f);
  assert.equal(first.release.composition_evidence.at(-1).verdict, "fail");
  commit(f.root);
  const second = verify(f, ["--rerun-failed"]);
  assert.equal(second.ok, true, JSON.stringify(second));
  const entry = second.release.composition_evidence.at(-1);
  assert.equal(entry.verdict, "pass");
  assert.deepEqual(entry.counts, { pass: 2, fail: 0, skip: 1, todo: 0, available: true });
  assert.deepEqual(entry.narrowed.reran, ["target fail"]);
  assert.deepEqual(entry.narrowed.carried_forward, { pass: 1, fail: 0, skip: 1, todo: 0 });
});

// verifies: B-a5f20cf6, B-7cd683c7
test("closed-local-imports: edited test file and cross-group importing test run whole while unedited failing sibling runs by name", t => {
  const f = fixture(t);
  mkdirSync(join(f.root, "group-a"), { recursive: true });
  mkdirSync(join(f.root, "group-b"), { recursive: true });
  writeFileSync(join(f.root, "group-a/shared.test.mjs"),
    "export const val = 1;\n");
  writeFileSync(join(f.root, "group-a/a.test.mjs"),
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { val } from './shared.test.mjs';\n// verifies: none -- group-a test verifying val\ntest('a checks shared', () => { assert.equal(val, 2); });\n");
  writeFileSync(join(f.root, "group-a/sibling.test.mjs"),
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\n"
    + "// verifies: none -- sibling passing fixture test\ntest('sib pass', () => {});\n"
    + "// verifies: none -- sibling failing fixture test\ntest('sib fail', () => { assert.equal(1, 2); });\n");
  writeFileSync(join(f.root, "group-a/ok.test.mjs"), "import test from 'node:test';\n// verifies: none -- unaffected group-a pass test\ntest('ok', () => {});\n");
  writeFileSync(join(f.root, "group-b/b.test.mjs"),
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { val } from '../group-a/shared.test.mjs';\n// verifies: none -- group-b test importing group-a module\ntest('b checks a', () => { assert.equal(val, 2); });\n");
  writeFileSync(join(f.root, "group-b/ok2.test.mjs"), "import test from 'node:test';\n// verifies: none -- unaffected group-b pass test\ntest('ok2', () => {});\n");
  configureNode(f.root, "group-a/**");
  configureNode(f.root, "group-b/**");
  f.head = commit(f.root);

  const first = verify(f);
  assert.equal(first.release.composition_evidence.at(-1).verdict, "fail");
  writeFileSync(join(f.root, "group-a/shared.test.mjs"),
    "import test from 'node:test';\nexport const val = 2;\n// verifies: none -- added test in shared file\ntest('shared added', () => {});\n");
  f.head = commit(f.root);

  const retried = verify(f, ["--rerun-failed"]);
  assert.equal(retried.ok, true, JSON.stringify(retried));
  const entry = retried.release.composition_evidence.at(-1);
  assert.equal(entry.narrowed.narrowing_basis, "closed-local-imports");
  const runRec = storedRecord(join(f.root, `.gdd/test-runs/${entry.full_run.id_or_url}.json`));
  assert.deepEqual(runRec.groups[0].invocations[0].node_selected, [
    { file: "group-a/a.test.mjs", mode: "file" },
    { file: "group-a/shared.test.mjs", mode: "file" },
    { file: "group-a/sibling.test.mjs", mode: "names", names: ["sib fail"] },
  ]);
  assert.deepEqual(runRec.groups[1].invocations[0].node_selected, [
    { file: "group-b/b.test.mjs", mode: "file" },
  ]);
  assert.equal(entry.narrowed.carried_forward.pass, 3);
  assert.equal(entry.counts.fail, 1);
});

// verifies: B-a5f20cf6, B-7cd683c7
test("test-file-only: edited failing node:fs test runs whole, dynamic-import test promotes whole, unedited failing sibling runs by name, and AST scanner skips safe URL/data/createRequire/string evals", t => {
  const f = fixture(t);
  const sentinel = join(tmpdir(), `gdd-tfo-sib-${Math.random().toString(36).slice(2)}`);
  t.after(() => rmSync(sentinel, { force: true }));
  mkdirSync(join(f.root, "src"), { recursive: true });
  mkdirSync(join(f.root, "group-a"), { recursive: true });
  mkdirSync(join(f.root, "group-b"), { recursive: true });
  writeFileSync(join(f.root, "src/helper.mjs"), "export function helperVal() { return 42; }\n");
  writeFileSync(join(f.root, "package.json"), JSON.stringify({ type: "module", name: "tfo-fixture" }));
  writeFileSync(join(f.root, "group-a/fail-fs.test.mjs"),
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { existsSync } from 'node:fs';\nimport { helperVal } from '../src/helper.mjs';\n"
    + "// verifies: none -- fs helper test passing\ntest('fs ok', () => { assert.equal(helperVal(), 42); });\n"
    + "// verifies: none -- fs helper test failing\ntest('fs broken', () => { assert.equal(existsSync('nope-missing-file'), true); });\n");
  writeFileSync(join(f.root, "group-a/sib-fail.test.mjs"),
    "import test from 'node:test';\nimport { existsSync, writeFileSync } from 'node:fs';\n"
    + "// verifies: none -- unedited sibling passing test\ntest('sib pass', () => {});\n"
    + `// verifies: none -- unedited sibling failing test\ntest('sib fail', () => { if (existsSync(${JSON.stringify(sentinel)})) return; writeFileSync(${JSON.stringify(sentinel)}, '1'); throw Error('flake'); });\n`);
  writeFileSync(join(f.root, "group-b/safe-forms.test.mjs"),
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { createRequire } from 'node:module';\nimport { join } from 'node:path';\n"
    + "const fixtureStrings = ['eval(\"nope\")', 'new Function(\"return 1\")'];\n"
    + "// verifies: none -- constant dynamic forms fixture\ntest('constant forms', async () => {\n"
    + "  const { helperVal } = await import(new URL('../src/helper.mjs', import.meta.url).href);\n"
    + "  const inline = await import('data:text/javascript,' + encodeURIComponent('export const x = 1;'));\n"
    + "  const pkgPath = createRequire(join(process.cwd(), 'package.json')).resolve('./package.json');\n"
    + "  assert.equal(helperVal() + inline.x, 43);\n"
    + "  assert.ok(pkgPath.endsWith('package.json') && fixtureStrings.length === 2);\n"
    + "});\n");
  writeFileSync(join(f.root, "group-b/dynamic.test.mjs"),
    "import test from 'node:test';\nimport { pathToFileURL } from 'node:url';\nimport { join } from 'node:path';\n"
    + "// verifies: none -- dynamic pathToFileURL loader fixture\ntest('dynamic loader', async () => {\n"
    + "  const target = join(process.cwd(), 'src/helper.mjs');\n"
    + "  const mod = await import(pathToFileURL(target).href);\n"
    + "  if (mod.helperVal() !== 42) throw Error('bad');\n"
    + "});\n");
  configureNode(f.root, "group-a/**");
  configureNode(f.root, "group-b/**");
  f.head = commit(f.root);

  const first = verify(f);
  assert.equal(first.release.composition_evidence.at(-1).verdict, "fail");
  writeFileSync(join(f.root, "group-a/fail-fs.test.mjs"),
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { existsSync } from 'node:fs';\nimport { helperVal } from '../src/helper.mjs';\n"
    + "// verifies: none -- fs helper test passing\ntest('fs ok', () => { assert.equal(helperVal(), 42); });\n"
    + "// verifies: none -- fs helper test fixed\ntest('fs broken', () => { assert.equal(existsSync('nope-missing-file'), false); });\n");
  f.head = commit(f.root);

  const retried = verify(f, ["--rerun-failed"]);
  assert.equal(retried.ok, true, JSON.stringify(retried));
  const entry = retried.release.composition_evidence.at(-1);
  assert.equal(entry.verdict, "pass");
  assert.equal(entry.narrowed.narrowing_basis, "test-file-only");
  assert.deepEqual(entry.counts, { pass: 6, fail: 0, skip: 0, todo: 0, available: true });
  assert.deepEqual(entry.narrowed.carried_forward, { pass: 2, fail: 0, skip: 0, todo: 0 });
  const runRec = storedRecord(join(f.root, `.gdd/test-runs/${entry.full_run.id_or_url}.json`));
  assert.deepEqual(runRec.groups[0].invocations[0].node_selected, [
    { file: "group-a/fail-fs.test.mjs", mode: "file" },
    { file: "group-a/sib-fail.test.mjs", mode: "names", names: ["sib fail"] },
  ]);
  assert.deepEqual(runRec.groups[1].invocations[0].node_selected, [
    { file: "group-b/dynamic.test.mjs", mode: "file" },
  ]);
  assert.equal(scanModuleSpecifiersForIsolation(f.root, "group-b/safe-forms.test.mjs").hasUnisolatedDynamicLoader, false);
});

// verifies: B-a5f20cf6, B-7cd683c7, B-4a48f0b2
test("fail-closed refusals: Condition C1, non-test edit, env change, cross-group importer, dynamic non-test module, syntax error, and Rule 17 CLI options", async t => {
  // 1. Condition C1: editing previously passing test file under test-file-only -> unprovable_isolation
  // verifies: B-a5f20cf6, B-4a48f0b2
  await t.test("Condition C1 refuses edit to passing test file", t => {
    const f = fixture(t);
    mkdirSync(join(f.root, "test"), { recursive: true });
    writeFileSync(join(f.root, "test/fail.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\n// verifies: none -- C1 failing test\ntest('f', () => { throw Error('x'); });\n");
    writeFileSync(join(f.root, "test/pass.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\n// verifies: none -- C1 passing test\ntest('p', () => {});\n");
    configureNode(f.root);
    f.head = commit(f.root);
    assert.equal(verify(f).release.composition_evidence.at(-1).verdict, "fail");
    writeFileSync(join(f.root, "test/pass.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\n// verifies: none -- C1 passing test\ntest('p', () => {});\n// edited\n");
    f.head = commit(f.root);
    const res = verify(f, ["--rerun-failed"]);
    assert.equal(res.code, "test_rerun_stale", JSON.stringify(res));
    assert.equal(res.details.reason, "unprovable_isolation");
  });

  // 2. Non-test edit -> inputs_changed; env change -> environment_changed
  // verifies: B-a5f20cf6, B-4a48f0b2
  await t.test("non-test edit and env change refuse test_rerun_stale", t => {
    const f = fixture(t);
    mkdirSync(join(f.root, "src"), { recursive: true });
    mkdirSync(join(f.root, "test"), { recursive: true });
    writeFileSync(join(f.root, "src/app.mjs"), "export const n = 1;\n");
    writeFileSync(join(f.root, "test/a.test.mjs"), "import test from 'node:test';\n// verifies: none -- non-test edit fixture\ntest('a', () => { throw Error('x'); });\n");
    configureNode(f.root);
    f.head = commit(f.root);
    assert.equal(verify(f).release.composition_evidence.at(-1).verdict, "fail");
    commit(f.root);

    const envRes = verify(f, ["--rerun-failed"], { GDD_EXTRA_TEST_ENV: "1" });
    assert.equal(envRes.code, "test_rerun_stale", JSON.stringify(envRes));
    assert.equal(envRes.details.reason, "environment_changed");

    writeFileSync(join(f.root, "src/app.mjs"), "export const n = 2;\n");
    f.head = commit(f.root);
    const srcRes = verify(f, ["--rerun-failed"]);
    assert.equal(srcRes.code, "test_rerun_stale", JSON.stringify(srcRes));
    assert.equal(srcRes.details.reason, "inputs_changed");
  });

  // 3. Cross-group constant URL importer, indirect transitive importer, dynamic production module & syntax error -> unprovable_isolation
  // verifies: B-a5f20cf6, B-4a48f0b2
  await t.test("Condition C2 refuses cross-group importer, dynamic production dependency, and syntax error", t => {
    const f = fixture(t);
    const assertNoWriteOrSpawn = (fn) => {
      const beforeRuns = readdirSync(join(f.root, ".gdd/test-runs")).length;
      const beforeEv = JSON.parse(readFileSync(join(f.root, `.gdd/releases/${f.rel}.json`), "utf8")).composition_evidence.length;
      const out = fn();
      assert.equal(readdirSync(join(f.root, ".gdd/test-runs")).length, beforeRuns);
      assert.equal(JSON.parse(readFileSync(join(f.root, `.gdd/releases/${f.rel}.json`), "utf8")).composition_evidence.length, beforeEv);
      return out;
    };
    mkdirSync(join(f.root, "src"), { recursive: true });
    mkdirSync(join(f.root, "group-a"), { recursive: true });
    mkdirSync(join(f.root, "group-b"), { recursive: true });
    writeFileSync(join(f.root, "src/dyn.mjs"), "export async function load(x) { return import(x); }\n");
    writeFileSync(join(f.root, "group-a/a.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\nexport const x = 1;\n// verifies: none -- group-a fail test\ntest('a', () => { throw Error('x'); });\n");
    writeFileSync(join(f.root, "group-b/b.test.mjs"), "import test from 'node:test';\n// verifies: none -- group-b importer test\ntest('b', async () => { await import(new URL('../group-a/a.test.mjs', import.meta.url).href); });\n");
    configureNode(f.root, "group-a/**");
    configureNode(f.root, "group-b/**");
    f.head = commit(f.root);
    assert.equal(verify(f).release.composition_evidence.at(-1).verdict, "fail");
    writeFileSync(join(f.root, "group-a/a.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\nexport const x = 2;\n// verifies: none -- group-a fixed test\ntest('a', () => {});\n");
    f.head = commit(f.root);
    const cross = assertNoWriteOrSpawn(() => verify(f, ["--rerun-failed"]));
    assert.equal(cross.code, "test_rerun_stale");
    assert.equal(cross.details.reason, "unprovable_isolation");

    // Indirect transitive importer across groups: group-b/b.test.mjs -> src/bridge.mjs -> group-a/a.test.mjs
    writeFileSync(join(f.root, "src/bridge.mjs"), "export { x } from '../group-a/a.test.mjs';\n");
    writeFileSync(join(f.root, "group-b/b.test.mjs"), "import test from 'node:test';\nimport { x } from '../src/bridge.mjs';\n// verifies: none -- group-b transitive importer test\ntest('b', () => { assert.ok(x >= 0); });\n");
    writeFileSync(join(f.root, "group-a/a.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\nexport const x = 1;\n// verifies: none -- group-a fail test\ntest('a', () => { throw Error('x'); });\n");
    f.head = commit(f.root);
    assert.equal(verify(f).release.composition_evidence.at(-1).verdict, "fail");
    writeFileSync(join(f.root, "group-a/a.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\nexport const x = 2;\n// verifies: none -- group-a fixed test\ntest('a', () => {});\n");
    f.head = commit(f.root);
    const transitive = assertNoWriteOrSpawn(() => verify(f, ["--rerun-failed"]));
    assert.equal(transitive.code, "test_rerun_stale");
    assert.equal(transitive.details.reason, "unprovable_isolation");

    writeFileSync(join(f.root, "group-b/b.test.mjs"), "import test from 'node:test';\nimport { load } from '../src/dyn.mjs';\n// verifies: none -- group-b dynamic prod import\ntest('b', async () => { await load('../src/dyn.mjs'); });\n");
    writeFileSync(join(f.root, "group-a/a.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\n// verifies: none -- group-a fail test\ntest('a', () => { throw Error('x'); });\n");
    f.head = commit(f.root);
    assert.equal(verify(f).release.composition_evidence.at(-1).verdict, "fail");
    writeFileSync(join(f.root, "group-a/a.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\n// verifies: none -- group-a fixed test\ntest('a', () => {});\n");
    f.head = commit(f.root);
    const prodDyn = assertNoWriteOrSpawn(() => verify(f, ["--rerun-failed"]));
    assert.equal(prodDyn.code, "test_rerun_stale");
    assert.equal(prodDyn.details.reason, "unprovable_isolation");

    // Syntax error in an imported helper module under test-file-only -> unprovable_isolation with zero writes/spawns
    writeFileSync(join(f.root, "src/broken.mjs"), "export const broken = ;\n");
    writeFileSync(join(f.root, "group-b/b.test.mjs"), "import test from 'node:test';\nimport { broken } from '../src/broken.mjs';\n// verifies: none -- group-b syntax-error helper test\ntest('b', () => { assert.ok(broken); });\n");
    writeFileSync(join(f.root, "group-a/a.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\n// verifies: none -- group-a fail test\ntest('a', () => { throw Error('x'); });\n");
    f.head = commit(f.root);
    assert.equal(verify(f).release.composition_evidence.at(-1).verdict, "fail");
    writeFileSync(join(f.root, "group-a/a.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\n// verifies: none -- group-a fixed test\ntest('a', () => {});\n");
    f.head = commit(f.root);
    const syntaxErr = assertNoWriteOrSpawn(() => verify(f, ["--rerun-failed"]));
    assert.equal(syntaxErr.code, "test_rerun_stale");
    assert.equal(syntaxErr.details.reason, "unprovable_isolation");
  });

  // 4. Rule 17: unsupported Node CLI options & unrecognized scripts & coarse goal run boundary
  // verifies: B-a5f20cf6, B-7cd683c7, B-4a48f0b2
  await t.test("Rule 17 rejects unsupported CLI options, unrecognized plans, and leaves coarse goal run untouched", t => {
    const badConfigs = [
      [`node --test --import=./hook.mjs --test-reporter='${reporter}' {files}`, "node", "unsupported_options"],
      [`node --test --test-name-pattern=literal --test-reporter='${reporter}' {files}`, "node", "unsupported_options"],
      [`node --test --test-concurrency=0 --test-reporter='${reporter}' {files}`, "node", "unsupported_options"],
      [`node --test {files}`, "node", "unrecognized_plan"],
      [`node -e "process.exit(1)" -- {files}`, "exit", "unrecognized_plan"],
    ];
    for (const [cmd, resultsMode, expectedReason] of badConfigs) {
      const f2 = fixture(t);
      mkdirSync(join(f2.root, "test"), { recursive: true });
      writeFileSync(join(f2.root, "test/a.test.mjs"), "import test from 'node:test';\n// verifies: none -- CLI refusal test fixture\ntest('literal a', () => { throw Error('x'); });\n");
      configureNode(f2.root, "test/**", cmd, resultsMode);
      f2.head = commit(f2.root);
      assert.equal(verify(f2).release.composition_evidence.at(-1).verdict, "fail");
      commit(f2.root);
      const refused = verify(f2, ["--rerun-failed"]);
      assert.equal(refused.code, "test_rerun_stale", `${cmd}: ${JSON.stringify(refused)}`);
      assert.equal(refused.details.reason, expectedReason, `${cmd}: ${JSON.stringify(refused)}`);
    }
    const f3 = fixture(t);
    mkdirSync(join(f3.root, "test"), { recursive: true });
    writeFileSync(join(f3.root, "test/a.test.mjs"), "import test from 'node:test';\n// verifies: none -- coarse goal boundary fixture\ntest('a', () => { throw Error('x'); });\n");
    assert.equal(gdd(f3.root, ["test", "configure", "--pattern", "test/*.test.mjs", "--coarse-command", "node --test --test-reporter=./.gdd-controller/lib/node-test-reporter.mjs test/a.test.mjs", "--results", "node", "--approved-by", "Rodney Willis"]).ok, true);
    f3.head = commit(f3.root);
    const started = gdd(f3.root, ["goal", "start", "--title", "Coarse", "--outcome", "coarse goal outcome", "--success", "coarse tests pass", "--legacy-source", "fixture", "--input-form", "none|This fixture consumes no external input", "--approved-by", "Rodney Willis"]);
    assert.equal(started.ok, true, JSON.stringify(started));
    const coarseRefused = gdd(f3.root, ["test", "run", "--goal", started.goal_id, "--mode", "coarse", "--rerun-failed"]);
    assert.equal(coarseRefused.ok, false);
    assert.equal(coarseRefused.code, "test_rerun_stale");
    assert.equal(coarseRefused.details.reason, "unrecognized_plan");
  });
});

// verifies: B-7cd683c7, B-b16a6272
test("release verify --rerun-failed --dry-run keeps tests preview, attaches narrowed_preview, and writes nothing", t => {
  const f = fixture(t);
  mkdirSync(join(f.root, "test"), { recursive: true });
  writeFileSync(join(f.root, "test/a.test.mjs"), "import test from 'node:test';\n// verifies: none -- dry-run passing case\ntest('ok', () => {});\n// verifies: none -- dry-run failing case\ntest('bad', () => { throw Error('x'); });\n");
  configureNode(f.root);
  f.head = commit(f.root);

  const plainDry = verify(f, ["--dry-run"]);
  assert.equal(plainDry.ok, true);
  assert.equal(plainDry.dry_run, true);
  assert.equal(Object.hasOwn(plainDry, "narrowed_preview"), false);

  const failed = verify(f);
  const parentId = failed.release.composition_evidence.at(-1).full_run.id_or_url;
  const countBefore = failed.release.composition_evidence.length;
  commit(f.root);

  const dry = verify(f, ["--rerun-failed", "--dry-run"]);
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(dry.dry_run, true);
  assert.equal(dry.applied, false);
  assert.ok(dry.tests && Array.isArray(dry.tests.groups));
  assert.equal(dry.narrowed_preview.parent_run, parentId);
  assert.equal(dry.narrowed_preview.narrowing_basis, "unchanged-inputs");
  assert.deepEqual(dry.narrowed_preview.groups[0].rerun_invocations[0].node_selected, [
    { file: "test/a.test.mjs", mode: "names", names: ["bad"] },
  ]);
  const relAfter = JSON.parse(readFileSync(join(f.root, `.gdd/releases/${f.rel}.json`), "utf8"));
  assert.equal(relAfter.composition_evidence.length, countBefore);
});

// verifies: B-8d4fc5be, B-7cd683c7
test("still-failing narrowed results: node retry preserves lossless source-bound failure attribution to reached members", t => {
  const f = fixture(t);
  const eventsPath = join(f.root, `.gdd/goals/${f.members[0].goal}/events.jsonl`);
  const events = readFileSync(eventsPath, "utf8").trim().split("\n").map(JSON.parse);
  events.findLast(e => e.type === "goal.satisfied").payload.governing_behaviors = [f.members[0].behavior];
  writeFileSync(eventsPath, events.map(e => JSON.stringify(e)).join("\n") + "\n");
  mkdirSync(join(f.root, "test"), { recursive: true });
  writeFileSync(join(f.root, "test/attr.test.mjs"),
    "import test from 'node:test';\n// verifies: none -- initial unannotated failure before member attribution\ntest('still broken', () => { throw Error('fail'); });\n");
  configureNode(f.root);
  f.head = commit(f.root);
  assert.equal(verify(f).release.composition_evidence.at(-1).verdict, "fail");
  // Edit failing test file under test-file-only to claim member behavior while still failing -> narrowed retry routes bound failure to member!
  writeFileSync(join(f.root, "test/attr.test.mjs"),
    `import test from 'node:test';\nimport 'node:fs';\n// verifies: ${f.members[0].behavior}\ntest('still broken', () => { throw Error('fail'); });\n`);
  f.head = commit(f.root);
  const retried = verify(f, ["--rerun-failed"]);
  assert.equal(retried.ok, true, JSON.stringify(retried));
  assert.equal(retried.release.composition_evidence.at(-1).verdict, "fail");
  assert.ok(retried.reopened.some(r => r.goal_id === f.members[0].goal));
  const graph = JSON.parse(readFileSync(join(f.root, `.gdd/goals/${f.members[0].goal}/graph.json`), "utf8"));
  assert.ok(graph.nodes.some(node => node.type === "finding" && node.attributes.owner === "coder" && node.attributes.blocking));
});

// verifies: B-7cd683c7, B-b16a6272
test("multi-run parent chain authenticates chained --rerun-failed runs, refuses tampered chains, and round-trips run-pack losslessly", t => {
  const f = fixture(t);
  mkdirSync(join(f.root, "test"), { recursive: true });
  mkdirSync(join(f.root, "other"), { recursive: true });
  writeFileSync(join(f.root, "test/one.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\n// verifies: none -- chained test one failing\ntest('one fail', () => { throw Error('1'); });\n");
  writeFileSync(join(f.root, "test/two.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\n// verifies: none -- chained test two failing\ntest('two fail', () => { throw Error('2'); });\n");
  writeFileSync(join(f.root, "other/pass.test.mjs"), "import test from 'node:test';\n// verifies: none -- chained unaffected passing file\ntest('other pass', () => {});\n");
  configureNode(f.root, "test/**");
  configureNode(f.root, "other/**");
  f.head = commit(f.root);

  const run1 = verify(f).release.composition_evidence.at(-1);
  assert.equal(run1.verdict, "fail");

  // Fix only test/one.test.mjs -> Run 2 narrows to test/one.test.mjs (file) and test/two.test.mjs (names), reuses other/pass.test.mjs
  writeFileSync(join(f.root, "test/one.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\n// verifies: none -- chained test one fixed\ntest('one fail', () => {});\n");
  f.head = commit(f.root);
  const run2 = verify(f, ["--rerun-failed"]).release.composition_evidence.at(-1);
  assert.equal(run2.verdict, "fail");
  assert.equal(run2.narrowed.parent_run, run1.full_run.id_or_url);
  assert.equal(run2.narrowed.narrowing_basis, "test-file-only");
  assert.deepEqual(run2.counts, { pass: 2, fail: 1, skip: 0, todo: 0, available: true });
  commit(f.root);

  // Verify run-pack lossless round-trip of Run 2
  const run2Path = join(f.root, `.gdd/test-runs/${run2.full_run.id_or_url}.json`);
  const run2Rec = storedRecord(run2Path);
  const packed = packRecord(run2Rec);
  assert.equal(isPackedFile(packed), true);
  assert.deepEqual(unpackRecord(packed), run2Rec);
  assert.equal(parseTestRunRecord(run2Rec, processRoot).status, "available");

  // Tamper Run 2 narrowing_basis in place (using distinct --operation-id so replay is bypassed) -> refuses full_run_unreadable
  const savedRun2Bytes = readFileSync(run2Path);
  const sharedRun2Path = join(f.root, `.git/gdd/test-runs/${run2.full_run.id_or_url}.json`);
  const tampered = structuredClone(run2Rec);
  tampered.groups[0].invocations[0].narrowing_basis = "unchanged-inputs";
  writeFileSync(run2Path, JSON.stringify(tampered));
  if (existsSync(sharedRun2Path)) writeFileSync(sharedRun2Path, JSON.stringify(tampered));
  const tamperedRefusal = verify(f, ["--rerun-failed", "--operation-id", "op-tamper-check"]);
  assert.equal(tamperedRefusal.code, "full_run_unreadable", JSON.stringify(tamperedRefusal));
  writeFileSync(run2Path, savedRun2Bytes);
  if (existsSync(sharedRun2Path)) writeFileSync(sharedRun2Path, savedRun2Bytes);

  // Fix test/two.test.mjs -> Run 3 walks Run 3 -> Run 2 -> Run 1 and passes!
  writeFileSync(join(f.root, "test/two.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\n// verifies: none -- chained test two fixed\ntest('two fail', () => {});\n");
  f.head = commit(f.root);
  const run3Res = verify(f, ["--rerun-failed"]);
  assert.equal(run3Res.ok, true, JSON.stringify(run3Res));
  const run3 = run3Res.release.composition_evidence.at(-1);
  assert.equal(run3.verdict, "pass");
  assert.deepEqual(run3.counts, { pass: 3, fail: 0, skip: 0, todo: 0, available: true });
  assert.equal(run3.narrowed.parent_run, run2.full_run.id_or_url);
  assert.deepEqual(run3.narrowed.carried_forward, { pass: 2, fail: 0, skip: 0, todo: 0 });
  assert.equal(gdd(f.root, ["release", "ready", "--release", f.rel]).ok, true);
});

// verifies: B-a5f20cf6, B-e5e42871, B-b16a6272
test("incomplete retry (zero-match synthetic wrapper or child crash) omits carried-forward instances, keeps executedTestCount null, and refuses subsequent --rerun-failed", t => {
  const f = fixture(t);
  const sentinel = join(tmpdir(), `gdd-wrapper-${Math.random().toString(36).slice(2)}`);
  t.after(() => rmSync(sentinel, { force: true }));
  mkdirSync(join(f.root, "test"), { recursive: true });
  writeFileSync(join(f.root, "test/wrapper.test.mjs"),
    "import test from 'node:test';\nimport { existsSync, writeFileSync } from 'node:fs';\n"
    + "// verifies: none -- unaffected sibling test case\ntest('steady pass', () => {});\n"
    + `if (!existsSync(${JSON.stringify(sentinel)})) {\n`
    + `  writeFileSync(${JSON.stringify(sentinel)}, '1');\n`
    + "  // verifies: none -- initial failing test case\n  test('first fail', () => { throw Error('fail'); });\n"
    + "} else {\n"
    + "  // verifies: none -- renamed test causing zero-match wrapper\n  test('renamed fail', () => {});\n"
    + "}\n");
  configureNode(f.root);
  f.head = commit(f.root);

  const first = verify(f);
  assert.equal(first.release.composition_evidence.at(-1).verdict, "fail");
  commit(f.root);

  const second = verify(f, ["--rerun-failed"]);
  assert.equal(second.ok, true, JSON.stringify(second));
  const entry2 = second.release.composition_evidence.at(-1);
  assert.equal(entry2.verdict, "fail");
  assert.deepEqual(entry2.counts, { pass: 0, fail: 0, skip: 0, todo: 0, available: true });
  assert.deepEqual(entry2.narrowed.carried_forward, { pass: 0, fail: 0, skip: 0, todo: 0 });
  const run2Rec = storedRecord(join(f.root, `.gdd/test-runs/${entry2.full_run.id_or_url}.json`));
  assert.equal(run2Rec.selected_tests, null);
  assert.equal(run2Rec.total_tests, null);
  assert.equal(run2Rec.total_from_run, null);
  const inv2 = run2Rec.groups[0].invocations[0];
  assert.equal(inv2.node_fresh.complete, false);
  assert.equal(inv2.completion, "incomplete");
  assert.equal(inv2.report_validity, "invalid");
  assert.equal(inv2.verdict, "fail");
  assert.ok(inv2.reasons.some(r => /zero-match|unmatched/.test(r)), JSON.stringify(inv2.reasons));
  assert.deepEqual(inv2.instances, []);
  commit(f.root);

  // Subsequent --rerun-failed against incomplete parent refuses observation_incomplete
  const refused = verify(f, ["--rerun-failed"]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "test_rerun_stale");
  assert.equal(refused.details.reason, "observation_incomplete");
});

// verifies: B-a5f20cf6, B-b16a6272
test("parseTestRunRecord enforces closed Node retry constituent invariants and rejects malformed or cross-contaminated records", t => {
  const f = fixture(t);
  mkdirSync(join(f.root, "test"), { recursive: true });
  writeFileSync(join(f.root, "test/a.test.mjs"), "import test from 'node:test';\n// verifies: none -- schema constituent check fixture\ntest('a', () => { throw Error('x'); });\n");
  configureNode(f.root);
  f.head = commit(f.root);
  const r1 = verify(f).release.composition_evidence.at(-1);
  assert.equal(r1.verdict, "fail");
  commit(f.root);
  const r2 = verify(f, ["--rerun-failed"]).release.composition_evidence.at(-1);
  const base = storedRecord(join(f.root, `.gdd/test-runs/${r2.full_run.id_or_url}.json`));
  assert.equal(parseTestRunRecord(base, processRoot).status, "available");

  // 1. Missing constituent
  const partial = structuredClone(base);
  delete partial.groups[0].invocations[0].node_selected;
  assert.equal(parseTestRunRecord(partial, processRoot).code, "test_run_unreadable");

  // 2. Unknown narrowing_basis (Rule 17)
  const badBasis = structuredClone(base);
  badBasis.groups[0].invocations[0].narrowing_basis = "arbitrary-basis";
  assert.equal(parseTestRunRecord(badBasis, processRoot).code, "test_run_unreadable");

  // 3. mode: names without names array
  const badMode = structuredClone(base);
  delete badMode.groups[0].invocations[0].node_selected[0].names;
  assert.equal(parseTestRunRecord(badMode, processRoot).code, "test_run_unreadable");

  // 4. Vitest field mixed into Node invocation
  const mixed = structuredClone(base);
  mixed.groups[0].invocations[0].native_selected = ["a".repeat(64)];
  assert.equal(parseTestRunRecord(mixed, processRoot).code, "test_run_unreadable");
});

// verifies: B-a5f20cf6, B-7cd683c7, B-b16a6272
test("multi-group test-file-only and reused_from chains authenticate subsequent --rerun-failed runs cleanly", t => {
  const f = fixture(t);
  mkdirSync(join(f.root, "group-a"), { recursive: true });
  mkdirSync(join(f.root, "group-b"), { recursive: true });
  writeFileSync(join(f.root, "group-a/a.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\n// verifies: none -- multi-group A fail\ntest('a', () => { throw Error('a'); });\n");
  writeFileSync(join(f.root, "group-b/b.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\n// verifies: none -- multi-group B fail\ntest('b', () => { throw Error('b'); });\n");
  configureNode(f.root, "group-a/**");
  configureNode(f.root, "group-b/**");
  f.head = commit(f.root);

  // Run 1: both groups fail
  assert.equal(verify(f).release.composition_evidence.at(-1).verdict, "fail");
  // Fix group-a (still failing on group-b); Run 2 is test-file-only with group-a file mode and group-b names mode
  writeFileSync(join(f.root, "group-a/a.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\n// verifies: none -- multi-group A fixed\ntest('a', () => {});\n");
  f.head = commit(f.root);
  const run2 = verify(f, ["--rerun-failed"]);
  assert.equal(run2.ok, true, JSON.stringify(run2));
  assert.equal(run2.release.composition_evidence.at(-1).verdict, "fail");
  assert.equal(run2.release.composition_evidence.at(-1).narrowed.narrowing_basis, "test-file-only");
  commit(f.root);

  // Fix group-b -> Run 3 reuses group-a (reused_from Run 2, which itself has rerun_of Run 1) and runs group-b in file mode
  writeFileSync(join(f.root, "group-b/b.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\n// verifies: none -- multi-group B fixed\ntest('b', () => {});\n");
  f.head = commit(f.root);
  const run3 = verify(f, ["--rerun-failed"]);
  assert.equal(run3.ok, true, JSON.stringify(run3));
  const ev3 = run3.release.composition_evidence.at(-1);
  assert.equal(ev3.verdict, "pass");
  assert.equal(ev3.narrowed.narrowing_basis, "test-file-only");
  assert.deepEqual(ev3.counts, { pass: 2, fail: 0, skip: 0, todo: 0, available: true });
  const run3Rec = storedRecord(join(f.root, `.gdd/test-runs/${ev3.full_run.id_or_url}.json`));
  assert.ok(run3Rec.groups[0].invocations[0].reused_from);
  assert.equal(run3Rec.groups[1].invocations[0].narrowing_basis, "test-file-only");
});

// verifies: B-a5f20cf6, B-7cd683c7, B-b16a6272
test("multi-file group with failing describe/suite container hook attributes file and re-executes whole file", t => {
  const f = fixture(t);
  mkdirSync(join(f.root, "test"), { recursive: true });
  writeFileSync(join(f.root, "test/pass.test.mjs"), "import test from 'node:test';\n// verifies: none -- passing sibling file\ntest('ok', () => {});\n");
  writeFileSync(join(f.root, "test/hook.test.mjs"), "import { describe, it, before } from 'node:test';\n// verifies: none -- failing suite container hook\ndescribe('suite', () => { before(() => { throw Error('hook boom'); }); it('inner', () => {}); });\n");
  configureNode(f.root);
  f.head = commit(f.root);

  const run1 = verify(f).release.composition_evidence.at(-1);
  assert.equal(run1.verdict, "fail");
  commit(f.root);

  const dry = verify(f, ["--rerun-failed", "--dry-run"]);
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.deepEqual(dry.narrowed_preview.groups[0].rerun_invocations[0].node_selected, [{ file: "test/hook.test.mjs", mode: "file" }]);

  writeFileSync(join(f.root, "test/hook.test.mjs"), "import { describe, it, before } from 'node:test';\n// verifies: none -- fixed suite container hook\ndescribe('suite', () => { before(() => {}); it('inner', () => {}); });\n");
  f.head = commit(f.root);
  const run2 = verify(f, ["--rerun-failed"]);
  assert.equal(run2.ok, true, JSON.stringify(run2));
  const ev2 = run2.release.composition_evidence.at(-1);
  assert.equal(ev2.verdict, "pass");
  assert.equal(ev2.narrowed.narrowing_basis, "closed-local-imports");
  assert.deepEqual(ev2.counts, { pass: 2, fail: 0, skip: 0, todo: 0, available: true });
});

// verifies: B-a5f20cf6, B-4a48f0b2
test("destructured, aliased, and re-exported createRequire and destructured getBuiltinModule fail closed in Condition C2", t => {
  const f = fixture(t);
  mkdirSync(join(f.root, "src"), { recursive: true });
  mkdirSync(join(f.root, "group-a"), { recursive: true });
  mkdirSync(join(f.root, "group-b"), { recursive: true });
  writeFileSync(join(f.root, "src/loader.mjs"), "import mod from 'node:module';\nconst { createRequire } = mod;\nexport function load(p) { return createRequire(import.meta.url)(p); }\n");
  writeFileSync(join(f.root, "src/reexp.mjs"), "export { createRequire } from 'node:module';\n");
  writeFileSync(join(f.root, "src/builtin.mjs"), "const { getBuiltinModule } = process;\nexport const getMod = () => getBuiltinModule('node:module');\n");
  writeFileSync(join(f.root, "src/dynmod.mjs"), "export async function load() { return import('node:module'); }\n");
  writeFileSync(join(f.root, "src/namedmod.mjs"), "import { Module, register } from 'node:module';\nexport { Module, register };\n");
  writeFileSync(join(f.root, "src/reqmod.mjs"), "export function load(r) { return require('module'); }\n");
  writeFileSync(join(f.root, "src/procgbm.mjs"), "import { getBuiltinModule as gbm } from 'node:process';\nexport const m = () => gbm('node:module');\n");
  assert.equal(scanModuleSpecifiersForIsolation(f.root, "src/loader.mjs").hasUnisolatedDynamicLoader, true);
  assert.equal(scanModuleSpecifiersForIsolation(f.root, "src/reexp.mjs").hasUnisolatedDynamicLoader, true);
  assert.equal(scanModuleSpecifiersForIsolation(f.root, "src/builtin.mjs").hasUnisolatedDynamicLoader, true);
  assert.equal(scanModuleSpecifiersForIsolation(f.root, "src/dynmod.mjs").hasUnisolatedDynamicLoader, true);
  assert.equal(scanModuleSpecifiersForIsolation(f.root, "src/namedmod.mjs").hasUnisolatedDynamicLoader, true);
  assert.equal(scanModuleSpecifiersForIsolation(f.root, "src/reqmod.mjs").hasUnisolatedDynamicLoader, true);
  assert.equal(scanModuleSpecifiersForIsolation(f.root, "src/procgbm.mjs").hasUnisolatedDynamicLoader, true);

  writeFileSync(join(f.root, "group-a/a.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\nexport const val = 1;\n// verifies: none -- failing file in group-a\ntest('a', () => { throw Error('a'); });\n");
  writeFileSync(join(f.root, "group-b/b.test.mjs"), "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { load } from '../src/loader.mjs';\n// verifies: none -- destructured createRequire consumer in group-b\ntest('b', () => { assert.equal(load('../group-a/a.test.mjs').val, 1); });\n");
  configureNode(f.root, "group-a/**");
  configureNode(f.root, "group-b/**");
  f.head = commit(f.root);
  assert.equal(verify(f).release.composition_evidence.at(-1).verdict, "fail");
  writeFileSync(join(f.root, "group-a/a.test.mjs"), "import test from 'node:test';\nimport 'node:fs';\nexport const val = 2;\n// verifies: none -- fixed file in group-a\ntest('a', () => {});\n");
  f.head = commit(f.root);
  const refused = verify(f, ["--rerun-failed"]);
  assert.equal(refused.code, "test_rerun_stale");
  assert.equal(refused.details.reason, "unprovable_isolation");
});

// verifies: B-a3a1a8a4, B-7cd683c7, B-a5f20cf6
test("closed-set ANTIGRAVITY_* env filter allows --rerun-failed across volatile session tokens while non-ANTIGRAVITY_* env changes refuse (Rule 17)", t => {
  const f = fixture(t);
  const sentinel = join(tmpdir(), `gdd-antigravity-env-${Math.random().toString(36).slice(2)}`);
  t.after(() => rmSync(sentinel, { force: true }));
  mkdirSync(join(f.root, "test"), { recursive: true });
  writeFileSync(join(f.root, "test/env.test.mjs"),
    "import test from 'node:test';\nimport { existsSync, writeFileSync } from 'node:fs';\n"
    + "// verifies: none -- stable env fixture test\ntest('ok', () => {});\n"
    + `// verifies: none -- transient env fixture test\ntest('flake', () => { if (existsSync(${JSON.stringify(sentinel)})) return; writeFileSync(${JSON.stringify(sentinel)}, '1'); throw Error('transient'); });\n`);
  configureNode(f.root);
  f.head = commit(f.root);

  const first = verify(f, [], {
    ANTIGRAVITY_AGENT_ID: "agent-1",
    antigravity_ipc_socket: "/tmp/ipc-1.sock",
    Antigravity_Token: "tok-1",
  });
  assert.equal(first.ok, true, JSON.stringify(first));
  const parentEntry = first.release.composition_evidence.at(-1);
  assert.equal(parentEntry.verdict, "fail");
  const parentRec = storedRecord(join(f.root, `.gdd/test-runs/${parentEntry.full_run.id_or_url}.json`));
  assert.equal(Object.keys(parentRec.inputs.variables).some(k => /^ANTIGRAVITY_/i.test(k)), false);
  commit(f.root);

  // Rule 17 negative controls: non-matching and near-miss env vars MUST refuse environment_changed.
  const sensitiveEnvCases = [
    ["PATH", `${process.env.PATH ?? ""}:/tmp/gdd-extra-bin`],
    ["NODE_ENV_MARKER", "changed"],
    ["GDD_EXTRA_TEST_ENV", "changed"],
    ["TZ", process.env.TZ === "UTC" ? "America/New_York" : "UTC"],
    ["LC_ALL", process.env.LC_ALL === "C" ? "en_US.UTF-8" : "C"],
    ["ANTIGRAVITY", "no-underscore-must-not-match"],
    ["FOO_ANTIGRAVITY_BAR", "non-prefix-must-not-match"],
    ["UNRECOGNIZED_SESSION_TOKEN", "unrecognized-must-not-be-skipped"],
  ];
  for (const [key, val] of sensitiveEnvCases) {
    const refused = verify(f, ["--rerun-failed"], { [key]: val });
    assert.equal(refused.code, "test_rerun_stale", `${key}: ${JSON.stringify(refused)}`);
    assert.equal(refused.details.reason, "environment_changed", `${key}: ${JSON.stringify(refused)}`);
    assert.ok(refused.details.changed_variables.includes(key), `${key}: ${JSON.stringify(refused.details)}`);
  }

  // Positive case: rotating, removing, and adding mixed-case ANTIGRAVITY_* keys succeeds!
  const retried = verify(f, ["--rerun-failed"], {
    ANTIGRAVITY_AGENT_ID: "agent-2",
    antigravity_ipc_socket: undefined,
    Antigravity_Token: "tok-2",
    ANTIGRAVITY_NEW_KEY: "added",
    antigravity_lower_added: "added-win-style",
  });
  assert.equal(retried.ok, true, JSON.stringify(retried));
  const entry = retried.release.composition_evidence.at(-1);
  assert.equal(entry.verdict, "pass");
  assert.equal(entry.narrowed.narrowing_basis, "unchanged-inputs");
  assert.deepEqual(entry.counts, { pass: 2, fail: 0, skip: 0, todo: 0, available: true });
});
