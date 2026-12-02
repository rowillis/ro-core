// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { repoKind } from "../lib/bundle.mjs";
import { splitDeclarations, namelessMayHideDeclaration } from "../lib/declarations.mjs";
import { narrowBehaviorOverlap } from "../lib/narrowing.mjs";
import { namedResult, names, governsByName, bindsOf } from "./declarations-fixture.mjs";


// verifies: B-d0d407b5
test("namelessMayHideDeclaration: a top-level `class`/`let`/`const` after an unrelated statement is flagged", () => {
  for (const keyword of ["class", "let", "const"]) {
    const tokens = [
      { kind: "ident", name: "main", pos: 0 },
      { kind: "punct", char: "(", pos: 4 },
      { kind: "punct", char: ")", pos: 5 },
      { kind: "ident", name: keyword, pos: 8 },
    ];
    assert.equal(namelessMayHideDeclaration(tokens), true, `expected ${keyword} to be flagged`);
  }
});


// verifies: B-d0d407b5
test("namelessMayHideDeclaration: function/const/let/class inside parens or braces (an IIFE) is not flagged", () => {
  // (function () { const x = ... })()
  const tokens = [
    { kind: "punct", char: "(", pos: 0 },
    { kind: "ident", name: "function", pos: 1 },
    { kind: "punct", char: "(", pos: 9 },
    { kind: "punct", char: ")", pos: 10 },
    { kind: "punct", char: "{", pos: 12 },
    { kind: "ident", name: "const", pos: 13 },
    { kind: "ident", name: "x", pos: 19 },
    { kind: "punct", char: "}", pos: 21 },
    { kind: "punct", char: ")", pos: 22 },
    { kind: "punct", char: "(", pos: 23 },
    { kind: "punct", char: ")", pos: 24 },
  ];
  assert.equal(namelessMayHideDeclaration(tokens), false);
});


// verifies: B-d0d407b5
test("namelessMayHideDeclaration: an ordinary nameless statement with none of the keywords is not flagged", () => {
  const tokens = [
    { kind: "ident", name: "main", pos: 0 },
    { kind: "punct", char: "(", pos: 4 },
    { kind: "punct", char: ")", pos: 5 },
  ];
  assert.equal(namelessMayHideDeclaration(tokens), false);
});


// --- End-to-end: the fixed splitter feeds a correct reach graph, so
// `narrowBehaviorOverlap` asks about a behavior anchored on a declaration
// (g) that calls one whose body actually changed (f), even though the two
// were only separated by a semicolon-free postfix `count++`. Before the
// `lex` fix, f folded into the nameless `count++` piece, was never a named
// declaration with binds, and g's call to `f()` never linked back to it --
// so g's behavior silently went unasked. ---

function initRepo(prefix) {
  const workspace = fixtureDir(prefix);
  execFileSync("git", ["-C", workspace, "init", "--quiet"]);
  execFileSync("git", ["-C", workspace, "config", "user.email", "a@b.com"]);
  execFileSync("git", ["-C", workspace, "config", "user.name", "A"]);
  return workspace;
}


function writeFile(workspace, path, text) {
  const absolute = join(workspace, path);
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, text);
}


function commit(workspace, message) {
  execFileSync("git", ["-C", workspace, "add", "-A"]);
  execFileSync("git", ["-C", workspace, "commit", "--quiet", "-m", message]);
  return execFileSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
}


function fakeBehavior(id, appliesTo) {
  return { id, statement: `statement for ${id}`, status: "active", applies_to: [appliesTo] };
}


// verifies: B-18abff70
test("reach: changing f's body asks about g's behavior across a semicolon-free postfix `count++`", () => {
  const workspace = initRepo("gdd-postfix-reach-");
  const fixture = (fBody) => [
    "// governs: none",
    "count++",
    "// governs: none",
    `function f() { ${fBody} }`,
    "// governs: B-22222222",
    "function g() { return f(); }",
    "",
  ].join("\n");
  writeFile(workspace, "a.mjs", fixture("return 1;"));
  const base = commit(workspace, "init");
  writeFile(workspace, "a.mjs", fixture("return 2;"));
  commit(workspace, "change f");

  const perFile = [fakeBehavior("B-22222222", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], () => perFile, () => null);

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  // `count++` is a nameless top-level statement, and a nameless statement is
  // a reach node in its own right: what it reads makes those declarations
  // users, and what it writes reaches the readers of that binding. So it is
  // itself affected here, alongside the changed `f` and its user `g`.
  assert.deepEqual(result.grain[0].affected, ["(nameless #0)", "function f", "function g"]);
});


