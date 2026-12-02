// Process designer: Rodney Willis
// Every plan document carries a `### Behavior delta` subsection: the four
// buckets — Keep, Replace, Amend, Establish — in a predictable place inside
// the Specifications body, so a reviewer reads one short list instead of
// hunting the prose for it. The subsection is `###`, one level below the
// section headings, because `parsePlan` picks section boundaries at `## ` and
// a fourth top-level heading would break both heading sets at once.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BEHAVIOR_DELTA_HEADING, PLAN_SECTIONS, behaviorDeltaBody, behaviorDeltaState,
  parsePlan, renderBehaviorDelta, renderPlan,
} from "../lib/plans.mjs";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|behavior delta fixtures emit goals only to read the delta"];

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function gdd(root, args, { now = "2026-09-07T12:00:00Z" } = {}) {
  const result = spawnSync(
    process.execPath,
    [controller, "--workspace", root, "--actor", "tester", "--now", now, ...args],
    { encoding: "utf8" },
  );
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

function workspace(t) {
  const root = fixtureDir("gdd-behavior-delta-");
  t.after(() => spawnSync("rm", ["-rf", root]));
  gdd(root, ["init"]);
  return root;
}

/** Draft the middle section, the one `plan specify` refuses without. */
function draftWorkflows(path, heading) {
  const text = readFileSync(path, "utf8");
  writeFileSync(path, text.replace(
    new RegExp(`## ${heading}\\n\\n_Not drafted yet[^\\n]*\\n`),
    `## ${heading}\n\nAn author opens a draft.\n`,
  ));
}

/** Replace the delta subsection's body, leaving the rest of the document alone. */
function authorDelta(path, body) {
  const text = readFileSync(path, "utf8");
  const at = text.indexOf(`### ${BEHAVIOR_DELTA_HEADING}`);
  assert.notEqual(at, -1, `no delta subsection in:\n${text}`);
  writeFileSync(path, `${text.slice(0, at)}### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
}

// verifies: B-8a1bde7b
test("plan new writes the delta stub inside the Specifications body, under the section's own placeholder", (t) => {
  const root = workspace(t);
  const created = gdd(root, ["plan", "new", "--name", "page authoring", "--concept", "Authors write a page once."]);
  assert.equal(created.ok, true, JSON.stringify(created));
  const text = readFileSync(join(root, created.plan), "utf8");
  const specsAt = text.indexOf("## Specifications");
  const deltaAt = text.indexOf(`### ${BEHAVIOR_DELTA_HEADING}`);
  assert.ok(specsAt !== -1 && deltaAt > specsAt, text);
  // Under the placeholder, not in place of it: the section is still undrafted.
  assert.ok(text.indexOf("_Not drafted yet — formulas") < deltaAt, text);
  assert.ok(text.includes(renderBehaviorDelta()), text);
  assert.equal(parsePlan(text).sections.specifications.drafted, false);
});

// verifies: B-eca4427d
test("the delta stub names all four buckets, Amend among them", () => {
  const stub = renderBehaviorDelta();
  for (const bucket of ["**Keep**", "**Replace**", "**Amend**", "**Establish**"]) {
    assert.ok(stub.includes(bucket), `${bucket} missing from:\n${stub}`);
  }
  // Replace binds with a flag; Amend deliberately binds to nothing.
  assert.ok(/\*\*Replace\*\*[^\n]*--retires/.test(stub), stub);
  assert.ok(/\*\*Keep\*\*[^\n]*--preserves/.test(stub), stub);
  assert.equal(/\*\*Amend\*\*[^\n]*--(preserves|retires)/.test(stub), false, stub);
});

// verifies: B-8a1bde7b
test("a defect-rooted plan gets the delta under Verification, and the top-level heading set is unchanged", (t) => {
  const root = workspace(t);
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The exporter drops the trailing row.",
    "--applies-to", "src/export.ts", "--defect", "It should not."]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const created = gdd(root, ["plan", "new", "--name", "export fix", "--defect", captured.behavior_id]);
  assert.equal(created.ok, true, JSON.stringify(created));
  const text = readFileSync(join(root, created.plan), "utf8");
  const headings = text.split("\n").filter((line) => line.startsWith("## "));
  assert.deepEqual(headings, ["## Diagnosis", "## Fix", "## Verification"]);
  assert.ok(text.indexOf("## Verification") < text.indexOf(`### ${BEHAVIOR_DELTA_HEADING}`), text);
  const parsed = parsePlan(text);
  assert.equal(parsed.sections.specifications.present, true);
  assert.equal(behaviorDeltaState(parsed.sections.specifications.body), "stub");
});

