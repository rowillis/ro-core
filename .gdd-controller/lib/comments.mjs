// Process designer: Rodney Willis
// A comment tokenizer for JavaScript, TypeScript, JSX and TSX test files: every
// line and block comment, found in one pass that never strips types, or a
// refusal naming the first construct its rules do not decide. It exists for
// the test-file rule (plan 2026-09-outcomes-state-what-the-product-does-and-
// behavio.md §7): a test file carries no `governs:` comment of any form, so
// every comment has to be found, and nothing that only looks like one --
// string, template, regex, JSX text or attribute text -- may be taken for one.
//
// It is deliberately separate from lib/declarations.mjs's `lex`, which reads
// plain JavaScript for the splitter; the splitter is unchanged by this module.
// Pure: text in, comments or a refusal out, no I/O.
//
// THE TOKEN RULES. The operating envelope of GOAL-2026-09-tests-carry-
// verifies-only (ENV-test-file-tokens) judges this module against rules 1-6
// and nothing else. Everything the rules do not name is refused (rule 6).
//
// 1. `static`, `implements`, `interface`, `let`, `package`, `private`,
//    `protected`, `public` and the other strict-mode reserved words are
//    never DIVISION identifiers. `yield` and `await` are names in a CommonJS
//    or script file and keywords in a module, so they are on neither list. An identifier
//    is ASCII letters, digits, `_` and `$`, and `\uXXXX` / `\u{…}` escapes
//    of any length; a `\` in code that starts no such escape is refused.
//    Every construct is read whole, in place, never through a bounded slice.
// 2. Line ends are LF, CR, CRLF, U+2028 and U+2029. A line comment runs to
//    the line end; a block comment to its `*/`, and counts as `governs:` when
//    any of its lines, past `*` prefixes, starts with it. A string ends at its
//    quote or an unescaped line end (a backslash escapes one character, or a
//    CRLF pair). A template nests `${…}` code to any depth. A numeric literal
//    starts at a digit or at `.` followed by a digit and is read whole by its
//    grammar (hex, binary, octal, `_` separators, one fraction, exponent,
//    `n`). Multi-character punctuators (`...` `===` `!==` `**=` `<<=` `>>=`
//    `>>>=` `>>>` `&&=` `||=` `??=` `==` `!=` `<=` `>=` `<<` `>>` `&&` `||`
//    `??` `**` `+=` `-=` `*=` `%=` `&=` `|=` `^=` `=>` `?.` `++` `--`) are one
//    token each.
// 3. THE WHITELIST. A `/` that does not start a comment, or a `<`, is decided
//    only from the one significant token immediately before it -- no other
//    remembered context -- and only when that token is in one of two lists:
//    - DIVISION (a `/` divides, a `<` compares): an identifier that is not a
//      keyword; a property name right after `.` or `?.` (keyword or not); a
//      `#private` name; a numeric literal; the end of a string, template or
//      regex literal; `this` `super` `null` `true` `false`; a `]`; a `)` whose
//      `(` did not directly follow `if` `while` `for`, `for await` or `with`; and a
//      postfix `++` `--` or `!` (one right after a DIVISION token on the same
//      line: a TypeScript non-null `x!` or an update `x++`).
//    - EXPRESSION START (a `/` starts a regex; a `<` opens JSX or, in `.tsx`,
//      type parameters -- rule 5): the start of code; `(` `,` `=` `:` `[`
//      `;` `{` `?` `...` `=>` `~`; a `)` whose `(` directly followed `if`
//      `while` `for`, `for await` or `with`; a prefix `!` `++` `--` (one after an
//      expression-start token, or a DIVISION token on an earlier line); any
//      binary or assignment operator (`+ - * % ** & | ^ < > == != === !==
//      <= >= << >> >>> && || ?? in instanceof` and every `op=`); and the
//      keywords `return` `typeof` `void` `delete` `new` `in` `instanceof`
//      `case` `throw` `else` `do`.
// 4. `{` and `}` only nest: the scan counts them so a `${…}` or JSX `{…}`
//    container knows its end. A `(` records only whether `if` `while` `for`
//    or `with` came right before it, for rule 3's `)`.
// 5. JSX: in a `.js`, `.mjs`, `.cjs`, `.jsx` or `.tsx` file, a `<` after an
//    expression-start token opens an element when followed by a name or
//    `>`; in `.tsx`, `<T,>`, `<T extends …>` and `<T = …>` (comments allowed
//    between), and any `<` right after the keyword `extends`, open type
//    parameters instead, skipped to their `>`. In `.ts`, which has no JSX, a
//    `<` hides nothing and is always an operator, never decided. A tag's
//    attribute strings and its children text are text; `{…}` containers are
//    code; `</…>` and `/>` close.
// 6. Fail closed. The scan stops and refuses `test_file_unscannable`,
//    naming the line and the construct, for a `/` -- or, outside `.ts`, a
//    `<` -- whose preceding token is on neither list of rule 3: among them
//    `}`, `.`, `of`, `from`, `as`, `yield`, `await`, in a TypeScript file a
//    `>` `>>` or `>>>` (it may close type arguments), a closed JSX element, a `!` `++` `--`
//    after one of these, and keywords such as `if` `for` `while` `extends`
//    `default` `break` `continue` `export` `import` `function` `class`; for
//    a regex literal that reaches a line end unclosed; and for a non-ASCII
//    character in code that is not whitespace or a line end. A refusal is
//    correct behavior: it asks for the file to be written so the rules
//    decide it (parenthesize, split the line), never for a guess.

