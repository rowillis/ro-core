// Process designer: Rodney Willis
// lib/comments.mjs: the fail-closed JS/TS/JSX/TSX comment tokenizer every
// test-file scan reads through, judged against its documented rules 1-6.
// Each case names the comment lines it must find, or REFUSE where rule 6
// says the scan stops, so a miss, a false find and a guess all fail.
import "./fixture-temp.mjs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { commentBodyLines, scanComments } from "../lib/comments.mjs";
import { scanTestFile } from "../lib/anchors.mjs";
import { lex } from "../lib/declarations.mjs";

const JS = {};
const TS = { typescript: true };
const JSX = { jsx: true };
const TSX = { typescript: true, jsx: true };
const REFUSE = "REFUSE";
/** The comment lines found, or REFUSE when the scan refused. */
const scan = (text, options) => {
  const result = scanComments(text, options);
  return result.refusal ? REFUSE : result.comments.map((comment) => comment.line);
};
const check = (cases, optionSets) => {
  for (const [source, expected] of cases) {
    for (const options of optionSets) assert.deepEqual(scan(source, options), expected, `${JSON.stringify(options)} ${source}`);
  }
};


// verifies: B-647ba0be
test("rule 2: strings, templates with nested ${}, line ends, CRLF continuations, numeric literals", () => {
  check([
    ["const a = '// x'; const b = \"/* y */\"; // real", [1]],
    ["const t = `a ${ `b ${ '//' } // c` } // d`;\n// real", [2]],
    ["const t = `${ x.a } /* no */`; /* yes */", [1]],
    ["const t = `\n// governs: none\n${x}\n// governs: none\n`;", []],
    ["const s = 'unterminated\n// real", [2]],
    ["const s = 'a\\\r\n// governs: none'; // yes", [2]],
    ["const t = `a\\\r\n// no`;", []],
  ], [JS, TS, JSX, TSX]);
  for (const terminator of ["\n", "\r\n", "\r", "\u2028", "\u2029"]) {
    const found = scanComments(`// a${terminator}// b${terminator}x /* c */`, JS).comments;
    assert.deepEqual(found.map((comment) => [comment.line, comment.text]), [[1, "// a"], [2, "// b"], [3, "/* c */"]], JSON.stringify(terminator));
  }
  const [doc] = scanComments("/**\n * governs: none\n */\nconst x = 1;\n", JS).comments;
  assert.deepEqual(commentBodyLines(doc), ["", "governs: none", ""]);
  const words = "return typeof instanceof in new delete void throw case do else yield await if for with default".split(" ");
  for (const number of ["1..", "1n.", "0xff.", "1e3.", "1.5.", "0b1.", "0o1.", "1_000..", "1e+3.", ".5.", ".5_0.", `${"1".repeat(300)}.5.`]) {
    for (const word of words) assert.deepEqual(scan(`const x = ${number}${word} / 2; // yes`, JS), [1], `${number}${word}`);
  }
  check([
    ["const x = [.5.in / 2]; // yes", [1]],
    ["const x = a ?.5.in / 2 : 1; // yes", [1]],
    ["const x = .5 / 2; // yes", [1]],
    ["const x = f(...[.5]) / 2; // yes", [1]],
  ], [JS, TSX]);
});

// verifies: B-647ba0be
test("rule 3: DIVISION after the whitelisted operand tokens", () => {
  check([
    ["x = a / b; // yes", [1]],
    ["x = f(x) / 2; // yes", [1]],
    ["x = a[0] / 2; // yes", [1]],
    ["x = this / 2; // yes", [1]],
    ["x = 'a' / 2; // yes", [1]],
    ["x = `a` / 2; // yes", [1]],
    ["x = /a/ / 2; // yes", [1]],
    ["x = 1 / 2; // yes", [1]],
    ["x = obj.return / 2; // yes", [1]],
    ["x = obj. return / 2; // yes", [1]],
    ["x = obj./* c */return / 2; // yes", [1, 1]],
    ["x = obj?.in / 2; // yes", [1]],
    ["x = this.#return / 2; // yes", [1]],
    ["x = y\n/ 2; // yes", [2]],
    ["x = a < b; // yes", [1]],
    ["x = (a + b) / 2; // yes", [1]],
  ], [JS, TSX]);
});

