/* Process designer: Rodney Willis */
// Unit and integration tests for automatic clean same-HEAD `gdd test all` reuse in `gdd release verify`.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { listGoals, validateGoal } from "../lib/audit.mjs";
import { assembleBundle } from "../lib/bundle.mjs";
import { contentDigest } from "../lib/contract.mjs";
import { fingerprint } from "../lib/core.mjs";
import { isPackedFile, unpackRecord } from "../lib/run-pack.mjs";
import { validateAgainst } from "../lib/schema.mjs";
import { testInputSnapshot } from "../lib/test-reruns.mjs";
import { authenticateCompositionChain, discoverReusableSameHeadRun, nativeRuntimeReport, sharedTestRunPath } from "../lib/testruns.mjs";
import { writeZip } from "../lib/zip.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const reporter = process.platform === "win32"
  ? new URL("../lib/node-test-reporter.mjs", import.meta.url).href
  : fileURLToPath(new URL("../lib/node-test-reporter.mjs", import.meta.url));

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  delete env.GDD_CERTIFICATION_CONFIG;
  delete env.GDD_SUITE_LOCK_HELD;
  delete env.GDD_SUITE_WAIT_SECONDS;
  return { ...env, GDD_GATES_RUNNING: "1", ...extra };
}

function gdd(workspace, args, { env = {}, now = "2026-11-28T12:00:00.000Z" } = {}) {
  const result = spawnSync(
    process.execPath,
    [controller, "--workspace", workspace, "--actor", "tester", "--now", now, ...args],
    { encoding: "utf8", env: cleanEnv(env), maxBuffer: 20 * 1024 * 1024 },
  );
  assert.ok(result.stdout, `missing stdout for ${args.join(" ")}: ${result.stderr}`);
  return { status: result.status, body: JSON.parse(result.stdout) };
}

