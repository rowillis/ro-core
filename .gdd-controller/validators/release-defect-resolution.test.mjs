// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import { releaseFailedTestsByBehavior, releasePassedTestsByBehavior } from "../lib/releases.mjs";
import { validateAgainst } from "../lib/schema.mjs";

const processRoot = fileURLToPath(new URL("..", import.meta.url));
const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const nodeReporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;

delete process.env.GDD_CERTIFICATION_CONFIG;

function gdd(root, args, { fault = null } = {}) {
  const preload = fault ? [
    "--import",
    `data:text/javascript,${encodeURIComponent(
      `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';`
      + ` const rename = fs.renameSync; let fired = false;`
      + ` fs.renameSync = (from, to, ...rest) => {`
      + `   if (!fired && String(to) === ${JSON.stringify(fault)}) { fired = true; throw new Error('fixture write failure'); }`
      + `   return rename(from, to, ...rest);`
      + ` }; syncBuiltinESMExports();`,
    )}`,
  ] : [];
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(
    process.execPath,
    [...preload, controller, "--workspace", root, "--actor", "tester", ...args],
    { encoding: "utf8", env },
  );
  if (!result.stdout) return { ok: false, stderr: result.stderr, status: result.status };
  return JSON.parse(result.stdout);
}

function git(root, ...args) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function commit(root, message = "fixture baseline") {
  git(root, "add", ".");
  if (git(root, "status", "--short") !== "") git(root, "commit", "-qm", message);
  return git(root, "rev-parse", "HEAD");
}

function readBehaviorRecord(root, behaviorId) {
  return JSON.parse(readFileSync(join(root, `.gdd/behaviors/${behaviorId}.json`), "utf8"));
}

function createAcceptedMemberFixture(t, testSource) {
  const root = fixtureDir("gdd-release-defect-resolution-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(gdd(root, ["init"]).ok, true);
  git(root, "init", "-q", "--initial-branch=main");
  git(root, "config", "user.name", "Fixture");
  git(root, "config", "user.email", "fixture@example.invalid");

  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/app.mjs"), "export function appRule() { return true; }\n");
  const cap = gdd(root, ["behavior", "capture", "--statement", "Initial broken rule.", "--applies-to", "src/app.mjs", "--defect", "initial bug"]);
  assert.equal(cap.ok, true, JSON.stringify(cap));
  const behaviorId = cap.behavior_id;
  writeFileSync(join(root, "src/app.mjs"), `// governs: ${behaviorId}\nexport function appRule() { return true; }\n`);

  const started = gdd(root, [
    "goal", "start",
    "--title", "Accepted member",
    "--outcome", "The accepted member holds",
    "--success", "It works",
    "--in", "src/app.mjs",
    "--from-defect", behaviorId,
    "--input-form", "none|Fixture reads no external input",
  ]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;

  assert.equal(gdd(root, ["behavior", "amend", "--behavior", behaviorId, "--goal", goalId, "--resolves-defect", "--statement", "The behavior holds cleanly."]).ok, true);
  mkdirSync(join(root, "test"), { recursive: true });
  writeFileSync(join(root, "test/subject.test.mjs"), `import test from 'node:test';\n// verifies: ${behaviorId}\ntest('accepted contract check', () => {});\n`);
  assert.equal(gdd(root, [
    "test", "configure",
    "--pattern", "test/**",
    "--command", `node --test --test-reporter='${nodeReporter}' {files}`,
    "--results", "node",
    "--approved-by", "tester",
  ]).ok, true);
  commit(root, "initial passing implementation");
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Passed"]).ok, true);
  const regInit = gdd(root, ["test", "registry", "init", "--goal", goalId, "--test", "test/subject.test.mjs::accepted contract check"]);
  assert.equal(regInit.ok, true, JSON.stringify(regInit));
  commit(root, "initial passing implementation and registry");
  const tr = gdd(root, ["test", "run", "--goal", goalId]);
  assert.equal(tr.ok, true, JSON.stringify(tr));
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--certifier", "fixture person", "--producer", "fixture/reasoning", "--verdict", "pass", "--summary", "Certified"]).ok, true);
  const closed = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/app.mjs", "--changed", "test/subject.test.mjs"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  commit(root, "close accepted member");
  const landed = gdd(root, ["goal", "land", "--goal", goalId]);
  assert.equal(landed.ok, true, JSON.stringify(landed));
  const accepted = gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Rodney Willis"]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));

  const rel = gdd(root, ["release", "create", "--name", "Defect resolution release", "--goal", goalId]).release_id;
  git(root, "checkout", "-qb", `release/${rel.toLowerCase()}`);
  commit(root, "create release branch");
  const landedAgain = gdd(root, ["goal", "land", "--goal", goalId]);
  assert.equal(landedAgain.ok, true, JSON.stringify(landedAgain));
  const releasePath = join(root, `.gdd/releases/${rel}.json`);
  const release = JSON.parse(readFileSync(releasePath, "utf8"));
  release.landed_at = release.created_at;
  writeFileSync(releasePath, JSON.stringify(release, null, 2) + "\n");

  writeFileSync(join(root, "test/subject.test.mjs"), testSource(behaviorId));
  const head = commit(root);
  return { root, rel, goalId, behaviorId, head };
}

