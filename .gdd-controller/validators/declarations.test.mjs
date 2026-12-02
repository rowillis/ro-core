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


const REPO_ROOT = join(import.meta.dirname, "..", "..");


// The end-to-end cases below read a pinned commit of this process-source
// repository's own history; an adopter checkout that installed the
// distribution has no such commit, so they do not apply there.
const PROCESS_SOURCE = repoKind(REPO_ROOT).kind === "process_source";


// The 16 adversarial-shape fixtures below must assert the exact split, not
// just the names of the declarations that happened to get one -- a nameless
// declaration is a real piece of the split too, and asserting only the
// filtered names would let it silently narrow onto a phantom without any
// test noticing. `fullSplit` reports every declaration's name (null
// included), kind, line range and governs, plus the header text; `assertTiles`
// separately proves the header and the declarations' own texts reproduce the
// input byte for byte, so no content was dropped or duplicated between them.

function fullSplit(result) {
  return {
    header: result.header,
    declarations: result.declarations.map((d) => ({
      name: d.name,
      kind: d.kind,
      start_line: d.start_line,
      end_line: d.end_line,
      governs: d.governs,
    })),
  };
}


function assertTiles(src, result) {
  const parts = result.header ? [result.header, ...result.declarations.map((d) => d.text)] : result.declarations.map((d) => d.text);
  assert.equal(parts.join("\n"), src, "header and declaration texts must tile the input byte for byte");
}


// verifies: B-d0d407b5
test("case 1: template literal holding a col-0 function is not a declaration", () => {
  const src = "export function a() {\n  return `\nfunction phantom() {\n  return 1;\n}\n`;\n}\nexport function b() { return 2; }\n";
  const result = namedResult(src);
  assert.deepEqual(fullSplit(result), {
    header: "",
    declarations: [
      { name: "function a", kind: "function", start_line: 1, end_line: 7, governs: null },
      { name: "function b", kind: "function", start_line: 8, end_line: 9, governs: null },
    ],
  });
  assertTiles(src, result);
});


// verifies: B-d0d407b5
test("case 2: nested template with a brace does not unbalance the lexer", () => {
  const src = "const t = (x) => `a${`b${x}{`}c`;\nfunction z() { return t(1); }\n";
  const result = namedResult(src);
  assert.deepEqual(fullSplit(result), {
    header: "",
    declarations: [
      { name: "binding t", kind: "binding", start_line: 1, end_line: 1, governs: null },
      { name: "function z", kind: "function", start_line: 2, end_line: 3, governs: null },
    ],
  });
  assertTiles(src, result);
});


// verifies: B-d0d407b5
test("case 3: regex holding braces, quotes, backtick, slash is not a comment or string", () => {
  const src = "const re = /[{}\"'`/]+\\/x/g;\nfunction y() { return re.test('a'); }\n";
  const result = namedResult(src);
  assert.deepEqual(fullSplit(result), {
    header: "",
    declarations: [
      { name: "binding re", kind: "binding", start_line: 1, end_line: 1, governs: null },
      { name: "function y", kind: "function", start_line: 2, end_line: 3, governs: null },
    ],
  });
  assertTiles(src, result);
});


// verifies: B-d0d407b5
test("case 4: comments holding a backtick and a fake function name nothing", () => {
  const src = "// function fake() {\n/* ` } */\nfunction real() { return 1; }\n";
  const result = namedResult(src);
  assert.deepEqual(fullSplit(result), {
    header: "",
    declarations: [
      { name: "function real", kind: "function", start_line: 1, end_line: 4, governs: null },
    ],
  });
  assertTiles(src, result);
});


// verifies: B-d0d407b5
test("case 5: a string holding // and /* is not a comment", () => {
  const src = "const s = \"// not a comment /* nor this\";\nfunction w() { return s; }\n";
  const result = namedResult(src);
  assert.deepEqual(fullSplit(result), {
    header: "",
    declarations: [
      { name: "binding s", kind: "binding", start_line: 1, end_line: 1, governs: null },
      { name: "function w", kind: "function", start_line: 2, end_line: 3, governs: null },
    ],
  });
  assertTiles(src, result);
});


// verifies: B-d0d407b5
test("case 6: a division chain is not a regex", () => {
  const src = "const x = 4 / 2 / 1;\nfunction v() { return x; }\n";
  const result = namedResult(src);
  assert.deepEqual(fullSplit(result), {
    header: "",
    declarations: [
      { name: "binding x", kind: "binding", start_line: 1, end_line: 1, governs: null },
      { name: "function v", kind: "function", start_line: 2, end_line: 3, governs: null },
    ],
  });
  assertTiles(src, result);
});


// verifies: B-d0d407b5
test("case 7: template ${} with an object literal and an arrow body balances depth", () => {
  const src = "const h = `${[1].map((q) => { return { q }; })}`;\nfunction u() { return h; }\n";
  const result = namedResult(src);
  assert.deepEqual(fullSplit(result), {
    header: "",
    declarations: [
      { name: "binding h", kind: "binding", start_line: 1, end_line: 1, governs: null },
      { name: "function u", kind: "function", start_line: 2, end_line: 3, governs: null },
    ],
  });
  assertTiles(src, result);
});


// verifies: B-d0d407b5
test("case 8: a string line continuation is not an unterminated string", () => {
  const src = "const c = 'a\\\nb';\nfunction s2() { return c; }\n";
  const result = namedResult(src);
  assert.deepEqual(fullSplit(result), {
    header: "",
    declarations: [
      { name: "binding c", kind: "binding", start_line: 1, end_line: 2, governs: null },
      { name: "function s2", kind: "function", start_line: 3, end_line: 4, governs: null },
    ],
  });
  assertTiles(src, result);
});