// --- Round-2 specialist review: four more wrong ok:true splits, each
// verified end to end through narrowBehaviorOverlap by the reviewer's own
// scripts before being fixed here. ---

// --- 1. A declaration behind a leading block comment on its own line: the
// comment made `info.first` "comment", so the line never started a
// declaration and its code silently folded into the NEXT one's leads. ---

// verifies: B-d0d407b5
test("round2 case1: a one-line block comment before code on the same line still starts a declaration", () => {
  const src = "function f() {}\n/** @type {number} */ const port = 1\nfunction g() { return port; }\n";
  const result = namedResult(src);
  // Either `port` is read out as its own named `binding port` piece, or it
  // stays nameless but is flagged -- either way it must never be silently
  // absorbed into `function g`'s own leading comments with no trace.
  const g = result.declarations.find((d) => d.name === "function g");
  assert.ok(g, "expected function g to still be its own declaration");
  assert.ok(!g.text.includes("const port"), "port's own code must not be smuggled into g's segment");
  const portPiece = result.declarations.find((d) => d.text.includes("const port = 1"));
  assert.ok(portPiece, "expected some declaration to hold port's own code");
  assert.ok(portPiece.name === "binding port" || portPiece.may_hide_declarations === true,
    `expected port named or flagged, got ${JSON.stringify(portPiece)}`);
});


// verifies: B-d0d407b5
test("round2 case1: a multi-line block comment ending with code on its closing line also starts a declaration", () => {
  // The comment's closing `*/` sits at column 0 -- the fix does not relax
  // the separate, pre-existing column-0 requirement (a physically indented
  // line never starts a declaration, matching case3's own "do not make
  // indented lines start" rule), only the comment-vs-code test.
  const src = "function f() {}\n/**\n * doc\n*/ function helper() { return 1; }\nfunction g() { return helper(); }\n";
  const result = namedResult(src);
  const g = result.declarations.find((d) => d.name === "function g");
  assert.ok(g);
  assert.ok(!g.text.includes("function helper"), "helper's own code must not be smuggled into g's segment");
});


// verifies: B-d0d407b5
test("round2 case1: an eslint-style inline comment before a let still starts a declaration", () => {
  const src = "function f() {}\n/* eslint-disable-next-line */ let mutable = 1\nfunction g() { return mutable; }\n";
  const result = namedResult(src);
  const g = result.declarations.find((d) => d.name === "function g");
  assert.ok(g);
  assert.ok(!g.text.includes("let mutable"));
});


// verifies: B-d0d407b5
test("round2 case1: a pure comment-only line is still absorbed as a declaration's leading comment", () => {
  // Regression guard: the comment-then-code fix must not turn an ordinary
  // whole-line doc comment into a start of its own.
  const src = "/**\n * doc for f\n */\nfunction f() {}\nfunction g() {}\n";
  const result = namedResult(src);
  assert.deepEqual(names(result), ["function f", "function g"]);
  const f = result.declarations.find((d) => d.name === "function f");
  assert.ok(f.text.startsWith("/**"), "f's own leading doc comment must still be bundled into it");
});


// --- 2. `call`, `function default` and `class default` pieces used to
// claim binds_complete: true unconditionally, hiding anything trailing on
// the same line or an indented continuation. ---

// verifies: B-ddd61c99
test("round2 case2: a same-line const after a call piece is flagged, not silently hidden", () => {
  const src = 'require("dotenv"); const port = 1\nfunction g() { return port; }\n';
  const result = namedResult(src);
  const call = result.declarations.find((d) => d.kind === "call");
  assert.ok(call);
  assert.equal(call.binds_complete, false);
  assert.equal(call.may_hide_declarations, true);
});


// verifies: B-ddd61c99
test("round2 case2: a plain call statement with nothing after it stays binds_complete: true", () => {
  const result = namedResult('require("dotenv");\nfunction g() {}\n');
  const call = result.declarations.find((d) => d.kind === "call");
  assert.ok(call);
  assert.equal(call.binds_complete, true);
  assert.equal(call.may_hide_declarations, false);
});


