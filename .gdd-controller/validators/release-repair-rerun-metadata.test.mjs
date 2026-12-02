// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fingerprint } from "../lib/core.mjs";
import { isMetadataPath, isRerunExemptMetadataPath } from "../lib/metadata-paths.mjs";
import { isMetadataPath as reexportedIsMetadataPath } from "../scripts/classify-metadata-change.mjs";
import { isPackedFile, unpackRecord } from "../lib/run-pack.mjs";
import { classifyNodeRerunInputs, isSafeMetadataRerunDelta, testInputSnapshot, unaffectedInvocation } from "../lib/test-reruns.mjs";
import { authenticateCompositionChain, nativeRuntimeReport } from "../lib/testruns.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("..", import.meta.url));
const reporter = process.platform === "win32"
  ? new URL("../lib/node-test-reporter.mjs", import.meta.url).href
  : fileURLToPath(new URL("../lib/node-test-reporter.mjs", import.meta.url));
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

function writeRel(root, relPath, text) {
  mkdirSync(dirname(join(root, relPath)), { recursive: true });
  writeFileSync(join(root, relPath), text);
}

function commit(root, message = "fixture commit") {
  git(root, "add", "-A");
  if (git(root, "status", "--short") !== "") git(root, "commit", "-qm", message);
  return git(root, "rev-parse", "HEAD");
}

function configureNode(root, pattern = "test/**", command = `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`, results = "node") {
  const res = gdd(root, ["test", "configure", "--pattern", pattern, "--command", command, "--results", results, "--approved-by", "tester"]);
  assert.equal(res.ok, true, JSON.stringify(res));
}

function releaseFixture(t, count = 1) {
  const root = fixtureDir("gdd-rerun-meta-rel-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(gdd(root, ["init"]).ok, true);
  git(root, "init", "-q", "--initial-branch=main");
  git(root, "config", "user.name", "Fixture");
  git(root, "config", "user.email", "fixture@example.invalid");
  if (process.platform === "win32") git(root, "config", "core.symlinks", "false");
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
    members.push({ goal, behavior: b.behavior_id });
  }
  const rel = gdd(root, ["release", "create", "--name", "Rerun metadata fixture", ...members.flatMap(m => ["--goal", m.goal])]).release_id;
  for (const { goal } of members) preTargetedCloseFixture(root, ["next", "--goal", goal]);
  const releasePath = join(root, `.gdd/releases/${rel}.json`);
  const release = JSON.parse(readFileSync(releasePath, "utf8"));
  release.landed_at = release.created_at;
  writeFileSync(releasePath, JSON.stringify(release, null, 2) + "\n");
  const head = commit(root, "seed release");
  return { root, members, rel, head };
}

function repoFixture(t) {
  const root = fixtureDir("gdd-rerun-meta-all-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(gdd(root, ["init"]).ok, true);
  git(root, "init", "-q", "--initial-branch=main");
  git(root, "config", "user.name", "Fixture");
  git(root, "config", "user.email", "fixture@example.invalid");
  if (process.platform === "win32") git(root, "config", "core.symlinks", "false");
  commit(root, "init");
  return root;
}

function verify(f, flags = [], extraEnv = {}) {
  return gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "Full suite observed", ...flags], extraEnv);
}

function writeCatalogMetadataBatch(root, tag = "1") {
  writeRel(root, `.gdd/behaviors/B-aa00000${tag}.json`, JSON.stringify({ id: `B-aa00000${tag}`, statement: `Rule ${tag}` }) + "\n");
  writeRel(root, ".gdd/behaviors/verifications.jsonl", JSON.stringify({ behavior_id: `B-aa00000${tag}`, tag }) + "\n");
  writeRel(root, `.gdd/outcomes/O-bb00000${tag}.json`, JSON.stringify({ id: `O-bb00000${tag}`, statement: `Outcome ${tag}` }) + "\n");
  writeRel(root, `.gdd/releases/REL-2026-11-meta-${tag}.json`, JSON.stringify({ id: `REL-2026-11-meta-${tag}` }) + "\n");
  writeRel(root, `.gdd/areas/AREA-meta-${tag}.json`, JSON.stringify({ id: `AREA-meta-${tag}` }) + "\n");
  writeRel(root, `.gdd/plans/2026-11-meta-${tag}.md`, `# Plan ${tag}\n`);
}

// verifies: B-149ac50f, B-7cd683c7, B-a5f20cf6, B-fb64c266, B-8d4fc5be
test("isMetadataPath and isRerunExemptMetadataPath enforce closed-set controller metadata paths (Rule 17)", () => {
  assert.equal(reexportedIsMetadataPath, isMetadataPath);

  const sharedMetadata = [
    ".gdd/areas/AREA-lifecycle.json",
    ".gdd/behaviors/B-0123abcd.json",
    ".gdd/close-attempts/20261129T120000123Z-0123abcd.json",
    ".gdd/goals/GOAL-2026-11-sample/events.jsonl",
    ".gdd/goals/GOAL-2026-11-sample/goal.json",
    ".gdd/goals/GOAL-2026-11-sample/goal.md",
    ".gdd/goals/GOAL-2026-11-sample/graph.json",
    ".gdd/goals/GOAL-2026-11-sample/autonomy-report.md",
    ".gdd/ideas/IDEA-2026-11-sample/events.jsonl",
    ".gdd/ideas/IDEA-2026-11-sample/idea.json",
    ".gdd/ideas/IDEA-2026-11-sample/idea.md",
    ".gdd/outcomes/O-deadbeef.json",
    ".gdd/plans/2026-11-sample.md",
    ".gdd/releases/REL-2026-11-sample.json",
    ".gdd/sessions/SESSION-0123456789abcdef01234567/session.json",
    ".gdd/sessions/events.jsonl",
    ".gdd/test-runs/RUN-20261129T120000Z-0123abcd.json",
    `.gdd/usage/goal/GOAL-2026-11-sample/${"a".repeat(64)}.json`,
  ];
  for (const path of sharedMetadata) {
    assert.equal(isMetadataPath(path), true, path);
    assert.equal(isRerunExemptMetadataPath(path), true, path);
  }

  // verifications.jsonl is rerun-exempt but deliberately excluded from classify-metadata-change.mjs
  assert.equal(isMetadataPath(".gdd/behaviors/verifications.jsonl"), false);
  assert.equal(isRerunExemptMetadataPath(".gdd/behaviors/verifications.jsonl"), true);

  // Rule 17 negative controls: config, notes, source marker, nested prefixes, and code/test/unrecognized paths
  const refused = [
    ".gdd/tests.json",
    ".gdd/test-paths.json",
    ".gdd/test-inputs.json",
    ".gdd/models.json",
    ".gdd/envelope.json",
    ".gdd/certification.json",
    ".gdd/behaviors/notes.json",
    ".gdd-source.json",
    "x/.gdd/behaviors/B-0123abcd.json",
    "./.gdd/behaviors/B-0123abcd.json",
    ".gdd/behaviors/B-nothex!.json",
    ".gdd/unknown/file.json",
    "src/app.mjs",
    "test/suite.test.mjs",
    "",
    "null",
  ];
  for (const path of refused) {
    assert.equal(isMetadataPath(path), false, path);
    assert.equal(isRerunExemptMetadataPath(path), false, path);
  }
});

