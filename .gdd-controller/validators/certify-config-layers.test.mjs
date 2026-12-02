// Process designer: Rodney Willis
// Where certify run and certify brief find the reviewer config: an override
// (--certification-config or GDD_CERTIFICATION_CONFIG), the checkout's own
// .gdd/certification.json, then the repository-scoped file in the git common
// directory that every worktree of one repository shares. Every test runs in
// throwaway repositories under the temp directory with a fake reviewer; none
// certifies against this repository.

import { reportInvocation, finishFixtureReview } from './certification-fixture.mjs';
import { fixtureDir } from "./fixture-temp.mjs";
import { fixtureControllerArgs } from './session-fixture.mjs';
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|certify config fixtures create goals only to certify them"];

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

/** The inherited environment without any override, so a developer's own setting never leaks in. */
function cleanEnv(extra = {}) {
  const { GDD_CERTIFICATION_CONFIG: _ignored, ...rest } = process.env;
  // A second round on one goal would run the gates -- this suite -- at brief time; say they are already running.
  return { ...rest, GDD_GATES_RUNNING: "1", ...extra };
}

function gdd(workspace, args, env = cleanEnv()) {
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", workspace, "--actor", "tester", ...args, "--json"]), { encoding: "utf8", env, maxBuffer: 20 * 1024 * 1024 });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  const answer = JSON.parse(result.stdout);
  return args[0] === "certify" && args[1] === "run" ? finishFixtureReview(answer, next => gdd(workspace, next, env), args, workspace) : answer;
}

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } }).trim();
}

/** A git repository with GDD initialised, one active goal, and a first commit. */
function repository(subdir = "") {
  const root = subdir ? join(fixtureDir("gdd-certify-layers-"), subdir) : fixtureDir("gdd-certify-layers-");
  if (subdir) mkdirSync(root);
  git(root, ["init", "-q", "-b", "main"]);
  assert.equal(gdd(root, ["init"]).ok, true);
  const captured = gdd(root, ["behavior", "capture", "--statement", "Fixture behaviour.", "--applies-to", "src/a.ts", "--defect", "fixture defect"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const started = gdd(root, ["goal", "start", "--title", "Layer fixture", "--outcome", "Layers resolve", "--success", "the layer applies", ...FIXTURE_NONE, "--from-defect", captured.behavior_id]);
  assert.equal(started.ok, true, JSON.stringify(started));
  // Certification runs close's gates first (test registry included), so the fixture goal states that it has no tests.
  const registry = gdd(root, ["test", "registry", "init", "--goal", started.goal_id, "--empty", "--reason", "Fixture goal has no tests to run"]);
  assert.equal(registry.ok, true, JSON.stringify(registry));
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "fixture"]);
  return { root, goalId: started.goal_id };
}

/** A worktree of `root` on a new branch; it has no .gdd/certification.json of its own. */
function worktree(root) {
  const path = join(fixtureDir("gdd-certify-layers-wt-"), "wt");
  git(root, ["worktree", "add", "-q", "-b", `wt-${Date.now()}-${Math.random().toString(36).slice(2)}`, path]);
  return path;
}

/** A reviewer that answers with a fixed marker naming which config it came from. */
function configure(workspace, marker, extra = []) {
  return gdd(workspace, ["certify", "configure", "--reviewer", marker, "--invoke", reportInvocation(`cat {brief} > /dev/null; echo "VERDICT: PASS ${marker}"`), "--approved-by", "rodney", ...extra]);
}

function overrideFile(marker, record = null) {
  const path = join(fixtureDir("gdd-certify-override-"), "certification.json");
  writeFileSync(path, JSON.stringify(record ?? { reviewer: marker, invoke: reportInvocation(`cat {brief} > /dev/null; echo "VERDICT: PASS ${marker}"`), approved_by: "rodney" }));
  return path;
}

// verifies: B-7fbb3069
test("certify run hands the reviewer the brief and workspace paths as single words even when they hold spaces or quotes", () => {
  const { root, goalId } = repository("work space's");
  const tmp = join(fixtureDir("gdd-certify-tmp-"), "tmp dir");
  mkdirSync(tmp);
  const configured = gdd(root, ["certify", "configure", "--reviewer", "spaces", "--invoke",
    reportInvocation(`head -n 1 {brief} | grep -q "^Certification brief:" && test -d {workspace}/.gdd && echo "VERDICT: PASS spaces"`), "--approved-by", "rodney"]);
  assert.equal(configured.ok, true, JSON.stringify(configured));
  const run = gdd(root, ["certify", "run", "--goal", goalId], cleanEnv({ TMPDIR: tmp }));
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.match(run.stdout, /VERDICT: PASS spaces/);
});

