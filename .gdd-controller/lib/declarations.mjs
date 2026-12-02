// Process designer: Rodney Willis
// Splits a JS file into its top-level declarations, character by character,
// so behavior anchors and change detection can work at declaration grain
// instead of file grain. See .gdd/plans/2026-09-every-behavior-anchored-and-
// consistent-and-close.md, section "S1 -- The splitter: lib/declarations.mjs".
//
// This module never evaluates code (vm.Script compile only), never throws on
// bad input, and never returns a partial split: splitDeclarations() always
// returns either { ok: true, declarations, header, header_anchors } or { ok: false, reason,
// detail }.
import { extname } from "node:path";
import vm from "node:vm";
// Namespace import, not a named one: a named import of an export that
// node:module does not yet have fails while the module graph links, before
// gdd.mjs's own floor check (SC-0010) ever runs -- so a runtime below the
// floor would see a raw SyntaxError instead of the controller's refusal. A
// namespace import of a builtin always links; stripTypeScript reads
// stripTypeScriptTypes off of it at call time and fails loudly if the
// runtime is missing it.
// governs: B-b5eea59e
import * as nodeModule from "node:module";

// governs: B-b5eea59e
const SPLITTABLE_EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);

// A TypeScript file is read by first stripping its type syntax to whitespace
// (see stripTypeScript below) and then running the same lexer, classifier and
// compile check as JS.
// governs: B-b5eea59e
const TYPESCRIPT_EXTENSIONS = new Set([".ts", ".mts", ".cts"]);

// Neither the type stripper nor V8 accepts JSX, so these get their own
// reason instead of being run through either.
// governs: B-b5eea59e
const JSX_EXTENSIONS = new Set([".jsx", ".tsx"]);

// Text of the message node emits its ExperimentalWarning with. Used to
// identify -- and only ever drop -- that specific warning; any other warning
// the stripper might one day emit is passed through.
// governs: B-b5eea59e
const TYPE_STRIPPING_WARNING_TEXT = "stripTypeScriptTypes";

// governs: B-d0d407b5
const REGEX_AFTER_WORD = new Set([
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void",
  "throw", "case", "do", "else", "yield", "await",
]);

// A callee immediately followed by "(" and a string literal reads like
// `call <callee> <literal>` unless the callee is a reserved word -- otherwise
// `if ("x" === y)` would be misnamed `call if x`.
// governs: B-6791ccc8
const RESERVED_WORDS = new Set([
  "break", "case", "catch", "class", "const", "continue", "debugger",
  "default", "delete", "do", "else", "export", "extends", "finally", "for",
  "function", "if", "import", "in", "instanceof", "let", "new", "of",
  "return", "super", "switch", "this", "throw", "try", "typeof", "var",
  "void", "while", "with", "yield", "await", "async", "static", "get", "set",
]);

