// Process designer: Rodney Willis
// The metadata-only route edited the workflow and the shared instructions. These
// cases hold what those edits had to leave alone, in a file a targeted run can
// select case by case, so a passing run credits each behavior by name.
import "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const CLOSE_CHECK_STEP = "- name: The goal on the branch must pass close-check";

// verifies: B-d1267c0b
test("every pull request runs close-check at its head after earlier failures, with the branch name kept out of the script", () => {
  const workflow = read("../../.github/workflows/gdd.yml");
  const start = workflow.indexOf(CLOSE_CHECK_STEP);
  assert.notEqual(start, -1, "the close-check step is missing");
  assert.ok(start > workflow.indexOf("- name: Exercise the controller"), "close-check runs after the earlier steps");
  const body = workflow.slice(start + CLOSE_CHECK_STEP.length);
  const next = body.search(/^\s*- name:/m);
  const step = next === -1 ? body : body.slice(0, next);
  assert.match(step, /if: \$\{\{ !cancelled\(\) && github\.event_name == 'pull_request' \}\}/);
  assert.match(step, /HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(step, /HEAD_REF: \$\{\{ github\.head_ref \}\}/);
  assert.doesNotMatch(step, /continue-on-error/, "a refusal must fail the job");
  const script = step.slice(step.indexOf("run: |"));
  assert.match(script, /goal\/\*\) node \.gdd-controller\/gdd\.mjs close-check --head "\$HEAD_SHA" --branch "\$HEAD_REF" --source ci ;;/);
  assert.match(script, /\*\) node \.gdd-controller\/gdd\.mjs close-check --head "\$HEAD_SHA" --source ci ;;/);
  assert.doesNotMatch(script, /\$\{\{/, "nothing is interpolated into the script");
  assert.doesNotMatch(script, /\|\| *true/, "a refusal must fail the job");
});

// verifies: B-8e1c07cf
test("shared guidance asks for plain language and puts an item's description before its exact identifier", () => {
  const plainly = "Always use simple, clear language, preferring non-technical descriptions";
  assert.ok(read("../constitution.md").includes(plainly));
  const instructions = read("../interfaces/instructions.md");
  assert.ok(instructions.includes(plainly));
  assert.ok(instructions.includes("name an item by its current title or its own statement/question before its exact identifier in parentheses"));
  assert.ok(instructions.includes("Qualify local identifiers with their actual owning goal, idea or plan when ambiguity is possible"));
  assert.ok(instructions.includes("use `Description unavailable (<exact identifier>)`"));
  assert.ok(instructions.includes("Keep exact identifiers and syntax in canonical records, machine output, executable commands"));
  for (const path of ["../interfaces/commands/ro.md", "../controller/dashboard-policy.md"]) {
    const guidance = read(path);
    assert.ok(guidance.includes("`IDEA: <title> (<id>)`, `PLAN: <title> (<plan path>)`, `GOAL: <title> (<id>)`"), path);
    assert.ok(guidance.includes("`Description unavailable (<exact identifier>)`"), path);
  }
});

// verifies: B-90264c6e
test("shared guidance keeps decision requests complete and the Before you accept list whole", () => {
  const instructions = read("../interfaces/instructions.md");
  for (const passage of [
    "Every decision request states what needs deciding and the affected behavior, lists all allowed choices, and explains each choice's practical consequences using available evidence.",
    "Give a defensible recommendation with reasons when supported; otherwise say that no supported recommendation is available and name the missing information.",
    "Do not invent options, impacts, advice or authority",
    "Checkpoint reports retain the decision digest and full-record link.",
    "Plain wording preserves criterion meaning, risks, uncertainty, evidence and approval boundaries.",
    "records no human answer",
    "show the controller's complete **Before you accept** list unchanged, in its original order",
  ]) assert.ok(instructions.includes(passage), passage);
});