function git(workspace, ...args) {
  const result = spawnSync("git", ["-C", workspace, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function commit(workspace, message = "fixture commit") {
  git(workspace, "add", ".");
  if (git(workspace, "status", "--short") !== "") git(workspace, "commit", "-qm", message);
  return git(workspace, "rev-parse", "HEAD");
}

function storedRecord(filePath) {
  const raw = JSON.parse(readFileSync(filePath, "utf8"));
  return isPackedFile(raw) ? unpackRecord(raw) : raw;
}

function releaseFixture(t, { markerPath = null } = {}) {
  const root = fixtureDir("gdd-releases-reuse-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "core.autocrlf", "false");
  git(root, "config", "user.name", "Fixture");
  git(root, "config", "user.email", "fixture@example.invalid");
  assert.equal(gdd(root, ["init"]).body.ok, true);

  const b = gdd(root, ["behavior", "capture", "--statement", "Rule 0 is broken.", "--defect", "defect 0"]).body;
  assert.equal(b.ok, true, JSON.stringify(b));
  const started = gdd(root, [
    "goal", "start",
    "--title", "Member 0",
    "--outcome", "Feature works",
    "--success", "SC 0 holds",
    "--slug", "member-0",
    "--from-defect", b.behavior_id,
    "--input-form", "none|Fixture goal consumes no external inputs",
  ]).body;
  assert.equal(started.ok, true, JSON.stringify(started));
  const goal = started.goal_id;
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", b.behavior_id, "--resolves-defect", "--statement", "Rule 0 holds."]).body.ok, true);
  assert.equal(gdd(root, ["evidence", "record", "--goal", goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Passed"]).body.ok, true);
  assert.equal(gdd(root, [
    "evidence", "record",
    "--goal", goal, "--subject", goal, "--kind", "certification", "--manual",
    "--approved-by", "Rodney Willis", "--basis", "verified",
    "--certifier", "fixture person", "--producer", "fixture/reasoning",
    "--verdict", "pass", "--summary", "Certified",
  ]).body.ok, true);
  preTargetedCloseFixture(root, ["goal", "close", "--goal", goal]);
  assert.equal(gdd(root, ["goal", "close", "--goal", goal]).body.ok, true);

  mkdirSync(join(root, "test"), { recursive: true });
  const touchMarker = markerPath ? `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(markerPath)}, 'suite-ran\\n');` : "";
  writeFileSync(join(root, "test/suite.test.mjs"), `import test from 'node:test';\n${touchMarker}\n// verifies: none\ntest('suite ok', () => {});\n`);
  assert.equal(gdd(root, [
    "test", "configure",
    "--pattern", "test/**",
    "--command", `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`,
    "--results", "node",
    "--approved-by", "Rodney Willis",
  ]).body.ok, true);

  const rel = gdd(root, ["release", "create", "--name", "Reuse fixture", "--goal", goal]).body.release_id;
  for (const g of [goal]) preTargetedCloseFixture(root, ["next", "--goal", g]);
  const releasePath = join(root, `.gdd/releases/${rel}.json`);
  const release = JSON.parse(readFileSync(releasePath, "utf8"));
  release.landed_at = release.created_at;
  writeFileSync(releasePath, JSON.stringify(release, null, 2) + "\n");
  const head = commit(root, "baseline");
  return { root, goal, rel, head };
}

// verifies: B-8d4fc5be, B-0136909c, B-fb64c266, B-bc95f54c
test("release verify automatically reuses newest clean same-HEAD test all run, runs pre_verify first, records reused_from, and populates --dry-run reused_run", (t) => {
  const marker = join(tmpdir(), `gdd-rel-reuse-marker-${Math.random().toString(36).slice(2)}`);
  const preVerifyMarker = join(tmpdir(), `gdd-rel-preverify-${Math.random().toString(36).slice(2)}`);
  t.after(() => { rmSync(marker, { force: true }); rmSync(preVerifyMarker, { force: true }); });
  const f = releaseFixture(t, { markerPath: marker });

  assert.equal(gdd(f.root, [
    "test", "configure",
    "--pre-verify-name", "smoke",
    "--pre-verify-command", `node -e 'require("node:fs").appendFileSync(process.argv[1], "pre\\n")' '${preVerifyMarker}'`,
    "--approved-by", "Rodney Willis",
  ]).body.ok, true);
  f.head = commit(f.root, "configure pre_verify");

  // Dry run before any test all reports ineligible.
  const dryBefore = gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "Check dry", "--dry-run"], { now: "2026-11-28T12:00:00.000Z" });
  assert.equal(dryBefore.status, 0, JSON.stringify(dryBefore.body));
  assert.deepEqual(dryBefore.body.reused_run, { eligible: false, reason: "no_same_head_run" });
  assert.equal(dryBefore.body.pre_verify_plan.length, 1);

  // Execute clean gdd test all at HEAD.
  const ta = gdd(f.root, ["test", "all"], { now: "2026-11-28T12:01:00.000Z" });
  assert.equal(ta.status, 0, JSON.stringify(ta.body));
  assert.equal(ta.body.passed, true);
  assert.equal(readFileSync(marker, "utf8").trim().split("\n").length, 1);

  // Remove local copy to exercise same-checkout <git-common-dir> fallback too.
  rmSync(join(f.root, ta.body.path), { force: true });
  const sharedTaPath = sharedTestRunPath(f.root, ta.body.id);
  assert.equal(existsSync(sharedTaPath), true);
  const taRec = storedRecord(sharedTaPath);

  // Dry run now reports reused_run eligible.
  const dryAfter = gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "Check dry", "--dry-run"], { now: "2026-11-28T12:02:00.000Z" });
  assert.equal(dryAfter.status, 0, JSON.stringify(dryAfter.body));
  assert.deepEqual(dryAfter.body.reused_run, { eligible: true, run_id: ta.body.id, commit: f.head });
  assert.equal(dryAfter.body.pre_verify_plan.length, 1);

  // Live release verify executes pre_verify, skips Phase 2 suite execution, and records reused_from.
  const verified = gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "Verify with reuse"], { now: "2026-11-28T12:03:00.000Z" });
  assert.equal(verified.status, 0, JSON.stringify(verified.body));
  assert.equal(readFileSync(preVerifyMarker, "utf8").trim().split("\n").length, 1, "Phase 1 pre_verify always runs");
  assert.equal(readFileSync(marker, "utf8").trim().split("\n").length, 1, "Phase 2 suite execution was skipped");

  const entry = verified.body.release.composition_evidence.at(-1);
  assert.equal(entry.verdict, "pass");
  assert.equal(entry.full_run.source, "gdd");
  assert.equal(entry.full_run.id_or_url, ta.body.id);
  assert.equal(entry.full_run.commit, f.head);
  assert.equal(entry.full_run.verdict, "pass");
  assert.deepEqual(entry.reused_from, {
    run_id: ta.body.id,
    kind: "all",
    commit: f.head,
    started_at: taRec.started_at,
  });
  assert.deepEqual(entry.counts, { pass: 1, fail: 0, skip: 0, todo: 0, available: true });

  // Commit controller records and confirm release ready accepts reused composition.
  commit(f.root, "commit release verify");
  const ready = gdd(f.root, ["release", "ready", "--release", f.rel], { now: "2026-11-28T12:04:00.000Z" });
  assert.equal(ready.status, 0, JSON.stringify(ready.body));
  assert.equal(ready.body.release.status, "ready");
});

// verifies: B-8d4fc5be, B-0136909c
test("release verify disqualifies reuse on newer corrupt/failing/dirty runs, env/input drift, scope mismatch, and cross-worktree fallback, and fails fast on pre_verify", (t) => {
  const marker = join(tmpdir(), `gdd-rel-disq-marker-${Math.random().toString(36).slice(2)}`);
  t.after(() => rmSync(marker, { force: true }));
  const f = releaseFixture(t, { markerPath: marker });
  const head8 = f.head.slice(0, 8);

  // Caller-supplied overrides remain refused.
  for (const flag of [["--full-run", "RUN-1"], ["--ci-run", "https://ci.example/1"], ["--verdict", "pass"], ["--path", "test"]]) {
    const refused = gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "bad", ...flag]);
    assert.equal(refused.status, 1);
    assert.equal(refused.body.code, "invalid_value");
  }

  const ta = gdd(f.root, ["test", "all"], { now: "2026-11-28T12:01:00.000Z" });
  assert.equal(ta.status, 0);
  const runCount = () => readFileSync(marker, "utf8").trim().split("\n").length;
  assert.equal(runCount(), 1);

  // Same-second or newer corrupt RUN-*-<head8>*.json disqualifies reuse on --dry-run and runs fresh on live verify.
  const corruptPath = join(f.root, `.gdd/test-runs/RUN-20261128T120100Z-${head8}-9.json`);
  writeFileSync(corruptPath, "{corrupt");
  const dryCorrupt = gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "dry", "--dry-run"], { now: "2026-11-28T12:02:00.000Z" });
  assert.equal(dryCorrupt.body.reused_run.eligible, false);
  assert.equal(dryCorrupt.body.reused_run.reason, "corrupt_run_at_head");
  rmSync(corruptPath, { force: true });

  // Environment mismatch disqualifies reuse (while ANTIGRAVITY_* remains allowed).
  const dryEnvBad = gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "dry", "--dry-run"], { env: { GDD_NON_VOLATILE: "1" } });
  assert.equal(dryEnvBad.body.reused_run.eligible, false);
  assert.equal(dryEnvBad.body.reused_run.reason, "environment_changed");

  const dryEnvAnti = gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "dry", "--dry-run"], { env: { ANTIGRAVITY_TOKEN: "ok" } });
  assert.equal(dryEnvAnti.body.reused_run.eligible, true);

  // Sibling worktree run in <git-common-dir> must not reuse across checkouts (different realpathSync(workspace)).
  const wt = fixtureDir("gdd-rel-sibling-wt-");
  t.after(() => {
    try { git(f.root, "worktree", "remove", "--force", wt); } catch { /* best-effort cleanup */ }
    rmSync(wt, { recursive: true, force: true });
  });
  rmSync(wt, { recursive: true, force: true });
  git(f.root, "worktree", "add", "--detach", wt, f.head);
  const wtRun = gdd(wt, ["test", "all"], { now: "2026-11-28T12:01:30.000Z" });
  assert.equal(wtRun.status, 0);
  const dryWt = gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "dry", "--dry-run"], { now: "2026-11-28T12:02:00.000Z" });
  assert.equal(dryWt.body.reused_run.eligible, false);
  assert.equal(dryWt.body.reused_run.reason, "environment_changed");

  // Newer failing run at HEAD disqualifies reuse even when an earlier passing run at HEAD exists.
  const passing = gdd(f.root, ["test", "all"], { now: "2026-11-28T12:03:00.000Z" });
  assert.equal(passing.status, 0);
  const newerFail = { ...storedRecord(join(f.root, passing.body.path)), id: `RUN-20261128T120330Z-${head8}` };
  newerFail.groups[0].verdict = "fail";
  newerFail.groups[0].invocations[0].verdict = "fail";
  newerFail.groups[0].invocations[0].instances.find((i) => i.kind === "test").outcome = "fail";
  newerFail.groups[0].invocations[0].runtime_counts.outcomes = { pass: 0, fail: 1, skip: 0, todo: 0 };
  writeFileSync(join(f.root, `.gdd/test-runs/${newerFail.id}.json`), JSON.stringify(newerFail));
  const dryFailing = gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "dry", "--dry-run"], { now: "2026-11-28T12:04:00.000Z" });
  assert.equal(dryFailing.body.reused_run.eligible, false);
  assert.equal(dryFailing.body.reused_run.reason, "latest_run_failed");

  // Live verify falls through to fresh execution on disqualification.
  const beforeRuns = runCount();
  const liveFresh = gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "Fresh after disqualifier"], { now: "2026-11-28T12:05:00.000Z" });
  assert.equal(liveFresh.status, 0, JSON.stringify(liveFresh.body));
  assert.equal(runCount(), beforeRuns + 1, "disqualified reuse runs full suite fresh");
  assert.equal(liveFresh.body.release.composition_evidence.at(-1).reused_from, undefined);

  // Failing --rerun-failed --dry-run omits reused_run and pre_verify_plan while emitting narrowed_preview.
  const failPath = join(f.root, `.gdd/test-runs/${liveFresh.body.release.composition_evidence.at(-1).full_run.id_or_url}.json`);
  const relFile = join(f.root, `.gdd/releases/${f.rel}.json`);
  const relJson = JSON.parse(readFileSync(relFile, "utf8"));
  const failedRec = storedRecord(failPath);
  failedRec.groups[0].verdict = "fail";
  failedRec.groups[0].invocations[0].verdict = "fail";
  failedRec.groups[0].invocations[0].instances.find((i) => i.kind === "test").outcome = "fail";
  failedRec.groups[0].invocations[0].runtime_counts.outcomes = { pass: 0, fail: 1, skip: 0, todo: 0 };
  writeFileSync(failPath, JSON.stringify(failedRec));
  rmSync(sharedTestRunPath(f.root, failedRec.id), { force: true });
  relJson.composition_evidence[0].verdict = "fail";
  relJson.composition_evidence[0].full_run.verdict = "fail";
  relJson.composition_evidence[0].counts = { pass: 0, fail: 1, skip: 0, todo: 0, available: true };
  writeFileSync(relFile, JSON.stringify(relJson, null, 2) + "\n");
  commit(f.root, "simulate failed composition entry");

  const dryRerun = gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "dry rerun", "--rerun-failed", "--dry-run"]);
  assert.equal(dryRerun.status, 0, JSON.stringify(dryRerun.body));
  assert.equal(Object.hasOwn(dryRerun.body, "reused_run"), false);
  assert.equal(Object.hasOwn(dryRerun.body, "pre_verify_plan"), false);
  assert.ok(dryRerun.body.narrowed_preview);

  // Phase 1 pre_verify failure aborts BEFORE any reuse even when a clean passing test all exists at HEAD.
  assert.equal(gdd(f.root, [
    "test", "configure",
    "--pre-verify-name", "fail-fast",
    "--pre-verify-command", "exit 7",
    "--approved-by", "Rodney Willis",
  ]).body.ok, true);
  f.head = commit(f.root, "failing pre_verify");
  assert.equal(gdd(f.root, ["test", "all"], { now: "2026-11-28T12:06:00.000Z" }).status, 0);
  const preFail = gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "blocked by pre_verify"], { now: "2026-11-28T12:07:00.000Z" });
  assert.equal(preFail.status, 1);
  assert.equal(preFail.body.code, "pre_verify_failed");

  // Remove failing pre_verify and verify dirty-run, scope-mismatch, tampered-ancestor, and cycle disqualifications.
  assert.equal(gdd(f.root, [
    "test", "configure",
    "--remove-pre-verify", "fail-fast",
    "--approved-by", "Rodney Willis",
  ]).body.ok, true);
  f.head = commit(f.root, "remove failing pre_verify");
  const cleanHead8 = f.head.slice(0, 8);
  const baseAll = gdd(f.root, ["test", "all"], { now: "2026-11-28T12:08:00.000Z" });
  assert.equal(baseAll.status, 0);
  const baseRec = storedRecord(join(f.root, baseAll.body.path));

  // Dirty newest same-HEAD run disqualifies reuse with dirty_run.
  const dirtyId = `RUN-20261128T120810Z-${cleanHead8}`;
  writeFileSync(join(f.root, `.gdd/test-runs/${dirtyId}.json`), JSON.stringify({ ...baseRec, id: dirtyId, dirty: true, inputs: null }));
  const dryDirty = gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "dry", "--dry-run"], { now: "2026-11-28T12:08:15.000Z" });
  assert.equal(dryDirty.body.reused_run.eligible, false);
  assert.equal(dryDirty.body.reused_run.reason, "dirty_run");
  rmSync(join(f.root, `.gdd/test-runs/${dirtyId}.json`), { force: true });

  // Scope mismatch on newest same-HEAD run disqualifies reuse with scope_changed.
  const scopeId = `RUN-20261128T120820Z-${cleanHead8}`;
  const scopeRec = {
    ...baseRec,
    id: scopeId,
    groups: [{ ...baseRec.groups[0], command: `${baseRec.groups[0].command} # drift` }],
  };
  writeFileSync(join(f.root, `.gdd/test-runs/${scopeId}.json`), JSON.stringify(scopeRec));
  const dryScope = gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "dry", "--dry-run"], { now: "2026-11-28T12:08:25.000Z" });
  assert.equal(dryScope.body.reused_run.eligible, false);
  assert.equal(dryScope.body.reused_run.reason, "scope_changed");
  rmSync(join(f.root, `.gdd/test-runs/${scopeId}.json`), { force: true });

  // Tampered reused_from ancestor inputs disqualify reuse with ancestor_chain_unreadable.
  const tamAncId = `RUN-20261128T120830Z-${cleanHead8}`;
  const tamChildId = `RUN-20261128T120831Z-${cleanHead8}`;
  const tamAnc = { ...baseRec, id: tamAncId, inputs: { ...baseRec.inputs, environment: "tampered-anc-env" } };
  const origInv = baseRec.groups[0].invocations[0];
  const tamChild = {
    ...baseRec,
    id: tamChildId,
    groups: [{
      ...baseRec.groups[0],
      invocations: [{
        ...origInv,
        invocation_id: `${tamChildId}:inv-1`,
        reused_from: { run_id: tamAncId, invocation_id: origInv.invocation_id },
        instances: origInv.instances.map((inst, idx) => ({ ...inst, instance_id: `${tamChildId}:inv-1:${idx + 1}` })),
      }],
    }],
  };
  writeFileSync(join(f.root, `.gdd/test-runs/${tamAncId}.json`), JSON.stringify(tamAnc));
  writeFileSync(join(f.root, `.gdd/test-runs/${tamChildId}.json`), JSON.stringify(tamChild));
  const dryTamAnc = gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "dry", "--dry-run"], { now: "2026-11-28T12:08:35.000Z" });
  assert.equal(dryTamAnc.body.reused_run.eligible, false);
  assert.equal(dryTamAnc.body.reused_run.reason, "ancestor_chain_unreadable");

  // Vitest 4 bundle-only upgrade retained run (group.results === "vitest", reused_from) authenticates in both
  // authenticateCompositionChain and discoverReusableSameHeadRun.
  const processRoot = fileURLToPath(new URL("../", import.meta.url));
  const upgRoot = fixtureDir("gdd-rel-vitest-upgrade-");
  const upgArchives = fixtureDir("gdd-rel-vitest-archives-");
  t.after(() => {
    rmSync(upgRoot, { recursive: true, force: true });
    rmSync(upgArchives, { recursive: true, force: true });
  });
  git(upgRoot, "init", "--quiet", "--initial-branch=main");
  git(upgRoot, "config", "user.email", "rodney@example.invalid");
  git(upgRoot, "config", "user.name", "Rodney Willis");
  git(upgRoot, "config", "core.autocrlf", "false");
  writeFileSync(join(upgRoot, "package.json"), JSON.stringify({ name: "upg-fixture", type: "module", scripts: { test: "vitest run" } }));
  mkdirSync(join(upgRoot, "node_modules/vitest"), { recursive: true });
  writeFileSync(join(upgRoot, "node_modules/vitest/package.json"), JSON.stringify({ name: "vitest", version: "4.1.11" }));
  writeFileSync(join(upgRoot, "node_modules/vitest/vitest.mjs"), "// stub\n");
  mkdirSync(join(upgRoot, "src"), { recursive: true });
  writeFileSync(join(upgRoot, "src/app.test.mjs"), "// verifies: none -- vitest upgrade fixture\nexport const ok = true;\n");
  const bundleFiles = assembleBundle(processRoot);
  const manifest = {
    schema_version: "1.0",
    name: "gdd",
    version: "13.0.0",
    previous_version: "12.0.0",
    source_commit: null,
    source_dirty: false,
    content_digest: { algorithm: "sha256", value: "0".repeat(64) },
    contract_digest: "0".repeat(64),
    contract_diff: { required_bump: "patch", added: [], removed: [], changed: [] },
  };
  const installBundle = (ver) => {
    manifest.version = ver;
    bundleFiles[".gdd-controller/manifests/bundle.json"] = Buffer.from(JSON.stringify(manifest));
    manifest.content_digest.value = contentDigest(bundleFiles);
    bundleFiles[".gdd-controller/manifests/bundle.json"] = Buffer.from(JSON.stringify(manifest));
    const zipPath = join(upgArchives, `${ver}.zip`);
    writeZip(zipPath, bundleFiles);
    assert.equal(gdd(upgRoot, ["install", "--target", upgRoot, "--from", zipPath]).status, 0);
    return commit(upgRoot, `install ${ver}`);
  };
  installBundle("13.0.0");
  assert.equal(gdd(upgRoot, ["init"]).status, 0);
  rmSync(join(upgRoot, ".gdd/tests.json"), { force: true });
  assert.equal(gdd(upgRoot, ["test", "configure", "--pattern", "src/**/*.test.mjs", "--coarse-command", "npm test", "--results", "exit", "--approved-by", "Rodney Willis"]).status, 0);
  const commitV1 = commit(upgRoot, "configure vitest");
  const isBookkeeping = (p) => p === ".gdd/context.json" || p.startsWith(".gdd/test-runs/") || p.startsWith(".gdd/goals/") || p.startsWith(".gdd/sessions/") || p.startsWith(".gdd/releases/");
  const snapV1 = testInputSnapshot(upgRoot, isBookkeeping);
  bundleFiles[".gdd-controller/lib/core.mjs"] = Buffer.concat([bundleFiles[".gdd-controller/lib/core.mjs"], Buffer.from("\n// bundle upgrade marker\n")]);
  const commitV2 = installBundle("13.0.1");
  const snapV2 = testInputSnapshot(upgRoot, isBookkeeping);
  const vParentId = `RUN-20261128T120900Z-${commitV1.slice(0, 8)}`;
  const vChildId = `RUN-20261128T120905Z-${commitV2.slice(0, 8)}`;
  const vLeafBase = { cwd: realpathSync(upgRoot), cli: realpathSync(join(upgRoot, "node_modules/vitest/vitest.mjs")), args: ["run"] };
  const vLeafId = fingerprint(vLeafBase);
  const vTestIdentity = { leaf: vLeafId, file: "src/app.test.mjs", project: "default", name: "ok" };
  const vObs = {
    plan: [{ id: vLeafId, ...vLeafBase }],
    file_inventory_complete: true,
    full_files: [{ leaf: vLeafId, file: "src/app.test.mjs", project: "default" }],
    complete: true,
    tests: [{ id: fingerprint(vTestIdentity), ...vTestIdentity, outcome: "pass", isolated: true }],
  };
  const vScopeFp = fingerprint({ pattern: "src/**/*.test.mjs", command: "npm test", results: "exit", files: ["src/app.test.mjs"], names: ".*" });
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
    binding: { status: "unavailable", reason: "runner reported a result without a source registration", candidates: [], source: null },
  });
  const vCounts = { leaves: 1, containers: 0, outcomes: { pass: 1, fail: 0, skip: 0, todo: 0 }, attribution: { bound: 0, unavailable: 1, ambiguous: 0, invalid: 0 } };
  const vParent = {
    schema_version: "2.0",
    id: vParentId,
    kind: "all",
    commit: commitV1,
    dirty: false,
    started_at: "2026-11-28T12:09:00.000Z",
    duration_ms: 10,
    unconfigured: [],
    static_annotation_coverage: { declarations: 1, annotated: 1, unannotated: 0, explicit_none: 0, diagnostics: [] },
    inputs: snapV1,
    selected_tests: 1,
    total_tests: 1,
    total_from_run: null,
    groups: [{
      pattern: "src/**/*.test.mjs",
      command: "npm test",
      results: "vitest",
      completion: "complete",
      verdict: "pass",
      invocations: [{
        invocation_id: `${vParentId}:inv-1`,
        files: ["src/app.test.mjs"],
        command: "npm test",
        scope_fingerprint: vScopeFp,
        exit_code: 0,
        signal: null,
        completion: "complete",
        report_validity: "valid",
        reasons: [],
        verdict: "pass",
        instances: [vInst(`${vParentId}:inv-1`)],
        runtime_counts: vCounts,
        native_observation: vObs,
      }],
    }],
  };
  const vChild = {
    ...vParent,
    id: vChildId,
    commit: commitV2,
    started_at: "2026-11-28T12:09:05.000Z",
    inputs: snapV2,
    groups: [{
      ...vParent.groups[0],
      invocations: [{
        ...vParent.groups[0].invocations[0],
        invocation_id: `${vChildId}:inv-1`,
        instances: [vInst(`${vChildId}:inv-1`)],
        runtime_counts: vCounts,
        reused_from: { run_id: vParentId, invocation_id: `${vParentId}:inv-1` },
      }],
    }],
  };
  mkdirSync(join(upgRoot, ".gdd/test-runs"), { recursive: true });
  writeFileSync(join(upgRoot, `.gdd/test-runs/${vParentId}.json`), JSON.stringify(vParent));
  writeFileSync(join(upgRoot, `.gdd/test-runs/${vChildId}.json`), JSON.stringify(vChild));
  authenticateCompositionChain({ workspace: upgRoot, processRoot }, vChild);
  const upgReuse = discoverReusableSameHeadRun({ workspace: upgRoot, processRoot }, commitV2);
  assert.equal(upgReuse.eligible, true, JSON.stringify(upgReuse));
  assert.equal(upgReuse.record.id, vChildId);
});