// governs: B-6791ccc8
const GOVERNS_LINE = /^\/\/\s*governs:\s*(.*)$/;
// governs: B-6791ccc8
const VERIFIES_LINE = /^\/\/\s*verifies:\s*(.*)$/;
// governs: B-6791ccc8
const ID_LIST = /^B-[0-9a-f]{8}(?:\s*,\s*B-[0-9a-f]{8})*$/;
// governs: B-6791ccc8
const CALL_HEAD = /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\(\s*(['"])((?:\\.|(?!\2)[^\\])*)\2/;

// Identifier start/continue by the real Unicode rules, not `\w` plus "any
// byte over 127" -- the latter treats type-stripping's placeholder
// whitespace (U+2002 EN SPACE, U+00A0 NBSP, ...) as identifier characters,
// which silently glues the declaration after it onto the one before.
// governs: B-d0d407b5
const ID_START_RE = /[\p{ID_Start}$_]/u;
// governs: B-d0d407b5
const ID_CONTINUE_RE = /[\p{ID_Continue}$_\u200C\u200D]/u;
// The same set as regex-fragment source, for the keyword tests below that
// need "this keyword is not continued by an identifier character" -- `const`
// but not `const\u03C0`, `from` but not `fromage`. ASCII `\b` cannot say that:
// `\w` does not contain `\u03C0`, so `const\b` matched the `const` prefix of the
// identifier `const\u03C0`. Every regex built from this MUST carry the `u` flag.
// governs: B-d0d407b5
const NOT_ID_CONTINUE = "(?![\\p{ID_Continue}$_\\u200C\\u200D])";

// The Unicode whitespace set: \u0009 \u000B \u000C \u0020 \u00A0 \u1680
// \u2000-\u200A \u202F \u205F \u3000 and \uFEFF -- `\s` in a JS regex does
// not cover all of it, and U+FEFF is whitespace in source text even though
// `\s` does not match it at all.
// governs: B-d0d407b5
const JS_WHITESPACE_RE = /[\t\v\f \u00A0\u1680\u2000-\u200A\u202F\u205F\u3000\uFEFF]/;

// A `\r` not immediately followed by `\n`, or a U+2028/U+2029 line
// separator, is a line terminator this module cannot safely track: line
// numbers throughout this file come from `text.split("\n")`, so a boundary
// the lexer counted but that split did not would desync every line number
// after it. Refusing the split is the safe direction -- see splitDeclarations.
// governs: B-d0d407b5
const UNSUPPORTED_LINE_TERMINATOR = /\r(?!\n)|[\u2028\u2029]/;

// A `(` immediately preceded by one of these keywords is a control head --
// `if (`, `while (`, `for (`, `with (` -- whose closing `)` is followed by a
// statement, so a `/` right after it may still open a regex.
// governs: B-d0d407b5
const CONTROL_KEYWORDS = new Set(["if", "while", "for", "with"]);

// A block head -- if/while/for/switch/catch/with -- whose `)` is followed
// by `{` opens an ordinary block, not a function body: a `var` inside it
// still hoists out to module scope. This is deliberately wider than
// CONTROL_KEYWORDS above (which is only about regex-vs-division), because
// here a false "this is a block, not a function" costs nothing (the `var`
// gets flagged either way is the safe direction) while the reverse -- a
// function body mistaken for a plain block -- is what must not happen.
// governs: B-d0d407b5
const BLOCK_HEAD_KEYWORDS = new Set(["if", "while", "for", "switch", "catch", "with"]);

// No valid initializer or default value can hold one of these at its own
// top level -- each always starts a new statement. `readVariableBinds`'s
// `skipValue` uses this to stop, marking the declarator list incomplete,
// rather than silently swallowing a second, semicolon-free statement.
// governs: B-ddd61c99
const DECLARATION_START_WORDS = new Set(["const", "let", "var", "function", "class"]);

/**
 * A single character-level pass over the text. Keeps a stack of frames (code,
 * string, template, regex are handled inline rather than as frames) and
 * records, for every line: whether it starts at top level, what its first
 * token is, and the last significant top-level token before it. It also
 * records every identifier token and every line comment, each with its
 * character offset and 0-based line number.
 *
 * Never throws. An unterminated string, template, comment or regex, or an
 * unbalanced bracket, is reported as a failure with the offset where it was
 * found -- not thrown, so a caller can fail the split cleanly.
 *
 * It also records every top-level-meaningful punctuation character reached
 * while scanning ordinary code -- brackets and the separators a binding
 * pattern is made of (`, = : .`) -- with its offset, so a binder can walk a
 * declaration's structure (bracket depth, declarator boundaries, pattern
 * shape) from real token positions instead of a regex over raw text, which
 * would also match a name inside a string or comment.
 *
 * It also records the real extent of everything that is NOT executable
 * code, beyond the `strings` and line `comments` used elsewhere in this
 * file: `blockComments` (a `/* ... *\/`, kept apart from `comments` so
 * nothing already reading that array changes behavior), `regexes` (every
 * regex literal), and `templateText` (every stretch of literal TEXT inside
 * a template -- never the code inside its `${ ... }`, which stays live).
 * These three exist for exactly one consumer -- `lib/narrowing.mjs`'s
 * shadow/write masking (B-18abff70) -- which blanks all of it before
 * running any keyword or write-pattern scan, so a `let`/`function`/`catch`
 * spelled inside a string, comment, regex, or template text can never be
 * mistaken for real code.
 *
 * Exported so `lib/narrowing.mjs` can find the real brace boundaries of a
 * single declaration's text, and mask everything that is not code, from
 * this ONE lexer's own single scan (block-scoped shadowing, B-18abff70)
 * instead of re-deriving string/template/comment/regex skipping with a
 * second, drifting copy of this same scan.
 */
// governs: B-6791ccc8, B-d0d407b5, B-18abff70
export function lex(src) {
  const frames = [{ type: "code", depth: 0 }];
  const n = src.length;
  let i = 0, line = 0, regexOK = true, lastSig = "START";
  let lastWord = null;
  const parenStack = [];
  // Tracks, for every currently-open `{`, whether it opens a plain BLOCK
  // (an if/while/for/switch/catch/with/else/do/try/finally body, or a bare
  // `{ }` block -- prevSig `;`, `}`, `)`, "START", or one of those leading
  // words) or an EXPRESSION brace -- an object literal, or a function/class
  // body actually reached in expression position -- where an expression
  // was expected, not a statement (prevSig `=`, `(`, `,`, `:`, `[`, `.`, an
  // operator, or a keyword out of OBJECT_TRIGGER_WORDS below). Both what
  // regexOK becomes at the matching `}` and what sig THAT `}` itself
  // records depend on this: a block's `}` leaves regexOK true and records
  // sig "}" (a fresh statement, possibly a regex literal, may follow, and
  // the declaration-start rule may treat it as unambiguous -- nothing can
  // continue a completed declaration or block), exactly as before; an
  // expression brace's `}` leaves regexOK false and records sig "x" (an
  // operand, exactly like a `)` or `]` closing a call or index) -- so `/`
  // right after `{}` used as a value (`var r = {} / 1, port = 2 / 3`) is
  // division, not a regex that swallows the rest of the line, AND a
  // following continuation (`var a = {}\n+ 2`, `var a = {}\n[0]`) is
  // recognized as ambiguous instead of silently starting a new,
  // unconnected piece. Getting an ambiguous case wrong toward BLOCK (this
  // function's default when no trigger applies) only costs the same
  // pre-fix behavior for every `}` -- never a new silent drop -- so an
  // unrecognized shape stays BLOCK.
  const braceKindStack = [];
  const OBJECT_TRIGGER_SIGS = new Set(["=", "(", ",", ":", "[", ".", "+", "-", "*", "/", "%", "<", ">", "&", "|", "^", "!", "~", "?"]);
  // A bare identifier/keyword can sit directly before `{` for a handful of
  // reasons: `else`/`do`/`try`/`finally` (all block-introducing, so NOT
  // here) versus these, which all put `{` in expression position --
  // `return`/`throw`'s value, `typeof`/`void`/`delete`/`await`/`yield`'s
  // operand, a `case`/`in`/`of` clause's operand, or `new`'s target.
  const OBJECT_TRIGGER_WORDS = new Set(["return", "throw", "typeof", "void", "delete", "await", "yield", "case", "in", "of", "new"]);
  // One entry per `function`/`class` keyword seen (not a property name)
  // that has not yet reached its own body -- whether IT sits in expression
  // position, computed from the sig/word right before the keyword itself,
  // the same way any other `{` is classified. Consumed by the very next
  // `{`, which -- since nothing but an optional name, generalizations
  // (`*`), parameters, or an `extends` clause can appear in between -- is
  // that construct's own body. `function () {} / 2` and `class {} / 2`
  // (an anonymous function/class expression) need this: their own body
  // brace is otherwise preceded by `)` or an identifier exactly the way a
  // DECLARATION's is, with nothing to tell expression and declaration
  // position apart without looking back to the keyword itself.
  const pendingCallableExpr = [];
  const idents = [];
  const info = [];
  const comments = [];
  const puncts = [];
  const strings = [];
  // Block comments, and every regex literal, and every stretch of literal
  // TEXT inside a template (never the code inside its `${ ... }`) -- kept
  // separate from `comments`/`strings` rather than folded in, so nothing
  // that already reads those two arrays (collectAnchors, the import/export
  // clause-confidence checks, classifyDeclaration) changes behavior. These
  // three exist for one consumer: lib/narrowing.mjs's shadow/write masking
  // (B-18abff70), which needs the real extent of everything that is not
  // executable code, from this lexer's own single scan, rather than a
  // second regex-driven guess at where a string/comment/regex/template
  // begins and ends.
  // governs: B-18abff70
  const blockComments = [];
  // governs: B-18abff70
  const regexes = [];
  // governs: B-18abff70
  const templateText = [];
  const atTop = () => frames.length === 1 && frames[0].depth === 0;
  const startLine = () => { info[line] = { atTop: atTop(), first: null, prevSig: lastSig, firstSig: undefined }; };
  const markFirst = (kind) => { if (info[line].first === null) info[line].first = kind; };
  const newline = () => { line++; startLine(); };
  // Every top-level significant token updates `lastSig`, the running value
  // the next line's `prevSig` is captured from. It also records, once per
  // line, the FIRST such token reached -- `firstSig` -- which a comment
  // does not touch (comments never call `sig`), so a line whose first
  // token is a comment but which later holds real code still gets that
  // code's own sig recorded here, not left undefined.
  const sig = (token) => {
    if (frames.length !== 1) return;
    lastSig = token;
    if (info[line].firstSig === undefined) info[line].firstSig = token;
  };
  startLine();
  if (src.startsWith("#!")) { markFirst("comment"); while (i < n && src[i] !== "\n") i++; }
  while (i < n) {
    const frame = frames[frames.length - 1];
    const c = src[i];
    if (frame.type === "template") {
      if (info[line].first === null) info[line].first = "inlit";
      if (c === "\\") { if (src[i + 1] === "\n") { i += 2; newline(); } else i += 2; continue; }
      // `frame.textStart` tracks the start of the literal-text run currently
      // open in THIS template frame -- reset every time a `${` suspends it
      // for nested code and every time that code's matching `}` resumes it,
      // so a closing backtick or a fresh `${` always closes exactly the text
      // since the last resumption, never text belonging to a sibling `${...}`
      // or an outer template.
      if (c === "`") { templateText.push({ start: frame.textStart, end: i }); frames.pop(); i++; regexOK = false; sig("x"); continue; }
      if (c === "$" && src[i + 1] === "{") {
        templateText.push({ start: frame.textStart, end: i });
        frames.push({ type: "code", depth: 0, fromTemplate: true });
        i += 2; regexOK = true; continue;
      }
      if (c === "\n") { i++; newline(); continue; }
      i++; continue;
    }
    if (c === "\n") { i++; newline(); continue; }
    if (c === "\r") { i++; continue; } // part of CRLF; a lone \r was already refused before lexing began.
    if (JS_WHITESPACE_RE.test(c)) { i++; continue; }
    if (c === "/" && src[i + 1] === "/") {
      markFirst("comment");
      const start = i;
      while (i < n && src[i] !== "\n") i++;
      comments.push({ pos: start, end: i, line, text: src.slice(start, i).replace(/\r$/, "") });
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      markFirst("comment");
      const blockStart = i, blockStartLine = line;
      const end = src.indexOf("*/", i + 2);
      if (end < 0) return { ok: false, message: "unterminated block comment", offset: i };
      for (let k = i; k < end; k++) if (src[k] === "\n") { newline(); markFirst("comment"); }
      i = end + 2;
      blockComments.push({ pos: blockStart, end: i, line: blockStartLine, text: src.slice(blockStart, i) });
      continue;
    }
    if (c === "'" || c === '"') {
      markFirst("code");
      const stringStart = i;
      let k = i + 1;
      while (k < n && src[k] !== c) {
        if (src[k] === "\\") {
          if (src[k + 1] === "\n") { k += 2; newline(); info[line].first = "inlit"; continue; }
          if (src[k + 1] === "\r" && src[k + 2] === "\n") { k += 3; newline(); info[line].first = "inlit"; continue; }
          k += 2; continue;
        }
        if (src[k] === "\n") return { ok: false, message: "unterminated string", offset: i };
        k++;
      }
      if (k >= n) return { ok: false, message: "unterminated string", offset: i };
      strings.push({ pos: stringStart, end: k + 1, value: src.slice(stringStart + 1, k) });
      i = k + 1; regexOK = false; sig("x"); continue;
    }
    // `sig("\`")` fires while still at the outer frame (before the push
    // below moves into the template frame), purely so a line that OPENS
    // with a backtick records that as its `firstSig` -- a tagged template
    // continuing the previous line (`tag\n\`str\``) must never be read as
    // starting a fresh declaration. Nothing inside the template can ever
    // reach `sig` again until it closes (frames.length > 1 throughout), so
    // this has no other effect on `lastSig`.
    if (c === "`") {
      markFirst("code"); sig("`");
      const templateFrame = { type: "template" };
      frames.push(templateFrame);
      i++;
      templateFrame.textStart = i;
      continue;
    }
    if (c === "/") {
      markFirst("code");
      if (regexOK) {
        const regexStart = i;
        let k = i + 1, inClass = false;
        while (k < n) {
          const d = src[k];
          if (d === "\\") { k += 2; continue; }
          if (d === "\n") return { ok: false, message: "unterminated regex", offset: i };
          if (inClass) { if (d === "]") inClass = false; } else if (d === "[") inClass = true; else if (d === "/") break;
          k++;
        }
        if (k >= n) return { ok: false, message: "unterminated regex", offset: i };
        k++; while (k < n && /[A-Za-z]/.test(src[k])) k++;
        regexes.push({ pos: regexStart, end: k });
        i = k; regexOK = false; sig("x"); continue;
      }
      i++; regexOK = true; sig("/"); continue;
    }
    if (c === "{" || c === "(" || c === "[") {
      markFirst("code");
      puncts.push({ char: c, pos: i });
      if (c === "(") { parenStack.push(CONTROL_KEYWORDS.has(lastWord)); lastWord = null; }
      if (c === "{") {
        let isObject;
        if (pendingCallableExpr.length) {
          isObject = pendingCallableExpr.pop();
        } else if (lastSig === ")" || lastSig === ";" || lastSig === "}" || lastSig === "START") {
          isObject = false;
        } else if (lastSig === "x") {
          // Anything else here (a class name with no pending entry, a rare
          // malformed shape) defaults BLOCK.
          isObject = OBJECT_TRIGGER_WORDS.has(lastWord);
        } else {
          isObject = OBJECT_TRIGGER_SIGS.has(lastSig);
        }
        braceKindStack.push(isObject);
      }
      frame.depth++; i++; regexOK = true; sig(c); continue;
    }
    if (c === "}" || c === ")" || c === "]") {
      markFirst("code");
      if (c === "}" && frame.fromTemplate && frame.depth === 0) {
        frames.pop();
        i++;
        // Back in the enclosing template frame: a fresh literal-text run
        // starts right where the substitution's `}` ended.
        frames[frames.length - 1].textStart = i;
        continue;
      }
      puncts.push({ char: c, pos: i });
      frame.depth--;
      if (frame.depth < 0) return { ok: false, message: `unbalanced ${c}`, offset: i };
      i++;
      let sigToken = c;
      if (c === ")") {
        regexOK = !!parenStack.pop();
      } else if (c === "]") {
        regexOK = false;
      } else {
        const wasObject = braceKindStack.length ? braceKindStack.pop() : false;
        regexOK = !wasObject;
        // An expression brace's `}` is an operand, same as a `)` or `]`
        // closing a call or index -- recorded as "x" so both the
        // declaration-start rule's continuation check and the next line's
        // prevSig treat it exactly like any other operand-ending token.
        if (wasObject) sigToken = "x";
      }
      sig(sigToken); continue;
    }
    if (ID_START_RE.test(c)) {
      markFirst("code");
      let k = i + 1;
      while (k < n && ID_CONTINUE_RE.test(src[k])) k++;
      const word = src.slice(i, k);
      idents.push({ name: word, pos: i });
      // A word directly after `.` or `?.` is a property name, never a real
      // keyword use -- `stats.in++` must read `in` as an operand (ending
      // the statement, not opening a regex position), even though `in`
      // itself sits in REGEX_AFTER_WORD, and `obj.if(x)` must not make the
      // following `(` look like an `if` head's paren.
      const isPropertyName = lastSig === ".";
      if (!isPropertyName && (word === "function" || word === "class")) {
        const isExpr = OBJECT_TRIGGER_SIGS.has(lastSig) || (lastSig === "x" && OBJECT_TRIGGER_WORDS.has(lastWord));
        pendingCallableExpr.push(isExpr);
      }
      regexOK = isPropertyName ? false : REGEX_AFTER_WORD.has(word);
      lastWord = isPropertyName ? null : word;
      i = k; sig("x"); continue;
    }
    if (/[0-9]/.test(c)) { markFirst("code"); let k = i + 1; while (k < n && /[\w.]/.test(src[k])) k++; i = k; regexOK = false; lastWord = null; sig("x"); continue; }
    // `++`/`--` is recorded as one token, not two `+`/`-` puncts, because
    // whether it ends a statement depends on which side of an operand it
    // falls on. `regexOK` already tracks exactly that distinction for
    // regex-vs-division: false means the token just finished (an
    // identifier, `)`, `]`, a literal) is an operand, so this pair is
    // postfix and the statement can end right after it -- recorded as sig
    // "x", same as any other operand-ending token, so a line that follows a
    // bare `count++` is correctly seen as starting a new declaration rather
    // than folded into it as an open expression. `regexOK` true means the
    // previous token left an operand expected (an operator, `(`, `,`, `=`,
    // the start of the file, ...), so this pair is prefix and stays open,
    // exactly like the single `+`/`-` fallback below already treats it.
    if ((c === "+" && src[i + 1] === "+") || (c === "-" && src[i + 1] === "-")) {
      markFirst("code");
      puncts.push({ char: c, pos: i });
      puncts.push({ char: c, pos: i + 1 });
      const isPostfix = !regexOK;
      i += 2;
      lastWord = null;
      if (isPostfix) { regexOK = false; sig("x"); } else { regexOK = true; sig(c); }
      continue;
    }
    markFirst("code"); puncts.push({ char: c, pos: i }); i++; regexOK = true; lastWord = null; sig(c); continue;
  }
  if (frames.length !== 1) return { ok: false, message: "unterminated template literal", offset: n };
  if (frames[0].depth !== 0) return { ok: false, message: `unbalanced at end of file (depth ${frames[0].depth})`, offset: n };
  return { ok: true, info, idents, comments, puncts, strings, blockComments, regexes, templateText };
}

// governs: none
function extensionOf(path) {
  return extname(String(path || "")).toLowerCase();
}

/**
 * The modifiers TypeScript accepts at the head of a constructor parameter,
 * each of which turns that parameter into a parameter property. The type
 * stripper's strip mode refuses a file carrying one ("TypeScript parameter
 * property is not supported in strip-only mode"), and node exposes no other
 * mode, so they are blanked here before stripping.
 */
// governs: B-b5eea59e
const PARAMETER_PROPERTY_MODIFIERS = new Set(["private", "public", "protected", "readonly", "override"]);

/**
 * The tokens after which a `/` opens a regular expression rather than
 * dividing: the start of the text, an opening bracket, an operator, a
 * separator, or a keyword that takes an expression.
 */
// governs: B-b5eea59e
const REGEX_PRECEDERS = new Set(["", "(", "[", "{", "}", ";", ",", "=", ":", "?", "!", "&", "|", "+", "-", "*", "%", "<", ">", "~", "^",
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await",
  "default", // `export default /re/` exports an expression
  "...", // a spread takes an expression: `[.../re/.exec(s)]`
  "extends", // a heritage clause takes an expression: `class C extends /re/ {}`
  "break", "continue", "debugger", // a statement these end is followed by a new one: `break` newline `/re/.test(s)`
  "control)", // the `)` closing the head of an if, while, for or with: `if (x) /re/.test(s)`
  "=>"]); // an arrow whose body is an expression: `() => /re/.test(s)`

/**
 * Blanks, to spaces, every accessibility modifier at the head of a parameter
 * in a class constructor's parameter list, so `constructor(private x: T)`
 * reads `constructor(        x: T)` -- same length, every newline where it
 * was -- and the type stripper accepts it.
 *
 * The text is walked once as a token stream: strings, template literals,
 * comments and regular expressions are stepped over, and every brace is
 * pushed as a class body or a block. A brace is a class body when the `class`
 * keyword (not a property name after `.`) was the last thing that could open
 * one and no parenthesis, bracket or angle bracket opened since it is still
 * open, so `extends mixin({})` and a `class:` key in an object literal open
 * blocks. Only a `constructor` whose innermost brace is a class body, that
 * is followed by `(`, and that stands in member position -- the last
 * significant token before it was `{`, `}`, `;`, a decorator, `static`, or
 * an accessibility modifier, comments not counting -- opens a parameter
 * list, which the same walk continues through up to the matching
 * parenthesis; a method named `constructor` in an object literal is left
 * alone and the stripper refuses it as it should. Inside the list, only a
 * modifier word standing where a parameter begins (right after the `(` or a
 * top-level `,`, after any whitespace or decorator) is blanked; strings,
 * template literals and comments inside a default value are stepped over,
 * so a modifier word inside one is left alone, a class expression inside
 * one is a class like any other (its own constructor's list is walked), and
 * a modifier word anywhere else in the file -- an identifier, a `readonly`
 * in a type annotation -- is never touched. The blanked text is only ever
 * the analysis text: each declaration keeps its original text.
 */
// governs: B-b5eea59e
function blankParameterProperties(text) {
  const chars = text.split("");
  const braces = []; // one entry per open brace: "class" for a class body, "block" otherwise, "template" for a substitution
  // Class headings whose body brace has not arrived, innermost last: a class
  // expression inside another class's extends clause is its own heading.
  const headings = []; // { nesting, parens, braces, expression }: brackets opened since the keyword, the brace depth at it, and whether the class is an expression
  const valueClassBodies = new Set(); // brace depths whose class body belongs to a class expression: its closing brace ends a value
  const heading = () => headings[headings.length - 1];
  const atHeadingLevel = () => headings.length > 0 && heading().parens === 0 && braces.length === heading().braces;
  let lastToken = ""; // the last significant token: a punctuation character, a word, "literal", "decorator", "=>" or "control)"
  const controlHeads = []; // one entry per open parenthesis: true when it opened an if/while/for/with head
  const functionHeads = []; // one entry per open parenthesis: true when it opened a function expression's parameter list
  let functionExpression = false; // the last word was `function` (or its name) in expression position: `x = function f(`
  let asyncPosition = ""; // the token before a pending `async`, so `x = async function` counts as expression position
  let newlineSinceToken = false; // a line break has passed since that token, so a class member may begin here
  let memberStart = false; // the next word begins a class member (after {, }, ; at class-body level)
  let bareMemberWord = false; // the last token is a word that began a member: a field name, whatever it spells
  let typeContext = false; // inside a member-level type annotation (`foo(): void`), where a line break ends the member
  let memberParens = 0; // parentheses and brackets open within the current member at class-body level
  let memberAngles = 0; // angle brackets open within a member-level type annotation (`Map<string, number>`)
  // Constructor parameter lists being walked, innermost last: the parentheses
  // open within one, the brace depth it opened at, and whether the next word
  // stands where a parameter begins.
  const lists = []; // { parens, braces, parameterStart }
  const list = () => lists[lists.length - 1];
  const atListLevel = () => lists.length > 0 && list().parens === 1 && braces.length === list().braces;
  // Inside a parameter's type annotation (after its `:`), angle brackets nest
  // a generic and a comma inside them separates type arguments, not
  // parameters; in a default value (after `=`) they are operators.
  const endsParameterStart = () => { if (lists.length > 0) list().parameterStart = false; };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'" || ch === '"') { i = skipStringLiteral(text, i); memberStart = false; bareMemberWord = false; newlineSinceToken = false; lastToken = "literal"; endsParameterStart(); continue; }
    if (ch === "`") {
      // A template literal's text is opaque, but each `${…}` substitution is
      // code: it is entered as a "template" brace and walked like any other.
      i = scanTemplateText(text, i + 1, braces);
      newlineSinceToken = false; lastToken = braces[braces.length - 1] === "template" ? "{" : "literal";
      endsParameterStart();
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") { i = skipToLineEnd(text, i); continue; }
    if (ch === "/" && text[i + 1] === "*") {
      // A line break inside a block comment ends a member like any other.
      const end = text.indexOf("*/", i + 2);
      const stop = end === -1 ? text.length : end + 2;
      if (text.slice(i, stop).includes("\n")) newlineSinceToken = true;
      i = stop;
      continue;
    }
    if (ch === "/" && REGEX_PRECEDERS.has(lastToken)) { i = skipRegexLiteral(text, i); memberStart = false; bareMemberWord = false; newlineSinceToken = false; lastToken = "literal"; endsParameterStart(); continue; }
    if (/\s/.test(ch)) { if (ch === "\n") newlineSinceToken = true; i += 1; continue; }
    // A decorator before a parameter leaves it where it begins: `@Inject() private x`.
    if (ch === "@") { i = skipDecorator(text, i); bareMemberWord = false; newlineSinceToken = false; lastToken = "decorator"; continue; }
    if (ch === "{") {
      const classBody = headings.length > 0 && heading().nesting === 0 && braces.length === heading().braces;
      // A brace in expression position (after `=`, `(`, `,`, `:`, `[`, `?`,
      // an operator or `return`) opens an object literal, whose closing
      // brace ends a value; after `=>`, `)`, `{`, `}`, `;` or a name it opens
      // a block.
      const objectLiteral = !classBody && REGEX_PRECEDERS.has(lastToken) && !["{", "}", ";", "=>"].includes(lastToken)
        && (lastToken.length === 1 || lastToken === "..." || EXPRESSION_KEYWORDS.has(lastToken)); // `...{}` spreads an object
      // A function expression's body is a value: its closing brace ends an
      // operand and a slash after it divides. An arrow's block body is not:
      // no operator may follow it, so a slash after it opens a regex.
      const functionBody = !classBody && lastToken === "function)";
      braces.push(classBody ? "class" : functionBody ? "function" : objectLiteral ? "object" : "block");
      if (classBody) { if (heading().expression) valueClassBodies.add(braces.length); headings.pop(); }
      memberStart = classBody; bareMemberWord = false; typeContext = false; memberParens = 0; memberAngles = 0;
      newlineSinceToken = false; lastToken = "{"; endsParameterStart();
      i += 1;
      continue;
    }
    if (ch === "}") {
      const closed = braces.pop();
      // A class expression's closing brace ends a value (`class {} / 2`); a declaration's ends a statement.
      const valueClass = closed === "class" && valueClassBodies.delete(braces.length + 1);
      // A brace closing below a heading's level ends it: `{ class }` was a
      // shorthand property, not a class.
      while (headings.length > 0 && braces.length < heading().braces) headings.pop();
      if (closed === "template") {
        // The substitution is over; the rest of the template's text follows.
        i = scanTemplateText(text, i + 1, braces);
        newlineSinceToken = false; lastToken = braces[braces.length - 1] === "template" ? "{" : "literal";
        endsParameterStart();
        continue;
      }
      // An object literal's closing brace ends a value: a slash after it divides.
      memberStart = braces[braces.length - 1] === "class"; bareMemberWord = false; typeContext = false; memberParens = 0; memberAngles = 0;
      newlineSinceToken = false; lastToken = closed === "object" || closed === "function" || valueClass ? "literal" : "}"; endsParameterStart(); i += 1; continue;
    }
    if (ch === "(" || ch === "[") {
      if (headings.length > 0) { heading().nesting += 1; heading().parens += 1; }
      if (braces[braces.length - 1] === "class") memberParens += 1;
      if (lists.length > 0 && braces.length === list().braces) list().parens += 1;
      // Remember whether this parenthesis opens the head of an if, while,
      // for or with: a slash right after its `)` opens a regex, not a division.
      if (ch === "(") { controlHeads.push(CONTROL_HEAD_WORDS.has(lastToken)); functionHeads.push(functionExpression); functionExpression = false; }
      newlineSinceToken = false; lastToken = ch; endsParameterStart(); i += 1; continue;
    }
    if (ch === ")" || ch === "]") {
      if (headings.length > 0 && heading().parens > 0) { heading().nesting -= 1; heading().parens -= 1; }
      if (braces[braces.length - 1] === "class" && memberParens > 0) memberParens -= 1;
      // The parenthesis closing a constructor's list ends the walk of that
      // list. A list not followed by a body is an overload signature, where
      // TypeScript allows no parameter property: its modifiers are put back
      // so the stripper refuses the file as it should.
      if (lists.length > 0 && braces.length === list().braces) {
        list().parens -= 1;
        if (list().parens === 0) {
          const closed = lists.pop();
          if (text[skipTrivia(text, i + 1)] !== "{") for (const [at, length] of closed.blanked) for (let k = 0; k < length; k++) chars[at + k] = text[at + k];
        } else list().parameterStart = false;
      }
      const controlHead = ch === ")" && controlHeads.pop() === true;
      const functionHead = ch === ")" && functionHeads.pop() === true;
      newlineSinceToken = false; lastToken = controlHead ? "control)" : functionHead ? "function)" : ch; i += 1; continue;
    }
    if (ch === "<" && lists.length > 0 && !list().inType && (lastToken.length > 1 || /[A-Za-z0-9_$)\]]/.test(lastToken)) && !CONTINUATION_WORDS.has(lastToken)) {
      // In a default value, `foo<string, number>(` passes type arguments:
      // the list is stepped over whole, so a comma inside it separates no
      // parameter and a word inside it is never a modifier.
      const end = typeArgumentsEnd(text, i);
      if (end !== -1) { newlineSinceToken = false; lastToken = ">"; endsParameterStart(); i = end; continue; }
    }
    if (ch === "<" || ch === ">") {
      // An angle bracket is generic nesting only at the heading's own level;
      // inside a parenthesis or block it is a relational operator
      // (`extends (a < b ? X : Y)`) or an arrow's tail.
      if (atHeadingLevel() && ch === "<") heading().nesting += 1;
      else if (atHeadingLevel() && heading().nesting > 0 && !(lastToken === "=" && text[i - 1] === "=")) heading().nesting -= 1; // the > of => closes no generic
      if (typeContext && braces[braces.length - 1] === "class" && memberParens === 0) {
        if (ch === "<") memberAngles += 1;
        else if (memberAngles > 0 && !(lastToken === "=" && text[i - 1] === "=")) memberAngles -= 1;
      }
      if (lists.length > 0 && atListLevel() && list().inType) {
        if (ch === "<") list().angles += 1;
        else if (list().angles > 0 && !(lastToken === "=" && text[i - 1] === "=")) list().angles -= 1;
      }
      // `=>` is one token: the brace after it opens an arrow function's body.
      newlineSinceToken = false; lastToken = ch === ">" && lastToken === "=" && text[i - 1] === "=" ? "=>" : ch;
      endsParameterStart();
      i += 1;
      continue;
    }
    const { raw: rawWord, name: word } = readWord(text, i);
    if (word === "") {
      // A top-level comma in a constructor's list begins the next parameter.
      if (lists.length > 0) {
        let separator = false;
        if (atListLevel()) {
          if (ch === ":") list().inType = true;
          else if (ch === "=" && text[i + 1] !== ">") { list().inType = false; list().angles = 0; }
          else if (ch === "," && list().angles === 0) { list().inType = false; separator = true; }
        }
        list().parameterStart = separator; list().modifierRank = 0;
      }
      // A separator at the heading's own level ends it (a `class:` key, a
      // `class` identifier in an expression); one inside a nested
      // parenthesis, generic or block does not.
      // A comma inside an extends or implements clause (`implements A, B`)
      // separates names and ends nothing.
      const endsHeading = ch === ";" || ch === ":" || ch === "=" || (ch === "," && !heading()?.clauses);
      if (endsHeading && headings.length > 0 && heading().nesting === 0 && braces.length === heading().braces) headings.pop();
      // `++` and `--` are one token: postfix, they end a member and a slash
      // after them divides.
      memberStart = ch === ";" && braces[braces.length - 1] === "class"; bareMemberWord = false;
      if (braces[braces.length - 1] === "class" && memberParens === 0) {
        if (ch === ":" || ch === "?") typeContext = true; // `foo(): void`, `x?: T`
        else if (ch === ";" || (ch === "=" && text[i + 1] !== ">")) { typeContext = false; memberAngles = 0; }
        else if (ch === "," && memberAngles === 0) typeContext = false; // a comma inside `Map<string, number>` separates type arguments
      }
      newlineSinceToken = false; lastToken = punctuationToken(text, i, lastToken);
      i += 1;
      continue;
    }
    // A modifier spelled with a Unicode escape (`priv\u0061te`) is a reserved
    // word the stripper refuses, so only the plain spelling is blanked.
    // The stripper accepts the modifiers in one order -- an accessibility
    // modifier, then override, then readonly, each at most once -- so only a
    // word that continues that order is a modifier; the next word is the
    // parameter's name (or a form the stripper refuses).
    const modifierRank = word === "readonly" ? 3 : word === "override" ? 2 : 1;
    if (atListLevel() && list().parameterStart && PARAMETER_PROPERTY_MODIFIERS.has(word) && rawWord === word && modifierRank > list().modifierRank
      // The modifier ends at whitespace or at a comment (`public/*c*/ x`)
      // and is followed by the parameter it modifies: a name (possibly with
      // a default), a decorator, or another modifier. TypeScript allows a
      // parameter property only on an identifier or an assignment pattern,
      // so a modifier before a destructuring pattern or a rest is left for
      // the stripper to refuse; `readonly : number` or `private,` is a
      // parameter named by the keyword.
      && /^(\s|\/\*|\/\/)/.test(text.slice(i + rawWord.length, i + rawWord.length + 2))
      && /[A-Za-z_$\\\u0080-\uFFFF@]/.test(text[skipTrivia(text, i + rawWord.length)] || "")) {
      for (let k = 0; k < rawWord.length; k++) chars[i + k] = " ";
      list().blanked.push([i, rawWord.length]); list().modifierRank = modifierRank;
      i += rawWord.length;
      continue; // another modifier may follow (`public readonly x`)
    }
    endsParameterStart();
    // `function` in expression position (after `=`, `(`, `,`, `return`,
    // an operator, or `async` standing there) begins a function expression;
    // its name, if any, keeps that until the parameter list opens. In
    // statement position it is a declaration, whose body is a block.
    if (word === "function" && lastToken !== ".") {
      const before = lastToken === "async" ? asyncPosition : lastToken;
      functionExpression = REGEX_PRECEDERS.has(before) && !["", "{", "}", ";", "control)", "default"].includes(before);
    } else if (!(functionExpression && lastToken === "function")) functionExpression = false;
    if (word === "async") asyncPosition = lastToken;
    if (word === "class" && lastToken !== "." && opensClassHeading(text, i + rawWord.length)) {
      // `class` in expression position (the same positions as a function expression) is a class expression.
      const expression = REGEX_PRECEDERS.has(lastToken) && !["", "{", "}", ";", "control)", "default"].includes(lastToken);
      headings.push({ nesting: 0, parens: 0, braces: braces.length, clauses: false, expression });
    }
    else if ((word === "extends" || word === "implements") && atHeadingLevel()) { heading().clauses = true; }
    else if (word === "constructor" && braces[braces.length - 1] === "class" && text[skipTrivia(text, i + rawWord.length)] === "("
      // `function constructor(` names a function; a bare field named function
      // followed by a line break is a member like any other.
      && !(lastToken === "function" && !bareMemberWord)
      && (lastToken === "{" || lastToken === "}" || lastToken === ";" || lastToken === "decorator" || lastToken === "static"
        || PARAMETER_PROPERTY_MODIFIERS.has(lastToken) || (newlineSinceToken && (endsMember(lastToken) || bareMemberWord || typeContext)))) {
      // Trivia may sit between the name and its list: `constructor /*gap*/ (`.
      // The list's `(` is consumed here and the walk continues inside it.
      i = skipTrivia(text, i + rawWord.length) + 1;
      if (headings.length > 0) { heading().nesting += 1; heading().parens += 1; }
      memberParens += 1; controlHeads.push(false);
      lists.push({ parens: 1, braces: braces.length, parameterStart: true, modifierRank: 0, blanked: [], inType: false, angles: 0 });
      memberStart = false; bareMemberWord = false; newlineSinceToken = false; lastToken = "(";
      continue;
    }
    // A word after a dot is a property name (`obj.if(2) / 2`, `x.return`),
    // never the keyword: it is remembered with its dot so no keyword rule
    // fires on it. A word that begins a class member is a field or method
    // name whatever it spells (`return` newline `constructor(`).
    bareMemberWord = memberStart && braces[braces.length - 1] === "class"; if (bareMemberWord) { typeContext = false; memberAngles = 0; } memberStart = false;
    // The label after break or continue ends the statement as the keyword
    // alone would: a slash on the next line opens a regex.
    newlineSinceToken = false; lastToken = lastToken === "break" || lastToken === "continue" ? lastToken : lastToken === "." ? "." + word : word;
    i += rawWord.length;
  }
  return chars.join("");
}

/** The statements whose parenthesised head is followed by a statement, where a slash opens a regex. */
// governs: B-b5eea59e
const CONTROL_HEAD_WORDS = new Set(["if", "while", "for", "with"]);

/**
 * Keywords that take an expression, so a brace after them opens an object
 * literal (`typeof {}`, `return {}`); after any other word (`else`, `try`,
 * a name) a brace opens a block.
 */
// governs: B-b5eea59e
const EXPRESSION_KEYWORDS = new Set(["return", "typeof", "void", "delete", "throw", "await", "yield", "in", "of", "instanceof", "case", "new", "default"]);

/**
 * Keywords after which a line break continues the expression rather than
 * ending a class member: `field =\nconstructor(x)` is a call, not a member.
 */
// governs: B-b5eea59e
const CONTINUATION_WORDS = new Set(["function", "new", "typeof", "return", "throw", "void", "delete", "in", "of",
  "instanceof", "extends", "implements"]);
// `await` and `yield` are not listed either: at member level of a class body
// they can only be field names, so a line break after one ends the member.
// `async`, `get` and `set` are contextual: a line break after them ends the
// statement (`field = async` then a newline is a field holding a value named
// async, not the start of an async method), so they are not listed above.

/**
 * The token a punctuation character at `i` becomes, given the previous
 * significant token: `=>`, `++` and `--` are one token each, and a `!` on a
 * value is TypeScript's postfix non-null assertion (`value!`), which ends the
 * value like the value itself would and after which a slash divides; any
 * other character is its own token. Both walks read punctuation through
 * this one rule.
 */
// governs: B-b5eea59e
function punctuationToken(text, i, lastToken) {
  const ch = text[i];
  if (ch === ">" && lastToken === "=" && text[i - 1] === "=") return "=>";
  if ((ch === "+" || ch === "-") && lastToken === ch && text[i - 1] === ch) return ch + ch;
  if (ch === "!" && text[i + 1] !== "=" && endsMember(lastToken)) return "value!";
  // `...` is one token: a spread takes an expression, so a slash after it opens a regex.
  if (ch === "." && lastToken === "." && text[i - 1] === "." && text[i - 2] === ".") return "...";
  return ch;
}

/**
 * Whether a line break after `token` can end a class member (so the next
 * word may begin one): the token is a literal, a closing parenthesis or
 * bracket, or a name or number that is not a continuation keyword. After an
 * operator such as `=`, `(`, `,`, `:` or `.` the member continues.
 */
// governs: B-b5eea59e
function endsMember(token) {
  if (token === "literal" || token === ")" || token === "]" || token === "++" || token === "--" || token === "value!") return true;
  if (token.startsWith(".")) return token.length > 1; // a property name ends a member; a bare dot does not
  return /^[A-Za-z0-9_$\u0080-\uFFFF]/.test(token) && !CONTINUATION_WORDS.has(token);
}

/**
 * Reads the identifier-shaped word at `i`: its raw text, which may spell
 * characters as `\uXXXX` or `\u{…}` escapes, and its decoded name, so an
 * escaped spelling of a keyword (`constr\u0075ctor`) is recognised as the
 * keyword it names while the raw length still says how far to advance.
 */
// governs: B-b5eea59e
function readWord(text, i) {
  const match = text.slice(i).match(/^(?:[A-Za-z_$\u0080-\uFFFF]|\\u[0-9a-fA-F]{4}|\\u\{[0-9a-fA-F]+\})(?:[A-Za-z0-9_$\u0080-\uFFFF]|\\u[0-9a-fA-F]{4}|\\u\{[0-9a-fA-F]+\})*/);
  const raw = match ? match[0] : "";
  const name = raw.replace(/\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})/g, (m, braced, plain) => String.fromCodePoint(parseInt(braced || plain, 16)));
  return { raw, name };
}