// verifies: B-661e24d4
test("a worktree with no checkout file certifies through the repository config in the git common dir", () => {
  const { root, goalId } = repository();
  const wt = worktree(root);
  assert.equal(existsSync(join(wt, ".gdd/certification.json")), false);

  const unconfigured = gdd(wt, ["certify", "run", "--goal", goalId]);
  assert.equal(unconfigured.code, "certifier_not_configured");

  const configured = configure(wt, "repo-reviewer", ["--scope", "repository"]);
  assert.equal(configured.ok, true, JSON.stringify(configured));
  assert.equal(configured.scope, "repository");
  const common = git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  assert.equal(configured.path, resolve(common, "gdd", "certification.json"));
  assert.equal(existsSync(join(wt, ".gdd/certification.json")), false, "repository scope writes nothing into the checkout");
  assert.equal(existsSync(join(root, ".gdd/certification.json")), false);

  for (const workspace of [wt, root]) {
    const run = gdd(workspace, ["certify", "run", "--goal", goalId]);
    assert.equal(run.ok, true, JSON.stringify(run));
    assert.match(run.stdout, /PASS repo-reviewer/);
    assert.equal(run.certification_source.source, "repository");
    assert.equal(run.certification_source.path, configured.path);
    const last = JSON.parse(readFileSync(join(workspace, ".gdd/.certify-last.json"), "utf8"));
    assert.equal(last[`${goalId}:${goalId}`].certification_source.source, "repository");
    const brief = gdd(workspace, ["certify", "brief", "--goal", goalId]);
    assert.equal(brief.certification_source.source, "repository");
  }
  // The rendered text names the source too.
  const text = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", wt, "--actor", "tester", "certify", "run", "--goal", goalId]), { encoding: "utf8", env: cleanEnv() });
  assert.equal(text.status, 0, text.stderr);
  assert.ok(text.stdout.split("\n").includes(`Config: repository (${configured.path})`), text.stdout);
  // Receipts stay per checkout: the worktree's run wrote only to its own .gdd.
  for (const workspace of [wt, root]) assert.equal(existsSync(join(workspace, ".gdd/.certify-receipts.json")), true);
  for (const name of [".certify-receipts.json", ".certify-last.json"]) assert.equal(existsSync(join(common, "gdd", name)), false);

  // A configured repository reviewer means certification evidence needs a receipt, as a checkout file would.
  const manualless = gdd(wt, ["evidence", "record", "--goal", goalId, "--kind", "certification", "--verdict", "pass", "--producer", "p", "--certifier", "c", "--summary", "s", "--subject", goalId]);
  assert.equal(manualless.ok, false);
  assert.equal(manualless.code, "missing_argument");
  assert.match(manualless.message, /transcript-fingerprint/);
});

// verifies: B-661e24d4
test("an override beats both the checkout file and the repository config", () => {
  const { root, goalId } = repository();
  assert.equal(configure(root, "repo-reviewer", ["--scope", "repository"]).ok, true);
  assert.equal(configure(root, "checkout-reviewer").ok, true);
  const override = overrideFile("override-reviewer");

  const viaEnv = gdd(root, ["certify", "run", "--goal", goalId], cleanEnv({ GDD_CERTIFICATION_CONFIG: override }));
  assert.equal(viaEnv.ok, true, JSON.stringify(viaEnv));
  assert.match(viaEnv.stdout, /PASS override-reviewer/);
  assert.deepEqual(viaEnv.certification_source, { source: "override", via: "GDD_CERTIFICATION_CONFIG", path: override });

  const flagFile = overrideFile("flag-reviewer");
  const viaFlag = gdd(root, ["certify", "run", "--goal", goalId, "--certification-config", flagFile], cleanEnv({ GDD_CERTIFICATION_CONFIG: override }));
  assert.equal(viaFlag.ok, true, JSON.stringify(viaFlag));
  assert.match(viaFlag.stdout, /PASS flag-reviewer/, "the flag beats the environment variable");
  assert.equal(viaFlag.certification_source.via, "--certification-config");

  const brief = gdd(root, ["certify", "brief", "--goal", goalId], cleanEnv({ GDD_CERTIFICATION_CONFIG: override }));
  assert.equal(brief.certification_source.source, "override");
});