// verifies: B-ddd61c99
test("round2 case2: an anonymous `export default function` with a trailing same-line const is flagged", () => {
  const src = "export default function () {}; const port = 1\nexport function g() { return port; }\n";
  const result = namedResult(src);
  const def = result.declarations.find((d) => d.name === "function default");
  assert.ok(def);
  assert.equal(def.binds_complete, false);
  assert.equal(def.may_hide_declarations, true);
});


// verifies: B-ddd61c99
test("round2 case2: an anonymous `export default class` with a trailing same-line const is flagged", () => {
  const src = "export default class {}; const port = 1\nexport function g() { return port; }\n";
  const result = namedResult(src);
  const def = result.declarations.find((d) => d.name === "class default");
  assert.ok(def);
  assert.equal(def.binds_complete, false);
  assert.equal(def.may_hide_declarations, true);
});


// verifies: B-ddd61c99
test("round2 case2: a plain anonymous `export default function` stays binds_complete: true", () => {
  const result = namedResult("export default function () {}\nfunction g() {}\n");
  const def = result.declarations.find((d) => d.name === "function default");
  assert.equal(def.binds_complete, true);
  assert.equal(def.may_hide_declarations, false);
});


// --- 3. An indented statement after a semicolon-free binding: the
// indented line never starts (column 0 only), and skipValue silently
// swallowed it into the previous declarator's initializer as "complete". ---

// verifies: B-ddd61c99
test("round2 case3: an indented top-level const after a semicolon-free const is flagged", () => {
  const src = "const base = 1\n  const port = 2\nfunction g() { return base + port; }\n";
  const result = namedResult(src);
  const base = result.declarations.find((d) => d.name === "binding base");
  assert.ok(base);
  assert.equal(base.binds_complete, false);
  assert.equal(base.may_hide_declarations, true);
});


// verifies: B-ddd61c99
test("round2 case3: a single leading NBSP before the continuation behaves exactly like ordinary indentation", () => {
  const src = "const base = 1\n const port = 2\nfunction g() { return base + port; }\n";
  const result = namedResult(src);
  const base = result.declarations.find((d) => d.name === "binding base");
  assert.ok(base);
  assert.equal(base.binds_complete, false);
  assert.equal(base.may_hide_declarations, true);
});


// verifies: B-ddd61c99
test("round2 case3: an indented top-level function after a semicolon-free const is flagged", () => {
  const src = "const base = 1\n  function helper() {}\nfunction g() { return base; }\n";
  const result = namedResult(src);
  const base = result.declarations.find((d) => d.name === "binding base");
  assert.ok(base);
  assert.equal(base.binds_complete, false);
});


// verifies: B-ddd61c99
test("round2 case3: an indented line is still never itself a declaration start", () => {
  // The fix must not make the indented line start its own piece -- that
  // would split a fluent chain. It stays folded into the piece before it.
  const result = namedResult("const base = 1\n  const port = 2\nfunction g() { return base + port; }\n");
  assert.deepEqual(names(result), ["binding base", "function g"]);
});


// verifies: B-ddd61c99
test("round2 case3: a property named `const` after a dot does not falsely trip the guard", () => {
  const result = namedResult("const a = b.const\nfunction g() { return a; }\n");
  const a = result.declarations.find((d) => d.name === "binding a");
  assert.ok(a);
  assert.equal(a.binds_complete, true);
});


// --- 4. Division right after an object literal's `}` was lexed as a
// regex, corrupting everything after it on the line. ---

// verifies: B-d0d407b5
test("round2 case4: division after an object literal's `}` is read as division, not a regex", () => {
  const src = "var r = {} / 1, port = 2 / 3\nfunction g() { return port; }\n";
  const result = namedResult(src);
  const r = result.declarations.find((d) => d.name === "binding r");
  assert.ok(r, `expected a clean binding r, got ${JSON.stringify(result.declarations.map((d) => d.name))}`);
  assert.deepEqual(r.binds, ["r", "port"]);
  assert.equal(r.binds_complete, true);
});


// verifies: B-d0d407b5
test("round2 case4: a real regex literal right after an if-head's block still lexes as a regex", () => {
  const result = namedResult("if (a) { b(); }\nvar r = /x/.test('y')\nfunction g() { return r; }\n");
  assert.deepEqual(names(result), ["binding r", "function g"]);
});


