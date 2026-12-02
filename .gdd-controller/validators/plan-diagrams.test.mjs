// Process designer: Rodney Willis
// Diagrams are an expected part of every plan and never a gate: the drafting
// surfaces and the placeholders a new plan carries ask for them, and no plan
// command reads one.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderPlan } from "../lib/plans.mjs";
import { fileURLToPath } from "node:url";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|diagram fixtures convert plans only to show no command reads a diagram"];

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const repo = fileURLToPath(new URL("../../", import.meta.url));

function gdd(root, args) {
  const result = spawnSync(
    process.execPath,
    [controller, "--workspace", root, "--actor", "tester", "--now", "2026-09-24T12:00:00Z", ...args],
    { encoding: "utf8" },
  );
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

function workspace(t) {
  const root = fixtureDir("gdd-diagrams-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  gdd(root, ["init"]);
  return root;
}

const read = (path) => readFileSync(join(repo, path), "utf8").replace(/\r\n/g, "\n");

const DRAFTING_SURFACES = ["ro-plan"].flatMap((name) => [
  `.gdd-controller/interfaces/commands/${name}.md`,
  `.claude/skills/${name}/SKILL.md`,
  `.claude/commands/${name}.md`,
  `.codex/skills/${name}/SKILL.md`,
  `.pi/skills/${name}/SKILL.md`,
  `.github/prompts/${name}.prompt.md`,
]);

// verifies: B-d1a9ab15
test("every plan-drafting surface expects substantial Mermaid diagrams and a stated reason when omitted", () => {
  for (const path of DRAFTING_SURFACES) {
    const text = read(path);
    assert.match(text, /Mermaid/, `${path} names Mermaid`);
    assert.match(text, /\bexpected\b/, `${path} says diagrams are expected`);
    assert.match(text, /substantial/, `${path} asks for substantial diagrams`);
    assert.match(text, /sequenceDiagram/, `${path} names sequence diagrams`);
    assert.match(text, /says why in one line/, `${path} asks an omission to say why`);
    assert.match(text, /[Nn]othing (in the controller reads or )?refuses on diagrams/, `${path} says nothing refuses`);
  }
  const planSkill = read(".claude/skills/ro-plan/SKILL.md");
  assert.match(planSkill, /## Draw the plan/);
  assert.match(planSkill, /\*\*architecture\*\* diagram/);
  assert.match(planSkill, /\*\*workflow\*\* diagram/);
  assert.match(planSkill, /\*\*sequence\*\* diagram/);
  assert.match(planSkill, /not the only ones/);
  for (const kind of ["stateDiagram-v2", "erDiagram", "**data-flow**"]) assert.ok(planSkill.includes(kind), kind);
});

// verifies: B-d1a9ab15
test("the plan rule sheet and policy state the diagram expectation and that nothing refuses for it", () => {
  const rules = read(".gdd-controller/controller/plan-rules.md");
  assert.match(rules, /## Diagrams\n\nExpected, not gated\./);
  assert.match(rules, /nothing refuses for one missing/);
  const policy = read(".gdd-controller/controller/plan-policy.md");
  assert.match(policy, /### Diagrams at every level/);
  assert.match(policy, /nothing refuses for one missing/);
});

// verifies: B-08b1243d
test("a new plan's placeholders name the diagrams each level expects, on both roots", (t) => {
  const root = workspace(t);
  const created = gdd(root, ["plan", "new", "--name", "diagram placeholders", "--concept", "Authors write a page once."]);
  assert.equal(created.ok, true, JSON.stringify(created));
  const text = readFileSync(join(root, created.plan), "utf8");
  const blank = renderPlan({ name: "blank", now: "2026-09-24T12:00:00Z" });
  assert.match(blank, /## Concept\n\n_Not drafted yet — the broad statement of what the goal should produce, with an architecture diagram of the parts it touches\._/);
  assert.match(text, /## Workflows\n\n_Not drafted yet — [^\n]*drawn as Mermaid workflow and sequence diagrams \(or one line saying why none helps\)\._/);
  assert.match(text, /## Specifications\n\n_Not drafted yet — [^\n]*state, data-flow, or entity diagrams where they clarify, [^\n]*\._/);
  const defect = renderPlan({ name: "blank", resolves: ["B-00000000"], now: "2026-09-24T12:00:00Z" });
  assert.match(defect, /## Diagnosis\n\n_Not drafted yet — [^\n]*architecture diagram/);
  assert.match(defect, /## Fix\n\n_Not drafted yet — [^\n]*Mermaid workflow and sequence diagrams/);
  assert.match(defect, /## Verification\n\n_Not drafted yet — [^\n]*state, data-flow, or entity diagrams/);
});

// verifies: B-08b1243d
test("a plan with no diagram anywhere still specifies and converts to a goal", (t) => {
  const root = workspace(t);
  const created = gdd(root, ["plan", "new", "--name", "no drawings", "--concept", "Authors write a page once."]);
  const path = join(root, created.plan);
  writeFileSync(
    path,
    readFileSync(path, "utf8").replace(
      /## Workflows\n\n_Not drafted yet[^\n]*\n/,
      "## Workflows\n\nAn author opens a draft and publishes it. No diagram: a single step.\n",
    ),
  );
  const specified = gdd(root, ["plan", "specify", "--plan", created.plan]);
  assert.equal(specified.ok, true, JSON.stringify(specified));
  writeFileSync(
    path,
    readFileSync(path, "utf8").replace(
      /## Specifications\n\n_Not drafted yet[^\n]*\n/,
      "## Specifications\n\nThe page is published within one second.\n",
    ),
  );
  assert.doesNotMatch(readFileSync(path, "utf8"), /```mermaid/);
  const goal = gdd(root, [
    "plan", "to-goal", ...FIXTURE_NONE, "--plan", created.plan,
    "--outcome", "Authors publish a page once", "--success", "A page publishes within one second",
    "--risk", "lightweight",
  ]);
  assert.equal(goal.ok, true, JSON.stringify(goal));
});
