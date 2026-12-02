// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { reportInvocation, finishFixtureReview } from "./certification-fixture.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import { fullRunReleaseFixture } from "./legacy-release-fixture.mjs";
import { fixtureClock, fixtureControllerArgs } from "./session-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here configures its own reviewer, so it must not inherit that one.
// governs: none
function sanitizeGddCertificationEnv() {
  delete process.env.GDD_CERTIFICATION_CONFIG;
}
// governs: none
const _gddCertificationEnvSanitized = sanitizeGddCertificationEnv();

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
// governs: none
export const FIXTURE_NONE = ["--input-form", "none|controller fixtures create goals only to drive other commands"];

// governs: none
export const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

// governs: none
export const processRoot = fileURLToPath(new URL("../", import.meta.url));

/** Run one controller command and return its parsed JSON result. */
// governs: none
export function gdd(workspace, args, { now = null, env = process.env } = {}) {
  preTargetedCloseFixture(workspace, args);
  args = fullRunReleaseFixture(workspace, args, now);
  const argv = ["--workspace", workspace, "--actor", "tester", ...args];
  if (now) argv.push("--now", now);
  // certify run's own --json output echoes the reviewer's full transcript back,
  // so capturing it needs the same headroom over Node's 1MB spawnSync default
  // as the reviewer invocation itself.
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, ...argv]), { encoding: "utf8", maxBuffer: 20 * 1024 * 1024, env: args.includes("--process-root") ? env : { ...env, GDD_GATES_RUNNING: "1" } });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  preTargetedCloseFixture(workspace, args, JSON.parse(result.stdout));
  const answer = { ...JSON.parse(result.stdout), status: result.status };
  return args.includes("certify") && args.includes("run") ? finishFixtureReview(answer, next => gdd(workspace, next, { now, env }), args, workspace) : answer;
}

// governs: none
export function workspace(clockStart = null) {
  const root = fixtureDir("gdd-controller-");
  if (clockStart) fixtureClock(root, clockStart);
  spawnSync("git", ["-C", root, "init", "--quiet", "--initial-branch=main"]);
  gdd(root, ["init"]);
  return root;
}

/**
 * The fixture goal. Its month is pinned because an identifier is minted from the
 * month and the title, so pinning one makes the other predictable — the same
 * property that lets two branches mint without agreeing on a counter.
 */
// governs: none
export const GOAL = "GOAL-2026-08-ship-the-rate-limiter";

/** The fixture idea, pinned to a month for the same reason. */
// governs: none
export const IDEA = "IDEA-2026-08-onboarding-drop-off";

// governs: none
export const IDEA_NOW = { now: "2026-08-11T09:00:00Z" };

// governs: none
export const ROOT_FLAGS = ["--from-plan", "--from-defect", "--legacy-source"];

/**
 * Most fixture goals in this file exist to test something other than the root
 * check itself, so they need *a* valid root and nothing more. --from-defect is
 * the cheapest one that doesn't disturb anything else a test might assert: it
 * leaves goal.status "active" and the event type "goal.created", unlike
 * --legacy-source, which changes both. Reusing one fixture behavior per
 * workspace is deliberate — --from-defect's own coarseness already allows more
 * than one goal to name the same open defect.
 */
// governs: none
export const fixtureDefects = new Map();

// governs: none
export function fixtureDefectBehavior(root) {
  if (!fixtureDefects.has(root)) {
    const captured = gdd(root, [
      "behavior", "capture",
      "--statement", "Fixture behaviour for tests that need a --from-defect root.",
      "--applies-to", "test/fixture.ts",
      "--defect", "fixture defect; not meant to be resolved",
    ]);
    assert.equal(captured.ok, true, JSON.stringify(captured));
    fixtureDefects.set(root, captured.behavior_id);
  }
  return fixtureDefects.get(root);
}

/** An empty test registry, so a goal with no tests of its own passes the registry gate certify run puts ahead of the reviewer. */
// governs: none
export function emptyRegistry(run, root, goalId, now = "2026-08-04T09:30:00Z") {
  const init = run(root, ["test", "registry", "init", "--goal", goalId, "--empty", "--reason", "Fixture goal has no tests of its own to register"], { now });
  assert.equal(init.ok, true, JSON.stringify(init));
}

/**
 * A goal the close gates certify run puts ahead of the reviewer would let
 * through: an empty registry, and its --from-defect behavior resolved by this
 * goal so the change carries a behavior delta.
 */
