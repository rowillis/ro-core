// Process designer: Rodney Willis
// Tests carry verifies: only (plan 2026-09-outcomes-state-what-the-product-
// does-and-behavio.md §7): test files identified by path, `test-paths`,
// `governs_in_test_file` at close and in `validate.mjs --ci`, the
// `declaration_unclassified` exemption, and what `audit --anchors` and
// `anchors propose` report for a test file.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture, targetedRunGoal } from "./legacy-close-fixture.mjs";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { repoKind } from "../lib/bundle.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { splitDeclarations } from "../lib/declarations.mjs";
import {
  BUILTIN_TEST_PATTERNS, scanTestFile, isTestCaseDeclaration, proposeForUnclassified, readTestPaths,
  testCaseRegistrations, testPathMatcher, testUnverifiedRows, testVerifiesNoneRows,
} from "../lib/anchors.mjs";
import { registrationNames } from "../lib/registration-modules.mjs";

delete process.env.GDD_CERTIFICATION_CONFIG;

/** A test file's governs: rows, asserting the scan did not refuse. */
function governsCommentRows(text, path) {
  const scan = scanTestFile(text, path);
  assert.equal(scan.unscannable, null, `${path}: ${JSON.stringify(scan.unscannable)}`);
  return scan.rows;
}

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const validator = fileURLToPath(new URL("./validate.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");

function initRepo(t, prefix) {
  const workspace = fixtureDir(prefix);
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  execFileSync("git", ["-C", workspace, "init", "--quiet"]);
  execFileSync("git", ["-C", workspace, "config", "user.email", "a@b.com"]);
  execFileSync("git", ["-C", workspace, "config", "user.name", "A"]);
  return workspace;
}

function write(workspace, path, text) {
  const absolute = join(workspace, path);
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, text);
}

function commit(workspace, message) {
  execFileSync("git", ["-C", workspace, "add", "-A"]);
  execFileSync("git", ["-C", workspace, "commit", "--quiet", "-m", message]);
}

function gdd(workspace, args) {
  preTargetedCloseFixture(workspace, args);
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", "2026-09-28T12:00:00Z", ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

function validateCi(workspace) {
  const result = spawnSync(process.execPath, [validator, "--process-root", processRoot, "--workspace", workspace, "--ci", "--all", "--allow-empty"], { encoding: "utf8" });
  return { status: result.status, output: JSON.parse(result.stdout) };
}

function startReadyGoal(workspace, slug) {
  const root = gdd(workspace, ["behavior", "capture", "--statement", `Fixture behaviour for the ${slug} root.`,
    "--applies-to", "src/fixture.ts", "--defect", "fixture defect; not meant to be resolved"]);
  assert.equal(root.ok, true, JSON.stringify(root));
  const started = gdd(workspace, ["goal", "start", "--title", "ship it", "--slug", slug,
    "--outcome", "The thing is shipped and observable in production",
    "--success", "The thing responds on its health endpoint", "--from-defect", root.behavior_id, "--input-form", "none|the fixture reads no input it does not control"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  targetedRunGoal(workspace, started.goal_id);
  const goalId = started.goal_id;
  gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "it responds", "--reference", "test/health"]);
  assert.equal(gdd(workspace, ["behavior", "amend", "--behavior", root.behavior_id, "--resolves-defect"]).ok, true);
  const certified = gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification",
    "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
    "--summary", "certified for fixture purposes"]);
  assert.equal(certified.ok, true, JSON.stringify(certified));
  return goalId;
}

/* ------------------------------------------------------ identification */

// verifies: B-ddb71166
test("every built-in pattern names a test file, at the root and nested, and nothing inside a segment", () => {
  const isTest = testPathMatcher([]);
  for (const path of [
    "a.test.mjs", "src/deep/a.test.ts", "b.spec.js", "src/b.spec.tsx", "test/x.mjs", "pkg/test/x.mjs",
    "tests/y.js", "pkg/tests/deep/y.js", "__tests__/z.js", "src/__tests__/z.js", "fixtures/f.json",
    "pkg/fixtures/sub/f.md", "a-test-support.mjs", "lib/a-test-support.mjs", "a.test-support.mjs", "lib/a.test-support.js",
  ]) assert.equal(isTest(path), true, path);
  for (const path of [
    "latest/x.mjs", "contest/a.mjs", "src/attest.mjs", "src/testing.mjs", "mytests/y.js", "src/fixturesque/a.js",
    "src/protest.spec", "lib/anchors.mjs", "test", ".gdd-controller/validators/validate.mjs",
  ]) assert.equal(isTest(path), false, path);
  assert.equal(BUILTIN_TEST_PATTERNS.length, 8);
});

// verifies: B-ddb71166
test("a repository pattern is added to the built-ins in the same glob dialect", () => {
  const isTest = testPathMatcher(["harness/**", "src/*.corpus.js", "**/builders/*.mjs"]);
  assert.equal(isTest("harness/run.mjs"), true);
  assert.equal(isTest("harness/deep/run.mjs"), true);
  assert.equal(isTest("src/a.corpus.js"), true);
  assert.equal(isTest("src/deep/a.corpus.js"), false);
  assert.equal(isTest("builders/b.mjs"), true);
  assert.equal(isTest("x/builders/b.mjs"), true);
  assert.equal(isTest("x/mybuilders/b.mjs"), false);
  assert.equal(isTest("./harness/run.mjs"), true);
});

// verifies: B-ddb71166
test("test-file matching normalizes equivalent relative spellings before classification", () => {
  const isTest = testPathMatcher(["harness/**"]);
  for (const directory of ["tests", "harness"]) {
    for (const path of [
      `${directory}/run.mjs`, `././${directory}/run.mjs`, `${directory}/./run.mjs`,
      `${directory}//run.mjs`, `src/../${directory}/run.mjs`, `${directory}/run.mjs/`,
    ]) assert.equal(isTest(path), true, path);
  }
  for (const path of ["tests/../src/run.mjs", "harness/../src/run.mjs", "unknown/run.mjs", ".", "./", ""])
    assert.equal(isTest(path), false, path);
});

// verifies: B-d9fd1ddf, B-f73707b0, B-ddb71166
test("anchors propose keeps test-file grain diagnostics for equivalent built-in and configured paths", (t) => {
  const workspace = initRepo(t, "gdd-test-propose-equivalent-");
  assert.equal(gdd(workspace, ["init"]).ok, true);
  assert.equal(gdd(workspace, ["test-paths", "set", "--add", "harness/**", "--approved-by", "tester"]).ok, true);
  const expected = [];
  for (const directory of ["tests", "harness"]) {
    write(workspace, `${directory}/run.mjs`, 'function fixtureCommandName() { return "fixture command name"; }\n');
    for (const path of [
      `${directory}/run.mjs`, `././${directory}/run.mjs`, `${directory}/./run.mjs`,
      `${directory}//run.mjs`, `src/../${directory}/run.mjs`,
    ]) {
      const captured = gdd(workspace, ["behavior", "capture", "--statement", `The fixture command name runs for ${path}.`, "--applies-to", path]);
      assert.equal(captured.ok, true, JSON.stringify(captured));
      expected.push({ behavior_id: captured.behavior_id, path: `${directory}/run.mjs`, candidates: [], needs: "file_grain_reason" });
    }
  }
  commit(workspace, "tracked test files with equivalent behavior paths");
  const proposed = gdd(workspace, ["anchors", "propose"]);
  assert.equal(proposed.ok, true, JSON.stringify(proposed));
  assert.deepEqual(proposed.unclassified, []);
  assert.deepEqual(proposed.unanchored, expected.sort((a, b) => a.behavior_id.localeCompare(b.behavior_id)));
});

// verifies: B-ddb71166
test("readTestPaths reads nothing from an absent file and reports a malformed one", (t) => {
  const workspace = fixtureDir("gdd-test-paths-read-");
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  assert.deepEqual(readTestPaths(workspace), { patterns: [], error: null });
  mkdirSync(join(workspace, ".gdd"), { recursive: true });
  for (const bad of ["{", "[]", '{"schema_version":"1.0"}', '{"schema_version":"2.0","patterns":[]}',
    '{"schema_version":"1.0","patterns":[""]}', '{"schema_version":"1.0","patterns":[3]}',
    '{"schema_version":"1.0","patterns":[],"extra":1}']) {
    writeFileSync(join(workspace, ".gdd/test-paths.json"), bad);
    const read = readTestPaths(workspace);
    assert.deepEqual(read.patterns, [], bad);
    assert.ok(read.error, bad);
  }
  writeFileSync(join(workspace, ".gdd/test-paths.json"), '{"schema_version":"1.0","patterns":["harness/**"]}');
  assert.deepEqual(readTestPaths(workspace), { patterns: ["harness/**"], error: null });
});

/* ------------------------------------------------------ governs comments */

// verifies: B-647ba0be
test("governsCommentRows finds a governs comment of every form anywhere, and never one inside a string or template", () => {
  const text = [
    "// governs: B-00000001",
    "import x from 'y';",
    "const fixture = \"// governs: B-00000002\";",
    "const template = `",
    "// governs: none",
    "`;",
    "// governs: none",
    "function helper() {",
    "  // governs: B-00000003",
    "  return /\\/\\/ governs: x/;",
    "}",
    "//governs: not an id",
    "// verifies: B-00000004",
    "test('x', () => {});",
    "",
  ].join("\n");
  assert.deepEqual(governsCommentRows(text, "a.test.mjs").map((row) => row.line), [1, 7, 9, 12]);
  // A file the lexer cannot read (JSX text with an apostrophe) is still read structurally.
  assert.deepEqual(governsCommentRows("const v = <div>Don't</div>;\n  // governs: none\n", "b.test.mjs").map((row) => row.line), [2]);
  assert.deepEqual(governsCommentRows("# governs: B-00000001\necho hi # governs: none\n  #governs: none\n", "x.test.sh").map((row) => row.line), [1, 3]);
  assert.deepEqual(governsCommentRows("<!-- governs: none -->\n/* governs: B-00000001 */\n", "fixtures/a.md").map((row) => row.line), [1, 2]);
});

// verifies: B-647ba0be
test("every language's comment form is read in a non-JS test file, whatever its extension", () => {
  for (const [path, text] of [
    ["tests/check.go", "package x\n// governs: none\nfunc TestX() {}\n"],
    ["tests/check.rs", "// governs: B-00000001\nfn t() {}\n"],
    ["tests/Check.java", "  // governs: none\nclass T {}\n"],
    ["tests/check.c", "/* governs: none */\nint main() {}\n"],
    ["tests/check.sql", "-- governs: none\nselect 1;\n"],
    ["tests/check.py", "# governs: none\n"],
    ["tests/check.clj", "; governs: none\n"],
    ["fixtures/a.html", "<!-- governs: none -->\n"],
  ]) assert.equal(governsCommentRows(text, path).length, 1, path);
  assert.deepEqual(governsCommentRows("x = '// governs: none'\n", "tests/check.py"), []);
});