/**
 * The index just past the whitespace and comments starting at `start`.
 */
// governs: B-b5eea59e
function skipTrivia(text, start) {
  let i = start;
  while (i < text.length) {
    if (/\s/.test(text[i])) { i += 1; continue; }
    if (text[i] === "/" && text[i + 1] === "/") { i = skipToLineEnd(text, i); continue; }
    if (text[i] === "/" && text[i + 1] === "*") { const end = text.indexOf("*/", i + 2); i = end === -1 ? text.length : end + 2; continue; }
    return i;
  }
  return i;
}

/**
 * The index just past the angle-bracket group opening with the `<` at `at`
 * -- type parameters or type arguments -- stepping over strings and
 * comments inside it and over the `>` of a function type's arrow. Returns
 * -1 when the group is not balanced before a `;`, brace, closing
 * parenthesis or (when `oneLine`) line break.
 */
// governs: B-b5eea59e
function angleGroupEnd(text, at, { oneLine = false } = {}) {
  let depth = 0, i = at;
  const brackets = []; // parentheses, brackets and braces open inside the group: `<T extends { a: number }, (x: A) => B>`
  const closerOf = { "(": ")", "[": "]", "{": "}" };
  while (i < text.length) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "/") { i = skipToLineEnd(text, i); continue; }
    if (c === "/" && text[i + 1] === "*") { const end = text.indexOf("*/", i + 2); i = end === -1 ? text.length : end + 2; continue; }
    if (c === "'" || c === '"' || c === "`") { i = skipStringLiteral(text, i); continue; }
    if (c === "(" || c === "[" || c === "{") brackets.push(closerOf[c]);
    else if (c === ")" || c === "]" || c === "}") { if (brackets.pop() !== c) return -1; } // a closer with no opener ends the expression: not a group
    else if (brackets.length === 0 && c === "<") depth += 1;
    else if (brackets.length === 0 && c === ">" && text[i - 1] === "=") { /* the arrow of a function type */ }
    else if (brackets.length === 0 && c === ">") { depth -= 1; if (depth === 0) return i + 1; }
    else if (c === ";" || (oneLine && c === "\n")) return -1;
    i += 1;
  }
  return -1;
}