function verifyRelease(f, flags = [], opts = {}) {
  return gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "Full suite observed", ...flags], opts);
}

// verifies: B-8d4fc5be
test("failing release verify records defect.release_run and fresh passing release verify auto-resolves it and updates gdd bugs and release.verified", (t) => {
  const f = createAcceptedMemberFixture(t, (behaviorId) =>
    `import test from 'node:test';\n// verifies: ${behaviorId}\ntest('accepted contract check', () => { throw new Error('regression'); });\n`);

  const failVerify = verifyRelease(f);
  assert.equal(failVerify.ok, true, JSON.stringify(failVerify));
  assert.deepEqual(failVerify.defects_filed, [{ behavior_id: f.behaviorId, goal_ids: [f.goalId] }]);
  assert.deepEqual(failVerify.defects_resolved, []);

  const afterFail = readBehaviorRecord(f.root, f.behaviorId);
  assert.ok(afterFail.defect?.release_run, JSON.stringify(afterFail.defect));
  assert.equal(afterFail.defect.release_run.release_id, f.rel);
  assert.equal(afterFail.defect.release_run.run_id, failVerify.release.composition_evidence.at(-1).full_run.id_or_url);
  assert.equal(afterFail.defect.release_run.commit, f.head);
  assert.deepEqual(afterFail.defect.release_run.failing_tests, [{
    path: "test/subject.test.mjs",
    title: "accepted contract check",
  }]);
  assert.equal(gdd(f.root, ["bugs"]).defects.some((entry) => entry.behavior_id === f.behaviorId), true);

  // Repair the failing test and run a fresh passing release verify.
  writeFileSync(
    join(f.root, "test/subject.test.mjs"),
    `import test from 'node:test';\n// verifies: ${f.behaviorId}\ntest('accepted contract check', () => {});\n`,
  );
  f.head = commit(f.root, "repair failure");

  const dryPass = verifyRelease(f, ["--dry-run"]);
  assert.equal(dryPass.ok, true, JSON.stringify(dryPass));
  assert.ok(readBehaviorRecord(f.root, f.behaviorId).defect?.release_run, "--dry-run must leave defect open");

  const passVerify = verifyRelease(f);
  assert.equal(passVerify.ok, true, JSON.stringify(passVerify));
  assert.equal(passVerify.release.composition_evidence.at(-1).verdict, "pass");
  const passRunId = passVerify.release.composition_evidence.at(-1).full_run.id_or_url;
  assert.deepEqual(passVerify.defects_resolved, [{
    behavior_id: f.behaviorId,
    filed_by_run: afterFail.defect.release_run.run_id,
    filed_by_release: f.rel,
    resolved_by_run: passRunId,
    failing_tests: [{ path: "test/subject.test.mjs", title: "accepted contract check" }],
  }]);
  assert.ok(passVerify.changes.includes(`~behavior ${f.behaviorId} defect resolved by ${passRunId}`), JSON.stringify(passVerify.changes));
  assert.equal(readBehaviorRecord(f.root, f.behaviorId).defect, undefined);
  assert.equal(gdd(f.root, ["bugs"]).defects.some((entry) => entry.behavior_id === f.behaviorId), false);

  const events = readFileSync(join(f.root, `.gdd/goals/${f.goalId}/events.jsonl`), "utf8")
    .trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const verifiedEvt = events.findLast((evt) => evt.type === "release.verified");
  assert.deepEqual(verifiedEvt.payload.defects_resolved, passVerify.defects_resolved);
});