// verifies: B-647ba0be
test("CR, U+2028 and U+2029 end a comment line, so a governs comment after one is still found", () => {
  for (const terminator of ["\r", "\u2028", "\u2029"]) {
    const text = `// ordinary comment${terminator}// governs: none\nfunction helper() {}\n`;
    const rows = governsCommentRows(text, "a.test.mjs");
    assert.deepEqual(rows.map((row) => [row.line, row.text]), [[2, "// governs: none"]], JSON.stringify(terminator));
    assert.equal(governsCommentRows(text, "a.test.jsx").length, 1, JSON.stringify(terminator));
  }
  assert.deepEqual(governsCommentRows("// a\r\n// governs: none\r\n", "a.test.mjs").map((row) => row.line), [2]);
  assert.deepEqual(governsCommentRows("/* governs: B-00000001 */\nfunction f() {}\n", "a.test.mjs").map((row) => row.line), [1]);
});

// verifies: B-647ba0be
test("a JSX or TSX test file the lexer cannot read still steps over template and block-comment text", () => {
  const text = [
    "const view = <div>Don't panic</div>;",
    "const source = `",
    "// governs: none",
    "${`nested",
    "// governs: none",
    "`}",
    "`;",
    "/*",
    "// governs: none",
    "*/",
    "const s = \"// governs: none\";",
    "// governs: B-00000001",
    "const after = <p>{value} it's</p>; // governs: none",
    "",
  ].join("\n");
  for (const path of ["tests/fixture.test.jsx", "tests/fixture.test.tsx"]) {
    assert.deepEqual(governsCommentRows(text, path).map((row) => row.line), [12, 13], path);
  }
  const dont = "const view = <div>Don't panic</div>;\n";
  const cases = [
    // A block comment whose governs: is on the line after its opener.
    [`${dont}/*\ngoverns: none\n*/\nexport {}\n`, [3]],
    [`${dont}const n = <p>{/*\ngoverns: none\n*/ 0}</p>;\n`, [3]],
    [`${dont}const n = {/*\ngoverns: none\n*/ a: 0};\n`, [3]],
    // Comment-looking text in JSX children, attributes and regex literals is text.
    ["const view = <div>Don't put // governs: none in copy</div>;\nexport {}\n", []],
    ["const view = <div>it's /* governs: none */ text</div>;\n", []],
    [`${dont}const re = /\\/* governs: none/;\nexport {}\n`, []],
    [`${dont}const re = /[/]/; // governs: none\n`, [2]],
    [`${dont}const re = /[/]// governs: none\n`, []],
    [`${dont}const a = <a title="// governs: none" data-x='/* governs: none */'>x</a>;\n`, []],
    [`${dont}const a = <A render={() => /* governs: none */ null} />;\n`, [2]],
    [`${dont}const nested = <a><b>Don't</b><br/>// governs: none</a>;\n// governs: none\n`, [3]],
    [`${dont}const frag = <>it's</>; // governs: none\n`, [2]],
    [`${dont}const lt = a < b; // governs: none\nconst div = x / 2; // governs: none\n`, [2, 3]],
  ];
  for (const [source, lines] of cases) {
    assert.deepEqual(governsCommentRows(source, "tests/case.test.jsx").map((row) => row.line), lines, source);
  }
  // A TypeScript test file is stripped of its types before it is lexed.
  assert.deepEqual(governsCommentRows("const f = <T,>(x: T): T => x;\nconst s: string = `\n// governs: none\n`;\n// governs: none\n", "a.test.ts").map((row) => row.line), [5]);
  // Outside JS/TS, a block comment's later line is read too.
  assert.deepEqual(governsCommentRows("/*\n * governs: none\n */\nint x;\n<!--\ngoverns: none\n-->\n", "tests/check.c").map((row) => row.line), [2, 6]);
});

// verifies: B-f73707b0
test("no helper declaration in this repository's test files carries an annotation", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  if (repoKind(root).kind !== "process_source") return;
  const isTest = testPathMatcher(readTestPaths(root).patterns);
  const files = execFileSync("git", ["-C", root, "ls-files"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim().split("\n")
    .filter((path) => isTest(path) && /\.(?:m?js|cjs)$/.test(path));
  const annotated = [];
  for (const path of files) {
    const split = splitDeclarations(readFileSync(join(root, path), "utf8"), path);
    if (!split.ok) continue;
    for (const decl of split.declarations) {
      if (isTestCaseDeclaration(decl)) continue;
      if (decl.governs !== null || decl.verifies.length) annotated.push(`${path}:${decl.start_line}`);
    }
  }
  assert.deepEqual(annotated, []);
});

// verifies: B-f73707b0
test("a test case is a top-level test, it, describe or suite call, modifiers and template titles included", () => {
  const text = [
    "function helper() { return 1; }",
    "const shared = 2;",
    "test('quoted', () => {});",
    "test(`template ${shared}`, () => {});",
    "test.skip('skipped', () => {});",
    "it.only('only', () => {});",
    "describe('group', () => {});",
    "suite('s', () => {});",
    "// verifies: B-00000001",
    "test('verified', () => {});",
    "tester('not a case', () => {});",
    "for (const row of [1, 2]) {",
    "  test(`row ${row}`, () => {});",
    "}",
    "for (const row of [1]) helper(row);",
    "[1].forEach((row) => it(`row ${row}`, () => {}));",
    "",
  ].join("\n");
  const leads = splitDeclarations([
    "/* a block lead whose inner lines",
    "   do not start with a star */",
    "test('after a block lead', () => {});",
    "/* inline */ test('after an inline block', () => {});",
    "/* glob **/ const pattern = '**/*.test.*';",
    "",
  ].join("\n"), "b.test.mjs");
  assert.equal(leads.ok, true);
  assert.deepEqual(leads.declarations.map(isTestCaseDeclaration), [true, true, false]);
  const split = splitDeclarations(text, "a.test.mjs");
  assert.equal(split.ok, true);
  const cases = split.declarations.filter(isTestCaseDeclaration).map((decl) => decl.start_line);
  assert.deepEqual(cases, [3, 4, 5, 6, 7, 8, 9, 12, 16]);
  const unverified = testUnverifiedRows(new Map([["a.test.mjs", split]])).map((row) => row.line);
  assert.deepEqual(unverified, [3, 4, 5, 6, 7, 8, 12, 16]);
  const behaviors = [{ id: "B-0000000a", statement: "the quoted case" }];
  const proposed = proposeForUnclassified(new Map([["a.test.mjs", split]]), behaviors, () => true);
  assert.deepEqual(proposed.map((row) => [row.line, row.annotation]), [[3, "verifies"], [4, "verifies"], [5, "verifies"], [6, "verifies"], [7, "verifies"], [8, "verifies"], [12, "verifies"], [16, "verifies"]]);
  const elsewhere = proposeForUnclassified(new Map([["src/a.mjs", split]]), behaviors, () => false);
  assert.ok(elsewhere.every((row) => row.annotation === "governs"));
  assert.ok(elsewhere.some((row) => row.name === "function helper"));
});

// verifies: B-f73707b0
test("registration identity keeps explained and untraced cases across callee spellings", () => {
  const forms = [
    "await test('awaited', () => {});",
    "(test)('grouped', () => {});",
    "((test))('nested grouping', () => {});",
    "run('imported default', () => {});",
    "check('imported named', () => {});",
    "checks.test('namespace', () => {});",
    "checks['it']('computed namespace', () => {});",
    "test['skip']('computed modifier', () => {});",
    "run['test']('computed default member', () => {});",
    "test\n('newline', () => {});",
    "await ( /* transparent */ test )('commented grouping', () => {});",
    "(test).skip('grouped modifier', () => {});",
    "(checks).test('grouped namespace', () => {});",
    "(checks.test).skip('grouped member', () => {});",
    "(checks)['test']('grouped computed', () => {});",
    "(checks)?.test('grouped optional', () => {});",
    "((checks).test).skip('interleaved grouping', () => {});",
    "((checks)?.['test'])?.['skip']?.('interleaved optional', () => {});",
    "((test).only)('grouped only', () => {});",
    "(test)['todo']('grouped todo', () => {});",
  ];

  for (const form of forms) {
    const imports = form.includes('checks') ? "import * as checks from 'node:test';\n"
      : "import run, {test, test as check} from 'node:test';\n";
    const reason = "Checks fixture output without a product behavior";
    const explained = splitDeclarations(imports + '// verifies: none -- ' + reason + '\n' + form + '\n', 'forms.test.mjs');
    assert.equal(explained.ok, true, form);
    const rows = testVerifiesNoneRows(new Map([['forms.test.mjs', explained]]));
    assert.equal(rows.length, 1, form);
    assert.equal(rows[0].reason, reason);
    assert.equal(testUnverifiedRows(new Map([['forms.test.mjs', explained]])).length, 0, form);
    const untraced = splitDeclarations(imports + form + '\n', 'forms.test.mjs');
    assert.equal(testUnverifiedRows(new Map([['forms.test.mjs', untraced]])).length, 1, form);
  }
  const controls = splitDeclarations([
    "import test from 'node:test';",
    "const checks = {};",
    "function helper() { test('deferred', () => {}); }",
    "const callback = () => test('deferred arrow', () => {});",
    "checks.test('ordinary namespace', () => {});",
    "test['unknown']('unknown member', () => {});",
    "holder(test)('ordinary callee', () => {});",
    "{ const test = () => {}; test('shadowed', () => {}); }",
    "test[key]('unknown computed member', () => {});",
    "(checks).unknown('unknown grouped namespace', () => {});",
    "(test)[key]('unknown grouped key', () => {});",
    "(checks)('noncallable namespace', () => {});",
    "(checks.test).test('invalid named runner member', () => {});",
    "holder['call'](test)('computed helper callee', () => {});",
    "holder?.(test)('optional helper callee', () => {});",
    "holder()(test)('returned helper callee', () => {});",
    "",
  ].join('\n'), 'controls.test.mjs');
  assert.equal(controls.ok, true);
  assert.deepEqual(testUnverifiedRows(new Map([['controls.test.mjs', controls]])), []);
});

/* ------------------------------------------------------ test-paths commands */

// verifies: B-ddb71166
test("test-paths reports the built-ins, and test-paths set changes the repository's own patterns only with a person's approval", (t) => {
  const workspace = initRepo(t, "gdd-test-paths-set-");
  gdd(workspace, ["init"]);
  const shown = gdd(workspace, ["test-paths"]);
  assert.equal(shown.ok, true);
  assert.equal(shown.source, "built-in");
  assert.deepEqual(shown.repository, []);
  assert.deepEqual(shown.effective, [...BUILTIN_TEST_PATTERNS]);

  const unapproved = gdd(workspace, ["test-paths", "set", "--add", "harness/**"]);
  assert.equal(unapproved.code, "missing_approval");
  assert.equal(existsSync(join(workspace, ".gdd/test-paths.json")), false);
  const dry = gdd(workspace, ["test-paths", "set", "--add", "harness/**", "--dry-run"]);
  assert.equal(dry.ok, true);
  assert.equal(dry.applied, false);
  assert.equal(existsSync(join(workspace, ".gdd/test-paths.json")), false);

  assert.equal(gdd(workspace, ["test-paths", "set", "--approved-by", "A Person"]).code, "missing_argument");
  assert.equal(gdd(workspace, ["test-paths", "set", "--add", "**/test/**", "--approved-by", "A Person"]).code, "invalid_value");
  assert.equal(gdd(workspace, ["test-paths", "set", "--add", "h/**", "--remove", "h/**", "--approved-by", "A Person"]).code, "invalid_value");
  assert.equal(gdd(workspace, ["test-paths", "set", "--remove", "nope/**", "--approved-by", "A Person"]).code, "unknown_entry");

  const added = gdd(workspace, ["test-paths", "set", "--add", "harness/**", "--add", "corpus/*.mjs", "--approved-by", "A Person"]);
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.deepEqual(JSON.parse(readFileSync(join(workspace, ".gdd/test-paths.json"), "utf8")), { schema_version: "1.0", patterns: ["harness/**", "corpus/*.mjs"] });
  const removed = gdd(workspace, ["test-paths", "set", "--remove", "corpus/*.mjs", "--approved-by", "A Person"]);
  assert.equal(removed.ok, true);
  const events = readFileSync(join(workspace, ".gdd/test-paths.events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(events.map((event) => [event.id, event.type, event.approved_by, event.added, event.removed]), [
    ["EVT-000001", "test_paths.set", "A Person", ["harness/**", "corpus/*.mjs"], []],
    ["EVT-000002", "test_paths.set", "A Person", [], ["corpus/*.mjs"]],
  ]);
  const after = gdd(workspace, ["test-paths"]);
  assert.equal(after.source, "repository");
  assert.deepEqual(after.repository, ["harness/**"]);

  writeFileSync(join(workspace, ".gdd/test-paths.json"), "{");
  assert.equal(gdd(workspace, ["test-paths"]).code, "test_paths_invalid");
  assert.equal(gdd(workspace, ["test-paths", "set", "--add", "x/**", "--approved-by", "A Person"]).code, "test_paths_invalid");
  assert.equal(gdd(workspace, ["audit", "--anchors"]).code, "test_paths_invalid");
});

/* ------------------------------------------------------ goal close */

// verifies: B-647ba0be, B-b8f18de9, B-27cb7a86
test("goal close refuses governs_in_test_file for every governs comment in a changed test file, and never asks a test file for classification", (t) => {
  const workspace = initRepo(t, "gdd-governs-in-test-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.mjs", "// governs: none\nfunction a() { return 1; }\n");
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, "governs-in-test");

  write(workspace, "src/a.test.mjs", [
    "// governs: none",
    "function helper() { return 1; }",
    "const fixture = \"// governs: B-00000002\";",
    "test('a', () => {",
    "  // governs: B-00000001",
    "});",
    "",
  ].join("\n"));
  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.test.mjs"]);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "governs_in_test_file");
  assert.deepEqual(blocked.details.comments, [
    { path: "src/a.test.mjs", line: 1, text: "// governs: none" },
    { path: "src/a.test.mjs", line: 5, text: "// governs: B-00000001" },
  ]);

  // Helpers unannotated and a case with no verifies: nothing is unclassified.
  write(workspace, "src/a.test.mjs", [
    "function helper() { return 1; }",
    "const fixture = \"// governs: B-00000002\";",
    "test('a', () => {});",
    "",
  ].join("\n"));
  const retried = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.test.mjs"]);
  assert.notEqual(retried.code, "governs_in_test_file", JSON.stringify(retried));
  assert.notEqual(retried.code, "declaration_unclassified", JSON.stringify(retried));

  // A repository test path is a test file too; outside every pattern the same file is asked.
  write(workspace, "harness/run.mjs", "function helper() { return 1; }\n");
  const unlisted = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "harness/run.mjs"]);
  assert.equal(unlisted.code, "declaration_unclassified");
  assert.equal(gdd(workspace, ["test-paths", "set", "--add", "harness/**", "--approved-by", "A Person"]).ok, true);
  const listed = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "harness/run.mjs"]);
  assert.notEqual(listed.code, "declaration_unclassified", JSON.stringify(listed));
  write(workspace, "harness/run.mjs", "// governs: none\nfunction helper() { return 1; }\n");
  assert.equal(gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "harness/run.mjs"]).code, "governs_in_test_file");

  // An unreadable test-paths file refuses rather than guessing which files are tests.
  writeFileSync(join(workspace, ".gdd/test-paths.json"), "[]");
  assert.equal(gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]).code, "test_paths_invalid");
});