// verifies: B-6791ccc8, B-d0d407b5
test("case 9: define() with nested templates is named call define <literal>", () => {
  const src = "define(\"goal close\", (context) => {\n  const m = `x${`y${context}`}`;\n  return m;\n});\ndefine(\"goal start\", () => 1);\n";
  const result = namedResult(src);
  assert.deepEqual(fullSplit(result), {
    header: "",
    declarations: [
      { name: "call define goal close", kind: "call", start_line: 1, end_line: 4, governs: null },
      { name: "call define goal start", kind: "call", start_line: 5, end_line: 6, governs: null },
    ],
  });
  assertTiles(src, result);
});


// verifies: B-d0d407b5
test("case 10: a col-0 continuation of an expression is not a new declaration", () => {
  const src = "export const THING = \"a\" +\n\"b\";\nfunction t2() { return THING; }\n";
  const result = namedResult(src);
  assert.deepEqual(fullSplit(result), {
    header: "",
    declarations: [
      { name: "binding THING", kind: "binding", start_line: 1, end_line: 2, governs: null },
      { name: "function t2", kind: "function", start_line: 3, end_line: 4, governs: null },
    ],
  });
  assertTiles(src, result);
});


// verifies: B-6791ccc8, B-d0d407b5
test("case 11: a top-level try with catch on its own line is one nameless declaration", () => {
  const src = "try {\n  run();\n}\ncatch (e) {\n  report(e);\n}\nfunction after2() { return 1; }\n";
  const result = namedResult(src);
  assert.deepEqual(fullSplit(result), {
    header: "",
    declarations: [
      { name: null, kind: "nameless", start_line: 1, end_line: 6, governs: null },
      { name: "function after2", kind: "function", start_line: 7, end_line: 8, governs: null },
    ],
  });
  assertTiles(src, result);
});


// verifies: B-6791ccc8, B-d0d407b5
test("case 12 (FIND-0024 #1): a nested template opened on its outer template's own line does not narrow onto a phantom", () => {
  const src = "// governs: B-0000000a\nexport const page = `<ul>${rows.map((row) => `<li>\nfunction phantom() {\n}\n</li>`)}</ul>`;\nexport function after() { return 1; }\n";
  const result = namedResult(src);
  assert.deepEqual(fullSplit(result), {
    header: "",
    declarations: [
      { name: "binding page", kind: "binding", start_line: 1, end_line: 5, governs: ["B-0000000a"] },
      { name: "function after", kind: "function", start_line: 6, end_line: 7, governs: null },
    ],
  });
  assertTiles(src, result);
});


// verifies: B-d0d407b5
test("case 13 (FIND-0024 #2): a block comment reopened on the line the last one closed hides its phantom", () => {
  const src = "/* first note\n */ /* second note\nfunction phantom() {\n}\n*/\nfunction real() { return 1; }\n";
  const result = namedResult(src);
  assert.deepEqual(fullSplit(result), {
    header: "",
    declarations: [
      { name: "function real", kind: "function", start_line: 1, end_line: 7, governs: null },
    ],
  });
  assertTiles(src, result);
});


// verifies: B-6791ccc8
test("case 14: a governs: line inside a template literal is not an anchor", () => {
  const src = "const t3 = `\n// governs: B-0000000b\n`;\n// governs: B-0000000c\nfunction f3() { return t3; }\n";
  const result = namedResult(src);
  assert.deepEqual(fullSplit(result), {
    header: "",
    declarations: [
      { name: "binding t3", kind: "binding", start_line: 1, end_line: 3, governs: null },
      { name: "function f3", kind: "function", start_line: 4, end_line: 6, governs: ["B-0000000c"] },
    ],
  });
  assertTiles(src, result);
});


// verifies: B-6791ccc8
test("case 15: a governs: line inside a block comment is not an anchor", () => {
  const src = "/*\n// governs: B-0000000d\n*/\n// governs: B-0000000e\nfunction g3() {}\n";
  const result = namedResult(src);
  assert.deepEqual(fullSplit(result), {
    header: "",
    declarations: [
      { name: "function g3", kind: "function", start_line: 1, end_line: 6, governs: ["B-0000000e"] },
    ],
  });
  assertTiles(src, result);
});


// verifies: B-6791ccc8
test("case 16: a doc block binds to the declaration below, not the one above", () => {
  const src = "/**\n * about k\n */\n// governs: B-00000001\nfunction k() { return 1; }\n\n/** about j */\nfunction j() { return k(); }\n";
  const result = namedResult(src);
  assert.deepEqual(fullSplit(result), {
    header: "",
    declarations: [
      { name: "function k", kind: "function", start_line: 1, end_line: 5, governs: ["B-00000001"] },
      { name: "function j", kind: "function", start_line: 6, end_line: 9, governs: null },
    ],
  });
  assertTiles(src, result);
});


// verifies: B-b5eea59e
test("an unsupported extension refuses not_splittable", () => {
  // .ts became splittable under WORK-0002; an extension the splitter never
  // reads at all is what this case needs now.
  const result = splitDeclarations("const x = 1;\n", "types.txt");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "not_splittable");
});


// verifies: B-d0d407b5
test("an unterminated string fails the split with lex_failed and an offset", () => {
  const result = splitDeclarations("const s = \"unterminated;\nfunction f() {}\n", "case.mjs");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "lex_failed");
  assert.equal(typeof result.detail.offset, "number");
});


// verifies: B-d0d407b5
test("a declaration that does not compile under V8 refuses does_not_compile, naming it", () => {
  const result = splitDeclarations("function broken(a,,) {}\n", "case.mjs");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "does_not_compile");
  assert.equal(result.detail.name, "function broken");
});


// verifies: B-d0d407b5
test("two declarations sharing a name refuse duplicate_name", () => {
  const result = splitDeclarations("function dup() { return 1; }\nfunction dup() { return 2; }\n", "case.mjs");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "duplicate_name");
  assert.equal(result.detail.name, "function dup");
});


