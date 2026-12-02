// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { write, commit } from "./anchors-fixture.mjs";
import { capture, defectGoal, gdd, reviewer, workspace } from "./envelope-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

import { behaviorReferenceSites, nonSplitVerifiesSites } from "../lib/anchors.mjs";
import { registryEntryRunNames } from "../commands/behaviors.mjs";

const BID = "B-11111111";
const OTHER = "B-22222222";

// verifies: B-f7b0ea14
test("nonSplitVerifiesSites scans Python defs, async defs, class methods, stacked anchors, and multi-line decorators", () => {
  const py = [
    `# verifies: ${BID}`,
    "def test_direct():",
    "    pass",
    "",
    `    # verifies: ${OTHER}, ${BID}`,
    `    # verifies: ${BID}`,
    "    async def test_class_method(self):",
    "        pass",
    "",
    `# verifies: ${BID}`,
    '@pytest.mark.parametrize("a,b", [',
    '    (1, """',
    `# verifies: ${OTHER}`,
    'def fake_inside_decorator_docstring():',
    '    """),',
    "])",
    '@pytest.mark.skipif(False, reason="ok")',
    "def test_decorated_case(a, b):",
    "    pass",
    "",
  ].join("\r\n");

  assert.deepEqual(nonSplitVerifiesSites(py, ".py", BID), [
    { line: 2, test: "test_direct" },
    { line: 7, test: "test_class_method" },
    { line: 18, test: "test_decorated_case" },
  ]);
  assert.deepEqual(nonSplitVerifiesSites(py, ".py", OTHER), [
    { line: 7, test: "test_class_method" },
  ]);
});

// verifies: B-f7b0ea14
test("nonSplitVerifiesSites covers closed .tsx/.jsx, .sh (with/without parens), .rb (with/without parens), .go, and .rs (complex attributes) profiles cleanly", () => {
  const tsx = [
    `// verifies: ${BID}`,
    'it.skip("renders score \\"staff\\" cleanly", () => {});',
    `// verifies: ${BID}`,
    "test('handles alt input', () => <div />);",
  ].join("\n");
  assert.deepEqual(nonSplitVerifiesSites(tsx, ".tsx", BID), [
    { line: 2, test: 'renders score "staff" cleanly' },
    { line: 4, test: "handles alt input" },
  ]);

  const sh = [
    `# verifies: ${BID}`,
    "test_shell_fn() {",
    "  true",
    "}",
    `# verifies: ${BID}`,
    "function test_bash_kw_no_parens {",
    "  true",
    "}",
    `# verifies: ${BID}`,
    '@test "bats style test" {',
    "  true",
    "}",
  ].join("\n");
  assert.deepEqual(nonSplitVerifiesSites(sh, ".sh", BID), [
    { line: 2, test: "test_shell_fn" },
    { line: 6, test: "test_bash_kw_no_parens" },
    { line: 10, test: "bats style test" },
  ]);

  const rb = [
    `# verifies: ${BID}`,
    "def test_ruby_method",
    "end",
    `# verifies: ${BID}`,
    'it "checks minitest spec" do',
    "end",
    `# verifies: ${BID}`,
    'it("checks paren it") do',
    "end",
    `# verifies: ${BID}`,
    'test("checks paren test") do',
    "end",
    `# verifies: ${BID}`,
    'specify("checks paren specify") do',
    "end",
  ].join("\n");
  assert.deepEqual(nonSplitVerifiesSites(rb, ".rb", BID), [
    { line: 2, test: "test_ruby_method" },
    { line: 5, test: "checks minitest spec" },
    { line: 8, test: "checks paren it" },
    { line: 11, test: "checks paren test" },
    { line: 14, test: "checks paren specify" },
  ]);

  assert.deepEqual(
    nonSplitVerifiesSites(`// verifies: ${BID}\nfunc TestGoRule(t *testing.T) {}\n`, ".go", BID),
    [{ line: 2, test: "TestGoRule" }],
  );

  const rs = [
    `// verifies: ${BID}`,
    '#[cfg_attr(all(), doc = "unbalanced [ inside string")] // [unbalanced comment',
    '#[allow(clippy::all, reason = r#"raw [ string "#)]',
    "#[where(T: 'static)]",
    "#[cfg(",
    '    feature = r#"["# // comment [',
    ")]",
    "#[tokio::test]",
    "pub async fn test_rust_complex_attr() {}",
    "",
  ].join("\n");
  assert.deepEqual(nonSplitVerifiesSites(rs, ".rs", BID), [
    { line: 9, test: "test_rust_complex_attr" },
  ]);
});