// verifies: B-661e24d4
test("the checkout's own file beats the repository config", () => {
  const { root, goalId } = repository();
  const wt = worktree(root);
  assert.equal(configure(root, "repo-reviewer", ["--scope", "repository"]).ok, true);
  assert.equal(configure(wt, "checkout-reviewer").ok, true);
  const run = gdd(wt, ["certify", "run", "--goal", goalId]);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.match(run.stdout, /PASS checkout-reviewer/);
  assert.deepEqual(run.certification_source, { source: "checkout", path: ".gdd/certification.json" });
  // The main checkout, with no file of its own, still reads the repository config.
  assert.match(gdd(root, ["certify", "run", "--goal", goalId]).stdout, /PASS repo-reviewer/);
});

// verifies: B-661e24d4
test("two separate repositories never see each other's repository config", () => {
  const first = repository();
  const second = repository();
  assert.equal(configure(first.root, "first-reviewer", ["--scope", "repository"]).ok, true);
  const other = gdd(second.root, ["certify", "run", "--goal", second.goalId]);
  assert.equal(other.code, "certifier_not_configured");
  const otherWorktree = gdd(worktree(second.root), ["certify", "run", "--goal", second.goalId]);
  assert.equal(otherWorktree.code, "certifier_not_configured");
  assert.equal(gdd(second.root, ["certify", "brief", "--goal", second.goalId]).certification_source, null);
});

// verifies: B-661e24d4
test("a malformed, relative or missing override refuses malformed_certification instead of falling through", () => {
  const { root, goalId } = repository();
  assert.equal(configure(root, "checkout-reviewer").ok, true);
  const badJson = overrideFile("x");
  writeFileSync(badJson, "{not json");
  const noInvoke = overrideFile("x", { reviewer: "x", invoke: "echo no placeholder" });
  const badTimeout = overrideFile("x", { reviewer: "x", invoke: "cat {brief}", timeout_ms: 0 });
  const cases = [
    cleanEnv({ GDD_CERTIFICATION_CONFIG: badJson }),
    cleanEnv({ GDD_CERTIFICATION_CONFIG: noInvoke }),
    cleanEnv({ GDD_CERTIFICATION_CONFIG: badTimeout }),
    cleanEnv({ GDD_CERTIFICATION_CONFIG: "relative/certification.json" }),
    cleanEnv({ GDD_CERTIFICATION_CONFIG: join(tmpdir(), "gdd-certify-override-does-not-exist.json") }),
  ];
  for (const env of cases) {
    const refused = gdd(root, ["certify", "run", "--goal", goalId], env);
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.code, "malformed_certification", JSON.stringify(refused));
    assert.equal(refused.details.source, "override");
  }
  // brief refuses every malformed source exactly as run does.
  for (const env of cases) {
    assert.equal(gdd(root, ["certify", "brief", "--goal", goalId], env).code, "malformed_certification");
  }
  assert.equal(gdd(root, ["certify", "brief", "--goal", goalId], cleanEnv({ GDD_CERTIFICATION_CONFIG: overrideFile("x", {}) })).code, "malformed_certification");
  // So does evidence record, rather than reading a broken file as a configured reviewer.
  writeFileSync(join(root, ".gdd/certification.json"), "{nope");
  for (const command of [["certify", "brief", "--goal", goalId], ["evidence", "record", "--goal", goalId, "--kind", "certification", "--verdict", "pass", "--producer", "p", "--certifier", "c", "--summary", "s", "--subject", goalId]]) {
    assert.equal(gdd(root, command).code, "malformed_certification", command.join(" "));
  }
  assert.equal(configure(root, "checkout-reviewer").ok, true);
  const flagRefused = gdd(root, ["certify", "run", "--goal", goalId, "--certification-config", badJson]);
  assert.equal(flagRefused.code, "malformed_certification");
  const bareFlag = gdd(root, ["certify", "run", "--goal", goalId, "--certification-config"]);
  assert.equal(bareFlag.code, "missing_argument");
});