// verifies: B-647ba0be
test("a test file the scanner refuses is refused by goal close, fails validate --ci, and is listed by audit --anchors", (t) => {
  const workspace = initRepo(t, "gdd-unscannable-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.mjs", "// governs: none\nfunction a() { return 1; }\n");
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, "unscannable");
  write(workspace, "src/b.test.mjs", "// verifies: B-00000001\ntest('x', () => {});\nconst f = function () {} / 2;\n");
  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/b.test.mjs"]);
  assert.equal(blocked.code, "test_file_unscannable", JSON.stringify(blocked));
  assert.deepEqual(blocked.details.files.map((row) => [row.path, row.line]), [["src/b.test.mjs", 3]]);
  commit(workspace, "unscannable test");
  const ci = validateCi(workspace);
  assert.equal(ci.status, 1);
  assert.equal(ci.output.test_files.errors.length, 1);
  assert.match(ci.output.test_files.errors[0], /^test_file_unscannable: src\/b\.test\.mjs:3 /);
  const audit = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(audit.counts.test_file_unscannable, 1);
  assert.deepEqual(audit.test_file_unscannable.map((row) => [row.path, row.line]), [["src/b.test.mjs", 3]]);
  // Written so the rules decide it, the same file scans and close moves past the check.
  write(workspace, "src/b.test.mjs", "// verifies: B-00000001\ntest('x', () => {});\nconst f = (function () {}) / 2;\n");
  const retried = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/b.test.mjs"]);
  assert.notEqual(retried.code, "test_file_unscannable", JSON.stringify(retried));
});

/* ------------------------------------------------------ validate --ci */

// verifies: B-647ba0be
test("validate --ci fails on a governs comment in any tracked test file, and passes without --ci or once it is removed", (t) => {
  const workspace = initRepo(t, "gdd-validate-governs-in-test-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.mjs", "// governs: none\nfunction a() { return 1; }\n");
  write(workspace, "src/a.test.mjs", "const s = `\n// governs: none\n`;\n// verifies: B-00000001\ntest('a', () => {});\n");
  commit(workspace, "clean");
  const clean = validateCi(workspace);
  assert.equal(clean.output.test_files.passed, true, JSON.stringify(clean.output.test_files));
  assert.equal(clean.status, 0, JSON.stringify(clean.output));

  write(workspace, "src/b.test.mjs", "// governs: none\nfunction helper() {}\n");
  write(workspace, "untracked/c.test.mjs", "// governs: none\nfunction helper() {}\n");
  commit(workspace, "governs in a test");
  write(workspace, "untracked/d.test.mjs", "// governs: none\n");
  const dirty = validateCi(workspace);
  assert.equal(dirty.status, 1);
  assert.equal(dirty.output.passed, false);
  assert.deepEqual(dirty.output.test_files.errors.map((error) => error.split(" ")[1]), ["src/b.test.mjs:1", "untracked/c.test.mjs:1"]);
  const noCi = spawnSync(process.execPath, [validator, "--process-root", processRoot, "--workspace", workspace, "--all", "--allow-empty"], { encoding: "utf8" });
  assert.equal(JSON.parse(noCi.stdout).test_files.passed, true);
});

// verifies: B-647ba0be, B-154c1b4f
test("in an adopter, validate --ci skips test files the distribution installs; in process-source it checks them", (t) => {
  const workspace = initRepo(t, "gdd-validate-governs-adopter-");
  gdd(workspace, ["init"]);
  write(workspace, ".gdd-controller/validators/shipped.test.mjs", "// governs: none\nfunction helper() {}\n");
  commit(workspace, "installed");
  assert.equal(validateCi(workspace).output.test_files.passed, true);
  write(workspace, "src/own.test.mjs", "// governs: none\nfunction helper() {}\n");
  commit(workspace, "own test");
  assert.deepEqual(validateCi(workspace).output.test_files.errors.map((error) => error.split(" ")[1]), ["src/own.test.mjs:1"]);
  write(workspace, ".gdd-source.json", JSON.stringify({ process_source: "gdd" }));
  commit(workspace, "process source");
  assert.deepEqual(validateCi(workspace).output.test_files.errors.map((error) => error.split(" ")[1]),
    [".gdd-controller/validators/shipped.test.mjs:1", "src/own.test.mjs:1"]);
});

/* ------------------------------------------------------ audit and propose */

