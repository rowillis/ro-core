// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parsePlan, withMeta } from "../lib/plans.mjs";
import { fileURLToPath } from "node:url";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
// governs: none
export const FIXTURE_NONE = ["--input-form", "none|defect plan fixtures emit goals only to test the plan"];

// governs: none
export const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

// governs: none
export function gdd(root, args, { now = "2026-09-04T12:00:00Z" } = {}) {
  const result = spawnSync(
    process.execPath,
    [controller, "--workspace", root, "--actor", "tester", "--now", now, ...args],
    { encoding: "utf8" },
  );
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

// governs: none
export function workspace(t) {
  const root = fixtureDir("gdd-defect-plan-");
  t.after(() => spawnSync("rm", ["-rf", root]));
  gdd(root, ["init"]);
  return root;
}

/** A fresh active behavior carrying a defect, ready for --defect / --resolves. */
// governs: none
export function defectBehavior(root, statement, appliesTo = "src/fixture.ts") {
  const captured = gdd(root, ["behavior", "capture",
    "--statement", statement, "--applies-to", appliesTo, "--defect", `${statement} (defect)`]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.behavior_id;
}

/** An active behavior with no defect on it. */
// governs: none
export function plainBehavior(root, statement, appliesTo = "src/fixture.ts") {
  const captured = gdd(root, ["behavior", "capture", "--statement", statement, "--applies-to", appliesTo]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.behavior_id;
}

// governs: none
export function retire(root, behaviorId) {
  const removed = gdd(root, ["behavior", "remove", "--behavior", behaviorId, "--reason", "fixture", "--approved-by", "tester"]);
  assert.equal(removed.ok, true, JSON.stringify(removed));
}

/** The goal's own stored snapshot, not the in-memory object a command echoes back. */
// governs: none
export function goalFromDisk(root, goalId) {
  return JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "goal.json"), "utf8"));
}

/** Replace an undrafted section's placeholder with real prose, by heading. */
// governs: none
export function draft(path, heading, body) {
  const text = readFileSync(path, "utf8");
  const next = text.replace(
    new RegExp(`## ${heading}\\n\\n_Not drafted yet[\\s\\S]*?(?=\\n## |$)`),
    `## ${heading}\n\n${body}\n`,
  );
  assert.notEqual(next, text, `no undrafted ${heading} section found`);
  writeFileSync(path, next);
}

/** A defect plan with n fixture defects, Fix and Verification already drafted. */
// governs: none
export function defectPlan(root, name, defectIds, { diagnosis = "Shared root cause, written up in prose." } = {}) {
  const args = ["plan", "new", "--name", name, "--diagnosis", diagnosis];
  for (const id of defectIds) args.push("--defect", id);
  const created = gdd(root, args);
  assert.equal(created.ok, true, JSON.stringify(created));
  const path = join(root, created.plan);
  draft(path, "Fix", "Each defect gets its own slice.");
  draft(path, "Verification", "Each fix is proven by a regression test.");
  return { plan: created.plan, path };
}