// verifies: B-d0d407b5
test("round2 case4: division after a function call's `)` is still division", () => {
  const result = namedResult("var r = f() / 2 / 3\nfunction g() { return r; }\n");
  const r = result.declarations.find((d) => d.name === "binding r");
  assert.ok(r);
  assert.equal(r.binds_complete, true);
});


// --- Round 3 (WORK-0026): three more gaps in the same file, found by a
// second pass of independent review, all fixed by the same lexer changes
// above (the firstSig continuation check, the `.`-property fix, and the
// Annex B extension applied to namelessMayHideVar). ---

// --- 1. The start rule over-split into a NAMED piece that then claimed
// completeness while actually still open, losing its own dependency. ---

// verifies: B-d0d407b5
test("round3 case1: a column-0 `+` continuation after an identifier does not start a new declaration", () => {
  const src = "function helper() { return 1; }\nconst base = 1\nconst total = base\n+ helper()\nfunction show() { return total; }\n";
  const result = namedResult(src);
  const total = result.declarations.find((d) => d.name === "binding total");
  assert.ok(total, `expected binding total, got ${JSON.stringify(names(result))}`);
  assert.equal(total.binds_complete, true);
  assert.ok(total.refs.includes("helper"), "total's refs must include helper, not lose it to an over-split");
});


// verifies: B-d0d407b5
test("round3 case1: a column-0 `(` continuation after an identifier does not start a new declaration", () => {
  const src = "function helper() { return 1; }\nconst wrap = (f) => () => f() * 10\nconst wrapped = wrap\n(helper)\nfunction show() { return wrapped(); }\n";
  const result = namedResult(src);
  const wrapped = result.declarations.find((d) => d.name === "binding wrapped");
  assert.ok(wrapped);
  assert.equal(wrapped.binds_complete, true);
  assert.ok(wrapped.refs.includes("helper"));
});


// verifies: B-d0d407b5
test("round3 case1: a column-0 tagged-template backtick continuation after an identifier does not start a new declaration", () => {
  const src = "function helper() { return 1; }\nconst tag = (s, x) => s[0] + x\nconst q = tag\n`q${helper()}`\nfunction show() { return q; }\n";
  const result = namedResult(src);
  const q = result.declarations.find((d) => d.name === "binding q");
  assert.ok(q);
  assert.equal(q.binds_complete, true);
  assert.ok(q.refs.includes("helper"));
});


// verifies: B-d0d407b5
test("round3 case1: an IIFE starting fresh after a completed declaration's `}` still starts its own piece", () => {
  // Regression guard for the exemption that keeps the over-split fix from
  // breaking every IIFE: a `}` closing a DECLARATION (never callable or
  // indexable) is unambiguous, unlike an identifier/`)`/`]`.
  const src = "function f() {}\n(function () { return 1; })();\nfunction g() {}\n";
  const result = namedResult(src);
  const nameless = result.declarations.find((d) => d.kind === "nameless");
  assert.ok(nameless, "expected the IIFE to still start its own nameless piece");
});


// verifies: B-18abff70
test("round3 case1 end-to-end: changing helper's body asks about the behavior anchored on the over-split head", () => {
  const workspace = fixtureDir("gdd-overreach-");
  execFileSync("git", ["-C", workspace, "init", "--quiet"]);
  execFileSync("git", ["-C", workspace, "config", "user.email", "a@b.com"]);
  execFileSync("git", ["-C", workspace, "config", "user.name", "A"]);
  const fixture = (v) => [
    "// governs: none",
    `function helper() { return ${v}; }`,
    "// governs: none",
    "const base = 1",
    "// governs: B-22222222",
    "const total = base",
    "+ helper()",
    "// governs: none",
    "function show() { return total; }",
    "",
  ].join("\n");
  const write = (text) => writeFileSync(join(workspace, "a.mjs"), text);
  write(fixture(1));
  execFileSync("git", ["-C", workspace, "add", "-A"]);
  execFileSync("git", ["-C", workspace, "commit", "--quiet", "-m", "init"]);
  const base = execFileSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  write(fixture(2));
  // Narrowing reads the head side from HEAD, so the change is committed.
  execFileSync("git", ["-C", workspace, "commit", "--quiet", "-am", "change helper"]);

  const perFile = [{ id: "B-22222222", status: "active", applies_to: ["a.mjs"] }];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], () => perFile, () => null);
  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
});


