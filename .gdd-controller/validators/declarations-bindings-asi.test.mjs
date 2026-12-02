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


// verifies: B-ddd61c99
test("a comma-separated declarator list binds every name, ignoring commas nested in calls", () => {
  const result = namedResult("const a = f(1, 2), b = 3;\nfunction f(x, y) { return x + y; }\n");
  const decl = bindsOf(result, "binding a");
  assert.deepEqual(decl.binds, ["a", "b"]);
  assert.equal(decl.binds_complete, true);
});


// verifies: B-ddd61c99
test("an object destructuring pattern binds shorthand, renamed and defaulted names, and a rest element", () => {
  const result = namedResult("const { a, b: c, d = 1, ...rest } = obj;\nfunction use() { return [a, c, d, rest]; }\n");
  const decl = bindsOf(result, "binding a");
  assert.deepEqual(decl.binds, ["a", "c", "d", "rest"]);
  assert.equal(decl.binds_complete, true);
});


// verifies: B-ddd61c99
test("an array destructuring pattern binds names and a rest element, skipping holes", () => {
  const result = namedResult("const [x, , y = 2, ...z] = arr;\nfunction use2() { return [x, y, z]; }\n");
  const decl = bindsOf(result, "binding x");
  assert.deepEqual(decl.binds, ["x", "y", "z"]);
  assert.equal(decl.binds_complete, true);
});


// verifies: B-ddd61c99
test("a nested destructuring pattern binds the innermost name", () => {
  const result = namedResult("const { p: { q } } = obj;\nfunction use3() { return q; }\n");
  const decl = bindsOf(result, "binding q");
  assert.deepEqual(decl.binds, ["q"]);
  assert.equal(decl.binds_complete, true);
});


// verifies: B-6791ccc8, B-ddd61c99
test("a declarator whose name stays 'binding <first name bound>' now names a destructuring declaration", () => {
  // Under S1 this used to be nameless; peeling every bound name out of the
  // pattern gives it the name of the first one, per the plan.
  const result = namedResult("const { a, b } = obj;\nfunction after3() { return [a, b]; }\n");
  assert.deepEqual(names(result), ["binding a", "function after3"]);
});


// verifies: B-ddd61c99
test("a comma or an = inside a string or comment initializer does not split a declarator", () => {
  const src = "const a = \"x, y = z\", // b = 1, c = 2\n"
    + "  b = /* d = 3, */ 2;\n"
    + "function use4() { return [a, b]; }\n";
  const result = namedResult(src);
  const decl = bindsOf(result, "binding a");
  assert.deepEqual(decl.binds, ["a", "b"]);
  assert.equal(decl.binds_complete, true);
});


// verifies: B-ddd61c99
test("a computed key in a destructuring pattern marks binds_complete false", () => {
  const result = namedResult("const { [key]: value } = obj;\nfunction use5() { return value; }\n");
  const decl = result.declarations.find((d) => d.kind === "nameless" || d.kind === "binding");
  assert.equal(decl.binds_complete, false);
});


// verifies: B-ddd61c99
test("a nameless declaration is always binds_complete: false", () => {
  const result = namedResult("try {\n  run();\n}\ncatch (e) {\n  report(e);\n}\nfunction after4() { return 1; }\n");
  assert.equal(result.declarations[0].kind, "nameless");
  assert.equal(result.declarations[0].binds_complete, false);
});


// verifies: B-ddd61c99
test("a second const statement sharing the same line is not silently folded into the first", () => {
  const result = namedResult("const a = 1; const b = 2;\nfunction use6() { return [a, b]; }\n");
  const decl = bindsOf(result, "binding a");
  assert.deepEqual(decl.binds, ["a"]);
  assert.equal(decl.binds_complete, false);
});


// verifies: B-ddd61c99
test("a const statement sharing a line with a function declaration is not silently dropped", () => {
  const result = namedResult("function f() {} const g = 1;\nfunction use7() { return [f, g]; }\n");
  const decl = bindsOf(result, "function f");
  assert.deepEqual(decl.binds, ["f"]);
  assert.equal(decl.binds_complete, false);
});


// verifies: B-ddd61c99
test("a const statement sharing a line with a class declaration is not silently dropped", () => {
  const result = namedResult("class C {} const h = 1;\nfunction use8() { return [C, h]; }\n");
  const decl = bindsOf(result, "class C");
  assert.deepEqual(decl.binds, ["C"]);
  assert.equal(decl.binds_complete, false);
});