// verifies: B-8d4fc5be
test("manual defects, pre-existing defects during a failure, and human-amended --defect-report defects are never auto-resolved by passing release verify", (t) => {
  const f = createAcceptedMemberFixture(t, (behaviorId) =>
    `import test from 'node:test';\n// verifies: ${behaviorId}\ntest('accepted contract check', () => { throw new Error('regression'); });\n`);

  // Capture a second active behavior with a manual defect.
  const manualCap = gdd(f.root, ["behavior", "capture", "--statement", "Manual defect stays open.", "--applies-to", "src/manual.mjs"]);
  assert.equal(manualCap.ok, true, JSON.stringify(manualCap));
  const manualId = manualCap.behavior_id;
  assert.equal(gdd(f.root, ["behavior", "report-defect", "--behavior", manualId, "--report", "manual report without release_run"]).ok, true);
  assert.equal(readBehaviorRecord(f.root, manualId).defect.release_run, undefined);

  // Also pre-report a manual defect on f.behaviorId before failing release verify.
  assert.equal(gdd(f.root, ["behavior", "report-defect", "--behavior", f.behaviorId, "--report", "pre-existing manual defect"]).ok, true);
  f.head = commit(f.root, "pre-existing manual defect");

  const failVerify = verifyRelease(f);
  assert.equal(failVerify.ok, true, JSON.stringify(failVerify));
  assert.equal(failVerify.defects_filed[0].already_reported, true);
  assert.equal(readBehaviorRecord(f.root, f.behaviorId).defect.release_run, undefined, "pre-existing manual defect must keep no release_run");
  assert.equal(readBehaviorRecord(f.root, f.behaviorId).defect.report, "pre-existing manual defect");

  // Repair test and pass: both manual defects stay open!
  writeFileSync(
    join(f.root, "test/subject.test.mjs"),
    `import test from 'node:test';\n// verifies: ${f.behaviorId}, ${manualId}\ntest('accepted contract check', () => {});\n`,
  );
  f.head = commit(f.root, "pass without auto-resolving manual defects");
  const passVerify = verifyRelease(f);
  assert.equal(passVerify.ok, true, JSON.stringify(passVerify));
  assert.deepEqual(passVerify.defects_resolved, []);
  assert.equal(readBehaviorRecord(f.root, f.behaviorId).defect.report, "pre-existing manual defect");
  assert.equal(readBehaviorRecord(f.root, manualId).defect.report, "manual report without release_run");

  // Clear f.behaviorId manually, file a fresh release_run defect, then amend via --defect-report.
  assert.equal(gdd(f.root, ["behavior", "amend", "--behavior", f.behaviorId, "--resolves-defect"]).ok, true);
  writeFileSync(
    join(f.root, "test/subject.test.mjs"),
    `import test from 'node:test';\n// verifies: ${f.behaviorId}\ntest('accepted contract check', () => { throw new Error('regression'); });\n`,
  );
  f.head = commit(f.root, "fail again");
  assert.equal(verifyRelease(f).ok, true);
  assert.ok(readBehaviorRecord(f.root, f.behaviorId).defect?.release_run);

  const amended = gdd(f.root, ["behavior", "amend", "--behavior", f.behaviorId, "--defect-report", "human rewrote report with wider diagnosis"]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  assert.equal(readBehaviorRecord(f.root, f.behaviorId).defect.release_run, undefined, "--defect-report must strip release_run");

  writeFileSync(
    join(f.root, "test/subject.test.mjs"),
    `import test from 'node:test';\n// verifies: ${f.behaviorId}\ntest('accepted contract check', () => {});\n`,
  );
  f.head = commit(f.root, "pass after human defect-report edit");
  const passAfterHumanEdit = verifyRelease(f);
  assert.equal(passAfterHumanEdit.ok, true, JSON.stringify(passAfterHumanEdit));
  assert.deepEqual(passAfterHumanEdit.defects_resolved, []);
  assert.equal(readBehaviorRecord(f.root, f.behaviorId).defect.report, "human rewrote report with wider diagnosis");
});

// verifies: B-8d4fc5be
test("skipped, deleted, renamed, stripped-verifies, or partially passing tests never auto-resolve a release_run defect until every failing test passes", (t) => {
  const f = createAcceptedMemberFixture(t, (behaviorId) => [
    "import test from 'node:test';",
    `// verifies: ${behaviorId}`,
    "test('first failing case', () => { throw new Error('first'); });",
    `// verifies: ${behaviorId}`,
    "test('second failing case', () => { throw new Error('second'); });",
  ].join("\n") + "\n");

  const failVerify = verifyRelease(f);
  assert.equal(failVerify.ok, true, JSON.stringify(failVerify));
  const stored = readBehaviorRecord(f.root, f.behaviorId);
  assert.deepEqual(stored.defect.release_run.failing_tests, [
    { path: "test/subject.test.mjs", title: "first failing case" },
    { path: "test/subject.test.mjs", title: "second failing case" },
  ]);

  // Passing only first while skipping second leaves defect open.
  writeFileSync(join(f.root, "test/subject.test.mjs"), [
    "import test from 'node:test';",
    `// verifies: ${f.behaviorId}`,
    "test('first failing case', () => {});",
    `// verifies: ${f.behaviorId}`,
    "test.skip('second failing case', () => {});",
  ].join("\n") + "\n");
  f.head = commit(f.root, "skip second test");
  const skipPass = verifyRelease(f);
  assert.equal(skipPass.ok, true, JSON.stringify(skipPass));
  assert.deepEqual(skipPass.defects_resolved, []);
  assert.ok(readBehaviorRecord(f.root, f.behaviorId).defect?.release_run);

  // Stripping // verifies: leaves defect open.
  writeFileSync(join(f.root, "test/subject.test.mjs"), [
    "import test from 'node:test';",
    `// verifies: ${f.behaviorId}`,
    "test('first failing case', () => {});",
    "// verifies: none -- stripped verification tag",
    "test('second failing case', () => {});",
  ].join("\n") + "\n");
  f.head = commit(f.root, "strip verifies on second test");
  const strippedPass = verifyRelease(f);
  assert.equal(strippedPass.ok, true, JSON.stringify(strippedPass));
  assert.deepEqual(strippedPass.defects_resolved, []);
  assert.ok(readBehaviorRecord(f.root, f.behaviorId).defect?.release_run);

  // Renaming the second failing test leaves defect open.
  writeFileSync(join(f.root, "test/subject.test.mjs"), [
    "import test from 'node:test';",
    `// verifies: ${f.behaviorId}`,
    "test('first failing case', () => {});",
    `// verifies: ${f.behaviorId}`,
    "test('renamed second failing case', () => {});",
  ].join("\n") + "\n");
  f.head = commit(f.root, "rename second failing test");
  const renamedPass = verifyRelease(f);
  assert.equal(renamedPass.ok, true, JSON.stringify(renamedPass));
  assert.deepEqual(renamedPass.defects_resolved, []);
  assert.ok(readBehaviorRecord(f.root, f.behaviorId).defect?.release_run);

  // Deleting the second failing test leaves defect open.
  writeFileSync(join(f.root, "test/subject.test.mjs"), [
    "import test from 'node:test';",
    `// verifies: ${f.behaviorId}`,
    "test('first failing case', () => {});",
  ].join("\n") + "\n");
  f.head = commit(f.root, "delete second failing test");
  const deletedPass = verifyRelease(f);
  assert.equal(deletedPass.ok, true, JSON.stringify(deletedPass));
  assert.deepEqual(deletedPass.defects_resolved, []);
  assert.ok(readBehaviorRecord(f.root, f.behaviorId).defect?.release_run);

  // Restoring both passing annotated tests resolves it!
  writeFileSync(join(f.root, "test/subject.test.mjs"), [
    "import test from 'node:test';",
    `// verifies: ${f.behaviorId}`,
    "test('first failing case', () => {});",
    `// verifies: ${f.behaviorId}`,
    "test('second failing case', () => {});",
  ].join("\n") + "\n");
  f.head = commit(f.root, "both pass cleanly");
  const allPass = verifyRelease(f);
  assert.equal(allPass.ok, true, JSON.stringify(allPass));
  assert.equal(allPass.defects_resolved.length, 1);
  assert.equal(readBehaviorRecord(f.root, f.behaviorId).defect, undefined);
});

// verifies: B-8d4fc5be
test("reused same-HEAD passing runs and passing --rerun-failed runs clear release_run defects, and transaction rollback restores .defect and GOAL.md", (t) => {
  // Part 1: --rerun-failed + transaction rollback
  const f = createAcceptedMemberFixture(t, (behaviorId) =>
    `import test from 'node:test';\n// verifies: ${behaviorId}\ntest('flaky release defect', () => { throw new Error('flake'); });\n`);
  assert.equal(verifyRelease(f).ok, true);
  assert.ok(readBehaviorRecord(f.root, f.behaviorId).defect?.release_run);

  writeFileSync(
    join(f.root, "test/subject.test.mjs"),
    `import test from 'node:test';\n// verifies: ${f.behaviorId}\ntest('flaky release defect', () => {});\n`,
  );
  f.head = commit(f.root, "fix test");

  // Fault injection at release JSON rename after routeReleaseFailures must roll back behavior + GOAL.md.
  const behaviorBefore = readFileSync(join(f.root, `.gdd/behaviors/${f.behaviorId}.json`), "utf8");
  const goalDocBefore = readFileSync(join(f.root, `.gdd/goals/${f.goalId}/GOAL.md`), "utf8");
  const failedTx = verifyRelease(f, ["--rerun-failed"], { fault: join(f.root, `.gdd/releases/${f.rel}.json`) });
  assert.equal(failedTx.ok, false, JSON.stringify(failedTx));
  assert.equal(readFileSync(join(f.root, `.gdd/behaviors/${f.behaviorId}.json`), "utf8"), behaviorBefore, "rollback must restore .defect");
  assert.equal(readFileSync(join(f.root, `.gdd/goals/${f.goalId}/GOAL.md`), "utf8"), goalDocBefore, "rollback must restore GOAL.md");

  // Clean --rerun-failed clears the defect!
  const rerunPass = verifyRelease(f, ["--rerun-failed"]);
  assert.equal(rerunPass.ok, true, JSON.stringify(rerunPass));
  assert.equal(rerunPass.defects_resolved.length, 1);
  assert.equal(readBehaviorRecord(f.root, f.behaviorId).defect, undefined);

  // Part 2: same-HEAD reused passing run clears release_run defect
  writeFileSync(
    join(f.root, "test/subject.test.mjs"),
    `import test from 'node:test';\n// verifies: ${f.behaviorId}\ntest('flaky release defect', () => { throw new Error('fail again'); });\n`,
  );
  f.head = commit(f.root, "fail again");
  assert.equal(verifyRelease(f).ok, true);
  assert.ok(readBehaviorRecord(f.root, f.behaviorId).defect?.release_run);

  writeFileSync(
    join(f.root, "test/subject.test.mjs"),
    `import test from 'node:test';\n// verifies: ${f.behaviorId}\ntest('flaky release defect', () => {});\n`,
  );
  f.head = commit(f.root, "pass on HEAD for reuse");
  const preTestAll = gdd(f.root, ["test", "all"]);
  assert.equal(preTestAll.ok, true, JSON.stringify(preTestAll));
  const reusedVerify = verifyRelease(f);
  assert.equal(reusedVerify.ok, true, JSON.stringify(reusedVerify));
  const reusedEvidence = reusedVerify.release.composition_evidence.at(-1);
  assert.ok(reusedEvidence.reused_from?.run_id, JSON.stringify(reusedEvidence));
  assert.equal(reusedEvidence.reused_from.run_id, reusedEvidence.full_run.id_or_url);
  assert.match(preTestAll.path, new RegExp(`${reusedEvidence.reused_from.run_id}\\.json$`));
  assert.equal(reusedVerify.defects_resolved.length, 1);
  assert.equal(readBehaviorRecord(f.root, f.behaviorId).defect, undefined);
});

// verifies: B-8d4fc5be
test("behavior.schema.json refuses malformed or unrecognized defect.release_run shapes while CLI refuses arbitrary --release-run flag", (t) => {
  const f = createAcceptedMemberFixture(t, (behaviorId) =>
    `import test from 'node:test';\n// verifies: ${behaviorId}\ntest('ok', () => {});\n`);
  const baseBehavior = readBehaviorRecord(f.root, f.behaviorId);

  const valid = {
    ...baseBehavior,
    defect: {
      report: "Release failed",
      reported_by: "tester",
      at: "2026-11-30T00:00:00Z",
      release_run: {
        release_id: f.rel,
        run_id: "RUN-20261130T000000Z-abcdef01",
        commit: "a".repeat(40),
        failing_tests: [{ path: "test/subject.test.mjs", title: "ok" }],
      },
    },
  };
  assert.deepEqual(validateAgainst(processRoot, "behavior.schema.json", valid, "behavior.json"), []);

  for (const [label, badReleaseRun] of [
    ["empty failing_tests", { ...valid.defect.release_run, failing_tests: [] }],
    ["unknown extra property", { ...valid.defect.release_run, extra: "spoof" }],
    ["invalid run_id", { ...valid.defect.release_run, run_id: "not-a-run" }],
    ["invalid release_id", { ...valid.defect.release_run, release_id: "BAD-1" }],
    ["short commit", { ...valid.defect.release_run, commit: "abc" }],
  ]) {
    const errors = validateAgainst(processRoot, "behavior.schema.json", {
      ...valid,
      defect: { ...valid.defect, release_run: badReleaseRun },
    }, "behavior.json");
    assert.ok(errors.length > 0, `expected schema refusal for ${label}`);
  }

  const cliAttempt = gdd(f.root, ["behavior", "report-defect", "--behavior", f.behaviorId, "--report", "manual", "--release-run", "{}"]);
  assert.equal(cliAttempt.ok, false);
});

// verifies: B-8d4fc5be
test("nested describe containers and parameterized sibling instances preserve full test identity and reject partial skips", (t) => {
  const f = createAcceptedMemberFixture(t, (behaviorId) => [
    "import test, { describe } from 'node:test';",
    "describe('Suite A', () => {",
    `  // verifies: ${behaviorId}`,
    "  test('shared leaf', () => { throw new Error('suite A failed'); });",
    "});",
    "describe('Suite B', () => {",
    `  // verifies: ${behaviorId}`,
    "  test('shared leaf', () => {});",
    "});",
  ].join("\n") + "\n");

  const failVerify = verifyRelease(f);
  assert.equal(failVerify.ok, true, JSON.stringify(failVerify));
  const afterFail = readBehaviorRecord(f.root, f.behaviorId);
  assert.deepEqual(afterFail.defect.release_run.failing_tests, [{
    path: "test/subject.test.mjs",
    title: "shared leaf",
    context: ["Suite A"],
  }]);

  // Deleting Suite A while Suite B still passes with identical leaf title must NOT resolve.
  writeFileSync(join(f.root, "test/subject.test.mjs"), [
    "import test, { describe } from 'node:test';",
    "describe('Suite B', () => {",
    `  // verifies: ${f.behaviorId}`,
    "  test('shared leaf', () => {});",
    "});",
  ].join("\n") + "\n");
  f.head = commit(f.root, "delete failing nested describe test while sibling suite passes");
  const deleteBranchPass = verifyRelease(f);
  assert.equal(deleteBranchPass.ok, true, JSON.stringify(deleteBranchPass));
  assert.deepEqual(deleteBranchPass.defects_resolved, []);
  assert.ok(readBehaviorRecord(f.root, f.behaviorId).defect?.release_run);

  // Restore Suite A passing -> resolves!
  writeFileSync(join(f.root, "test/subject.test.mjs"), [
    "import test, { describe } from 'node:test';",
    "describe('Suite A', () => {",
    `  // verifies: ${f.behaviorId}`,
    "  test('shared leaf', () => {});",
    "});",
    "describe('Suite B', () => {",
    `  // verifies: ${f.behaviorId}`,
    "  test('shared leaf', () => {});",
    "});",
  ].join("\n") + "\n");
  f.head = commit(f.root, "restore Suite A passing");
  const bothNestedPass = verifyRelease(f);
  assert.equal(bothNestedPass.ok, true, JSON.stringify(bothNestedPass));
  assert.equal(bothNestedPass.defects_resolved.length, 1);
  assert.equal(readBehaviorRecord(f.root, f.behaviorId).defect, undefined);

  // Now fail a top-level test, then pass first loop instance + skip second loop instance sharing title & context.
  writeFileSync(join(f.root, "test/subject.test.mjs"), [
    "import test from 'node:test';",
    `// verifies: ${f.behaviorId}`,
    "test('loop leaf', () => { throw new Error('loop fail'); });",
  ].join("\n") + "\n");
  f.head = commit(f.root, "fail loop leaf");
  assert.equal(verifyRelease(f).ok, true);
  assert.ok(readBehaviorRecord(f.root, f.behaviorId).defect?.release_run);

  writeFileSync(join(f.root, "test/subject.test.mjs"), [
    "import test from 'node:test';",
    "for (const mode of ['pass', 'skip']) {",
    `  // verifies: ${f.behaviorId}`,
    "  test('loop leaf', { skip: mode === 'skip' }, () => {});",
    "}",
  ].join("\n") + "\n");
  f.head = commit(f.root, "partial skip in parameterized loop");
  const partialLoop = verifyRelease(f);
  assert.equal(partialLoop.ok, true, JSON.stringify(partialLoop));
  assert.deepEqual(partialLoop.defects_resolved, []);
  assert.ok(readBehaviorRecord(f.root, f.behaviorId).defect?.release_run);
});

// verifies: B-8d4fc5be
test("malformed defect.release_run on disk refuses schema_violation during passing release verify without clearing defect", (t) => {
  const f = createAcceptedMemberFixture(t, (behaviorId) =>
    `import test from 'node:test';\n// verifies: ${behaviorId}\ntest('accepted contract check', () => {});\n`);

  const corrupted = readBehaviorRecord(f.root, f.behaviorId);
  corrupted.defect = {
    report: "Hand-corrupted release_run defect",
    reported_by: "tester",
    at: "2026-11-30T00:00:00Z",
    release_run: { release_id: "BAD", failing_tests: [] },
  };
  const behaviorPath = join(f.root, `.gdd/behaviors/${f.behaviorId}.json`);
  writeFileSync(behaviorPath, JSON.stringify(corrupted, null, 2) + "\n");
  f.head = commit(f.root, "corrupt defect release_run on disk");

  const res = verifyRelease(f);
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.code, "schema_violation", JSON.stringify(res));
  assert.ok(readBehaviorRecord(f.root, f.behaviorId).defect?.release_run, "defect must stay untouched on refusal");
});

