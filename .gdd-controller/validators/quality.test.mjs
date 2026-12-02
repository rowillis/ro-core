// Process designer: Rodney Willis
// gdd quality reclassifies one ripwire --quality-delta report. The classifier
// is tested on the row shapes ripwire actually writes; the command is tested
// through a fake ripwire on PATH, and once against the real binary when it
// is installed.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ControllerError } from "../lib/core.mjs";
import { testShell } from "../lib/run.mjs";
import {
  changedPaths, classifyRows, isControllerGoalFile, isReviewsPath, locatorFile, memberPaths, parseCloneGroups,
  parseQualityRange, parseReport, renderQuality,
} from "../lib/quality.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "");
const NODE = process.execPath;

function refusal(code) {
  return (error) => error instanceof ControllerError && error.code === code;
}

function temp(prefix) {
  return fixtureDir(prefix);
}

function write(dir, path, body) {
  mkdirSync(join(dir, dirname(path)), { recursive: true });
  writeFileSync(join(dir, path), body);
}

function git(dir, args) {
  const result = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

function repo() {
  const dir = temp("gdd-quality-repo-");
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "quality@example.com"]);
  git(dir, ["config", "user.name", "quality"]);
  write(dir, "docs/reviews/helper.js", "function helper() { return 1; }\n");
  write(dir, "docs/Reviews/no.js", "function no() { return 1; }\n");
  write(dir, "docs/reviews-archive/old.js", "function old() { return 1; }\n");
  write(dir, "docs/reviews.md", "not a directory\n");
  write(dir, "src/a.js", "function alpha() { return 1; }\n");
  write(dir, ".gdd/goals/GOAL/graph.json", "{\"nodes\":1}\n");
  write(dir, ".gdd/goals/GOAL/goal.json", "{}\n");
  write(dir, ".gdd/goals/GOAL/events.jsonl", "");
  write(dir, ".gdd/goals/GOAL/goal.md", "goal\n");
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "base"]);
  return dir;
}

function fakeRipwire(binDir) {
  mkdirSync(binDir, { recursive: true });
  const script = join(binDir, "ripwire");
  writeFileSync(script, `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
if (process.env.GDD_QUALITY_ARGV_LOG) appendFileSync(process.env.GDD_QUALITY_ARGV_LOG, JSON.stringify(args) + "\\n");
if (args.includes("--clones")) {
  process.stdout.write(process.env.GDD_QUALITY_CLONES ?? "");
  process.exit(0);
}
process.stdout.write(process.env.GDD_QUALITY_REPORT ?? "");
process.exit(Number(process.env.GDD_QUALITY_EXIT ?? 0));
`);
  chmodSync(script, 0o755);
}

function gitBin() {
  const found = spawnSync(process.platform === "win32" ? "where" : "which", ["git"], { encoding: "utf8" }).stdout.trim().split(/\r?\n/)[0];
  assert.ok(found, "git is on PATH");
  return dirname(found);
}