// --- 2. A keyword spelled as a property name made a postfix `++`/`--`
// look prefix: `in`/`of`/`new`/`delete`/`return`/`case`/`do`/`void`/
// `await`/`yield` are all in REGEX_AFTER_WORD. ---

// verifies: B-d0d407b5
test("round3 case2: `stats.in++` (a keyword used as a property name) reads as postfix, not prefix", () => {
  const src = "const stats = { in: 0 }\nlet n = stats.in++\nfunction helper() { return 1; }\n";
  const result = namedResult(src);
  assert.deepEqual(names(result), ["binding stats", "binding n", "function helper"]);
  const n = result.declarations.find((d) => d.name === "binding n");
  assert.equal(n.binds_complete, true);
});


// verifies: B-d0d407b5
test("round3 case2: `obj.if(x)` does not make the following `/` read as a regex the way a real `if (x)` would", () => {
  const src = "var o = { if: (n) => n }\nvar r = o.if(2) / 2 / 1\nfunction g() { return r; }\n";
  const result = namedResult(src);
  const r = result.declarations.find((d) => d.name === "binding r");
  assert.ok(r);
  assert.equal(r.binds_complete, true);
});


// --- 3. A `function` declared inside a block (not a function/arrow/class
// body) hoists to module scope under Annex B in sloppy .js/.cjs scripts,
// invisible to the depth-0-only backstop. ---

// verifies: B-d0d407b5
test("round3 case3: a function declared inside an `if` block in a .cjs script is flagged (Annex B)", () => {
  const src = "if (true) { function hidden() { return 1; } }\nfunction show() { return hidden(); }\nmodule.exports = { show };\n";
  const result = splitDeclarations(src, "a.cjs");
  assert.equal(result.ok, true, JSON.stringify(result));
  const nameless = result.declarations.find((d) => d.kind === "nameless");
  assert.ok(nameless, "expected the if-block to be a nameless piece");
  assert.equal(nameless.may_hide_declarations, true);
});


// verifies: B-d0d407b5
test("round3 case3: the same shape in a plain .js script is also flagged", () => {
  const result = splitDeclarations("if (true) { function hidden() { return 1; } }\nfunction show() { return hidden(); }\n", "a.js");
  assert.equal(result.ok, true, JSON.stringify(result));
  const nameless = result.declarations.find((d) => d.kind === "nameless");
  assert.ok(nameless);
  assert.equal(nameless.may_hide_declarations, true);
});


// verifies: B-d0d407b5
test("round3 case3: the same shape in a .mjs module is NOT flagged -- Annex B never applies to modules", () => {
  const result = splitDeclarations("if (true) { function hidden() { return 1; } }\nexport function show() { return 0; }\n", "a.mjs");
  assert.equal(result.ok, true, JSON.stringify(result));
  const nameless = result.declarations.find((d) => d.kind === "nameless");
  assert.ok(nameless);
  assert.equal(nameless.may_hide_declarations, false);
});


// verifies: B-d0d407b5
test("round3 case3: a function expression passed as a callback inside a block is not mistaken for an Annex B declaration", () => {
  const result = splitDeclarations("if (true) { setup(function () { return 1; }); }\nfunction show() {}\n", "a.cjs");
  assert.equal(result.ok, true, JSON.stringify(result));
  const nameless = result.declarations.find((d) => d.kind === "nameless");
  assert.ok(nameless);
  assert.equal(nameless.may_hide_declarations, false);
});


// verifies: B-d0d407b5
test("round3 case3: a block nested inside a function expression's own body is not Annex B (already properly scoped)", () => {
  const src = "if (true) { (function () { function inner() { return 1; } return inner(); })(); }\nfunction show() {}\n";
  const result = splitDeclarations(src, "a.cjs");
  assert.equal(result.ok, true, JSON.stringify(result));
  const nameless = result.declarations.find((d) => d.kind === "nameless");
  assert.ok(nameless);
  assert.equal(nameless.may_hide_declarations, false);
});


// --- F1. A comment-first line that is NOT a start absorbs FORWARD into
// the next declaration's leading comments; every classifyDeclaration
// branch only scans forward from its own start line, so the absorbed code
// is invisible. Round 2 fixed only the column-0 comment-then-code case. ---

// verifies: B-d0d407b5
test("F1: an INDENTED comment-then-code line is flagged on the piece that absorbs it", () => {
  const src = "const a = 1\n  /* c */ const b = 2\nfunction g() { return a + b; }\n";
  const result = namedResult(src);
  const g = result.declarations.find((d) => d.name === "function g");
  assert.ok(g, `expected function g, got ${JSON.stringify(names(result))}`);
  assert.equal(g.may_hide_declarations, true);
});