// verifies: B-f73707b0
test("audit --anchors reports a test file's cases as test_unverified and its governs comments, never its helpers as unclassified; anchors propose offers verifies only", (t) => {
  const workspace = initRepo(t, "gdd-audit-test-files-");
  gdd(workspace, ["init"]);
  const captured = gdd(workspace, ["behavior", "capture", "--statement", "The adder returns the sum of its two arguments.",
    "--applies-to", "src/add.mjs", "--applies-to", "src/add.test.mjs"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  write(workspace, "src/add.mjs", `// governs: ${captured.behavior_id}\nexport function add(a, b) { return a + b; }\n`);
  write(workspace, "src/add.test.mjs", [
    "function sum(a, b) { return a + b; }",
    "// governs: none",
    "const two = 2;",
    `// verifies: ${captured.behavior_id}`,
    "test('the adder returns the sum', () => {});",
    "test('the adder is a function', () => {});",
    "",
  ].join("\n"));
  commit(workspace, "adder");
  const audit = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(audit.ok, true);
  assert.deepEqual(audit.unclassified, []);
  assert.deepEqual(audit.test_unverified.map((row) => row.line), [6]);
  assert.deepEqual(audit.governs_in_test_file, [{ path: "src/add.test.mjs", line: 2, text: "// governs: none" }]);
  assert.equal(audit.counts.test_unverified, 1);
  assert.equal(audit.counts.test_verifies_none, 0);
  assert.equal(audit.counts.governs_in_test_file, 1);

  const proposed = gdd(workspace, ["anchors", "propose"]);
  assert.equal(proposed.ok, true);
  assert.deepEqual(proposed.unclassified.map((row) => [row.path, row.line, row.annotation]), [["src/add.test.mjs", 6, "verifies"]]);
  const unanchored = proposed.unanchored.find((row) => row.path === "src/add.test.mjs");
  assert.deepEqual(unanchored, { behavior_id: captured.behavior_id, path: "src/add.test.mjs", candidates: [], needs: "file_grain_reason" });
});

// verifies: B-f73707b0, B-825d86ac
test("a verifies none reason is listed under test_verifies_none, and a short reason is malformed", (t) => {
  const reason = "this only checks a fixture helper";
  const text = `// verifies: none — ${reason}\ntest("helper", () => {});\n// verifies: none -- too short\ntest("other", () => {});\n`;
  const split = splitDeclarations(text, "a.test.mjs");
  assert.equal(split.ok, true, JSON.stringify(split));
  assert.equal(split.declarations[0].verifies_none, reason);
  assert.deepEqual(split.declarations[0].malformed, []);
  assert.deepEqual(split.declarations[0].verifies, []);
  assert.equal(split.declarations[1].verifies_none, null);
  assert.equal(split.declarations[1].malformed.length, 1);

  const workspace = initRepo(t, "gdd-verifies-none-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.test.mjs", text);
  commit(workspace, "tests");
  const audit = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(audit.ok, true, JSON.stringify(audit));
  assert.deepEqual(audit.test_verifies_none.map((row) => [row.path, row.reason]), [["src/a.test.mjs", reason]]);
  assert.deepEqual(audit.test_unverified.map((row) => row.line), [3]);
  assert.equal(audit.malformed.length, 1);
  assert.equal(audit.counts.test_verifies_none, 1);
});

// verifies: B-5471de00, B-f73707b0
test("the certification brief lists only changed tests verifying no behavior, with their reasons", (t) => {
  const workspace = initRepo(t, "gdd-brief-verifies-none-");
  gdd(workspace, ["init"]);
  const unchanged = '// verifies: none — Unchanged fixture assertion without a behavior\ntest("unchanged", () => {});\n';
  write(workspace, "src/a.test.mjs", unchanged);
  const identities = "import test, {test as check} from 'node:test';\n";
  write(workspace, "src/forms.test.mjs", identities);
  const namespace = "import * as checks from 'node:test';\n";
  write(workspace, "src/namespace.test.mjs", namespace);
  commit(workspace, "baseline");
  const goalId = startReadyGoal(workspace, "brief-verifies-none");
  const empty = execFileSync(process.execPath, [controller, "--workspace", workspace, "certify", "brief", "--goal", goalId], { encoding: "utf8" });
  assert.ok(empty.includes("Tests verifying no behavior:\n(none)"));

  const reason = "Checks a fixture helper without a product behavior";
  const configured = gdd(workspace, ["test-paths", "set", "--add", "harness/**", "--approved-by", "Fixture Person"]);
  assert.equal(configured.ok, true, JSON.stringify(configured));
  write(workspace, "src/a.test.mjs", unchanged + `// verifies: none -- ${reason}\ntest("changed fixture", () => {});\n`);
  write(workspace, "src/new.test.mjs", `// verifies: none — ${reason}\ntest("new fixture", () => {});\n// verifies: none — Helper declaration is not a test case\nfunction helper() {}\n`);
  write(workspace, "harness/check.mjs", '// verifies: none — Infrastructure assertion with a control \u001b character\ntest("custom fixture", () => {});\n');
  write(workspace, "src/product.mjs", `// governs: none\n// verifies: none — ${reason}\ntest("outside test files", () => {});\n`);
  const forms = ["await test('awaited', () => {});", "(test)('grouped', () => {});", "check('alias', () => {});",
    "test['skip']('computed', () => {});", "test\n('newline', () => {});"];
  write(workspace, "src/forms.test.mjs", identities + forms.map(form => '// verifies: none -- ' + reason + '\n' + form + '\n').join(''));
  const namespaceForms = ["checks.test('namespace', () => {});", "checks['test']('computed namespace', () => {});"];
  write(workspace, "src/namespace.test.mjs", namespace + namespaceForms.map(form => '// verifies: none -- ' + reason + '\n' + form + '\n').join(''));
  const audit = gdd(workspace, ['audit', '--anchors', '--path', 'src/forms.test.mjs']);
  assert.equal(audit.test_verifies_none.length, forms.length, JSON.stringify(audit));
  const added = gdd(workspace, ["work", "add", "--goal", goalId, "--title", "record changed tests", "--kind", "engineering", "--capability", "implement", "--satisfies", "SC-0001"]);
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(gdd(workspace, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]).ok, true);
  const done = gdd(workspace, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001",
    "--changed", "src/a.test.mjs", "--changed", "src/new.test.mjs", "--changed", "src/product.mjs", "--changed", "harness/check.mjs", "--changed", "src/forms.test.mjs", "--changed", "src/namespace.test.mjs",
    "--reused", "none|these fixture declarations exercise certification brief reporting"]);
  assert.equal(done.ok, true, JSON.stringify(done));
  const brief = execFileSync(process.execPath, [controller, "--workspace", workspace, "certify", "brief", "--goal", goalId], { encoding: "utf8" });
  const section = brief.split("Tests verifying no behavior:\n")[1]?.split("\n\n")[0];
  assert.ok(section, brief);
  assert.ok(section.includes("src/a.test.mjs:3 call test changed fixture"), section);
  assert.ok(section.includes("src/new.test.mjs:1 call test new fixture"), section);
  assert.equal(section.split(reason).length - 1, 2 + forms.length + namespaceForms.length, section);
  assert.equal(section.split("src/forms.test.mjs:").length - 1, forms.length, section);
  assert.equal(section.split("src/namespace.test.mjs:").length - 1, namespaceForms.length, section);
  assert.ok(!section.includes("unchanged"), section);
  assert.ok(!section.includes("product.mjs"), section);
  assert.ok(!section.includes("Helper declaration"), section);
  assert.ok(section.includes("harness/check.mjs:1 call test custom fixture"), section);
  assert.ok(section.includes("control \\u001b character"), section);
  assert.ok(!section.includes("\u001b"), section);
});