function gddWithFault(workspace, args, faultTarget, { now = "2026-11-28T12:00:00.000Z" } = {}) {
  const preload = [
    "--import",
    `data:text/javascript,${encodeURIComponent(`import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module'; const rename=fs.renameSync; let fired=false; fs.renameSync=(from,to,...rest)=>{if(!fired && String(to)===${JSON.stringify(faultTarget)}){fired=true;throw new Error('injected release verify write failure');}return rename(from,to,...rest);}; syncBuiltinESMExports();`)}`,
  ];
  const result = spawnSync(
    process.execPath,
    [...preload, controller, "--workspace", workspace, "--actor", "tester", "--now", now, ...args],
    { encoding: "utf8", env: cleanEnv(), maxBuffer: 20 * 1024 * 1024 },
  );
  assert.ok(result.stdout, `missing stdout for ${args.join(" ")}: ${result.stderr}`);
  return { status: result.status, body: JSON.parse(result.stdout) };
}

function seedMemberChangedPathsAndBehaviors(root, goalId, changedPaths, governingBehaviors) {
  const graphPath = join(root, `.gdd/goals/${goalId}/graph.json`);
  const graph = JSON.parse(readFileSync(graphPath, "utf8"));
  const at = graph.nodes[0].created_at;
  graph.nodes = graph.nodes.filter((n) => n.id !== "SRC-0001");
  if (changedPaths.length) {
    graph.nodes.push({
      id: "SRC-0001",
      type: "source_change",
      title: changedPaths[0],
      status: "done",
      attributes: { paths: changedPaths },
      created_at: at,
      updated_at: at,
    });
    graph.next_sequences.SRC = Math.max(graph.next_sequences.SRC || 1, 2);
  }
  writeFileSync(graphPath, JSON.stringify(graph, null, 2) + "\n");
  if (governingBehaviors !== null) {
    const eventsPath = join(root, `.gdd/goals/${goalId}/events.jsonl`);
    const events = readFileSync(eventsPath, "utf8").trim().split("\n").map(JSON.parse);
    events.findLast((e) => e.type === "goal.satisfied").payload.governing_behaviors = governingBehaviors;
    writeFileSync(eventsPath, events.map((e) => JSON.stringify(e)).join("\n") + "\n");
  }
}

