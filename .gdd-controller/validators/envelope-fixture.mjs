// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { reportInvocation, finishFixtureReview } from './certification-fixture.mjs';
import { commitFixtureSetup, fixtureToolPath, preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import { populateToolBin, windowsGitBash } from "./fakegit-fixture.mjs";
import { fixtureControllerArgs } from './session-fixture.mjs';
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here configures its own reviewer, so it must not inherit that one.
// governs: none
function sanitizeEnvelopeEnv() {
  delete process.env.GDD_CERTIFICATION_CONFIG;
}
// governs: none
const _envelopeEnvSanitized = sanitizeEnvelopeEnv();

// governs: none
export const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
// governs: none
export const processRoot = fileURLToPath(new URL("../", import.meta.url));
// governs: none
export const script = fileURLToPath(new URL("../scripts/certify.sh", import.meta.url));

// governs: none
export function gdd(root, args, { now = "2026-09-25T12:00:00Z", actor = "agent" } = {}) {
  preTargetedCloseFixture(root, args);
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--actor", actor, "--now", now, ...args]), { encoding: "utf8", env: { ...process.env, GDD_GATES_RUNNING: "1" } });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  const answer = JSON.parse(result.stdout);
  return args[0] === "certify" && args[1] === "run" ? finishFixtureReview(answer, next => gdd(root, next, { now, actor }), args, root) : answer;
}

// governs: none
export function text(root, args) {
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--actor", "agent", "--now", "2026-09-25T12:00:00Z", ...args]), { encoding: "utf8" });
  assert.ok(result.stdout, result.stderr);
  return result.stdout;
}

// governs: none
export function git(root, ...args) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}

// governs: none
export function workspace() {
  const root = fixtureDir("gdd-envelope-");
  git(root, "init", "-q");
  git(root, "config", "user.email", "t@t");
  git(root, "config", "user.name", "t");
  git(root, "commit", "-q", "--allow-empty", "-m", "base");
  assert.equal(gdd(root, ["init"]).ok, true);
  commitFixtureSetup(root);
  return root;
}

// governs: none
export function capture(root, statement, path, extra = []) {
  const captured = gdd(root, ["behavior", "capture", "--statement", statement, "--applies-to", path, ...extra]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.behavior_id;
}

// governs: none
export const START = ["--title", "Probe run", "--outcome", "the probe prints the time", "--success", "the time is printed"];

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
// governs: none
export const FIXTURE_NONE = ["--input-form", "none|the fixture reads no input it does not control"];

/** A goal rooted in a fresh defect, with any extra flags; the fixture none unless extra states input forms. */
// governs: none
export function defectGoal(root, slug, extra = []) {
  const defect = capture(root, `The probe for ${slug} prints nothing.`, "src/probe.mjs", ["--defect", "it should print the time"]);
  const forms = extra.includes("--input-form") ? [] : FIXTURE_NONE;
  const started = gdd(root, ["goal", "start", ...START, "--slug", slug, "--from-defect", defect, ...forms, ...extra]); if (started.ok) gdd(root, ["test", "registry", "init", "--goal", started.goal_id, "--empty", "--reason", "the fixture goal has no tests of its own to run"]); return started;
}

// governs: none
export function goalJson(root, goalId) {
  return JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "goal.json"), "utf8"));
}

/** An Input forms subsection stating the explicit none. */
// governs: none
export const INPUT_FORMS_NONE = "### Input forms\n\n**Departs from the obvious**\n\n- _None: every input follows its type's convention._\n";