/**
 * The index just past a type-argument list opening with the `<` at `at` in
 * expression position (`foo<string, number>(`), or -1 when the brackets are
 * not balanced or are not followed by `(`: then the `<` is a relational
 * operator (`a < b, c > d`). The list holds only types, so the walk steps
 * over it whole.
 */
// governs: B-b5eea59e
function typeArgumentsEnd(text, at) {
  const end = angleGroupEnd(text, at, { oneLine: true });
  return end !== -1 && text[skipTrivia(text, end)] === "(" ? end : -1;
}

/**
 * Whether the word `class` ending at `end` is the keyword opening a class
 * heading rather than a property or method name: what follows it, after any
 * trivia, is a name, `extends`, `implements`, the body `{`, or a generic
 * `<...>` followed by one of those -- not the `(` of a method named class
 * (generic or not), nor a `:`, `,`, `=`, `)` or `;`.
 */
// governs: B-b5eea59e
function opensClassHeading(text, end) {
  const at = skipTrivia(text, end);
  const next = text[at] || "";
  if (next === "<") {
    // A generic anonymous class expression (`class<T> {`, `class<T> extends`)
    // opens a heading; a generic method named class (`class<T>() {`) does
    // not: what follows the balanced angle brackets decides.
    const end = angleGroupEnd(text, at);
    if (end === -1) return false;
    const after = text[skipTrivia(text, end)] || "";
    return after === "{" || /[A-Za-z_$\\\u0080-\uFFFF]/.test(after);
  }
  return /[A-Za-z_$\\\u0080-\uFFFF{]/.test(next); // a backslash starts an escaped name such as `class \u0043`
}

/**
 * Scans a template literal's text from `start` (just past the opening
 * backtick or a substitution's closing brace). Returns the index just past
 * the closing backtick, or, at a `${`, pushes "template" onto `braces` and
 * returns the index just past it so the caller walks the substitution as
 * code; the matching `}` brings the caller back here.
 */
// governs: B-b5eea59e
function scanTemplateText(text, start, braces) {
  let i = start;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") { i += 2; continue; }
    if (ch === "`") return i + 1;
    if (ch === "$" && text[i + 1] === "{") { braces.push("template"); return i + 2; }
    i += 1;
  }
  return text.length;
}

/**
 * The index just past a regular expression literal opening at `start`: its
 * body, in which a `\` escapes the next character and a `[...]` class may
 * hold an unescaped `/`, and its flags. An unterminated literal ends at the
 * line's end, as the parser would refuse it.
 */
// governs: B-b5eea59e
function skipRegexLiteral(text, start) {
  let i = start + 1;
  let inClass = false;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\n") return i;
    if (ch === "\\") { i += 2; continue; }
    if (inClass) { if (ch === "]") inClass = false; i += 1; continue; }
    if (ch === "[") { inClass = true; i += 1; continue; }
    if (ch === "/") {
      i += 1;
      while (i < text.length && /[A-Za-z]/.test(text[i])) i += 1;
      return i;
    }
    i += 1;
  }
  return text.length;
}

/**
 * The index just past a single- or double-quoted string literal opening at
 * `start`. A template literal is walked by scanTemplateText, so that its
 * substitutions are read as code by the caller's own token rules.
 */
// governs: B-b5eea59e
function skipStringLiteral(text, start) {
  const quote = text[start];
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") { i += 2; continue; }
    if (ch === quote) return i + 1;
    if (ch === "\n") return i;
    i += 1;
  }
  return text.length;
}

/** The index of the newline ending the line that starts at `start`, or the text's end. */
// governs: B-b5eea59e
function skipToLineEnd(text, start) {
  const end = text.indexOf("\n", start);
  return end === -1 ? text.length : end;
}

/**
 * The index just past a decorator at `start`: its name, and one balanced
 * argument list when the name is followed by `(`.
 */
// governs: B-b5eea59e
function skipDecorator(text, start) {
  let i = start + 1;
  while (i < text.length && /[A-Za-z0-9_$.]/.test(text[i])) i += 1;
  if (text[i] !== "(") return i;
  let depth = 0;
  while (i < text.length) {
    if (text[i] === "(") depth += 1;
    else if (text[i] === ")") { depth -= 1; if (depth === 0) return i + 1; }
    i += 1;
  }
  return text.length;
}

/**
 * Runs `text` through node:module's stripTypeScriptTypes in strip mode,
 * blanking type syntax to whitespace so everything downstream (lexing,
 * naming, anchors, the compile check) can treat the result as plain JS.
 * A constructor parameter's accessibility modifier is blanked first (see
 * blankParameterProperties), the one strip-mode refusal this module answers
 * itself; an enum or a namespace still refuses.
 *
 * The ExperimentalWarning the stripper emits for this call must never reach
 * the controller's stderr: process.emitWarning is replaced only for the
 * duration of the call, drops only a warning of type ExperimentalWarning
 * whose text names the type stripper, passes every other warning through to
 * the original, and is restored in a finally regardless of outcome.
 *
 * Returns { ok: true, text } with the stripped text, or { ok: false, reason,
 * detail }: `typescript_unsupported_syntax` (detail.message) when the
 * stripper throws on an enum, a namespace, or a parameter property;
 * `typescript_positions_moved` when the result is not the same length as the
 * input with every newline at the same offset, which would move every later
 * line number out from under the original text; `typescript_stripper_unavailable`
 * when node:module has no stripTypeScriptTypes export at all, which can only
 * happen on a runtime the floor check (SC-0010, B-3cda2741) should already
 * have refused -- reaching here means that check was bypassed, so this fails
 * loudly rather than silently treating the file as plain JavaScript.
 */
// governs: B-b5eea59e
function stripTypeScript(text) {
  const stripTypeScriptTypes = nodeModule.stripTypeScriptTypes;
  if (typeof stripTypeScriptTypes !== "function") {
    return { ok: false, reason: "typescript_stripper_unavailable", detail: {} };
  }
  const originalEmitWarning = process.emitWarning;
  let stripped;
  try {
    process.emitWarning = (warning, ...rest) => {
      const type = typeof rest[0] === "string" ? rest[0] : rest[0] && rest[0].type;
      const message = typeof warning === "string" ? warning : warning && warning.message;
      if (type === "ExperimentalWarning" && typeof message === "string" && message.includes(TYPE_STRIPPING_WARNING_TEXT)) {
        return;
      }
      originalEmitWarning.call(process, warning, ...rest);
    };
    try {
      stripped = stripTypeScriptTypes(blankParameterProperties(text), { mode: "strip" });
    } catch (error) {
      return { ok: false, reason: "typescript_unsupported_syntax", detail: { message: error.message } };
    }
  } finally {
    process.emitWarning = originalEmitWarning;
  }
  if (stripped.length !== text.length) {
    return { ok: false, reason: "typescript_positions_moved", detail: {} };
  }
  for (let i = 0; i < text.length; i++) {
    if ((text[i] === "\n") !== (stripped[i] === "\n")) {
      return { ok: false, reason: "typescript_positions_moved", detail: {} };
    }
  }
  return { ok: true, text: stripped };
}

/**
 * Every name a top-level `const`/`let`/`var` statement introduces, read from
 * lexer token positions -- identifiers and the punctuation a binding pattern
 * is made of (`{ } [ ] ( ) , = : ...`) -- never from a regex over raw text,
 * so a name inside a string, a template's literal text, or a comment is
 * never mistaken for a bind. `tokens` is every ident/punct token at or after
 * the declarator list's start offset, in file order; `endPos` is the
 * exclusive end of the declaration's own text.
 *
 * Handles comma-separated declarators (commas nested inside a call, array,
 * object, string or template do not separate them) and destructuring
 * patterns, nested, in both object and array form, including defaults,
 * renames, rest elements and array holes.
 *
 * Returns { binds, complete }. `complete` is false the moment the shape
 * stops matching the grammar this reads (a computed key, or any token this
 * did not expect) -- reach then treats the declaration as always affected,
 * so stopping early rather than guessing is the safe direction. `binds`
 * holds whatever names were read before that point.
 */