function makeClosedMemberGoal(root, { slug, title, appliesTo, behaviorStatement, changedPaths = [], outcomes = null, supportsOutcome = null, accept = false, risk = "lightweight" }) {
  const cap = gdd(root, [
    "behavior", "capture",
    "--statement", `${behaviorStatement} broken.`,
    "--applies-to", appliesTo,
    "--defect", `${slug} defect`,
    ...(supportsOutcome ? ["--supports", supportsOutcome] : []),
  ]).body;
  assert.equal(cap.ok, true, JSON.stringify(cap));
  const outcomeArgs = outcomes?.length
    ? outcomes.flatMap((id) => ["--outcome-id", id])
    : supportsOutcome
      ? ["--technical", `Technical fixture goal for ${slug}`]
      : [];
  const started = gdd(root, [
    "goal", "start",
    "--title", title,
    "--outcome", `Outcome for ${slug}`,
    "--success", `SC for ${slug}`,
    "--slug", slug,
    "--risk", risk,
    "--from-defect", cap.behavior_id,
    "--input-form", "none|Fixture goal consumes no external inputs",
    ...outcomeArgs,
  ]).body;
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", cap.behavior_id, "--resolves-defect", "--statement", behaviorStatement]).body.ok, true);
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Passed"]).body.ok, true);
  if (risk !== "lightweight") {
    assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "independent_review", "--verdict", "pass", "--summary", "Reviewed"]).body.ok, true);
  }
  assert.equal(gdd(root, [
    "evidence", "record",
    "--goal", goalId, "--subject", goalId, "--kind", "certification", "--manual",
    "--approved-by", "Rodney Willis", "--basis", "verified",
    "--certifier", "fixture person", "--producer", "fixture/reasoning",
    "--verdict", "pass", "--summary", "Certified",
  ]).body.ok, true);
  preTargetedCloseFixture(root, ["goal", "close", "--goal", goalId]);
  assert.equal(gdd(root, ["goal", "close", "--goal", goalId, "--json"]).body.ok, true);
  if (accept) {
    const gPath = join(root, `.gdd/goals/${goalId}/goal.json`);
    const gJson = JSON.parse(readFileSync(gPath, "utf8"));
    gJson.landed_at = gJson.updated_at;
    writeFileSync(gPath, JSON.stringify(gJson, null, 2) + "\n");
    assert.equal(gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Rodney Willis"]).body.ok, true);
  }
  return { goalId, behaviorId: cap.behavior_id, changedPaths };
}