// verifies: B-f7b0ea14
test("nonSplitVerifiesSites and behaviorReferenceSites reject unrecognized forms, wrong markers, docstrings, block comments, stray lines, and non-test paths", () => {
  const pyBad = [
    '"""',
    `# verifies: ${BID}`,
    "def test_inside_module_docstring():",
    "    pass",
    '"""',
    "def helper():",
    "    '''",
    `    # verifies: ${BID}`,
    "    def test_inside_single_quote_docstring():",
    "        pass",
    "    '''",
    `// verifies: ${BID}`,
    "def test_wrong_marker():",
    "    pass",
    `# verifies: ${BID}`,
    "",
    "def test_separated_by_blank():",
    "    pass",
    `# verifies: ${BID} trailing prose`,
    "def test_malformed_comment():",
    "    pass",
    `# verifies: none -- Explicit exemption is never a behavior site`,
    "def test_explicit_none():",
    "    pass",
    `# verifies: ${BID}`,
    "CONSTANT = 1",
    `# verifies: ${BID}`,
  ].join("\n");
  assert.deepEqual(nonSplitVerifiesSites(pyBad, ".py", BID), []);

  const tsxCommented = [
    "/*",
    `// verifies: ${BID}`,
    'it("commented out test", () => {});',
    "*/",
  ].join("\n");
  assert.deepEqual(nonSplitVerifiesSites(tsxCommented, ".tsx", BID), []);

  for (const ext of [".txt", ".json", ".md", ".patch", ""]) {
    assert.deepEqual(nonSplitVerifiesSites(`# verifies: ${BID}\ndef test_x():\n`, ext, BID), []);
    assert.deepEqual(nonSplitVerifiesSites(`// verifies: ${BID}\ntest("x", () => {});\n`, ext, BID), []);
  }
  assert.deepEqual(nonSplitVerifiesSites(`# verifies: ${BID}\nfunc TestGo() {}\n`, ".go", BID), []);

  const dir = fixtureDir("gdd-nonjs-nontest-");
  write(dir, "backend/app/helper.py", `# verifies: ${BID}\ndef test_not_a_test_path():\n    pass\n`);
  write(dir, "backend/tests/test_real.py", `# verifies: ${BID}\ndef test_on_test_path():\n    pass\n`);
  const sites = behaviorReferenceSites(dir, ["backend/app/helper.py", "backend/tests/test_real.py"], BID, {
    isTest: (p) => p.includes("/tests/"),
  });
  assert.deepEqual(sites.verified_by, [{ path: "backend/tests/test_real.py", line: 2, test: "test_on_test_path" }]);
});

