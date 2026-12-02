// Process designer: Rodney Willis
// Certification churn: a reviewer that stops at the first failure, or a fixer
// that patches the reported instance instead of its root cause, costs a round
// per sibling case. These tests lock the instructions that ask the reviewer to
// report every failure with its root cause and siblings, and the fixer to fix
// that root cause with sibling regression tests before re-certifying. They sit
// in their own file so the timing tests in certify-script.test.mjs stay apart.

import { fixtureDir } from "./fixture-temp.mjs";
import { populateToolBin, windowsGitBash, withPath } from "./fakegit-fixture.mjs";
import { helperOnPosix } from "./certify-script-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("../", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const script = fileURLToPath(new URL("../scripts/certify.sh", import.meta.url));

/**
 * Run certify.sh once against a brief whose first line is `firstLine`, with a
 * fake codex on an otherwise provider-free PATH, and return the prompt codex
 * was handed.
 */
function promptFor(firstLine) {
  const root = fixtureDir("gdd-certify-churn-");
  const home = join(root, "home");
  mkdirSync(home);
  const init = spawnSync(process.execPath, [controller, "--workspace", root, "init"], { encoding: "utf8" });
  assert.equal(JSON.parse(init.stdout).ok, true, init.stdout);
  // The prompt is what codex is handed. The seeded certifier no longer names
  // that provider, so this case puts one codex rung on the ladder itself.
  const set = spawnSync(process.execPath, [controller, "--workspace", root, "models", "set", "--role", "certifier",
    "--rung", "codex fixture high", "--approved-by", "tester"], { encoding: "utf8" });
  assert.equal(JSON.parse(set.stdout).ok, true, set.stdout);
  symlinkSync(processRoot.replace(/[\\/]$/, ""), join(root, ".gdd-controller"), process.platform === "win32" ? "junction" : "dir");
  const bin = join(root, "bin");
  mkdirSync(bin);
  const log = join(root, "calls.log");
  writeFileSync(join(bin, "codex"), `#!/bin/sh\nprintf '%s\\n' "codex $*" >> "${log.replace(/\\/g, "/")}"\necho "VERDICT: PASS"\n`);
  chmodSync(join(bin, "codex"), 0o755);
  const pathEnv = populateToolBin(bin, ["node", "bash", "sh", "sleep", "tee", "rm"]).join(delimiter);
  helperOnPosix({ root, bin });
  const brief = join(root, "brief.md");
  writeFileSync(brief, `${firstLine}\n`);
  const { GDD_CERTIFY_RUNG_TIMEOUT: _inherited, ...base } = process.env;
  const result = spawnSync(windowsGitBash(), [script, brief, root], { encoding: "utf8", env: withPath({ ...base, HOME: home }, pathEnv) });
  assert.equal(result.status, 0, result.stderr);
  const prompt = readFileSync(log, "utf8").split(/\r?\n/).find((line) => line.startsWith("codex "));
  assert.ok(prompt, "codex was invoked");
  return prompt;
}

