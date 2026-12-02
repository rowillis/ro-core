// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import { reportInvocation, finishFixtureReview } from "./certification-fixture.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acceptancePresentation, decisionExplanation, literal, readableProse, readableResult, referenceRecords, references, responseRecords, workspaceReferences } from "../lib/presentation.mjs";
import { costTotals, renderCostRows } from "../lib/cost.mjs";
import { renderGoal, renderIdea } from "../lib/render.mjs";
import { paths } from "../lib/core.mjs";
import { validateGoal, VALIDATORS } from "../lib/audit.mjs";
import { INPUT_FORMS_STUB, OUTCOME_DELTA_STUB } from "../lib/plans.mjs";
import { validateAgainst } from "../lib/schema.mjs";

// governs: none
export const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

// governs: none
export const fixedNow = "2026-10-10T01:00:00Z";

// governs: none
export function invoke(root, args, text = false) {
  preTargetedCloseFixture(root, args);
  const run = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--now", fixedNow, ...args, ...(text ? ["--text"] : ["--json"])]), { encoding: "utf8" });
  assert.ok(run.stdout, run.stderr);
  if (text && process.env.PRESENTATION_CAPTURE) appendFileSync(process.env.PRESENTATION_CAPTURE, `${JSON.stringify({ args, exit_code: run.status })}\n${run.stdout}\n`);
  if (text) return run.stdout;
  preTargetedCloseFixture(root, args, JSON.parse(run.stdout));
  const answer = JSON.parse(run.stdout);
  if (answer.ok && answer.goal_id && ["goal start", "plan emit", "plan to-goal", "idea to-goal"].includes(args.slice(0, 2).join(" "))) {
    preTargetedCloseFixture(root, ["goal", "close", "--goal", answer.goal_id]);
  }
  return answer;
}

// Each `goal close` call writes its own close-attempt record, so only that path differs between repeats.
// governs: none
export const anyAttempt = answer => JSON.parse(JSON.stringify(answer).replace(/\.gdd\/close-attempts\/\d{8}T\d{9}Z-[0-9a-f]{8}\.json/g, ".gdd/close-attempts/ATTEMPT.json"));

// governs: none
export function fixture(t) {
  const root = fixtureDir("gdd-presentation-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(invoke(root, ["init"]).ok, true);
  return root;
}

// governs: none
export function start(root, slug, title = "Ship readable reports", extra = []) {
  const behavior = invoke(root, ["behavior", "capture", "--statement", `Synthetic defect for ${slug}`, "--applies-to", "fixture.mjs", "--defect", "Synthetic undesired behavior for a test root"]);
  assert.equal(behavior.ok, true, JSON.stringify(behavior));
  const goal = invoke(root, ["goal", "start", "--title", title, "--slug", slug, "--outcome", "People can read progress", "--success", "Every report retains its evidence", "--risk", "lightweight", "--from-defect", behavior.behavior_id, "--input-form", "none|Synthetic fixture has no product inputs", ...extra]);
  assert.equal(goal.ok, true, JSON.stringify(goal));
  return { id: goal.goal_id, behavior: behavior.behavior_id };
}

// governs: none
export function stored(root, id, file = "graph.json") { return JSON.parse(readFileSync(join(root, ".gdd/goals", id, file), "utf8")); }