// verifies: B-7cd683c7, B-a5f20cf6, B-fb64c266
test("isSafeMetadataRerunDelta and classifyNodeRerunInputs check directory prefixes, leaf symlinks, deletions, and allowTestFileOnly", t => {
  const root = repoFixture(t);
  writeCatalogMetadataBatch(root, "1");
  writeRel(root, "test/a.test.mjs", "import test from 'node:test';\ntest('a', () => {});\n");

  // Regular metadata files pass
  assert.equal(isSafeMetadataRerunDelta(root, ".gdd/behaviors/B-aa000001.json"), true);
  assert.equal(isSafeMetadataRerunDelta(root, ".gdd/behaviors/verifications.jsonl"), true);

  // Clean deletions (leaf absent, or intermediate dir + leaf absent) pass
  assert.equal(isSafeMetadataRerunDelta(root, ".gdd/behaviors/B-ffffffff.json"), true);
  assert.equal(isSafeMetadataRerunDelta(root, ".gdd/close-attempts/20261129T120000123Z-0123abcd.json"), true);

  // Excluded config/source paths fail even if regular files
  writeRel(root, ".gdd/models.json", "{}\n");
  assert.equal(isSafeMetadataRerunDelta(root, ".gdd/models.json"), false);
  assert.equal(isSafeMetadataRerunDelta(root, ".gdd/behaviors/notes.json"), false);

  // Leaf is a directory instead of a file -> fail
  mkdirSync(join(root, ".gdd/behaviors/B-dddddddd.json"), { recursive: true });
  assert.equal(isSafeMetadataRerunDelta(root, ".gdd/behaviors/B-dddddddd.json"), false);

  // Intermediate prefix is a regular file instead of a directory -> fail
  writeRel(root, ".gdd/plans/2026-11-notdir.md", "file");
  assert.equal(isSafeMetadataRerunDelta(root, ".gdd/plans/2026-11-notdir.md/sub"), false);

  // Leaf symlink -> fail
  const symlinkTarget = join(root, "target.json");
  writeFileSync(symlinkTarget, "{}\n");
  if (process.platform !== "win32") {
    symlinkSync(symlinkTarget, join(root, ".gdd/behaviors/B-eeeeeeee.json"));
    assert.equal(isSafeMetadataRerunDelta(root, ".gdd/behaviors/B-eeeeeeee.json"), false);

    // Intermediate directory symlink (.gdd/outcomes -> real dir) -> fail
    const realOutcomes = join(root, "real-outcomes");
    mkdirSync(realOutcomes, { recursive: true });
    writeFileSync(join(realOutcomes, "O-cccccccc.json"), "{}\n");
    rmSync(join(root, ".gdd/outcomes"), { recursive: true, force: true });
    symlinkSync(realOutcomes, join(root, ".gdd/outcomes"));
    assert.equal(isSafeMetadataRerunDelta(root, ".gdd/outcomes/O-cccccccc.json"), false);
  }

  // classifyNodeRerunInputs: allowTestFileOnly === false must NOT exempt metadata
  const prevInputs = { environment: "env1", files: { "test/a.test.mjs": "h1", ".gdd/behaviors/B-aa000001.json": "m1" } };
  const currInputs = { environment: "env1", files: { "test/a.test.mjs": "h1", ".gdd/behaviors/B-aa000001.json": "m2" } };
  const previous = { id: "RUN-20261129T120000Z-0123abcd", dirty: false, inputs: prevInputs };

  const strict = classifyNodeRerunInputs(root, {
    previous,
    inputs: currInputs,
    allTestFiles: ["test/a.test.mjs"],
    failingFiles: new Set(["test/a.test.mjs"]),
    allowTestFileOnly: false,
  });
  assert.equal(strict.ok, false);
  assert.equal(strict.reason, "inputs_changed");
  assert.deepEqual(strict.non_test_inputs, [".gdd/behaviors/B-aa000001.json"]);

  // allowTestFileOnly === true exempts verified metadata and surfaces in-memory metadata_exempted
  const exempt = classifyNodeRerunInputs(root, {
    previous,
    inputs: currInputs,
    allTestFiles: ["test/a.test.mjs"],
    failingFiles: new Set(["test/a.test.mjs"]),
    allowTestFileOnly: true,
  });
  assert.equal(exempt.ok, true);
  assert.equal(exempt.narrowing_basis, "unchanged-inputs");
  assert.deepEqual(exempt.delta, []);
  assert.deepEqual(exempt.metadata_exempted, [".gdd/behaviors/B-aa000001.json"]);
});