// verifies: B-647ba0be
test("rule 3: EXPRESSION START after the whitelisted tokens", () => {
  const regex = "/\\/* no/.test(s)";
  const cases = [
    `x = ${regex}; // yes`, `f(${regex}); // yes`, `f(a, ${regex}); // yes`, `x = [${regex}]; // yes`,
    `x = a ? ${regex} : b; // yes`, `x = a ? b : ${regex}; // yes`, `x = { a: ${regex} }; // yes`,
    `a; ${regex}; // yes`, `{ ${regex}; } // yes`, `x = !${regex}; // yes`, `x = !!${regex}; // yes`, `x = ~${regex}; // yes`,
    `x = a && ${regex}; // yes`, `x = a || ${regex}; // yes`, `x = a ?? ${regex}; // yes`, `x = a + ${regex}; // yes`,
    `x = a === ${regex}; // yes`, `x += ${regex}; // yes`, `x ??= ${regex}; // yes`,
    `f(...${regex}); // yes`, `const f = () => ${regex}; // yes`,
    `function g() { return ${regex}; } // yes`, `x = typeof ${regex}; // yes`, `x = void ${regex}; // yes`,
    `x = a in ${regex}; // yes`, `x = a instanceof ${regex}; // yes`, `switch (a) { case ${regex}: } // yes`,
    `function h() { throw ${regex}; } // yes`, `x = \`\${${regex}}\`; // yes`,
  ];
  for (const source of cases) {
    for (const options of [JS, TSX]) {
      const result = scanComments(source, options);
      assert.equal(result.refusal, null, `${JSON.stringify(options)} ${source}: ${JSON.stringify(result.refusal)}`);
      assert.equal(result.comments.filter((c) => c.text === "// yes").length, 1, `${JSON.stringify(options)} ${source}`);
    }
  }
  assert.deepEqual(scan("#!/usr/bin/env node\n// yes", JS), [2]);
});

// verifies: B-647ba0be
test("rule 5: JSX text, attribute strings and tags are text; containers are code", () => {
  check([
    ["const v = <div>// governs: none</div>;", []],
    ["const v = <div className=\"x\">// governs: none</div>;", []],
    ["const v = <div>Don't put // governs: none in copy</div>;", []],
    ["const v = <div>it's /* not */ text</div>; // yes", [1]],
    ["const v = <a title=\"// no\" data-x='/* no */'>x</a>;", []],
    ["const v = <A render={() => /* yes */ null} />;", [1]],
    ["const v = <p>{/* yes */}</p>;", [1]],
    ["const v = <a><b>Don't</b><br/>// no</a>;\n// yes", [2]],
    ["const v = <>it's</>; // yes", [1]],
    ["const v = cond ? <a/> : <b>// no</b>; // yes", [1]],
    ["function f() { return <div>\n  // no\n  {x /* yes */}\n</div>; }", [3]],
  ], [JS, JSX, TSX]);
  check([
    ["const f = <T,>(x: T) => x; // yes", [1]],
    ["const f = <T extends unknown>(x: T) => x; // yes", [1]],
    ["const f = <T = string>(x: T) => x; // yes", [1]],
    ["const f = <T /* c */,>(x: T) => x; // yes", [1, 1]],
    ["const f = <T = `/* no */`,>(x: T) => x; // yes", [1]],
    ["const f = <T,>(x: T) => <div>// no</div>; // yes", [1]],
  ], [TSX]);
  check([
    ["const y = <number>x; // real", [1]],
    ["type A = /* yes */ string;", [1]],
    ["interface I {\n  // yes\n  a: number;\n}", [2]],
    ["const n = x as /* yes */ number;", [1]],
    ["function f<T /* yes */>(x: T): T { return x; }", [1]],
  ], [TS]);
});