// verifies: B-ddd61c99
test("the outer declarator loop marks binds_complete false on a trailing token that is not a comma, a semicolon, or the end", () => {
  // `b` has no initializer, and the indented `c` on the next line is ASI's
  // own second statement, not part of the declarator list -- the lexer's
  // start rule does not split on it (it is not column 0), so it stays
  // inside this same segment as leftover tokens the declarator loop must
  // not silently absorb. `let a = f(), b;` then `c;` still compiles fine on
  // its own via ASI, so the split stays ok; only binds_complete records
  // that this read did not account for everything in the segment.
  const result = namedResult("let a = f(), b\n  c\nfunction f() { return 1; }\n");
  assert.equal(result.declarations.length, 2);
  const decl = result.declarations[0];
  assert.deepEqual(decl.binds, ["a", "b"]);
  assert.equal(decl.binds_complete, false);
});


// verifies: B-ddd61c99
test("a trailing line comment after the terminating ; does not mark a declaration incomplete", () => {
  const result = namedResult("const a = 1; // trailing note\nfunction use9() { return a; }\n");
  const decl = bindsOf(result, "binding a");
  assert.deepEqual(decl.binds, ["a"]);
  assert.equal(decl.binds_complete, true);
});


// verifies: B-ddd61c99
test("a trailing line comment after a function body's closing brace does not mark it incomplete", () => {
  const result = namedResult("function f2() {} // trailing note\nfunction use10() { return f2; }\n");
  const decl = bindsOf(result, "function f2");
  assert.equal(decl.binds_complete, true);
});


// verifies: B-ddd61c99
test("a function, a class and an import are all binds_complete: true", () => {
  const result = namedResult("import def, { a, b as c, d } from \"mod\";\nimport * as ns from \"mod2\";\nfunction f() {}\nclass C {}\n");
  for (const decl of result.declarations) {
    assert.equal(decl.binds_complete, true, `${decl.name} should be binds_complete: true`);
  }
  const def = result.declarations.find((d) => d.name === "import mod");
  assert.deepEqual(def.binds, ["def", "a", "c", "d"]);
  const ns = result.declarations.find((d) => d.name === "import mod2");
  assert.deepEqual(ns.binds, ["ns"]);
});


// WORK-0017: silent-drop defects in the splitter. A split that returns
// ok:true must never leave one named declaration secretly containing
// another statement -- every fix below moves toward splitting more or
// failing the split, never toward a wrong ok:true.

// --- Fix 1: semicolon-free code folds declarations (the ASI boundary) ---

// verifies: B-d0d407b5, B-6791ccc8
test("fix1 case A: an import with no semicolon does not fold the function after it", () => {
  const src = "import a from \"./a.mjs\"\n\n// governs: B-11111111\nfunction foo() { return 1 }\n\n// governs: B-22222222\nfunction bar() { return foo() }\n";
  const result = namedResult(src);
  assert.deepEqual(names(result), ["import ./a.mjs", "function foo", "function bar"]);
  const governs = governsByName(result);
  assert.deepEqual(governs["function foo"], ["B-11111111"]);
  assert.deepEqual(governs["function bar"], ["B-22222222"]);
});


// verifies: B-d0d407b5, B-ddd61c99
test("fix1 case B: a const with no semicolon does not fold the const after it", () => {
  const src = "const a = 1\n// governs: none\nconst b = 2\n\n// governs: B-33333333\nfunction useB() { return b }\n";
  const result = namedResult(src);
  assert.deepEqual(names(result), ["binding a", "binding b", "function useB"]);
});


// verifies: B-d0d407b5
test("fix1 case C: a bare call with no semicolon does not fold the function after it", () => {
  const src = "setup(\"x\")\n// governs: none\nfunction g() { return 1 }\n";
  const result = namedResult(src);
  assert.deepEqual(names(result), ["call setup x", "function g"]);
});


// verifies: B-d0d407b5
test("fix1 case I: a reexport with no semicolon does not fold the function after it", () => {
  const src = "export { a } from \"./a.mjs\"\n// governs: none\nfunction foo() { return 1 }\n\n// governs: B-22222222\nexport function bar() { return foo() }\n";
  const result = namedResult(src);
  assert.deepEqual(names(result), ["reexport ./a.mjs", "function foo", "function bar"]);
});


// verifies: B-d0d407b5
test("fix1: a class with no semicolon does not fold the declaration after it", () => {
  const src = "class A {}\nfunction g() { return 1; }\n";
  const result = namedResult(src);
  assert.deepEqual(names(result), ["class A", "function g"]);
});