function runQuality(dir, args, env) {
  return spawnSync(NODE, [controller, "--workspace", dir, "--actor", "tester", "quality", ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

function report(rows) {
  return JSON.stringify({ r: rows });
}

function row(partial) {
  return { kind: "nesting", ...partial };
}

const CLONE_XML = `<clones groups="1"><group type="2" tokens="215" n="2"><f n="helper" p="docs/reviews/helper.js:1"/><f n="helper" p="src/copied.js:1"/></group></clones>`;

// verifies: B-62dcae92
test("a range is A..B or omitted, and every other spelling is invalid_value", () => {
  assert.equal(parseQualityRange(null), null);
  assert.deepEqual(parseQualityRange("HEAD~1..HEAD"), { from: "HEAD~1", to: "HEAD" });
  assert.deepEqual(parseQualityRange("refs/heads/main..abc123"), { from: "refs/heads/main", to: "abc123" });
  for (const spelling of ["A...B", "A..", "..B", "A..B..C", "-rf..HEAD", "HEAD..-rf", "A..B;touch", "", "working tree", "A..B C"]) {
    assert.throws(() => parseQualityRange(spelling), refusal("invalid_value"), spelling);
  }
});

// verifies: B-62dcae92
test("controller goal files match by directory and basename, and reviews matches one directory component", () => {
  for (const name of ["graph.json", "goal.json", "events.jsonl", "goal.md"]) {
    assert.equal(isControllerGoalFile(`.gdd/goals/GOAL/${name}`), true, name);
    assert.equal(isControllerGoalFile(`pkg/.gdd/goals/GOAL/${name}`), true, name);
  }
  assert.equal(isControllerGoalFile("src/graph.json"), false);
  assert.equal(isControllerGoalFile(".gdd/graph.json"), false);
  assert.equal(isControllerGoalFile(".gdd/goals/GOAL/notes.md"), false);
  assert.equal(isReviewsPath("docs/reviews/helper.js"), true);
  assert.equal(isReviewsPath("reviews/helper.js"), true);
  assert.equal(isReviewsPath("docs/reviews/nested/helper.js"), true);
  assert.equal(isReviewsPath("docs/Reviews/no.js"), false);
  assert.equal(isReviewsPath("docs/reviews-archive/old.js"), false);
  assert.equal(isReviewsPath("docs/reviews.md"), false);
  assert.equal(locatorFile("docs/reviews/helper.js:11-20"), "docs/reviews/helper.js");
  assert.equal(locatorFile("docs/reviews/helper.js"), "docs/reviews/helper.js");
});

// verifies: B-62dcae92
test("a quality-delta report that is not the JSON row list is quality_report_unreadable", () => {
  for (const text of ["", "not json", "null", "[]", "{}", JSON.stringify({ rows: [] }), JSON.stringify({ r: [{ kind: "nesting", p: { file: "src/a.js" } }] }), JSON.stringify({ r: [{ kind: "nesting", gating: "yes" }] }), JSON.stringify({ r: [{ kind: "duplication", members: ["a", "b"], p: "src/a.js:1" }] })]) {
    assert.throws(() => parseReport(text), refusal("quality_report_unreadable"), text.slice(0, 80));
  }
  assert.deepEqual(parseReport(report([])).r, []);
});

// verifies: B-62dcae92
test("clone member paths come from the one --clones group with the same names, tokens, and printed locator", () => {
  const groups = parseCloneGroups(`<!-- <group> not a group --><!-- ripwire -->${CLONE_XML}`);
  assert.equal(groups.length, 1);
  const row = { kind: "duplication", members: "helper | helper", tokens: 215, p: "docs/reviews/helper.js:1", gating: true };
  assert.deepEqual(memberPaths(row, groups).paths.sort(), ["docs/reviews/helper.js", "src/copied.js"]);
  assert.equal(memberPaths(row, groups).unresolved, false);
  assert.equal(memberPaths(row, []).unresolved, true);
  assert.equal(memberPaths(row, null).unresolved, true);
  assert.equal(parseCloneGroups("<clones><group tokens=\"1\">"), null);
  const bothReviews = parseCloneGroups(`<clones><group tokens="10"><f n="a" p="docs/reviews/a.js:1"/><f n="b" p="docs/reviews/b.js:2"/></group></clones>`);
  const reviewRow = { kind: "duplication", members: "a | b", tokens: 10, p: "docs/reviews/a.js:1", gating: true };
  assert.deepEqual(memberPaths(reviewRow, bothReviews).paths.sort(), ["docs/reviews/a.js", "docs/reviews/b.js"]);
});

// verifies: B-62dcae92
test("a row is outside the gate only when every path is ineligible, and only a ripwire gating row counts", () => {
  const changed = new Set(["docs/reviews/edited.js", ".gdd/goals/GOAL/graph.json"]);
  const groups = parseCloneGroups(CLONE_XML);
  const classified = classifyRows([
    { kind: "duplication", members: "helper | helper", tokens: 215, p: "docs/reviews/helper.js:1", gating: true },
    { kind: "nesting", p: ".gdd/goals/GOAL/graph.json:4", gating: "1" },
    { kind: "nesting", p: "docs/reviews/helper.js:1", gating: true },
    { kind: "nesting", p: "docs/reviews/edited.js:1", gating: true },
    { kind: "nesting", p: "src/a.js:1", gating: true },
    { kind: "nesting", p: ["docs/reviews/helper.js:1", "src/a.js:1"], gating: true },
    { kind: "dead-code", p: "src/a.js:1", origin: "new-symbol" },
    { kind: "nesting", gating: true },
    { kind: "nesting", p: "docs/Reviews/no.js:1", gating: true },
  ], changed, groups);
  assert.equal(classified.rows[0].outside_the_gate, false);
  assert.equal(classified.rows[0].paths.includes("src/copied.js"), true);
  assert.equal(classified.rows[1].outside_the_gate, true);
  assert.equal(classified.rows[2].outside_the_gate, true);
  assert.equal(classified.rows[3].outside_the_gate, false);
  assert.equal(classified.rows[4].outside_the_gate, false);
  assert.equal(classified.rows[5].outside_the_gate, false);
  assert.equal(classified.rows[6].outside_the_gate, false);
  assert.equal(classified.rows[7].outside_the_gate, false);
  assert.equal(classified.rows[8].outside_the_gate, false);
  assert.equal(classified.gating, 6);
  assert.match(renderQuality({ ran: true, range: null, gating: 1, rows: [classified.rows[2]] }), /nesting docs\/reviews\/helper\.js:1 outside the gate/);
  assert.equal(renderQuality({ ran: false, range: null, gating: 0, rows: [] }), "the comparison did not run\n");
});

// verifies: B-62dcae92
test("the changed set is git diff --name-only --no-renames, and an untracked working-tree file counts only without a range", () => {
  const dir = repo();
  write(dir, "src/a.js", "function alpha() { return 2; }\n");
  write(dir, "docs/reviews/new.js", "function fresh() { return 1; }\n");
  const head = git(dir, ["rev-parse", "HEAD"]).trim();
  const working = changedPaths(dir, null);
  assert.equal(working.has("src/a.js"), true);
  assert.equal(working.has("docs/reviews/new.js"), true);
  assert.equal(working.has("docs/reviews/helper.js"), false);
  git(dir, ["add", "src/a.js"]);
  git(dir, ["commit", "-m", "edit"]);
  const ranged = changedPaths(dir, { from: head, to: "HEAD" });
  assert.equal(ranged.has("src/a.js"), true);
  assert.equal(ranged.has("docs/reviews/new.js"), false);
});

function quality(dir, args, { rows, clones = "", exit = 2, path } = {}) {
  const bin = temp("gdd-quality-bin-");
  const log = join(bin, "argv.log");
  fakeRipwire(bin);
  const result = runQuality(dir, args, {
    PATH: `${bin}${process.platform === "win32" ? ";" : ":"}${gitBin()}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`,
    GDD_QUALITY_REPORT: rows === undefined ? "" : report(rows),
    GDD_QUALITY_CLONES: clones,
    GDD_QUALITY_EXIT: String(exit),
    GDD_QUALITY_ARGV_LOG: log,
  });
  return { ...result, log: readFileSync(log, "utf8") };
}

// verifies: B-62dcae92
test("short-horizon-churn is informational even when ripwire marks it gating", () => {
  const dir = repo();
  const rows = [
    { kind: "short-horizon-churn", p: ["src/a.js:1", "src/copied.js:2"], gating: true },
    { kind: "short-horizon-churn", gating: "1" },
  ];
  const result = quality(dir, ["--json"], { rows });
  const parsed = JSON.parse(result.stdout);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(parsed.gating, 0);
  for (const [index, item] of parsed.rows.entries()) {
    assert.equal(item.kind, rows[index].kind);
    assert.deepEqual(item.p, rows[index].p);
    assert.equal(item.informational, true);
    assert.equal(item.outside_the_gate, false);
  }
  assert.deepEqual(parsed.rows[0].paths, ["src/a.js", "src/copied.js"]);
  const text = quality(dir, [], { rows });
  assert.equal(text.status, 0, text.stdout);
  assert.equal(text.stdout, "range: working tree..HEAD\ngating: 0\nshort-horizon-churn src/a.js:1, src/copied.js:2 informational\nshort-horizon-churn informational\n");
});

// verifies: B-62dcae92
test("churn does not gate alongside a gating product defect or an unrecognized kind", () => {
  const dir = repo();
  for (const kind of ["complexity", "duplication", "verbosity", "unrecognized-quality-kind"]) {
    const result = quality(dir, ["--json"], { rows: [
      { kind: "short-horizon-churn", p: "src/a.js:1", gating: 1 },
      { kind, p: "src/a.js:1", gating: true },
    ] });
    const parsed = JSON.parse(result.stdout);
    assert.equal(result.status, 2, result.stdout);
    assert.equal(parsed.gating, 1, kind);
    assert.equal(parsed.rows[1].informational, false, kind);
  }
});

// verifies: B-62dcae92
test("churn on goal files and frozen review files remains outside the gate", () => {
  const dir = repo();
  const rows = [".gdd/goals/GOAL/graph.json:1", "docs/reviews/helper.js:1"]
    .map((p) => ({ kind: "short-horizon-churn", p, gating: true }));
  const result = quality(dir, ["--json"], { rows });
  assert.equal(result.status, 0, result.stdout);
  for (const item of JSON.parse(result.stdout).rows) {
    assert.equal(item.outside_the_gate, true);
    assert.equal(item.informational, true);
  }
  const text = quality(dir, [], { rows });
  for (const item of rows) assert.ok(text.stdout.includes(`${item.kind} ${item.p} outside the gate informational\n`));
});

// verifies: B-62dcae92
test("quality surfaces say churn is informational and never becomes a finding", () => {
  for (const path of ["interfaces/commands/ro-run.md"]) {
    const source = readFileSync(join(processRoot, path), "utf8");
    assert.match(source, /`short-horizon-churn` rows are informational and never gate/);
    assert.match(source, /Never file or repair a finding for churn on code just written/);
  }
});

// verifies: B-62dcae92
test("with no range the comparison is the working tree against HEAD, and ripwire's exit code is not the command's", () => {
  const dir = repo();
  const frozen = quality(dir, ["--json"], {
    rows: [row({ kind: "nesting", p: "docs/reviews/helper.js:1", gating: true })],
    exit: 2,
  });
  const parsed = JSON.parse(frozen.stdout);
  assert.equal(frozen.status, 0, frozen.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.ran, true);
  assert.equal(parsed.range, null);
  assert.equal(parsed.gating, 0);
  assert.equal(parsed.process_exit, 0);
  assert.equal(parsed.render, undefined);
  assert.equal(parsed.rows[0].outside_the_gate, true);
  assert.equal(parsed.rows[0].kind, "nesting");
  assert.equal(parsed.rows[0].p, "docs/reviews/helper.js:1");
  assert.deepEqual(JSON.parse(frozen.log), [".", "--quality-delta", "--json"]);
  const text = quality(dir, [], {
    rows: [row({ kind: "nesting", p: "docs/reviews/helper.js:1", gating: true })],
    exit: 2,
  });
  assert.equal(text.status, 0, text.stderr);
  assert.equal(text.stdout, "range: working tree..HEAD\ngating: 0\nnesting docs/reviews/helper.js:1 outside the gate\n");
});

// verifies: B-62dcae92
test("a controller goal file stays outside the gate when it differs, and an unchanged product file still gates", () => {
  const dir = repo();
  write(dir, ".gdd/goals/GOAL/graph.json", "{\"nodes\":2}\n");
  const result = quality(dir, ["--json"], {
    rows: [
      row({ kind: "nesting", p: ".gdd/goals/GOAL/graph.json:1", gating: true }),
      row({ kind: "nesting", p: ".gdd/goals/GOAL/goal.json:1", gating: true }),
      row({ kind: "nesting", p: ".gdd/goals/GOAL/events.jsonl:1", gating: true }),
      row({ kind: "nesting", p: ".gdd/goals/GOAL/goal.md:1", gating: true }),
      row({ kind: "dead-code", sym: "alpha", p: "src/a.js:1", origin: "new-symbol" }),
    ],
  });
  const parsed = JSON.parse(result.stdout);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(parsed.rows.every((item) => item.kind !== "dead-code" ? item.outside_the_gate === true : item.outside_the_gate === false), true);
  assert.equal(parsed.gating, 0);
  const product = quality(dir, ["--json"], { rows: [row({ p: "src/a.js:1", gating: true })] });
  assert.equal(product.status, 2);
  assert.equal(JSON.parse(product.stdout).gating, 1);
  assert.equal(JSON.parse(product.stdout).rows[0].outside_the_gate, false);
});

// verifies: B-62dcae92
test("a clone between product source and a review file exits 2, and a clone whose every member is a frozen review file does not", () => {
  const dir = repo();
  const product = quality(dir, ["--json"], {
    rows: [{ kind: "duplication", members: "helper | helper", tokens: 215, p: "docs/reviews/helper.js:1", gating: true }],
    clones: CLONE_XML,
    exit: 2,
  });
  const parsed = JSON.parse(product.stdout);
  assert.equal(product.status, 2, product.stdout);
  assert.equal(parsed.rows[0].outside_the_gate, false);
  assert.deepEqual(parsed.rows[0].paths.sort(), ["docs/reviews/helper.js", "src/copied.js"]);
  assert.equal(parsed.rows[0].p, "docs/reviews/helper.js:1");
  const argv = product.log.trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(argv, [[".", "--quality-delta", "--json"], [".", "--clones"]]);
  const reviewsOnly = `<clones><group tokens="10"><f n="a" p="docs/reviews/a.js:1"/><f n="b" p="docs/reviews/b.js:2"/></group></clones>`;
  write(dir, "docs/reviews/a.js", "function a() { return 1; }\n");
  write(dir, "docs/reviews/b.js", "function b() { return 1; }\n");
  git(dir, ["add", "docs/reviews/a.js", "docs/reviews/b.js"]);
  git(dir, ["commit", "-m", "reviews"]);
  const frozen = quality(dir, ["--json"], {
    rows: [{ kind: "duplication", members: "a | b", tokens: 10, p: "docs/reviews/a.js:1", gating: true }],
    clones: reviewsOnly,
  });
  assert.equal(frozen.status, 0, frozen.stdout);
  assert.equal(JSON.parse(frozen.stdout).rows[0].outside_the_gate, true);
  write(dir, "docs/reviews/b.js", "function b() { return 2; }\n");
  const edited = quality(dir, ["--json"], {
    rows: [{ kind: "duplication", members: "a | b", tokens: 10, p: "docs/reviews/a.js:1", gating: true }],
    clones: reviewsOnly,
  });
  assert.equal(edited.status, 2, edited.stdout);
  assert.equal(JSON.parse(edited.stdout).rows[0].outside_the_gate, false);
});

// verifies: B-62dcae92
test("a clone row whose member paths cannot be read stays inside the gate", () => {
  const dir = repo();
  const result = quality(dir, ["--json"], {
    rows: [{ kind: "duplication", members: "helper | helper", tokens: 215, p: "docs/reviews/helper.js:1", gating: true }],
    clones: "<not-clones>",
  });
  const parsed = JSON.parse(result.stdout);
  assert.equal(result.status, 1, result.stdout);
  assert.equal(parsed.code, "quality_report_unreadable");
});

// verifies: B-62dcae92
test("--range A..B compares that one range and refuses any other spelling", () => {
  const dir = repo();
  const base = git(dir, ["rev-parse", "HEAD"]).trim();
  write(dir, "src/a.js", "function alpha() { return 2; }\n");
  git(dir, ["add", "src/a.js"]);
  git(dir, ["commit", "-m", "edit"]);
  const head = git(dir, ["rev-parse", "HEAD"]).trim();
  const result = quality(dir, ["--json", "--range", `${base}..${head}`], {
    rows: [row({ p: "docs/reviews/helper.js:1", gating: true })],
    exit: 2,
  });
  const parsed = JSON.parse(result.stdout);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(parsed.range, `${base}..${head}`);
  assert.equal(parsed.rows[0].outside_the_gate, true);
  assert.deepEqual(JSON.parse(result.log.trim().split("\n")[0]), [".", `--quality-delta=${base}..${head}`, "--json"]);
  const changed = quality(dir, ["--json", "--range", `${base}..${head}`], {
    rows: [row({ p: "src/a.js:1", gating: true })],
  });
  assert.equal(changed.status, 2);
  const rangedClone = quality(dir, ["--json", "--range", `${base}..${head}`], {
    rows: [{ kind: "duplication", members: "helper | helper", tokens: 215, p: "docs/reviews/helper.js:1", gating: true }],
    clones: CLONE_XML,
  });
  const cloneRow = JSON.parse(rangedClone.stdout);
  assert.equal(rangedClone.status, 2, rangedClone.stdout);
  assert.equal(cloneRow.rows[0].paths.includes("src/copied.js"), true);
  const bad = runQuality(dir, ["--range", "A...B"], { PATH: process.env.PATH });
  assert.equal(bad.status, 1);
  assert.equal(JSON.parse(bad.stdout).code, "invalid_value");
  const bare = runQuality(dir, ["--range"], { PATH: process.env.PATH });
  assert.equal(bare.status, 1);
  assert.equal(JSON.parse(bare.stdout).code, "missing_argument");
});

// verifies: B-62dcae92
test("when ripwire is not on PATH the comparison did not run and the command exits 0", () => {
  const dir = repo();
  const noRipwirePath = process.platform === "win32"
    ? `${gitBin()}${delimiter}${process.env.SystemRoot ? `${process.env.SystemRoot}\\System32` : "C:\\Windows\\System32"}`
    : `${gitBin()}:/usr/bin:/bin`;
  const result = runQuality(dir, [], { PATH: noRipwirePath });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "the comparison did not run\n");
  const json = runQuality(dir, ["--json"], { PATH: noRipwirePath });
  const parsed = JSON.parse(json.stdout);
  assert.equal(json.status, 0);
  assert.equal(parsed.ran, false);
  assert.equal(parsed.message, "the comparison did not run");
  assert.equal(parsed.process_exit, 0);
});

// verifies: B-62dcae92
test("an unreadable ripwire report refuses quality_report_unreadable and does not exit 0", () => {
  const dir = repo();
  const result = quality(dir, ["--json"], { rows: undefined, exit: 2 });
  const bin = temp("gdd-quality-bin-");
  fakeRipwire(bin);
  const ran = runQuality(dir, ["--json"], {
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    GDD_QUALITY_REPORT: "nope",
    GDD_QUALITY_EXIT: "1",
  });
  assert.equal(ran.status, 1);
  assert.equal(JSON.parse(ran.stdout).code, "quality_report_unreadable");
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).code, "quality_report_unreadable");
});