// verifies: B-825d86ac, B-6791ccc8
test("goal close accepts a twenty character verifies none reason and refuses malformed forms", (t) => {
  const workspace = initRepo(t, "gdd-close-verifies-none-");
  gdd(workspace, ["init"]);
  commit(workspace, "baseline");
  const goalId = startReadyGoal(workspace, "close-verifies-none");
  for (const value of ["none", "none — short", `none -- ${"a".repeat(19)}`, "unknown", `none — ${"a".repeat(20)}\n// verifies: B-00000001`]) {
    write(workspace, "src/a.test.mjs", `// verifies: ${value}\ntest("fixture", () => {});\n`);
    const refused = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.test.mjs"]);
    assert.equal(refused.code, "anchor_malformed", JSON.stringify(refused));
  }
  write(workspace, "src/product.mjs", `// verifies: none — ${"a".repeat(20)}\nfunction fixture() {}\n`);
  assert.equal(gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/product.mjs"]).code, "anchor_malformed");
  // The close fixture commits every product path it finds before each close,
  // and close reads the paths the goal's commits changed, so this file would
  // keep refusing the rest of the test from the commit it has already made.
  // It was written to prove one refusal, so take it away again now it has.
  rmSync(join(workspace, "src/product.mjs"));
  write(workspace, "src/a.test.mjs", `// verifies: none — ${"a".repeat(20)}\ntest("fixture", () => {});\n`);
  const captured = gdd(workspace, ["behavior", "capture", "--goal", goalId,
    "--statement", "The fixture test registers an explained infrastructure assertion.", "--applies-to", "src/a.test.mjs",
    "--file-grain", "src/a.test.mjs|test files anchor their infrastructure rule at file grain"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const closed = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.test.mjs"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

function testFilesCase1(withHelper, t) {
  const workspace = initRepo(t, 'gdd-owned-explanations-');
  gdd(workspace, ['init']);
  const literals = readFileSync(join(processRoot, 'validators/registration-literals.test.mjs'), 'utf8');
  const imports = "import test, {describe, it} from 'node:test';\n" +
    (withHelper ? literals.slice(literals.indexOf('function literalValueCases()')) + '\n' : '');
  write(workspace, 'src/owned.test.mjs', imports);
  commit(workspace, 'baseline');
  const goalId = startReadyGoal(workspace, 'owned-explanations');
  const behavior = gdd(workspace, ['behavior', 'capture', '--goal', goalId,
    '--statement', 'The fixture registers independently annotated infrastructure checks.', '--applies-to', 'src/owned.test.mjs',
    '--file-grain', 'src/owned.test.mjs|Infrastructure registration ownership applies across this test file']).behavior_id;
  assert.ok(behavior);
  const reasons = ['First independent fixture check', 'Second independent fixture check', 'Suite infrastructure registration', 'Nested independent fixture check'];
  const source = imports + `for (const row of [1, 2]) {\n// verifies: none -- ${reasons[0]}\n(test)('first '+row,()=>{});\n// verifies: none -- ${reasons[1]}\n((test))('second '+row,()=>{});\n// verifies: ${behavior}\ntest('traced '+row,()=>{});\n}\n// verifies: none -- ${reasons[2]}\ndescribe('suite',()=>{\n// verifies: none -- ${reasons[3]}\nit('nested',()=>{});\n// verifies: ${behavior}\nit('traced nested',()=>{});\n});\n`;
  write(workspace, 'src/owned.test.mjs', source);
  commit(workspace, 'owned registrations');
  const audit = gdd(workspace, ['audit', '--anchors', '--path', 'src/owned.test.mjs']);
  assert.deepEqual(audit.malformed, []);
  assert.deepEqual(audit.test_unverified, []);
  assert.deepEqual(audit.test_verifies_none.map(row => row.reason), reasons);
  const proposed = gdd(workspace, ['anchors', 'propose', '--path', 'src/owned.test.mjs']);
  assert.equal(proposed.ok, true, JSON.stringify(proposed));
  const added = gdd(workspace, ['work', 'add', '--goal', goalId, '--title', 'Record fixture registrations', '--kind', 'engineering', '--capability', 'implement', '--satisfies', 'SC-0001']);
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(gdd(workspace, ['work', 'start', '--goal', goalId, '--node', 'WORK-0001']).ok, true);
  assert.equal(gdd(workspace, ['work', 'done', '--satisfies', 'SC-0001', '--claim', 'fixture work delivering the criterion this test asserts on', '--goal', goalId, '--node', 'WORK-0001', '--changed', 'src/owned.test.mjs', '--reused', 'none|Fixture registrations exercise the ownership reporting contract']).ok, true);
  assert.equal(gdd(workspace, ['evidence', 'record', '--goal', goalId, '--subject', 'WORK-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Fixture assertions pass']).ok, true);
  const brief = execFileSync(process.execPath, [controller, '--workspace', workspace, 'certify', 'brief', '--goal', goalId], {encoding:'utf8'});
  const section = brief.split('Tests verifying no behavior:\n')[1]?.split('\n\n')[0];
  for (const reason of reasons) assert.ok(section.includes(reason), section);
  const reporter = pathToFileURL(join(processRoot, 'lib/node-test-reporter.mjs')).href;
  assert.equal(gdd(workspace, ['test', 'configure', '--pattern', 'src/*.test.mjs', '--command', `node --test --test-reporter=${reporter} --test-name-pattern={names} {files}`, '--results', 'node', '--approved-by', 'Fixture Person']).ok, true);
  commit(workspace, 'configured fixture');
  // Certified again at the head close judges: the direct close below keeps the
  // certification's head stamp (certification_head_mismatch otherwise).
  assert.equal(gdd(workspace, ['evidence', 'record', '--goal', goalId, '--subject', goalId, '--kind', 'certification',
    '--verdict', 'pass', '--producer', 'opus/reasoning', '--certifier', 'a person', '--manual', '--approved-by', 'Rodney Willis', '--basis', 'verified',
    '--summary', 'certified at the closing head']).ok, true);
  const env = {...process.env};
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  const execution = spawnSync(process.execPath, [controller, '--workspace', workspace, 'test', 'run', '--goal', goalId], {encoding:'utf8', env});
  const run = JSON.parse(execution.stdout);
  assert.equal(run.passed, true, JSON.stringify(run));
  assert.equal(run.dirty, false);
  assert.equal(run.tests.length, 6);
  // Invoke close directly: retain the real targeted-run requirement in this regression.
  const result = spawnSync(process.execPath, [controller, '--workspace', workspace, 'goal', 'close', '--goal', goalId, '--changed', 'src/owned.test.mjs'], {encoding:'utf8', env});
  assert.equal(JSON.parse(result.stdout).ok, true, result.stdout + result.stderr);
}

// verifies: B-f73707b0, B-5471de00, B-825d86ac, B-bb4b7de4, B-b2f81460, B-3a4c8236
test("individually owned loop and suite explanations survive audit brief targeted execution and close", (t) => testFilesCase1(false, t));

// verifies: B-f73707b0, B-5471de00, B-825d86ac, B-bb4b7de4, B-b2f81460, B-3a4c8236
test("individually owned loop and suite explanations survive audit brief targeted execution and close with unrelated literal helper", (t) => testFilesCase1(true, t));

// verifies: B-f73707b0, B-825d86ac, B-bb4b7de4
test('ownership reporting retains conflicting malformed and unowned annotations', t => {
  const workspace = initRepo(t, 'gdd-invalid-owned-explanations-');
  gdd(workspace, ['init']);
  commit(workspace, 'baseline');
  const goalId = startReadyGoal(workspace, 'invalid-owned-explanations');
  for (const body of [
    '// verifies: none -- Independent infrastructure fixture\n// verifies: none -- Another infrastructure fixture\ntest("one",()=>{});',
    '// verifies: none -- short\ntest("one",()=>{});\n// verifies: none -- Independent infrastructure fixture\ntest("two",()=>{});',
    '// verifies: none -- Shared infrastructure fixture\nfor(const row of [1]) {\n// verifies: none -- Independent infrastructure fixture\ntest("one",()=>{});\n// verifies: none -- Another infrastructure fixture\ntest("two",()=>{});}',
  ]) {
    write(workspace, 'invalid.test.mjs', body);
    commit(workspace, 'invalid annotations');
    const audit = gdd(workspace, ['audit', '--anchors', '--path', 'invalid.test.mjs']);
    assert.ok(audit.malformed.length, JSON.stringify(audit));
    const close = gdd(workspace, ['goal', 'close', '--goal', goalId, '--changed', 'invalid.test.mjs']);
    assert.equal(close.code, 'anchor_malformed', JSON.stringify(close));
  }
});

// verifies: B-f73707b0, B-5471de00, B-bb4b7de4
test('assigned promises local aliases and optional calls retain audit and brief explanations', t => {
  const workspace = initRepo(t, 'gdd-assigned-registration-reporting-');
  gdd(workspace, ['init']);
  const prefix = "import test, * as checks from 'node:test';\nconst run = test;\nconst again = run;\nconst member = checks.test;\nconst helper = () => {};\nconst ns = checks;\nconst nsAgain = ns;\nconst {test: extracted, it: extractedIt} = nsAgain;\n";
  write(workspace, 'src/forms.test.mjs', prefix);
  commit(workspace, 'unchanged runner aliases');
  const goalId = startReadyGoal(workspace, 'assigned-registration-reporting');
  const forms = [
    "const pending = test('assigned', () => {});",
    "const awaited = await test('awaited assignment', () => {});",
    "run('local alias', () => {});",
    "again('chained alias', () => {});",
    "member('namespace alias', () => {});",
    "test?.('optional call', () => {});",
    "test?.skip('optional modifier', () => {});",
    "checks?.['test']?.('optional namespace', () => {});",
    "for (const row of [1]) { const local = test;\n// verifies: none -- Nested assigned infrastructure reason\nconst result = local('nested assignment', () => {}); }",
    "ns.test('namespace copy', () => {});",
    "nsAgain?.['it']?.('chained namespace copy', () => {});",
    "extracted('destructured runner', () => {});",
    "extractedIt('destructured it', () => {});",
    "(test).skip('grouped modifier', () => {});",
    "(checks).test('grouped namespace', () => {});",
    "(checks.test).skip('grouped member', () => {});",
    "(checks)['test']('grouped computed', () => {});",
    "(checks)?.test('grouped optional', () => {});",
    "((checks).test).skip('interleaved grouping', () => {});",
    "((checks)?.['test'])?.['skip']?.('interleaved optional', () => {});",
    "((test).only)('grouped only', () => {});",
    "(test)['todo']('grouped todo', () => {});",
  ];
  const reasons = forms.map((_, index) => `Infrastructure registration reason ${index}`);
  reasons[8] = 'Nested assigned infrastructure reason';
  const source = prefix + forms.map((form, index) => (index === 8 ? '' : `// verifies: none -- ${reasons[index]}\n`) + form + '\n').join('');
  write(workspace, 'src/forms.test.mjs', source);
  commit(workspace, 'explained registration forms');
  const env = {...process.env};
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  const runtime = spawnSync(process.execPath, ['--test', join(workspace, 'src/forms.test.mjs')], {encoding:'utf8', env});
  assert.equal(runtime.status, 0, runtime.stdout + runtime.stderr);
  const audit = gdd(workspace, ['audit', '--anchors', '--path', 'src/forms.test.mjs']);
  assert.deepEqual(audit.malformed, []);
  assert.deepEqual(audit.test_unverified, []);
  assert.deepEqual(audit.test_verifies_none.map(row => row.reason), reasons);
  assert.equal(gdd(workspace, ['anchors', 'propose', '--path', 'src/forms.test.mjs']).ok, true);
  assert.equal(gdd(workspace, ['work', 'add', '--goal', goalId, '--title', 'Record explained forms', '--kind', 'engineering', '--capability', 'implement', '--satisfies', 'SC-0001']).ok, true);
  assert.equal(gdd(workspace, ['work', 'start', '--goal', goalId, '--node', 'WORK-0001']).ok, true);
  assert.equal(gdd(workspace, ['work', 'done', '--satisfies', 'SC-0001', '--claim', 'fixture work delivering the criterion this test asserts on', '--goal', goalId, '--node', 'WORK-0001', '--changed', 'src/forms.test.mjs', '--reused', 'none|Fixture registrations exercise audit and brief ownership']).ok, true);
  const brief = execFileSync(process.execPath, [controller, '--workspace', workspace, 'certify', 'brief', '--goal', goalId], {encoding:'utf8'});
  const section = brief.split('Tests verifying no behavior:\n')[1]?.split('\n\n')[0];
  for (const reason of reasons) assert.ok(section?.includes(reason), section);
  assert.equal(section.split('Infrastructure registration reason').length - 1, forms.length - 1, section);
});

// verifies: B-f73707b0, B-bb4b7de4, B-08bf4e79
test('alias classification preserves helper shadow mutation and unknown-member exclusions', () => {
  const prefix = "import test, * as checks from 'node:test';\nconst run = test;\n";
  const controls = [
    "const pending = helper('helper', () => {});",
    "checks.unknown?.('unknown member', () => {});",
    "checks[key]?.('dynamic member', () => {});",
    "{ const run = () => {}; run('shadow', () => {}); }",
    "let changed = test; changed = () => {}; changed('mutated', () => {});",
    "const other = () => {}; other?.('optional helper', () => {});",
    "const ns = checks; ns.unknown('unknown alias member', () => {});",
    "const ns = checks; { const ns = {}; ns.test('shadow namespace', () => {}); }",
    "let ns = checks; ns = {}; ns.test('mutated namespace', () => {});",
    "const {unknown: extracted} = checks; extracted('unknown extracted member', () => {});",
    "const {test: extracted} = {}; extracted('ordinary extracted member', () => {});",
    "const [extracted] = [String.raw`opaque`, test]; extracted('opaque extraction', () => {});",
    "const [data] = [String.raw`opaque`]; const helper = () => {}; helper('opaque local helper', () => {});",
  ];
  for (const body of controls) {
    const plain = splitDeclarations(prefix + body, 'control.test.mjs');
    const annotated = splitDeclarations(prefix + '// verifies: none -- Helper exclusion differential reason\n' + body, 'control.test.mjs');
    assert.equal(plain.ok, true, JSON.stringify(plain));
    assert.equal(annotated.ok, true, JSON.stringify(annotated));
    assert.deepEqual(testVerifiesNoneRows(new Map([['control.test.mjs', plain]])), [], body);
    assert.deepEqual(testVerifiesNoneRows(new Map([['control.test.mjs', annotated]])), [], body);
    assert.ok(annotated.declarations.every(decl => !isTestCaseDeclaration(decl, annotated.declarations)), body);
  }
});

// verifies: B-f73707b0, B-bb4b7de4
test('several assigned registrations retain independent local ownership', () => {
  const prefix = "import test from 'node:test';\n";
  const bodies = [
    "// verifies: none -- First assigned infrastructure reason\nconst first = test('first',()=>{});\n// verifies: none -- Second assigned infrastructure reason\nconst second = await test('second',()=>{});",
    "// verifies: none -- First assigned infrastructure reason\ntest('first',()=>{});\n// verifies: none -- Second assigned infrastructure reason\nawait test('second',()=>{});",
  ];
  const rows = bodies.map(body => testVerifiesNoneRows(new Map([['cases.test.mjs', splitDeclarations(prefix + `for(const row of [1]) {\n${body}\n}`, 'cases.test.mjs')]])));
  assert.deepEqual(rows[0].map(row => row.reason), ['First assigned infrastructure reason', 'Second assigned infrastructure reason']);
  assert.deepEqual(rows[0], rows[1]);
});

// verifies: B-f73707b0, B-bb4b7de4
test('unproved identity in one declaration does not poison a sibling explanation', () => {
  const source = "import test from 'node:test';\ntest('unknown', test => { test('shadow', () => {}); });\n// verifies: none -- Independent sibling infrastructure reason\ntest('known', () => {});\n";
  const split = splitDeclarations(source, 'siblings.test.mjs');
  const rows = testVerifiesNoneRows(new Map([['siblings.test.mjs', split]]));
  assert.deepEqual(rows.map(row => row.reason), ['Independent sibling infrastructure reason']);
  assert.deepEqual(testVerifiesNoneRows(new Map([['siblings.test.mjs', split]])), rows);
  for (const setup of [
    "const [opaque] = [String.raw`unsupported lexical value`]; const run = test;",
    "const [opaque] = [String.raw`unsupported lexical value`], run = test;",
    "const [opaque] = [String.raw`unsupported lexical value`]; const ns = checks; const {test: run} = ns;",
  ]) {
    const source = "import test, * as checks from 'node:test';\n" + setup + "\n// verifies: none -- Independent sibling infrastructure reason\nrun('known', () => {});\n";
    const split = splitDeclarations(source, 'siblings.test.mjs');
    assert.equal(split.ok, true, JSON.stringify(split));
    assert.deepEqual(testVerifiesNoneRows(new Map([['siblings.test.mjs', split]])).map(row => row.reason),
      ['Independent sibling infrastructure reason'], setup);
    const changed = splitDeclarations(source + "function mutate(){run = () => {};}\n", 'siblings.test.mjs');
    assert.equal(changed.ok, true, JSON.stringify(changed));
    assert.deepEqual(testVerifiesNoneRows(new Map([['siblings.test.mjs', changed]])), [], setup);
  }
});

// verifies: B-f73707b0, B-bb4b7de4
test('assigned registration reporting excludes deferred callbacks inside helper containers', () => {
  const prefix = "import test from 'node:test';\nconst consume = () => {};\n";
  for (const body of [
    "const helper = { run: () => test('deferred object',()=>{}) };",
    "const helpers = [() => test('deferred array',()=>{})];",
    "const result = consume(() => test('deferred argument',()=>{}));",
    "const result = (() => () => test('returned deferred',()=>{}))();",
    "const result = (function* () { test('generator deferred',()=>{}); })();",
    "const result = (async function* () { test('async generator deferred',()=>{}); })();",
    "const result = consume(() => test('argument deferred',()=>{}))();",
    "const result = consume.return(() => test('member argument deferred',()=>{}))();",
    "const result = (() => (() => test('nested deferred',()=>{}))()) ;",
    "const result = (0, () => test('sequence deferred',()=>{}));",
    "const result = (() => test('discarded sequence',()=>{}), () => {})();",
    "const result = ({run: () => test('member deferred',()=>{})}).run;",
    "const result = ({run: () => test('unselected member',()=>{}), other: () => {}}).other();",
    "const result = ({run: () => test('unknown member',()=>{})})[key]();",
    "const result = ({run: () => test('overwritten member',()=>{}), ...unknown}).run();",
    "const result = consume((0, () => test('sequence argument deferred',()=>{})))();",
    "const result = consume(({run: () => test('member argument deferred',()=>{})}).run)();",
    "const result = (0, function* () { test('sequence generator deferred',()=>{}); })();",
    "const result = ({run: function* () { test('member generator deferred',()=>{}); }}).run();",
    "const result = ({run() { test('method deferred',()=>{}); }}).run;",
    "const result = ({run(test) { test('shadowed method formal',()=>{}); }}).run(() => {});",
    "const result = ({get run() { return () => test('accessor transfer deferred',()=>{}); }}).run();",
    "const result = ({run: () => test('missing field deferred',()=>{})}).missing();",
    "const result = [() => test('unknown array member',()=>{})][key]();",
    "const result = [test('real',()=>{}), () => test('deferred sibling',()=>{})];",
  ]) {
    const split = splitDeclarations(prefix + '// verifies: none -- Assigned infrastructure fixture reason\n' + body, 'helpers.test.mjs');
    const rows = testVerifiesNoneRows(new Map([['helpers.test.mjs', split]]));
    assert.equal(rows.length, body.includes("test('real'") ? 1 : 0, body);
  }
});

// verifies: B-f73707b0, B-bb4b7de4, B-3a4c8236, B-b2f81460, B-53ccee58
test('assigned immediate functions retain explanations and configured runtime attribution', t => {
  const workspace = initRepo(t, 'gdd-immediate-registration-reporting-');
  gdd(workspace, ['init']);
  const prefix = "import test from 'node:test';\n";
  write(workspace, 'src/immediate.test.mjs', prefix);
  commit(workspace, 'imports baseline');
  const goalId = startReadyGoal(workspace, 'immediate-registration-reporting');
  const expressions = [
    "(() => { test('sync arrow', () => {}); })()",
    "(async () => { test('async arrow', () => {}); })()",
    "(function () { test('function', () => {}); })()",
    "(async function () { test('async function', () => {}); })()",
    "await (async () => { await test('awaited async arrow', () => {}); })()",
    "(() => test('optional immediate', () => {}))?.()",
    "((() => test('expression arrow', () => {})))()",
    "(function named() { test('named function', () => {}); }())",
    "(() => { return (() => test('nested immediate', () => {}))(); })()",
    "[(() => test('array immediate', () => {}))(), () => test('array deferred', () => {})]",
    "{live: (() => test('object immediate', () => {}))(), helper: () => test('object deferred', () => {})}",
    "(0, () => test('sequence arrow', () => {}))()",
    "(0, (0, function () { test('sequence function', () => {}); }))?.()",
    "await (0, async () => { await test('sequence async', () => {}); })()",
    "({run: () => test('member arrow', () => {})}).run()",
    "({run: function () { test('member function', () => {}); }})['run']()",
    "({run: () => test('member optional', () => {})})?.run?.()",
    "[() => test('selected array member', () => {}), () => test('array member deferred', () => {})][0]()",
    "(0, {run: (0, () => test('nested member sequence', () => {}))}).run()",
    "({run() { test('object method', () => {}); }}).run()",
  ];
  const reasons = expressions.map((_, index) => `Immediate registration infrastructure reason ${index}`);
  const source = prefix + expressions.map((expression, index) =>
    `// verifies: none -- ${reasons[index]}\nconst pending${index} = ${expression};\n`).join('');
  const split = splitDeclarations(source, 'src/immediate.test.mjs');
  assert.equal(split.ok, true, JSON.stringify(split));
  assert.deepEqual(testVerifiesNoneRows(new Map([['src/immediate.test.mjs', split]])).map(row => row.reason), reasons);
  const plain = splitDeclarations(source.replace(/^\/\/ verifies: none .*\n/gm, ''), 'src/immediate.test.mjs');
  assert.equal(testUnverifiedRows(new Map([['src/immediate.test.mjs', plain]])).length, expressions.length);
  write(workspace, 'src/immediate.test.mjs', source);
  const reporter = pathToFileURL(join(processRoot, 'lib/node-test-reporter.mjs')).href;
  assert.equal(gdd(workspace, ['test', 'configure', '--pattern', 'src/*.test.mjs', '--command', `node --test --test-reporter=${reporter} --test-name-pattern={names} {files}`, '--results', 'node', '--approved-by', 'Fixture Person']).ok, true);
  commit(workspace, 'explained immediate registrations');
  const audit = gdd(workspace, ['audit', '--anchors', '--path', 'src/immediate.test.mjs']);
  assert.deepEqual(audit.malformed, []);
  assert.deepEqual(audit.test_unverified, []);
  assert.deepEqual(audit.test_verifies_none.map(row => row.reason), reasons);
  const brief = execFileSync(process.execPath, [controller, '--workspace', workspace, 'certify', 'brief', '--goal', goalId], {encoding:'utf8'});
  for (const reason of reasons) assert.ok(brief.includes(reason), reason);
  const env = {...process.env};
  delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID;
  for (const args of [['test', 'all'], ['test', 'run', '--goal', goalId]]) {
    const execution = spawnSync(process.execPath, [controller, '--workspace', workspace, ...args], {encoding:'utf8', env});
    assert.equal(execution.status, 0, execution.stdout + execution.stderr);
    const run = JSON.parse(execution.stdout);
    assert.equal(run.passed, true, JSON.stringify(run));
    const instances = run.groups.flatMap(group => group.invocations.flatMap(invocation => invocation.instances));
    assert.equal(instances.length, expressions.length, JSON.stringify(run));
    assert.deepEqual(instances.map(instance => instance.binding.source?.none_reason), reasons, JSON.stringify(instances));
    assert.ok(instances.every(instance => instance.binding.status === 'bound'), JSON.stringify(run));
  }
  write(workspace, 'src/immediate.test.mjs', source
    .replace("test('sequence arrow', () => {})", "test('sequence arrow', () => { throw new Error('sequence regression'); })")
    .replace("test('member arrow', () => {})", "test('member arrow', () => { throw new Error('member regression'); })"));
  for (const args of [['test', 'all'], ['test', 'run', '--goal', goalId]]) {
    const execution = spawnSync(process.execPath, [controller, '--workspace', workspace, ...args], {encoding:'utf8', env});
    const run = JSON.parse(execution.stdout);
    assert.equal(execution.status, 1, execution.stdout + execution.stderr);
    assert.equal(run.passed, false, JSON.stringify(run));
    const instances = run.groups.flatMap(group => group.invocations.flatMap(invocation => invocation.instances));
    assert.deepEqual(instances.map(instance => instance.binding.source?.none_reason), reasons, JSON.stringify(instances));
    assert.equal(instances.filter(instance => instance.outcome === 'fail').length, 2, JSON.stringify(instances));
  }
  write(workspace, 'src/immediate.test.mjs', prefix +
    "const invoke = callback => callback();\n// verifies: none -- Unproved callback invocation infrastructure\nconst pending = invoke(() => test('indirect callback', () => {}));\n");
  commit(workspace, 'indirect callback control');
  // An unproved callback invocation no longer refuses selection: the changed file runs whole.
  const whole = spawnSync(process.execPath, [controller, '--workspace', workspace, 'test', 'run', '--goal', goalId], {encoding:'utf8', env});
  const result = JSON.parse(whole.stdout);
  assert.equal(whole.status, 0, JSON.stringify(result));
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.deepEqual(result.whole_files.map(row => [row.path, row.included]), [['src/immediate.test.mjs', 'changed by the goal']], JSON.stringify(result));
  assert.deepEqual(result.groups.flatMap(group => group.invocations.flatMap(invocation => invocation.instances)).map(row => [row.title, row.outcome]), [['indirect callback', 'pass']], JSON.stringify(result));
});

// verifies: B-f73707b0, B-5471de00, B-bb4b7de4, B-53ccee58
test('opaque initializer siblings and defined destructuring defaults retain executable explanations', t => {
  const workspace = initRepo(t, 'gdd-binding-initializer-reporting-');
  gdd(workspace, ['init']);
  const prefix = "import test, * as checks from 'node:test';\nconst consume = (...args) => args;\n";
  write(workspace, 'src/forms.test.mjs', prefix);
  commit(workspace, 'runner imports baseline');
  const goalId = startReadyGoal(workspace, 'binding-initializer-reporting');
  const forms = [
    "const opaque0 = String.raw`opaque`, pending0 = test('tag first', () => {});",
    "const pending1 = test('tag last', () => {}), opaque1 = String.raw`opaque`;",
    "const pending2 = [String.raw`opaque`, test('array first', () => {})];",
    "const pending3 = [test('array last', () => {}), String.raw`opaque`];",
    "const pending4 = {opaque: String.raw`opaque`, live: test('object sibling', () => {})};",
    "const pending5 = consume(String.raw`opaque`, test('argument sibling', () => {}));",
    "const opaque6 = String.raw`opaque`, run6 = test, pending6 = run6('sibling alias', () => {});",
    "const pending7 = [String.raw`opaque`, test('deferred sibling', () => {}), () => test('unexecuted', () => {})];",
    "const {test: run8 = consume()} = checks;\nrun8('namespace default', () => {});",
    "const {test: run9 = consume()} = {test};\nrun9('object default', () => {});",
    "const [run10 = consume()] = [test];\nrun10('array default', () => {});",
    "const {group: {test: run11 = consume()} = consume()} = {group: {test}};\nrun11('nested default', () => {});",
    "const {test: run12 = test} = {};\nrun12('missing object default', () => {});",
    "const [run13 = test] = [];\nrun13('missing array default', () => {});",
    "const {test: run14 = test} = {test: undefined};\nrun14('undefined object default', () => {});",
    "const [run15 = test] = [undefined];\nrun15('undefined array default', () => {});",
    "const {group: {test: run16 = test} = {}} = {};\nrun16('nested missing default', () => {});",
    "const [[run17 = test] = []] = [];\nrun17('nested array default', () => {});",
    "const {group: {test: run18} = {test}} = {group: undefined};\nrun18('nested undefined default', () => {});",
    "const {group: run19 = checks} = {}; const {test: extracted19} = run19;\nextracted19('namespace fallback', () => {});",
    "const [run20 = test] = [,];\nrun20('array hole default', () => {});",
    "{ const undefined = () => {}; const [run21 = test] = [,];\nrun21('shadowed array hole default', () => {}); }",
    "const [run22 = test] = [void 0];\nrun22('void default', () => {});",
    "const absent23 = undefined; const {test: run23 = test} = {test: absent23};\nrun23('undefined alias default', () => {});",
    "const obj24 = {test}; const {test: run24} = obj24;\nrun24('object container alias', () => {});",
    "const arr25 = [test]; const [run25] = arr25;\nrun25('array container alias', () => {});",
    "const obj26 = {}; const {test: run26 = test} = obj26;\nrun26('object container fallback', () => {});",
    "const arr27 = []; const [run27 = test] = arr27;\nrun27('array container fallback', () => {});",
    "const obj28 = {test}; const alias28 = obj28; const {test: run28 = consume()} = alias28;\nrun28('chained container alias', () => {});",
    "const arr29 = [test]; const obj29 = {items: arr29}; const {items: [run29]} = obj29;\nrun29('nested array container alias', () => {});",
    "const obj30 = {test}; const arr30 = [obj30]; const [{test: run30}] = arr30;\nrun30('nested object container alias', () => {});",
    "const obj31 = {}; const arr31 = []; const {items: [run31 = test] = arr31} = obj31;\nrun31('nested container fallback', () => {});",
    "const {test: run32 = true ? test : test} = {};\nrun32('conditional object fallback', () => {});",
    "const [run33 = false ? test : test] = [];\nrun33('conditional array fallback', () => {});",
    "const alias34 = test; const {test: run34 = true ? alias34 : alias34} = {};\nrun34('shared alias fallback', () => {});",
    "const alias35 = test; const [run35 = false ? alias35 : test] = [undefined];\nrun35('mixed alias fallback', () => {});",
    "const {group: {test: run36 = true ? (false ? test : test) : test} = {}} = {};\nrun36('nested conditional fallback', () => {});",
    "const {test: run37 = test} = {test: false ? undefined : void 0};\nrun37('conditional undefined extraction', () => {});",
    "const run38 = true ? test : test;\nrun38('direct conditional alias', () => {});",
    "const namespace39 = false ? checks : checks; const {test: run39} = namespace39;\nrun39('conditional namespace extraction', () => {});",
  ];
  const reasons = forms.map((_, index) => `Independent initializer infrastructure reason ${index}`);
  // Place defaults' annotations on the invocation, rather than its alias helper.
  const source = prefix + forms.map((form, index) => {
    const at = form.indexOf('\n');
    const anchor = `// verifies: none -- ${reasons[index]}\n`;
    return (at < 0 ? anchor + form : form.slice(0, at + 1) + anchor + form.slice(at + 1)) + '\n';
  }).join('');
  const plain = source.replace(/^\/\/ verifies: none .*\n/gm, '');
  const rows = text => testVerifiesNoneRows(new Map([['src/forms.test.mjs', splitDeclarations(text, 'src/forms.test.mjs')]]));
  assert.deepEqual(rows(plain), []);
  assert.equal(testUnverifiedRows(new Map([['src/forms.test.mjs', splitDeclarations(plain, 'src/forms.test.mjs')]])).length, forms.length);
  assert.deepEqual(rows(source).map(row => row.reason), reasons);
  write(workspace, 'src/forms.test.mjs', source);
  commit(workspace, 'explained executable initializer forms');
  const env = {...process.env};
  delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID;
  const runtime = spawnSync(process.execPath, ['--test', join(workspace, 'src/forms.test.mjs')], {encoding:'utf8', env});
  assert.equal(runtime.status, 0, runtime.stdout + runtime.stderr);
  assert.match(runtime.stdout, new RegExp(`tests ${forms.length}\\b`));
  const reporter = pathToFileURL(join(processRoot, 'lib/node-test-reporter.mjs')).href;
  assert.equal(gdd(workspace, ['test', 'configure', '--pattern', 'src/*.test.mjs', '--command', `node --test --test-reporter=${reporter} --test-name-pattern={names} {files}`, '--results', 'node', '--approved-by', 'Fixture Person']).ok, true);
  commit(workspace, 'configure initializer reporting');
  for (const args of [['test', 'all']]) {
    const execution = spawnSync(process.execPath, [controller, '--workspace', workspace, ...args], {encoding:'utf8', env});
    assert.equal(execution.status, 0, execution.stdout + execution.stderr);
    const run = JSON.parse(execution.stdout);
    assert.equal(run.passed, true, JSON.stringify(run));
    const instances = run.groups.flatMap(group => group.invocations.flatMap(invocation => invocation.instances));
    assert.deepEqual(instances.map(instance => instance.binding.source?.none_reason), reasons, JSON.stringify(instances));
    assert.ok(instances.every(instance => instance.binding.status === 'bound'), JSON.stringify(run));
  }
  const audit = gdd(workspace, ['audit', '--anchors', '--path', 'src/forms.test.mjs']);
  assert.deepEqual(audit.malformed, []);
  assert.deepEqual(audit.test_unverified, []);
  assert.deepEqual(audit.test_verifies_none.map(row => row.reason), reasons);
  assert.deepEqual(gdd(workspace, ['anchors', 'propose', '--path', 'src/forms.test.mjs']).unclassified, []);
  gdd(workspace, ['work', 'add', '--goal', goalId, '--title', 'Record initializer forms', '--kind', 'engineering', '--capability', 'implement', '--satisfies', 'SC-0001']);
  gdd(workspace, ['work', 'start', '--goal', goalId, '--node', 'WORK-0001']);
  const done = gdd(workspace, ['work', 'done', '--satisfies', 'SC-0001', '--claim', 'fixture work delivering the criterion this test asserts on', '--goal', goalId, '--node', 'WORK-0001', '--changed', 'src/forms.test.mjs', '--reused', 'none|Fixture registrations exercise initializer reporting']);
  assert.equal(done.ok, true, JSON.stringify(done));
  const brief = execFileSync(process.execPath, [controller, '--workspace', workspace, 'certify', 'brief', '--goal', goalId], {encoding:'utf8'});
  const section = brief.split('Tests verifying no behavior:\n')[1]?.split('\n\n')[0];
  for (const reason of reasons) assert.ok(section?.includes(reason), section);
  // Opaque tagged values remain intentionally outside targeted execution's
  // closed grammar. Exercise proven defaults independently of those controls.
  write(workspace, 'src/forms.test.mjs', prefix + forms.slice(8).map((form, index) => {
    const at = form.indexOf('\n');
    return form.slice(0, at + 1) + `// verifies: none -- ${reasons[index + 8]}\n` + form.slice(at + 1) + '\n';
  }).join(''));
  commit(workspace, 'isolate proven defaults for targeted execution');
  const targeted = spawnSync(process.execPath, [controller, '--workspace', workspace, 'test', 'run', '--goal', goalId], {encoding:'utf8', env});
  const selection = JSON.parse(targeted.stdout);
  // The proven defaults sit in a file with unproved siblings, so the changed file runs whole.
  assert.equal(targeted.status, 0, JSON.stringify(selection));
  assert.equal(selection.passed, true, JSON.stringify(selection));
  assert.deepEqual(selection.whole_files.map(row => row.path), ['src/forms.test.mjs'], JSON.stringify(selection));
  assert.ok(selection.whole_files[0].diagnostics > 0, JSON.stringify(selection));
});

// verifies: B-f73707b0, B-bb4b7de4, B-08bf4e79
test('opaque bindings retain deferred helper and uncertain default exclusions', () => {
  const prefix = "import test, * as checks from 'node:test';\n";
  for (const body of [
    "const opaque = String.raw`opaque`, helper = () => test('deferred', () => {});",
    "const helper = {run() { test('method', () => {}); }}, opaque = String.raw`opaque`;",
    "const pending = [String.raw`opaque`, () => test('array deferred', () => {})];",
    "const {test: run = test} = consume(); run('unknown object', () => {});",
    "const [run = test] = consume(); run('unknown array', () => {});",
    "const {unknown: run = test} = checks; run('unknown field', () => {});",
    "const undefined = () => {}; const {test: run = test} = {test: undefined}; run('shadowed undefined', () => {});",
    "const {test: run = test} = {test: undefined}; const undefined = () => {}; run('later shadowed undefined', () => {});",
    "let absent = undefined; absent = () => {}; const [run = test] = [absent]; run('mutated undefined alias', () => {});",
    "const {test: run = test} = {test: null}; run('null is defined', () => {});",
    "const {test: run = test} = {get test() { return test; }}; run('getter', () => {});",
    "const {test: run = test} = {...checks}; run('spread', () => {});",
    "const helper = () => {}; const [,run = helper] = [...[helper,helper], test]; run('spread element', () => {});",
    "const helper = () => {}; const [,run] = [...[helper,helper], test]; run('spread element without default', () => {});",
    "let {test: run = test} = checks; run = () => {}; run('mutated', () => {});",
    "const {test: run = test} = checks; { const run = () => {}; run('shadow', () => {}); }",
    "let obj = {test}; obj = {}; const {test: run} = obj; run('mutated object container', () => {});",
    "let arr = [test]; function mutate(){ arr = []; } const [run] = arr; run('captured array mutation', () => {});",
    "const obj = consume(); const {test: run = test} = obj; run('unknown object container', () => {});",
    "const arr = [...checks]; const [run = test] = arr; run('spread array container', () => {});",
    "const obj = {test}; { const obj = {}; const {test: run} = obj; run('shadowed container', () => {}); }",
    "const obj = alias; const alias = obj; const {test: run = test} = obj; run('cyclic object container', () => {});",
    "let arr; const [run = test] = arr; run('uninitialized array container', () => {});",
    "const [run = true ? test : (() => {})] = []; run('different conditional identities', () => {});",
    "const [run = false ? consume() : test] = []; run('unknown conditional alternative', () => {});",
    "let alias = test; alias = () => {}; const [run = true ? alias : test] = []; run('mutated conditional alias', () => {});",
    "const alias = other; const other = alias; const [run = false ? test : alias] = []; run('cyclic conditional alias', () => {});",
    "const alias = test; { const alias = () => {}; const [run = true ? test : alias] = []; run('shadowed conditional alias', () => {}); }",
  ]) {
    for (const anchor of ['', '// verifies: none -- Unknown initializer exclusion reason\n']) {
      const split = splitDeclarations(prefix + anchor + body, 'control.test.mjs');
      assert.equal(split.ok, true, JSON.stringify(split));
      assert.deepEqual(testVerifiesNoneRows(new Map([['control.test.mjs', split]])), [], body);
      assert.ok(split.declarations.every(decl => !isTestCaseDeclaration(decl, split.declarations)), body);
    }
  }
});

// verifies: B-f73707b0, B-08bf4e79, B-3a4c8236
test('vitest, @jest/globals, and bun:test imports classify describe/it/test/suite registrations and verifies annotations while non-runner imports shadow globals', () => {
  for (const runner of ['vitest', '@jest/globals', 'bun:test']) {
    const namedSrc = [
      `import { afterEach, describe, expect, it } from "${runner}";`,
      'describe("note editor", () => {',
      '  // verifies: B-11111111',
      '  it("preserves tabs", () => { expect(1).toBe(1); });',
      '});',
      '',
    ].join('\n');
    const split = splitDeclarations(namedSrc, 'note-editor.test.ts');
    assert.equal(split.ok, true, `${runner}: ${JSON.stringify(split)}`);
    assert.deepEqual([...registrationNames(split.declarations)].sort(), ['describe', 'it'], runner);
    const regs = split.declarations.flatMap(decl => testCaseRegistrations(decl, split.declarations));
    assert.equal(regs.length, 2, `${runner} should register describe and it`);
    assert.deepEqual(regs.flatMap(r => r.verifies), ['B-11111111'], runner);

    const aliasSrc = [
      `import { it as check } from "${runner}";`,
      '// verifies: B-22222222',
      'check("aliased case", () => {});',
      '',
    ].join('\n');
    const aliasSplit = splitDeclarations(aliasSrc, 'alias.test.ts');
    assert.equal(aliasSplit.ok, true, runner);
    const aliasRegs = aliasSplit.declarations.flatMap(decl => testCaseRegistrations(decl, aliasSplit.declarations));
    assert.equal(aliasRegs.length, 1, `${runner} aliased import`);
    assert.deepEqual(aliasRegs.flatMap(r => r.verifies), ['B-22222222'], `${runner} aliased verifies`);

    const nsSrc = [
      `import * as runnerNs from "${runner}";`,
      '// verifies: B-33333333',
      'runnerNs.test("namespace case", () => {});',
      '',
    ].join('\n');
    const nsSplit = splitDeclarations(nsSrc, 'ns.test.ts');
    assert.equal(nsSplit.ok, true, runner);
    const nsRegs = nsSplit.declarations.flatMap(decl => testCaseRegistrations(decl, nsSplit.declarations));
    assert.equal(nsRegs.length, 1, `${runner} namespace import`);
    assert.deepEqual(nsRegs.flatMap(r => r.verifies), ['B-33333333'], `${runner} namespace verifies`);
  }

  // Non-registration imports from vitest, @jest/globals, and bun:test must not suppress global describe/it/test/suite.
  for (const [runner, imp] of [
    ['vitest', 'vi'],
    ['vitest', 'expect, afterEach'],
    ['vitest', 'type Mock'],
    ['@jest/globals', 'jest'],
    ['bun:test', 'mock'],
  ]) {
    const nonRegSrc = [
      `import { ${imp} } from "${runner}";`,
      'describe("globals", () => {',
      '  // verifies: B-55555555',
      '  it("works with global runner", () => {});',
      '});',
      '',
    ].join('\n');
    const split = splitDeclarations(nonRegSrc, 'nonreg.test.ts');
    assert.equal(split.ok, true, `${runner} (${imp})`);
    assert.deepEqual([...registrationNames(split.declarations)].sort(), ['describe', 'it', 'suite', 'test'], `${runner} (${imp})`);
    const regs = split.declarations.flatMap(decl => testCaseRegistrations(decl, split.declarations));
    assert.equal(regs.length, 2, `${runner} (${imp}) should still register global describe/it`);
    assert.deepEqual(regs.flatMap(r => r.verifies), ['B-55555555'], `${runner} (${imp})`);
  }

  // Rule 17: unrecognized third-party or local modules still shadow globals and are never runner registrations.
  for (const unknownMod of ['not-a-runner', './local-helper']) {
    const shadowSrc = [
      `import { describe, it } from "${unknownMod}";`,
      'describe("not a suite", () => {',
      '  // verifies: B-44444444',
      '  it("not a test", () => {});',
      '});',
      '',
    ].join('\n');
    const split = splitDeclarations(shadowSrc, 'shadow.test.ts');
    assert.equal(split.ok, true, unknownMod);
    assert.deepEqual([...registrationNames(split.declarations)].sort(), ['suite', 'test'], unknownMod);
    const regs = split.declarations.flatMap(decl => testCaseRegistrations(decl, split.declarations));
    assert.equal(regs.length, 0, `${unknownMod} must shadow describe/it globals`);
  }
});

// verifies: B-f73707b0, B-bb4b7de4
test('audit --anchors and close-check recognize verifies annotations in Vitest test files without refusing behavior_unverified', (t) => {
  const root = initRepo(t, 'gdd-vitest-verifies-');
  assert.equal(gdd(root, ['init']).ok, true);
  write(root, 'src/tabs.ts', 'export function openTab(id: string) { return id; }\n');
  commit(root, 'init');

  const started = gdd(root, ['goal', 'start', '--title', 'Vitest verifies check', '--outcome', 'Tabs open reliably', '--success', 'openTab returns id', '--technical', 'fixture test verifying Vitest close-check behavior', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  execFileSync('git', ['-C', root, 'checkout', '-b', `goal/${goalId.toLowerCase()}`]);
  const captured = gdd(root, ['behavior', 'capture', '--goal', goalId, '--statement', 'openTab returns the given tab id.', '--applies-to', 'src/tabs.ts']);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const bid = captured.behavior_id;

  write(root, 'src/tabs.ts', `// governs: ${bid}\nexport function openTab(id: string) { return id; }\n`);
  write(root, 'src/tabs.test.ts', [
    'import { afterEach, describe, expect, it } from "vitest";',
    'import { openTab } from "./tabs";',
    '// verifies: none -- Suite container grouping verified Vitest cases',
    'describe("openTab", () => {',
    '  afterEach(() => {});',
    `  // verifies: ${bid}`,
    '  it("returns the tab id", () => { expect(openTab("a")).toBe("a"); });',
    '});',
    '',
  ].join('\n'));
  commit(root, 'add governed impl and vitest test');

  const audit = gdd(root, ['audit', '--anchors', '--path', 'src/tabs.test.ts']);
  assert.equal(audit.ok, true, JSON.stringify(audit));
  assert.deepEqual(audit.test_unverified, [], JSON.stringify(audit));

  const check = gdd(root, ['close-check', '--head', 'HEAD', '--branch', `goal/${goalId.toLowerCase()}`]);
  const codes = (check.refusals ?? []).map(r => r.code).concat(check.code ? [check.code] : []);
  assert.ok(!codes.includes('behavior_unverified'), `close-check must not refuse behavior_unverified for Vitest test: ${JSON.stringify(check)}`);
});