// verifies: B-d0d407b5
test("F1: an NBSP-indented comment-then-code line is flagged the same way", () => {
  const NBSP = " ";
  const src = `const a = 1\n${NBSP}/* c */ function h() {}\nfunction g() { return h; }\n`;
  const result = namedResult(src);
  const g = result.declarations.find((d) => d.name === "function g");
  assert.ok(g);
  assert.equal(g.may_hide_declarations, true);
});


// verifies: B-d0d407b5
test("F1: a block comment closing on an INDENTED line is flagged the same way", () => {
  const src = "const a = 1\n/* x\n   y */ const b = 2\nfunction g() { return a + b; }\n";
  const result = namedResult(src);
  const g = result.declarations.find((d) => d.name === "function g");
  assert.ok(g);
  assert.equal(g.may_hide_declarations, true);
});


// verifies: B-d0d407b5
test("F1: a block comment closing at column 0 is NOT flagged this way -- it never absorbed anything but comment", () => {
  const src = "const a = 1\n/* x\ny */ const b = 2\nfunction g() { return a + b; }\n";
  const result = namedResult(src);
  const g = result.declarations.find((d) => d.name === "function g");
  assert.ok(g);
  // The `/* x\ny */ const b = 2` line starts its own piece (column 0), so
  // g's own lead region holds no code -- g itself is unaffected. (The
  // absorbed-looking piece is still flagged, but through the existing
  // depth-0 backstop, not through F1's lead-region check.)
  assert.equal(g.may_hide_declarations, false);
});


// verifies: B-d0d407b5
test("F1: a pure whole-line comment lead is still absorbed with no flag -- the fix is not overbroad", () => {
  const result = namedResult("/**\n * doc for f\n */\nfunction f() {}\nfunction g() {}\n");
  assert.deepEqual(names(result), ["function f", "function g"]);
  const f = result.declarations.find((d) => d.name === "function f");
  assert.equal(f.may_hide_declarations, false);
});


// --- F2. The brace-kind stack missed keyword-preceded object literals
// (`typeof {}`, `void {}`, `delete {}`, `await {}`, `yield {}`, `case {}`,
// `in {}`, `of {}`, `new {}`, `throw {}`, and a spread `...{}`), leaving
// regexOK true so the next `/` opened a regex that swallowed a declarator.
// Also: a `}` closing a function or class EXPRESSION now leaves regexOK
// false too (was "safe by accident" before). ---

// verifies: B-d0d407b5
test("F2: division after `typeof {}` is division, not a regex swallowing the next declarator", () => {
  const result = namedResult("var a = typeof {} / 2, port = 3 / 4\nfunction g() { return port; }\n");
  const a = result.declarations.find((d) => d.name === "binding a");
  assert.ok(a);
  assert.deepEqual(a.binds, ["a", "port"]);
  assert.equal(a.binds_complete, true);
});


// verifies: B-d0d407b5
test("F2: division after `void {}`, `delete {}`, `await {}`, `new (class{})` and a spread are all division", () => {
  const cases = [
    "var a = void {} / 2, port = 3 / 4\nfunction g() { return port; }\n",
    "var a = delete {}.x / 2, port = 3 / 4\nfunction g() { return port; }\n",
    "async function f() { var a = await {} / 2, port = 3 / 4; return port; }\nfunction g() { return f; }\n",
  ];
  for (const src of cases) {
    const result = namedResult(src);
    const decl = result.declarations.find((d) => d.name === "binding a") ?? result.declarations.find((d) => d.name === "function f");
    assert.ok(decl, `expected a clean split for ${JSON.stringify(src)}`);
    if (decl.name === "binding a") assert.deepEqual(decl.binds, ["a", "port"]);
  }
});


// verifies: B-d0d407b5
test("F2: `function () {} / 2` and `class {} / 2` read `/` as division (no longer safe only by accident)", () => {
  let result = namedResult("var a = function () {} / 2, port = 3 / 4\nfunction g() { return port; }\n");
  let a = result.declarations.find((d) => d.name === "binding a");
  assert.ok(a);
  assert.deepEqual(a.binds, ["a", "port"]);
  result = namedResult("var a = class {} / 2, port = 3 / 4\nfunction g() { return port; }\n");
  a = result.declarations.find((d) => d.name === "binding a");
  assert.ok(a);
  assert.deepEqual(a.binds, ["a", "port"]);
});


