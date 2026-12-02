// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { repoKind } from "../lib/bundle.mjs";
import { validateGoal } from "../lib/audit.mjs";
import { literal } from "../lib/presentation.mjs";
import { WORK_HEADING, WORK_STUB, parsePlan, parseWorkList, planApprovalDigest, planApprovalState, readSliceContracts, readSliceLedger, withMeta, withoutMeta, withSliceLine } from "../lib/plans.mjs";

// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here configures its own reviewer, so it must not inherit that one.
// governs: none
function sanitizePlanSlicesEnv() {
  delete process.env.GDD_CERTIFICATION_CONFIG;
}
// governs: none
const _planSlicesEnvSanitized = sanitizePlanSlicesEnv();

// governs: none
export const FIXTURE_NONE = ["--input-form", "none|slice ledger fixtures emit goals only to read the ledger"];

// governs: none
export const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

// governs: none
export function gdd(root, args, { now = "2026-10-01T12:00:00Z", actor = "tester", text = false, exit = 0 } = {}) {
  preTargetedCloseFixture(root, args);
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", actor, "--now", now, ...args, ...(text ? ["--text"] : [])], { encoding: "utf8", maxBuffer: 30 * 1024 * 1024 });
  assert.equal(result.error, undefined);
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  if (text) {
    assert.equal(result.status, exit, result.stdout + result.stderr);
    preTargetedCloseFixture(root, args, { ok: result.status === 0 });
    return result.stdout;
  }
  preTargetedCloseFixture(root, args, JSON.parse(result.stdout));
  const answer = JSON.parse(result.stdout);
  if (answer.ok && answer.goal_id && ["goal start", "plan emit", "plan to-goal", "idea to-goal"].includes(args.slice(0, 2).join(" "))) {
    preTargetedCloseFixture(root, ["goal", "close", "--goal", answer.goal_id]);
  }
  return answer;
}

// governs: none
export function workspace(t) {
  const root = fixtureDir("gdd-plan-slices-");
  t.after(() => spawnSync("rm", ["-rf", root]));
  gdd(root, ["init"]);
  return root;
}

// governs: none
export const CONTRACT = [
  "**Slice 1: the first part**", "",
  "Outcome: the first part is observable.", "",
  "1. The first part answers.", "",
  "**Slice 2: the second part**", "",
  "Outcome: the second part is observable.", "",
  "2. The second part answers",
  "   when asked twice:",
  "   - once with a flag;",
  "     - nested under it;",
  "   - once without.",
  "3. The second part stays quiet.", "",
  "**Slice 3: the third part**", "",
  "Outcome: the third part is observable.", "",
  "4. The third part answers.", "",
];

// governs: none
export const ROWS = [
  "- **First part** — implement — slice 1",
  "- **Second part** — implement — slice 2",
  "- **Second part tests** — verify — slice 2",
  "- **Third part** — implement — slice 3",
  "- **Shared docs** — document",
];

/** A drafted stream plan with sliced Work rows and, unless `contract` is null, slice groups. */
// governs: none
export function streamPlan(root, name, { rows = ROWS, contract = CONTRACT } = {}) {
  const created = gdd(root, ["plan", "new", "--name", name, "--concept", "A stream in three slices."]);
  assert.equal(created.ok, true, JSON.stringify(created));
  const path = join(root, created.plan);
  let text = readFileSync(path, "utf8");
  text = text.replace(/## Workflows\n\n_Not drafted yet[^\n]*\n/, "## Workflows\n\nDrafted for the fixture.\n");
  text = text.replace(/_Not drafted yet — formulas[^\n]*\n/, "The specifications, in full.\n");
  const at = text.indexOf(WORK_STUB);
  assert.notEqual(at, -1);
  const acceptance = contract ? `### Acceptance criteria\n\n${contract.join("\n")}\n` : "";
  text = text.slice(0, at) + acceptance + `### ${WORK_HEADING}\n\n${rows.join("\n")}\n` + text.slice(at + WORK_STUB.length + 1);
  writeFileSync(path, text);
  gdd(root, ["plan", "specify", "--plan", created.plan]);
  return { plan: created.plan, file: created.plan.replace(".gdd/plans/", ""), path };
}

// governs: none
export const read = (path) => readFileSync(path, "utf8");

// governs: none
export const sliceLines = (path) => read(path).split("\n").filter((line) => line.startsWith("> Slice "));

// governs: none
export const titles = (result) => result.created.work.map((item) => item.title);

// governs: none
export function scopedBehavior(root, statement, path) {
  const captured = gdd(root, ["behavior", "capture", "--statement", statement, "--applies-to", path]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.behavior_id;
}

// governs: none
export function emit(root, plan, extra = []) {
  return gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", plan.plan, ...extra]);
}

/** Drive an emitted goal to satisfied: every minted item done, every criterion and constraint evidenced. */
// governs: none
export function satisfy(root, goalId, options = {}) {
  const graph = JSON.parse(read(join(root, ".gdd", "goals", goalId, "graph.json")));
  for (const node of graph.nodes.filter((item) => item.type === "work_item")) {
    gdd(root, ["work", "start", "--goal", goalId, "--node", node.id]);
    gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", node.id]);
  }
  for (const node of graph.nodes.filter((item) => ["success_criterion", "constraint"].includes(item.type))) {
    gdd(root, ["evidence", "record", "--goal", goalId, "--subject", node.id, "--kind", "test", "--verdict", "pass", "--summary", "fixture evidence"]);
  }
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
    "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--summary", "certified for fixture purposes"]);
  return gdd(root, ["goal", "close", "--goal", goalId], options);
}

/* plan emit --all (slice 3) ------------------------------------------------- */

// governs: none
export const goalJson = (root, goalId) => JSON.parse(read(join(root, ".gdd", "goals", goalId, "goal.json")));

// governs: none
export const releaseJson = (root, id) => JSON.parse(read(join(root, ".gdd", "releases", `${id}.json`)));

// governs: none
export const goalStatus = (root, goalId) => JSON.parse(read(join(root, ".gdd", "goals", goalId, "goal.json"))).status;