function setupHybridReleaseFixture(t, { kind = null, memberConfigs = [], withOutcomes = false } = {}) {
  const root = fixtureDir("gdd-hybrid-routing-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "core.autocrlf", "false");
  git(root, "config", "user.name", "Fixture");
  git(root, "config", "user.email", "fixture@example.invalid");
  assert.equal(gdd(root, ["init"]).body.ok, true);

  let outcomeIds = [];
  if (withOutcomes) {
    const area = gdd(root, ["area", "propose", "--name", "Release Routing", "--description", "Release failure routing area"]).body;
    assert.equal(area.ok, true, JSON.stringify(area));
    assert.equal(gdd(root, ["area", "confirm", "--area", area.area_id, "--approved-by", "Rodney Willis"]).body.ok, true);
    const out1 = gdd(root, ["outcome", "propose", "--area", area.area_id, "--statement", "First routing outcome holds for users."]).body;
    assert.equal(out1.ok, true, JSON.stringify(out1));
    assert.equal(gdd(root, ["outcome", "confirm", "--outcome", out1.outcome_id, "--approved-by", "Rodney Willis"]).body.ok, true);
    const out2 = gdd(root, ["outcome", "propose", "--area", area.area_id, "--statement", "Second routing outcome holds for users."]).body;
    assert.equal(out2.ok, true, JSON.stringify(out2));
    assert.equal(gdd(root, ["outcome", "confirm", "--outcome", out2.outcome_id, "--approved-by", "Rodney Willis"]).body.ok, true);
    outcomeIds = [out1.outcome_id, out2.outcome_id];
  }

  const members = memberConfigs.map((cfg) => makeClosedMemberGoal(root, {
    ...cfg,
    supportsOutcome: outcomeIds[0] || null,
    outcomes: cfg.outcomes === true ? outcomeIds : Array.isArray(cfg.outcomes) ? cfg.outcomes : null,
  }));

  const relRes = gdd(root, [
    "release", "create",
    "--name", "Hybrid routing fixture",
    ...(kind ? ["--kind", kind] : []),
    ...members.flatMap((m) => ["--goal", m.goalId]),
  ]).body;
  assert.equal(relRes.ok, true, JSON.stringify(relRes));
  const rel = relRes.release_id;

  for (const m of members) {
    if (!m.accept) preTargetedCloseFixture(root, ["next", "--goal", m.goalId]);
    const gPath = join(root, `.gdd/goals/${m.goalId}/goal.json`);
    const gJson = JSON.parse(readFileSync(gPath, "utf8"));
    gJson.landed_at = gJson.updated_at;
    writeFileSync(gPath, JSON.stringify(gJson, null, 2) + "\n");
  }
  const relPath = join(root, `.gdd/releases/${rel}.json`);
  const relJson = JSON.parse(readFileSync(relPath, "utf8"));
  relJson.landed_at = relJson.created_at;
  writeFileSync(relPath, JSON.stringify(relJson, null, 2) + "\n");

  for (let i = 0; i < members.length; i++) {
    const m = members[i];
    const cfg = memberConfigs[i];
    const gov = cfg.governingBehaviors ? cfg.governingBehaviors(members) : [m.behaviorId];
    seedMemberChangedPathsAndBehaviors(root, m.goalId, cfg.changedPaths || [], gov);
  }

  return { root, rel, members, outcomeIds };
}

// verifies: B-8d4fc5be, B-5d9ebcff
test("hybrid release verify routes single-owner failures across Cases 3/4/5 using release.order, keeps non-owners satisfied with attribution_notes, bounds defect work items, and files accepted defects orthogonally", (t) => {
  const f = setupHybridReleaseFixture(t, {
    memberConfigs: [
      { slug: "prod-owner", title: "Prod Owner", appliesTo: "src/roles", behaviorStatement: "Role directory behavior holds.", changedPaths: ["src/roles/coder.mjs", ".gdd/notes.json", "test/case3.test.mjs"] },
      { slug: "test-early", title: "Test Early", appliesTo: "src/other-a.mjs", behaviorStatement: "Early rule holds.", changedPaths: ["test/case3.test.mjs", "test/case4.test.mjs", "test/case4-behavior.test.mjs"] },
      { slug: "test-late", title: "Test Late", appliesTo: "src/other-b.mjs", behaviorStatement: "Late rule holds.", changedPaths: ["test/case4.test.mjs"] },
      { slug: "beh-early", title: "Beh Early", appliesTo: "src/other-c.mjs", behaviorStatement: "Beh early holds.", changedPaths: [] },
      { slug: "beh-late", title: "Beh Late", appliesTo: "src/other-d.mjs", behaviorStatement: "Beh late holds.", changedPaths: [], governingBehaviors: (ms) => [ms[3].behaviorId, ms[4].behaviorId] },
      { slug: "accepted-m", title: "Accepted Member", appliesTo: "src/acc.mjs", behaviorStatement: "Accepted rule holds.", accept: true, changedPaths: [] },
    ],
  });
  const [prodOwner, testEarly, testLate, behEarly, behLate, acceptedMember] = f.members;
  const case4ExtraBehavior = gdd(f.root, [
    "behavior", "capture", "--statement", "Case 4 standalone behavior rule holds.", "--applies-to", "src/case4-only.mjs",
  ]).body.behavior_id;

  // Order testEarly AFTER testLate in release.order so release.order reverses goal_ids order for Case 4!
  assert.equal(gdd(f.root, ["release", "order", "--release", f.rel, "--goal", testEarly.goalId, "--after", testLate.goalId]).body.ok, true);

  mkdirSync(join(f.root, "test"), { recursive: true });
  writeFileSync(join(f.root, "test/case3.test.mjs"),
    `import test from 'node:test';\n// verifies: ${prodOwner.behaviorId}, ${acceptedMember.behaviorId}\ntest('case3 failure one', () => { throw new Error('c3-1'); });\n// verifies: ${prodOwner.behaviorId}\ntest('case3 failure two', () => { throw new Error('c3-2'); });\n`);
  writeFileSync(join(f.root, "test/case4.test.mjs"),
    `import test from 'node:test';\n// verifies: none -- Case 4 test-file-only conflict\ntest('case4 failure', () => { throw new Error('c4'); });\n`);
  writeFileSync(join(f.root, "test/case4-behavior.test.mjs"),
    `import test from 'node:test';\n// verifies: ${case4ExtraBehavior}\ntest('case4 behavior failure', () => { throw new Error('c4-beh'); });\n`);
  writeFileSync(join(f.root, "test/case5.test.mjs"),
    `import test from 'node:test';\n// verifies: ${behEarly.behaviorId}\ntest('case5 failure', () => { throw new Error('c5'); });\n`);
  assert.equal(gdd(f.root, [
    "test", "configure",
    "--pattern", "test/**",
    "--command", `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`,
    "--results", "node",
    "--approved-by", "Rodney Willis",
  ]).body.ok, true);
  commit(f.root, "seed hybrid single-owner test suite");

  const res = gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "Verify hybrid single-owner"]).body;
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.repair_goal, null);

  // Reopened: prodOwner (Case 3, even though testEarly also edited test/case3.test.mjs),
  // testEarly (Case 4, latest in topological release.order after testLate),
  // behLate (Case 5, latest in landing order after behEarly).
  assert.deepEqual(res.reopened.map((r) => r.goal_id), [prodOwner.goalId, testEarly.goalId, behLate.goalId]);
  assert.deepEqual(res.reopened.find((r) => r.goal_id === testEarly.goalId)?.behaviors, [case4ExtraBehavior]);
  assert.deepEqual(res.unrouted, [], "Case 4 test-editor behavior failure must not be duplicated into unrouted");

  // At most ONE defect work item per owner, even when prodOwner had TWO failing tests, and ONE blocking finding per failing test.
  const prodGraph = JSON.parse(readFileSync(join(f.root, `.gdd/goals/${prodOwner.goalId}/graph.json`), "utf8"));
  const prodDefectWorks = prodGraph.nodes.filter((n) => n.type === "work_item" && n.attributes?.kind === "defect");
  const prodFindings = prodGraph.nodes.filter((n) => n.type === "finding" && n.attributes?.classification === "verification_failure");
  assert.equal(prodDefectWorks.length, 1, "at most 1 defect work item per owner per run");
  assert.equal(prodFindings.length, 2, "one blocking verification_failure finding per failing test");

  // Non-reopened satisfied members remain satisfied and receive attribution_notes.
  for (const nonOwner of [testLate, behEarly]) {
    assert.equal(gdd(f.root, ["status", "--goal", nonOwner.goalId, "--json"]).body.status, "satisfied");
  }
  assert.equal(gdd(f.root, ["status", "--goal", acceptedMember.goalId, "--json"]).body.status, "accepted");
  assert.deepEqual(res.defects_filed, [{ behavior_id: acceptedMember.behaviorId, goal_ids: [acceptedMember.goalId] }]);
  assert.deepEqual(res.attribution_notes, [
    {
      goal_id: behEarly.goalId,
      owner_goal_id: behLate.goalId,
      reason: "single_owner_routed",
      failing_behaviors: [behEarly.behaviorId],
      failing_tests: ["case5 failure"],
    },
    {
      goal_id: testLate.goalId,
      owner_goal_id: testEarly.goalId,
      reason: "single_owner_routed",
      failing_behaviors: [],
      failing_tests: ["case4 failure"],
    },
  ]);

  // Verify release.verified event on a member carries the exact attribution_notes too.
  const relEvents = readFileSync(join(f.root, `.gdd/goals/${testLate.goalId}/events.jsonl`), "utf8").trim().split("\n").map(JSON.parse);
  const verifiedEvt = relEvents.findLast((e) => e.type === "release.verified");
  assert.deepEqual(verifiedEvt.payload.attribution_notes, res.attribution_notes);
});

