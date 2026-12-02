// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync, unlinkSync, existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { closedTestRunWaiver, testRunWaiverText } from "../lib/audit.mjs";
import { buildCloseAttempt } from "../lib/close-attempts.mjs";
import { registryCounts, registryDisclosures, registryReference, scoreRun } from "../lib/test-registry.mjs";
import { sharedTestRunPath, shellQuote } from "../lib/testruns.mjs";

// governs: none
export const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

// governs: none
export const NOW = "2026-11-05T00:00:00Z";

// governs: none
export const REASON = "this test no longer describes the changed code";

// governs: none
export const REPORTED = `node --test --test-reporter=${shellQuote(new URL("../lib/node-test-reporter.mjs", import.meta.url).href)} --test-name-pattern={names} {files}`;

// governs: none
export function gdd(workspace, args, now = NOW) {
  const env = { ...process.env, GDD_HOME: `${workspace}-gdd-home` };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  // An orchestrator's GDD_CERTIFICATION_CONFIG pins one real reviewer; these fixtures configure none.
  delete env.GDD_CERTIFICATION_CONFIG;
  delete env.GDD_GATES_RUNNING;
  const result = spawnSync(process.execPath, [controller, "--workspace", workspace, "--actor", "tester", "--now", now, ...args], { encoding: "utf8", env });
  let body;
  try { body = JSON.parse(result.stdout); } catch { assert.fail(`not json from ${args.join(" ")}\n${result.stdout}\n${result.stderr}`); }
  return { status: result.status, body };
}

/**
 * `work done` asks for a reading of every statement whose declaration the work
 * changed. These fixtures change a declaration to move a registry entry, not to
 * judge a sentence, so the reading is given the way a person would: after the
 * controller names the behavior.
 */
// governs: none
export function withStatementReads(workspace, args, now, result) {
  if (args[0] !== "work" || args[1] !== "done" || result.body.code !== "statement_unread") return result;
  const reads = result.body.details.unread.flatMap((row) => ["--statement-read", `${row.behavior_id}|the fixture's change leaves this statement true of its declaration`]);
  return gdd(workspace, [...args, ...reads], now);
}

// governs: none
export function ok(workspace, args, now) {
  const result = withStatementReads(workspace, args, now, gdd(workspace, args, now));
  assert.equal(result.status, 0, `${args.join(" ")}: ${JSON.stringify(result.body).slice(0, 1500)}`);
  return result.body;
}

// governs: none
export function write(workspace, path, text) {
  const absolute = join(workspace, path);
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, text);
}

// governs: none
export function git(workspace, ...args) {
  return execFileSync("git", ["-C", workspace, ...args], { encoding: "utf8" });
}

// governs: none
export function commit(workspace, message) {
  git(workspace, "add", "-A");
  git(workspace, "commit", "--quiet", "-m", message);
}

// governs: none
export const TESTS = `import test from "node:test";
import assert from "node:assert/strict";
import { value } from "../src/a.mjs";
test("alpha", () => { assert.equal(value, 1); });
test("beta", () => { assert.equal(1, 1); });
`;

/** A repository with one node runner and one goal, with tests configured, not yet a registry goal. */
// governs: none
export function repo(t, { config = true } = {}) {
  const workspace = fixtureDir("gdd-registry-");
  t.after(() => {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(`${workspace}-gdd-home`, { recursive: true, force: true });
  });
  git(workspace, "init", "--quiet", "--initial-branch=main");
  git(workspace, "config", "user.email", "a@b.com");
  git(workspace, "config", "user.name", "A");
  ok(workspace, ["init"]);
  write(workspace, "src/a.mjs", "// governs: none\nexport const value = 1;\n");
  write(workspace, "test/a.test.mjs", TESTS);
  write(workspace, ".gitignore", ".gdd-home/\n");
  if (config) ok(workspace, ["test", "configure", "--pattern", "test/*.test.mjs", "--command", REPORTED, "--results", "node", "--approved-by", "A Person"]);
  commit(workspace, "base");
  const behavior = ok(workspace, ["behavior", "capture", "--statement", "The fixture has a defect.", "--defect", "fixture defect"]).behavior_id;
  const goal = ok(workspace, ["goal", "start", "--title", "registry fixture", "--outcome", "the registry works", "--success", "it works", "--from-defect", behavior,
    "--input-form", "none|Fixture accepts no external input forms", "--technical", "Controller regression fixture without a user-facing outcome"]).goal_id;
  // The form an in-flight goal has from before registries were the default.
  const path = join(workspace, ".gdd/goals", goal, "goal.json");
  const record = JSON.parse(readFileSync(path, "utf8"));
  delete record.test_registry_required;
  record.targeted_run_required = true;
  writeFileSync(path, JSON.stringify(record, null, 2) + "\n");
  return { workspace, goal, behavior };
}

/** The same goal as `goal start` writes one now that registries are the default. */
// governs: none
export function registryGoal(t, options) {
  const fixture = repo(t, options);
  const path = join(fixture.workspace, ".gdd/goals", fixture.goal, "goal.json");
  const record = JSON.parse(readFileSync(path, "utf8"));
  record.test_registry_required = true;
  delete record.targeted_run_required;
  writeFileSync(path, JSON.stringify(record, null, 2) + "\n");
  return fixture;
}

// governs: none
export function registryOf({ workspace, goal }) {
  return JSON.parse(readFileSync(join(workspace, ".gdd/goals", goal, "registry.json"), "utf8"));
}

// governs: none
export function entry(fixture, title) {
  return registryOf(fixture).entries.find((item) => item.identity.title === title);
}

// governs: none
export function statuses(fixture) {
  return Object.fromEntries(registryOf(fixture).entries.map((item) => [item.identity.title ?? item.identity.listed_id ?? item.identity.entry_pattern, item.status]));
}

// governs: none
export function events({ workspace, goal }) {
  return readFileSync(join(workspace, ".gdd/goals", goal, "events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
}

// governs: none
export function init(fixture, ...titles) {
  return ok(fixture.workspace, ["test", "registry", "init", "--goal", fixture.goal, ...titles.flatMap((title) => ["--test", `test/a.test.mjs::${title}`])]);
}

// governs: none
export function evidence({ workspace, goal }) {
  return JSON.parse(readFileSync(join(workspace, ".gdd/goals", goal, "graph.json"), "utf8")).nodes.filter((node) => node.attributes?.kind === "test_run");
}

/** A repository whose runner gives exit codes only. */
// governs: none
export function exitGoal(t, script = "exit 0\n", command = "sh {files}") {
  const fixture = registryGoal(t, { config: false });
  const { workspace } = fixture;
  write(workspace, "checks/one.sh", script);
  write(workspace, "checks/two.sh", "exit 0\n");
  ok(workspace, ["test", "configure", "--pattern", "checks/*.sh", "--command", command, "--approved-by", "A Person"]);
  commit(workspace, "checks");
  return fixture;
}