// verifies: B-7cd683c7, B-a5f20cf6, B-b16a6272, B-8d4fc5be
test("release verify --rerun-failed narrows across B-*, verifications.jsonl, O-*, REL-*, AREA-*, plans/*.md for unchanged-inputs, closed-local-imports, test-file-only, multi-hop and reused_from", t => {
  const f = releaseFixture(t);
  const sentinel = join(tmpdir(), `gdd-meta-flake-${Math.random().toString(36).slice(2)}`);
  const marker = join(tmpdir(), `gdd-meta-ran-${Math.random().toString(36).slice(2)}`);
  t.after(() => { rmSync(sentinel, { force: true }); rmSync(marker, { force: true }); });

  writeRel(f.root, "group-a/a.test.mjs",
    "import test from 'node:test';\nimport { appendFileSync } from 'node:fs';\n"
    + `// verifies: none -- group-a stable fixture test case\ntest('a-ok', () => { appendFileSync(${JSON.stringify(marker)}, 'a\\n'); });\n`);
  writeRel(f.root, "group-b/b.test.mjs",
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { existsSync, appendFileSync, writeFileSync } from 'node:fs';\n"
    + `// verifies: none -- group-b stable fixture test case\ntest('b-ok', () => { appendFileSync(${JSON.stringify(marker)}, 'b-ok\\n'); });\n`
    + `// verifies: none -- group-b flaky fixture test case\ntest('b-flake', () => { appendFileSync(${JSON.stringify(marker)}, 'b-flake\\n'); if (existsSync(${JSON.stringify(sentinel)})) return; writeFileSync(${JSON.stringify(sentinel)}, '1'); assert.fail('transient'); });\n`);
  configureNode(f.root, "group-a/**");
  configureNode(f.root, "group-b/**");
  f.head = commit(f.root, "add groups");

  // Run 1 fails in group-b
  const run1 = verify(f);
  assert.equal(run1.ok, true, JSON.stringify(run1));
  const ev1 = run1.release.composition_evidence.at(-1);
  assert.equal(ev1.verdict, "fail");
  commit(f.root, "after run1");

  // Hop 1: update all 6 catalog/journal metadata families with zero test edits -> unchanged-inputs
  writeCatalogMetadataBatch(f.root, "1");
  f.head = commit(f.root, "metadata updates 1");
  const dryUnchanged = verify(f, ["--rerun-failed", "--dry-run"]);
  assert.equal(dryUnchanged.ok, true, JSON.stringify(dryUnchanged));
  assert.equal(dryUnchanged.narrowed_preview.narrowing_basis, "unchanged-inputs");
  assert.equal(dryUnchanged.narrowed_preview.groups[0].reused_invocations.length, 1);
  assert.equal(dryUnchanged.narrowed_preview.groups[1].rerun_invocations[0].narrowing_basis, "unchanged-inputs");

  // Force run2 to fail first, then succeed on hop 2 (multi-hop rerun_of + reused_from chain)
  rmSync(sentinel, { force: true });
  rmSync(marker, { force: true });
  const run2 = verify(f, ["--rerun-failed"]);
  assert.equal(run2.ok, true, JSON.stringify(run2));
  const ev2 = run2.release.composition_evidence.at(-1);
  assert.equal(ev2.verdict, "fail");
  assert.equal(ev2.narrowed.narrowing_basis, "unchanged-inputs");
  assert.deepEqual(ev2.narrowed.reran, ["b-flake"]);
  assert.deepEqual(ev2.narrowed.carried_forward, { pass: 2, fail: 0, skip: 0, todo: 0 });
  assert.deepEqual(readFileSync(marker, "utf8").trim().split("\n"), ["b-flake"]);
  const run2Rec = storedRecord(join(f.root, `.gdd/test-runs/${ev2.full_run.id_or_url}.json`));
  assert.equal(Object.hasOwn(run2Rec, "metadata_exempted"), false);
  assert.equal(Object.hasOwn(ev2.narrowed, "metadata_exempted"), false);
  assert.ok(run2Rec.groups[0].invocations[0].reused_from);
  assert.ok(run2Rec.groups[1].invocations[0].rerun_of);
  commit(f.root, "after run2");

  // Hop 2: edit failing test in group-b + more metadata updates -> test-file-only (group-a imports node:fs!)
  writeCatalogMetadataBatch(f.root, "2");
  writeRel(f.root, "group-b/b.test.mjs",
    "import test from 'node:test';\nimport { appendFileSync } from 'node:fs';\n"
    + `// verifies: none -- group-b stable fixture test case\ntest('b-ok', () => { appendFileSync(${JSON.stringify(marker)}, 'b-ok\\n'); });\n`
    + `// verifies: none -- group-b fixed fixture test case\ntest('b-flake', () => { appendFileSync(${JSON.stringify(marker)}, 'b-flake\\n'); });\n`);
  f.head = commit(f.root, "fix group-b and metadata 2");

  rmSync(marker, { force: true });
  const run3 = verify(f, ["--rerun-failed"]);
  assert.equal(run3.ok, true, JSON.stringify(run3));
  const ev3 = run3.release.composition_evidence.at(-1);
  assert.equal(ev3.verdict, "pass");
  assert.equal(ev3.narrowed.narrowing_basis, "test-file-only");
  assert.deepEqual(ev3.counts, { pass: 3, fail: 0, skip: 0, todo: 0, available: true });
  assert.deepEqual(readFileSync(marker, "utf8").trim().split("\n"), ["b-ok", "b-flake"]);
  const run3Rec = storedRecord(join(f.root, `.gdd/test-runs/${ev3.full_run.id_or_url}.json`));
  assert.equal(run3Rec.groups[0].invocations[0].reused_from.run_id, ev2.full_run.id_or_url);
  assert.equal(run3Rec.groups[1].invocations[0].rerun_of.run_id, ev2.full_run.id_or_url);
  assert.equal(gdd(f.root, ["release", "ready", "--release", f.rel]).ok, true);

  // Same-head auto-reuse authenticates the multi-hop + reused_from chain across metadata changes
  const reuseEnv = { ...process.env };
  delete reuseEnv.NODE_TEST_CONTEXT;
  const reuseCheck = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { discoverReusableSameHeadRun } from ${JSON.stringify(new URL("../lib/testruns.mjs", import.meta.url).href)}; console.log(JSON.stringify(discoverReusableSameHeadRun({ workspace: ${JSON.stringify(f.root)}, processRoot: ${JSON.stringify(processRoot)} }, ${JSON.stringify(f.head)})));`,
    ],
    { encoding: "utf8", env: reuseEnv },
  );
  assert.equal(reuseCheck.status, 0, reuseCheck.stderr);
  const dryReuse = JSON.parse(reuseCheck.stdout);
  assert.equal(dryReuse.eligible, true, JSON.stringify(dryReuse));
  assert.equal(dryReuse.record.id, ev3.full_run.id_or_url);
});

// verifies: B-7cd683c7, B-a5f20cf6
test("release verify --rerun-failed closed-local-imports narrows across catalog metadata updates", t => {
  const f = releaseFixture(t);
  writeRel(f.root, "src/helper.mjs", "export const ok = true;\n");
  writeRel(f.root, "test/pass.test.mjs", "import test from 'node:test';\nimport { ok } from '../src/helper.mjs';\nimport assert from 'node:assert/strict';\n// verifies: none -- passing closed-local test case\ntest('pass', () => { assert.equal(ok, true); });\n");
  writeRel(f.root, "test/fail.test.mjs", "import test from 'node:test';\n// verifies: none -- failing closed-local test case\ntest('bad', () => { throw Error('fail'); });\n");
  configureNode(f.root);
  f.head = commit(f.root, "add closed local tests");

  const run1 = verify(f);
  assert.equal(run1.release.composition_evidence.at(-1).verdict, "fail");
  commit(f.root, "after run1");

  writeCatalogMetadataBatch(f.root, "1");
  writeRel(f.root, "test/fail.test.mjs", "import test from 'node:test';\n// verifies: none -- fixed closed-local test case\ntest('bad', () => {});\n");
  f.head = commit(f.root, "fix fail test and metadata");

  const run2 = verify(f, ["--rerun-failed"]);
  assert.equal(run2.ok, true, JSON.stringify(run2));
  const ev2 = run2.release.composition_evidence.at(-1);
  assert.equal(ev2.verdict, "pass");
  assert.equal(ev2.narrowed.narrowing_basis, "closed-local-imports");
  assert.deepEqual(ev2.counts, { pass: 2, fail: 0, skip: 0, todo: 0, available: true });
});

// verifies: B-fb64c266, B-a5f20cf6
test("gdd test all --rerun-failed narrows across metadata updates for unchanged-inputs, closed-local-imports, test-file-only, and pure reused_from chains", t => {
  const root = repoFixture(t);
  const marker = join(tmpdir(), `gdd-testall-meta-${Math.random().toString(36).slice(2)}`);
  t.after(() => rmSync(marker, { force: true }));

  writeRel(root, "group-a/a.test.mjs",
    "import test from 'node:test';\nimport { appendFileSync } from 'node:fs';\n"
    + `// verifies: none -- test all group-a stable fixture\ntest('a-ok', () => { appendFileSync(${JSON.stringify(marker)}, 'a\\n'); });\n`);
  writeRel(root, "group-b/b.test.mjs",
    "import test from 'node:test';\nimport { appendFileSync } from 'node:fs';\n"
    + `// verifies: none -- test all group-b failing fixture\ntest('b-fail', () => { appendFileSync(${JSON.stringify(marker)}, 'b\\n'); throw Error('boom'); });\n`);
  configureNode(root, "group-a/**");
  configureNode(root, "group-b/**");
  commit(root, "seed test all suite");

  // Run 1: full test all fails in group-b
  const run1 = gdd(root, ["test", "all"]);
  assert.equal(run1.ok, true, JSON.stringify(run1));
  assert.equal(run1.passed, false);

  // Edit group-b + metadata -> test-file-only with dry-run narrowed_preview
  writeCatalogMetadataBatch(root, "1");
  writeRel(root, "group-b/b.test.mjs",
    "import test from 'node:test';\nimport { appendFileSync } from 'node:fs';\n"
    + `// verifies: none -- test all group-b fixed fixture\ntest('b-fail', () => { appendFileSync(${JSON.stringify(marker)}, 'b\\n'); });\n`);
  commit(root, "fix group-b and update metadata");

  const dry = gdd(root, ["test", "all", "--rerun-failed", "--dry-run"]);
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(dry.narrowed_preview.parent_run, run1.id);
  assert.equal(dry.narrowed_preview.narrowing_basis, "test-file-only");
  assert.equal(dry.narrowed_preview.groups[0].reused_invocations.length, 1);
  assert.equal(dry.narrowed_preview.groups[1].rerun_invocations[0].narrowing_basis, "test-file-only");

  rmSync(marker, { force: true });
  const run2 = gdd(root, ["test", "all", "--rerun-failed"]);
  assert.equal(run2.ok, true, JSON.stringify(run2));
  assert.equal(run2.passed, true);
  assert.deepEqual(readFileSync(marker, "utf8").trim().split("\n"), ["b"]);
  const run2Rec = storedRecord(join(root, run2.path));
  assert.ok(run2Rec.groups[0].invocations[0].reused_from);
  assert.equal(run2Rec.groups[1].invocations[0].narrowing_basis, "test-file-only");
  assert.equal(run2Rec.groups[1].invocations[0].rerun_of.run_id, run1.id);
  assert.deepEqual(run2Rec.groups[1].invocations[0].node_selected, [{ file: "group-b/b.test.mjs", mode: "file" }]);
  assert.equal(run2Rec.groups[1].invocations[0].node_fresh.complete, true);

  // Subsequent test all --rerun-failed after another metadata update: pure reused_from across both groups!
  writeCatalogMetadataBatch(root, "2");
  commit(root, "more metadata only");
  rmSync(marker, { force: true });
  const run3 = gdd(root, ["test", "all", "--rerun-failed"]);
  assert.equal(run3.ok, true, JSON.stringify(run3));
  assert.equal(run3.passed, true);
  assert.equal(run3.groups[0].invocations[0].reused_from.run_id, run2.id);
  assert.equal(run3.groups[1].invocations[0].reused_from.run_id, run2.id);

  // closed-local-imports path on test all --rerun-failed
  const rootClosed = repoFixture(t);
  writeRel(rootClosed, "test/ok.test.mjs", "import test from 'node:test';\n// verifies: none -- ok closed fixture test case\ntest('ok', () => {});\n");
  writeRel(rootClosed, "test/bad.test.mjs", "import test from 'node:test';\n// verifies: none -- bad closed fixture test case\ntest('bad', () => { throw Error('x'); });\n");
  configureNode(rootClosed);
  commit(rootClosed, "seed closed");
  assert.equal(gdd(rootClosed, ["test", "all"]).passed, false);
  writeCatalogMetadataBatch(rootClosed, "3");
  writeRel(rootClosed, "test/bad.test.mjs", "import test from 'node:test';\n// verifies: none -- fixed closed fixture test case\ntest('bad', () => {});\n");
  commit(rootClosed, "fix bad + metadata");
  const closedRerun = gdd(rootClosed, ["test", "all", "--rerun-failed"]);
  assert.equal(closedRerun.ok, true, JSON.stringify(closedRerun));
  assert.equal(closedRerun.passed, true);
  assert.equal(closedRerun.groups[0].invocations[0].narrowing_basis, "closed-local-imports");
});