// governs: B-ddd61c99
function readVariableBinds(tokens, endPos, source) {
  const binds = [];
  let complete = true;
  let i = 0;
  const atEnd = () => i >= tokens.length || tokens[i].pos >= endPos;
  const isPunct = (char) => !atEnd() && tokens[i].kind === "punct" && tokens[i].char === char;
  const isEllipsis = () => isPunct(".") && tokens[i + 1] && tokens[i + 1].kind === "punct" && tokens[i + 1].char === "." && tokens[i + 1].pos === tokens[i].pos + 1
    && tokens[i + 2] && tokens[i + 2].kind === "punct" && tokens[i + 2].char === "." && tokens[i + 2].pos === tokens[i].pos + 2;

  // Skips a value expression (an initializer or a default) up to -- but not
  // consuming -- the next top-level comma, semicolon, or closing bracket,
  // tracking bracket depth so a comma inside a nested call/array/object
  // never ends it early. Strings, templates and comments never reach here at
  // all: the lexer already excluded their interiors from `tokens`. Stopping
  // at a top-level `;` keeps this from reading into a second statement that
  // shares the same line (`const a = 1; const b = 2;`), which is otherwise
  // silently read as part of `a`'s initializer.
  //
  // It also stops -- marking `complete` false rather than consuming it --
  // the moment a depth-0 `const`/`let`/`var`/`function`/`class` keyword
  // turns up: no valid initializer can contain one at its own top level, so
  // this can only be a second, semicolon-free statement the declaration-
  // start rule missed (most often an INDENTED continuation line: `const a =
  // 1\n  const b = 2`, never itself a start since it is not column 0). A
  // property name spelled the same (`x.const`) is excluded by requiring the
  // token before it not be `.`, but stopping unnecessarily on some other
  // rare shape only marks the declaration incomplete -- the safe direction.
  function skipValue() {
    let depth = 0;
    while (!atEnd()) {
      const t = tokens[i];
      if (t.kind === "punct") {
        if (t.char === "{" || t.char === "(" || t.char === "[") depth++;
        else if (t.char === "}" || t.char === ")" || t.char === "]") {
          if (depth === 0) return;
          depth--;
        } else if (depth === 0 && (t.char === "," || t.char === ";")) {
          return;
        }
      } else if (depth === 0 && t.kind === "ident" && DECLARATION_START_WORDS.has(t.name)) {
        const prev = tokens[i - 1];
        const isPropertyName = prev && prev.kind === "punct" && prev.char === ".";
        // `function`/`class` alone can legitimately BE the value (a
        // function/class expression: `var a = function () {}`) -- `const`,
        // `let` and `var` never can. The two look identical from the token
        // stream alone when a number or string literal (neither one a
        // token here) sits between the previous token and this keyword, so
        // the tie-breaker is a genuine line break: ASI can only ever split
        // a statement in two across one, so `function`/`class` sharing a
        // line with what precedes it is unambiguously still part of the
        // same expression, never a separate declaration this rule missed.
        const isExpressionValue = !isPropertyName && source && prev
          && (t.name === "function" || t.name === "class")
          && !source.slice(prev.kind === "ident" ? prev.pos + prev.name.length : prev.pos + 1, t.pos).includes("\n");
        if (!isPropertyName && !isExpressionValue) { complete = false; return; }
      }
      i++;
    }
  }

  // A binding target: a plain name, or a nested object/array pattern.
  // Returns the names it bound, or null if the shape at `i` is not a
  // binding target at all.
  function parseTarget() {
    if (atEnd()) return null;
    const t = tokens[i];
    if (t.kind === "ident") { i++; return [t.name]; }
    if (t.kind === "punct" && t.char === "{") return parseObjectPattern();
    if (t.kind === "punct" && t.char === "[") return parseArrayPattern();
    return null;
  }

  function parseObjectPattern() {
    i++; // consume "{"
    const names = [];
    for (;;) {
      if (isPunct("}")) { i++; return names; }
      if (isEllipsis()) {
        i += 3;
        if (atEnd() || tokens[i].kind !== "ident") { complete = false; return names; }
        names.push(tokens[i].name); i++;
      } else if (!atEnd() && tokens[i].kind === "ident") {
        const key = tokens[i].name; i++;
        if (isPunct(":")) {
          i++;
          const nested = parseTarget();
          if (nested === null) { complete = false; return names; }
          names.push(...nested);
        } else {
          names.push(key);
        }
        if (isPunct("=")) { i++; skipValue(); }
      } else {
        complete = false; return names;
      }
      if (isPunct(",")) { i++; continue; }
      if (isPunct("}")) { i++; return names; }
      complete = false; return names;
    }
  }

  function parseArrayPattern() {
    i++; // consume "["
    const names = [];
    for (;;) {
      if (isPunct("]")) { i++; return names; }
      if (isPunct(",")) { i++; continue; } // elision -- a hole binds nothing
      if (isEllipsis()) {
        i += 3;
        if (atEnd() || tokens[i].kind !== "ident") { complete = false; return names; }
        names.push(tokens[i].name); i++;
      } else {
        const nested = parseTarget();
        if (nested === null) { complete = false; return names; }
        names.push(...nested);
        if (isPunct("=")) { i++; skipValue(); }
      }
      if (isPunct(",")) { i++; continue; }
      if (isPunct("]")) { i++; return names; }
      complete = false; return names;
    }
  }

  while (!atEnd() && complete) {
    const target = parseTarget();
    if (target === null) { complete = false; break; }
    binds.push(...target);
    if (isPunct("=")) { i++; skipValue(); }
    if (isPunct(",")) { i++; continue; }
    if (isPunct(";") || atEnd()) break;
    // Anything else here -- another statement sharing this line, a stray
    // token -- is not part of this declarator list. Stopping without
    // consuming it and marking incomplete is the safe direction; it must
    // never be silently folded into this statement's binds.
    complete = false;
    break;
  }
  // The declarator list may end in a `;`, in more than one (harmless ASI
  // debris), or in nothing at all. Any other token left before `endPos` --
  // most notably a second statement sharing this line, like
  // `const a = 1; const b = 2;` -- means this read did not see everything
  // the segment binds, so it is marked incomplete rather than silently
  // dropping the rest.
  if (complete) {
    while (isPunct(";")) i++;
    if (!atEnd()) complete = false;
  }
  return { binds, complete };
}

/**
 * The character offset of a function or class declaration's body-closing
 * `}`, found by tracking bracket depth over the declaration's own punct
 * tokens and returning the first `}` that closes a `{` opened at depth 0 --
 * which skips a parameter list's `(...)` and any nested pattern or default,
 * and lands on the body itself. Returns null when no such brace is found
 * (malformed input), which the caller treats as binds_complete: false.
 */
// governs: B-ddd61c99
function findBodyClose(tokens, fromPos, endPos) {
  let depth = 0;
  let bodyOpened = false;
  for (const t of tokens) {
    if (t.pos < fromPos || t.pos >= endPos || t.kind !== "punct") continue;
    if (t.char === "{" || t.char === "(" || t.char === "[") {
      if (t.char === "{" && depth === 0) bodyOpened = true;
      depth++;
    } else if (t.char === "}" || t.char === ")" || t.char === "]") {
      depth--;
      if (depth === 0 && bodyOpened && t.char === "}") return t.pos;
    }
  }
  return null;
}

/**
 * The character offset of the closing bracket that returns a call
 * statement's own bracket depth to zero -- the call's outer closing `)`,
 * found by tracking depth over every `{`/`(`/`[` and `}`/`)`/`]` from
 * `fromPos`, and returning the position of the first close that brings
 * depth back to 0 after having opened at least one bracket. Unlike
 * `findBodyClose`, a call has no parameter list to skip past before its own
 * closing bracket, so the first depth-0 close IS the call's own end --
 * `require("dotenv")`, `foo("s")`, and `test.describe("x", () => {})` all
 * close exactly there, regardless of what nested brackets the arguments
 * hold. Returns null when no such close is found (malformed input), which
 * the caller treats as binds_complete: false.
 */
// governs: B-ddd61c99
function findCallClose(tokens, fromPos, endPos) {
  let depth = 0;
  let opened = false;
  for (const t of tokens) {
    if (t.pos < fromPos || t.pos >= endPos || t.kind !== "punct") continue;
    if (t.char === "{" || t.char === "(" || t.char === "[") {
      depth++;
      opened = true;
    } else if (t.char === "}" || t.char === ")" || t.char === "]") {
      depth--;
      if (depth === 0 && opened) return t.pos;
    }
  }
  return null;
}

/**
 * Whether every token after `afterPos` and before `endPos` is a bare `;` --
 * the only thing that may legally follow a function or class body on the
 * same line without smuggling in a second statement this declaration never
 * looked at.
 */
// governs: B-ddd61c99
function onlySemicolonsAfter(tokens, afterPos, endPos) {
  for (const t of tokens) {
    if (t.pos <= afterPos || t.pos >= endPos) continue;
    if (t.kind === "punct" && t.char === ";") continue;
    return false;
  }
  return true;
}

/**
 * The (imported name, local name) pairs an import clause's own head -- the
 * text between `import` and `from` -- actually binds. `binds` above answers
 * "what local name does this introduce"; this answers the finer question
 * `seedBinds` (lib/narrowing.mjs) needs -- "what, of the module, does that
 * local name actually point to" -- so a rename that keeps the local spelling
 * (`{ a as b }` becoming `{ c as b }`) or a default import turned into a
 * namespace import under the same local name (`x` becoming `* as x`) is
 * still a change, even though `binds` alone sees no difference. `default`
 * and `*` stand in for the default and namespace slots, so `import x` and
 * `import { default as x }` -- two ways of writing the same import -- both
 * produce the identical entry `{ imported: "default", local: "x" }`.
 *
 * `head` empty (a side-effect-only import, `import "./x.mjs"`) returns `[]`:
 * that is zero entries, not a parse failure. Anything this does not
 * recognize with confidence -- a string-named export, an unexpected shape --
 * returns `null`; the caller reads that as license to fall back to the wider
 * "seed with everything" answer rather than risk silently seeding too
 * little for an import clause it cannot fully account for.
 */
// governs: B-ddd61c99
function importEntries(head) {
  const trimmed = head.trim();
  if (!trimmed) return [];

  const parseNamed = (body) => {
    const entries = [];
    for (const raw of body.split(",")) {
      const item = raw.trim();
      if (!item) continue;
      let m;
      if ((m = item.match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/))) {
        entries.push({ imported: m[1], local: m[2] });
      } else if ((m = item.match(/^([A-Za-z_$][\w$]*)$/))) {
        entries.push({ imported: m[1], local: m[1] });
      } else {
        return null;
      }
    }
    return entries;
  };

  let m;
  if ((m = trimmed.match(/^\*\s+as\s+([A-Za-z_$][\w$]*)$/))) {
    return [{ imported: "*", local: m[1] }];
  }
  if ((m = trimmed.match(/^\{([^{}]*)\}$/))) {
    return parseNamed(m[1]);
  }
  if ((m = trimmed.match(/^([A-Za-z_$][\w$]*)$/))) {
    return [{ imported: "default", local: m[1] }];
  }
  if ((m = trimmed.match(/^([A-Za-z_$][\w$]*)\s*,\s*\{([^{}]*)\}$/))) {
    const named = parseNamed(m[2]);
    return named === null ? null : [{ imported: "default", local: m[1] }, ...named];
  }
  if ((m = trimmed.match(/^([A-Za-z_$][\w$]*)\s*,\s*\*\s+as\s+([A-Za-z_$][\w$]*)$/))) {
    return [{ imported: "default", local: m[1] }, { imported: "*", local: m[2] }];
  }
  return null;
}

/**
 * The (headStart, headEnd, bare, specifierValue, hasTrailing) shape of one
 * import/reexport clause, read entirely from lexer token and string
 * positions -- never from a regex over raw text, which is what let an
 * imported name spelled `from` (`import { from, map } from "rxjs"`)
 * desync the specifier search onto the wrong occurrence.
 *
 * The specifier is the LAST string literal in [rangeStart, endPos): for
 * `from "<spec>"` it must be immediately preceded by an ident token named
 * `from` (nothing else between them); for a bare `import "<spec>"` (or a
 * bare `export * from "<spec>"` has no bare form, so this path is import-
 * only) no token may precede it at all. Anything else -- including import
 * attributes, whose own string lands after the specifier and is never
 * mistaken for it, since only the LAST string before `from` need be exact
 * and `hasTrailing` catches what follows -- returns null, and the caller
 * reads that as license to fall back to the "always affected" answer.
 */
// governs: B-ddd61c99, B-6791ccc8
function readClauseSpecifier(rangeStart, endPos, strings, tokens) {
  const localTokens = tokens.filter((t) => t.pos >= rangeStart && t.pos < endPos);
  const localStrings = strings.filter((s) => s.pos >= rangeStart && s.pos < endPos).sort((a, b) => a.pos - b.pos);
  const trailingAfter = (end) => {
    const after = tokens.filter((t) => t.pos >= end && t.pos < endPos);
    let ai = 0;
    while (ai < after.length && after[ai].kind === "punct" && after[ai].char === ";") ai++;
    return ai < after.length;
  };
  // The specifier follows the ident token named "from" that has NO other
  // token between it and the next string literal -- import attributes
  // (`with { type: "json" }`) put their own string literal AFTER the
  // specifier, so searching from the front for "from immediately before a
  // string" finds the real specifier even when a later string exists, and
  // never confuses it with an imported binding literally named `from`
  // (`import { from, map } from "rxjs"`), since that one is followed by
  // `,` or `}`, never directly by a string.
  for (const t of localTokens) {
    if (t.kind !== "ident" || t.name !== "from") continue;
    const fromEnd = t.pos + 4;
    const next = localStrings.find((s) => s.pos >= fromEnd);
    if (!next) continue;
    if (localTokens.some((o) => o.pos >= fromEnd && o.pos < next.pos)) continue;
    return { headStart: rangeStart, headEnd: t.pos, bare: false, specifierValue: next.value, hasTrailing: trailingAfter(next.end) };
  }
  // A bare `import "<spec>"` (or `import "<spec>" with {...}`): the first
  // string in range, reached with no token before it at all.
  if (localStrings.length && !localTokens.some((t) => t.pos < localStrings[0].pos)) {
    return { headStart: rangeStart, headEnd: rangeStart, bare: true, specifierValue: localStrings[0].value, hasTrailing: trailingAfter(localStrings[0].end) };
  }
  return null;
}

/**
 * Whether a NAMELESS piece's own tokens hold a `var` that is NOT inside a
 * nested function body -- the only way, once the ASI boundary fix makes a
 * nameless piece always a single statement, that it can still introduce a
 * top-level binding this module never listed. `let`, `const`, `function`
 * and `class` are block-scoped or already their own declaration wherever
 * they start a statement, so they stay scoped to an IIFE, a block, or any
 * nested function; only `var` hoists out of a plain block (`if`, `for`,
 * `while`, a bare `{ }`, ...) all the way to module scope.
 *
 * A function body's own `{` is identified by what precedes it: a `)` that
 * did not close a block head (if/while/for/switch/catch/with), or `=>`, or
 * `class` / `class Name` (a class body -- its members are their own
 * declarations, not var). Getting this wrong toward "it's a block" costs
 * nothing (the `var` still gets flagged, which is always safe); getting it
 * wrong toward "it's a function" is the direction to avoid, so an
 * unrecognized shape before `{` is treated as a plain block, not a
 * function.
 *
 * `checkAnnexBFunctions`, when true, applies the identical rule to a
 * `function` DECLARATION (statement position: immediately after `{`, `;`,
 * `}`, `:` -- a `case` clause or a label -- or the start of the piece --
 * never a callback argument or any other expression use) that is not
 * itself nested in any function/arrow/class body: `if (true) { function
 * hidden() {} }` in a sloppy script hoists `hidden` to the top of the
 * enclosing function or Program under Annex B, exactly the way a bare
 * `var` does, so it needs the same treatment. The caller passes this for
 * every extension except `.mjs`/`.mts`: Node treats a `.ts` file with no
 * `import`/`export` as sloppy CommonJS too (Annex B and all), so only an
 * always-a-module extension may skip this check.
 */