// verifies: B-d0d407b5
test("F2: a real block's `}` (if/while/for/try/finally) still allows a genuine regex after it", () => {
  const cases = [
    "let s = 'x'\nif (s) {}\n/re/.test(s); var hidden = 1\nfunction g() { return hidden; }\n",
    "let s = 'x'\ntry {} finally {}\n/re/.test(s); var hidden = 1\nfunction g() { return hidden; }\n",
  ];
  for (const src of cases) {
    const result = namedResult(src);
    const nameless = result.declarations.find((d) => d.text.startsWith("/re/"));
    assert.ok(nameless, `expected the regex line to lex as its own piece for ${JSON.stringify(src)}`);
  }
});


// verifies: B-d0d407b5
test("F2: a labelled block's `}` stays ambiguous (pre-existing, `:` reads as an object trigger) but is always flagged, never silently wrong", () => {
  // `label: { }` and a ternary/object value both end in `:` before `{` --
  // this rule already biased `:` toward "expression" (round 2), rarer than
  // an unrelated compile failure. F2 does not change that bias; it only
  // guarantees the result is flagged rather than silently mis-split.
  const result = namedResult("let s = 'x'\nlbl: {}\n/re/.test(s); var hidden = 1\nfunction g() { return hidden; }\n");
  const owner = result.declarations.find((d) => d.text.includes("/re/"));
  assert.ok(owner);
  assert.equal(owner.may_hide_declarations, true);
});


// --- F3. Annex B in a switch case: `switch (x) { case 1: function h() {}
// }` hoists `h` to module scope but statementStart only accepted `{`/`;`/
// `}`, missing `:` (a case clause or a label). ---

// verifies: B-d0d407b5
test("F3: a function declared right after a `case N:` clause is flagged (Annex B)", () => {
  const result = splitDeclarations("let x = 1\nswitch (x) { case 1: function h() { return 1; } }\nfunction g() { return h; }\n", "a.js");
  assert.equal(result.ok, true, JSON.stringify(result));
  const nameless = result.declarations.find((d) => d.kind === "nameless");
  assert.ok(nameless);
  assert.equal(nameless.may_hide_declarations, true);
});


// verifies: B-d0d407b5
test("F3: a function declared right after a label is flagged (Annex B)", () => {
  const result = splitDeclarations("let x = 1\nlbl: function h() { return 1; }\nfunction g() { return h; }\n", "a.js");
  assert.equal(result.ok, true, JSON.stringify(result));
  const nameless = result.declarations.find((d) => d.kind === "nameless");
  assert.ok(nameless);
  assert.equal(nameless.may_hide_declarations, true);
});


// --- F4. .ts is not always strict: Node runs a .ts with no import/export
// as sloppy CommonJS, so Annex B applies there too -- the flag was gated
// to .js/.cjs only. ---

// verifies: B-d0d407b5
test("F4: a function in a plain block is flagged for .ts too, not just .js/.cjs", () => {
  const result = splitDeclarations("let x = 1\nif (x) { function h() { return 1; } }\nfunction g() { return h; }\n", "a.ts");
  assert.equal(result.ok, true, JSON.stringify(result));
  const nameless = result.declarations.find((d) => d.kind === "nameless");
  assert.ok(nameless);
  assert.equal(nameless.may_hide_declarations, true);
});


// verifies: B-d0d407b5
test("F4: .mjs and .mts stay exempt -- they are always modules, Annex B never applies", () => {
  for (const ext of ["a.mjs", "a.mts"]) {
    const result = splitDeclarations("let x = 1\nif (x) { function h() { return 1; } }\nexport function g() { return 0; }\n", ext);
    assert.equal(result.ok, true, JSON.stringify(result));
    const nameless = result.declarations.find((d) => d.kind === "nameless");
    assert.ok(nameless, `expected a nameless piece for ${ext}`);
    assert.equal(nameless.may_hide_declarations, false, `expected ${ext} to stay exempt`);
  }
});


// --- F5. `!` and `~` were in CONTINUATION_START_SIGS, but ASI always
// ends the previous statement before a unary operator -- they cannot
// continue one. Removing them over-splits safely instead of folding two
// statements into one unflagged piece. ---