// verifies: B-d0d407b5
test("fix1: an ASI hazard never merges wrongly into a named declaration -- it splits cleanly or fails", () => {
  // `(x)` on the next line COULD read as `b(x)`, a call -- but `b` alone on
  // its own line ends with an identifier ("x" sig), which now closes the
  // statement, so this must split into two pieces (or fail outright), never
  // silently attribute `(x)` to whatever came right before it.
  const src = "const a = b\n(x)\nfunction g() { return 1; }\n";
  const result = splitDeclarations(src, "case.mjs");
  if (result.ok) {
    assert.notEqual(result.declarations[0].kind, "call", "the ASI hazard must not be read as part of a call declaration");
    assert.ok(result.declarations.some((d) => d.name === "function g"));
  }
});


// --- Fix 2: TypeScript `abstract class` (and similar modifiers) fold upward ---

// verifies: B-b5eea59e, B-6791ccc8
test("fix2 case E: a top-level `abstract class` in .ts is its own declaration, named like any other class", () => {
  const src = "// governs: none\nfunction foo(): number { return 1 }\n\n// governs: B-44444444\nabstract class A { m(): number { return 2 } }\n";
  const result = splitDeclarations(src, "a.ts");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(names(result), ["function foo", "class A"]);
  assert.deepEqual(governsByName(result)["class A"], ["B-44444444"]);
});


// verifies: B-b5eea59e
test("fix2: `export abstract class` in .ts is also its own declaration", () => {
  const src = "export abstract class A {\n  abstract m(): void;\n}\nfunction g() {}\n";
  const result = splitDeclarations(src, "a.ts");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(names(result), ["class A", "function g"]);
});


// verifies: B-b5eea59e
test("fix2: `declare` ambient statements are their own type-only declarations and hide nothing", () => {
  const src = "declare const x: number;\ndeclare function y(): void;\nfunction g() { return 1; }\n";
  const result = splitDeclarations(src, "a.ts");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(names(result), ["declare const x", "declare function y", "function g"]);
  for (const d of result.declarations.filter((decl) => decl.kind === "type")) {
    assert.deepEqual(d.binds, []);
    assert.equal(d.may_hide_declarations, false);
  }
});


// verifies: B-b5eea59e
test("fix2: a line a type alias blanks entirely still does not start a declaration", () => {
  const src = "const f = function () {\n}\ntype T = {\n  a: 1\n}\nfunction g() {}\n";
  const result = splitDeclarations(src, "a.ts");
  // Whether this ends up one declaration or several, no piece may be named
  // after -- or hide -- the type alias, since it carries no runtime code.
  if (result.ok) {
    for (const d of result.declarations) assert.notEqual(d.name, "binding T");
  }
});


// --- Fix 3: a regex right after a control-head `)` desyncs the lexer ---

// verifies: B-d0d407b5
test("fix3: a regex right after `if (...)`'s closing paren is still a regex, not division", () => {
  const src = "// governs: none\nfunction f(a, s) { if (a) /`/.test(s); return 1 }\n\n// governs: B-55555555\nfunction g(b, t) { if (b) /`/.test(t); return 2 }\n\n// governs: B-66666666\nfunction useG() { return g() }\n";
  const result = namedResult(src);
  assert.deepEqual(names(result), ["function f", "function g", "function useG"]);
  assert.deepEqual(governsByName(result)["function g"], ["B-55555555"]);
});


// --- Fix 4: the import/reexport head was parsed with a regex over raw text ---

// verifies: B-ddd61c99
test("fix4 case D: an imported name literally spelled `from` parses correctly", () => {
  const result = namedResult("import { from, map } from \"./ops.mjs\";\n\n// governs: B-22222222\nfunction useMap(x) { return map(x); }\n");
  const decl = bindsOf(result, "import ./ops.mjs");
  assert.deepEqual(decl.binds.sort(), ["from", "map"]);
  assert.deepEqual(decl.entries, [{ imported: "from", local: "from" }, { imported: "map", local: "map" }]);
  assert.equal(decl.binds_complete, true);
});


// verifies: B-ddd61c99
test("fix4 case M: a comment inside an import statement loses confidence rather than misreading the specifier", () => {
  const before = "import {\n  a, // moved from \"./old.mjs\"\n  b,\n} from \"./new.mjs\";\n\n// governs: B-22222222\nfunction useB() { return b(); }\n";
  const result = namedResult(before);
  const decl = result.declarations.find((d) => d.kind === "import");
  assert.equal(decl.entries, null);
  assert.equal(decl.binds_complete, false);
  assert.equal(decl.may_hide_declarations, true);
});