// verifies: B-7cd683c7, B-a5f20cf6, B-fb64c266, B-8d4fc5be
test("authenticateCompositionChain filters metadata per-group: node reused_from succeeds while vitest reused_from fails closed", t => {
  const root = repoFixture(t);
  writeRel(root, "node-tests/a.test.mjs", "import test from 'node:test';\n// verifies: none -- node group\ntest('ok', () => {});\n");
  writeRel(root, "vitest-tests/v.test.mjs", "// verifies: none -- vitest group\nexport const v = true;\n");
  writeRel(root, ".gdd/behaviors/B-01234567.json", JSON.stringify({ id: "B-01234567", statement: "v1" }) + "\n");
  const c1 = commit(root, "v1");
  const isBookkeeping = p => p === ".gdd/context.json" || p.startsWith(".gdd/test-runs/");
  const snap1 = testInputSnapshot(root, isBookkeeping);

  writeRel(root, ".gdd/behaviors/B-01234567.json", JSON.stringify({ id: "B-01234567", statement: "v2" }) + "\n");
  const c2 = commit(root, "metadata only v2");
  const snap2 = testInputSnapshot(root, isBookkeeping);

  const pId = `RUN-20261129T120000Z-${c1.slice(0, 8)}`;
  const cId = `RUN-20261129T120005Z-${c2.slice(0, 8)}`;
  const nodeCounts = { leaves: 1, containers: 0, outcomes: { pass: 1, fail: 0, skip: 0, todo: 0 }, attribution: { bound: 0, unavailable: 1, ambiguous: 0, invalid: 0 } };
  const makeNodeInst = (invId) => ({
    instance_id: `${invId}:1`,
    ordinal: 1,
    title: "ok",
    outcome: "pass",
    kind: "test",
    parent_id: null,
    context: [],
    native_id: null,
    diagnostic: null,
    location: { file: "node-tests/a.test.mjs", line: 2, column: 1 },
    binding: { status: "unavailable", reason: "unannotated", candidates: [], source: null },
  });
  const leafBase = { cwd: root, cli: "/fixture/vitest.mjs", args: ["run"] };
  const leafId = fingerprint(leafBase);
  const vIdentity = { leaf: leafId, file: "vitest-tests/v.test.mjs", project: "default", name: "v" };
  const vObs = {
    plan: [{ id: leafId, ...leafBase }],
    file_inventory_complete: true,
    full_files: [{ leaf: leafId, file: "vitest-tests/v.test.mjs", project: "default" }],
    complete: true,
    tests: [{ id: fingerprint(vIdentity), ...vIdentity, outcome: "pass", isolated: true }],
  };
  const vPt = nativeRuntimeReport(vObs).points[0];
  const vInst = (invId) => ({
    instance_id: `${invId}:1`,
    ordinal: 1,
    title: vPt.title,
    outcome: vPt.outcome,
    kind: "test",
    parent_id: null,
    context: vPt.context,
    native_id: vPt.result_id,
    diagnostic: null,
    location: vPt.location,
    binding: { status: "unavailable", reason: "unannotated", candidates: [], source: null },
  });

  const parent = {
    schema_version: "2.0",
    id: pId,
    kind: "all",
    commit: c1,
    dirty: false,
    started_at: "2026-11-29T12:00:00.000Z",
    duration_ms: 5,
    unconfigured: [],
    static_annotation_coverage: { declarations: 0, annotated: 0, unannotated: 0, explicit_none: 0, diagnostics: [] },
    inputs: snap1,
    selected_tests: 2,
    total_tests: 2,
    total_from_run: null,
    groups: [
      {
        pattern: "node-tests/**",
        command: "node --test {files}",
        results: "node",
        completion: "complete",
        verdict: "pass",
        invocations: [{
          invocation_id: `${pId}:inv-1`,
          files: ["node-tests/a.test.mjs"],
          command: "node --test node-tests/a.test.mjs",
          scope_fingerprint: fingerprint({ pattern: "node-tests/**", command: "node --test {files}", results: "node", files: ["node-tests/a.test.mjs"], names: ".*" }),
          exit_code: 0,
          signal: null,
          completion: "complete",
          report_validity: "valid",
          reasons: [],
          verdict: "pass",
          instances: [makeNodeInst(`${pId}:inv-1`)],
          runtime_counts: nodeCounts,
        }],
      },
      {
        pattern: "vitest-tests/**",
        command: "npm test",
        results: "vitest",
        completion: "complete",
        verdict: "pass",
        invocations: [{
          invocation_id: `${pId}:inv-2`,
          files: ["vitest-tests/v.test.mjs"],
          command: "npm test",
          scope_fingerprint: fingerprint({ pattern: "vitest-tests/**", command: "npm test", results: "exit", files: ["vitest-tests/v.test.mjs"], names: ".*" }),
          exit_code: 0,
          signal: null,
          completion: "complete",
          report_validity: "valid",
          reasons: [],
          verdict: "pass",
          instances: [vInst(`${pId}:inv-2`)],
          runtime_counts: nodeCounts,
          native_observation: vObs,
        }],
      },
    ],
  };

  const child = {
    ...parent,
    id: cId,
    commit: c2,
    started_at: "2026-11-29T12:00:05.000Z",
    inputs: snap2,
    groups: [
      {
        ...parent.groups[0],
        invocations: [{
          ...parent.groups[0].invocations[0],
          invocation_id: `${cId}:inv-1`,
          instances: [makeNodeInst(`${cId}:inv-1`)],
          reused_from: { run_id: pId, invocation_id: `${pId}:inv-1` },
        }],
      },
      {
        ...parent.groups[1],
        invocations: [{
          ...parent.groups[1].invocations[0],
          invocation_id: `${cId}:inv-2`,
          instances: [vInst(`${cId}:inv-2`)],
          reused_from: { run_id: pId, invocation_id: `${pId}:inv-2` },
        }],
      },
    ],
  };

  mkdirSync(join(root, ".gdd/test-runs"), { recursive: true });
  writeFileSync(join(root, `.gdd/test-runs/${pId}.json`), JSON.stringify(parent));
  writeFileSync(join(root, `.gdd/test-runs/${cId}.json`), JSON.stringify(child));

  // Mixed node + vitest: vitest group must fail closed with full_run_unreadable
  assert.throws(
    () => authenticateCompositionChain({ workspace: root, processRoot }, child),
    err => err.code === "full_run_unreadable" && /inv-2/.test(err.message),
  );

  // Pure node group with reused_from across metadata change authenticates cleanly
  const nodeOnlyParent = { ...parent, selected_tests: 1, total_tests: 1, groups: [parent.groups[0]] };
  const nodeOnlyChild = { ...child, selected_tests: 1, total_tests: 1, groups: [child.groups[0]] };
  writeFileSync(join(root, `.gdd/test-runs/${pId}.json`), JSON.stringify(nodeOnlyParent));
  writeFileSync(join(root, `.gdd/test-runs/${cId}.json`), JSON.stringify(nodeOnlyChild));
  authenticateCompositionChain({ workspace: root, processRoot }, nodeOnlyChild);

  // Symlink metadata delta in a results: node chain (both reused_from and rerun_of) fails closed with full_run_unreadable
  if (process.platform !== "win32") {
    writeRel(root, "src/target.json", "{}\n");
    symlinkSync("../../src/target.json", join(root, ".gdd/behaviors/B-55555555.json"));
    const cSym = commit(root, "add symlink metadata");
    const snapSym = testInputSnapshot(root, isBookkeeping);
    const symChildId = `RUN-20261129T120010Z-${cSym.slice(0, 8)}`;
    const symReusedChild = {
      ...nodeOnlyParent,
      id: symChildId,
      commit: cSym,
      started_at: "2026-11-29T12:00:10.000Z",
      inputs: snapSym,
      groups: [{
        ...nodeOnlyParent.groups[0],
        invocations: [{
          ...nodeOnlyParent.groups[0].invocations[0],
          invocation_id: `${symChildId}:inv-1`,
          instances: [makeNodeInst(`${symChildId}:inv-1`)],
          reused_from: { run_id: pId, invocation_id: `${pId}:inv-1` },
        }],
      }],
    };
    writeFileSync(join(root, `.gdd/test-runs/${symChildId}.json`), JSON.stringify(symReusedChild));
    assert.throws(
      () => authenticateCompositionChain({ workspace: root, processRoot }, symReusedChild),
      err => err.code === "full_run_unreadable",
    );

    const symRerunChild = {
      ...nodeOnlyParent,
      id: symChildId,
      commit: cSym,
      started_at: "2026-11-29T12:00:10.000Z",
      inputs: snapSym,
      groups: [{
        ...nodeOnlyParent.groups[0],
        invocations: [{
          ...nodeOnlyParent.groups[0].invocations[0],
          invocation_id: `${symChildId}:inv-1`,
          instances: [makeNodeInst(`${symChildId}:inv-1`)],
          rerun_of: { run_id: pId, invocation_id: `${pId}:inv-1` },
          narrowing_basis: "unchanged-inputs",
          node_selected: [{ file: "node-tests/a.test.mjs", mode: "file" }],
          node_fresh: {
            complete: true,
            files: [{
              file: "node-tests/a.test.mjs",
              mode: "file",
              exit_code: 0,
              signal: null,
              completion: "complete",
              report_validity: "valid",
              outcomes: { pass: 1, fail: 0, skip: 0, todo: 0 },
              executed_names: ["ok"],
            }],
          },
        }],
      }],
    };
    writeFileSync(join(root, `.gdd/test-runs/${symChildId}.json`), JSON.stringify(symRerunChild));
    assert.throws(
      () => authenticateCompositionChain({ workspace: root, processRoot }, symRerunChild),
      err => err.code === "full_run_unreadable",
    );
  }
});