/** Replace the Input forms subsection with `body` (a whole subsection, heading included). */
// governs: none
export function writeInputForms(path, body) {
  const before = readFileSync(path, "utf8");
  const after = before.replace(/### Input forms\n\n[\s\S]*?\n(?=### )/, `${body}\n`);
  assert.ok(/### Input forms\n/.test(before), "the subsection was there to replace");
  writeFileSync(path, after);
}

/**
 * A fully drafted plan whose Specifications end with `specExtra`; its Input
 * forms state the explicit none unless `stub`. Returns its file name and path.
 */
// governs: none
export function draftedPlan(root, name, specExtra = "", { stub = false } = {}) {
  const made = gdd(root, ["plan", "new", "--name", name, "--concept", "Build the probe so it prints the time"]);
  assert.equal(made.ok, true, JSON.stringify(made));
  const path = join(root, made.plan);
  const body = readFileSync(path, "utf8")
    .replace(/## Workflows\n\n_Not drafted yet[^\n]*\n/, "## Workflows\n\nA person runs the probe and reads the time.\n")
    .replace(/## Specifications\n\n_Not drafted yet[^\n]*\n/, `## Specifications\n\nThe probe prints the time in UTC.\n\n${specExtra}`);
  writeFileSync(path, body);
  if (!stub) writeInputForms(path, INPUT_FORMS_NONE);
  return { file: made.plan.replace(/^\.gdd\/plans\//, ""), path };
}

// governs: none
export const ENVELOPE_ROWS = [
  "### Operating envelope",
  "",
  "- **narrow** — ENV-root-only — environment — The probe is only run from the repository root.",
  "- **widen** — ENV-file-size — input — Plan files up to 50 MB.",
  "- **remove** — ENV-os-windows-wsl",
  "",
].join("\n");

// governs: none
export function section(brief, heading) {
  const lines = brief.split("\n");
  const start = lines.findIndex((line) => line.startsWith(heading));
  assert.ok(start >= 0, `no ${heading} in the brief`);
  const end = lines.findIndex((line, index) => index > start && line === "");
  return lines.slice(start, end);
}

// governs: none

/** A reviewer that prints `stdout`, as `certify run` invokes it. Returns its path. */
export function reviewer(root, stdout) {
  const path = fixtureToolPath(root, "reviewer.mjs");
  writeFileSync(path, `process.stdout.write(${JSON.stringify(stdout)});\n`);
  assert.equal(gdd(root, ["certify", "configure", "--reviewer", "fixture", "--invoke", reportInvocation(`node '${path.replaceAll("\\", "/")}' {brief}`, { fail: /NOT MET|VERDICT: FAIL/.test(stdout), incomplete: /ran out of time/.test(stdout) }), "--approved-by", "Rodney Willis"]).ok, true);
  return path;
}

// governs: none

/** The prompt certify.sh hands a fake review CLI for a brief whose first line is `firstLine`. */
export function promptFor(firstLine) {
  const root = fixtureDir("gdd-envelope-prompt-");
  const home = join(root, "home");
  mkdirSync(home);
  const init = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "init"]), { encoding: "utf8" });
  assert.equal(JSON.parse(init.stdout).ok, true, init.stdout);
  const tool = process.platform === "win32" ? "claude" : "codex";
  // The prompt is what the CLI is handed. On win32 certify-permissions refuses codex, so use claude there.
  const set = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "models", "set", "--role", "certifier",
    "--rung", `${tool} fixture high`, "--approved-by", "tester"]), { encoding: "utf8" });
  assert.equal(JSON.parse(set.stdout).ok, true, set.stdout);
  symlinkSync(processRoot.replace(/[\\/]$/, ""), join(root, ".gdd-controller"), process.platform === "win32" ? "junction" : "dir");
  const bin = join(root, "bin");
  mkdirSync(bin);
  const log = join(root, "calls.log");
  writeFileSync(join(bin, tool), `#!/bin/sh\nprintf '%s\\n' "${tool} $*" >> "${log.replaceAll("\\", "/")}"\necho "VERDICT: PASS"\n`);
  chmodSync(join(bin, tool), 0o755);
  const pathEnv = process.platform === "win32"
    ? populateToolBin(bin, ["node", "bash", "sh", "sleep", "tee", "rm", "cat", "mktemp", "kill"]).join(delimiter)
    : (() => {
        for (const toolName of ["node", "bash", "sh", "sleep", "tee", "rm", "cat", "mktemp", "kill"]) {
          const found = spawnSync("sh", ["-c", `command -v ${toolName}`], { encoding: "utf8" }).stdout.trim();
          if (found && found.startsWith("/")) symlinkSync(found, join(bin, toolName));
        }
        return bin;
      })();
  const brief = join(root, "brief.md");
  writeFileSync(brief, `${firstLine}\n`);
  const { GDD_CERTIFY_RUNG_TIMEOUT: _inherited, ...base } = process.env;
  const bashExe = process.platform === "win32" ? windowsGitBash() : "bash";
  const result = spawnSync(bashExe, [script, brief, root], { encoding: "utf8", env: { ...base, PATH: pathEnv, HOME: home } });
  assert.equal(result.status, 0, result.stderr);
  const prompt = readFileSync(log, "utf8").split("\n").find((line) => line.startsWith(`${tool} `));
  assert.ok(prompt, `${tool} was invoked`);
  return prompt;
}