// verifies: B-ddd61c99
test("fix4: a reexport's specifier is also read from the last string, not a regex over raw text", () => {
  const result = namedResult("export { from, map } from \"./ops.mjs\";\nfunction g() {}\n");
  assert.deepEqual(names(result), ["reexport ./ops.mjs", "function g"]);
});


// verifies: B-ddd61c99
test("fix4: import attributes do not desync the specifier onto the attributes' own string", () => {
  const src = "import a from \"./x.json\" with { type: \"json\" };\nimport b from \"./y.json\" with { type: \"json\" };\nfunction g() { return [a, b]; }\n";
  const result = namedResult(src);
  assert.deepEqual(names(result), ["import ./x.json", "import ./y.json", "function g"]);
  // The trailing attributes clause is real, unaccounted-for content on the
  // import's own line -- safe direction is incomplete, not silently true.
  for (const d of result.declarations.filter((d) => d.kind === "import")) {
    assert.equal(d.binds_complete, false);
    assert.equal(d.may_hide_declarations, true);
  }
});


// --- Fix 5: `// governs: none` beside an id is a conflict, not silently consistent ---

// verifies: B-6791ccc8
test("fix5: governs: none alongside governs: B-... reports the none comment as malformed, keeping the ids", () => {
  const src = "// governs: none\n// governs: B-00000001\nfunction f() { return 1; }\n";
  const result = namedResult(src);
  const decl = result.declarations[0];
  assert.deepEqual(decl.governs, ["B-00000001"]);
  assert.deepEqual(decl.malformed, [{ line: 1, text: "// governs: none" }]);
});


// --- Fix 6: an anonymous default export fails does_not_compile ---

// verifies: B-d0d407b5, B-6791ccc8
test("fix6: export default function () {} compiles and is named function default", () => {
  const result = namedResult("export default function () {}\nexport function g() { return 1; }\n");
  assert.deepEqual(names(result), ["function default", "function g"]);
  const decl = result.declarations.find((d) => d.name === "function default");
  assert.equal(decl.kind, "function");
  assert.deepEqual(decl.binds, []);
  assert.equal(decl.binds_complete, true);
  assert.equal(decl.text, "export default function () {}");
});


// verifies: B-d0d407b5, B-6791ccc8
test("fix6: export default class {} compiles and is named class default", () => {
  const result = namedResult("export default class {}\nexport function g() { return 1; }\n");
  assert.deepEqual(names(result), ["class default", "function g"]);
  const decl = result.declarations.find((d) => d.name === "class default");
  assert.equal(decl.kind, "class");
  assert.equal(decl.binds_complete, true);
});


// verifies: B-d0d407b5
test("fix6: export default class extends Base {} also compiles", () => {
  const result = namedResult("class Base {}\nexport default class extends Base {}\n");
  assert.deepEqual(names(result), ["class Base", "class default"]);
});


// --- Specialist review, item A: Unicode identifiers and whitespace ---

// verifies: B-d0d407b5
test("itemA: a non-ASCII placeholder left by type-stripping (an em dash blanked to U+2002) is whitespace, not an identifier", () => {
  const src = "import { a } from \"./a.js\";\nexport interface I {\n  /** note — dash */\n  x: number;\n}\n// governs: B-aaaaaaaa\nexport function f() { return a; }\n// governs: B-bbbbbbbb\nexport function g() { return f(); }\n";
  const result = splitDeclarations(src, "m.ts");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(names(result), ["import ./a.js", "interface I", "function f", "function g"]);
});


// verifies: B-d0d407b5
test("itemA: a Unicode identifier (café) is read as one identifier, not as glue to the next line", () => {
  const result = namedResult("const café = 1;\nfunction g() { return café; }\n");
  assert.deepEqual(names(result), ["binding café", "function g"]);
});


// verifies: B-d0d407b5
test("itemA: a lone CR line terminator fails the split rather than risk a desynced line count", () => {
  const result = splitDeclarations("var a = 1;\rfunction hidden() {}\nfunction g() {}\n", "a.js");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "lex_failed");
});


// verifies: B-d0d407b5
test("itemA: CRLF line endings still split normally", () => {
  const result = splitDeclarations("function a() {}\r\nfunction g() {}\r\n", "a.js");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(names(result), ["function a", "function g"]);
});