// verifies: B-8d4fc5be, B-5d9ebcff
test("hybrid release verify consolidates Case 2 shared production overlaps into one bounded release_repair goal with outcomes/technical mutex, release.order sorting, disjoint Route B coexistence, and replay idempotency", (t) => {
  // Part A: With outcomes present on overlapping members -> outcomes set, technical omitted.
  const f = setupHybridReleaseFixture(t, {
    withOutcomes: true,
    memberConfigs: [
      { slug: "overlap-a", title: "Overlap A", appliesTo: "src/shared", behaviorStatement: "Shared dir rule holds.", changedPaths: ["src/shared/core.mjs", ".gdd/ignored.json"], outcomes: true, risk: "medium" },
      { slug: "overlap-b", title: "Overlap B", appliesTo: "src/shared/*.mjs", behaviorStatement: "Shared glob rule holds.", changedPaths: ["src/shared/util.mjs"], outcomes: true },
      { slug: "test-only", title: "Test Only", appliesTo: "src/testonly.mjs", behaviorStatement: "Test only rule holds.", changedPaths: ["test/overlap.test.mjs"], outcomes: true },
      { slug: "disjoint-d", title: "Disjoint D", appliesTo: "src/disjoint.mjs", behaviorStatement: "Disjoint rule holds.", changedPaths: ["src/disjoint.mjs"], outcomes: true },
    ],
  });
  const [overlapA, overlapB, testOnly, disjointD] = f.members;
  // Give overlapA an extra single-owner behavior on src/only-a.mjs so we also test folding a Case 3 failure into repair_goal.
  const extraCap = gdd(f.root, [
    "behavior", "capture",
    "--statement", "OverlapA-only production rule holds.",
    "--applies-to", "src/only-a.mjs",
    "--supports", f.outcomeIds[0],
  ]).body;
  assert.equal(extraCap.ok, true, JSON.stringify(extraCap));
  seedMemberChangedPathsAndBehaviors(f.root, overlapA.goalId, ["src/shared/core.mjs", "src/only-a.mjs", ".gdd/ignored.json"], [overlapA.behaviorId, extraCap.behavior_id]);

  mkdirSync(join(f.root, "test"), { recursive: true });
  writeFileSync(join(f.root, "test/overlap.test.mjs"),
    `import test from 'node:test';\n// verifies: ${overlapA.behaviorId}, ${overlapB.behaviorId}\ntest('shared overlap failure', () => { throw new Error('overlap'); });\n// verifies: ${extraCap.behavior_id}\ntest('folded single failure', () => { throw new Error('folded'); });\n`);
  writeFileSync(join(f.root, "test/disjoint.test.mjs"),
    `import test from 'node:test';\n// verifies: ${disjointD.behaviorId}\ntest('disjoint failure', () => { throw new Error('disjoint'); });\n`);
  assert.equal(gdd(f.root, [
    "test", "configure",
    "--pattern", "test/**",
    "--command", `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`,
    "--results", "node",
    "--approved-by", "Rodney Willis",
  ]).body.ok, true);
  const head = commit(f.root, "seed Case 2 overlap suite");

  const res = gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "Verify Case 2"]).body;
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.ok(res.repair_goal, "Route C must emit repair_goal");
  const repairId = res.repair_goal.goal_id;
  assert.match(repairId, /^GOAL-\d{4}-\d{2}-release-repair-/);

  // Overlapping members + testOnly stay satisfied; folded Route B failure on overlapA does NOT reopen overlapA!
  // Only disjointD is reopened via Route B.
  assert.deepEqual(res.reopened.map((r) => r.goal_id), [disjointD.goalId]);
  for (const kept of [overlapA, overlapB, testOnly]) {
    assert.equal(gdd(f.root, ["status", "--goal", kept.goalId, "--json"]).body.status, "satisfied");
  }
  assert.equal(gdd(f.root, ["status", "--goal", disjointD.goalId, "--json"]).body.status, "blocked");

  // Validate repair goal record, graph, events, and audit.
  const repairGoal = JSON.parse(readFileSync(join(f.root, `.gdd/goals/${repairId}/goal.json`), "utf8"));
  const repairGraph = JSON.parse(readFileSync(join(f.root, `.gdd/goals/${repairId}/graph.json`), "utf8"));
  const repairEvents = readFileSync(join(f.root, `.gdd/goals/${repairId}/events.jsonl`), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(repairGoal.status, "active");
  assert.equal(repairGoal.branch, `goal/${repairId.toLowerCase()}`);
  assert.equal(repairGoal.integration_branch, `release/${f.rel.toLowerCase()}`);
  assert.equal(repairGoal.base_commit, head);
  assert.equal(repairGoal.test_registry_required, true);
  assert.equal(repairGoal.certification_required, true);
  assert.equal(repairGoal.risk.level, "medium", "max risk across overlapping members");
  assert.equal(repairGoal.authority.autonomous, undefined, "does not inherit human autonomous grant");
  assert.equal(repairGoal.input_forms_none, "Bounded release integration defect repair driven by failing controller verification tests");
  assert.deepEqual(repairGoal.outcomes, [...f.outcomeIds].sort());
  assert.equal(repairGoal.technical, undefined);
  assert.deepEqual(repairGoal.origin.release_repair, {
    release_id: f.rel,
    run_id: res.release.composition_evidence.at(-1).full_run.id_or_url,
    commit: head,
    overlapping_goal_ids: [overlapA.goalId, overlapB.goalId],
  });
  assert.deepEqual(validateAgainst(join(fileURLToPath(new URL("..", import.meta.url))), "goal.schema.json", repairGoal, "goal.json"), []);
  assert.deepEqual(validateAgainst(join(fileURLToPath(new URL("..", import.meta.url))), "graph.schema.json", repairGraph, "graph.json"), []);
  assert.equal(validateGoal(fileURLToPath(new URL("..", import.meta.url)), f.root, repairId, true).passed, true);
  assert.equal(gdd(f.root, ["next", "--goal", repairId, "--json"]).body.action, "repair_finding");
  assert.equal(existsSync(join(f.root, `.gdd/goals/${repairId}/goal.md`)), true);
  assert.deepEqual(repairEvents.map((e) => e.type), ["goal.created", "work.added", "finding.recorded", "release.verified"]);

  // Release order edges added and sorted deterministically.
  assert.equal(res.release.goal_ids.includes(repairId), true);
  assert.deepEqual(res.release.order.map((e) => [e.goal, e.after]), [
    [repairId, overlapA.goalId],
    [repairId, overlapB.goalId],
  ].sort((l, r) => l[0].localeCompare(r[0]) || l[1].localeCompare(r[1])));

  // Attribution notes cover overlapA, overlapB, and testOnly under consolidated_into_release_repair.
  assert.deepEqual(res.attribution_notes, [
    {
      goal_id: overlapA.goalId,
      owner_goal_id: repairId,
      reason: "consolidated_into_release_repair",
      failing_behaviors: [extraCap.behavior_id, overlapA.behaviorId, overlapB.behaviorId].sort(),
      failing_tests: ["folded single failure", "shared overlap failure"],
    },
    {
      goal_id: overlapB.goalId,
      owner_goal_id: repairId,
      reason: "consolidated_into_release_repair",
      failing_behaviors: [overlapA.behaviorId, overlapB.behaviorId].sort(),
      failing_tests: ["shared overlap failure"],
    },
    {
      goal_id: testOnly.goalId,
      owner_goal_id: repairId,
      reason: "consolidated_into_release_repair",
      failing_behaviors: [extraCap.behavior_id, overlapA.behaviorId, overlapB.behaviorId].sort(),
      failing_tests: ["folded single failure", "shared overlap failure"],
    },
  ]);

  // Same-HEAD replay creates no duplicate repair goal.
  const goalCountBeforeReplay = listGoals(f.root).length;
  const replay = gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "Verify Case 2"]).body;
  assert.equal(replay.replayed, true, JSON.stringify(replay));
  assert.equal(listGoals(f.root).length, goalCountBeforeReplay);

  // Part B: Without outcomes on overlapping members -> technical set, outcomes omitted.
  const fTech = setupHybridReleaseFixture(t, {
    withOutcomes: false,
    memberConfigs: [
      { slug: "tech-a", title: "Tech A", appliesTo: "src/tech.mjs", behaviorStatement: "Tech rule A holds.", changedPaths: ["src/tech.mjs"] },
      { slug: "tech-b", title: "Tech B", appliesTo: "src/tech.mjs", behaviorStatement: "Tech rule B holds.", changedPaths: ["src/tech.mjs"] },
    ],
  });
  mkdirSync(join(fTech.root, "test"), { recursive: true });
  writeFileSync(join(fTech.root, "test/tech.test.mjs"),
    `import test from 'node:test';\n// verifies: ${fTech.members[0].behaviorId}\ntest('tech overlap', () => { throw new Error('tech'); });\n`);
  assert.equal(gdd(fTech.root, [
    "test", "configure",
    "--pattern", "test/**",
    "--command", `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`,
    "--results", "node",
    "--approved-by", "Rodney Willis",
  ]).body.ok, true);
  commit(fTech.root, "seed technical Case 2 suite");
  const techRes = gdd(fTech.root, ["release", "verify", "--release", fTech.rel, "--summary", "Verify technical Case 2"]).body;
  assert.equal(techRes.ok, true, JSON.stringify(techRes));
  const techRepair = JSON.parse(readFileSync(join(fTech.root, `.gdd/goals/${techRes.repair_goal.goal_id}/goal.json`), "utf8"));
  assert.equal(techRepair.outcomes, undefined);
  assert.equal(techRepair.technical.reason, "Resolve multi-goal integration regression between satisfied release members");
});