// governs: none
export function certifiableGoal(run, root, goalId, now) {
  emptyRegistry(run, root, goalId, now);
  const defectId = JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/goal.json`), "utf8")).origin?.defect_behavior_id;
  const amended = run(root, ["behavior", "amend", "--behavior", defectId, "--resolves-defect", "--goal", goalId,
    "--statement", "Fixture behaviour for tests that need a --from-defect root, resolved by the goal under test."], { now });
  assert.equal(amended.ok, true, JSON.stringify(amended));
}

// governs: none
export function startGoal(root, extra = []) {
  const rootFlags = extra.some((flag) => ROOT_FLAGS.includes(flag))
    ? []
    : ["--from-defect", fixtureDefectBehavior(root)];
  const forms = extra.includes("--input-form") || extra.includes("--legacy-source") ? [] : FIXTURE_NONE;
  return gdd(root, [
    "goal", "start",
    "--title", "Ship the rate limiter",
    "--outcome", "Abusive traffic is rejected without harming legitimate clients",
    "--success", "abusive clients receive 429 within three requests",
    "--constraint", "no new external dependency",
    ...rootFlags,
    ...forms,
    ...extra,
  ], { now: "2026-08-04T09:00:00Z" });
}

/**
 * A --from-defect fixture root and certification_required both add their own
 * close-time check. Most fixture goals exist to test something else entirely,
 * so this satisfies both without disturbing what the test actually asserts:
 * resolves the named defect (shared per workspace via fixtureDefectBehavior,
 * so once cleared it stays cleared for every goal in that root) and, if the
 * goal requires it, records a manual certification pass against the goal
 * itself.
 */
// governs: none
export function satisfyCertificationCloseChecks(root, goalId, { now } = {}) {
  const options = now ? { now } : undefined;
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/goal.json`), "utf8"));
  const defectId = goal.origin?.defect_behavior_id;
  if (defectId) {
    const behavior = JSON.parse(readFileSync(join(root, `.gdd/behaviors/${defectId}.json`), "utf8"));
    if (behavior.defect) gdd(root, ["behavior", "amend", "--behavior", defectId, "--resolves-defect"], options);
  }
  if (goal.certification_required) {
    gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
      "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
      "--summary", "certified for fixture purposes"], options);
  }
}

/** Write one section of a plan document, replacing whatever placeholder is there. */
// governs: none
export function draft(path, heading, body) {
  const text = readFileSync(path, "utf8");
  const placeholder = new RegExp(`(## ${heading}\\n\\n)_Not drafted yet[^_]*_`);
  assert.match(text, placeholder);
  writeFileSync(path, text.replace(placeholder, `$1${body}`), "utf8");
}

/**
 * The behavior a capture produces, given a pinned timestamp and actor, so a
 * test can name the identifier the hash will produce without hard-coding it.
 */
// governs: none
export function captureBehavior(root, statement, extra = [], now = "2026-08-16T09:00:00Z") {
  return gdd(root, ["behavior", "capture", "--statement", statement, ...extra], { now });
}

/** Every file under .gdd/goals, by path and content, for a before/after compare. */
// governs: none
export function goalsSnapshot(root) {
  const goalsRoot = join(root, ".gdd/goals");
  if (!existsSync(goalsRoot)) return {};
  const snapshot = {};
  for (const entry of readdirSync(goalsRoot, { recursive: true })) {
    const path = join(goalsRoot, entry);
    try { snapshot[entry] = readFileSync(path, "utf8"); } catch { /* a directory, not a file */ }
  }
  return snapshot;
}

/** A second, live goal to carry findings to -- no root ceremony needed since these tests never close it. */
// governs: none
export function receivingGoal(root, title = "Receiving goal") {
  return gdd(root, ["goal", "start", "--title", title, "--outcome", "somewhere to send a finding",
    "--success", "nothing to verify; this criterion is satisfied by inspection",
    "--risk", "lightweight", "--legacy-source", `${title}-${Math.random()}`, "--approved-by", "Test Approver"]);
}

/**
 * A preload (`node --import`) for the conflict counterpart writes that follow
 * a carried-source write. Every rename onto GDD_FIXTURE_FAIL_RENAME_TO throws
 * -- the counterpart's atomic write -- and once it has, so does every rename
 * onto GDD_FIXTURE_FAIL_RENAME_AFTER_TO (the receiving record's own restore)
 * and every writeFileSync to GDD_FIXTURE_FAIL_WRITE_AFTER (a source goal's
 * file the carried rollback writes back). Nothing before the counterpart
 * write is touched, so the fan-out and the receiving write both succeed
 * first, exactly the mid-flight order B-df169aee is about.
 */