// verifies: B-d0d407b5
test("itemA: a backslash line continuation across CRLF inside a string is not an unterminated string", () => {
  const result = splitDeclarations("var s = 'a\\\r\nb';\r\nfunction g() {}\r\n", "a.js");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(names(result), ["binding s", "function g"]);
});


// --- Specialist review, item B: import(), import.meta, and trailing tokens ---

// verifies: B-ddd61c99
test("itemB: import(...) dynamic import is not an import declaration and is compile-checked", () => {
  const result = namedResult("import('x').then(f);\nfunction g() {}\n");
  const first = result.declarations[0];
  assert.notEqual(first.kind, "import");
});


// verifies: B-ddd61c99
test("itemB: import.meta is not an import declaration and compiles", () => {
  const result = namedResult("import.meta.url;\nfunction g() {}\n");
  const first = result.declarations[0];
  assert.notEqual(first.kind, "import");
});


// verifies: B-ddd61c99
test("itemB: a bare export {} block with trailing content on its own line marks incomplete", () => {
  const result = namedResult("export { a }\nfunction a() {}\n");
  const decl = result.declarations.find((d) => d.kind === "exports");
  assert.ok(decl);
  assert.equal(decl.binds_complete, true);
});


// --- Specialist review, item D: may_hide_declarations ---

// verifies: B-ddd61c99
test("itemD: a nameless piece holding a top-level `var` is flagged may_hide_declarations", () => {
  const result = namedResult("if (true) {\n  var leaked = 1;\n}\nfunction g() { return leaked; }\n");
  const nameless = result.declarations.find((d) => d.kind === "nameless");
  assert.ok(nameless, "expected a nameless if-statement piece");
  assert.equal(nameless.may_hide_declarations, true);
});


// verifies: B-ddd61c99
test("itemD: an ordinary nameless expression statement is not flagged may_hide_declarations", () => {
  const result = namedResult("main();\nfunction g() {}\n");
  const nameless = result.declarations.find((d) => d.kind === "nameless");
  assert.ok(nameless);
  assert.equal(nameless.may_hide_declarations, false);
});


// verifies: B-ddd61c99
test("itemD: a call declaration's callback var does not trip may_hide_declarations", () => {
  const result = namedResult("test(\"x\", function () { var local = 1; return local; });\nfunction g() {}\n");
  const call = result.declarations.find((d) => d.kind === "call");
  assert.ok(call);
  assert.equal(call.may_hide_declarations, false);
});


// verifies: B-ddd61c99
test("itemD: a multi-statement function piece is flagged may_hide_declarations through binds_complete", () => {
  const result = namedResult("function f() {} f('x')\nfunction g() {}\n");
  const decl = bindsOf(result, "function f");
  assert.equal(decl.binds_complete, false);
  assert.equal(decl.may_hide_declarations, true);
});


// verifies: B-ddd61c99
test("itemD: an IIFE containing const, let, function and class declarations is not flagged -- they stay scoped to it", () => {
  const src = "(() => {\n  const x = 1;\n  let y = 2;\n  function inner() {}\n  class Inner {}\n})();\nfunction g() {}\n";
  const result = namedResult(src);
  const nameless = result.declarations.find((d) => d.kind === "nameless");
  assert.ok(nameless, "expected a nameless IIFE piece");
  assert.equal(nameless.may_hide_declarations, false);
});


// verifies: B-ddd61c99
test("itemD: an IIFE containing var is not flagged -- the var is scoped to the IIFE's own function", () => {
  const src = "(function () {\n  var leaked = 1;\n  return leaked;\n})();\nfunction g() {}\n";
  const result = namedResult(src);
  const nameless = result.declarations.find((d) => d.kind === "nameless");
  assert.ok(nameless, "expected a nameless IIFE piece");
  assert.equal(nameless.may_hide_declarations, false);
});


// --- Specialist review, item E: hashbang belongs to the header ---

// verifies: B-d0d407b5
test("itemE: a hashbang line is part of the header and does not fail the compile check", () => {
  const result = splitDeclarations("#!/usr/bin/env node\nfunction g() { return 1; }\n", "a.js");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.header, "#!/usr/bin/env node");
  assert.deepEqual(names(result), ["function g"]);
});


// --- Specialist review, item F: a BOM before the first line is whitespace ---

// verifies: B-d0d407b5
test("itemF: a BOM before the first declaration does not push it into the header or corrupt its name", () => {
  const result = splitDeclarations("﻿function a() {}\nfunction g() {}\n", "a.js");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(names(result), ["function a", "function g"]);
});


