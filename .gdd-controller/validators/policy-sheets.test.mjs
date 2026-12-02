// Process designer: Rodney Willis
//
// Each policy essay (plan-policy.md, behavior-policy.md) has a rule sheet
// beside it (plan-rules.md, behavior-rules.md) small enough to read for one
// rule. The sheet must name every refusal code the essay names, so an agent
// reading the sheet first never misses a refusal the essay explains.
import "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const processRoot = fileURLToPath(new URL("..", import.meta.url));

const SHEET_CEILING_BYTES = 10000;

const PAIRS = [
  { essay: "controller/plan-policy.md", sheet: "controller/plan-rules.md", alongside: ["controller/release-rules.md"] },
  { essay: "controller/behavior-policy.md", sheet: "controller/behavior-rules.md" },
];

/**
 * The slice and release refusal codes live on their own sheet, split from
 * plan-rules.md so neither passes the ceiling; plan-policy.md's essay names
 * them, and release-rules.md must name every one it does.
 */
const RELEASE_SHEET = "controller/release-rules.md";
const RELEASE_CODE = /^(?:slice_|release_)|^(?:unknown_release|already_grouped|not_a_member|already_ordered|no_such_order|nothing_to_emit)$/;

/** The plan-lifecycle codes plan-rules.md keeps after the split. */
const PLAN_LIFECYCLE_CODES = [
  "both_roots_given", "no_such_defect", "duplicate_prototype", "plan_has_no_goals", "input_forms_unreadable",
  "input_forms_unauthored", "plan_divergence_unstated", "outcome_delta_unproposed", "outcome_delta_unreadable",
];

const SNAKE = "[a-z]+(?:_[a-z]+)+";

/**
 * Every refusal code the controller can emit, read from gdd.mjs and every
 * lib module — a code raised in lib/ (`conflict_write_incomplete` in
 * lib/conflicts.mjs) reaches the caller exactly as one raised in gdd.mjs
 * does. Three spellings raise one:
 *
 * - a double-quoted literal to `fail(...)`, `new ControllerError(...)`, or
 *   the narrowing `stop(...)` helper;
 * - a template with one `${kind}` hole — `` fail(`no_such_${kind}`) `` in
 *   `existing()` and `` fail(`duplicate_${kind}`) `` in `mintUnusedId()` —
 *   expanded over every kind those helpers are called with, so
 *   `no_such_behavior` counts even though the literal never appears.
 */