// verifies: B-d0d407b5
test("repeated top-level calls with the same callee and literal split ok with ordinal names", () => {
  // The shape an adopter's PWA test file holds: the same lookup twice, each
  // with a callback-valued object property, binding nothing.
  const text = [
    "const handlers = new Map();",
    'handlers.get("fetch")({ respondWith: (response) => response });',
    'handlers.get("fetch")({ respondWith: (response) => response.clone() });',
    'handlers.get("fetch")({ respondWith: () => null });',
    "",
  ].join("\n");
  const result = namedResult(text);
  assert.deepEqual(names(result), [
    "binding handlers", "call handlers get fetch", "call handlers get fetch #2", "call handlers get fetch #3",
  ]);
});


// verifies: B-d0d407b5
test("an ordinal call name skips a suffix another call already holds", () => {
  const result = namedResult('f("a");\nf("a #2");\nf("a");\n');
  assert.deepEqual(names(result), ["call f a", "call f a #2", "call f a #3"]);
});


// verifies: B-6791ccc8
test("a malformed governs comment is reported with its line rather than silently skipped", () => {
  const result = namedResult("// governs: not-an-id\nfunction m() {}\n");
  const decl = result.declarations.find((d) => d.name === "function m");
  assert.equal(decl.governs, null);
  assert.deepEqual(decl.malformed, [{ line: 1, text: "// governs: not-an-id" }]);
});


// verifies: B-6791ccc8
test("// governs: none is the explicit no-behavior anchor, distinct from no comment at all", () => {
  const result = namedResult("// governs: none\nfunction none1() {}\n");
  assert.equal(governsByName(result)["function none1"], "none");
});


// verifies: B-d0d407b5, B-34b30cc0
test("every tracked .mjs file in the repository splits ok", () => {
  // An adopter's own files are not the process's to judge: two imports from
  // one module are valid code the splitter rightly refuses as duplicate_name.
  if (!PROCESS_SOURCE) return;
  const files = execFileSync("git", ["-C", REPO_ROOT, "ls-files", "*.mjs"], { encoding: "utf8" })
    .trim().split("\n").filter(Boolean);
  assert.ok(files.length > 0, "expected at least one tracked .mjs file");
  const failures = [];
  for (const file of files) {
    const text = readFileSync(join(REPO_ROOT, file), "utf8");
    const result = splitDeclarations(text, file);
    if (!result.ok) failures.push(`${file}: ${result.reason} ${JSON.stringify(result.detail)}`);
  }
  assert.deepEqual(failures, [], `every tracked .mjs file must split ok:\n${failures.join("\n")}`);
});


// WORK-0002: TypeScript files go through stripTypeScriptTypes in strip mode,
// with unsupported syntax and .jsx/.tsx getting their own reasons, and the
// stripper's experimental warning kept off stderr.

// verifies: B-6791ccc8, B-b5eea59e
test("a .ts file with annotations splits ok, with comments, anchors and names intact", () => {
  const src = "// governs: none\n"
    + "export function add<T extends number>(a: T, b: number = 1): T {\n"
    + "  return (a + b) as T;\n"
    + "}\n"
    + "\n"
    + "interface Point {\n"
    + "  x: number;\n"
    + "  y: number;\n"
    + "}\n"
    + "\n"
    + "type Pair = [number, number];\n"
    + "\n"
    + "// governs: none\n"
    + "export const origin: Point = { x: 0, y: 0 } as Point;\n";
  const result = splitDeclarations(src, "shapes.ts");
  assert.equal(result.ok, true, `expected an ok split, got ${JSON.stringify(result)}`);
  assert.deepEqual(names(result), ["function add", "interface Point", "type Pair", "binding origin"]);
  const governs = governsByName(result);
  assert.equal(governs["function add"], "none");
  assert.equal(governs["binding origin"], "none");
  // The interface and type alias are their own type-only declarations; each
  // declaration's returned text is the ORIGINAL source for its range,
  // annotations and all, not the stripped text used to classify it.
  const point = result.declarations.find((d) => d.name === "interface Point");
  assert.equal(point.kind, "type");
  assert.ok(point.text.includes("  y: number;\n}"));
  const origin = result.declarations.find((d) => d.name === "binding origin");
  assert.ok(!origin.text.includes("interface Point"));
  assert.ok(origin.text.includes(": Point = { x: 0, y: 0 } as Point;"));
});


// verifies: B-b5eea59e
test("a governs: comment above a TypeScript interface at the top of a file anchors that interface, not the header", () => {
  const src = "// governs: none\n"
    + "export interface CookieOptions {\n"
    + "  secure: boolean;\n"
    + "}\n";
  const result = splitDeclarations(src, "cookies.ts");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.header_anchors, []);
  assert.equal(result.header, "");
  assert.deepEqual(names(result), ["interface CookieOptions"]);
  const [decl] = result.declarations;
  assert.equal(decl.kind, "type");
  assert.equal(decl.governs, "none");
  assert.deepEqual(decl.binds, []);
  assert.equal(decl.binds_complete, true);
  assert.equal(decl.may_hide_declarations, false);
});


// verifies: B-b5eea59e
test("a TypeScript type-only statement between declarations keeps its own anchor and body", () => {
  const src = "import { db } from \"./db\";\n"
    + "\n"
    + "// governs: none\n"
    + "export function first() {}\n"
    + "\n"
    + "// governs: B-1234abcd\n"
    + "export type Options = {\n"
    + "  a: 1;\n"
    + "};\n"
    + "\n"
    + "// governs: none\n"
    + "export class Repo {\n"
    + "  run() { return db; }\n"
    + "}\n";
  const result = splitDeclarations(src, "repo.ts");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(names(result), ["import ./db", "function first", "type Options", "class Repo"]);
  const governs = governsByName(result);
  assert.equal(governs["function first"], "none");
  assert.deepEqual(governs["type Options"], ["B-1234abcd"]);
  assert.equal(governs["class Repo"], "none");
  for (const decl of result.declarations) assert.deepEqual(decl.malformed, [], decl.name);
  const options = result.declarations.find((d) => d.name === "type Options");
  assert.equal(options.start_line, 5);
  assert.equal(options.end_line, 9);
  assert.ok(options.text.endsWith("  a: 1;\n};"));
  const repo = result.declarations.find((d) => d.name === "class Repo");
  assert.ok(!repo.text.includes("a: 1;"));
});