// verifies: B-661e24d4
test("configure --scope repository refuses outside git and an unknown scope writes nothing", () => {
  const plain = fixtureDir("gdd-certify-layers-plain-");
  assert.equal(gdd(plain, ["init"]).ok, true);
  const refused = configure(plain, "r", ["--scope", "repository"]);
  assert.equal(refused.code, "not_a_git_repository");
  const unknown = configure(plain, "r", ["--scope", "machine"]);
  assert.equal(unknown.code, "invalid_value");
  assert.equal(existsSync(join(plain, ".gdd/certification.json")), false);
  const { root } = repository();
  const unapproved = gdd(root, ["certify", "configure", "--scope", "repository", "--reviewer", "r", "--invoke", "cat {brief}"]);
  assert.equal(unapproved.code, "human_authorization_required");
  const common = git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  assert.equal(existsSync(join(common, "gdd", "certification.json")), false);
});

/** A repository whose git directory is `metadata`, kept apart from the working tree. */
function separatedRepository(parent, name, metadata) {
  const root = join(parent, name);
  git(parent, ["init", "-q", "--separate-git-dir", metadata, root]);
  assert.equal(gdd(root, ["init"]).ok, true);
  const captured = gdd(root, ["behavior", "capture", "--statement", "Fixture behaviour.", "--applies-to", "src/a.ts", "--defect", "fixture defect"]);
  const started = gdd(root, ["goal", "start", "--title", "Layer fixture", "--outcome", "Layers resolve", "--success", "the layer applies", ...FIXTURE_NONE, "--from-defect", captured.behavior_id]);
  assert.equal(started.ok, true, JSON.stringify(started));
  // Certification runs close's gates first (test registry included), so the fixture goal states that it has no tests.
  const registry = gdd(root, ["test", "registry", "init", "--goal", started.goal_id, "--empty", "--reason", "Fixture goal has no tests to run"]);
  assert.equal(registry.ok, true, JSON.stringify(registry));
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "fixture"]);
  return { root, goalId: started.goal_id };
}

// verifies: B-661e24d4
test("a common directory whose name ends in a space is its own repository, not the one without the space", () => {
  const parent = fixtureDir("gdd-certify-layers-space-");
  const a = separatedRepository(parent, "a", join(parent, "meta"));
  // NTFS strips trailing spaces from directory names, so exercise distinct
  // sibling separate-git-dir names on Windows and trailing-space on POSIX.
  const secondName = process.platform === "win32" ? "meta-2" : "meta ";
  const b = separatedRepository(parent, "b", join(parent, secondName));
  assert.equal(configure(a.root, "only-a", ["--scope", "repository"]).ok, true);
  assert.equal(gdd(b.root, ["certify", "run", "--goal", b.goalId]).code, "certifier_not_configured");
  const wt = worktree(b.root);
  const configured = configure(wt, "only-b", ["--scope", "repository"]);
  assert.equal(configured.ok, true, JSON.stringify(configured));
  const canon = typeof realpathSync.native === "function" ? realpathSync.native : realpathSync;
  assert.equal(configured.path, join(canon(join(parent, secondName)), "gdd", "certification.json"));
  assert.equal(JSON.parse(readFileSync(join(parent, "meta", "gdd", "certification.json"), "utf8")).reviewer, "only-a");
  assert.match(gdd(wt, ["certify", "run", "--goal", b.goalId]).stdout, /PASS only-b/);
});

// verifies: B-661e24d4, B-9378a64d
test("a sweep with no cap refuses sweep_batch_unconfigured before any reviewer field is checked, from every layer", () => {
  const { root, goalId } = repository();
  for (const record of [{}, { timeout_ms: 1 }]) {
    writeFileSync(join(root, ".gdd/certification.json"), JSON.stringify(record));
    assert.equal(gdd(root, ["certify", "run", "--goal", goalId, "--sweep"]).code, "sweep_batch_unconfigured");
    assert.equal(gdd(root, ["certify", "run", "--goal", goalId]).code, "malformed_certification");
    assert.equal(gdd(root, ["certify", "run", "--goal", goalId, "--sweep"], cleanEnv({ GDD_CERTIFICATION_CONFIG: overrideFile("x", record) })).code, "sweep_batch_unconfigured");
  }
});