/** Keywords after which an expression starts (rule 3). */
// governs: B-647ba0be
const EXPRESSION_KEYWORDS = new Set([
  "return", "typeof", "void", "delete", "new", "in", "instanceof", "case", "throw", "else", "do",
]);

/** Reserved and contextual words that are never a DIVISION identifier (rule 3). */
// governs: B-647ba0be
const KEYWORDS = new Set([
  ...EXPRESSION_KEYWORDS, "yield", "await", "if", "for", "while", "with", "switch", "try", "catch", "finally", "function", "class",
  "const", "let", "var", "import", "export", "extends", "static", "break", "continue", "debugger", "default",
  "of", "from", "as", "implements", "interface", "package", "private", "protected", "public", "enum",
]);

/** Words that are values: DIVISION after them (rule 3). */
// governs: B-647ba0be
const VALUE_WORDS = new Set(["this", "super", "null", "true", "false"]);

/** Statement heads whose `( … )` is followed by a statement, not an operator (rule 3). */
// governs: B-647ba0be
const STATEMENT_PAREN_KEYWORDS = new Set(["if", "while", "for", "with"]);

/** Multi-character punctuators, longest first (rule 2). */
// governs: B-647ba0be
const MULTI_PUNCTUATORS = [
  ">>>=", "...", "===", "!==", "**=", "<<=", ">>=", ">>>", "&&=", "||=", "??=",
  "==", "!=", "<=", ">=", "<<", ">>", "&&", "||", "??", "**", "+=", "-=", "*=", "%=", "&=", "|=", "^=", "=>", "++", "--",
];

/** In TypeScript these may close type arguments (`Array<Set<T>>`), after which a `/` divides: neither list (rule 6). */
// governs: B-647ba0be
const TYPE_CLOSERS = new Set([">", ">>", ">>>"]);

/** Punctuators after which an expression starts (rule 3); all binary/assignment operators included. */
// governs: B-647ba0be
const EXPRESSION_START_PUNCTUATORS = new Set([
  "(", ",", "=", ":", "[", ";", "{", "?", "...", "=>", "~",
  "+", "-", "*", "%", "**", "&", "|", "^", "<", ">", "==", "!=", "===", "!==", "<=", ">=", "<<", ">>", ">>>",
  "&&", "||", "??", "+=", "-=", "*=", "%=", "**=", "&=", "|=", "^=", "<<=", ">>=", ">>>=", "&&=", "||=", "??=", "/=",
]);