// verifies: B-c09c4d46
test("a governs: comment above overload signatures that follow a TypeScript type declaration anchors the overloaded function", () => {
  for (const exported of ["", "export "]) {
    const src = "interface Options {\n"
      + "  a: number;\n"
      + "}\n"
      + "\n"
      + "// governs: B-1234abcd\n"
      + `${exported}function pick(x: string): string;\n`
      + `${exported}function pick(x: number): number;\n`
      + `${exported}function pick(x: any) { return x; }\n`;
    const result = splitDeclarations(src, "pick.ts");
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(names(result), ["interface Options", "function pick"]);
    const governs = governsByName(result);
    assert.equal(governs["interface Options"], null, exported);
    assert.deepEqual(governs["function pick"], ["B-1234abcd"], exported);
    const options = result.declarations.find((d) => d.name === "interface Options");
    assert.equal(options.end_line, 3, exported);
    const pick = result.declarations.find((d) => d.name === "function pick");
    assert.ok(pick.text.includes("function pick(x: string): string;"), exported);
  }
});


// verifies: B-b5eea59e
test("type-only statements at the end of a file, repeated names and declare forms each split on their own", () => {
  const src = "// governs: none\n"
    + "export function first() {}\n"
    + "interface I { a: 1 }\n"
    + "interface I { b: 2 }\n"
    + "export declare const x: number;\n"
    + "declare function f(a: string): void;\n"
    + "declare global {\n"
    + "  interface Window { q: 1 }\n"
    + "}\n"
    + "// governs: B-1234abcd\n"
    + "type Last = string;\n";
  const result = splitDeclarations(src, "tail.ts");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(names(result), ["function first", "interface I", "interface I #2", "declare const x", "declare function f", "declare", "type Last"]);
  assert.deepEqual(governsByName(result)["type Last"], ["B-1234abcd"]);
  assert.deepEqual(result.declarations[0].malformed, []);
});


// verifies: B-b5eea59e
test("a blanked line that is not a column-0 type-only statement, or that sits in a comment, starts nothing", () => {
  const src = "// governs: none\n"
    + "export const a = 1;\n"
    + "/*\n"
    + "interface Fake {}\n"
    + "*/\n"
    + "  interface Indented { a: 1 }\n"
    + "export type { Other } from \"./other\";\n"
    + "// governs: none\n"
    + "export const b = 2;\n";
  const result = splitDeclarations(src, "blank.ts");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(names(result), ["binding a", "binding b"]);
});


// verifies: B-b5eea59e
test("an import type or export type braces line after an ordinary declaration is still absorbed into the next declaration's lead, with its comment", () => {
  const src = "const a = 1;\n// governs: B-1234abcd\nimport type { T } from \"./t\";\nfunction f() {}\n"
    + "// governs: none\nexport type { U } from \"./u\";\nfunction g() {}\n";
  const result = splitDeclarations(src, "x.ts");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.declarations.map((d) => [d.name, d.start_line, d.governs]), [
    ["binding a", 1, null],
    ["function f", 2, ["B-1234abcd"]],
    ["function g", 5, "none"],
  ]);
});


// verifies: B-b5eea59e
test("after a type-only declaration, an import type line, an export default interface and the comment above each still join the next declaration's lead", () => {
  const src = "export interface A {\n  a: 1;\n}\n"
    + "// governs: B-1234abcd\nimport type { T } from \"./t\";\nfunction f() {}\n"
    + "type B = string;\n"
    + "// governs: none\nexport default interface X {\n  x: 1;\n}\nfunction g() {}\n";
  const result = splitDeclarations(src, "after.ts");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.declarations.map((d) => [d.name, d.start_line, d.end_line, d.governs]), [
    ["interface A", 1, 3, null],
    ["function f", 4, 6, ["B-1234abcd"]],
    ["type B", 7, 7, null],
    ["function g", 8, 13, "none"],
  ]);
});


// verifies: B-b5eea59e
test("a member named declare at column 0 inside an interface body starts nothing", () => {
  const src = "// governs: none\ninterface A {\ndeclare: boolean;\ntype: string;\n}\n// governs: none\nfunction f() {}\n";
  const result = splitDeclarations(src, "member.ts");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.declarations.map((d) => [d.name, d.start_line, d.end_line]), [["interface A", 1, 5], ["function f", 6, 8]]);
});


// verifies: B-b5eea59e
test("a .js file is never split on an interface-shaped line", () => {
  const result = splitDeclarations("const interfaceX = 1;\nconst type = 2;\n", "plain.js");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(names(result), ["binding interfaceX", "binding type"]);
});


// verifies: B-b5eea59e
test("a .mts/.cts file is also splittable as TypeScript", () => {
  assert.equal(splitDeclarations("const x: number = 1;\n", "a.mts").ok, true);
  assert.equal(splitDeclarations("const x: number = 1;\n", "a.cts").ok, true);
});


// verifies: B-b5eea59e
test("a TypeScript enum refuses typescript_unsupported_syntax", () => {
  const result = splitDeclarations("enum Color { Red, Green }\n", "colors.ts");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "typescript_unsupported_syntax");
  assert.equal(typeof result.detail.message, "string");
});


// verifies: B-b5eea59e
test("a TypeScript namespace refuses typescript_unsupported_syntax", () => {
  const result = splitDeclarations("namespace Foo { export const x = 1; }\n", "ns.ts");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "typescript_unsupported_syntax");
});