function refusalCodes() {
  const commandsDir = join(processRoot, "commands");
  const commandSources = existsSync(commandsDir)
    ? readdirSync(commandsDir).filter((name) => name.endsWith(".mjs")).sort().map((name) => join(commandsDir, name))
    : [];
  const sources = [
    join(processRoot, "gdd.mjs"),
    ...commandSources,
    ...readdirSync(join(processRoot, "lib")).filter((name) => name.endsWith(".mjs")).map((name) => join(processRoot, "lib", name)),
  ];
  const codes = new Set();
  const templates = [];
  const kinds = new Set();
  for (const path of sources) {
    const source = readFileSync(path, "utf8");
    for (const match of source.matchAll(new RegExp(`\\b(?:fail|ControllerError|stop)\\(\\s*"(${SNAKE})"`, "g"))) codes.add(match[1]);
    for (const match of source.matchAll(/\bfail\(\s*`([a-z_]*)\$\{kind\}([a-z_]*)`/g)) templates.push([match[1], match[2]]);
    for (const match of source.matchAll(/\b(?:existing|mintUnusedId)\([^;]*?"([a-z]+)",/g)) kinds.add(match[1]);
  }
  assert.ok(templates.length > 0 && kinds.size > 0, "templated refusal codes and their kinds were found");
  for (const [before, after] of templates) for (const kind of kinds) codes.add(`${before}${kind}${after}`);
  return codes;
}

/** Backticked snake_case tokens in a document — SC-0002's token grammar. */
function backtickedTokens(text) {
  return new Set([...text.matchAll(new RegExp(`\`(${SNAKE})\``, "g"))].map((m) => m[1]));
}

/** The refusal codes the essay names that the sheet does not. */
function missingRefusalCodes(codes, essayText, sheetText) {
  const named = [...backtickedTokens(essayText)].filter((token) => codes.has(token)).sort();
  assert.ok(named.length > 0, "the essay names at least one refusal code");
  const sheetTokens = backtickedTokens(sheetText);
  return named.filter((code) => !sheetTokens.has(code));
}

/** An "Author note:" line in the first 8 lines naming the ceiling and the essay. */
function authorNoteNearTop(text, essayName) {
  return text.split(/\r?\n/).slice(0, 8).some((line) => /^Author note:/.test(line) && line.includes("10,000 bytes") && line.includes(`\`${essayName}\``));
}

function readOrEmpty(path) {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

// verifies: B-3c9a6315
test("refusal codes include ones raised from lib/, through stop(), and through a ${kind} template", () => {
  const codes = refusalCodes();
  assert.ok(codes.size > 50, "gdd.mjs refusal codes were found");
  for (const code of ["conflict_write_incomplete", "no_such_behavior", "duplicate_goal", "working_tree_dirty", "plan_divergence_unstated"]) {
    assert.ok(codes.has(code), `${code} is a refusal code`);
  }
});

for (const { essay, sheet, alongside = [] } of PAIRS) {
  const sheets = [sheet, ...alongside];
  // verifies: B-3c9a6315
  test(`${sheets.join(" and ")} name every refusal code ${essay} names`, () => {
    const essayText = readFileSync(join(processRoot, essay), "utf8");
    const missing = missingRefusalCodes(refusalCodes(), essayText, sheets.map((path) => readOrEmpty(join(processRoot, path))).join("\n"));
    assert.deepEqual(missing, [], `${sheets.join(" and ")} are missing refusal codes the essay names`);
  });

  // verifies: B-3c9a6315
  test(`${sheets.join(" and ")} with one refusal code removed is caught`, () => {
    const essayText = readFileSync(join(processRoot, essay), "utf8");
    const sheetText = sheets.map((path) => readOrEmpty(join(processRoot, path))).join("\n");
    const listed = missingRefusalCodes(refusalCodes(), essayText, "");
    assert.ok(listed.length > 0, `${essay} names refusal codes`);
    for (const code of listed) {
      const mutated = sheetText.replaceAll(`\`${code}\``, "`removed`");
      const missing = missingRefusalCodes(refusalCodes(), essayText, mutated);
      assert.deepEqual(missing, [code], `removing ${code} from ${sheet} is reported`);
    }
  });

  for (const each of sheets) {
    // verifies: B-3c9a6315
    test(`${each} exists, carries the designer line, and is under ${SHEET_CEILING_BYTES} bytes`, () => {
      const path = join(processRoot, each);
      assert.ok(existsSync(path), `${each} exists`);
      const text = readFileSync(path, "utf8");
      assert.match(text, /^<!-- Process designer: Rodney Willis -->\r?\n/, `${each} opens with the designer line`);
      const bytes = Buffer.byteLength(text.replace(/\r\n/g, "\n"), "utf8");
      assert.ok(bytes < SHEET_CEILING_BYTES, `${each} is ${bytes} bytes; ceiling ${SHEET_CEILING_BYTES}`);
    });

    // verifies: B-3c9a6315
    test(`${each} carries the author note naming the ceiling and its essay, near the top`, () => {
      const text = readFileSync(join(processRoot, each), "utf8");
      const essayName = essay.split("/").pop();
      assert.ok(authorNoteNearTop(text, essayName), `${each} needs, in its first 8 lines, an author note naming "10,000 bytes" and \`${essayName}\``);
      const stripped = text.split(/\r?\n/).filter((line) => !/^Author note:/.test(line)).join("\n");
      assert.ok(!authorNoteNearTop(stripped, essayName), "a sheet without the note is caught");
    });
  }
}

// verifies: B-3c9a6315
test(`${RELEASE_SHEET} names every slice and release refusal code plan-policy.md names, and plan-rules.md keeps the lifecycle codes`, () => {
  const codes = refusalCodes();
  const essayText = readFileSync(join(processRoot, "controller/plan-policy.md"), "utf8");
  const releaseCodes = [...backtickedTokens(essayText)].filter((token) => codes.has(token) && RELEASE_CODE.test(token));
  assert.ok(releaseCodes.length >= 8, `plan-policy.md names the slice codes: ${releaseCodes.join(", ")}`);
  const releaseSheet = backtickedTokens(readOrEmpty(join(processRoot, RELEASE_SHEET)));
  assert.deepEqual(releaseCodes.filter((code) => !releaseSheet.has(code)), [], `${RELEASE_SHEET} is missing slice or release codes`);
  // Mutation: a release sheet without any one of them is caught.
  for (const code of releaseCodes) {
    const without = new Set([...releaseSheet].filter((token) => token !== code));
    assert.deepEqual(releaseCodes.filter((each) => !without.has(each)), [code]);
  }
  const planSheet = backtickedTokens(readOrEmpty(join(processRoot, "controller/plan-rules.md")));
  for (const code of PLAN_LIFECYCLE_CODES) {
    assert.ok(codes.has(code), `${code} is a refusal code`);
    assert.ok(planSheet.has(code), `plan-rules.md keeps ${code}`);
  }
});