// verifies: B-647ba0be
test("rule 6: a / or < after anything off the whitelist is refused, never decided", () => {
  const off = [
    // `}` of any kind
    "x = { a: 1 } / 2;", "x = function () {} / 2;", "function f() {}\n/re/.test(s);", "{ a(); } /re/.test(s);",
    "x = class {} / 2;", "label: {}\n/re/.test(s);",
    // ++, -- after an off-list token
    "let of = 1; const x = of++ / 2;", "let of = 1; const x = of-- / 2;",
    // closed JSX element
    "const x = <A/> / 2;",
    // keywords and contextual words off the lists, a bare `.`
    "for (const x of /re/.exec(s)) {}", "const of = 4; x = of / 2;", "for (;;) { break\n/re/.test(s); }",
    "debugger\n/re/.test(s);", "export default /re/;", "x = class extends /re/ {};",
    // a regex read where it does not close on its line
    "x = (a, / 2);\n// governs: none",
    // a < after the same
    "x = { a: 1 } < 2;", "x = <A/> < 2;",
    // yield and await, names in a CommonJS file and keywords in a module
    "var await = 4; var q = await / 2;\n// governs: none", "var yield = 4; var q = yield / 2;\n// governs: none",
    "async function i() { await /'/; }", "function* j() { yield\n/'/; }",
    // a JSX element or template still open at the end of the file
    "const v = <div>// governs: none", "const t = `${a} // governs: none",
  ];
  for (const source of off) for (const options of [JS, TSX]) assert.equal(scan(source, options), REFUSE, `${JSON.stringify(options)} ${source}`);
  for (const source of [
    "let of = 1; const x = of! / 2;", "let of = 1; const x = of!! / 2;", "const y = a ? b : {x: 1}! / 2;",
    "const y = function() {}! / 2;", "const y = class {}! / 2;", "const y = <T>{a: 1}! / 2;",
  ]) assert.equal(scan(source, TS), REFUSE, source);
  // In TypeScript a > >> >>> may close type arguments, after which / divides; a > alone cannot tell, so it refuses.
  for (const source of ["const q = x as Scalar<number> / 2;\n// governs: none", "const q = x as Map<string, Set<number>> / 2;\n// governs: none", "const q = x as A<B<C<number>>> / 2;\n// governs: none", "x = a > /'/.test(s);\n// governs: none"]) {
    for (const options of [TS, TSX]) assert.equal(scan(source, options), REFUSE, `${JSON.stringify(options)} ${source}`);
  }
  assert.deepEqual(scan("x = a > /'/.test(s);\n// governs: none", JS), [2]);
  assert.deepEqual(scan("x = a >>> /\\/* no/.test(s); // yes", JS), [1]);
  // A .tsx `<T>()` is read as JSX (it is, in an expression); one never closed refuses rather than hiding the rest.
  assert.equal(scan("type E = (<T>() => T) extends X ? 1 : 2;\n// governs: none", TSX), REFUSE);
  assert.equal(scan("const y = a ? b : {x: 1}! / 2;", TSX), REFUSE);
  for (const name of ["µ", "ª", "º", "π"]) {
    assert.match(scanComments(`const ${name} = 4;`, JS).refusal.construct, /non-ASCII character/, name);
  }
  const refused = scanComments("// before\nx = {} / 2; // after", JS);
  assert.deepEqual(refused.refusal, { line: 2, construct: "a / after a }, which the whitelist does not decide" });
  assert.deepEqual(refused.comments.map((comment) => comment.line), [1]);
  assert.equal(scanTestFile("x = {} / 2;\n", "a.test.mjs").unscannable.line, 1);
  assert.equal(scanTestFile("x = {} / 2;\n", "a.test.py").unscannable, null);
  // Off-list tokens followed by anything but / or < are fine.
  check([
    ["function f() {}\nconst x = 1; // yes", [2]],
    ["x++; y--; // yes", [1]],
    ["if (a) { b(); } // yes", [1]],
    ["const x = <A/>; // yes", [1]],
  ], [JS, TSX]);
  for (const source of ["/* open", "`open ${ a", "'open", "<div>open", "<div a=\"open", "/re", "{", "}", "<T,", ")", "]"]) {
    assert.doesNotThrow(() => scanComments(source, TSX), source);
    assert.doesNotThrow(() => scanComments(source, JS), source);
  }
});