// verifies: B-62dcae92
test("goal close and certify do not run gdd quality or ripwire", () => {
  const source = readFileSync(join(dirname(controller), "commands", "goals-close.mjs"), "utf8");
  const start = source.indexOf("define(\"goal close\"");
  assert.ok(start >= 0, "expected goal close definition in commands/goals-close.mjs");
  const next = source.indexOf("\ndefine(", start + 1);
  const body = next === -1 ? source.slice(start) : source.slice(start, next);
  assert.equal(body.includes("ripwire"), false);
  assert.equal(body.includes("runQuality"), false);
  const certify = readFileSync(join(processRoot, "scripts/certify.sh"), "utf8");
  assert.equal(/ripwire|runQuality/.test(certify), false);
});

function helperBody() {
  const lines = ["function helper(x) {"];
  for (let index = 0; index < 30; index += 1) lines.push(`  const v${index} = x + ${index};`);
  lines.push("  return x;", "}", "");
  return lines.join("\n");
}

const ripwire = spawnSync("ripwire", ["--help"], { encoding: "utf8" });

// verifies: B-62dcae92
test("a real ripwire clone of a frozen review helper into product source exits 2", { skip: ripwire.error?.code === "ENOENT" }, () => {
  const dir = repo();
  const body = helperBody();
  // Ripwire reports a duplicate for a symbol that already existed at HEAD and now clones the review helper;
  // a clone in a brand-new file is reported only as new dead code, so the product function starts out small.
  write(dir, "docs/reviews/helper.js", body);
  write(dir, "src/copied.js", "function copied(x) {\n  return x;\n}\nmodule.exports = { copied };\n");
  git(dir, ["add", "docs/reviews/helper.js", "src/copied.js"]);
  git(dir, ["commit", "-m", "review helper and a small product function"]);
  write(dir, "src/copied.js", body.replace("function helper", "function copied") + "module.exports = { copied };\n");
  const result = runQuality(dir, ["--json"], { PATH: process.env.PATH });
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.ok, true, result.stdout);
  const duplication = parsed.rows.find((item) => item.kind === "duplication");
  assert.ok(duplication, JSON.stringify(parsed.rows));
  assert.equal(duplication.outside_the_gate, false);
  assert.equal(duplication.paths.includes("src/copied.js"), true);
  assert.equal(duplication.paths.includes("docs/reviews/helper.js"), true);
  assert.equal(result.status, 2);
});