/** The every-failure and root-cause rules both brief kinds carry. */
function everyFailureRules(prompt, sweep = true) {
  assert.match(prompt, /Report EVERY distinct failure you find, each with its own exact reproducing command/);
  assert.match(prompt, /do not stop at the first failure/);
  assert.match(prompt, /keep hunting for siblings that share its root cause/);
  assert.match(prompt, /name that root cause/);
  assert.match(prompt, /A NOT MET lists every failing case you know of/);
  assert.match(prompt, /an exact reproducing command for each failing case/);
  assert.doesNotMatch(prompt, /an exact command that reproduces the failure/);
  // The rules that keep a FAIL substantive are untouched.
  if (sweep) assert.match(prompt, /Reserve NOT MET, and VERDICT: FAIL, for substantive defects only/);
  else {
    assert.match(prompt, /review phase has no verdict and no assessments/);
    assert.match(prompt, /Propose FAIL only for still_failing findings with both bars met/);
  }
  assert.match(prompt, /under a heading reading exactly 'Notes \(non-blocking\)'/);
  assert.match(prompt, /Notes never change an item's verdict or the final verdict/);
  assert.match(prompt, /by its reasonable reading/);
}

// verifies: B-8af370aa
test("certify.sh's goal prompt asks for every failure, its root cause and its siblings", () => {
  everyFailureRules(promptFor("Certification brief: GOAL-2026-09-fixture"), false);
});

// verifies: B-8af370aa
test("certify.sh's sweep prompt asks for every failure, its root cause and its siblings, with no follow-up-round text", () => {
  const prompt = promptFor("Consistency sweep brief: GOAL-2026-09-fixture (work item WORK-0001), batch 1 of 1");
  everyFailureRules(prompt);
  assert.match(prompt, /This brief is ONE BATCH of a consistency sweep/);
  assert.doesNotMatch(prompt, /FOLLOW-UP ROUND/);
  assert.doesNotMatch(prompt, /preservation constraint/);
});

// verifies: B-8af370aa
test("certify.sh's goal prompt judges preservation constraints against the changed code, and owns a pre-existing failure in what the goal preserves or changes", () => {
  const prompt = promptFor("Certification brief: GOAL-2026-09-fixture");
  assert.match(prompt, /Judge every preservation constraint against the changed code and the controller\\?'s gate results\./);
  assert.match(prompt, /A failure in a behavior this goal preserves or changes is this goal's to fix, whether or not the goal's diff caused it/);
  assert.doesNotMatch(prompt, /as deeply as a new criterion/);
});

// verifies: B-8af370aa
test("certify.sh's goal prompt hunts siblings of each previous root cause across the whole tree on a follow-up round, keeping the diff scoping", () => {
  const prompt = promptFor("Certification brief: GOAL-2026-09-fixture");
  assert.match(prompt, /For each root cause the previous round named, hunt for its siblings across the whole tree, not only the diff/);
  // The existing follow-up scoping stays: this adds a hunt, not a full re-run.
  assert.match(prompt, /Re-examine every criterion and constraint the previous round marked NOT MET/);
  assert.match(prompt, /Carry each criterion and constraint the previous round marked MET forward with its citation/);
  assert.match(prompt, /Inspect the supplied gate results; do not rerun controller gates\./);
  assert.match(prompt, /Do not run git diff base_commit\.\.HEAD on a follow-up round/);
});

const FIXER_RULE = /fix the root cause the certifier named, not only the instance it reported, and add regression tests for that root cause's sibling cases before re-certifying/;

// verifies: B-bf608c44
test("code-quality-policy.md tells the fixer to fix a certification FAIL's root cause and test its siblings", () => {
  const policy = readFileSync(join(processRoot, "controller/code-quality-policy.md"), "utf8");
  assert.match(policy.replace(/\s+/g, " "), FIXER_RULE);
});

function certifyChurnCase1(surface) {
    const text = readFileSync(join(repoRoot, surface), "utf8");
    assert.match(text.replace(/\s+/g, " "), FIXER_RULE);
  }

// verifies: B-bf608c44
test(".gdd-controller/interfaces/commands/ro-run.md tells the fixer to fix a certification FAIL's root cause and test its siblings", () => certifyChurnCase1(".gdd-controller/interfaces/commands/ro-run.md"));

// verifies: B-bf608c44
test(".gdd-controller/controller/certification-procedure.md tells the fixer to fix a certification FAIL's root cause and test its siblings", () => certifyChurnCase1(".gdd-controller/controller/certification-procedure.md"));

// verifies: B-bf608c44
test(".claude/skills/ro-run/SKILL.md tells the fixer to fix a certification FAIL's root cause and test its siblings", () => certifyChurnCase1(".claude/skills/ro-run/SKILL.md"));

// verifies: B-bf608c44
test(".claude/commands/ro-run.md tells the fixer to fix a certification FAIL's root cause and test its siblings", () => certifyChurnCase1(".claude/commands/ro-run.md"));

// verifies: B-bf608c44
test(".codex/skills/ro-run/SKILL.md tells the fixer to fix a certification FAIL's root cause and test its siblings", () => certifyChurnCase1(".codex/skills/ro-run/SKILL.md"));

// verifies: B-bf608c44
test(".pi/skills/ro-run/SKILL.md tells the fixer to fix a certification FAIL's root cause and test its siblings", () => certifyChurnCase1(".pi/skills/ro-run/SKILL.md"));

// verifies: B-bf608c44
test(".grok/skills/ro-run/SKILL.md tells the fixer to fix a certification FAIL's root cause and test its siblings", () => certifyChurnCase1(".grok/skills/ro-run/SKILL.md"));

// verifies: B-bf608c44
test(".agents/skills/ro-run/SKILL.md tells the fixer to fix a certification FAIL's root cause and test its siblings", () => certifyChurnCase1(".agents/skills/ro-run/SKILL.md"));

// verifies: B-bf608c44
test(".github/prompts/ro-run.prompt.md tells the fixer to fix a certification FAIL's root cause and test its siblings", () => certifyChurnCase1(".github/prompts/ro-run.prompt.md"));

// verifies: B-c04ae6e6
test("certify.sh tells a certifier to answer an empty list with a bare None. and to explain under Notes", () => {
  for (const firstLine of ["Certification brief: GOAL-2026-09-fixture", "Consistency sweep brief: GOAL-2026-09-fixture (work item WORK-0001), batch 1 of 1"]) {
    const prompt = promptFor(firstLine);
    assert.match(prompt, /write exactly 'None\.' alone on its line under that heading/, firstLine);
    assert.match(prompt, /put any explanation under 'Notes \(non-blocking\)'/, firstLine);
    assert.match(prompt, /any other text under a heading is read as an entry/, firstLine);
  }
});