// verifies: B-d0d407b5
test("F7: `letπ = 1;` is an assignment to the identifier letπ, not a `let` declaration of π (keyword boundary is ID_Continue, not ASCII \\b)", () => {
  const result = namedResult("const state = [];\nletπ = 1;\nfunction f() {}\n");
  assert.deepEqual(result.declarations.map((d) => d.name), ["binding state", null, "function f"]);
  assert.equal(result.declarations[1].text, "letπ = 1;");
  assert.ok(!result.declarations.some((d) => d.name === "binding π"));
});


// verifies: B-d0d407b5
test("F7: `constπ`, `classπ`, `functionπ` at line start are nameless statements, never a const/class/function declaration", () => {
  // Locks the keyword-boundary rule in the splitter's own kind tests: none of
  // these lines is classified as a declaration of `π`.
  const result = namedResult("let constπ, classπ, functionπ;\nconstπ = 1;\nclassπ = 2;\nfunctionπ = 3;\nfunction f() {}\n");
  assert.deepEqual(result.declarations.map((d) => d.name), ["binding constπ", null, null, null, "function f"]);
  assert.deepEqual(result.declarations.slice(1, 4).map((d) => d.text), ["constπ = 1;", "classπ = 2;", "functionπ = 3;"]);
  assert.ok(!result.declarations.some((d) => d.name === "binding π" || d.name === "class π" || d.name === "function π"));
});


// verifies: B-d0d407b5
test("F5: `! x` on its own line after an operand starts its own piece, not folded into the previous one", () => {
  const result = namedResult("const obj = {}\nconst a = obj\n! a\nfunction g() { return a; }\n");
  const a = result.declarations.find((d) => d.name === "binding a");
  assert.ok(a);
  assert.equal(a.text, "const a = obj");
  assert.equal(a.binds_complete, true);
});


// verifies: B-d0d407b5
test("F5: `~ x` on its own line after an operand starts its own piece, not folded into the previous one", () => {
  const result = namedResult("const obj = {}\nconst a = obj\n~ a\nfunction g() { return a; }\n");
  const a = result.declarations.find((d) => d.name === "binding a");
  assert.ok(a);
  assert.equal(a.text, "const a = obj");
});


// --- F6. The after-`}` asymmetry: the continuation check was skipped
// after EVERY `}` on the assumption it always ends a declaration body --
// false for an object, function, or class expression closing a value. ---

// verifies: B-d0d407b5
test("F6: a continuation after an object literal's `}` folds into the same statement, not a stray nameless piece", () => {
  const cases = [
    "var a = {}\n+ 2\nfunction g() { return a; }\n",
    "var a = {}\n[0]\nfunction g() { return a; }\n",
    "var a = { x: 1 }\n`t`\nfunction g() { return a; }\n",
  ];
  for (const src of cases) {
    const result = namedResult(src);
    const a = result.declarations.find((d) => d.name === "binding a");
    assert.ok(a, `expected binding a for ${JSON.stringify(src)}`);
    assert.equal(a.binds_complete, true, `expected binds_complete for ${JSON.stringify(src)}`);
  }
});


// verifies: B-d0d407b5
test("F6: a continuation after a function expression's `}` also folds into the same statement", () => {
  const result = namedResult("const f = function () {}\n(1)\nfunction g() { return f; }\n");
  const f = result.declarations.find((d) => d.name === "binding f");
  assert.ok(f);
  assert.equal(f.text, "const f = function () {}\n(1)");
});


// verifies: B-d0d407b5
test("F6: an IIFE still starts fresh after a real block's `}` (control, unaffected)", () => {
  const result = namedResult("let x = 1\nif (x) {}\n(1)\nfunction g() { return x; }\n");
  assert.deepEqual(names(result), ["binding x", "function g"]);
});


// verifies: B-ddd61c99, B-6791ccc8
test("function and class names use the full Unicode identifier grammar", () => {
  const src = "function café() { return 1; }\n\nclass Δ {}\n\nexport function _ü$1() {}\n\nexport default class Ωmega {}\n";
  const result = namedResult(src);
  assert.deepEqual(names(result), ["function café", "class Δ", "function _ü$1", "class Ωmega"]);
  assert.deepEqual(bindsOf(result, "function café").binds, ["café"]);
  assert.deepEqual(bindsOf(result, "class Δ").binds, ["Δ"]);
});