// verifies: B-647ba0be
test("rule 3: a / or < after a closed expression divides; after an expression start it opens a regex (B-647ba0be's reported forms and their siblings)", () => {
  const governs = "\n// governs: none";
  const last = (source) => [source.split("\n").length + 1];
  // DIVISION: each `/` below divides, so the `// governs: none` on the next line is found, never swallowed by a misread regex.
  const division = [
    "function f() { return (a + b) / 2; }", "x = typeof (a) / 2;", "async function f() { return (await g()) / 2; }",
    "function* f() { yield (a) / 2; }", "x = void (a) / 2;", "switch (k) { case (a) / 2: break; }",
    "x = (a + b) / 2 / c;", "x = f(a) / g(b);", "x = a[0] / 2;", "x = [1, 2] / 2;", "x = a / b;", "x = 10 / 2;",
    "x = .5 / 2;", "x = 0xff / 2;", "x = a++ / 2;", "x = a-- / 2;", "x = a.b++ / 2;", "x = 'a' / 2;", "x = `a` / 2;",
    "x = /a/ / 2;", "x = this / 2;", "x = a.if / 2;", "x--\n/ 2;",
  ];
  for (const source of division) for (const options of [JS, TS, JSX, TSX]) assert.deepEqual(scan(source + governs, options), last(source), `${JSON.stringify(options)} ${source}`);
  for (const source of ["let n = x! / y;", "let n = a.b! / 2;", "let n = f()! / 2;", "let n = a[0]! / 2;", "let n = x!! / 2;", "let n = x!++ / 2;"]) {
    for (const options of [TS, TSX]) assert.deepEqual(scan(source + governs, options), last(source), `${JSON.stringify(options)} ${source}`);
  }
  // EXPRESSION START: each `/` below opens a regex whose `//` and quotes hide nothing.
  const regex = [
    "f(/'/);", "f(a, /\"/);", "x = /`/;", "x = [/a\\/b/];", "function f() { return /'/; }", "x = typeof /'/;",
    "if (ok) /'/.test(s);", "async function f() { for await (const x of xs) /`/.test(x); }", "while (ok) /'/.exec(s);", "for (;;) /'/.exec(s);", "with (o) /'/.exec(s);",
    "x = !/'/.test(s);", "x = a ? /'/ : /\"/;", "x = a && /'/;", "function f() { return\n/'/.test(s); }",
    "x = y\n!/'/.test(s);", "x = y\n++z / 2;", "x = /[/]'/;",
  ];
  for (const source of regex) for (const options of [JS, TS, JSX, TSX]) assert.deepEqual(scan(source + governs, options), last(source), `${JSON.stringify(options)} ${source}`);
  // `<`: generics and comparison. In .ts a `<` is never decided; in .tsx a `<` after `extends` opens type parameters.
  check([
    ["function f<T extends U>(x: T) { return x; }", [2]],
    ["type E<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2;", [2]],
    ["function f<T extends <U>() => U>(x: T) { return x; }", [2]],
    ["class C<T extends Array<U>> extends Base<T> {}", [2]],
    ["x = {} < 2; y = a < b;", [2]],
  ].map(([source, lines]) => [source + governs, lines]), [TS]);
  check([
    ["const ok = a < b;", [2]],
    ["const ok = a.length < b.length && c < d;", [2]],
    ["type E<A> = X extends <T>() => T extends A ? 1 : 2 ? 1 : 2;", [2]],
    ["const f = <T extends U>(x: T) => x;", [2]],
  ].map(([source, lines]) => [source + governs, lines]), [TSX]);
  check([["const ok = a < b;" + governs, [2]], ["if (a) <b/>;" + governs, [2]]], [JS, JSX]);
});

