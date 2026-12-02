// Process designer: Rodney Willis
// The escalation table every instruction surface carries, `gdd contract`'s
// three lists, and the refusal of self-approval inside a rung gdd run launched.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ESCALATION, HUMAN_TRIGGERS, RESERVED_TRIGGERS, escalationTable } from "../lib/transitions.mjs";
import { generateContract } from "../lib/contract.mjs";
import { renderSurfaces, surfaceDrift } from "../lib/surfaces.mjs";

const processRoot = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "");
const INSTRUCTIONS = ["CLAUDE.md", "AGENTS.md", ".github/copilot-instructions.md"];

// verifies: B-8f81fbd0
test("every rendered instruction surface carries the generated three-column table", (t) => {
  const root = fixtureDir("gdd-escalation-surfaces-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const table = escalationTable();
  assert.match(table.split("\n")[0], /^\| Act alone \| Independent assessment \| Person \|$/);
  const rendered = renderSurfaces(processRoot, root);
  for (const path of INSTRUCTIONS) assert.ok(rendered[path].includes(table), `${path} carries the table`);
});

// verifies: B-84181f2e
test("the four reserved triggers go to a person and material_intent_change is assessed first", () => {
  assert.deepEqual(RESERVED_TRIGGERS, [
    "destructive_or_irreversible_effect",
    "trust_boundary_or_regulated_data_change",
    "breaking_contract_or_high_blast_radius_migration",
    "authority_expansion_or_external_commitment",
  ]);
  assert.ok(!RESERVED_TRIGGERS.includes("material_intent_change"));
  assert.ok(HUMAN_TRIGGERS.includes("material_intent_change"));
  const policy = readFileSync(join(processRoot, "controller/human-control-policy.md"), "utf8");
  for (const trigger of RESERVED_TRIGGERS) assert.ok(policy.includes(trigger), "policy names " + trigger);
  assert.ok(policy.includes("material_intent_change"));
});

// verifies: B-8f81fbd0
test("the person column is the four reserved triggers and assessment lists outcome or scope changes, waivers and retirements", () => {
  assert.deepEqual(ESCALATION.person, RESERVED_TRIGGERS);
  assert.equal(ESCALATION.person.length, 4);
  assert.deepEqual(ESCALATION.independent_assessment, ["outcome or scope changes", "finding and work waivers", "behavior retirements"]);
});

// verifies: B-8f81fbd0
test("gdd contract prints the same three lists", () => {
  assert.deepEqual(generateContract(processRoot).escalation, {
    act_alone: ESCALATION.act_alone, independent_assessment: ESCALATION.independent_assessment, person: ESCALATION.person,
  });
});

// verifies: B-8f81fbd0
test("surfaces check reports drift when a surface's table differs from the lists", (t) => {
  const root = fixtureDir("gdd-escalation-drift-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(renderSurfaces(processRoot, root))) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), path === "CLAUDE.md" ? content.replace("| behavior retirements |", "| nothing |") : content);
  }
  assert.deepEqual(surfaceDrift(processRoot, root).map((entry) => entry.path), ["CLAUDE.md"]);
});

// verifies: B-8f81fbd0
test("no agent-facing file lists the two historical labels as a reason to stop", () => {
  const files = [
    "controller/human-control-policy.md", "controller/autonomous-behavior-refinement-policy.md",
    "interfaces/instructions.md", "interfaces/commands/ro-goal.md", "interfaces/commands/ro-run.md",
    "controller/close-procedure.md", "controller/behavior-capture-guide.md",
    "controller/certification-procedure.md", "controller/command-contract.md",
    "controller/goal-contract.md",
  ];
  for (const file of files) {
    const text = readFileSync(join(processRoot, file), "utf8");
    assert.doesNotMatch(text, /risk_acceptance_or_control_waiver|high_consequence_unresolved_ambiguity/, file);
  }
  assert.ok(readdirSync(join(processRoot, "interfaces/commands")).length > 0);
});

function run(extraEnv, args) {
  const repo = fixtureDir("gdd-self-approval-");
  const env = { ...process.env };
  delete env.GDD_RUN_SANDBOX;
  const result = spawnSync(process.execPath, [join(processRoot, "gdd.mjs"), "--workspace", repo, ...args],
    { cwd: repo, encoding: "utf8", env: { ...env, ...extraEnv } });
  rmSync(repo, { recursive: true, force: true });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

// verifies: B-c4d4e585
test("inside a gdd run rung, --approved-by equal to --actor refuses and says a person must be named", () => {
  for (const [approver, actor] of [["codex", "codex"], ["  Codex ", "codex"]]) {
    const result = run({ GDD_RUN_SANDBOX: "workspace-write" }, ["models", "set", "--approved-by", approver, "--actor", actor]);
    assert.notEqual(result.status, 0);
    assert.match(result.out, /self_approval_refused/);
    assert.match(result.out, /a person must be named/);
  }
});

// verifies: B-c4d4e585
test("outside a rung, or naming a different person, the same flags are not refused as self-approval", () => {
  const outside = run({}, ["models", "set", "--approved-by", "codex", "--actor", "codex"]);
  assert.doesNotMatch(outside.out, /self_approval_refused/);
  const inside = run({ GDD_RUN_SANDBOX: "workspace-write" }, ["models", "set", "--approved-by", "Rodney Willis", "--actor", "codex"]);
  assert.doesNotMatch(inside.out, /self_approval_refused/);
});