// governs: none
export const COUNTERPART_FAULT_PRELOAD = `data:text/javascript,${encodeURIComponent(`
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const { GDD_FIXTURE_FAIL_RENAME_TO: target, GDD_FIXTURE_FAIL_RENAME_AFTER_TO: afterTarget, GDD_FIXTURE_FAIL_WRITE_AFTER: afterWrite } = process.env;
let fired = false;
const rename = fs.renameSync;
const write = fs.writeFileSync;
fs.renameSync = function renameSync(from, to, ...rest) {
  if (String(to) === target) { fired = true; throw new Error("injected counterpart write failure"); }
  if (fired && afterTarget && String(to) === afterTarget) throw new Error("injected receiving restore failure");
  return rename.call(this, from, to, ...rest);
};
fs.writeFileSync = function writeFileSync(path, ...rest) {
  if (fired && afterWrite && JSON.parse(afterWrite).includes(String(path))) throw new Error("injected source restore failure");
  return write.call(this, path, ...rest);
};
syncBuiltinESMExports();
`)}`;

/** Run one controller command with the counterpart fault preload above. */
// governs: none
export function gddCounterpartFaulting(root, args, { failRenameTo, failRenameAfterTo = "", failWriteAfter = "" }) {
  const result = spawnSync(process.execPath, fixtureControllerArgs(["--import", COUNTERPART_FAULT_PRELOAD, controller, "--workspace", root, "--actor", "tester", ...args]), {
    encoding: "utf8",
    env: { ...process.env, GDD_FIXTURE_FAIL_RENAME_TO: failRenameTo, GDD_FIXTURE_FAIL_RENAME_AFTER_TO: failRenameAfterTo, GDD_FIXTURE_FAIL_WRITE_AFTER: JSON.stringify(Array.isArray(failWriteAfter) ? failWriteAfter : [failWriteAfter]) },
  });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

/** Satisfy a --legacy-source goal's one criterion and close it, so it's ready to accept or cancel. */
// governs: none
export function satisfyAndClose(root, goalId) {
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "observed"]);
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
}