// verifies: B-4d82bf85
test("plan specify reports behavior_delta stub before the subsection is written and authored after", (t) => {
  const root = workspace(t);
  const created = gdd(root, ["plan", "new", "--name", "page authoring", "--concept", "Authors write a page once."]);
  const path = join(root, created.plan);
  draftWorkflows(path, "Workflows");
  const stubbed = gdd(root, ["plan", "specify", "--plan", created.plan]);
  assert.equal(stubbed.ok, true, JSON.stringify(stubbed));
  assert.equal(stubbed.behavior_delta, "stub");

  const second = workspace(t);
  const other = gdd(second, ["plan", "new", "--name", "page authoring", "--concept", "Authors write a page once."]);
  const otherPath = join(second, other.plan);
  draftWorkflows(otherPath, "Workflows");
  authorDelta(otherPath, "**Keep** — nothing governs this path yet.\n\n**Replace** — _None._");
  const authored = gdd(second, ["plan", "specify", "--plan", other.plan]);
  assert.equal(authored.ok, true, JSON.stringify(authored));
  assert.equal(authored.behavior_delta, "authored");
});

// verifies: B-4d82bf85
test("plan specify reports the delta and never refuses on it, on either heading set", (t) => {
  const root = workspace(t);
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The exporter drops the trailing row.",
    "--applies-to", "src/export.ts", "--defect", "It should not."]);
  const created = gdd(root, ["plan", "new", "--name", "export fix", "--defect", captured.behavior_id]);
  const path = join(root, created.plan);
  draftWorkflows(path, "Fix");
  const specified = gdd(root, ["plan", "specify", "--plan", created.plan]);
  assert.equal(specified.ok, true, JSON.stringify(specified));
  assert.equal(specified.behavior_delta, "stub");
  assert.equal(specified.status, "Specifying");
  // Nothing about the stub blocks the plan from producing a goal either: the
  // remaining sections are drafted, the delta is left untouched, and emit runs.
  draftWorkflows(path, "Diagnosis");
  draftWorkflows(path, "Verification");
  assert.equal(behaviorDeltaState(parsePlan(readFileSync(path, "utf8")).sections.specifications.body), "stub");
  const emitted = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", created.plan,
    "--outcome", "The exporter keeps every row.", "--success", "A ten-row export writes ten rows."]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
});

// verifies: B-eca4427d
test("plan specify's next line points at the subsection and names the four buckets", (t) => {
  const root = workspace(t);
  const created = gdd(root, ["plan", "new", "--name", "page authoring", "--concept", "Authors write a page once."]);
  draftWorkflows(join(root, created.plan), "Workflows");
  const specified = gdd(root, ["plan", "specify", "--plan", created.plan]);
  assert.match(specified.next, /### Behavior delta/);
  assert.match(specified.next, /Keep \/ Replace \/ Amend \/ Establish/);
});

// verifies: B-4d82bf85
test("a delta quoted inside a fenced code block is an example, not the subsection", () => {
  const document = [
    renderPlan({ name: "page authoring", concept: "Authors write a page once.", now: "2026-09-07T12:00:00Z" })
      .replace(/_Not drafted yet — formulas[^\n]*\n/, "The specifications, in full.\n"),
  ].join("");
  const quoted = document.replace(
    `### ${BEHAVIOR_DELTA_HEADING}`,
    ["```markdown", `### ${BEHAVIOR_DELTA_HEADING}`, "```", "", `### ${BEHAVIOR_DELTA_HEADING}`].join("\n"),
  );
  const parsed = parsePlan(quoted);
  // The fenced copy is skipped; the real one that follows it is the section.
  assert.equal(behaviorDeltaState(parsed.sections.specifications.body), "stub");
  assert.equal(behaviorDeltaBody(parsed.sections.specifications.body).startsWith("_Not drafted yet"), true);
});

// verifies: B-8f1e1c37
test("the delta body stops at the next ### heading rather than swallowing the rest of the section", () => {
  const body = [
    `### ${BEHAVIOR_DELTA_HEADING}`,
    "",
    "**Keep** — B-1234abcd.",
    "",
    "### Non-goals",
    "",
    "Not this.",
  ].join("\n");
  assert.equal(behaviorDeltaBody(body), "**Keep** — B-1234abcd.");
  assert.equal(behaviorDeltaState(body), "authored");
});

// verifies: B-4d82bf85
test("a plan document written before the template reports stub, not authored", () => {
  const legacy = [
    "Plan: Page Authoring",
    "=".repeat(79),
    "",
    "> Status: Specifying",
    "> Created: 2026-08-23",
    "",
    "## Concept",
    "",
    "Authors write a page once.",
    "",
    "## Workflows",
    "",
    "An author opens a draft.",
    "",
    "## Specifications",
    "",
    "The specifications, in full.",
    "",
  ].join("\n");
  const parsed = parsePlan(legacy);
  assert.equal(behaviorDeltaBody(parsed.sections.specifications.body), null);
  assert.equal(behaviorDeltaState(parsed.sections.specifications.body), "stub");
});

// verifies: B-eca4427d
test("the specifications hint names the four buckets", () => {
  const specifications = PLAN_SECTIONS.find((section) => section.key === "specifications");
  assert.match(specifications.hint, /Keep \/ Replace \/ Amend \/ Establish/);
});