// verifies: B-647ba0be
test("rule 6 default branch: an unrecognized form is refused by name, never guessed", () => {
  // `}` is on neither list: an object literal divides, a block starts a regex, and the token alone cannot tell.
  for (const source of ["x = { a: 1 } / 2;\n// governs: none", "{ a(); } /'/.test(s);\n// governs: none"]) {
    for (const options of [JS, TS, JSX, TSX]) {
      const result = scanComments(source, options);
      assert.deepEqual(result.refusal, { line: 1, construct: "a / after a }, which the whitelist does not decide" }, `${JSON.stringify(options)} ${source}`);
      assert.equal(scanTestFile(source, options.typescript ? "a.test.ts" : "a.test.js").unscannable.line, 1);
    }
  }
  // A regex that does not close on its line was not a regex: the reading was wrong, so the scan stops.
  assert.deepEqual(scanComments("x = (a, / 2);\n// governs: none", JS).refusal, { line: 1, construct: "a regex literal after , that reaches a line end unclosed" });
});

// verifies: B-647ba0be
test("rule 1: identifier escapes of any length are read whole, and a scan always ends", { timeout: 10000 }, () => {
  const escape = "\\u{0000000000000061}";
  check([
    [`const ${escape}=1; // yes`, [1]],
    [`const x${escape}=1; // yes`, [1]],
    [`const x=obj.${escape}; // yes`, [1]],
    [`class C { #${escape}=1; } // yes`, [1]],
    [`const x=\`\${${escape}}\`; // yes`, [1]],
    [`x = ${escape} / 2; // yes`, [1]],
    [`x = \\u0061 / 2; // yes`, [1]],
  ], [JS, TSX]);
  for (const source of ["x = \\q;", "x = \\u{zz};", "x = \\u12;", "#\\q", "x = a\\"]) {
    assert.equal(scan(source, JS), REFUSE, source);
  }
  // Every one-, two- and three-character code prefix drawn from the tokenizer's
  // significant characters terminates (the test's timeout is the proof).
  const alphabet = ["/", "<", ">", "{", "}", "(", ")", "[", "]", "`", "'", "\"", "\\", "u", "#", ".", "!", "+", "?", "*", "a", "1", "\n", "$"];
  for (const a of alphabet) for (const b of alphabet) for (const c of alphabet) {
    for (const options of [JS, TSX]) scanComments(a + b + c, options);
  }
});

/** Every tracked-shape JS/TS file the controller and the app ship, relative to the repository root. */
function shippedFiles(root) {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(join(root, dir))) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      const path = `${dir}/${name}`;
      if (statSync(join(root, path)).isDirectory()) walk(path);
      else if (/\.(?:m?js|cjs|ts|mts|cts|jsx|tsx)$/.test(name)) files.push(path);
    }
  };
  for (const dir of [".gdd-controller", ".gdd-app"]) if (existsSync(join(root, dir))) walk(dir);
  return files;
}

// verifies: B-647ba0be
test("every JS file the controller and the app ship scans without refusal, and matches the splitter lexer's comments", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const files = shippedFiles(root);
  assert.ok(files.length > 50, `found ${files.length} files`);
  for (const path of files) {
    const text = readFileSync(join(root, path), "utf8");
    const options = { typescript: /\.[mc]?tsx?$/.test(path), jsx: /x$/.test(path) };
    const result = scanComments(text, options);
    assert.equal(result.refusal, null, `${path}: ${JSON.stringify(result.refusal)}`);
    const lexed = lex(text);
    if (!lexed.ok || options.typescript || options.jsx) continue;
    const expected = [...lexed.comments, ...lexed.blockComments].map((c) => `${c.line + 1}:${c.text}`).sort();
    const actual = result.comments.map((c) => `${c.line}:${c.text}`).sort();
    assert.deepEqual(actual, expected, path);
  }
});