function recordingGit(binDir, log) {
  mkdirSync(binDir, { recursive: true });
  const script = join(binDir, "git");
  writeFileSync(script, `#!/bin/sh
printf '%s %s\\n' "\${LC_ALL:-unset}" "$*" >> '${log.replaceAll("\\", "/")}'
exec '${join(gitBin(), "git").replaceAll("\\", "/")}' "$@"
`);
  chmodSync(script, 0o755);
}

// verifies: B-a5c639c1
test("every git call gdd quality makes runs under the C locale, whatever locale the caller set", () => {
  const dir = repo();
  const head = git(dir, ["rev-parse", "HEAD"]).trim();
  write(dir, "src/a.js", "function alpha() { return 3; }\n");
  git(dir, ["add", "src/a.js"]);
  git(dir, ["commit", "-m", "edit"]);
  write(dir, "src/untracked.js", "function untracked() { return 1; }\n");
  const bin = temp("gdd-quality-bin-");
  const gitLog = join(bin, "git.log");
  fakeRipwire(bin);
  recordingGit(bin, gitLog);
  const env = {
    PATH: `${bin}${delimiter}${process.env.PATH}`, LC_ALL: "en_US.UTF-8", LANG: "en_US.UTF-8",
    GDD_QUALITY_REPORT: report([]), GDD_QUALITY_CLONES: "", GDD_QUALITY_EXIT: "0",
  };
  const working = runQuality(dir, ["--json"], env);
  assert.equal(working.status, 0, working.stdout + working.stderr);
  const ranged = runQuality(dir, ["--range", `${head}..HEAD`, "--json"], {
    ...env,
    GDD_QUALITY_REPORT: report([{ kind: "duplication", members: "helper | helper", tokens: 215, p: "docs/reviews/helper.js:1", gating: true }]),
    GDD_QUALITY_CLONES: CLONE_XML,
  });
  assert.equal(JSON.parse(ranged.stdout).ran, true, ranged.stdout + ranged.stderr);
  const calls = readFileSync(gitLog, "utf8").trim().split("\n");
  for (const wanted of [/ diff --name-only/, / ls-files --others/, / archive --format=tar/]) {
    assert.ok(calls.some((line) => wanted.test(line)), `quality ran ${wanted}: ${calls.join("\n")}`);
  }
  const outside = calls.filter((line) => !line.startsWith("C "));
  assert.deepEqual(outside, [], "git calls that did not run under LC_ALL=C");
});

// verifies: B-a5c639c1
test("quality.mjs starts no git process of its own; it reaches git through refstore.mjs runGit", () => {
  const source = readFileSync(fileURLToPath(new URL("../lib/quality.mjs", import.meta.url)), "utf8");
  assert.doesNotMatch(source, /(?:spawnSync|execFileSync|spawn|execFile|exec)\(\s*["']git["']/);
  assert.match(source, /import \{[^}]*\brunGit\b[^}]*\} from "\.\/refstore\.mjs"/);
});