// verifies: B-b5eea59e
test("a TypeScript class with constructor parameter properties splits like one without them", () => {
  const text = [
    "class Sender {",
    "  constructor(private smtp: string, public readonly retries = 3, protected override log?: (line: string) => void,) {}",
    "}",
    "class Store { constructor(private dir = './data') {} }",
    "class Noted { constructor(public/* legal trivia */ x: number, private// to the line's end",
    "  y: string, readonly/* one */ /* two */ z = 1) {} }",
    "function helper() { return 1; }",
    "",
  ].join("\n");
  const result = splitDeclarations(text, "sender.ts");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(names(result), ["class Sender", "class Store", "class Noted", "function helper"]);
  assert.deepEqual(result.declarations.map((decl) => decl.start_line), [1, 4, 5, 7]);
  assert.doesNotMatch(result.declarations[2].analysisText, /\b(public|private|readonly)\b/);
  // Each declaration keeps its original text: the modifiers are blanked only
  // in the analysis text the stripper and lexer read.
  assert.match(result.declarations[0].text, /private smtp: string, public readonly retries/);
  assert.match(result.declarations[1].text, /private dir = '\.\/data'/);
});


// verifies: B-b5eea59e
test("a modifier word outside a constructor's parameter list is untouched, and an enum still refuses", () => {
  const text = [
    "const readonly = 1;",
    "function f(privateKey: string, override: number) { return privateKey + override; }",
    "class C { constructor(public x: number) { const label = 'private y'; void label; } }",
    "class Cache { constructor(private items: Map<string, readonly string[]>) {} }",
    "export default /class Fake { constructor(public x) {} }/;",
    "class Sub { constructor(private x = `${/{/.test(\"{\")} ${a / b}`, public y: number,) {} }",
    "class Head { constructor(private x = `${(() => { if (true) /{/.test(\"{\"); return `${1}`; })()}`, public y: number) {} }",
    "class Outer { constructor(private C = class Inner extends mixin({ a: 1 }) { constructor(public x: number, readonly z = (1, 2)) {} }, public y: number) {} }",
    "class Fn { constructor(private x = function() {} / 2, public y = (() => {}) / 3, protected z = function named() {} / 4, readonly w = function () { return 1; }()) {} }",
    "class Cls { constructor(private C = class Inner {} / 2, public D = class {} / 3, readonly y: number,) {} }",
    "class Ordered { constructor(public override readonly x: number, protected override y = 1, private readonly z: string, override readonly w: boolean) {} }",
    "class Spreads { constructor(private x = [...{} / 2, ...[] / 3], public y: number,) {} }",
    "class Angles { constructor(private m: Map<string, Set<number>>, public n: Array<[string, number]>, protected less = a < b, readonly cb: (a: number, b: string) => void, override y: number) {} }",
    "class Calls { constructor(private x = foo<string, number>(), public y = a < b, protected z = c > d, readonly w = f<A<B>, () => C>(1), override v = g < h && i > j, public u: number) {} }",
    "class Real { constructor(private y: number) {} }",
    "",
  ].join("\n");
  const result = splitDeclarations(text, "mods.ts");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(names(result), ["binding readonly", "function f", "class C", "class Cache", "class Sub", "class Head", "class Outer", "class Fn", "class Cls", "class Ordered", "class Spreads", "class Angles", "class Calls", "class Real"]);
  assert.deepEqual(result.declarations.map((decl) => decl.binds), [["readonly"], ["f"], ["C"], ["Cache"], [], ["Sub"], ["Head"], ["Outer"], ["Fn"], ["Cls"], ["Ordered"], ["Spreads"], ["Angles"], ["Calls"], ["Real"]]);
  // The analysis text blanked nothing outside the constructor parameter lists.
  assert.equal(result.declarations[0].analysisText.trim(), "const readonly = 1;");
  assert.match(result.declarations[1].analysisText, /privateKey\s+, override\s+\)/);
  // A regex after `export default` is a literal: the fake constructor inside it keeps its modifier.
  assert.equal(result.declarations[4].analysisText.trim(), "export default /class Fake { constructor(public x) {} }/;");
  assert.match(result.declarations[5].analysisText, /constructor\(\s+x = `\$\{\/\{\/\.test\("\{"\)\} \$\{a \/ b\}`,\s+y\s+,\)/);
  assert.match(result.declarations[6].analysisText, /constructor\(\s+x = `\$\{\(\(\) => \{ if \(true\) \/\{\/\.test\("\{"\); return `\$\{1\}`; \}\)\(\)\}`,\s+y\s+\)/);
  assert.match(result.declarations[7].analysisText, /constructor\(\s+C = class Inner extends mixin\(\{ a: 1 \}\) \{ constructor\(\s+x\s+,\s+z = \(1, 2\)\) \{\} \},\s+y\s+\)/);
  assert.match(result.declarations[8].analysisText, /constructor\(\s+x = function\(\) \{\} \/ 2,\s+y = \(\(\) => \{\}\) \/ 3,\s+z = function named\(\) \{\} \/ 4,\s+w = function \(\) \{ return 1; \}\(\)\)/);
  assert.match(result.declarations[9].analysisText, /constructor\(\s+C = class Inner \{\} \/ 2,\s+D = class \{\} \/ 3,\s+y\s+,\)/);
  assert.match(result.declarations[10].analysisText, /constructor\(\s+x\s+,\s+y = 1,\s+z\s+,\s+w\s+\)/);
  assert.match(result.declarations[11].analysisText, /constructor\(\s+x = \[\.\.\.\{\} \/ 2, \.\.\.\[\] \/ 3\],\s+y\s+,\)/);
  assert.match(result.declarations[12].analysisText, /constructor\(\s+m\s+,\s+n\s+,\s+less = a < b,\s+cb\s+,\s+y\s+\)/);
  assert.match(result.declarations[13].analysisText, /constructor\(\s+x = foo\s+\(\),\s+y = a < b,\s+z = c > d,\s+w = f\s+\(1\),\s+v = g < h && i > j,\s+u\s+\)/);
  assert.match(result.declarations[14].analysisText, /constructor\(\s+y\s+\)/);
  const refused = splitDeclarations("class D { constructor(public x: number) {} }\nenum Color { Red }\n", "d.ts");
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "typescript_unsupported_syntax");
});


