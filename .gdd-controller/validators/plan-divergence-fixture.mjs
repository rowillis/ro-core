// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { BEHAVIOR_DELTA_HEADING, BEHAVIOR_DELTA_STUB, behaviorDeltaBody, opensWithPlaceholder, parseBehaviorDelta, parseOperatingEnvelope, parsePlan, parseWorkList, visibleScanner } from "../lib/plans.mjs";
import { fileURLToPath } from "node:url";
import { repoKind } from "../lib/bundle.mjs";

// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here configures its own reviewer, so it must not inherit that one.
// governs: none
function sanitizePlanDivergenceEnv() {
  delete process.env.GDD_CERTIFICATION_CONFIG;
}
// governs: none
const _planDivergenceEnvSanitized = sanitizePlanDivergenceEnv();

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
// governs: none
export const FIXTURE_NONE = ["--input-form", "none|divergence fixtures emit goals only to compare them with their plan"];

// governs: none
export const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

// governs: none
export const WHY = "the exporter turned out to need its own rule, decided while implementing";

// governs: none
export function gdd(root, args, { now = "2026-09-07T12:00:00Z" } = {}) {
  preTargetedCloseFixture(root, args);
  const argv = ["--workspace", root, "--actor", "tester", "--now", now, ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

// governs: none
export function workspace() {
  const root = fixtureDir("gdd-divergence-");
  gdd(root, ["init"]);
  return root;
}

// governs: none
export function capture(root, statement, appliesTo, extra = []) {
  const captured = gdd(root, ["behavior", "capture", "--statement", statement, "--applies-to", appliesTo, ...extra]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.behavior_id;
}

/** Replace a section's placeholder with real prose, as a person editing would. */
// governs: none
export function draft(path, heading, body) {
  const text = readFileSync(path, "utf8");
  writeFileSync(path, text.replace(
    new RegExp(`## ${heading}\\n\\n_Not drafted yet[\\s\\S]*?(?=\\n## |$)`),
    `## ${heading}\n\n${body}\n`,
  ));
}

/**
 * Replace the Specifications section's own placeholder line and nothing else,
 * so the `### Behavior delta` subsection `plan new` emitted under it survives.
 * This is the author who drafts their specifications and never touches the
 * buckets, which is the whole point of the controller writing them.
 */
// governs: none
export function draftSpecs(path, body) {
  const text = readFileSync(path, "utf8");
  const replaced = text.replace(/^_Not drafted yet — formulas[^\n]*_$/m, body);
  assert.notEqual(replaced, text, "the Specifications placeholder is one line and this found it");
  writeFileSync(path, replaced);
}

/** Replace the delta subsection's placeholder paragraph, leaving the four leads. */
// governs: none
export function authorDelta(path, body) {
  const text = readFileSync(path, "utf8");
  const replaced = text.replace(/_Not drafted yet — run `gdd behaviors[\s\S]*?refused\._/, body);
  assert.notEqual(replaced, text, "the subsection placeholder paragraph is there and this found it");
  writeFileSync(path, replaced);
}

/** Replace one emitted bucket's `_None yet._` with a forecast. */
// governs: none
export function fillBucket(path, name, forecast) {
  const text = readFileSync(path, "utf8");
  const replaced = text.replace(new RegExp(`^\\*\\*${name}\\*\\* — _None yet\\._.*$`, "m"),
    `**${name}** — ${forecast}`);
  assert.notEqual(replaced, text, `the ${name} lead is there and this found it`);
  writeFileSync(path, replaced);
}

/**
 * A fully drafted plan whose Specifications carry the `### Behavior delta`
 * subsection this mechanism reads. Written by hand here rather than by `plan
 * new`: the template stub that will write it ships in its own goal, and this
 * one has to work against a document a person authored either way.
 */
// governs: none
export function planWith(root, name, delta, specifyFlags = []) {
  const created = gdd(root, ["plan", "new", "--name", name, "--concept", "A thing worth working out first."]);
  assert.equal(created.ok, true, JSON.stringify(created));
  const path = join(root, created.plan);
  draft(path, "Workflows", "An operator runs the export and sees the rows.");
  const specified = gdd(root, ["plan", "specify", "--plan", created.plan, ...specifyFlags]);
  assert.equal(specified.ok, true, JSON.stringify(specified));
  draft(path, "Specifications", `One row per record, ordered by id.\n\n### Behavior delta\n\n${delta}`);
  return created.plan;
}

/**
 * Rewrite the delta subsection of a plan already drafted by `planWith`, the
 * way a person edits it once the goals it assigns entries to have been emitted
 * and their ids exist. The subsection is last in that fixture, so it runs to
 * the end of the file.
 */
// governs: none
export function redraftDelta(path, delta) {
  const text = readFileSync(path, "utf8");
  const at = text.indexOf(`### ${BEHAVIOR_DELTA_HEADING}`);
  assert.notEqual(at, -1, "the fixture plan carries a delta subsection to rewrite");
  writeFileSync(path, `${text.slice(0, at)}### ${BEHAVIOR_DELTA_HEADING}\n\n${delta}`);
}

/**
 * The refusal a bucket label that is not the house form earns, matched on the
 * two halves SC-0005 is about: which bucket it looks like, and which line of
 * the document it stands on. The whole string — including the house form
 * quoted back as the fix — is pinned once, in "the refusal names the bucket,
 * the line, and what to write instead".
 */
// governs: none
export const houseFormRefusal = (name, number) => `on line ${number} is not the house form for ${name}`;

/** Any such refusal: it names one of the four buckets, and it names a line. */
// governs: none
export const anyHouseFormRefusal = (reason) =>
  /on line \d+ is not the house form for (Keep|Replace|Amend|Establish)/.test(String(reason));

/** Any stranded-label refusal: it names one of the four buckets, and a line. */
// governs: none
export const anyStrandedRefusal = (reason) =>
  /on line \d+ labels (Keep|Replace|Amend|Establish) outside the/.test(String(reason));

/** The same, for a label written below the heading that ended the subsection. */
// governs: none
export const strandedRefusal = (name, number) =>
  `on line ${number} labels ${name} outside the ${BEHAVIOR_DELTA_HEADING} subsection`;

/** Two subsections, named by the lines they open on. */
// governs: none
export const doubledSubsection = (...numbers) =>
  `more than one ${BEHAVIOR_DELTA_HEADING} subsection, on lines ${numbers.join(" and ")}`;

/** Exactly these reasons, in order, each identified by the fragment that names it. */
// governs: none
export function assertReasons(actual, fragments, message = "") {
  assert.equal(actual.length, fragments.length, `${message} ${JSON.stringify(actual)}`);
  fragments.forEach((fragment, index) => {
    assert.ok(String(actual[index]).includes(fragment),
      `${message} ${JSON.stringify(actual[index])} does not name ${JSON.stringify(fragment)}`);
  });
}

// governs: none
export function toGoal(root, plan, extra = []) {
  const converted = gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", plan,
    "--outcome", "The export is one row per record and observably so",
    "--success", "the exporter writes one row per record", ...extra]);
  assert.equal(converted.ok, true, JSON.stringify(converted));
  return converted.goal_id;
}

// governs: none
export function emit(root, plan, title, extra = []) {
  const emitted = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", plan, "--title", title,
    "--outcome", `${title} is done and observable`,
    "--success", `${title.toLowerCase()} works`, ...extra]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  return emitted.goal_id;
}

/**
 * Everything the completion audit wants, then the close itself. These goals
 * exist to exercise divergence, so the predicates in front of it are satisfied
 * the cheapest honest way and the close's own refusal is what the test reads.
 */
// governs: none
export function close(root, goalId, extra = []) {
  const goal = JSON.parse(readFileSync(join(root, ".gdd", "goals", goalId, "goal.json"), "utf8"));
  for (const item of [...(goal.success || []), ...(goal.constraints || [])]) {
    gdd(root, ["evidence", "record", "--goal", goalId, "--subject", item.id,
      "--kind", "test", "--verdict", "pass", "--summary", "the suite covers it"]);
  }
  if (goal.certification_required) {
    gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId,
      "--kind", "certification", "--verdict", "pass", "--producer", "opus/reasoning",
      "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
      "--summary", "certified for fixture purposes"]);
  }
  return gdd(root, ["goal", "close", "--goal", goalId, ...extra]);
}