/** A numeric literal (rule 2), sticky at the scan position. */
// governs: B-647ba0be
const NUMERIC_LITERAL = /0[xX][0-9a-fA-F_]+n?|0[bB][01_]+n?|0[oO][0-7_]+n?|[0-9][0-9_]*n|(?:[0-9][0-9_]*(?:\.[0-9_]*)?|\.[0-9][0-9_]*)(?:[eE][+-]?[0-9_]+)?/y;

/** A `\u` escape in an identifier (rule 1), sticky at the scan position, any length. */
// governs: B-647ba0be
const UNICODE_ESCAPE = /\\u(?:[0-9a-fA-F]{4}|\{[0-9a-fA-F]+\})/y;

/** A JS line terminator: LF, CR (alone or in CRLF), U+2028, U+2029 (rule 2). */
// governs: B-647ba0be
const LINE_TERMINATOR = /\r\n|[\n\r\u2028\u2029]/g;

/** Identifier start and continue (rule 1): ASCII only; `\u` escapes are read separately. */
// governs: B-647ba0be
const IDENT_START = /[A-Za-z_$]/;
// governs: B-647ba0be
const IDENT_PART = /[\w$]/;

/**
 * `{ comments, refusal }` for `text`: every comment as `{ line, end_line,
 * text, kind }` (`kind` `"line"` or `"block"`, lines 1-based), found by rules
 * 1-5 of the header above; or, under rule 6, `refusal: { line, construct }`
 * for the first construct those rules do not decide, with the comments found
 * before it. `options.typescript` marks a TS file and `options.jsx` a JSX
 * one (both for `.tsx`). Never throws.
 */