// verifies: B-b5eea59e
test("a constructor is found by its class body, not by the character before it: comments, class expressions, heritage calls and generics", () => {
  const text = [
    "class C {",
    "  // an ordinary comment sits between the brace and the constructor",
    "  /* and a block comment too */",
    "  constructor(private x: number,) {}",
    "}",
    "const D = class extends mixin({ a: 1 }) {",
    "  constructor(private readonly x: string = '/') { super(); }",
    "};",
    "class G<T extends { a: number }> {",
    "  constructor(protected override a: T, public b = 1) {}",
    "  static make() { return new G({ a: 1 }); }",
    "}",
    "function make() {",
    "  return class Inner { constructor(private v: number) {} };",
    "}",
    "const re = /class {/;",
    "const half = 4 / 2 / 1;",
    "class E extends (half < 3 ? C : G) { constructor(private y: number,) { super(); } }",
    "class Fields {",
    "  count = 1",
    "  label = 'x'",
    "  constructor(private y: number) {}",
    "}",
    "const rendered = `${class Inner { constructor(private x: number) {} }} and ${1 + 1} more`;",
    "class Slashes { constructor(private q = /\\(/.test('('), public r = 4 / 2, readonly s = `${1}`, protected t = `${`)`}${'}'}`, public u: number, private v = {} / 2, public w = (() => {}) / 1, readonly x = { a: 1 }.a / 2, protected y = (() => { if (true) /\\)/.test(String.raw`)`); while (half) /\\(/.test('('); return obj.if(1) / 2; })(), public z = n++ / 2, private aa = n! / 2, public ab = fn()! / 3, readonly ac = !n) {} }",
    "class F extends pick<C>(half > 1, (n: number) => n) { constructor(public z = 1) { super(); } }",
    "class Outer extends (class extends C { constructor(private inner: number,) { super(1); } }) { constructor(private outer: number) { super(); } }",
    "const o = {",
    "  class() {",
    "    function",
    "    constructor(readonly : number) {}",
    "    return constructor(1);",
    "  },",
    "};",
    "class Named { constructor(private readonly : number, override : string) {} }",
    "class Gapped { constructor/* gap */ // and a line comment",
    "  (private g: number) {} }",
    "class Spelled { constr\\u0075ctor(private s: number) {} }",
    "class Escaped2 { \\u{63}onstructor(private e2: number) {} }",
    "interface P {}",
    "interface Q {}",
    "class Implementing extends C implements P, Q { constructor(private h: number) {} }",
    "class Escaped { constructor(private \\u0078: number, public $y = 1) {} }",
    "function constructor(readonly: number) { return readonly; }",
    "class Continued {",
    "  field =",
    "    constructor(1)",
    "  other = typeof",
    "    constructor",
    "  constructor(private z: number) {}",
    "}",
    "class Divided { field = {} / 2; arrow = () => {}; other = typeof {} / 2; more = void {} / 3; test = () => /class Fake \\{/.test('x'); constructor(private d: number) {} }",
    "class Blocked { method() { if (half) {} /re/.test('x'); if (half) /class Fake \\{/.test('x'); while (half) /\\(/.test('y'); return {} / 1; } constructor(private b: number) {} }",
    "class Spread { field = [.../class Fake { constructor(public x) {} }/.exec('')]; other = [...a / b]; constructor(private s: number) {} }",
    "function loops() { outer: while (true) { break\n/class Fake { constructor(public x) {} }/.test('x'); break outer\n/class Fake { constructor(public w) {} }/.test('w'); } for (;;) { continue\n/class Fake { constructor(public y) {} }/.test('y'); } debugger\n/class Fake { constructor(public z) {} }/.test('z'); }",
    "class Dotted { method() { return obj.if(2) / 2 + obj.return / 3 + obj.class; } last = a.b",
    "  constructor(private e: number) {} }",
    "class Commented { field = 1/*",
    "*/constructor(private f: number) {} }",
    "let n = 0;",
    "class Postfix {",
    "  up = n++",
    "  down = n--",
    "  ratio = n++ / 2",
    "  sure = n!",
    "  call = fn()!",
    "  not = !n",
    "  constructor(private g: number) {}",
    "}",
    "const async = 1, get = 2, set = 3;",
    "class Contextual {",
    "  a = async",
    "  b = get",
    "  c = set",
    "  await",
    "  yield = 1",
    "  return",
    "  typeof",
    "  function = 2",
    "  async method() {}",
    "  constructor(private h: number) {}",
    "}",
    "class \\u0043named { constructor(private i: number) {} }",
    "class Bare {\n  function\n  constructor(private k: number) {}\n}",
    "class Ext extends /class Fake \\{ constructor(x) {} }/ { constructor(private p: number,) {} }",
    "const G = class<T extends { a: number }> { constructor(private g: T) {} };",
    "const G2 = class<T /* > */, U // >\n> { constructor(public g: T, private u = f<U /* > */>()) {} };",
    "class Generic { class<T>() { return 1; } constructor(private q: number) {} }",
    "class Arrow<T extends () => void> { class<U extends (a: number) => U>() { return 1; } constructor(private r: T) {} }",
    "class Expr { f = function\n  constructor(m: number) { return m; }; constructor(private l: number) {} }",
    "abstract class Typed {",
    "  abstract foo(): void",
    "  bar?: string",
    "  baz(a: number): Promise<void>",
    "  map(): Map<string, number>",
    "  cb(): (a: number, b: string) => void",
    "  tuple: Array<[string, number]>",
    "  constructor(private j: number) {}",
    "}",
    "",
  ].join("\n");
  const result = splitDeclarations(text, "bodies.ts");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(names(result), ["class C", "binding D", "class G", "function make", "binding re", "binding half", "class E", "class Fields", "binding rendered", "class Slashes", "class F", "class Outer", "binding o", "class Named", "class Gapped", "class Spelled", "class Escaped2", "interface P", "interface Q", "class Implementing", "class Escaped", "function constructor", "class Continued", "class Divided", "class Blocked", "class Spread", "function loops", "class Dotted", "class Commented", "binding n", "class Postfix", "binding async", "class Contextual", "class Bare", "class Ext", "binding G", "binding G2", "class Generic", "class Arrow", "class Expr", "class Typed"]);
  // The escaped class name is nameless under the ASCII naming rule (B-6791ccc8), yet its constructor was walked.
  const escapedClass = result.declarations.find((d) => d.name === null);
  assert.ok(escapedClass);
  assert.doesNotMatch(escapedClass.analysisText, /\bprivate\b/);
  // The call expressions named constructor inside class Continued's fields keep their text.
  assert.match(result.declarations.find((d) => d.name === "class Continued").analysisText, /field =\n\s+constructor\(1\)/);
  assert.match(result.declarations.find((d) => d.name === "function constructor").analysisText, /\(readonly\s+\)/);
  // A method named class opens no class body, so the local function named
  // constructor keeps its parameter named readonly; in class Named the
  // modifiers are blanked but the parameters named readonly and override stay.
  assert.match(result.declarations.find((d) => d.name === "binding o").analysisText, /constructor\(readonly\s+\)/);
  assert.match(result.declarations.find((d) => d.name === "class Named").analysisText, /constructor\(\s+readonly\s+,\s+override\s+\)/);
  // A regex after a spread is a literal: the fake constructor inside it keeps its modifier.
  assert.match(result.declarations.find((d) => d.name === "class Spread").analysisText, /\[\.\.\.\/class Fake \{ constructor\(public x\) \{\} \}\/\.exec\(''\)\]; other = \[\.\.\.a \/ b\]; constructor\(\s+s\s+\)/);
  // In class Expr, `function` newline `constructor(m)` is a named function expression, not the class constructor; the class constructor after it is still blanked.
  assert.match(result.declarations.find((d) => d.name === "class Expr").analysisText, /f = function\n\s+constructor\(m\s+\)[\s\S]*constructor\(\s+l\s+\)/);
  // A regex statement after a line-broken break, continue or debugger is a literal: its fake constructors keep their modifiers.
  assert.match(result.declarations.find((d) => d.name === "function loops").analysisText, /public x[\s\S]*public w[\s\S]*public y[\s\S]*public z/);
  for (const decl of result.declarations.filter((d) => !["binding re", "binding half", "binding o", "class Named", "class Spread", "function loops", "function constructor"].includes(d.name))) {
    assert.doesNotMatch(decl.analysisText, /\b(private|protected|public|override|readonly)\b/, decl.name);
  }
  assert.match(result.declarations[4].analysisText, /\/class \{\//);
});


// verifies: B-b5eea59e
test("a method named constructor outside a class body keeps its modifier, so the stripper refuses the file as TypeScript does", () => {
  for (const text of [
    "const box = {\n  constructor(public x: number) {}\n};\n",
    "const cfg = { class: 'x', nested: { constructor(public y: number) {} } };\n",
    "const k = el.class;\nconst m = { constructor(public z: number) {} };\n",
    // TypeScript allows no parameter property in an overload signature or on a destructuring pattern or a rest.
    "class O { constructor(public x: number); constructor(x: number) {} }\n",
    "class O2 { constructor(public x: number)\n  constructor(x: number) {} }\n",
    "class P { constructor(private { x }: { x: number }) {} }\n",
    "class Q { constructor(readonly [a]: number[]) {} }\n",
    "class R { constructor(public ...rest: number[]) {} }\n",
    // A modifier spelled with a Unicode escape is a reserved word the stripper refuses.
    "class S { constructor(priv\\u0061te x: number) {} }\n",
    // The stripper accepts an accessibility modifier, then override, then readonly, each at most once; any other order or repeat is refused.
    "class T { constructor(protected readonly override x: number) {} }\n",
    "class U { constructor(public public x: number) {} }\n",
    "class V { constructor(readonly override x: number) {} }\n",
    "class W { constructor(override private x: number) {} }\n",
    // A generic method named class opens no class body: the function named constructor inside it keeps its modifier.
    "class Outer { class<T>() { function\nconstructor(public x: number) {} } constructor(private y: number) {} }\n",
    // A comma inside a generic type separates type arguments, not parameters: the word after it is not a modifier.
    "class G { constructor(x: Map<string, override Foo>) {} }\n",
    "class Outer2 { class<T extends () => void>() { function\nconstructor(public x: number) {} } constructor(private y: number) {} }\n",
    // A type-argument list in a default's call holds types: a comma inside it separates no parameter.
    "class H { constructor(private x = foo<string, override Foo>(), public y: number) {} }\n",
    "class H2 { constructor(x = foo<A /* > */, override Foo>(), public y: number) {} }\n",
  ]) {
    const result = splitDeclarations(text, "outside.ts");
    assert.equal(result.ok, false, text);
    assert.equal(result.reason, "typescript_unsupported_syntax");
    // The stripper names the parameter property, except for a rest, which it refuses as a plain syntax error.
    assert.match(result.detail.message, /parameter property|Unexpected token `\.\.\.`|escape sequence in reserved word|Expected ','/i);
  }
});


// verifies: B-b5eea59e
test("a .tsx file refuses jsx_not_checkable", () => {
  const result = splitDeclarations("export const x = <div/>;\n", "widget.tsx");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "jsx_not_checkable");
});


// verifies: B-b5eea59e
test("a .jsx file refuses jsx_not_checkable", () => {
  const result = splitDeclarations("export const x = <div/>;\n", "widget.jsx");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "jsx_not_checkable");
});