// verifies: B-8d4fc5be, B-5d9ebcff
test("ready release reverts to planned with landing cleared on Route B or Route C failure while complete batch retains complete status, and Case 1 accepted-only records release findings", (t) => {
  // 1. Ready release reverts to planned on Route C repair_goal creation.
  const fReadyC = setupHybridReleaseFixture(t, {
    kind: "release",
    memberConfigs: [
      { slug: "rc-a", title: "RC A", appliesTo: "src/rc.mjs", behaviorStatement: "RC A holds.", changedPaths: ["src/rc.mjs"] },
      { slug: "rc-b", title: "RC B", appliesTo: "src/rc.mjs", behaviorStatement: "RC B holds.", changedPaths: ["src/rc.mjs"] },
    ],
  });
  mkdirSync(join(fReadyC.root, "test"), { recursive: true });
  writeFileSync(join(fReadyC.root, "test/rc.test.mjs"), "import test from 'node:test';\n// verifies: none -- passing initial verify\ntest('rc ok', () => {});\n");
  assert.equal(gdd(fReadyC.root, ["test", "configure", "--pattern", "test/**", "--command", `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`, "--results", "node", "--approved-by", "Rodney Willis"]).body.ok, true);
  commit(fReadyC.root, "passing ready release");
  assert.equal(gdd(fReadyC.root, ["release", "verify", "--release", fReadyC.rel, "--summary", "Pass before ready"]).body.ok, true);
  commit(fReadyC.root, "commit pass");
  assert.equal(gdd(fReadyC.root, ["release", "ready", "--release", fReadyC.rel]).body.release.status, "ready");
  writeFileSync(join(fReadyC.root, "test/rc.test.mjs"), `import test from 'node:test';\n// verifies: ${fReadyC.members[0].behaviorId}\ntest('rc overlap fail', () => { throw new Error('fail'); });\n`);
  commit(fReadyC.root, "break ready release with overlap");
  const rcFailed = gdd(fReadyC.root, ["release", "verify", "--release", fReadyC.rel, "--summary", "Fail on ready release"]).body;
  assert.equal(rcFailed.ok, true, JSON.stringify(rcFailed));
  assert.ok(rcFailed.repair_goal);
  assert.equal(rcFailed.release.status, "planned");
  assert.equal(rcFailed.release.landed_at, undefined);
  assert.ok(rcFailed.changes.includes(`~release ${fReadyC.rel} ready -> planned`), JSON.stringify(rcFailed.changes));

  // 2. Ready release reverts to planned on Route B single-owner reopening.
  const fReadyB = setupHybridReleaseFixture(t, {
    kind: "release",
    memberConfigs: [
      { slug: "rb-a", title: "RB A", appliesTo: "src/rb.mjs", behaviorStatement: "RB A holds.", changedPaths: ["src/rb.mjs"] },
    ],
  });
  mkdirSync(join(fReadyB.root, "test"), { recursive: true });
  writeFileSync(join(fReadyB.root, "test/rb.test.mjs"), "import test from 'node:test';\n// verifies: none -- passing initial verify\ntest('rb ok', () => {});\n");
  assert.equal(gdd(fReadyB.root, ["test", "configure", "--pattern", "test/**", "--command", `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`, "--results", "node", "--approved-by", "Rodney Willis"]).body.ok, true);
  commit(fReadyB.root, "passing ready release B");
  assert.equal(gdd(fReadyB.root, ["release", "verify", "--release", fReadyB.rel, "--summary", "Pass B"]).body.ok, true);
  commit(fReadyB.root, "commit pass B");
  assert.equal(gdd(fReadyB.root, ["release", "ready", "--release", fReadyB.rel]).body.release.status, "ready");
  writeFileSync(join(fReadyB.root, "test/rb.test.mjs"), `import test from 'node:test';\n// verifies: ${fReadyB.members[0].behaviorId}\ntest('rb fail', () => { throw new Error('fail'); });\n`);
  commit(fReadyB.root, "break ready release B");
  const rbFailed = gdd(fReadyB.root, ["release", "verify", "--release", fReadyB.rel, "--summary", "Fail B", "--operation-id", "op-ready-b-verify"]).body;
  assert.equal(rbFailed.ok, true, JSON.stringify(rbFailed));
  assert.equal(rbFailed.applied, true, JSON.stringify(rbFailed));
  assert.equal(rbFailed.reopened.length, 1);
  assert.equal(rbFailed.release.status, "planned");
  assert.equal(rbFailed.release.landed_at, undefined);
  const rbEvents = readFileSync(join(fReadyB.root, `.gdd/goals/${fReadyB.members[0].goalId}/events.jsonl`), "utf8").trim().split("\n").map(JSON.parse);
  assert.ok(rbEvents.some((e) => e.type === "work.added" && e.operation_id !== "op-ready-b-verify"));
  assert.ok(rbEvents.some((e) => e.type === "release.verified" && e.operation_id === "op-ready-b-verify"));
  const rbReplay = gdd(fReadyB.root, ["release", "verify", "--release", fReadyB.rel, "--summary", "Fail B", "--operation-id", "op-ready-b-verify"]).body;
  assert.equal(rbReplay.ok, true, JSON.stringify(rbReplay));
  assert.equal(rbReplay.replayed, true, JSON.stringify(rbReplay));

  // 3. Complete batch retains complete status on Route C failure + Case 1 accepted-only finding.
  const fBatch = setupHybridReleaseFixture(t, {
    kind: "batch",
    memberConfigs: [
      { slug: "bt-a", title: "Batch A", appliesTo: "src/bt.mjs", behaviorStatement: "BT A holds.", changedPaths: ["src/bt.mjs"] },
      { slug: "bt-b", title: "Batch B", appliesTo: "src/bt.mjs", behaviorStatement: "BT B holds.", changedPaths: ["src/bt.mjs"] },
      { slug: "bt-acc", title: "Batch Acc", appliesTo: "src/bt-acc.mjs", behaviorStatement: "BT Acc holds.", accept: true, changedPaths: [] },
    ],
  });
  mkdirSync(join(fBatch.root, "test"), { recursive: true });
  writeFileSync(join(fBatch.root, "test/bt.test.mjs"), "import test from 'node:test';\n// verifies: none -- passing batch\ntest('bt ok', () => {});\n");
  assert.equal(gdd(fBatch.root, ["test", "configure", "--pattern", "test/**", "--command", `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`, "--results", "node", "--approved-by", "Rodney Willis"]).body.ok, true);
  commit(fBatch.root, "passing batch");
  const batchPass = gdd(fBatch.root, ["release", "verify", "--release", fBatch.rel, "--summary", "Complete batch"]).body;
  assert.equal(batchPass.release.status, "complete");
  writeFileSync(join(fBatch.root, "test/bt.test.mjs"),
    `import test from 'node:test';\n// verifies: ${fBatch.members[0].behaviorId}\ntest('bt overlap fail', () => { throw new Error('bt'); });\n// verifies: ${fBatch.members[2].behaviorId}\ntest('bt accepted-only fail', () => { throw new Error('acc'); });\n`);
  commit(fBatch.root, "fail complete batch");
  const batchFail = gdd(fBatch.root, ["release", "verify", "--release", fBatch.rel, "--summary", "Fail complete batch"]).body;
  assert.equal(batchFail.ok, true, JSON.stringify(batchFail));
  assert.equal(batchFail.release.status, "complete", "complete batch retains complete status");
  assert.ok(batchFail.repair_goal);
  assert.deepEqual(batchFail.reopened, []);
  assert.deepEqual(batchFail.defects_filed, [{ behavior_id: fBatch.members[2].behaviorId, goal_ids: [fBatch.members[2].goalId] }]);
  assert.equal(batchFail.release.findings.length, 1);
  assert.equal(batchFail.release.findings[0].owner, "person");
  assert.equal(batchFail.release.findings[0].title, "bt accepted-only fail");
});