// verifies: B-f7b0ea14, B-ac492e48
test("Python and unsplittable TSX verifies annotations clear behavior_unverified across close-check, certify run, and goal close", () => {
  const root = workspace();
  write(root, "backend/pkg/beams.py", "def group_beams():\n    return []\n");
  write(root, "apps/web/Component.tsx", "export function Badge() { return <span />; }\n");
  commit(root, "init python and tsx");

  const started = defectGoal(root, "py-pair");
  const goalId = started.goal_id;
  const rootBehavior = JSON.parse(JSON.stringify(started)).goal.origin.defect_behavior_id;
  const branch = `goal/${goalId.toLowerCase()}`;
  execFileSync("git", ["-C", root, "checkout", "-b", branch]);

  const pyBehavior = capture(root, "group_beams returns empty for unmatched stems.", "backend/pkg/beams.py", ["--goal", goalId]);
  const tsxBehavior = capture(root, "Badge renders an empty span element.", "apps/web/Component.tsx", ["--goal", goalId]);

  write(root, "src/probe.mjs", `// governs: ${rootBehavior}\nexport function probe() { return 1; }\n`);
  write(root, "test/probe.test.mjs", `import test from "node:test";\n// verifies: ${rootBehavior}\ntest("probe works", () => {});\n`);
  write(root, "backend/pkg/beams.py", `# governs: ${pyBehavior}\ndef group_beams():\n    return []\n`);
  write(root, "apps/web/Component.tsx", `// governs: ${tsxBehavior}\nexport function Badge() { return <span />; }\n`);
  write(root, "backend/tests/test_beams.py", [
    `# verifies: ${pyBehavior}`,
    "def test_direct():",
    "    assert True",
    "",
    `# verifies: ${pyBehavior}`,
    '@pytest.mark.parametrize("kind", ["a::x", "b::y"])',
    "def test_param(kind):",
    "    assert kind in ('a::x', 'b::y')",
    "",
  ].join("\n"));
  write(root, "apps/web/Component.test.tsx", [
    `// verifies: ${tsxBehavior}`,
    'it("renders span badge", () => {});',
    "",
  ].join("\n"));

  assert.equal(gdd(root, ["behavior", "amend", "--goal", goalId, "--behavior", rootBehavior, "--resolves-defect", "--statement", "The probe prints cleanly."]).ok, true);
  assert.equal(gdd(root, ["work", "add", "--goal", goalId, "--title", "Add Python and TSX verifies support", "--satisfies", "SC-0001"]).ok, true);
  assert.equal(gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]).ok, true);
  const wd = gdd(root, [
    "work", "done", "--goal", goalId, "--node", "WORK-0001", "--satisfies", "SC-0001",
    "--changed", "src/probe.mjs", "--changed", "test/probe.test.mjs",
    "--changed", "backend/pkg/beams.py", "--changed", "apps/web/Component.tsx",
    "--changed", "backend/tests/test_beams.py", "--changed", "apps/web/Component.test.tsx",
    "--claim", "Anchored Python and TSX behaviors with verifying tests.",
    "--reused", "none|fixture test creates standalone files",
  ]);
  assert.equal(wd.ok, true, JSON.stringify(wd));
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "python and tsx pass"]).ok, true);

  reviewer(root, "Findings\nNone.\nVERDICT: PASS\n");
  commit(root, "complete fixture work and anchors");

  const check = gdd(root, ["close-check", "--head", "HEAD", "--branch", branch]);
  assert.equal(check.ok, true, JSON.stringify(check));
  assert.equal(check.outcome, "permitted", JSON.stringify(check));

  const certified = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  assert.equal(certified.ok, true, JSON.stringify(certified));
  assert.equal(certified.verdict, "PASS", JSON.stringify(certified));

  const rec = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification",
    "--verdict", "pass", "--basis", "verified", "--producer", "agent", "--certifier", "fixture",
    "--transcript-fingerprint", certified.transcript_fingerprint, "--summary", "fixture passed"]);
  assert.equal(rec.ok, true, JSON.stringify(rec));

  const closed = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/probe.mjs", "--changed", "backend/pkg/beams.py", "--changed", "apps/web/Component.tsx"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-f7b0ea14, B-ac492e48
test("Python and unsplittable TSX verifies without governs still refuse behavior_ungoverned unless file_grain covers applies_to", () => {
  const root = workspace();
  write(root, "backend/pkg/rule.py", "def rule():\n    return 1\n");
  write(root, "apps/web/View.tsx", "export function View() { return <div />; }\n");
  commit(root, "init python and tsx rules");

  const started = defectGoal(root, "ungov-pair");
  const goalId = started.goal_id;
  const rootBehavior = JSON.parse(JSON.stringify(started)).goal.origin.defect_behavior_id;
  write(root, "src/probe.mjs", `// governs: ${rootBehavior}\nexport function probe() { return 1; }\n`);
  write(root, "test/probe.test.mjs", `import test from "node:test";\n// verifies: ${rootBehavior}\ntest("probe", () => {});\n`);
  assert.equal(gdd(root, ["behavior", "amend", "--goal", goalId, "--behavior", rootBehavior, "--resolves-defect", "--statement", "The probe runs."]).ok, true);
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "ok"]).ok, true);
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification",
    "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual",
    "--approved-by", "Rodney Willis", "--basis", "verified", "--summary", "ok"]).ok, true);

  const pyId = capture(root, "rule returns constant one.", "backend/pkg/rule.py", ["--goal", goalId]);
  const tsxId = capture(root, "View renders an empty div.", "apps/web/View.tsx", ["--goal", goalId]);
  execFileSync("git", ["-C", root, "rm", "--quiet", "-f", "backend/pkg/rule.py", "apps/web/View.tsx"]);
  write(root, "backend/tests/test_rule.py", `# verifies: ${pyId}\ndef test_rule():\n    assert True\n`);
  write(root, "apps/web/View.test.tsx", `// verifies: ${tsxId}\nit("renders div", () => {});\n`);

  const blocked = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "backend/tests/test_rule.py", "--changed", "apps/web/View.test.tsx"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "behavior_ungoverned");
  assert.deepEqual(blocked.details.behaviors, [
    { behavior_id: pyId, searched: ["backend/tests/test_rule.py"], needs: "governs", verified_at: ["backend/tests/test_rule.py:2"] },
    { behavior_id: tsxId, searched: ["apps/web/View.test.tsx"], needs: "governs", verified_at: ["apps/web/View.test.tsx:2"] },
  ]);

  assert.equal(gdd(root, ["behavior", "amend", "--behavior", pyId, "--file-grain", "backend/pkg/rule.py|module constant spans the file cleanly"]).ok, true);
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", tsxId, "--file-grain", "apps/web/View.tsx|JSX component is file grain cleanly"]).ok, true);
  const cleared = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "backend/tests/test_rule.py", "--changed", "apps/web/View.test.tsx"]);
  assert.equal(cleared.ok, true, JSON.stringify(cleared));
});