// verifies: B-b5eea59e
test("splitting a .ts string never writes the stripper's experimental warning to stderr", () => {
  const dir = fixtureDir("gdd-declarations-");
  const scriptPath = join(dir, "check-stderr.mjs");
  const declarationsPath = pathToFileURL(join(import.meta.dirname, "..", "lib", "declarations.mjs")).href;
  writeFileSync(scriptPath, [
    `import { splitDeclarations } from ${JSON.stringify(declarationsPath)};`,
    "const result = splitDeclarations(\"const x: number = 1;\\n\", \"probe.ts\");",
    "if (!result.ok) throw new Error(JSON.stringify(result));",
    "console.log(\"ok\");",
  ].join("\n"));
  const child = spawnSync(process.execPath, [scriptPath], { encoding: "utf8" });
  assert.equal(child.status, 0, `child process failed: ${child.stderr}`);
  assert.equal(child.stdout.trim(), "ok");
  assert.equal(child.stderr, "", "the stripper's ExperimentalWarning must never reach stderr");
});


// --- Round 4 (WORK-0029): a third round of specialist review, six more
// gaps at 92fb1c2. Another agent is concurrently editing lib/narrowing.mjs
// in this working tree, so the two end-to-end tests below (F1 and F2) load
// a PRISTINE narrowing.mjs from `git archive 92fb1c2`, paired with THIS
// file's own current lib/declarations.mjs -- the same technique the
// reviewer's own e2e4b.mjs uses, for the same reason. ---