// verifies: B-8d4fc5be
test("resolving multiple release_run defects carried from the same source goal resolves both carried findings cleanly", (t) => {
  const f = createAcceptedMemberFixture(t, (behaviorId) =>
    `import test from 'node:test';\n// verifies: ${behaviorId}\ntest('first accepted check', () => { throw new Error('b1 fail'); });\n`);

  // Capture a second behavior on an accepted sibling goal added to the release, and carry findings from one active source goal to both.
  writeFileSync(join(f.root, "src/second.mjs"), "export function secondRule() { return 2; }\n");
  const cap2 = gdd(f.root, ["behavior", "capture", "--statement", "Second accepted rule holds.", "--applies-to", "src/second.mjs", "--defect", "second initial bug"]);
  assert.equal(cap2.ok, true, JSON.stringify(cap2));
  const b2 = cap2.behavior_id;
  writeFileSync(join(f.root, "src/second.mjs"), `// governs: ${b2}\nexport function secondRule() { return 2; }\n`);
  const s2 = gdd(f.root, [
    "goal", "start",
    "--title", "Second accepted member",
    "--outcome", "Second rule holds",
    "--success", "Second passes",
    "--in", "src/second.mjs",
    "--from-defect", b2,
    "--input-form", "none|Fixture reads no external input",
  ]);
  assert.equal(s2.ok, true, JSON.stringify(s2));
  const g2 = s2.goal_id;
  assert.equal(gdd(f.root, ["behavior", "amend", "--behavior", b2, "--goal", g2, "--resolves-defect", "--statement", "Second accepted rule holds cleanly."]).ok, true);
  writeFileSync(join(f.root, "test/second.test.mjs"), `import test from 'node:test';\n// verifies: ${b2}\ntest('second accepted check', () => {});\n`);
  commit(f.root, "g2 initial pass");
  assert.equal(gdd(f.root, ["evidence", "record", "--goal", g2, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Passed"]).ok, true);
  assert.equal(gdd(f.root, ["test", "registry", "init", "--goal", g2, "--test", "test/second.test.mjs::second accepted check"]).ok, true);
  commit(f.root, "g2 registry");
  assert.equal(gdd(f.root, ["test", "run", "--goal", g2]).ok, true);
  assert.equal(gdd(f.root, ["evidence", "record", "--goal", g2, "--subject", g2, "--kind", "certification", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--certifier", "fixture person", "--producer", "fixture/reasoning", "--verdict", "pass", "--summary", "Certified"]).ok, true);
  const closed2 = gdd(f.root, ["goal", "close", "--goal", g2, "--changed", "src/second.mjs", "--changed", "test/second.test.mjs"]);
  assert.equal(closed2.ok, true, JSON.stringify(closed2));
  commit(f.root, "close g2");
  const added2 = gdd(f.root, ["release", "add-goal", "--release", f.rel, "--goal", g2]);
  assert.equal(added2.ok, true, JSON.stringify(added2));
  commit(f.root, "add g2 to release");
  assert.equal(gdd(f.root, ["goal", "land", "--goal", f.goalId]).ok, true);
  const landed2 = gdd(f.root, ["goal", "land", "--goal", g2]);
  assert.equal(landed2.ok, true, JSON.stringify(landed2));
  const accepted2 = gdd(f.root, ["goal", "accept", "--goal", g2, "--approved-by", "Rodney Willis"]);
  assert.equal(accepted2.ok, true, JSON.stringify(accepted2));
  const relPath = join(f.root, `.gdd/releases/${f.rel}.json`);
  const relObj = JSON.parse(readFileSync(relPath, "utf8"));
  relObj.landed_at = relObj.created_at;
  writeFileSync(relPath, JSON.stringify(relObj, null, 2) + "\n");

  writeFileSync(join(f.root, "test/second.test.mjs"), `import test from 'node:test';\n// verifies: ${b2}\ntest('second accepted check', () => { throw new Error('b2 fail'); });\n`);
  f.head = commit(f.root, "fail both accepted checks");
  const failVerify = verifyRelease(f);
  assert.equal(failVerify.ok, true, JSON.stringify(failVerify));
  assert.ok(readBehaviorRecord(f.root, f.behaviorId).defect?.release_run);
  assert.ok(readBehaviorRecord(f.root, b2).defect?.release_run);

  // Open an unrelated active source goal and carry two non-blocking findings to f.behaviorId and b2.
  const carrySrc = gdd(f.root, [
    "goal", "start",
    "--title", "Source carrier",
    "--outcome", "Carrier tracks downstream bugs",
    "--success", "Done",
    "--from-defect", f.behaviorId,
    "--input-form", "none|Fixture reads no external input",
  ]);
  assert.equal(carrySrc.ok, true, JSON.stringify(carrySrc));
  const srcGoal = carrySrc.goal_id;
  const fa1 = gdd(f.root, ["finding", "add", "--goal", srcGoal, "--classification", "defect", "--summary", "First carried bug", "--why", "Observed failing behavior during integration run.", "--non-blocking", "--affects", "SC-0001"]);
  assert.equal(fa1.ok, true, JSON.stringify(fa1));
  const fa2 = gdd(f.root, ["finding", "add", "--goal", srcGoal, "--classification", "defect", "--summary", "Second carried bug", "--why", "Observed second failing behavior during integration run.", "--non-blocking", "--affects", "SC-0001"]);
  assert.equal(fa2.ok, true, JSON.stringify(fa2));
  const fc1 = gdd(f.root, ["finding", "carry", "--goal", srcGoal, "--node", "FIND-0001", "--to-behavior", f.behaviorId]);
  assert.equal(fc1.ok, true, JSON.stringify(fc1));
  const fc2 = gdd(f.root, ["finding", "carry", "--goal", srcGoal, "--node", "FIND-0002", "--to-behavior", b2]);
  assert.equal(fc2.ok, true, JSON.stringify(fc2));

  // Repair both tests and run passing release verify: BOTH defects and BOTH carried findings resolve!
  writeFileSync(join(f.root, "test/subject.test.mjs"), `import test from 'node:test';\n// verifies: ${f.behaviorId}\ntest('first accepted check', () => {});\n`);
  writeFileSync(join(f.root, "test/second.test.mjs"), `import test from 'node:test';\n// verifies: ${b2}\ntest('second accepted check', () => {});\n`);
  f.head = commit(f.root, "fix both accepted tests");

  const passVerify = verifyRelease(f);
  assert.equal(passVerify.ok, true, JSON.stringify(passVerify));
  assert.equal(passVerify.defects_resolved.length, 2, JSON.stringify(passVerify.defects_resolved));
  assert.equal(readBehaviorRecord(f.root, f.behaviorId).defect, undefined);
  assert.equal(readBehaviorRecord(f.root, b2).defect, undefined);

  const srcGraph = JSON.parse(readFileSync(join(f.root, `.gdd/goals/${srcGoal}/graph.json`), "utf8"));
  for (const fid of ["FIND-0001", "FIND-0002"]) {
    const node = srcGraph.nodes.find((entry) => entry.id === fid);
    assert.equal(node?.status, "resolved", JSON.stringify(node));
  }
});

// verifies: B-8d4fc5be
test("releaseFailedTestsByBehavior and releasePassedTestsByBehavior ignore legacy 1.0, incomplete, invalid, and unbound run records (Input Form 2 / Rule 17)", () => {
  const badRecords = [
    null,
    undefined,
    {},
    { schema_version: "1.0", groups: [] },
    {
      schema_version: "2.0",
      groups: [{
        invocations: [
          {
            report_validity: "invalid",
            completion: "complete",
            files: ["test/a.test.mjs"],
            instances: [{
              instance_id: "i1", parent_id: null, kind: "test", title: "x", outcome: "pass", context: [],
              binding: { status: "bound", source: { path: "test/a.test.mjs", verifies: ["B-00000001"] } },
            }],
          },
          {
            report_validity: "valid",
            completion: "incomplete",
            files: ["test/b.test.mjs"],
            instances: [{
              instance_id: "i2", parent_id: null, kind: "test", title: "y", outcome: "fail", context: [],
              binding: { status: "bound", source: { path: "test/b.test.mjs", verifies: ["B-00000002"] } },
            }],
          },
          {
            report_validity: "valid",
            completion: "complete",
            files: ["test/c.test.mjs"],
            instances: [{
              instance_id: "i3", parent_id: null, kind: "test", title: "z", outcome: "pass", context: [],
              binding: { status: "unavailable", source: null },
            }],
          },
        ],
      }],
    },
  ];
  for (const rec of badRecords) {
    assert.equal(releaseFailedTestsByBehavior(rec).size, 0);
    assert.equal(releasePassedTestsByBehavior(rec).size, 0);
  }
});

// verifies: B-8d4fc5be
test("merge next releases external carried-finding source goal write locks before mergeCommit so Verify commit leaves adopter checkout clean", (t) => {
  const f = createAcceptedMemberFixture(t, (behaviorId) =>
    `import test from 'node:test';\n// verifies: ${behaviorId}\ntest('accepted contract check', () => { throw new Error('boom'); });\n`);

  // File defect.release_run onto f.behaviorId on failing release verify.
  const failVerify = verifyRelease(f);
  assert.equal(failVerify.ok, true, JSON.stringify(failVerify));
  assert.ok(readBehaviorRecord(f.root, f.behaviorId).defect?.release_run);

  // External goal outside the release carries a finding onto f.behaviorId.
  const carrySrc = gdd(f.root, [
    "goal", "start",
    "--title", "External source carrier",
    "--outcome", "Tracks downstream defect",
    "--success", "Done",
    "--from-defect", f.behaviorId,
    "--input-form", "none|Fixture reads no external input",
  ]);
  assert.equal(carrySrc.ok, true, JSON.stringify(carrySrc));
  const srcGoal = carrySrc.goal_id;
  const fa = gdd(f.root, [
    "finding", "add",
    "--goal", srcGoal,
    "--classification", "defect",
    "--summary", "External carried defect",
    "--why", "Observed failure in release run.",
    "--non-blocking",
    "--affects", "SC-0001",
  ]);
  assert.equal(fa.ok, true, JSON.stringify(fa));
  const fc = gdd(f.root, ["finding", "carry", "--goal", srcGoal, "--node", "FIND-0001", "--to-behavior", f.behaviorId]);
  assert.equal(fc.ok, true, JSON.stringify(fc));

  // Add a second release member that repairs test/subject.test.mjs on its goal branch and closes.
  const fixMember = gdd(f.root, [
    "goal", "start",
    "--title", "Repair accepted contract test",
    "--outcome", "Restores passing release test",
    "--success", "Test passes",
    "--in", "test/subject.test.mjs",
    "--legacy-source", "test/subject.test.mjs",
    "--approved-by", "Rodney Willis",
    "--input-form", "none|Fixture reads no external input",
  ]);
  assert.equal(fixMember.ok, true, JSON.stringify(fixMember));
  const g2 = fixMember.goal_id;
  const addedMember = gdd(f.root, ["release", "add-goal", "--release", f.rel, "--goal", g2]);
  assert.equal(addedMember.ok, true, JSON.stringify(addedMember));
  commit(f.root, "carry finding and register g2 in release");

  git(f.root, "checkout", "-qb", `goal/${g2.toLowerCase()}`);
  const b2 = gdd(f.root, ["behavior", "capture", "--goal", g2, "--statement", "Helper module returns true.", "--applies-to", "src/helper.mjs"]);
  assert.equal(b2.ok, true, JSON.stringify(b2));
  writeFileSync(join(f.root, "src/helper.mjs"), `// governs: ${b2.behavior_id}\nexport function helper() { return true; }\n`);
  writeFileSync(join(f.root, "test/helper.test.mjs"), `import test from 'node:test';\n// verifies: ${b2.behavior_id}\ntest('helper contract check', () => {});\n`);
  writeFileSync(join(f.root, "test/subject.test.mjs"), `import test from 'node:test';\n// verifies: ${f.behaviorId}\ntest('accepted contract check', () => {});\n`);
  commit(f.root, "repair accepted member test");
  assert.equal(gdd(f.root, ["evidence", "record", "--goal", g2, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Passed"]).ok, true);
  assert.equal(gdd(f.root, ["test", "registry", "init", "--goal", g2, "--test", "test/helper.test.mjs::helper contract check", "--test", "test/subject.test.mjs::accepted contract check"]).ok, true);
  commit(f.root, "g2 registry");
  assert.equal(gdd(f.root, ["test", "run", "--goal", g2]).ok, true);
  assert.equal(gdd(f.root, ["evidence", "record", "--goal", g2, "--subject", g2, "--kind", "certification", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--certifier", "fixture person", "--producer", "fixture/reasoning", "--verdict", "pass", "--summary", "Certified"]).ok, true);
  const closedG2 = gdd(f.root, ["goal", "close", "--goal", g2, "--changed", "src/helper.mjs", "--changed", "test/helper.test.mjs", "--changed", "test/subject.test.mjs"]);
  assert.equal(closedG2.ok, true, JSON.stringify(closedG2));
  commit(f.root, "close g2");

  // Run merge next on the release branch; Verify commit must release all locks (including srcGoal).
  git(f.root, "checkout", "-q", `release/${f.rel.toLowerCase()}`);
  const merged = gdd(f.root, ["merge", "next", "--release", f.rel, "--approved-by", "Rodney Willis"]);
  assert.equal(merged.ok, true, JSON.stringify(merged));
  assert.equal(merged.verified?.verdict, "pass", JSON.stringify(merged));
  assert.equal(readBehaviorRecord(f.root, f.behaviorId).defect, undefined);

  const srcGraph = JSON.parse(readFileSync(join(f.root, `.gdd/goals/${srcGoal}/graph.json`), "utf8"));
  const resolvedNode = srcGraph.nodes.find((entry) => entry.id === "FIND-0001");
  assert.equal(resolvedNode?.status, "resolved", JSON.stringify(resolvedNode));

  const committedFiles = git(f.root, "show", "--name-only", "--format=", "HEAD").split("\n").filter(Boolean);
  assert.equal(committedFiles.some((filePath) => filePath.endsWith(".write.lock")), false, JSON.stringify(committedFiles));
  assert.equal(git(f.root, "status", "--porcelain"), "");
});