// verifies: B-f7b0ea14
test("behaviors --behavior --full resolves last_run across pytest ::/[param], Vitest Suite > title, ::/[...] titles, and Playwright file:line listed_id entries", () => {
  assert.deepEqual(
    registryEntryRunNames(
      { kind: "test", file: "backend/tests/test_beams.py", listed_id: "backend/tests/test_beams.py::TestCls::test_param[a::x]" },
      [],
    ),
    ["test_param"],
  );

  const root = workspace();
  write(root, "backend/pkg/beams.py", "def beams():\n    return []\n");
  write(root, "apps/web/Widget.tsx", "export function Widget() { return <span />; }\n");
  write(root, "scripts/fake-runners.mjs", [
    'import { writeFileSync } from "node:fs";',
    "const [runner, mode, arg] = process.argv.slice(2);",
    'if (runner === "pytest" && mode === "list") {',
    '  process.stdout.write(["backend/tests/test_beams.py::test_direct", "backend/tests/test_beams.py::TestCls::test_param[a]", "backend/tests/test_beams.py::TestCls::test_param[b]", "3 tests collected in 0.01s", ""].join("\\n"));',
    '} else if (runner === "pytest") {',
    '  writeFileSync(arg, `<?xml version="1.0"?><testsuite tests="3" failures="1"><testcase classname="backend.tests.test_beams" name="test_direct"/><testcase classname="backend.tests.test_beams.TestCls" name="test_param[a]"/><testcase classname="backend.tests.test_beams.TestCls" name="test_param[b]"><failure message="boom">fail</failure></testcase></testsuite>`);',
    "  process.exit(1);",
    '} else if (runner === "vitest" && mode === "list") {',
    '  process.stdout.write(JSON.stringify([{ file: "apps/web/Widget.test.tsx", name: "Suite > nested title" }, { file: "apps/web/Widget.test.tsx", name: "foo::bar" }, { file: "apps/web/Widget.test.tsx", name: "renders [v2]" }]));',
    '} else if (runner === "vitest") {',
    '  writeFileSync(arg, `<?xml version="1.0"?><testsuite tests="3" failures="1"><testcase classname="apps/web/Widget.test.tsx" name="Suite &gt; nested title"/><testcase classname="apps/web/Widget.test.tsx" name="foo::bar"><failure message="boom">fail</failure></testcase><testcase classname="apps/web/Widget.test.tsx" name="renders [v2]"/></testsuite>`);',
    "  process.exit(1);",
    '} else if (runner === "pw" && mode === "list") {',
    '  process.stdout.write(JSON.stringify({ suites: [{ title: "e2e/app.spec.ts", specs: [{ file: "e2e/app.spec.ts", line: 2, title: "pw flow" }] }] }));',
    "} else {",
    '  writeFileSync(arg, `<?xml version="1.0"?><testsuite tests="1" failures="0"><testcase classname="e2e/app.spec.ts" name="pw flow"/></testsuite>`);',
    "}",
    "",
  ].join("\n"));
  write(root, ".gdd/tests.json", JSON.stringify({
    schema_version: "1.0",
    entries: [
      {
        pattern: "backend/tests/**/*.py",
        list_command: `${JSON.stringify(process.execPath)} scripts/fake-runners.mjs pytest list {files}`,
        list_format: "pytest-collect",
        command: `${JSON.stringify(process.execPath)} scripts/fake-runners.mjs pytest run {junit} {ids}`,
        comment: "#",
        results: "junit",
      },
      {
        pattern: "apps/web/**/*.test.tsx",
        list_command: `${JSON.stringify(process.execPath)} scripts/fake-runners.mjs vitest list {files}`,
        list_format: "vitest-json",
        command: `${JSON.stringify(process.execPath)} scripts/fake-runners.mjs vitest run {junit} {ids}`,
        comment: "//",
        results: "junit",
      },
      {
        pattern: "e2e/**/*.spec.ts",
        list_command: `${JSON.stringify(process.execPath)} scripts/fake-runners.mjs pw list {files}`,
        list_format: "playwright-json",
        command: `${JSON.stringify(process.execPath)} scripts/fake-runners.mjs pw run {junit} {ids}`,
        comment: "//",
        results: "junit",
      },
    ],
  }, null, 2));
  commit(root, "init fake multi-runner harness");

  const started = defectGoal(root, "listed-runs");
  const goalId = started.goal_id;
  const bid = capture(root, "multi-runner behavior under pytest, vitest, and playwright.", "backend/pkg/beams.py", ["--goal", goalId]);

  write(root, "backend/tests/test_beams.py", [
    `# verifies: ${bid}`,
    "def test_direct():",
    "    assert True",
    "",
    `# verifies: ${bid}`,
    '@pytest.mark.parametrize("kind", ["a", "b"])',
    "def test_param(kind):",
    "    assert True",
    "",
  ].join("\n"));
  write(root, "apps/web/Widget.test.tsx", [
    'describe("Suite", () => {',
    `  // verifies: ${bid}`,
    '  it("nested title", () => {});',
    "});",
    `// verifies: ${bid}`,
    'it("foo::bar", () => {});',
    `// verifies: ${bid}`,
    'it("renders [v2]", () => {});',
    "",
  ].join("\n"));
  write(root, "e2e/app.spec.ts", [
    `// verifies: ${bid}`,
    'test("pw flow", () => {});',
    "",
  ].join("\n"));
  commit(root, "add tests across pytest, vitest, and playwright");

  const initReg = gdd(root, [
    "test", "registry", "add", "--goal", goalId,
    "--listed", "backend/tests/test_beams.py::test_direct",
    "--listed", "backend/tests/test_beams.py::TestCls::test_param[a]",
    "--listed", "backend/tests/test_beams.py::TestCls::test_param[b]",
    "--listed", "apps/web/Widget.test.tsx::Suite > nested title",
    "--listed", "apps/web/Widget.test.tsx::foo::bar",
    "--listed", "apps/web/Widget.test.tsx::renders [v2]",
    "--listed", "e2e/app.spec.ts:2",
  ]);
  assert.equal(initReg.ok, true, JSON.stringify(initReg));
  commit(root, "init listed registry");

  const runRes = gdd(root, ["test", "run", "--goal", goalId], { now: "2026-11-26T10:30:00Z" });
  assert.equal(runRes.ok, true, JSON.stringify(runRes));

  const detail = gdd(root, ["behaviors", "--behavior", bid, "--full"]);
  const entry = detail.groups.flatMap(function walk(g) {
    return [...(g.behaviors || []), ...(g.children || []).flatMap(walk)];
  }).find((b) => b.id === bid);
  const at = "2026-11-26T10:30:00Z";
  assert.deepEqual(entry.verified_by, [
    { path: "apps/web/Widget.test.tsx", line: 3, test: "nested title", last_run: { verdict: "PASS", at, goal_id: goalId } },
    { path: "apps/web/Widget.test.tsx", line: 6, test: "foo::bar", last_run: { verdict: "FAIL", at, goal_id: goalId } },
    { path: "apps/web/Widget.test.tsx", line: 8, test: "renders [v2]", last_run: { verdict: "PASS", at, goal_id: goalId } },
    { path: "backend/tests/test_beams.py", line: 2, test: "test_direct", last_run: { verdict: "PASS", at, goal_id: goalId } },
    { path: "backend/tests/test_beams.py", line: 7, test: "test_param", last_run: { verdict: "FAIL", at, goal_id: goalId } },
    { path: "e2e/app.spec.ts", line: 2, test: "pw flow", last_run: { verdict: "PASS", at, goal_id: goalId } },
  ]);
});