function loadPristineNarrowing() {
  const dir = fixtureDir("gdd-pristine-narrowing-");
  const archive = spawnSync("git", ["archive", "92fb1c2", ".gdd-controller/lib"], { cwd: REPO_ROOT, encoding: "buffer", maxBuffer: 1 << 28 });
  assert.equal(archive.status, 0, `git archive failed: ${archive.stderr}`);
  spawnSync("tar", ["-x", "-C", dir], { input: archive.stdout });
  const declSource = readFileSync(join(import.meta.dirname, "..", "lib", "declarations.mjs"));
  writeFileSync(join(dir, ".gdd-controller", "lib", "declarations.mjs"), declSource);
  return join(dir, ".gdd-controller", "lib", "narrowing.mjs");
}


function initGitRepo(prefix) {
  const workspace = fixtureDir(prefix);
  execFileSync("git", ["-C", workspace, "init", "--quiet"]);
  execFileSync("git", ["-C", workspace, "config", "user.email", "a@b.com"]);
  execFileSync("git", ["-C", workspace, "config", "user.name", "A"]);
  return workspace;
}


// verifies: B-18abff70, B-34b30cc0
test("F1 end-to-end: an indented comment-then-code const still gets the reader's behavior asked", () => {
  if (!PROCESS_SOURCE) return;
  const narrowingPath = loadPristineNarrowing();
  const workspace = initGitRepo("gdd-f1-e2e-");
  const F = "B-ffffffff", H = "B-hhhhhhhh", G = "B-99999999";
  const fixture = (v) => [
    `// governs: ${F}`,
    `  /* d */ const port = ${v}`,
    `// governs: ${H}`,
    "function absorber() { return 0; }",
    `// governs: ${G}`,
    "function useport() { return port; }",
    "",
  ].join("\n");
  writeFileSync(join(workspace, "m.js"), fixture(1));
  execFileSync("git", ["-C", workspace, "add", "-A"]);
  execFileSync("git", ["-C", workspace, "commit", "--quiet", "-m", "base"]);
  const base = execFileSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  writeFileSync(join(workspace, "m.js"), fixture(7));

  return import(pathToFileURL(narrowingPath).href).then(({ narrowBehaviorOverlap }) => {
    const behaviors = [F, H, G].map((id) => ({ id, applies_to: ["m.js"], status: "active" }));
    const result = narrowBehaviorOverlap(workspace, base, ["m.js"], () => behaviors, () => null);
    assert.deepEqual(result.behaviors.map((b) => b.id).sort(), [F, G, H].sort());
  });
});


// verifies: B-18abff70, B-34b30cc0
test("F2 end-to-end: `typeof {}` swallowing a declarator still gets the reader's behavior asked", () => {
  if (!PROCESS_SOURCE) return;
  const narrowingPath = loadPristineNarrowing();
  const workspace = initGitRepo("gdd-f2-e2e-");
  const F = "B-ffffffff", H = "B-hhhhhhhh", G = "B-99999999";
  const fixture = (v) => [
    `// governs: ${F}`,
    `var a = typeof {} / 2, port = ${v} / 4`,
    `// governs: ${H}`,
    "function absorber() { return 0; }",
    `// governs: ${G}`,
    "function useport() { return port; }",
    "",
  ].join("\n");
  writeFileSync(join(workspace, "m.js"), fixture(1));
  execFileSync("git", ["-C", workspace, "add", "-A"]);
  execFileSync("git", ["-C", workspace, "commit", "--quiet", "-m", "base"]);
  const base = execFileSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  writeFileSync(join(workspace, "m.js"), fixture(7));

  return import(pathToFileURL(narrowingPath).href).then(({ narrowBehaviorOverlap }) => {
    const behaviors = [F, H, G].map((id) => ({ id, applies_to: ["m.js"], status: "active" }));
    const result = narrowBehaviorOverlap(workspace, base, ["m.js"], () => behaviors, () => null);
    assert.deepEqual(result.behaviors.map((b) => b.id).sort(), [F, G, H].sort());
  });
});