// governs: B-d0d407b5
function namelessMayHideVar(tokens, checkAnnexBFunctions) {
  const braceIsFunction = [];
  const parenIsBlockHead = [];
  let lastClosedParenWasBlockHead = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.kind === "ident" && t.name === "var") {
      if (!braceIsFunction.includes(true)) return true;
      continue;
    }
    if (checkAnnexBFunctions && t.kind === "ident" && t.name === "function") {
      const prev = tokens[i - 1];
      // `:` closes a `case` clause or a label -- `switch (x) { case 1:
      // function h() {} }` and `lbl: function h() {}` both put the
      // function directly in statement position, same as `{`/`;`/`}`.
      const statementStart = !prev || (prev.kind === "punct" && (prev.char === "{" || prev.char === ";" || prev.char === "}" || prev.char === ":"));
      if (statementStart && !braceIsFunction.includes(true)) return true;
    }
    if (t.kind !== "punct") continue;
    if (t.char === "(") {
      const prev = tokens[i - 1];
      parenIsBlockHead.push(!!(prev && prev.kind === "ident" && BLOCK_HEAD_KEYWORDS.has(prev.name)));
      continue;
    }
    if (t.char === ")") {
      lastClosedParenWasBlockHead = parenIsBlockHead.length ? parenIsBlockHead.pop() : false;
      continue;
    }
    if (t.char === "{") {
      const prev = tokens[i - 1];
      const prev2 = tokens[i - 2];
      let isFunction = false;
      if (prev && prev.kind === "punct" && prev.char === ")") isFunction = !lastClosedParenWasBlockHead;
      else if (prev && prev.kind === "punct" && prev.char === ">" && prev2 && prev2.kind === "punct" && prev2.char === "=" && prev2.pos + 1 === prev.pos) isFunction = true;
      else if ((prev && prev.kind === "ident" && prev.name === "class") || (prev2 && prev2.kind === "ident" && prev2.name === "class")) isFunction = true;
      braceIsFunction.push(isFunction);
      continue;
    }
    if (t.char === "}") { braceIsFunction.pop(); continue; }
  }
  return false;
}

/**
 * Whether a NAMELESS piece's own tokens hold a top-level `var` (see
 * `namelessMayHideVar` above), OR a `function`, `class`, `let` or `const`
 * keyword sitting at the piece's OWN top level -- bracket depth 0 relative
 * to the piece itself, outside every `(`, `[` and `{` the piece opens.
 *
 * This is the backstop for a declaration folded into a nameless piece by an
 * under-split: `namelessMayHideVar` alone only ever flags `var`, so a
 * `function`/`class`/`let`/`const` statement dragged into an earlier
 * nameless piece -- by a missing semicolon the lexer's declaration-start
 * rule failed to see past (a postfix `++`/`--` misread as still-open being
 * one such case, fixed directly in `lex` above, but not the only shape a
 * future gap could take) -- would otherwise report `may_hide_declarations:
 * false` and let a real declaration go unnoticed. A depth-0 hit here is
 * always the fold, never a false statement: at column 0 of the piece these
 * keywords already matched their own regex in `classifyDeclaration` and
 * this function is only reached when none did, so any of them appearing
 * again, still at depth 0, can only be a second statement's head that never
 * got its own piece. An IIFE -- `(function () { ... })()`, `(() => { const
 * x = 1 })()`, `(async function () { let y })()` -- keeps every one of
 * these keywords inside a paren or a brace, at depth 1 or deeper, so it is
 * never flagged this way.
 *
 * `extension` (a lowercase extension including the dot, e.g. `.js`) gates
 * the Annex B sloppy-mode check `namelessMayHideVar` runs for every
 * extension except `.mjs` and `.mts` -- a nested `function` declaration
 * hoisting to module scope, invisible to every other check here. `.ts`
 * (and `.cts`) is not exempt: Node runs a `.ts` file with no top-level
 * `import`/`export` as sloppy CommonJS, Annex B included, so only an
 * extension that is ALWAYS a module (`.mjs`, `.mts`) may skip this check.
 */
// governs: B-d0d407b5
export function namelessMayHideDeclaration(tokens, extension) {
  const checkAnnexBFunctions = extension !== ".mjs" && extension !== ".mts";
  if (namelessMayHideVar(tokens, checkAnnexBFunctions)) return true;
  const TOP_LEVEL_HIDE_KEYWORDS = new Set(["function", "class", "let", "const"]);
  let depth = 0;
  for (const t of tokens) {
    if (t.kind === "punct") {
      if (t.char === "{" || t.char === "(" || t.char === "[") depth++;
      else if (t.char === "}" || t.char === ")" || t.char === "]") depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0 && t.kind === "ident" && TOP_LEVEL_HIDE_KEYWORDS.has(t.name)) return true;
  }
  return false;
}

/**
 * The name and binds for one declaration, read only from its own start line
 * (never from a scan for code-shaped text elsewhere in the segment).
 * `segLines` is the declaration's own lines (leading comments included);
 * `startIndex` is where the lexer-identified start line sits within them.
 * `tokens` is every ident/punct token in the declaration's own character
 * range, in file order, used only to read const/let/var binds and import
 * clauses from real token positions; `lineOffset` is the start line's own
 * character offset, for locating where the declarator list begins within
 * it. `strings` and `comments` are this declaration's own string literals
 * and line comments, by the same token.
 *
 * The classifier reads from `startText`, the start line with its leading
 * whitespace stripped: TypeScript stripping blanks a leading modifier
 * (`abstract`, `declare`) to spaces, which would otherwise defeat every
 * regex here anchored at column 0. `leadingTrim` is how much was stripped,
 * added back wherever a match's length is turned into an absolute offset.
 */