// governs: B-647ba0be
export function scanComments(text, options = {}) {
  const source = String(text);
  const jsxEnabled = options.jsx === true || options.typescript !== true;
  const tsxGenerics = options.jsx === true && options.typescript === true;
  const typeScript = options.typescript === true;
  const comments = [];
  const n = source.length;

  const lineStarts = [0];
  for (const match of source.matchAll(LINE_TERMINATOR)) lineStarts.push(match.index + match[0].length);
  const lineAt = (offset) => {
    let low = 0, high = lineStarts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (lineStarts[middle] <= offset) low = middle; else high = middle - 1;
    }
    return low + 1;
  };
  const isTerminator = (character) => character === "\n" || character === "\r" || character === "\u2028" || character === "\u2029";

  // Frames: code (a brace count), template, tag, children.
  const stack = [{ mode: "code", depth: 0, closer: null }];
  // The one significant token before the scan position, as rule 3's class:
  // "division", "expression", or "other" with a description for a refusal.
  let last = { kind: "expression", what: "the start of code", word: null };
  let lineEndSince = false;
  const statementParens = []; // for each open `(`: whether if/while/for/with came right before it

  const refuse = (at, construct) => ({ comments, refusal: { line: lineAt(at), construct } });
  const set = (kind, what, word = null) => { last = { kind, what, word }; lineEndSince = false; };
  /** Rule 3/6 for a `/` or `<` here: "division", "expression", or a refusal. */
  const decide = (at, symbol) => {
    if (last.kind === "other") return refuse(at, `a ${symbol} after ${last.what}, which the whitelist does not decide`);
    return last.kind;
  };
  /** Rule 3 for `!` `++` `--`: postfix (DIVISION) right after a DIVISION token on its line, prefix after an expression start. */
  const setUnary = (symbol) => {
    if (last.kind === "division" && !lineEndSince) set("division", `a postfix ${symbol}`);
    else if (last.kind === "other") set("other", `a ${symbol} after ${last.what}`);
    else set("expression", `a prefix ${symbol}`);
  };

  const escapeLength = (at) => (source[at + 1] === "\r" && source[at + 2] === "\n" ? 3 : 2);
  const skipString = (at, quote) => {
    let index = at + 1;
    while (index < n) {
      const character = source[index];
      if (character === "\\") { index += escapeLength(index); continue; }
      if (character === quote) return index + 1;
      if (isTerminator(character)) return index;
      index += 1;
    }
    return n;
  };
  const skipRegex = (at) => {
    let index = at + 1;
    let inClass = false;
    while (index < n && !isTerminator(source[index])) {
      const character = source[index];
      if (character === "\\") { if (isTerminator(source[index + 1] ?? "\n")) return -1; index += 2; continue; }
      if (character === "[") inClass = true;
      else if (character === "]") inClass = false;
      else if (character === "/" && !inClass) {
        index += 1;
        while (index < n && IDENT_PART.test(source[index])) index += 1;
        return index;
      }
      index += 1;
    }
    return -1;
  };
  const readComment = (at) => {
    if (source[at + 1] === "/") {
      let end = at + 2;
      while (end < n && !isTerminator(source[end])) end += 1;
      comments.push({ line: lineAt(at), end_line: lineAt(at), text: source.slice(at, end), kind: "line" });
      return end;
    }
    const close = source.indexOf("*/", at + 2);
    const end = close < 0 ? n : close + 2;
    comments.push({ line: lineAt(at), end_line: lineAt(Math.max(at, end - 1)), text: source.slice(at, end), kind: "block" });
    return end;
  };
  const skipTrivia = (at) => {
    let index = at;
    while (index < n) {
      if (/\s/.test(source[index])) { index += 1; continue; }
      if (source[index] === "/" && source[index + 1] === "/") { while (index < n && !isTerminator(source[index])) index += 1; continue; }
      if (source[index] === "/" && source[index + 1] === "*") { const close = source.indexOf("*/", index + 2); index = close < 0 ? n : close + 2; continue; }
      break;
    }
    return index;
  };
  const identifierEnd = (at) => {
    let index = at;
    while (index < n) {
      if (source[index] === "\\" && source[index + 1] === "u") {
        UNICODE_ESCAPE.lastIndex = index;
        const escape = UNICODE_ESCAPE.exec(source);
        if (!escape) break;
        index += escape[0].length;
        continue;
      }
      if (index === at ? IDENT_START.test(source[index]) : IDENT_PART.test(source[index])) { index += 1; continue; }
      break;
    }
    return index;
  };
  const isTsxGeneric = (at) => {
    if (!tsxGenerics) return false;
    let index = skipTrivia(at + 1);
    let end = identifierEnd(index);
    if (end === index) return false;
    if (source.slice(index, end) === "const") { index = skipTrivia(end); end = identifierEnd(index); if (end === index) return false; }
    index = skipTrivia(end);
    if (source[index] === ",") return true;
    if (source[index] === "=" && source[index + 1] !== ">") return true;
    return /^extends\b/.test(source.slice(index, index + 8));
  };
  const skipTemplate = (at) => {
    let index = at + 1;
    while (index < n) {
      const character = source[index];
      if (character === "\\") { index += escapeLength(index); continue; }
      if (character === "`") return index + 1;
      if (character === "$" && source[index + 1] === "{") { index = skipBalanced(index + 1); continue; }
      index += 1;
    }
    return n;
  };
  const skipBalanced = (at) => {
    let depth = 0;
    let index = at;
    while (index < n) {
      const character = source[index];
      if (character === "\"" || character === "'") { index = skipString(index, character); continue; }
      if (character === "`") { index = skipTemplate(index); continue; }
      if (character === "/" && (source[index + 1] === "/" || source[index + 1] === "*")) { index = readComment(index); continue; }
      if (character === "{") depth += 1;
      else if (character === "}") { depth -= 1; if (depth === 0) return index + 1; }
      index += 1;
    }
    return n;
  };
  const skipAngles = (at) => {
    let depth = 0;
    let index = at;
    while (index < n) {
      const character = source[index];
      if (character === "\"" || character === "'") { index = skipString(index, character); continue; }
      if (character === "`") { index = skipTemplate(index); continue; }
      if (character === "/" && (source[index + 1] === "/" || source[index + 1] === "*")) { index = readComment(index); continue; }
      if (character === "<") depth += 1;
      else if (character === ">" && source[index - 1] !== "=") { depth -= 1; if (depth === 0) return index + 1; }
      index += 1;
    }
    return n;
  };
  const afterElement = () => { if (stack[stack.length - 1].mode === "code") set("other", "a closed JSX element"); };

  let index = 0;
  if (source.startsWith("#!")) while (index < n && !isTerminator(source[index])) index += 1;
  while (index < n) {
    const frame = stack[stack.length - 1];
    const character = source[index];

    if (frame.mode === "template") {
      if (character === "\\") { index += escapeLength(index); continue; }
      if (character === "`") { stack.pop(); set("division", "a template's end"); index += 1; continue; }
      if (character === "$" && source[index + 1] === "{") {
        stack.push({ mode: "code", depth: 0, closer: "template" });
        set("expression", "${");
        index += 2;
        continue;
      }
      index += 1;
      continue;
    }

    if (frame.mode === "tag") {
      if (character === "/" && source[index + 1] === ">") { stack.pop(); index += 2; afterElement(); continue; }
      if (character === ">") { frame.mode = "children"; index += 1; continue; }
      if (character === "\"" || character === "'") {
        const close = source.indexOf(character, index + 1);
        index = close < 0 ? n : close + 1;
        continue;
      }
      if (character === "/" && (source[index + 1] === "/" || source[index + 1] === "*")) { index = readComment(index); continue; }
      if (character === "{") { stack.push({ mode: "code", depth: 0, closer: "container" }); set("expression", "{"); index += 1; continue; }
      index += 1;
      continue;
    }

    if (frame.mode === "children") {
      if (character === "{") { stack.push({ mode: "code", depth: 0, closer: "container" }); set("expression", "{"); index += 1; continue; }
      if (character === "<" && source[index + 1] === "/") {
        const close = source.indexOf(">", index);
        stack.pop();
        index = close < 0 ? n : close + 1;
        afterElement();
        continue;
      }
      if (character === "<") { stack.push({ mode: "tag" }); index += 1; continue; }
      index += 1;
      continue;
    }

    // ---- code ----
    if (/\s/.test(character)) { if (isTerminator(character)) lineEndSince = true; index += 1; continue; }
    if (character === "/" && (source[index + 1] === "/" || source[index + 1] === "*")) {
      const start = index;
      index = readComment(index);
      if (/[\n\r\u2028\u2029]/.test(source.slice(start, index))) lineEndSince = true;
      continue;
    }
    if (character === "\"" || character === "'") { index = skipString(index, character); set("division", "a string's end"); continue; }
    if (character === "`") { stack.push({ mode: "template" }); index += 1; continue; }
    if (character === "/") {
      const kind = decide(index, "/");
      if (typeof kind !== "string") return kind;
      if (kind === "expression") {
        const end = skipRegex(index);
        if (end < 0) return refuse(index, `a regex literal after ${last.what} that reaches a line end unclosed`);
        index = end;
        set("division", "a regex literal's end");
        continue;
      }
      const operator = source[index + 1] === "=" ? "/=" : "/";
      index += operator.length;
      set("expression", operator);
      continue;
    }
    if (character === "<" && jsxEnabled && !source.startsWith("<<", index) && !source.startsWith("<=", index)) {
      if (tsxGenerics && last.word === "extends" && last.kind === "other") { index = skipAngles(index); set("expression", "a type parameter list"); continue; }
      const kind = decide(index, "<");
      if (typeof kind !== "string") return kind;
      if (kind === "expression" && isTsxGeneric(index)) { index = skipAngles(index); set("expression", "a type parameter list"); continue; }
      if (kind === "expression" && /[A-Za-z_$>]/.test(source[index + 1] || "")) { stack.push({ mode: "tag" }); index += 1; continue; }
      index += 1;
      set("expression", "<");
      continue;
    }
    if (character.charCodeAt(0) > 0x7f) {
      return refuse(index, `a non-ASCII character (U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}) in code`);
    }
    if (character === "?" && source[index + 1] === "." && !/[0-9]/.test(source[index + 2] || "")) { index += 2; set("other", "?.", "."); continue; }
    const punctuator = MULTI_PUNCTUATORS.find((candidate) => source.startsWith(candidate, index));
    if (punctuator) {
      index += punctuator.length;
      if (punctuator === "++" || punctuator === "--") { setUnary(punctuator); continue; }
      if (typeScript && TYPE_CLOSERS.has(punctuator)) set("other", `a ${punctuator}, which may close type arguments`, punctuator);
      else if (EXPRESSION_START_PUNCTUATORS.has(punctuator)) set("expression", punctuator);
      else set("other", `a ${punctuator}`, punctuator);
      continue;
    }
    if (/[0-9]/.test(character) || (character === "." && /[0-9]/.test(source[index + 1] || ""))) {
      NUMERIC_LITERAL.lastIndex = index;
      const literal = NUMERIC_LITERAL.exec(source);
      index += literal ? literal[0].length : 1;
      set("division", "a numeric literal");
      continue;
    }
    if (character === "#" && (IDENT_START.test(source[index + 1] || "") || source[index + 1] === "\\")) {
      const end = identifierEnd(index + 1);
      if (end === index + 1) return refuse(index, "a # the rules do not read as a private name");
      index = end;
      set("division", "a #private name");
      continue;
    }
    if (IDENT_START.test(character) || (character === "\\" && source[index + 1] === "u")) {
      const end = identifierEnd(index);
      if (end === index) return refuse(index, "a \\ the rules do not read as a \\u escape");
      const word = source.slice(index, end);
      const member = last.word === ".";
      index = end;
      if (word === "await" && last.kind === "other" && last.word === "for") set("other", "the keyword for await", "for");
      else if (member || VALUE_WORDS.has(word) || !KEYWORDS.has(word)) set("division", member ? "a property name" : `the name ${word}`, word);
      else if (EXPRESSION_KEYWORDS.has(word)) set("expression", `the keyword ${word}`, word);
      else set("other", `the keyword ${word}`, word);
      continue;
    }
    if (character === "\\") return refuse(index, "a \\ the rules do not read as a \\u escape");
    if (character === "(") {
      statementParens.push(last.kind === "other" && STATEMENT_PAREN_KEYWORDS.has(last.word));
      index += 1;
      set("expression", "(");
      continue;
    }
    if (character === ")") {
      const afterStatementHead = statementParens.pop() === true;
      index += 1;
      if (afterStatementHead) set("expression", "a ) whose ( followed if, while, for or with");
      else set("division", ")");
      continue;
    }
    if (character === "]") { index += 1; set("division", "]"); continue; }
    if (character === "{") { frame.depth += 1; index += 1; set("expression", "{"); continue; }
    if (character === "}") {
      if (frame.depth === 0 && frame.closer !== null) {
        stack.pop();
        index += 1;
        continue;
      }
      frame.depth = Math.max(0, frame.depth - 1);
      index += 1;
      set("other", "a }");
      continue;
    }
    if (character === "!") {
      index += 1;
      setUnary("!");
      continue;
    }
    if (character === ".") { index += 1; set("other", "a .", "."); continue; }
    index += 1;
    if (typeScript && TYPE_CLOSERS.has(character)) set("other", `a ${character}, which may close type arguments`, character);
    else if (EXPRESSION_START_PUNCTUATORS.has(character)) set("expression", character);
    else set("other", `a ${character}`, character);
  }
  const open = stack.findLast((frame) => frame.mode !== "code");
  if (open) return refuse(n, open.mode === "template" ? "a template literal still open at the end of the file" : "a JSX element still open at the end of the file");
  return { comments, refusal: null };
}

/**
 * The comment's own lines with its opener, closer and `*` line prefixes
 * removed, each trimmed: `/** … * governs: none … *\/` reads as
 * `["…", "governs: none", "…"]`, a line comment as its one text.
 */
// governs: B-647ba0be
export function commentBodyLines(comment) {
  if (comment.kind === "line") return [comment.text.replace(/^\/\/+/, "").trim()];
  return comment.text
    .replace(/^\/\*+/, "")
    .replace(/\*+\/$/, "")
    .split(/\r\n|[\n\r\u2028\u2029]/)
    .map((line) => line.replace(/^\s*\*+(?!\/)/, "").trim());
}