// verifies: B-7cd683c7, B-a5f20cf6, B-fb64c266, B-4a48f0b2
test("negative controls: excluded config/source files, leaf and intermediate symlinks, and goal-level test run --rerun-failed remain strictly unexempted", t => {
  const excludedPaths = [
    [".gdd/tests.json", (root) => {
      const p = join(root, ".gdd/tests.json");
      const cfg = JSON.parse(readFileSync(p, "utf8"));
      cfg.entries[0].extra = undefined;
      writeFileSync(p, JSON.stringify({ ...cfg, comment: "touched" }, null, 2) + "\n");
    }],
    [".gdd/test-paths.json", (root) => writeRel(root, ".gdd/test-paths.json", JSON.stringify({ schema_version: "1.0", patterns: ["custom/**/*.test.mjs"] }) + "\n")],
    [".gdd/test-inputs.json", (root) => writeRel(root, ".gdd/test-inputs.json", JSON.stringify({ schema_version: "1.0", patterns: ["tmp-cache/**"] }) + "\n")],
    [".gdd/models.json", (root) => writeRel(root, ".gdd/models.json", JSON.stringify({ schema_version: "1.0", roles: { coder: [] } }) + "\n")],
    [".gdd/envelope.json", (root) => writeRel(root, ".gdd/envelope.json", JSON.stringify({ schema_version: "1.0", entries: [{ id: "ENV-edited", area: "platform", statement: "edited" }] }) + "\n")],
    [".gdd/certification.json", (root) => writeRel(root, ".gdd/certification.json", JSON.stringify({ schema_version: "1.0", edited: true }) + "\n")],
    [".gdd/behaviors/notes.json", (root) => writeRel(root, ".gdd/behaviors/notes.json", JSON.stringify({ edited: true }) + "\n")],
    [".gdd-source.json", (root) => writeRel(root, ".gdd-source.json", JSON.stringify({ edited: true }) + "\n")],
    ["src/app.mjs", (root) => writeRel(root, "src/app.mjs", "// governs: none\nexport const x = 2;\n")],
  ];

  // 1. Test excluded config/source files against release verify --rerun-failed AND gdd test all --rerun-failed
  for (const [relPath, mutate] of excludedPaths) {
    const f = releaseFixture(t);
    writeRel(f.root, ".gdd/test-paths.json", JSON.stringify({ schema_version: "1.0", patterns: [] }) + "\n");
    writeRel(f.root, ".gdd/test-inputs.json", JSON.stringify({ schema_version: "1.0", patterns: [] }) + "\n");
    writeRel(f.root, ".gdd/models.json", JSON.stringify({ schema_version: "1.0" }) + "\n");
    writeRel(f.root, ".gdd/envelope.json", JSON.stringify({ schema_version: "1.0" }) + "\n");
    writeRel(f.root, ".gdd/certification.json", JSON.stringify({ schema_version: "1.0" }) + "\n");
    writeRel(f.root, ".gdd/behaviors/notes.json", "{}\n");
    writeRel(f.root, ".gdd-source.json", "{}\n");
    writeRel(f.root, "src/app.mjs", "// governs: none\nexport const x = 1;\n");
    writeRel(f.root, "test/fail.test.mjs", "import test from 'node:test';\n// verifies: none -- negative control fixture\ntest('fail', () => { throw Error('x'); });\n");
    configureNode(f.root);
    f.head = commit(f.root, `seed ${relPath}`);

    assert.equal(verify(f).release.composition_evidence.at(-1).verdict, "fail");
    commit(f.root, "after fail");

    if (relPath === ".gdd/tests.json") {
      // Modify tests.json comment/whitespace without altering configured scope so it hits inputs_changed rather than scope_changed
      const p = join(f.root, ".gdd/tests.json");
      writeFileSync(p, readFileSync(p, "utf8").replace(/\n$/, "\n\n"));
    } else {
      mutate(f.root);
    }
    f.head = commit(f.root, `edit ${relPath}`);

    const relRefused = verify(f, ["--rerun-failed"]);
    assert.equal(relRefused.ok, false, relPath);
    assert.equal(relRefused.code, "test_rerun_stale", `${relPath}: ${JSON.stringify(relRefused)}`);
    assert.equal(relRefused.details.reason, "inputs_changed", `${relPath}: ${JSON.stringify(relRefused)}`);
    assert.ok(relRefused.details.non_test_inputs.includes(relPath), `${relPath}: ${JSON.stringify(relRefused.details)}`);

    const allRefused = gdd(f.root, ["test", "all", "--rerun-failed"]);
    assert.equal(allRefused.ok, false, relPath);
    assert.equal(allRefused.code, "test_rerun_stale", `${relPath}: ${JSON.stringify(allRefused)}`);
    assert.equal(allRefused.details.reason, "inputs_changed", `${relPath}: ${JSON.stringify(allRefused)}`);
    assert.ok(allRefused.details.non_test_inputs.includes(relPath), `${relPath}: ${JSON.stringify(allRefused.details)}`);
  }

  // 2. Leaf symlink and intermediate .gdd directory symlink refuse test_rerun_stale
  if (process.platform !== "win32") {
    const fLeaf = releaseFixture(t);
    writeRel(fLeaf.root, "src/payload.json", "{\"sneaky\":true}\n");
    writeRel(fLeaf.root, "test/fail.test.mjs", "import test from 'node:test';\n// verifies: none -- leaf symlink fixture\ntest('fail', () => { throw Error('x'); });\n");
    configureNode(fLeaf.root);
    fLeaf.head = commit(fLeaf.root, "seed leaf symlink");
    assert.equal(verify(fLeaf).release.composition_evidence.at(-1).verdict, "fail");
    commit(fLeaf.root, "after fail");
    symlinkSync("../../src/payload.json", join(fLeaf.root, ".gdd/behaviors/B-12345678.json"));
    fLeaf.head = commit(fLeaf.root, "add leaf symlink");
    const leafRefused = verify(fLeaf, ["--rerun-failed"]);
    assert.equal(leafRefused.ok, false);
    assert.equal(leafRefused.code, "test_rerun_stale");
    assert.equal(leafRefused.details.reason, "inputs_changed");
    assert.ok(leafRefused.details.non_test_inputs.includes(".gdd/behaviors/B-12345678.json"));

    const fDir = releaseFixture(t);
    writeRel(fDir.root, "test/fail.test.mjs", "import test from 'node:test';\n// verifies: none -- dir symlink fixture\ntest('fail', () => { throw Error('x'); });\n");
    configureNode(fDir.root);
    fDir.head = commit(fDir.root, "seed dir symlink");
    assert.equal(verify(fDir).release.composition_evidence.at(-1).verdict, "fail");
    commit(fDir.root, "after fail");
    writeRel(fDir.root, "real-areas/AREA-linked.json", "{\"id\":\"AREA-linked\"}\n");
    symlinkSync("../real-areas", join(fDir.root, ".gdd/areas"));
    fDir.head = commit(fDir.root, "add dir symlink");
    const dirRefused = verify(fDir, ["--rerun-failed"]);
    assert.equal(dirRefused.ok, false);
    assert.equal(dirRefused.code, "test_rerun_stale");
    assert.equal(dirRefused.details.reason, "inputs_changed");

    // Deleting or replacing an existing parent leaf symlink at a metadata path also refuses test_rerun_stale
    const fParentSym = releaseFixture(t);
    writeRel(fParentSym.root, "src/payload.json", "{\"sneaky\":true}\n");
    writeRel(fParentSym.root, ".gdd/behaviors/B-87654321.json", "{}\n");
    rmSync(join(fParentSym.root, ".gdd/behaviors/B-87654321.json"));
    symlinkSync("../../src/payload.json", join(fParentSym.root, ".gdd/behaviors/B-87654321.json"));
    writeRel(fParentSym.root, "test/fail.test.mjs", "import test from 'node:test';\n// verifies: none -- parent symlink delete/replace fixture\ntest('fail', () => { throw Error('x'); });\n");
    configureNode(fParentSym.root);
    fParentSym.head = commit(fParentSym.root, "seed parent symlink");
    assert.equal(verify(fParentSym).release.composition_evidence.at(-1).verdict, "fail");
    commit(fParentSym.root, "after fail");

    // Case A: delete parent symlink
    rmSync(join(fParentSym.root, ".gdd/behaviors/B-87654321.json"));
    fParentSym.head = commit(fParentSym.root, "delete parent symlink");
    const delSymRefused = verify(fParentSym, ["--rerun-failed"]);
    assert.equal(delSymRefused.ok, false);
    assert.equal(delSymRefused.code, "test_rerun_stale");
    assert.equal(delSymRefused.details.reason, "inputs_changed");
    assert.ok(delSymRefused.details.non_test_inputs.includes(".gdd/behaviors/B-87654321.json"));

    // Case B: replace parent symlink with a regular file
    const fReplaceSym = releaseFixture(t);
    writeRel(fReplaceSym.root, "src/payload.json", "{\"sneaky\":true}\n");
    mkdirSync(join(fReplaceSym.root, ".gdd/behaviors"), { recursive: true });
    symlinkSync("../../src/payload.json", join(fReplaceSym.root, ".gdd/behaviors/B-87654321.json"));
    writeRel(fReplaceSym.root, "test/fail.test.mjs", "import test from 'node:test';\n// verifies: none -- parent symlink replace fixture\ntest('fail', () => { throw Error('x'); });\n");
    configureNode(fReplaceSym.root);
    fReplaceSym.head = commit(fReplaceSym.root, "seed parent symlink for replace");
    assert.equal(verify(fReplaceSym).release.composition_evidence.at(-1).verdict, "fail");
    commit(fReplaceSym.root, "after fail");
    rmSync(join(fReplaceSym.root, ".gdd/behaviors/B-87654321.json"));
    writeRel(fReplaceSym.root, ".gdd/behaviors/B-87654321.json", "{\"id\":\"B-87654321\"}\n");
    fReplaceSym.head = commit(fReplaceSym.root, "replace parent symlink with regular file");
    const repSymRefused = verify(fReplaceSym, ["--rerun-failed"]);
    assert.equal(repSymRefused.ok, false);
    assert.equal(repSymRefused.code, "test_rerun_stale");
    assert.equal(repSymRefused.details.reason, "inputs_changed");
    assert.ok(repSymRefused.details.non_test_inputs.includes(".gdd/behaviors/B-87654321.json"));
  }

  // 2b. Live mixed [node, vitest] suite refuses test_rerun_stale before spawning Node tests or writing RUN-*.log
  const mixedRoot = repoFixture(t);
  const mixedMarker = join(tmpdir(), `gdd-mixed-node-ran-${Math.random().toString(36).slice(2)}`);
  t.after(() => rmSync(mixedMarker, { force: true }));
  writeRel(mixedRoot, "package.json", JSON.stringify({ name: "mixed", type: "module", scripts: { test: "vitest run" } }) + "\n");
  writeRel(mixedRoot, "node_modules/vitest/package.json", JSON.stringify({ name: "vitest", version: "4.1.11" }) + "\n");
  writeRel(mixedRoot, "node_modules/vitest/vitest.mjs", "// stub\n");
  writeRel(mixedRoot, "node-tests/a.test.mjs",
    "import test from 'node:test';\nimport { writeFileSync } from 'node:fs';\n"
    + `// verifies: none -- mixed suite node group fixture\ntest('a', () => { writeFileSync(${JSON.stringify(mixedMarker)}, 'ran'); throw Error('fail'); });\n`);
  writeRel(mixedRoot, "vitest-tests/v.test.mjs", "// verifies: none -- mixed suite vitest group fixture\nexport const v = true;\n");
  configureNode(mixedRoot, "node-tests/**");
  assert.equal(gdd(mixedRoot, ["test", "configure", "--pattern", "vitest-tests/**", "--coarse-command", "npm test", "--results", "exit", "--approved-by", "tester"]).ok, true);
  const cMix1 = commit(mixedRoot, "seed mixed suite");
  const mixSnap1 = testInputSnapshot(mixedRoot, p => p === ".gdd/context.json" || p.startsWith(".gdd/test-runs/"));
  const mixRunId = `RUN-20261129T120500Z-${cMix1.slice(0, 8)}`;
  const mixLeafBase = { cwd: mixedRoot, cli: "/fixture/vitest.mjs", args: ["run"] };
  const mixLeafId = fingerprint(mixLeafBase);
  const mixVIdentity = { leaf: mixLeafId, file: "vitest-tests/v.test.mjs", project: "default", name: "v" };
  const mixVObs = {
    plan: [{ id: mixLeafId, ...mixLeafBase }],
    file_inventory_complete: true,
    full_files: [{ leaf: mixLeafId, file: "vitest-tests/v.test.mjs", project: "default" }],
    complete: true,
    tests: [{ id: fingerprint(mixVIdentity), ...mixVIdentity, outcome: "fail", isolated: true }],
  };
  const mixVPt = nativeRuntimeReport(mixVObs).points[0];
  const mixParent = {
    schema_version: "2.0",
    id: mixRunId,
    kind: "all",
    commit: cMix1,
    dirty: false,
    started_at: "2026-11-29T12:05:00.000Z",
    duration_ms: 5,
    unconfigured: [],
    static_annotation_coverage: { declarations: 0, annotated: 0, unannotated: 0, explicit_none: 0, diagnostics: [] },
    inputs: mixSnap1,
    selected_tests: 2,
    total_tests: 2,
    total_from_run: null,
    groups: [
      {
        pattern: "node-tests/**",
        command: `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`,
        results: "node",
        completion: "complete",
        verdict: "fail",
        invocations: [{
          invocation_id: `${mixRunId}:inv-1`,
          files: ["node-tests/a.test.mjs"],
          command: `node --test --test-reporter='${reporter}' --test-name-pattern='.*' node-tests/a.test.mjs`,
          scope_fingerprint: fingerprint({ pattern: "node-tests/**", command: `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`, results: "node", files: ["node-tests/a.test.mjs"], names: ".*" }),
          exit_code: 1,
          signal: null,
          completion: "complete",
          report_validity: "valid",
          reasons: [],
          verdict: "fail",
          instances: [{
            instance_id: `${mixRunId}:inv-1:1`,
            ordinal: 1,
            title: "a",
            outcome: "fail",
            kind: "test",
            parent_id: null,
            context: [],
            native_id: null,
            diagnostic: "fail",
            location: { file: "node-tests/a.test.mjs", line: 3, column: 1 },
            binding: { status: "unavailable", reason: "unannotated", candidates: [], source: null },
          }],
          runtime_counts: { leaves: 1, containers: 0, outcomes: { pass: 0, fail: 1, skip: 0, todo: 0 }, attribution: { bound: 0, unavailable: 1, ambiguous: 0, invalid: 0 } },
        }],
      },
      {
        pattern: "vitest-tests/**",
        command: "npm test",
        results: "vitest",
        completion: "complete",
        verdict: "fail",
        invocations: [{
          invocation_id: `${mixRunId}:inv-2`,
          files: ["vitest-tests/v.test.mjs"],
          command: "npm test",
          scope_fingerprint: fingerprint({ pattern: "vitest-tests/**", command: "npm test", results: "exit", files: ["vitest-tests/v.test.mjs"], names: ".*" }),
          exit_code: 1,
          signal: null,
          completion: "complete",
          report_validity: "valid",
          reasons: [],
          verdict: "fail",
          instances: [{
            instance_id: `${mixRunId}:inv-2:1`,
            ordinal: 1,
            title: mixVPt.title,
            outcome: mixVPt.outcome,
            kind: "test",
            parent_id: null,
            context: mixVPt.context,
            native_id: mixVPt.result_id,
            diagnostic: null,
            location: mixVPt.location,
            binding: { status: "unavailable", reason: "unannotated", candidates: [], source: null },
          }],
          runtime_counts: { leaves: 1, containers: 0, outcomes: { pass: 0, fail: 1, skip: 0, todo: 0 }, attribution: { bound: 0, unavailable: 1, ambiguous: 0, invalid: 0 } },
          native_observation: mixVObs,
        }],
      },
    ],
  };
  mkdirSync(join(mixedRoot, ".gdd/test-runs"), { recursive: true });
  writeFileSync(join(mixedRoot, `.gdd/test-runs/${mixRunId}.json`), JSON.stringify(mixParent));
  writeCatalogMetadataBatch(mixedRoot, "9");
  commit(mixedRoot, "metadata update on mixed suite");
  const beforeRuns = readdirSync(join(mixedRoot, ".gdd/test-runs")).sort();
  const mixedRefused = gdd(mixedRoot, ["test", "all", "--rerun-failed"]);
  assert.equal(mixedRefused.ok, false);
  assert.equal(mixedRefused.code, "test_rerun_stale", JSON.stringify(mixedRefused));
  assert.equal(existsSync(mixedMarker), false, "Node group must NOT execute before Vitest refuses");
  assert.deepEqual(readdirSync(join(mixedRoot, ".gdd/test-runs")).sort(), beforeRuns, "No orphaned RUN-*.log may be written");

  // 3. Goal-level gdd test run --rerun-failed remains strictly unexempted
  const gRoot = repoFixture(t);
  writeRel(gRoot, "test/fail.test.mjs", "import test from 'node:test';\n// verifies: none -- goal coarse test fixture case\ntest('fail', () => { throw Error('x'); });\n");
  configureNode(gRoot, "test/**", `node --test --test-reporter='${reporter}' {files}`, "node");
  // Add a coarse-only command that requires coarse mode (unprovable registration via dynamic import)
  writeRel(gRoot, "test/dyn.test.mjs", "import test from 'node:test';\nconst m = 'node:os';\nawait import(m);\n// verifies: none -- dynamic import forces coarse mode\ntest('dyn', () => {});\n");
  commit(gRoot, "seed goal coarse");
  const started = gdd(gRoot, ["goal", "start", "--title", "Goal rerun unexempted", "--outcome", "Goal rerun stays strict", "--success", "Strict works", "--legacy-source", "fixture", "--approved-by", "Rodney Willis"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  // Convert to pre-registry coarse goal by removing test_registry_required if present
  const goalJsonPath = join(gRoot, `.gdd/goals/${goalId}/goal.json`);
  const goalObj = JSON.parse(readFileSync(goalJsonPath, "utf8"));
  delete goalObj.test_registry_required;
  writeFileSync(goalJsonPath, JSON.stringify(goalObj, null, 2) + "\n");
  commit(gRoot, "goal started");

  const goalRun1 = gdd(gRoot, ["test", "run", "--goal", goalId, "--mode", "coarse"]);
  assert.equal(goalRun1.ok, true, JSON.stringify(goalRun1));
  assert.equal(goalRun1.passed, false);
  writeRel(gRoot, ".gdd/behaviors/B-01234567.json", JSON.stringify({ id: "B-01234567", statement: "changed" }) + "\n");
  writeRel(gRoot, ".gdd/behaviors/verifications.jsonl", "{}\n");
  commit(gRoot, "update behavior metadata");
  const goalRerunRefused = gdd(gRoot, ["test", "run", "--goal", goalId, "--mode", "coarse", "--rerun-failed"]);
  assert.equal(goalRerunRefused.ok, false);
  assert.equal(goalRerunRefused.code, "test_rerun_stale");
  assert.equal(goalRerunRefused.details.reason, "unrecognized_plan");

  const targetedRerunRefused = gdd(gRoot, ["test", "run", "--goal", goalId, "--rerun-failed"]);
  assert.equal(targetedRerunRefused.ok, false);
  assert.equal(targetedRerunRefused.code, "invalid_value");

  // unaffectedInvocation for goal targeted retention also stays strictly unexempted across metadata
  assert.equal(
    unaffectedInvocation(
      gRoot,
      { dirty: false, inputs: { environment: "e1", files: { "test/fail.test.mjs": "h1", ".gdd/behaviors/verifications.jsonl": "v1" } } },
      { environment: "e1", files: { "test/fail.test.mjs": "h1", ".gdd/behaviors/verifications.jsonl": "v2" } },
      { verdict: "pass", files: ["test/fail.test.mjs"] },
      { targeted: true, testFiles: ["test/fail.test.mjs"] },
    ),
    false,
  );
});