// governs: B-6791ccc8, B-ddd61c99, B-b5eea59e, B-d0d407b5
function classifyDeclaration(segLines, startIndex, tokens, lineOffset, endPos, strings, comments, extension, source) {
  const startTextRaw = segLines[startIndex];
  const startText = startTextRaw.replace(/^\s+/, "");
  const leadingTrim = startTextRaw.length - startText.length;
  const rest = [startText, ...segLines.slice(startIndex + 1)].join("\n");
  let m;
  if (/^export\s+default\s+(?:async\s+)?function\s*\*?\s*\(/.test(startText)) {
    const bodyClose = findBodyClose(tokens, lineOffset, endPos);
    const binds_complete = bodyClose !== null && onlySemicolonsAfter(tokens, bodyClose, endPos);
    return { kind: "function", name: "function default", binds: [], binds_complete };
  }
  if (new RegExp(`^export\\s+default\\s+class(?:\\s+extends${NOT_ID_CONTINUE}[^{]*)?\\s*\\{`, "u").test(startText)) {
    const bodyClose = findBodyClose(tokens, lineOffset, endPos);
    const binds_complete = bodyClose !== null && onlySemicolonsAfter(tokens, bodyClose, endPos);
    return { kind: "class", name: "class default", binds: [], binds_complete };
  }
  if ((m = startText.match(new RegExp(`^(?:export\\s+(?:default\\s+)?)?(?:async\\s+)?function${NOT_ID_CONTINUE}\\s*\\*?\\s*([\\p{ID_Start}$_][\\p{ID_Continue}$_\\u200C\\u200D]*)`, "u")))) {
    const bodyClose = findBodyClose(tokens, lineOffset, endPos);
    const binds_complete = bodyClose !== null && onlySemicolonsAfter(tokens, bodyClose, endPos);
    return { kind: "function", name: `function ${m[1]}`, binds: [m[1]], binds_complete };
  }
  if ((m = startText.match(new RegExp(`^(?:export\\s+(?:default\\s+)?)?class\\s+([\\p{ID_Start}$_][\\p{ID_Continue}$_\\u200C\\u200D]*)`, "u")))) {
    const bodyClose = findBodyClose(tokens, lineOffset, endPos);
    const binds_complete = bodyClose !== null && onlySemicolonsAfter(tokens, bodyClose, endPos);
    return { kind: "class", name: `class ${m[1]}`, binds: [m[1]], binds_complete };
  }
  if ((m = startText.match(new RegExp(`^(?:export\\s+)?(const|let|var)${NOT_ID_CONTINUE}\\s*`, "u")))) {
    const declaratorStart = lineOffset + leadingTrim + m[0].length;
    const declaratorTokens = tokens.filter((t) => t.pos >= declaratorStart);
    const { binds, complete } = readVariableBinds(declaratorTokens, endPos, source);
    const name = binds.length ? `binding ${binds[0]}` : null;
    return { kind: name ? "binding" : "nameless", name, binds, binds_complete: complete && binds.length > 0 };
  }
  // `import(` (dynamic import) and `import.meta` are expressions, not an
  // import declaration -- excluded here so they fall through to call or
  // nameless below and get compile-checked like any other code.
  if (/^import(?!\s*[(.])/.test(startText)) {
    const importStart = lineOffset + leadingTrim + "import".length;
    const clauseComments = comments.filter((c) => c.pos >= lineOffset + leadingTrim && c.pos < endPos);
    const clause = clauseComments.length === 0 ? readClauseSpecifier(importStart, endPos, strings, tokens) : null;
    if (!clause) {
      // Confidence lost -- a comment inside the statement, or a shape this
      // cannot read (e.g. import attributes). Seeding all binds and
      // treating the piece as always affected is the safe direction.
      return { kind: "import", name: "import ?", binds: [], entries: null, exempt: true, binds_complete: false };
    }
    const head = rest.slice(clause.headStart - (lineOffset + leadingTrim), clause.headEnd - (lineOffset + leadingTrim)).trim();
    const entries = clause.bare ? [] : importEntries(head);
    if (entries === null) {
      return { kind: "import", name: `import ${clause.specifierValue}`, binds: [], entries: null, exempt: true, binds_complete: false };
    }
    const binds = entries.map((e) => e.local);
    return { kind: "import", name: `import ${clause.specifierValue}`, binds, entries, exempt: true, binds_complete: !clause.hasTrailing };
  }
  if (/^export\s+(?:\*|\{)/.test(startText)) {
    const rangeStart = lineOffset + leadingTrim;
    const clauseComments = comments.filter((c) => c.pos >= rangeStart && c.pos < endPos);
    const clause = clauseComments.length === 0 ? readClauseSpecifier(rangeStart, endPos, strings, tokens) : null;
    if (clause && !clause.bare) {
      return { kind: "reexport", name: `reexport ${clause.specifierValue}`, binds: [], exempt: true, binds_complete: !clause.hasTrailing };
    }
    if (new RegExp(`^export\\s+(?:\\*|\\{[^{}]*\\})\\s+from${NOT_ID_CONTINUE}`, "u").test(rest)
      || new RegExp(`^export\\s+\\*\\s+as\\s+[\\p{ID_Start}$_][\\p{ID_Continue}$_\\u200C\\u200D]*\\s+from${NOT_ID_CONTINUE}`, "u").test(rest)) {
      // A from-clause is present but this could not confidently read it
      // (a comment inside, or an unrecognized shape) -- still a reexport,
      // just not a specifier this trusts.
      return { kind: "reexport", name: "reexport ?", binds: [], exempt: true, binds_complete: false };
    }
  }
  if (/^export\s*\{/.test(startText)) {
    let depth = 0, closePos = null;
    const rangeStart = lineOffset + leadingTrim;
    for (const t of tokens) {
      if (t.pos < rangeStart || t.pos >= endPos || t.kind !== "punct") continue;
      if (t.char === "{") depth++;
      else if (t.char === "}") { depth--; if (depth === 0) { closePos = t.pos; break; } }
    }
    const binds_complete = closePos !== null && onlySemicolonsAfter(tokens, closePos, endPos);
    return { kind: "exports", name: "exports", binds: [], exempt: true, binds_complete };
  }
  if ((m = startText.match(CALL_HEAD)) && !RESERVED_WORDS.has(m[1].split(".")[0])) {
    const callClose = findCallClose(tokens, lineOffset, endPos);
    const binds_complete = callClose !== null && onlySemicolonsAfter(tokens, callClose, endPos);
    return { kind: "call", name: `call ${m[1].split(".").join(" ")} ${m[3]}`, binds: [], binds_complete };
  }
  const declRangeTokens = tokens.filter((t) => t.pos >= lineOffset && t.pos < endPos);
  const may_hide = namelessMayHideDeclaration(declRangeTokens, extension);
  return { kind: "nameless", name: null, binds: [], binds_complete: false, may_hide_declarations: may_hide };
}

/**
 * Whether a declaration compiles under V8, without evaluating it. `body` is
 * the declaration's own text with the leading `export`/`export default` on
 * its start line removed and `import.meta` replaced by `(void 0)`.
 *
 * An anonymous `export default function () {}` or `export default class
 * {}` is valid only in default-export position: once `export default` is
 * stripped off for this check, `function () {}` alone is a syntax error
 * (a function declaration needs a name). A placeholder name is spliced in
 * for the compile check only -- the declaration's own `text` field is
 * never touched.
 */
// governs: B-d0d407b5
function compiles(segLines, startIndex) {
  const copy = segLines.slice();
  copy[startIndex] = copy[startIndex].replace(/^export\s+default\s+/, "").replace(/^export\s+/, "");
  copy[startIndex] = copy[startIndex]
    .replace(/^((?:async\s+)?function\*?)(\s*)\(/, "$1 __default__(")
    .replace(new RegExp(`^class(\\s*)(?=\\{|extends${NOT_ID_CONTINUE})`, "u"), "class __default__$1");
  const body = copy.join("\n").replace(new RegExp(`(?<![\\p{ID_Continue}$_\\u200C\\u200D.])import\\.meta${NOT_ID_CONTINUE}`, "gu"), "(void 0)");
  try {
    // eslint-disable-next-line no-new -- compiled, never run
    new vm.Script(`(async function(){\n${body}\n})`);
    return { ok: true };
  } catch (error) {
    return { ok: false, message: error.message };
  }
}

/**
 * Anchors read only from line comments the lexer recorded inside a
 * declaration's character range [s0, s1) -- so `// governs:` text inside a
 * string, a template, or a block comment is never an anchor, because it was
 * never recorded as a line comment. A recorded `governs:`/`verifies:` comment
 * whose value does not match the grammar is malformed and reported with its
 * line, rather than silently skipped.
 */
/**
 * `// verifies: none — <reason>` or `none -- <reason>`. The reason is at
 * least twenty characters. Any other `none` is not this form.
 */
// governs: B-6791ccc8
export function verifiesNoneReason(value) {
  const match = /^none\s*(?:—|--)\s*([\s\S]+)$/.exec(value);
  if (!match) return null;
  const reason = match[1].trim();
  if (reason.length < 20) return { ok: false };
  return { ok: true, reason };
}

// governs: B-6791ccc8
export function collectAnchors(comments, s0, s1) {
  const governsIds = new Set();
  let sawGovernsComment = false;
  const noneComments = [];
  const verifiesIds = new Set();
  const verifiesNone = [];
  const malformed = [];
  for (const comment of comments) {
    if (comment.pos < s0 || comment.pos >= s1) continue;
    const governsMatch = comment.text.match(GOVERNS_LINE);
    if (governsMatch) {
      sawGovernsComment = true;
      const value = governsMatch[1].trim();
      if (value === "none") noneComments.push({ line: comment.line + 1, text: comment.text });
      else if (ID_LIST.test(value)) for (const id of value.match(/B-[0-9a-f]{8}/g)) governsIds.add(id);
      else malformed.push({ line: comment.line + 1, text: comment.text });
      continue;
    }
    const verifiesMatch = comment.text.match(VERIFIES_LINE);
    if (verifiesMatch) {
      const value = verifiesMatch[1].trim();
      const none = verifiesNoneReason(value);
      if (ID_LIST.test(value)) for (const id of value.match(/B-[0-9a-f]{8}/g)) verifiesIds.add(id);
      else if (none?.ok) verifiesNone.push({ line: comment.line + 1, text: comment.text, reason: none.reason });
      else malformed.push({ line: comment.line + 1, text: comment.text });
    }
  }
  // A malformed-only governs comment classifies nothing usable, so it is
  // treated the same as no governs comment for the union/none/null value --
  // the malformed entry itself is still reported so it is never silently
  // dropped. `// governs: none` alongside a `// governs: B-...` on the same
  // declaration is the same kind of conflict: the ids win (the safe
  // direction -- a behavior stays anchored rather than silently losing its
  // anchor), and the "none" comment(s) are reported as malformed rather
  // than silently accepted as consistent.
  let governs = null;
  if (governsIds.size) {
    governs = [...governsIds].sort();
    malformed.push(...noneComments);
  } else if (sawGovernsComment && noneComments.length) {
    governs = "none";
  }
  // An explained exemption beside a behavior id is the same conflict: the
  // ids stay, and the exemption is malformed rather than silently accepted.
  let verifies_none = null;
  if (verifiesIds.size || verifiesNone.length > 1) malformed.push(...verifiesNone);
  else if (verifiesNone.length === 1) verifies_none = verifiesNone[0].reason;
  return { governs, verifies: [...verifiesIds].sort(), verifies_none, malformed };
}

/**
 * `bytes` as text without loss: UTF-8 when the bytes are valid UTF-8, else
 * Latin-1 (one code point per byte), so two byte sequences that differ never
 * decode to the same string the way a replacement-character decode would.
 */
// governs: none
export function decodeWithoutLoss(bytes) {
  // ignoreBOM keeps a leading U+FEFF, so adding or removing a BOM changes the
  // text. The Latin-1 branch starts with a lone surrogate, which a fatal UTF-8
  // decode never yields, so the two branches' outputs never overlap.
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return "\uD800" + Buffer.from(bytes).toString("latin1"); }
}

/**
 * Whether `before` and `after`, two versions of the JavaScript or TypeScript
 * file `path`, differ only by whole lines holding nothing but a
 * `// governs:` or `// verifies:` comment. The lexer decides what is a
 * comment, so such text inside a string, template or block comment is code.
 * Closed set: `.js`, `.mjs`, `.cjs`, `.ts`, `.mts`, `.cts`; any other
 * extension (`.tsx` included), a file the lexer cannot read, or a missing
 * side (an added or deleted file) answers false, as does a difference on an
 * anchor's own line or in line breaks.
 */
// governs: B-a744a67d
export function differsOnlyByAnchorLines(path, before, after) {
  if (typeof before !== "string" || typeof after !== "string") return false;
  try {
    const a = withoutAnchorLines(path, before);
    return a !== null && a === withoutAnchorLines(path, after);
  } catch {
    return false;
  }
}

/**
 * `text` of the file `path` with each whole line holding only a `// governs:`
 * or `// verifies:` comment removed; null when the extension is outside the
 * closed set above, the lexer cannot read the file, or `text` is not a string.
 */
// governs: B-a744a67d
export function withoutAnchorLines(path, text) {
  const extension = extensionOf(path);
  if (!TYPESCRIPT_EXTENSIONS.has(extension) && !SPLITTABLE_EXTENSIONS.has(extension)) return null;
  if (typeof text !== "string" || UNSUPPORTED_LINE_TERMINATOR.test(text)) return null;
  let source = text;
  if (TYPESCRIPT_EXTENSIONS.has(extension)) {
    const stripped = stripTypeScript(text);
    if (!stripped.ok) return null;
    source = stripped.text;
  }
  const lexed = lex(source);
  if (!lexed.ok) return null;
  const lines = text.split("\n");
  const dropped = new Set();
  for (const comment of lexed.comments) {
    if (!GOVERNS_LINE.test(comment.text) && !VERIFIES_LINE.test(comment.text)) continue;
    const line = lines[comment.line];
    if (line !== undefined && line.trim() === comment.text.trim()) dropped.add(comment.line);
  }
  return lines.filter((_, index) => !dropped.has(index)).join("\n");
}

/**
 * Splits `text` (the contents of `path`) into top-level declarations.
 *
 * Returns `{ ok: true, declarations, header, header_anchors, literal_spans }`
 * where `literal_spans` is every string literal and template-text stretch as
 * sorted `{ start, end }` offsets into `text`, `header`
 * is everything before the first declaration (including that declaration's
 * own leading comments, which belong to it, not the header),
 * `header_anchors` is every `{ line, text }` governs:/verifies: line comment
 * recorded in that header (anchoring nothing), and each declaration is
 * `{ name, kind, start_line, end_line, text, analysisText, binds,
 * binds_complete, may_hide_declarations, refs, governs, verifies, malformed }`
 * with 1-based, inclusive line numbers. `may_hide_declarations` is true when
 * the piece could hold a top-level binding this module did not list in
 * `binds` -- a multi-statement piece, an import/reexport/exports piece with
 * trailing tokens, or a nameless piece whose tokens include a `var` outside
 * any nested function body (`let`, `const`, `function` and `class` are
 * block-scoped or already their own declaration wherever they start a
 * statement, so only `var` hoists out of a plain block to module scope) --
 * so a caller can send such a file per-file rather than narrow onto it. For a
 * TypeScript file, `text` on each declaration is the ORIGINAL, unstripped
 * source for that line range -- so a later byte comparison between versions
 * sees real source -- while `analysisText` is the type-stripped source for
 * that same line range, and naming, anchors and the compile check all run on
 * it. `analysisText` and `text` are the same string for a non-TypeScript
 * file, since there is nothing to strip. A consumer that needs to walk real
 * JavaScript syntax -- binding shapes, parameter lists, write patterns --
 * reads `analysisText`, never `text`; a byte-for-byte comparison between
 * versions reads `text`, never `analysisText`, or it would compare stripped
 * output instead of the source a person actually edited.
 *
 * Returns `{ ok: false, reason, detail }` on any failure. Reasons:
 * `not_splittable` (extension not read at all), `jsx_not_checkable` (`.jsx`,
 * `.tsx`), `typescript_unsupported_syntax` / `typescript_positions_moved`
 * (TypeScript stripping), `lex_failed`, `not_tiled`, `does_not_compile`,
 * `duplicate_name`. Never throws; never returns a partial split.
 */
// governs: B-b5eea59e, B-d0d407b5, B-18abff70, B-825d86ac, B-c09c4d46
export function splitDeclarations(text, path) {
  try {
    const extension = extensionOf(path);
    if (typeof text !== "string") {
      return { ok: false, reason: "lex_failed", detail: { message: "text must be a string" } };
    }
    if (JSX_EXTENSIONS.has(extension)) {
      return { ok: false, reason: "jsx_not_checkable", detail: { path, extension } };
    }
    if (!TYPESCRIPT_EXTENSIONS.has(extension) && !SPLITTABLE_EXTENSIONS.has(extension)) {
      return { ok: false, reason: "not_splittable", detail: { path, extension } };
    }
    // Line numbers everywhere below come from `text.split("\n")`. A lone
    // `\r` (not part of a `\r\n` pair) or a U+2028/U+2029 line separator is
    // also a line terminator in real JS, but `split("\n")` would not see it
    // as one -- tracking it as a line boundary in the lexer while `lines`
    // does not would desync every line number after it. Refusing the split
    // is the safe direction; a bare-CR or U+2028/U+2029 file is vanishingly
    // rare in practice.
    if (UNSUPPORTED_LINE_TERMINATOR.test(text)) {
      return { ok: false, reason: "lex_failed", detail: { message: "unsupported line terminator (bare CR or U+2028/U+2029)", offset: text.search(UNSUPPORTED_LINE_TERMINATOR) } };
    }
    let source = text;
    if (TYPESCRIPT_EXTENSIONS.has(extension)) {
      const stripped = stripTypeScript(text);
      if (!stripped.ok) return stripped;
      source = stripped.text;
    }
    const lexed = lex(source);
    if (!lexed.ok) {
      return { ok: false, reason: "lex_failed", detail: { message: lexed.message, offset: lexed.offset } };
    }
    // `lines` holds the ORIGINAL text -- what declarations are built from and
    // what the tiled check reproduces. `analysisLines` holds the (possibly
    // type-stripped) text the lexer ran over, used only for naming, binds and
    // the compile check. Stripping never changes length or newline offsets,
    // so the two always have the same line count and per-line lengths, and
    // offsets computed from one apply to the other.
    const lines = text.split("\n");
    const analysisLines = source.split("\n");
    const offsets = [0];
    for (let l = 0; l < lines.length - 1; l++) offsets.push(offsets[l] + lines[l].length + 1);
    const allTokens = [
      ...lexed.idents.map((t) => ({ kind: "ident", name: t.name, pos: t.pos })),
      ...lexed.puncts.map((p) => ({ kind: "punct", char: p.char, pos: p.pos })),
    ].sort((a, b) => a.pos - b.pos);

    // A line starts a declaration when the previous significant top-level
    // token can END a statement -- `;`, `}`, `)`, `]`, or any identifier,
    // keyword or literal (the lexer's "x" sig, covering strings, templates,
    // regex and numbers) -- or when it is the first line of the file. It
    // does NOT start one after a token that leaves an expression open: `=`,
    // `,`, `(`, `[`, `{`, `.`, `?`, `:`, a piece of `=>`, or a binary/unary
    // operator -- none of those reach this set. Over-splitting from this is
    // safe: an extra nameless piece that changes sends the file per-file,
    // and a fragment that will not compile on its own fails the split.
    const STATEMENT_END_SIGS = new Set([";", "}", ")", "]", "x", "START"]);
    // ... but ending the previous statement is not enough on its own when
    // that end was itself an OPERAND (`x`, `)`, `]` -- an identifier,
    // literal, call, or index/member access): the line's own first token
    // must then also be able to BEGIN a new statement, not just continue
    // the expression the operand was part of. ASI never inserts a
    // semicolon before a line opening with a binary/unary operator, a
    // member/call/computed-member continuation, or a tagged template's
    // backtick -- `const total = base\n+ helper()` is one statement (`base
    // + helper()`), and treating `+ helper()` as its own piece would strand
    // it nameless while leaving `binding total` wrongly marked complete,
    // with no record it ever touched `helper`. `firstSig` (set by `lex`, on
    // the first top-level token actually reached on the line -- which a
    // leading comment does not block, so a comment-then-code line like
    // `/** @type {number} */ const port = 1` still starts here, on
    // `const`'s own sig, not the comment's) is checked against this set;
    // an identifier, a keyword, a literal (`x`) or `{` may still start one.
    //
    // This check is skipped -- any firstSig is fine -- when the PREVIOUS
    // line instead ended on `;`, `}` or "START": none of those leaves an
    // operand behind to continue. A `;` and a file start are unambiguous
    // outright, and -- now that `lex` records an EXPRESSION brace's own
    // `}` as sig "x", not "}" (an object literal, or a function/class
    // reached in expression position, is exactly as continuable as a `)`
    // or `]`) -- a `}` reaching here is always a completed DECLARATION's
    // own body (a function, a class, a control block), never an
    // expression's trailing brace mid-statement; declarations are never
    // callable or indexable, so nothing can continue one. Skipping the
    // check here keeps `(function () { ... })()` and every other IIFE
    // starting fresh after a declaration exactly as before.
    const AMBIGUOUS_OPERAND_END_SIGS = new Set(["x", ")", "]"]);
    // `!` and `~` are NOT here: both are unary operators that can only
    // ever apply to a fresh operand, so ASI always closes the previous
    // statement before one -- `const a = x` / `! x` is two statements, not
    // one continued by `!`. Omitting them means such a line always starts
    // its own piece; over-splitting this way is the safe direction, since
    // a genuinely open expression fails to compile as two statements and a
    // wrongly-split-off piece is at worst its own harmless nameless one.
    const CONTINUATION_START_SIGS = new Set([
      "+", "-", "*", "/", "%", ",", ".", "?", ")", "]", "}", ":",
      "=", "<", ">", "&", "|", "^", "(", "[", "`",
    ]);
    // The column-0 test is normally decided on the type-stripped line, but
    // a leading TypeScript modifier (`abstract`, `declare`) strips to
    // spaces, which pushes the real keyword off column 0 and would hide it
    // inside the previous declaration. So a line also qualifies when the
    // ORIGINAL line is column 0 AND the stripped line, once ITS OWN leading
    // whitespace is trimmed, still reads as a declaration start -- which a
    // stripped-away multi-line type annotation's own trailing `}`/`)` does
    // not, so a closing brace or paren that a type erased down to nothing
    // but trailing punctuation (still real code, e.g. the `;` closing `...
    // as { ... };`) is never mistaken for a fresh top-level line this way.
    // `info.first === "code"` always comes from the stripped lex, so a line
    // stripping blanked entirely (a bare type alias) still has no code
    // token and never starts a declaration either way.
    const DECLARATION_KEYWORD_RE = new RegExp(`^(?:export|import|function|class|const|let|var|async)${NOT_ID_CONTINUE}`, "u");
    // A leading BOM (U+FEFF) is whitespace in source text, but `\s`/`\S` in
    // a JS regex already treat it as whitespace too -- so the very first
    // line's own column-0 test would see nothing but whitespace and never
    // find its real code, exactly the "BOM pushes the first declaration
    // into the header" defect. A BOM only means anything at the very start
    // of the whole file, never as indentation, so it is stripped from just
    // line 0's OWN column-0 test, nowhere else.
    const startOfLine = (l) => (l === 0 && lines[0].charCodeAt(0) === 0xFEFF ? lines[0].slice(1) : lines[l]);
    // A TypeScript type-only statement -- `interface`, a `type` alias, or
    // anything `declare`d -- strips to whitespace, so the loop below never
    // sees a code token on its line and, left alone, its lines (and any
    // anchor comment above it) would be absorbed into the next
    // declaration's lead, the previous declaration's tail, or the header.
    // Such a line starts its own declaration when the stripped line is
    // entirely blank (so a line inside a block comment or template, which
    // stripping keeps, never qualifies), the lexer is at top level there,
    // the previous significant token can end a statement, and the ORIGINAL
    // line, at column 0, opens one of exactly those forms. Any other
    // blanked line is left exactly as before.
    const typeOnlyStarts = new Map();
    const typeOnlyStart = (l, info) => extension !== undefined && TYPESCRIPT_EXTENSIONS.has(extension)
      && info.atTop && info.firstSig === undefined
      && analysisLines[l].trim() === ""
      && STATEMENT_END_SIGS.has(info.prevSig)
      && TYPE_ONLY_START_RE.test(startOfLine(l));
    const starts = [];
    for (let l = 0; l < lines.length; l++) {
      const info = lexed.info[l];
      if (!info) return { ok: false, reason: "lex_failed", detail: { message: `line ${l} has no lexer record` } };
      const strippedLine = l === 0 && analysisLines[0].charCodeAt(0) === 0xFEFF ? analysisLines[0].slice(1) : analysisLines[l];
      const columnOk = /^\S/.test(strippedLine)
        || (/^\S/.test(startOfLine(l)) && DECLARATION_KEYWORD_RE.test(strippedLine.replace(/^\s+/, "")));
      // `info.firstSig !== undefined` replaces the old `info.first ===
      // "code"` test: it is defined the moment ANY top-level code token is
      // reached on the line, whether or not a comment came first, so a
      // comment-then-code line's own leading comment never again defeats
      // its declaration-start rule the way a whole-line comment correctly
      // still does (firstSig stays undefined there).
      const continuationOk = !AMBIGUOUS_OPERAND_END_SIGS.has(info.prevSig) || !CONTINUATION_START_SIGS.has(info.firstSig);
      if (info.atTop && info.firstSig !== undefined && continuationOk
        && columnOk
        && STATEMENT_END_SIGS.has(info.prevSig)
        && !new RegExp(`^(else|catch|finally)${NOT_ID_CONTINUE}`, "u").test(analysisLines[l])) {
        starts.push(l);
      } else if (typeOnlyStart(l, info)) {
        starts.push(l);
        typeOnlyStarts.set(l, typeOnlyName(startOfLine(l)));
      }
    }
    const isStart = new Set(starts);
    // A line stripping blanked (first === null) whose ORIGINAL text is not
    // blank is type syntax. It is the body or tail of a type-only
    // declaration -- and stays with it, never in the next declaration's
    // leading comments -- exactly when the nearest line at or above it that
    // opens a statement (column 0, `export`, `import`, `declare`,
    // `interface` or `type` then whitespace, or a function overload
    // signature opening `function` or `async function` -- the only
    // statements strip mode blanks; a member such as `declare: boolean;` is
    // not one) is a type-only start. Any other blanked line -- an `import
    // type`, an `export type { … }`, an `export default interface` and its
    // body, a function's overload signatures -- is absorbed exactly as
    // before type-only starts existed, so an anchor above overloads that
    // follow a type-only declaration leads the overloaded function.
    const statementOpener = (l) => /^(?:export\s|import\s|declare\s|interface\s|type\s|(?:async\s+)?function[\s*])/u.test(startOfLine(l));
    // One forward pass: each line's nearest opener, reset by any line that
    // holds code, so the answer per line is constant time.
    const inTypeOnlyBody = new Array(lines.length).fill(false);
    for (let l = 0, opener = -1; l < lines.length; l++) {
      const first = lexed.info[l].first;
      if (first !== null && first !== "comment") { opener = -1; continue; }
      if (first === null && lines[l].trim() !== "" && statementOpener(l)) opener = l;
      inTypeOnlyBody[l] = opener >= 0 && typeOnlyStarts.has(opener);
    }
    const typeOnlyBody = (l) => inTypeOnlyBody[l];
    const leads = starts.map((s) => {
      let l = s;
      while (l - 1 >= 0 && !isStart.has(l - 1) && lexed.info[l - 1].atTop
        && (lexed.info[l - 1].first === "comment"
          || (lexed.info[l - 1].first === null && (lines[l - 1].trim() === "" || !typeOnlyBody(l - 1))))) l--;
      return l;
    });

    // A `#!` hashbang always belongs to the header, never to the first
    // declaration's leading comments: it is only valid at position 0 of the
    // whole file, and folding it into a declaration's own text would hand
    // it to the compile check at a position where it is a syntax error.
    // `leads[0]` is corrected here (not just the header string below), so
    // the first declaration's own segment also excludes line 0.
    if (source.startsWith("#!") && leads.length && leads[0] === 0) leads[0] = 1;
    const headerEnd = leads.length ? leads[0] : lines.length;
    const header = lines.slice(0, headerEnd).join("\n");
    // A governs:/verifies: line comment the lexer recorded in the header sits
    // above every declaration, so it anchors nothing; it is listed (with its
    // line, same recording rule `collectAnchors` uses) so goal close can
    // refuse it rather than let it read as an anchor that is not there.
    const headerEndOffset = headerEnd < lines.length ? offsets[headerEnd] : text.length;
    const header_anchors = lexed.comments
      .filter((comment) => comment.pos < headerEndOffset && (GOVERNS_LINE.test(comment.text) || VERIFIES_LINE.test(comment.text)))
      .map((comment) => ({ line: comment.line + 1, text: comment.text }));

    const declarations = [];
    for (let k = 0; k < leads.length; k++) {
      const a = leads[k];
      const b = k + 1 < leads.length ? leads[k + 1] : lines.length;
      const segLines = lines.slice(a, b);
      const analysisSegLines = analysisLines.slice(a, b);
      const startIndex = starts[k] - a;
      const s0 = offsets[a];
      const s1 = b < lines.length ? offsets[b] : text.length;
      const declTokens = withinSpan(allTokens, s0, s1);
      const declStrings = withinSpan(lexed.strings, s0, s1);
      const declComments = withinSpan(lexed.comments, s0, s1);
      const meta = typeOnlyStarts.has(starts[k])
        ? { kind: "type", name: typeOnlyStarts.get(starts[k]), binds: [], binds_complete: true, exempt: true }
        : classifyDeclaration(analysisSegLines, startIndex, declTokens, offsets[starts[k]], s1, declStrings, declComments, extension, source);
      const refs = [...new Set(withinSpan(lexed.idents, s0, s1).map((t) => t.name))].sort();
      const anchors = collectAnchors(lexed.comments, s0, s1);
      // The LEAD region (`a` up to, but not including, the start line
      // itself) is meant to hold only a declaration's own leading comments
      // and blank lines -- but the backward walk above absorbs any line
      // whose FIRST token is a comment or nothing at all, whether or not
      // that same line goes on to hold real code afterward (an indented,
      // NBSP- or EN-SPACE-indented, or multi-line-comment-closing comment-
      // then-code line never qualifies to start its own piece, per the
      // column-0 rule `starts` enforces above). Every OTHER branch of
      // classifyDeclaration only ever looks forward from the start line
      // (findBodyClose, findCallClose, the declarator scan all take
      // `lineOffset`), so code sitting in this lead region is invisible to
      // all of them -- the same silent-absorption defect the forward-vs-
      // backward asymmetry left open. Flagging the piece that absorbed it
      // is the safe, general fix: simple, and correct regardless of what
      // kind of code slipped in or what kind of declaration follows it.
      let leadHoldsCode = false;
      for (let l = a; l < starts[k]; l++) {
        if (lexed.info[l].firstSig !== undefined) { leadHoldsCode = true; break; }
      }
      const may_hide_declarations = leadHoldsCode
        || (meta.may_hide_declarations !== undefined ? meta.may_hide_declarations : !meta.binds_complete);
      declarations.push({
        name: meta.name,
        kind: meta.kind,
        start_line: a + 1,
        end_line: b,
        text: segLines.join("\n"),
        analysisText: analysisSegLines.join("\n"),
        binds: meta.binds,
        binds_complete: meta.binds_complete,
        may_hide_declarations,
        entries: meta.entries ?? null,
        refs,
        governs: anchors.governs,
        verifies: anchors.verifies,
        verifies_none: anchors.verifies_none,
        malformed: anchors.malformed,
        _exempt: !!meta.exempt,
        _startIndex: startIndex,
        _segLines: analysisSegLines,
      });
    }

    // An empty header must be omitted from the join, not included as an
    // empty string: joining ["", "import x;"] with "\n" produces a leading
    // newline that never existed in a file with no header at all.
    const parts = headerEnd > 0 ? [header, ...declarations.map((d) => d.text)] : declarations.map((d) => d.text);
    const tiled = (parts.length ? parts.join("\n") : "") === text;
    if (!tiled) return { ok: false, reason: "not_tiled", detail: { path } };

    for (const decl of declarations) {
      if (decl._exempt) continue;
      const result = compiles(decl._segLines, decl._startIndex);
      if (!result.ok) {
        return { ok: false, reason: "does_not_compile", detail: { name: decl.name, start_line: decl.start_line, message: result.message } };
      }
    }

    // A call statement binds nothing, so two of them with the same callee
    // and first literal -- `handlers.get("fetch", ...)` twice -- are valid
    // code, not a redeclaration; a type-only statement repeated by name
    // (interface merging, `declare function` overloads) is valid the same
    // way. The later ones take an ordinal suffix
    // (`call handlers get fetch #2`), skipping any suffix another
    // declaration already holds. A repeated binding name still refuses.
    const seenNames = new Map();
    const takenNames = new Set(declarations.map((decl) => decl.name).filter((name) => name !== null));
    for (const decl of declarations) {
      if (decl.name === null) continue;
      if (seenNames.has(decl.name) && (decl.kind === "call" || decl.kind === "type")) {
        let ordinal = 2;
        while (takenNames.has(`${decl.name} #${ordinal}`)) ordinal++;
        decl.name = `${decl.name} #${ordinal}`;
        takenNames.add(decl.name);
      }
      if (seenNames.has(decl.name)) {
        return { ok: false, reason: "duplicate_name", detail: { name: decl.name, start_line: seenNames.get(decl.name), duplicate_start_line: decl.start_line } };
      }
      seenNames.set(decl.name, decl.start_line);
    }

    for (const decl of declarations) {
      delete decl._exempt;
      delete decl._startIndex;
      delete decl._segLines;
    }

    // Every string literal (quotes included) and every stretch of template
    // text, as `[start, end)` offsets into `text` -- stripping keeps offsets,
    // so the lexer's spans over `source` apply to the original unchanged.
    const literal_spans = [
      ...lexed.strings.map((s) => ({ start: s.pos, end: s.end })),
      ...lexed.templateText.map((t) => ({ start: t.start, end: t.end })),
    ].sort((a, b) => a.start - b.start);
    return { ok: true, declarations, header, header_anchors, literal_spans };
  } catch (error) {
    return { ok: false, reason: "lex_failed", detail: { message: error.message } };
  }
}

/**
 * The original-text opening of a TypeScript type-only top-level statement:
 * an optional `export`, then `interface`, `type` or `declare` followed by
 * whitespace and an identifier (`interface X`, `type X`, `declare const`,
 * `declare function`, `declare module`, `declare global`), so a member named
 * `declare` (`declare: boolean;`) never matches. Strip mode blanks every one of these
 * to whitespace, so only these forms can start a declaration on a line
 * whose stripped text is empty.
 */
// governs: B-b5eea59e
const TYPE_ONLY_START_RE = new RegExp(`^(?:export\\s+)?(?:declare|interface|type)\\s+[\\p{ID_Start}$_]`, "u");

/**
 * The name a type-only declaration takes: `interface X`, `type X`, or for a
 * `declare` statement `declare` followed by what it declares when that is a
 * plain keyword and identifier (`declare const x`, `declare function f`),
 * else just `declare`. Repeats take an ordinal suffix in splitDeclarations.
 */
// governs: B-b5eea59e
function typeOnlyName(line) {
  const body = line.replace(/^export\s+/, "");
  const ident = "[\\p{ID_Start}$_][\\p{ID_Continue}$_\\u200C\\u200D]*";
  let m = body.match(new RegExp(`^(interface|type)\\s+(${ident})`, "u"));
  if (m) return `${m[1]} ${m[2]}`;
  m = body.match(new RegExp(`^declare\\s+(?:abstract\\s+)?(const|let|var|function|class|module|namespace|enum)\\s+(${ident})`, "u"));
  if (m) return `declare ${m[1]} ${m[2]}`;
  return "declare";
}

/**
 * The entries of `items` whose `pos` falls in [s0, s1), in their original
 * order. splitDeclarations asks this once per declaration of every array the
 * lexer produced; a linear filter each time made splitting quadratic in file
 * size, most of `status`'s time on a goal touching gdd.mjs. The lexer emits
 * each array in position order, so the span is found by binary search; an
 * array found out of order (checked once and remembered) is filtered as
 * before, so the answer never rests on that assumption.
 */
// governs: none
function withinSpan(items, s0, s1) {
  let sorted = SORTED_BY_POS.get(items);
  if (sorted === undefined) {
    sorted = items.every((item, i) => i === 0 || items[i - 1].pos <= item.pos);
    SORTED_BY_POS.set(items, sorted);
  }
  if (!sorted) return items.filter((item) => item.pos >= s0 && item.pos < s1);
  const lowerBound = (target) => {
    let lo = 0;
    let hi = items.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (items[mid].pos < target) lo = mid + 1; else hi = mid;
    }
    return lo;
  };
  return items.slice(lowerBound(s0), lowerBound(s1));
}
// governs: none
const SORTED_BY_POS = new WeakMap();