// governs: none
export function findingNode(root, goalId, nodeId) {
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/graph.json`), "utf8"));
  return graph.nodes.find((node) => node.id === nodeId);
}

// governs: none
export function twoRoundFixture({ stdout = "VERDICT: FAIL\\ntokens used\\n1,234", failingTest = "fixture fails" } = {}) {
  const root = fixtureDir("gdd-two-rounds-");
  fixtureClock(root, "2026-09-18T10:00:00Z");
  spawnSync("git", ["-C", root, "init", "--quiet", "--initial-branch=main"]);
  spawnSync("git", ["-C", root, "config", "user.email", "a@b.com"]);
  spawnSync("git", ["-C", root, "config", "user.name", "A"]);
  // An isolated process root lets diff tests change generated inputs without
  // changing this repository's sources.
  const fixtureProcessRoot = join(root, "process-root");
  cpSync(processRoot, fixtureProcessRoot, {
    recursive: true,
    filter: (source) => !/[\\/]validators[\\/].+\.test\.mjs$/.test(source) && !/[\\/](node_modules|dist|\.git)([\\/]|$)/.test(source),
  });
  writeFileSync(join(fixtureProcessRoot, "validators", "fixture.test.mjs"), [
    "import test from \"node:test\";",
    "test(\"fixture passes\", () => {});",
    ...(failingTest === null ? [] : [`test(${JSON.stringify(failingTest)}, () => { throw new Error("boom"); });`]),
    "",
  ].join("\n"));
  // These fixtures test history and diffs; certify-brief.test.mjs exercises
  // real configured gate execution on both first and later briefs.
  const fixtureEnv = { ...process.env };
  fixtureEnv.GDD_GATES_RUNNING = "1"; // Real gate execution is covered in certify-brief.test.mjs.
  delete fixtureEnv.NODE_TEST_CONTEXT;
  const gddHere = (workspace, args, options) => gdd(workspace, ["--process-root", fixtureProcessRoot, ...args], { ...options, env: fixtureEnv });
  gddHere(root, ["init"]);
  const source = (value) => `// governs: none\nexport function one() { return ${value}; }\n`;
  writeFileSync(join(root, "a.mjs"), source(1));
  writeFileSync(join(root, "b.mjs"), "// governs: none\nexport const untouchedSentinel = 1;\n");
  spawnSync("git", ["-C", root, "add", "-A"]);
  spawnSync("git", ["-C", root, "commit", "--quiet", "-m", "base"]);
  const started = gddHere(root, [
    "goal", "start", "--title", "Two rounds", "--outcome", "diffed", ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
    "--success", "criterion one", "--success", "criterion two",
    // High: its reviewer answers FAIL on every run, and these tests run up to
    // four rounds, which a lightweight budget of two would refuse.
    "--risk", "high", "--trigger", "authority_expansion_or_external_commitment",
  ], { now: "2026-09-18T10:00:00Z" });
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  gddHere(root, ["work", "add", "--goal", goalId, "--title", "change a"]);
  gddHere(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  writeFileSync(join(root, "a.mjs"), source(2));
  spawnSync("git", ["-C", root, "commit", "--quiet", "-am", "first change"]);
  const done = gddHere(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", "--changed", "a.mjs", "--changed", "b.mjs"]);
  assert.equal(done.ok, true, JSON.stringify(done));
  gddHere(root, [
    "certify", "configure", "--reviewer", "verdict-reviewer",
    "--invoke", reportInvocation(`node -e "process.stdout.write('${stdout}')" {brief}`, { fail: stdout.includes("VERDICT: FAIL") }),
    "--approved-by", "rodney",
  ]);
  const commit = (message) => {
    spawnSync("git", ["-C", root, "commit", "--quiet", "-am", message]);
    return spawnSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
  };
  const brief = () => spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--process-root", fixtureProcessRoot, "--actor", "tester", "certify", "brief", "--goal", goalId]), { encoding: "utf8", env: fixtureEnv }).stdout;
  const briefSection = (heading) => {
    const text = brief();
    const start = text.indexOf(`${heading}\n`);
    if (start === -1) return null;
    const rest = text.slice(start + heading.length + 1);
    const end = rest.indexOf("\n\n");
    return end === -1 ? rest : rest.slice(0, end);
  };
  return { root, goalId, source, commit, brief, briefSection, gdd: gddHere, processRoot: fixtureProcessRoot, fixtureEnv };
}

/* ------------------------------------------------- model ladder by role */

// governs: none
export const DEFAULT_LADDER = {
  tasker: [
    { provider: "claude", model: "sonnet", reasoning: "low" },
    { provider: "grok", model: "grok-4.6", reasoning: "low" },
    { provider: "gemini", model: "gemini-3.8-flash-low", reasoning: "low" },
    { provider: "copilot", model: "sonnet", reasoning: "low" },
  ],
  coder: [
    { provider: "claude", model: "sonnet", reasoning: "high" },
    { provider: "grok", model: "grok-4.6", reasoning: "high" },
    { provider: "gemini", model: "gemini-4-neon-high", reasoning: "high" },
    { provider: "copilot", model: "sonnet", reasoning: "high" },
  ],
  planner: [
    { provider: "claude", model: "claude-opus-5-5", reasoning: "high" },
    { provider: "grok", model: "grok-4.6", reasoning: "high" },
    { provider: "gemini", model: "gemini-4-neon-medium", reasoning: "medium" },
    { provider: "copilot", model: "claude-opus-5-5", reasoning: "medium" },
  ],
  advisor: [
    { provider: "claude", model: "claude-opus-5-5", reasoning: "high" },
    { provider: "grok", model: "grok-4.6", reasoning: "xhigh" },
    { provider: "gemini", model: "gemini-4-neon-high", reasoning: "high" },
    { provider: "copilot", model: "claude-opus-5-5", reasoning: "medium" },
  ],
  certifier: [
    { provider: "claude", model: "claude-opus-5-5", reasoning: "low" },
    { provider: "grok", model: "grok-4.6", reasoning: "high" },
    { provider: "gemini", model: "gemini-4-neon-high", reasoning: "high" },
    { provider: "copilot", model: "claude-opus-5-5", reasoning: "high" },
  ],
};

/** A HOME with no `gh copilot` download under it, so a copilot rung's reachability comes from PATH alone. */
// governs: none
export function emptyHome() {
  return fixtureDir("gdd-empty-home-");
}

/** A PATH holding fake `codex`/`claude`/`grok` executables for the names given. */
// governs: none
export function fakeCliPath(names) {
  const bin = fixtureDir("gdd-fake-cli-");
  for (const name of names) {
    writeFileSync(join(bin, name), "#!/bin/sh\necho fake\n");
    chmodSync(join(bin, name), 0o755);
  }
  return bin;
}