// verifies: B-8d4fc5be, B-ddb71166, B-5d9ebcff
test("Route C write failure rolls back created release-repair goal directory cleanly, invalid test-paths refuses test_paths_invalid, and goal.schema.json rejects unrecognized origin.release_repair and mutex forms", (t) => {
  // 1. Fault-injected write failure rolls back created release_repair directory & outcome/release files.
  const f = setupHybridReleaseFixture(t, {
    withOutcomes: true,
    memberConfigs: [
      { slug: "rbk-a", title: "Rollback A", appliesTo: "src/rbk.mjs", behaviorStatement: "Rollback rule holds.", changedPaths: ["src/rbk.mjs"], outcomes: true },
      { slug: "rbk-b", title: "Rollback B", appliesTo: "src/rbk.mjs", behaviorStatement: "Rollback rule B holds.", changedPaths: ["src/rbk.mjs"], outcomes: true },
    ],
  });
  mkdirSync(join(f.root, "test"), { recursive: true });
  writeFileSync(join(f.root, "test/rbk.test.mjs"), `import test from 'node:test';\n// verifies: ${f.members[0].behaviorId}\ntest('rbk fail', () => { throw new Error('rbk'); });\n`);
  assert.equal(gdd(f.root, ["test", "configure", "--pattern", "test/**", "--command", `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`, "--results", "node", "--approved-by", "Rodney Willis"]).body.ok, true);
  commit(f.root, "commit rollback test");

  const goalsBefore = readdirSync(join(f.root, ".gdd/goals")).sort();
  const relPath = join(f.root, `.gdd/releases/${f.rel}.json`);
  const relBefore = readFileSync(relPath, "utf8");
  const outPath = join(f.root, `.gdd/outcomes/${f.outcomeIds[0]}.json`);
  const outBefore = readFileSync(outPath, "utf8");

  const failedWrite = gddWithFault(f.root, ["release", "verify", "--release", f.rel, "--summary", "Faulted verify"], relPath);
  assert.equal(failedWrite.body.ok, false);
  assert.deepEqual(readdirSync(join(f.root, ".gdd/goals")).sort(), goalsBefore, "newly created release-repair goal directory must be removed on rollback");
  assert.equal(readFileSync(relPath, "utf8"), relBefore);
  assert.equal(readFileSync(outPath, "utf8"), outBefore);

  // 2. Corrupt .gdd/test-paths.json refuses test_paths_invalid during failed release verify without mutating state.
  writeFileSync(join(f.root, ".gdd/test-paths.json"), "{corrupt");
  commit(f.root, "corrupt test-paths");
  const badTestPaths = gdd(f.root, ["release", "verify", "--release", f.rel, "--summary", "Bad test paths"]).body;
  assert.equal(badTestPaths.ok, false);
  assert.equal(badTestPaths.code, "test_paths_invalid");
  assert.deepEqual(readdirSync(join(f.root, ".gdd/goals")).sort(), goalsBefore);

  // 3. Closed goal.schema.json validation (Rule 17 negative forms).
  const procRoot = fileURLToPath(new URL("..", import.meta.url));
  const validRepairGoal = {
    schema_version: "1.0",
    id: "GOAL-2026-11-release-repair-deadbeef",
    title: "Release repair",
    outcome: "Resolve shared production failure",
    success: [{ id: "SC-0001", statement: "Release verify passes" }],
    constraints: [],
    scope: { in: ["src/a.mjs"], out: [] },
    risk: { level: "lightweight", triggers: [] },
    authority: { autonomous_repairs: true, scope_change: "human", preauthorized_actions: [] },
    status: "active",
    branch: "goal/goal-2026-11-release-repair-deadbeef",
    integration_branch: "release/rel-2026-11-test",
    created_at: "2026-11-28T12:00:00Z",
    updated_at: "2026-11-28T12:00:00Z",
    origin: {
      release_repair: {
        release_id: "REL-2026-11-test",
        run_id: "RUN-20261128T120000Z-abcdef01",
        commit: "a".repeat(40),
        overlapping_goal_ids: ["GOAL-2026-11-a", "GOAL-2026-11-b"],
      },
    },
    technical: { reason: "Resolve multi-goal integration regression between satisfied release members" },
    input_forms_none: "Bounded release integration defect repair driven by failing controller verification tests",
  };
  assert.deepEqual(validateAgainst(procRoot, "goal.schema.json", validRepairGoal, "goal.json"), []);

  const invalidCases = [
    { ...validRepairGoal, origin: { release_repair: { ...validRepairGoal.origin.release_repair, extra: true } } },
    { ...validRepairGoal, origin: { release_repair: { release_id: "REL-2026-11-test", run_id: "RUN-20261128T120000Z-abcdef01", overlapping_goal_ids: ["GOAL-2026-11-a", "GOAL-2026-11-b"] } } },
    { ...validRepairGoal, origin: { release_repair: { ...validRepairGoal.origin.release_repair, overlapping_goal_ids: ["GOAL-2026-11-a"] } } },
    { ...validRepairGoal, origin: { release_repair: { ...validRepairGoal.origin.release_repair, overlapping_goal_ids: ["GOAL-2026-11-a", "GOAL-2026-11-a"] } } },
    { ...validRepairGoal, origin: { release_repair: { ...validRepairGoal.origin.release_repair, run_id: "NOT-A-RUN" } } },
    { ...validRepairGoal, origin: { release_repair: { ...validRepairGoal.origin.release_repair, commit: "short" } } },
    { ...validRepairGoal, outcomes: ["O-12345678"] },
    { ...validRepairGoal, input_forms: [] },
    { ...validRepairGoal, input_forms_none: { reason: "not a string" } },
  ];
  for (const invalid of invalidCases) {
    assert.notDeepEqual(validateAgainst(procRoot, "goal.schema.json", invalid, "goal.json"), [], JSON.stringify(invalid));
  }
});