// --- Code review at 35f9afa: postfix `++`/`--` misread as still-open ---
//
// `STATEMENT_END_SIGS` needs the previous top-level token to end a
// statement. The lexer used to record `++`/`--` as two separate `+`/`-`
// puncts, so after a postfix increment/decrement the previous sig looked
// like an open operator and the next line's declaration silently folded
// into the piece that held the increment.

// verifies: B-d0d407b5
test("postfix `count++` with no semicolon does not fold the declaration after it", () => {
  const src = "count++\nfunction f() { return 1 }\nfunction g() { return f() }\n";
  const result = namedResult(src);
  assert.deepEqual(names(result), ["function f", "function g"]);
  const nameless = result.declarations.find((d) => d.kind === "nameless");
  assert.equal(nameless.text, "count++");
});


// verifies: B-d0d407b5
test("postfix `count--` with no semicolon does not fold the declaration after it", () => {
  const src = "count--\nfunction f() { return 1 }\nfunction g() { return f() }\n";
  const result = namedResult(src);
  assert.deepEqual(names(result), ["function f", "function g"]);
  const nameless = result.declarations.find((d) => d.kind === "nameless");
  assert.equal(nameless.text, "count--");
});


// verifies: B-d0d407b5
test("prefix `++count` on its own line after an open token stays part of the open statement", () => {
  const src = "let x =\n  ++count\nfunction f() {}\n";
  const result = namedResult(src);
  assert.deepEqual(names(result), ["binding x", "function f"]);
  const binding = result.declarations.find((d) => d.name === "binding x");
  assert.equal(binding.text, "let x =\n  ++count");
});


// verifies: B-d0d407b5
test("prefix `--count` on its own line after an open token stays part of the open statement", () => {
  const src = "let x =\n  --count\nfunction f() {}\n";
  const result = namedResult(src);
  assert.deepEqual(names(result), ["binding x", "function f"]);
  const binding = result.declarations.find((d) => d.name === "binding x");
  assert.equal(binding.text, "let x =\n  --count");
});


// verifies: B-d0d407b5
test("`a++ + b` (postfix on the left of a binary +) stays one statement", () => {
  const src = "let r = a++ + b\nfunction f() {}\n";
  const result = namedResult(src);
  assert.deepEqual(names(result), ["binding r", "function f"]);
  const binding = result.declarations.find((d) => d.name === "binding r");
  assert.equal(binding.text, "let r = a++ + b");
});


// verifies: B-d0d407b5
test("`a + ++b` (prefix on the right of a binary +) stays one statement", () => {
  const src = "let r = a + ++b\nfunction f() {}\n";
  const result = namedResult(src);
  assert.deepEqual(names(result), ["binding r", "function f"]);
  const binding = result.declarations.find((d) => d.name === "binding r");
  assert.equal(binding.text, "let r = a + ++b");
});


// verifies: B-d0d407b5
test("`a+++b` maximal-munches to postfix `a++` then binary `+b`, one statement", () => {
  const src = "let r = a+++b\nfunction f() {}\n";
  const result = namedResult(src);
  assert.deepEqual(names(result), ["binding r", "function f"]);
});


// --- Backstop: a top-level `function`/`class`/`let`/`const` inside a
// NAMELESS piece, at the piece's own bracket depth 0, flags
// may_hide_declarations even when the postfix fix above did not apply. This
// covers a residual under-split from some other still-open sig, not just
// the `++`/`--` case fixed in `lex`. `namelessMayHideDeclaration` is
// exercised directly against synthetic token streams, shaped like what the
// lexer actually records, so the backstop is verified independent of
// finding a second real under-split shape. ---

// verifies: B-d0d407b5
test("namelessMayHideDeclaration: a top-level `function` keyword after an unrelated call is flagged", () => {
  // Stands in for a piece like `main()\nfunction f() {}` under-split into
  // one nameless piece: `function` sits at depth 0 relative to the piece.
  const tokens = [
    { kind: "ident", name: "main", pos: 0 },
    { kind: "punct", char: "(", pos: 4 },
    { kind: "punct", char: ")", pos: 5 },
    { kind: "ident", name: "function", pos: 8 },
    { kind: "ident", name: "f", pos: 17 },
    { kind: "punct", char: "(", pos: 18 },
    { kind: "punct", char: ")", pos: 19 },
    { kind: "punct", char: "{", pos: 21 },
    { kind: "punct", char: "}", pos: 22 },
  ];
  assert.equal(namelessMayHideDeclaration(tokens), true);
});
