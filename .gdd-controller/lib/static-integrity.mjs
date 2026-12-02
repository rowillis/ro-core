// Process designer: Rodney Willis
// Linear O(N) single-pass ES module tokenizer, lexical-scope analyzer,
// and relative ESM import/export verifier for Node.js 22.13+ modules.
// Pure over file paths and source strings unless walking roots in checkStaticIntegrity.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { slashPath } from "./core.mjs";

// governs: B-c9227fd3
const DEFAULT_EXCLUDE_DIRS = new Set([
  "node_modules",
  ".git",
  "test",
  "test-support",
  "fixtures",
  "client",
]);

// governs: none
const ID_START_RE = /[\p{ID_Start}$_]/u;
// governs: none
const ID_CONTINUE_RE = /[\p{ID_Continue}$_\u200C\u200D]/u;
// governs: none
const SPACE_RE = /[\t\v\f \u00A0\u1680\u2000-\u200A\u202F\u205F\u3000\uFEFF]/;

// Keywords after which `/` starts a regex literal rather than division.
// governs: none
const EXPRESSION_KEYWORDS = new Set([
  "return", "typeof", "void", "delete", "new", "in", "instanceof",
  "case", "throw", "else", "do", "yield", "await", "export", "default",
]);

// Keywords that open a control/declaration header where `/` is not division.
// governs: none
const NON_VALUE_KEYWORDS = new Set([
  ...EXPRESSION_KEYWORDS,
  "if", "while", "for", "with", "switch", "try", "catch", "finally",
  "function", "class", "const", "let", "var", "import", "extends",
  "break", "continue", "debugger",
]);

// Strict-mode (ESM) reserved keywords that cannot be variable references or bindings.
// Contextual words (`as`, `async`, `from`, `get`, `of`, `set`, `target`, `meta`) remain usable as names.
// governs: none
const RESERVED_WORDS = new Set([
  "await", "break", "case", "catch", "class", "const", "continue",
  "debugger", "default", "delete", "do", "else", "enum", "export",
  "extends", "false", "finally", "for", "function", "if", "implements",
  "import", "in", "instanceof", "interface", "let", "new", "null",
  "package", "private", "protected", "public", "return", "static",
  "super", "switch", "this", "throw", "true", "try", "typeof",
  "var", "void", "while", "with", "yield",
]);

// governs: none
const STATEMENT_PAREN_KEYWORDS = new Set(["if", "while", "for", "with"]);

// Punctuators that leave expression context expecting a regex rather than division.
// Colon `:` is excluded here and handled dynamically via ternary / object-literal tracking.
// governs: none
const EXPR_BRACE_PREDECESSORS = new Set([
  "(", "[", ",", "?", "${", "=", "+=", "-=", "*=", "/=", "%=", "**=",
  "<<=", ">>=", ">>>=", "&=", "|=", "^=", "&&=", "||=", "??=", "+", "-", "*", "/",
  "%", "**", "&", "|", "^", "<<", ">>", ">>>", "==", "!=", "===", "!==", "<", "<=",
  ">", ">=", "&&", "||", "??", "!", "~", "...", "return", "throw", "yield", "await",
  "typeof", "void", "delete", "new", "in", "instanceof", "of", "case", "default",
]);

// Longest-first multi-character punctuators.
// governs: none
const MULTI_PUNCTUATORS = [
  ">>>=", "===", "!==", "**=", "<<=", ">>=", "&&=", "||=", "??=",
  "...", ">>>", "<<", ">>", "<=", ">=", "==", "!=", "&&", "||", "??",
  "**", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "=>", "++", "--",
];

// Closed set of built-in Node.js 22.13+ globals and value primitives.
// (`arguments` is lexically scoped to non-arrow functions/methods, not global in ESM.)
// governs: B-c9227fd3
const NODE_GLOBALS = new Set([
  ...Object.getOwnPropertyNames(globalThis),
  "undefined",
  "NaN",
  "Infinity",
]);

// governs: none
const ASSIGNMENT_OPS = new Set([
  "=", "+=", "-=", "*=", "/=", "%=", "**=",
  "<<=", ">>=", ">>>=", "&=", "|=", "^=", "&&=", "||=", "??=",
]);

// governs: none
const BINARY_PRECEDENCE = new Map([
  ["||", 3], ["??", 3],
  ["&&", 4],
  ["|", 5],
  ["^", 6],
  ["&", 7],
  ["==", 8], ["!=", 8], ["===", 8], ["!==", 8],
  ["<", 9], ["<=", 9], [">", 9], [">=", 9], ["in", 9], ["instanceof", 9],
  ["<<", 10], [">>", 10], [">>>", 10],
  ["+", 11], ["-", 11],
  ["*", 12], ["/", 12], ["%", 12],
  ["**", 13],
]);

// governs: B-c9227fd3
function makeError(filePath, line, column, kind, symbol, message) {
  return {
    file: slashPath(filePath),
    line,
    column,
    kind,
    symbol,
    message,
  };
}

/** Precompute sorted line-start character offsets once per file for O(log N) lookups. */
// governs: none
function buildLineOffsets(source) {
  const offsets = [0];
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === "\r") {
      if (source[i + 1] === "\n") i++;
      offsets.push(i + 1);
    } else if (ch === "\n" || ch === "\u2028" || ch === "\u2029") {
      offsets.push(i + 1);
    }
  }
  return offsets;
}

/** Binary-search lineOffsets in O(log N) to produce 1-based { line, column }. */
// governs: none
function offsetToLineCol(offsets, offset) {
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, column: offset - offsets[lo] + 1 };
}

// governs: none
function isLineTerminator(ch) {
  return ch === "\n" || ch === "\r" || ch === "\u2028" || ch === "\u2029";
}

// governs: none
function isHexDigit(ch) {
  return (ch >= "0" && ch <= "9") || (ch >= "a" && ch <= "f") || (ch >= "A" && ch <= "F");
}

// governs: none
function isDigit(ch) {
  return ch >= "0" && ch <= "9";
}

// governs: none
function readUnicodeEscape(source, pos, offsets, filePath) {
  // pos points at '\', next char is 'u'
  const start = pos;
  if (source[pos + 2] === "{") {
    let end = pos + 3;
    let hex = "";
    while (end < source.length && source[end] !== "}") {
      if (!isHexDigit(source[end])) {
        const loc = offsetToLineCol(offsets, start);
        return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Invalid unicode escape sequence") };
      }
      hex += source[end++];
    }
    if (source[end] !== "}" || hex.length === 0) {
      const loc = offsetToLineCol(offsets, start);
      return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Unterminated unicode escape sequence") };
    }
    const code = Number.parseInt(hex, 16);
    if (code > 0x10ffff) {
      const loc = offsetToLineCol(offsets, start);
      return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Unicode escape out of range") };
    }
    return { ch: String.fromCodePoint(code), nextPos: end + 1 };
  }
  const hex = source.slice(pos + 2, pos + 6);
  if (hex.length !== 4 || ![...hex].every(isHexDigit)) {
    const loc = offsetToLineCol(offsets, start);
    return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Invalid unicode escape sequence") };
  }
  return { ch: String.fromCharCode(Number.parseInt(hex, 16)), nextPos: pos + 6 };
}

// governs: none
function readIdentifier(source, pos, offsets, filePath) {
  let name = "";
  let i = pos;
  let first = true;
  while (i < source.length) {
    if (source[i] === "\\" && source[i + 1] === "u") {
      const esc = readUnicodeEscape(source, i, offsets, filePath);
      if (esc.error) return { error: esc.error };
      const valid = first ? ID_START_RE.test(esc.ch) : ID_CONTINUE_RE.test(esc.ch);
      if (!valid) {
        const loc = offsetToLineCol(offsets, i);
        return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Invalid identifier escape") };
      }
      name += esc.ch;
      i = esc.nextPos;
      first = false;
      continue;
    }
    const cp = source.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const ok = first ? ID_START_RE.test(ch) : ID_CONTINUE_RE.test(ch);
    if (!ok) {
      if (first) return null;
      break;
    }
    name += ch;
    i += ch.length;
    first = false;
  }
  return first ? null : { value: name, nextPos: i };
}

// governs: none
function readNumericLiteral(source, pos, offsets, filePath) {
  const start = pos;
  let i = pos;
  if (source[i] === "0" && (source[i + 1] === "x" || source[i + 1] === "X" || source[i + 1] === "b" || source[i + 1] === "B" || source[i + 1] === "o" || source[i + 1] === "O")) {
    const prefix = source[i + 1].toLowerCase();
    const valid = prefix === "x" ? isHexDigit : prefix === "b" ? (c) => c === "0" || c === "1" : (c) => c >= "0" && c <= "7";
    i += 2;
    let digits = 0;
    let prevUnderscore = true;
    while (i < source.length) {
      const ch = source[i];
      if (ch === "_") {
        if (prevUnderscore) {
          const loc = offsetToLineCol(offsets, i);
          return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Invalid numeric separator") };
        }
        prevUnderscore = true;
        i++;
        continue;
      }
      if (!valid(ch)) break;
      prevUnderscore = false;
      digits++;
      i++;
    }
    if (digits === 0 || prevUnderscore) {
      const loc = offsetToLineCol(offsets, start);
      return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Malformed numeric literal") };
    }
    if (source[i] === "n") i++;
  } else {
    if (source[i] === "0" && (isDigit(source[i + 1] ?? "") || source[i + 1] === "_")) {
      const loc = offsetToLineCol(offsets, start);
      return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Leading-zero and legacy octal numeric literals are not allowed in ES modules") };
    }
    let sawDigit = false;
    let prevUnderscore = false;
    while (i < source.length) {
      const ch = source[i];
      if (isDigit(ch)) {
        sawDigit = true;
        prevUnderscore = false;
        i++;
      } else if (ch === "_") {
        if (!sawDigit || prevUnderscore) {
          const loc = offsetToLineCol(offsets, i);
          return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Invalid numeric separator") };
        }
        prevUnderscore = true;
        i++;
      } else {
        break;
      }
    }
    if (prevUnderscore) {
      const loc = offsetToLineCol(offsets, start);
      return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Trailing numeric separator") };
    }
    let hasDotOrExp = false;
    if (source[i] === ".") {
      hasDotOrExp = true;
      i++;
      let fracPrevUnderscore = true;
      while (i < source.length) {
        const ch = source[i];
        if (isDigit(ch)) {
          sawDigit = true;
          fracPrevUnderscore = false;
          i++;
        } else if (ch === "_") {
          if (fracPrevUnderscore) {
            const loc = offsetToLineCol(offsets, i);
            return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Invalid numeric separator") };
          }
          fracPrevUnderscore = true;
          i++;
        } else {
          break;
        }
      }
      if (fracPrevUnderscore && source[i - 1] === "_") {
        const loc = offsetToLineCol(offsets, start);
        return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Trailing numeric separator") };
      }
    }
    if (!sawDigit) {
      const loc = offsetToLineCol(offsets, start);
      return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Malformed numeric literal") };
    }
    if (source[i] === "e" || source[i] === "E") {
      hasDotOrExp = true;
      i++;
      if (source[i] === "+" || source[i] === "-") i++;
      let expDigits = 0;
      let expPrevUnderscore = true;
      while (i < source.length) {
        const ch = source[i];
        if (isDigit(ch)) {
          expDigits++;
          expPrevUnderscore = false;
          i++;
        } else if (ch === "_") {
          if (expPrevUnderscore) {
            const loc = offsetToLineCol(offsets, i);
            return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Invalid numeric separator") };
          }
          expPrevUnderscore = true;
          i++;
        } else {
          break;
        }
      }
      if (expDigits === 0 || expPrevUnderscore) {
        const loc = offsetToLineCol(offsets, start);
        return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Malformed exponent in numeric literal") };
      }
    }
    if (!hasDotOrExp && source[i] === "n") i++;
  }
  if (i < source.length) {
    const cp = source.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    if (ID_START_RE.test(ch) || isDigit(ch)) {
      const loc = offsetToLineCol(offsets, i);
      return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Identifier immediately after numeric literal") };
    }
  }
  return { raw: source.slice(start, i), nextPos: i };
}

// governs: none
function readStringLiteral(source, pos, offsets, filePath) {
  const quote = source[pos];
  const start = pos;
  let i = pos + 1;
  let value = "";
  while (i < source.length) {
    const ch = source[i];
    if (ch === quote) return { value, nextPos: i + 1 };
    if (isLineTerminator(ch)) {
      const loc = offsetToLineCol(offsets, start);
      return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Unterminated string literal") };
    }
    if (ch === "\\") {
      if (i + 1 >= source.length) {
        const loc = offsetToLineCol(offsets, start);
        return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Unterminated string escape") };
      }
      const next = source[i + 1];
      if (next === "\r" && source[i + 2] === "\n") {
        i += 3;
        continue;
      }
      if (isLineTerminator(next)) {
        i += 2;
        continue;
      }
      const escapes = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", "0": "\0" };
      value += Object.hasOwn(escapes, next) ? escapes[next] : next;
      i += 2;
      continue;
    }
    value += ch;
    i++;
  }
  const loc = offsetToLineCol(offsets, start);
  return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Unterminated string literal") };
}

// governs: none
function readRegexLiteral(source, pos, offsets, filePath) {
  const start = pos;
  let i = pos + 1;
  let inClass = false;
  while (i < source.length) {
    const ch = source[i];
    if (isLineTerminator(ch)) {
      const loc = offsetToLineCol(offsets, start);
      return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Unterminated regular expression literal") };
    }
    if (ch === "\\") {
      if (i + 1 >= source.length || isLineTerminator(source[i + 1])) {
        const loc = offsetToLineCol(offsets, start);
        return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Unterminated regular expression escape") };
      }
      i += 2;
      continue;
    }
    if (ch === "[") inClass = true;
    else if (ch === "]" && inClass) inClass = false;
    else if (ch === "/" && !inClass) {
      i++;
      while (i < source.length) {
        const cp = source.codePointAt(i);
        const flagCh = String.fromCodePoint(cp);
        if (!ID_CONTINUE_RE.test(flagCh)) break;
        i += flagCh.length;
      }
      return { raw: source.slice(start, i), nextPos: i };
    }
    i++;
  }
  const loc = offsetToLineCol(offsets, start);
  return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Unterminated regular expression literal") };
}

// governs: none
function readTemplateSegment(source, pos, isHead, offsets, filePath) {
  const start = pos;
  let i = pos + 1; // skips opening '`' or closing '}' of interpolation
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      if (i + 1 >= source.length) {
        const loc = offsetToLineCol(offsets, start);
        return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Unterminated template escape") };
      }
      i += 2;
      continue;
    }
    if (ch === "`") {
      return {
        type: isHead ? "template" : "template_tail",
        raw: source.slice(start, i + 1),
        nextPos: i + 1,
        hasInterpolation: false,
      };
    }
    if (ch === "$" && source[i + 1] === "{") {
      return {
        type: isHead ? "template_head" : "template_middle",
        raw: source.slice(start, i),
        exprStart: i,
        nextPos: i + 2,
        hasInterpolation: true,
      };
    }
    i++;
  }
  const loc = offsetToLineCol(offsets, start);
  return { error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Unterminated template literal") };
}

/**
 * Single-pass O(N) ES module tokenizer.
 * Preserves `${` / `}` template boundaries on a typed delimiter stack, skips line-1 shebangs,
 * tracks expression vs division for `/` and fails closed with `syntax_error` on malformed tokens or unmatched delimiters.
 */
// governs: B-c9227fd3
function tokenizeModule(filePath, source) {
  if (typeof source !== "string") {
    return { ok: false, error: makeError(filePath, 1, 1, "syntax_error", null, "Module source must be a string") };
  }
  if (source.trim().length === 0) {
    return { ok: false, error: makeError(filePath, 1, 1, "syntax_error", null, "Module source is empty") };
  }
  const offsets = buildLineOffsets(source);
  const tokens = [];
  const stack = [];
  const matchingClose = new Map();
  let pos = 0;

  if (source.startsWith("#!")) {
    while (pos < source.length && !isLineTerminator(source[pos])) pos++;
  }

  let expectRegex = true;
  let hadNewline = false;
  let rootTernaryDepth = 0;

  const currentTernaryInc = () => {
    if (stack.length) stack.at(-1).ternaryDepth++;
    else rootTernaryDepth++;
  };
  const currentTernaryDec = () => {
    if (stack.length) {
      if (stack.at(-1).ternaryDepth > 0) {
        stack.at(-1).ternaryDepth--;
        return true;
      }
      return false;
    }
    if (rootTernaryDepth > 0) {
      rootTernaryDepth--;
      return true;
    }
    return false;
  };

  const pushToken = (token) => {
    token.index = tokens.length;
    token.hadNewlineBefore = hadNewline;
    hadNewline = false;
    tokens.push(token);
    return token;
  };

  while (pos < source.length) {
    const ch = source[pos];

    if (isLineTerminator(ch)) {
      if (ch === "\r" && source[pos + 1] === "\n") pos += 2;
      else pos += 1;
      hadNewline = true;
      continue;
    }

    if (SPACE_RE.test(ch)) {
      pos += 1;
      continue;
    }

    if (ch === "/" && source[pos + 1] === "/") {
      pos += 2;
      while (pos < source.length && !isLineTerminator(source[pos])) pos++;
      continue;
    }

    if (ch === "/" && source[pos + 1] === "*") {
      const commentStart = pos;
      pos += 2;
      let closed = false;
      while (pos < source.length) {
        if (source[pos] === "*" && source[pos + 1] === "/") {
          pos += 2;
          closed = true;
          break;
        }
        if (isLineTerminator(source[pos])) hadNewline = true;
        pos += 1;
      }
      if (!closed) {
        const loc = offsetToLineCol(offsets, commentStart);
        return { ok: false, error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Unterminated block comment") };
      }
      continue;
    }

    if (ch === "'" || ch === "\"") {
      const loc = offsetToLineCol(offsets, pos);
      const str = readStringLiteral(source, pos, offsets, filePath);
      if (str.error) return { ok: false, error: str.error };
      pushToken({ type: "string", value: str.value, pos, end: str.nextPos, line: loc.line, column: loc.column });
      pos = str.nextPos;
      expectRegex = false;
      continue;
    }

    if (ch === "`") {
      const loc = offsetToLineCol(offsets, pos);
      const tpl = readTemplateSegment(source, pos, true, offsets, filePath);
      if (tpl.error) return { ok: false, error: tpl.error };
      if (!tpl.hasInterpolation) {
        pushToken({ type: "template", value: tpl.raw, pos, end: tpl.nextPos, line: loc.line, column: loc.column });
        pos = tpl.nextPos;
        expectRegex = false;
      } else {
        pushToken({ type: "template_head", value: tpl.raw, pos, end: tpl.exprStart, line: loc.line, column: loc.column });
        const interpLoc = offsetToLineCol(offsets, tpl.exprStart);
        const interpTok = pushToken({ type: "punct", value: "${", pos: tpl.exprStart, end: tpl.nextPos, line: interpLoc.line, column: interpLoc.column });
        stack.push({ kind: "${", ternaryDepth: 0, tokenIndex: interpTok.index, pos: tpl.exprStart, line: interpLoc.line, column: interpLoc.column });
        pos = tpl.nextPos;
        expectRegex = true;
      }
      continue;
    }

    if (ch === "/" && expectRegex) {
      const loc = offsetToLineCol(offsets, pos);
      const re = readRegexLiteral(source, pos, offsets, filePath);
      if (re.error) return { ok: false, error: re.error };
      pushToken({ type: "regex", value: re.raw, pos, end: re.nextPos, line: loc.line, column: loc.column });
      pos = re.nextPos;
      expectRegex = false;
      continue;
    }

    if (ch === "#") {
      const loc = offsetToLineCol(offsets, pos);
      const ident = readIdentifier(source, pos + 1, offsets, filePath);
      if (!ident) {
        return { ok: false, error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Invalid private identifier '#'") };
      }
      if (ident.error) return { ok: false, error: ident.error };
      pushToken({ type: "private_id", value: `#${ident.value}`, pos, end: ident.nextPos, line: loc.line, column: loc.column });
      pos = ident.nextPos;
      expectRegex = false;
      continue;
    }

    if (isDigit(ch) || (ch === "." && isDigit(source[pos + 1] ?? ""))) {
      const loc = offsetToLineCol(offsets, pos);
      const num = readNumericLiteral(source, pos, offsets, filePath);
      if (num.error) return { ok: false, error: num.error };
      pushToken({ type: "number", value: num.raw, pos, end: num.nextPos, line: loc.line, column: loc.column });
      pos = num.nextPos;
      expectRegex = false;
      continue;
    }

    const cp = source.codePointAt(pos);
    const cpCh = String.fromCodePoint(cp);
    if (ID_START_RE.test(cpCh) || (ch === "\\" && source[pos + 1] === "u")) {
      const loc = offsetToLineCol(offsets, pos);
      const ident = readIdentifier(source, pos, offsets, filePath);
      if (ident?.error) return { ok: false, error: ident.error };
      if (!ident) {
        return { ok: false, error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Malformed identifier") };
      }
      const prev = tokens.at(-1);
      const afterDot = prev?.type === "punct" && (prev.value === "." || prev.value === "?.");
      const tok = pushToken({ type: "id", value: ident.value, pos, end: ident.nextPos, line: loc.line, column: loc.column });
      pos = ident.nextPos;
      if (afterDot) {
        expectRegex = false;
      } else if (tok.value === "this" || tok.value === "super" || tok.value === "null" || tok.value === "true" || tok.value === "false") {
        expectRegex = false;
      } else if (NON_VALUE_KEYWORDS.has(tok.value)) {
        expectRegex = true;
      } else {
        expectRegex = false;
      }
      continue;
    }

    // Punctuators: special-case `?.` not followed by a digit (to distinguish `a?.5:b` ternary).
    let punct = null;
    if (ch === "?" && source[pos + 1] === "." && !isDigit(source[pos + 2] ?? "")) {
      punct = "?.";
    } else {
      for (const candidate of MULTI_PUNCTUATORS) {
        if (source.startsWith(candidate, pos)) {
          punct = candidate;
          break;
        }
      }
      if (!punct && "()[]{}.,;<>+-*%&|^!~?:=/".includes(ch)) {
        punct = ch;
      }
    }

    if (!punct) {
      const loc = offsetToLineCol(offsets, pos);
      return { ok: false, error: makeError(filePath, loc.line, loc.column, "syntax_error", null, `Unexpected character '${cpCh}'`) };
    }

    const loc = offsetToLineCol(offsets, pos);
    const prev = tokens.at(-1);
    const prevPrev = tokens.at(-2);
    const prevAfterDot = Boolean(prevPrev?.type === "punct" && (prevPrev.value === "." || prevPrev.value === "?."));
    const endPos = pos + punct.length;

    if (punct === "?") {
      currentTernaryInc();
    }

    if (punct === "(") {
      const control = Boolean(
        !prevAfterDot && prev && prev.type === "id" && (
          STATEMENT_PAREN_KEYWORDS.has(prev.value)
          || (prev.value === "await" && prevPrev?.type === "id" && prevPrev.value === "for"
            && !(tokens.at(-3)?.type === "punct" && (tokens.at(-3).value === "." || tokens.at(-3).value === "?.")))
        ),
      );
      const tok = pushToken({ type: "punct", value: "(", pos, end: endPos, line: loc.line, column: loc.column });
      stack.push({ kind: "(", control, ternaryDepth: 0, tokenIndex: tok.index, pos, line: loc.line, column: loc.column });
      pos = endPos;
      expectRegex = true;
      continue;
    }

    if (punct === "[") {
      const tok = pushToken({ type: "punct", value: "[", pos, end: endPos, line: loc.line, column: loc.column });
      stack.push({ kind: "[", ternaryDepth: 0, tokenIndex: tok.index, pos, line: loc.line, column: loc.column });
      pos = endPos;
      expectRegex = true;
      continue;
    }

    if (punct === "{") {
      const isColonExpr = Boolean(prev?.type === "punct" && prev.value === ":" && prev.isExprColon);
      const isExprBrace = isColonExpr || Boolean(
        prev && !prevAfterDot && EXPR_BRACE_PREDECESSORS.has(prev.value),
      );
      const tok = pushToken({ type: "punct", value: "{", pos, end: endPos, line: loc.line, column: loc.column });
      stack.push({ kind: "{", block: !isExprBrace, ternaryDepth: 0, tokenIndex: tok.index, pos, line: loc.line, column: loc.column });
      pos = endPos;
      expectRegex = true;
      continue;
    }

    if (punct === ")" || punct === "]") {
      const expected = punct === ")" ? "(" : "[";
      const top = stack.pop();
      if (!top || top.kind !== expected) {
        return { ok: false, error: makeError(filePath, loc.line, loc.column, "syntax_error", null, `Unmatched '${punct}'`) };
      }
      const tok = pushToken({ type: "punct", value: punct, pos, end: endPos, line: loc.line, column: loc.column });
      matchingClose.set(top.tokenIndex, tok.index);
      pos = endPos;
      expectRegex = punct === ")" ? top.control : false;
      continue;
    }

    if (punct === "}") {
      const top = stack.pop();
      if (!top || (top.kind !== "{" && top.kind !== "${")) {
        return { ok: false, error: makeError(filePath, loc.line, loc.column, "syntax_error", null, "Unmatched '}'") };
      }
      if (top.kind === "${") {
        const closeTok = pushToken({ type: "punct", value: "}", fromTemplate: true, pos, end: endPos, line: loc.line, column: loc.column });
        matchingClose.set(top.tokenIndex, closeTok.index);
        const tpl = readTemplateSegment(source, pos, false, offsets, filePath);
        if (tpl.error) return { ok: false, error: tpl.error };
        const tplLoc = offsetToLineCol(offsets, pos);
        if (!tpl.hasInterpolation) {
          pushToken({ type: "template_tail", value: tpl.raw, pos, end: tpl.nextPos, line: tplLoc.line, column: tplLoc.column });
          pos = tpl.nextPos;
          expectRegex = false;
        } else {
          pushToken({ type: "template_middle", value: tpl.raw, pos, end: tpl.exprStart, line: tplLoc.line, column: tplLoc.column });
          const nextInterpLoc = offsetToLineCol(offsets, tpl.exprStart);
          const nextInterpTok = pushToken({ type: "punct", value: "${", pos: tpl.exprStart, end: tpl.nextPos, line: nextInterpLoc.line, column: nextInterpLoc.column });
          stack.push({ kind: "${", ternaryDepth: 0, tokenIndex: nextInterpTok.index, pos: tpl.exprStart, line: nextInterpLoc.line, column: nextInterpLoc.column });
          pos = tpl.nextPos;
          expectRegex = true;
        }
        continue;
      }
      const tok = pushToken({ type: "punct", value: "}", pos, end: endPos, line: loc.line, column: loc.column });
      matchingClose.set(top.tokenIndex, tok.index);
      pos = endPos;
      expectRegex = top.block;
      continue;
    }

    const wasExpectRegex = expectRegex;
    const isColon = punct === ":";
    const inObjectLiteral = stack.at(-1)?.kind === "{" && !stack.at(-1).block;
    const isExprColon = isColon && (currentTernaryDec() || inObjectLiteral);
    const tok = pushToken({ type: "punct", value: punct, isExprColon, pos, end: endPos, line: loc.line, column: loc.column });
    pos = endPos;
    if ((punct === "++" || punct === "--") && !wasExpectRegex && !tok.hadNewlineBefore) {
      expectRegex = false;
    } else {
      expectRegex = true;
    }
  }

  if (stack.length > 0) {
    const unclosed = stack.at(-1);
    return {
      ok: false,
      error: makeError(filePath, unclosed.line, unclosed.column, "syntax_error", null, `Unclosed delimiter '${unclosed.kind}'`),
    };
  }

  return { ok: true, tokens, matchingClose, offsets };
}

/**
 * Recursive-descent ES module parser and lexical-scope analyzer.
 * Validates declaration/module headers fail-closed and tracks hoisted, block, loop, catch,
 * parameter-default, destructuring, class-private, and ESM import/export bindings.
 */
// governs: B-c9227fd3
class ModuleAnalyzer {
  constructor(filePath, tokens, matchingClose) {
    this.filePath = slashPath(filePath);
    this.tokens = tokens;
    this.matchingClose = matchingClose;
    this.pos = 0;
    this.moduleScope = this.makeScope("module", null);
    this.scope = this.moduleScope;
    this.references = [];
    this.privateRefs = [];
    this.imports = [];
    this.directExports = new Set();
    this.starExports = [];
    this.reExports = [];
    this.localExportRefs = [];
    this.pendingCoverInit = null;
  }

  makeScope(kind, parent) {
    const varTarget = kind === "module" || kind === "function" || kind === "static_block"
      ? null
      : (parent?.varTarget ?? parent);
    const scope = {
      kind,
      parent,
      bindings: new Set(),
      privateBindings: kind === "class" ? new Set() : null,
      varTarget: null,
    };
    scope.varTarget = varTarget ?? scope;
    return scope;
  }

  pushScope(kind) {
    this.scope = this.makeScope(kind, this.scope);
    return this.scope;
  }

  popScope(saved) {
    this.scope = saved;
  }

  peek(offset = 0) {
    return this.tokens[this.pos + offset] ?? null;
  }

  atEnd() {
    return this.pos >= this.tokens.length;
  }

  isValue(value, offset = 0) {
    const tok = this.peek(offset);
    return tok !== null && tok.type === "punct" && tok.value === value;
  }

  isId(value, offset = 0) {
    const tok = this.peek(offset);
    return tok !== null && tok.type === "id" && (value === undefined || tok.value === value);
  }

  syntaxFail(message, token = this.peek() ?? this.tokens.at(-1)) {
    const line = token?.line ?? 1;
    const column = token?.column ?? 1;
    const err = new Error(message);
    err.staticError = makeError(this.filePath, line, column, "syntax_error", null, message);
    throw err;
  }

  consume(expectedValue = null) {
    const tok = this.peek();
    if (!tok) this.syntaxFail(expectedValue ? `Expected '${expectedValue}' at end of file` : "Unexpected end of file");
    if (expectedValue !== null && tok.value !== expectedValue) {
      this.syntaxFail(`Expected '${expectedValue}' but found '${tok.value}'`, tok);
    }
    this.pos++;
    return tok;
  }

  match(value) {
    if (!this.isValue(value)) return false;
    this.pos++;
    return true;
  }

  consumeSemicolon() {
    const tok = this.peek();
    if (!tok) return;
    if (tok.type === "punct" && tok.value === ";") {
      this.pos++;
      return;
    }
    if ((tok.type === "punct" && tok.value === "}") || tok.hadNewlineBefore) return;
    this.syntaxFail(`Expected ';' or newline before '${tok.value}'`, tok);
  }

  isBindingIdentifier(tok) {
    return Boolean(tok && tok.type === "id" && !RESERVED_WORDS.has(tok.value));
  }

  bindName(name, scope, kind = "lexical") {
    const target = kind === "var" ? scope.varTarget : scope;
    target.bindings.add(name);
  }

  recordRef(tok, scope = this.scope) {
    if (!tok || tok.type !== "id") return;
    if (RESERVED_WORDS.has(tok.value)) return;
    this.references.push({ name: tok.value, scope, line: tok.line, column: tok.column });
  }

  recordPrivateRef(tok, scope = this.scope) {
    if (!tok || tok.type !== "private_id") return;
    this.privateRefs.push({ name: tok.value, scope, line: tok.line, column: tok.column });
  }

  analyze() {
    while (!this.atEnd()) {
      this.parseModuleItem();
    }
    const errors = [];
    for (const ref of this.localExportRefs) {
      if (!this.moduleScope.bindings.has(ref.name)) {
        errors.push(makeError(this.filePath, ref.line, ref.column, "undeclared_identifier", ref.name, `Exported binding '${ref.name}' is not declared`));
      }
    }
    for (const ref of this.references) {
      if (!this.isDeclared(ref.name, ref.scope)) {
        errors.push(makeError(this.filePath, ref.line, ref.column, "undeclared_identifier", ref.name, `Undeclared identifier '${ref.name}'`));
      }
    }
    for (const ref of this.privateRefs) {
      if (!this.isPrivateDeclared(ref.name, ref.scope)) {
        errors.push(makeError(this.filePath, ref.line, ref.column, "undeclared_identifier", ref.name, `Undeclared private identifier '${ref.name}'`));
      }
    }
    errors.sort((a, b) => (a.line - b.line) || (a.column - b.column));
    return errors;
  }

  isDeclared(name, scope) {
    for (let cur = scope; cur; cur = cur.parent) {
      if (cur.bindings.has(name)) return true;
      if (name === "arguments" && (cur.kind === "class" || cur.kind === "static_block")) return false;
    }
    return NODE_GLOBALS.has(name);
  }

  isPrivateDeclared(name, scope) {
    for (let cur = scope; cur; cur = cur.parent) {
      if (cur.kind === "class" && cur.privateBindings.has(name)) return true;
    }
    return false;
  }

  parseModuleItem() {
    const tok = this.peek();
    if (!tok) return;
    if (tok.type === "id" && tok.value === "import") {
      const next = this.peek(1);
      if (next && (next.value === "(" || next.value === ".")) {
        this.parseStatement({ allowLexical: true });
        return;
      }
      this.parseImportDeclaration();
      return;
    }
    if (tok.type === "id" && tok.value === "export") {
      this.parseExportDeclaration();
      return;
    }
    this.parseStatement({ allowLexical: true });
  }

  parseImportDeclaration() {
    const importTok = this.consume("import");
    const bindings = [];
    const next = this.peek();
    if (!next) this.syntaxFail("Incomplete import declaration", importTok);

    if (next.type === "string") {
      const spec = this.consume().value;
      this.consumeImportAttributes();
      this.consumeSemicolon();
      this.imports.push({ specifier: spec, line: importTok.line, column: importTok.column, bindings });
      return;
    }

    if (this.isBindingIdentifier(next)) {
      const defTok = this.consume();
      this.bindName(defTok.value, this.moduleScope, "lexical");
      bindings.push({ imported: "default", local: defTok.value, line: defTok.line, column: defTok.column });
      if (this.match(",")) {
        this.parseImportClauseTail(bindings, importTok);
      }
    } else if (next.value === "*" || next.value === "{") {
      this.parseImportClauseTail(bindings, importTok);
    } else {
      this.syntaxFail("Invalid import declaration header", next);
    }

    const fromTok = this.peek();
    if (!fromTok || fromTok.type !== "id" || fromTok.value !== "from") {
      this.syntaxFail("Expected 'from' in import declaration", fromTok ?? importTok);
    }
    this.consume();
    const specTok = this.peek();
    if (!specTok || specTok.type !== "string") {
      this.syntaxFail("Expected string module specifier in import declaration", specTok ?? fromTok);
    }
    const specifier = this.consume().value;
    this.consumeImportAttributes();
    this.consumeSemicolon();
    this.imports.push({ specifier, line: importTok.line, column: importTok.column, bindings });
  }

  parseImportClauseTail(bindings, importTok) {
    if (this.match("*")) {
      const asTok = this.peek();
      if (!asTok || asTok.type !== "id" || asTok.value !== "as") {
        this.syntaxFail("Expected 'as' after 'import *'", asTok ?? importTok);
      }
      this.consume();
      const nsTok = this.peek();
      if (!this.isBindingIdentifier(nsTok)) {
        this.syntaxFail("Expected namespace identifier in import", nsTok ?? asTok);
      }
      this.consume();
      this.bindName(nsTok.value, this.moduleScope, "lexical");
      bindings.push({ imported: "*", local: nsTok.value, line: nsTok.line, column: nsTok.column });
      return;
    }
    if (this.match("{")) {
      while (!this.isValue("}")) {
        const impTok = this.peek();
        if (!impTok) this.syntaxFail("Unterminated import specifier list", importTok);
        let importedName;
        if (impTok.type === "string") {
          importedName = this.consume().value;
        } else if (impTok.type === "id") {
          importedName = this.consume().value;
        } else {
          this.syntaxFail("Invalid import specifier", impTok);
        }
        let localTok = impTok;
        if (this.isId("as")) {
          this.consume();
          localTok = this.peek();
          if (!this.isBindingIdentifier(localTok)) {
            this.syntaxFail("Expected local binding name after 'as'", localTok ?? impTok);
          }
          this.consume();
        } else if (impTok.type !== "id" || RESERVED_WORDS.has(impTok.value)) {
          this.syntaxFail(`Imported name '${importedName}' requires 'as <ident>'`, impTok);
        }
        this.bindName(localTok.value, this.moduleScope, "lexical");
        bindings.push({ imported: importedName, local: localTok.value, line: impTok.line, column: impTok.column });
        if (!this.match(",")) break;
      }
      this.consume("}");
      return;
    }
    this.syntaxFail("Expected '*' or '{' in import declaration", this.peek() ?? importTok);
  }

  consumeImportAttributes() {
    if (this.isId("with") || this.isId("assert")) {
      if (this.peek(1)?.value === "{") {
        this.consume();
        this.skipBalanced("{", "}");
      }
    }
  }

  skipBalanced(openVal, closeVal) {
    this.consume(openVal);
    let depth = 1;
    while (!this.atEnd() && depth > 0) {
      const t = this.consume();
      if (t.value === openVal) depth++;
      else if (t.value === closeVal) depth--;
    }
  }

  parseExportDeclaration() {
    const exportTok = this.consume("export");
    const next = this.peek();
    if (!next) this.syntaxFail("Incomplete export declaration", exportTok);

    if (next.type === "id" && next.value === "default") {
      this.consume();
      this.directExports.add("default");
      const afterDefault = this.peek();
      if (!afterDefault) this.syntaxFail("Incomplete export default declaration", exportTok);
      if (this.isId("function") || (this.isId("async") && this.isId("function", 1) && !this.peek(1).hadNewlineBefore)) {
        this.parseFunction({ declaration: true, allowAnonymous: true, bindIn: this.moduleScope });
        return;
      }
      if (this.isId("class")) {
        this.parseClass({ declaration: true, allowAnonymous: true, bindIn: this.moduleScope });
        return;
      }
      this.parseAssignmentExpression(true);
      this.consumeSemicolon();
      return;
    }

    if (next.value === "*") {
      this.consume();
      let exportedNs = null;
      if (this.isId("as")) {
        this.consume();
        const nsTok = this.peek();
        if (!nsTok || (nsTok.type !== "id" && nsTok.type !== "string")) {
          this.syntaxFail("Expected identifier after 'export * as'", nsTok ?? exportTok);
        }
        this.consume();
        exportedNs = nsTok.value;
      }
      if (!this.isId("from")) this.syntaxFail("Expected 'from' in export * declaration", this.peek() ?? exportTok);
      this.consume();
      const specTok = this.peek();
      if (!specTok || specTok.type !== "string") {
        this.syntaxFail("Expected module specifier string in export *", specTok ?? exportTok);
      }
      const specifier = this.consume().value;
      this.consumeImportAttributes();
      this.consumeSemicolon();
      if (exportedNs !== null) {
        this.directExports.add(exportedNs);
        this.starExports.push({ specifier, asNamespace: exportedNs, line: exportTok.line, column: exportTok.column });
      } else {
        this.starExports.push({ specifier, asNamespace: null, line: exportTok.line, column: exportTok.column });
      }
      return;
    }

    if (next.value === "{") {
      this.consume("{");
      const entries = [];
      while (!this.isValue("}")) {
        const localTok = this.peek();
        if (!localTok || (localTok.type !== "id" && localTok.type !== "string")) {
          this.syntaxFail("Invalid export specifier", localTok ?? exportTok);
        }
        this.consume();
        let exportedName = localTok.value;
        if (this.isId("as")) {
          this.consume();
          const asTok = this.peek();
          if (!asTok || (asTok.type !== "id" && asTok.type !== "string")) {
            this.syntaxFail("Expected export name after 'as'", asTok ?? localTok);
          }
          this.consume();
          exportedName = asTok.value;
        }
        entries.push({ imported: localTok.value, exported: exportedName, line: localTok.line, column: localTok.column, localType: localTok.type });
        if (!this.match(",")) break;
      }
      this.consume("}");
      if (this.isId("from")) {
        this.consume();
        const specTok = this.peek();
        if (!specTok || specTok.type !== "string") {
          this.syntaxFail("Expected string specifier after 'from' in export", specTok ?? exportTok);
        }
        const specifier = this.consume().value;
        this.consumeImportAttributes();
        this.consumeSemicolon();
        this.reExports.push({ specifier, entries, line: exportTok.line, column: exportTok.column });
        return;
      }
      this.consumeSemicolon();
      for (const entry of entries) {
        if (entry.localType !== "id" || RESERVED_WORDS.has(entry.imported)) {
          this.syntaxFail(`Local export '${entry.imported}' must be an identifier`, exportTok);
        }
        this.directExports.add(entry.exported);
        this.localExportRefs.push({ name: entry.imported, line: entry.line, column: entry.column });
      }
      return;
    }

    if (next.type === "id" && (next.value === "const" || next.value === "let" || next.value === "var")) {
      const bound = this.parseVariableDeclaration(next.value, { allowIn: true, consumeSemi: true });
      for (const name of bound) this.directExports.add(name);
      return;
    }

    if (this.isId("function") || (this.isId("async") && this.isId("function", 1) && !this.peek(1).hadNewlineBefore)) {
      const fnName = this.parseFunction({ declaration: true, allowAnonymous: false, bindIn: this.moduleScope });
      if (fnName) this.directExports.add(fnName);
      return;
    }

    if (this.isId("class")) {
      const clsName = this.parseClass({ declaration: true, allowAnonymous: false, bindIn: this.moduleScope });
      if (clsName) this.directExports.add(clsName);
      return;
    }

    this.syntaxFail(`Invalid export declaration near '${next.value}'`, next);
  }

  parseStatement({ allowLexical = false } = {}) {
    const tok = this.peek();
    if (!tok) return;

    if (tok.type === "punct" && tok.value === ";") {
      this.consume();
      return;
    }

    if (tok.type === "punct" && tok.value === "{") {
      this.parseBlock();
      return;
    }

    if (tok.type === "id") {
      if (tok.value === "import" || tok.value === "export") {
        if (tok.value === "import" && (this.peek(1)?.value === "(" || this.peek(1)?.value === ".")) {
          this.parseExpression(true);
          this.consumeSemicolon();
          return;
        }
        this.syntaxFail(`'${tok.value}' declaration may only appear at top level`, tok);
      }

      if (tok.value === "const" || tok.value === "let") {
        if (!allowLexical) {
          this.syntaxFail(`Lexical declaration '${tok.value}' cannot appear in single-statement context`, tok);
        }
        this.parseVariableDeclaration(tok.value, { allowIn: true, consumeSemi: true });
        return;
      }

      if (tok.value === "var") {
        this.parseVariableDeclaration(tok.value, { allowIn: true, consumeSemi: true });
        return;
      }

      if (tok.value === "function" || (tok.value === "async" && this.isId("function", 1) && !this.peek(1).hadNewlineBefore)) {
        if (!allowLexical) {
          this.syntaxFail("Function declaration cannot appear in single-statement context", tok);
        }
        this.parseFunction({ declaration: true, allowAnonymous: false, bindIn: this.scope });
        return;
      }

      if (tok.value === "class") {
        if (!allowLexical) {
          this.syntaxFail("Class declaration cannot appear in single-statement context", tok);
        }
        this.parseClass({ declaration: true, allowAnonymous: false, bindIn: this.scope });
        return;
      }

      if (tok.value === "if") {
        this.consume();
        this.consume("(");
        this.parseExpression(true);
        this.consume(")");
        this.parseStatement({ allowLexical: false });
        if (this.isId("else")) {
          this.consume();
          this.parseStatement({ allowLexical: false });
        }
        return;
      }

      if (tok.value === "while") {
        this.consume();
        this.consume("(");
        this.parseExpression(true);
        this.consume(")");
        this.parseStatement({ allowLexical: false });
        return;
      }

      if (tok.value === "do") {
        this.consume();
        this.parseStatement({ allowLexical: false });
        this.consume("while");
        this.consume("(");
        this.parseExpression(true);
        this.consume(")");
        if (this.isValue(";")) this.consume();
        return;
      }

      if (tok.value === "for") {
        this.parseForStatement();
        return;
      }

      if (tok.value === "switch") {
        this.parseSwitchStatement();
        return;
      }

      if (tok.value === "try") {
        this.parseTryStatement();
        return;
      }

      if (tok.value === "return") {
        this.consume();
        const next = this.peek();
        if (next && next.value !== ";" && next.value !== "}" && !next.hadNewlineBefore) {
          this.parseExpression(true);
        }
        this.consumeSemicolon();
        return;
      }

      if (tok.value === "throw") {
        this.consume();
        const next = this.peek();
        if (!next || next.hadNewlineBefore) this.syntaxFail("Illegal newline after 'throw'", tok);
        this.parseExpression(true);
        this.consumeSemicolon();
        return;
      }

      if (tok.value === "break" || tok.value === "continue") {
        this.consume();
        const next = this.peek();
        if (next && next.type === "id" && !next.hadNewlineBefore) {
          this.consume(); // label name: skipped as variable reference
        }
        this.consumeSemicolon();
        return;
      }

      if (tok.value === "debugger") {
        this.consume();
        this.consumeSemicolon();
        return;
      }

      if (tok.value === "with" && this.peek(1)?.value === "(") {
        this.syntaxFail("'with' statement is not allowed in ES modules", tok);
      }

      if (this.isBindingIdentifier(tok) && this.peek(1)?.type === "punct" && this.peek(1)?.value === ":") {
        this.consume(); // label name
        this.consume(":");
        this.parseStatement({ allowLexical: false });
        return;
      }
    }

    this.parseExpression(true);
    this.consumeSemicolon();
  }

  parseBlock(kind = "block") {
    this.consume("{");
    const saved = this.scope;
    this.pushScope(kind);
    try {
      while (!this.isValue("}")) {
        if (this.atEnd()) this.syntaxFail("Unterminated block");
        this.parseStatement({ allowLexical: true });
      }
      this.consume("}");
    } finally {
      this.popScope(saved);
    }
  }

  parseForStatement() {
    this.consume("for");
    if (this.isId("await")) this.consume();
    this.consume("(");
    const saved = this.scope;
    const forScope = this.pushScope("for");
    try {
      if (this.match(";")) {
        if (!this.isValue(";")) this.parseExpression(true);
        this.consume(";");
        if (!this.isValue(")")) this.parseExpression(true);
        this.consume(")");
        this.parseStatement({ allowLexical: false });
        return;
      }

      const first = this.peek();
      if (first && first.type === "id" && (first.value === "const" || first.value === "let" || first.value === "var")) {
        const declKind = this.consume().value;
        const bindKind = declKind === "var" ? "var" : "lexical";
        const firstPatTok = this.peek();
        const isFirstDestruct = Boolean(firstPatTok && firstPatTok.type === "punct" && (firstPatTok.value === "{" || firstPatTok.value === "["));
        const firstNames = [];
        this.parseBindingPattern(forScope, bindKind, { collect: firstNames, allowDefault: true, allowIn: false });
        if (this.isId("in") || this.isId("of")) {
          const op = this.consume().value;
          // Evaluate RHS in enclosing scope so `for (const x of x)` cannot falsely see loop `x`
          this.popScope(saved);
          if (op === "of") this.parseAssignmentExpression(true);
          else this.parseExpression(true);
          this.scope = forScope;
          this.consume(")");
          this.parseStatement({ allowLexical: false });
          return;
        }
        if (this.match("=")) {
          this.parseAssignmentExpression(false);
        } else if (declKind === "const" || isFirstDestruct) {
          this.syntaxFail(`Missing initializer in ${isFirstDestruct ? "destructuring" : "const"} declaration`, this.peek() ?? first);
        }
        while (this.match(",")) {
          const nextPatTok = this.peek();
          const isNextDestruct = Boolean(nextPatTok && nextPatTok.type === "punct" && (nextPatTok.value === "{" || nextPatTok.value === "["));
          this.parseBindingPattern(forScope, bindKind, { allowDefault: true, allowIn: false });
          if (this.match("=")) {
            this.parseAssignmentExpression(false);
          } else if (declKind === "const" || isNextDestruct) {
            this.syntaxFail(`Missing initializer in ${isNextDestruct ? "destructuring" : "const"} declaration`, this.peek() ?? first);
          }
        }
        this.consume(";");
        if (!this.isValue(";")) this.parseExpression(true);
        this.consume(";");
        if (!this.isValue(")")) this.parseExpression(true);
        this.consume(")");
        this.parseStatement({ allowLexical: false });
        return;
      }

      this.parseExpression(false, { allowCoverInit: true });
      if (this.isId("in") || this.isId("of")) {
        this.pendingCoverInit = null;
        const op = this.consume().value;
        if (op === "of") this.parseAssignmentExpression(true);
        else this.parseExpression(true);
        this.consume(")");
        this.parseStatement({ allowLexical: false });
        return;
      }
      if (this.pendingCoverInit) {
        this.syntaxFail("Invalid shorthand property initializer", this.pendingCoverInit);
      }
      this.consume(";");
      if (!this.isValue(";")) this.parseExpression(true);
      this.consume(";");
      if (!this.isValue(")")) this.parseExpression(true);
      this.consume(")");
      this.parseStatement({ allowLexical: false });
    } finally {
      this.popScope(saved);
    }
  }

  parseSwitchStatement() {
    this.consume("switch");
    this.consume("(");
    this.parseExpression(true);
    this.consume(")");
    this.consume("{");
    const saved = this.scope;
    this.pushScope("block");
    try {
      while (!this.isValue("}")) {
        if (this.atEnd()) this.syntaxFail("Unterminated switch statement");
        if (this.isId("case")) {
          this.consume();
          this.parseExpression(true);
          this.consume(":");
        } else if (this.isId("default")) {
          this.consume();
          this.consume(":");
        } else {
          this.parseStatement({ allowLexical: true });
        }
      }
      this.consume("}");
    } finally {
      this.popScope(saved);
    }
  }

  parseTryStatement() {
    const tryTok = this.consume("try");
    this.parseBlock("block");
    let hasHandler = false;
    if (this.isId("catch")) {
      hasHandler = true;
      this.consume();
      const saved = this.scope;
      const catchScope = this.pushScope("catch");
      try {
        if (this.match("(")) {
          this.parseBindingPattern(catchScope, "lexical", { allowDefault: true, allowIn: true });
          this.consume(")");
        }
        this.consume("{");
        while (!this.isValue("}")) {
          if (this.atEnd()) this.syntaxFail("Unterminated catch block");
          this.parseStatement({ allowLexical: true });
        }
        this.consume("}");
      } finally {
        this.popScope(saved);
      }
    }
    if (this.isId("finally")) {
      hasHandler = true;
      this.consume();
      this.parseBlock("block");
    }
    if (!hasHandler) {
      this.syntaxFail("Missing catch or finally after try", tryTok);
    }
  }

  parseVariableDeclaration(declKind, { allowIn = true, consumeSemi = true } = {}) {
    const kwTok = this.consume(declKind);
    const bindKind = declKind === "var" ? "var" : "lexical";
    const bound = [];
    for (;;) {
      const next = this.peek();
      if (!next || (!this.isBindingIdentifier(next) && next.value !== "{" && next.value !== "[")) {
        this.syntaxFail(`Expected variable identifier or destructuring pattern after '${declKind}'`, next ?? kwTok);
      }
      const isDestruct = next.type === "punct" && (next.value === "{" || next.value === "[");
      this.parseBindingPattern(this.scope, bindKind, { collect: bound, allowDefault: true, allowIn });
      if (this.match("=")) {
        this.parseAssignmentExpression(allowIn);
      } else if (declKind === "const" || isDestruct) {
        this.syntaxFail(`Missing initializer in ${isDestruct ? "destructuring" : "const"} declaration`, this.peek() ?? kwTok);
      }
      if (!this.match(",")) break;
    }
    if (consumeSemi) this.consumeSemicolon();
    return bound;
  }

  parseBindingPattern(targetScope, bindKind, { collect = null, allowDefault = true, allowIn = true } = {}) {
    const tok = this.peek();
    if (!tok) this.syntaxFail("Unexpected end of file in binding pattern");

    if (this.isBindingIdentifier(tok)) {
      this.consume();
      this.bindName(tok.value, targetScope, bindKind);
      if (collect) collect.push(tok.value);
      return;
    }

    if (tok.value === "{") {
      this.consume("{");
      while (!this.isValue("}")) {
        if (this.atEnd()) this.syntaxFail("Unterminated object binding pattern", tok);
        if (this.match("...")) {
          const restTok = this.peek();
          if (!this.isBindingIdentifier(restTok)) {
            this.syntaxFail("Rest element in object pattern must be an identifier", restTok ?? tok);
          }
          this.consume();
          this.bindName(restTok.value, targetScope, bindKind);
          if (collect) collect.push(restTok.value);
          if (this.isValue(",")) {
            this.syntaxFail("Rest element cannot have a trailing comma", this.peek());
          }
          break;
        }
        if (this.isValue("[")) {
          this.consume("[");
          this.parseExpression(true);
          this.consume("]");
          this.consume(":");
          this.parseBindingPattern(targetScope, bindKind, { collect, allowDefault: true, allowIn });
          if (allowDefault && this.match("=")) this.parseAssignmentExpression(allowIn);
        } else {
          const keyTok = this.peek();
          if (!keyTok || (keyTok.type !== "id" && keyTok.type !== "string" && keyTok.type !== "number")) {
            this.syntaxFail("Invalid property key in object binding pattern", keyTok ?? tok);
          }
          this.consume();
          if (this.match(":")) {
            this.parseBindingPattern(targetScope, bindKind, { collect, allowDefault: true, allowIn });
            if (allowDefault && this.match("=")) this.parseAssignmentExpression(allowIn);
          } else {
            if (!this.isBindingIdentifier(keyTok)) {
              this.syntaxFail(`Invalid shorthand binding '${keyTok.value}'`, keyTok);
            }
            this.bindName(keyTok.value, targetScope, bindKind);
            if (collect) collect.push(keyTok.value);
            if (allowDefault && this.match("=")) this.parseAssignmentExpression(allowIn);
          }
        }
        if (!this.match(",")) break;
      }
      this.consume("}");
      return;
    }

    if (tok.value === "[") {
      this.consume("[");
      while (!this.isValue("]")) {
        if (this.atEnd()) this.syntaxFail("Unterminated array binding pattern", tok);
        if (this.match(",")) continue;
        if (this.match("...")) {
          const restFirst = this.peek();
          this.parseBindingPattern(targetScope, bindKind, { collect, allowDefault: true, allowIn });
          if ((restFirst && this.isBindingIdentifier(restFirst)) && this.isValue("=")) {
            this.syntaxFail("Rest element cannot have a default initializer", this.peek());
          }
          if (this.isValue(",")) {
            this.syntaxFail("Rest element cannot have a trailing comma", this.peek());
          }
          break;
        }
        this.parseBindingPattern(targetScope, bindKind, { collect, allowDefault: true, allowIn });
        if (allowDefault && this.match("=")) this.parseAssignmentExpression(allowIn);
        if (!this.match(",")) break;
      }
      this.consume("]");
      return;
    }

    this.syntaxFail(`Unexpected token '${tok.value}' in binding pattern`, tok);
  }

  parseFunction({ declaration, allowAnonymous, bindIn }) {
    if (this.isId("async") && this.isId("function", 1) && !this.peek(1).hadNewlineBefore) {
      this.consume();
    }
    const fnTok = this.consume("function");
    this.match("*");

    const saved = this.scope;
    let name = null;
    if (this.isBindingIdentifier(this.peek())) {
      name = this.consume().value;
    } else if (declaration && !allowAnonymous) {
      this.syntaxFail("Function declaration requires a name", this.peek() ?? fnTok);
    }

    if (declaration && name && bindIn) {
      this.bindName(name, bindIn, "lexical");
    }

    // Function expression self-name lives in a scope wrapping params and body, not enclosing scope.
    let selfScope = saved;
    if (!declaration && name) {
      selfScope = this.makeScope("block", saved);
      selfScope.bindings.add(name);
    }

    if (!this.isValue("(")) {
      this.syntaxFail("Function header missing '('", this.peek() ?? fnTok);
    }

    const { fullParamScope } = this.parseFunctionParams(selfScope, { bindArguments: true });
    this.parseFunctionBody(fullParamScope);
    this.scope = saved;
    return name;
  }

  parseFunctionParams(parentScope, { bindArguments = false } = {}) {
    this.consume("(");
    let curScope = this.makeScope("function", parentScope);
    if (bindArguments) curScope.bindings.add("arguments");
    const saved = this.scope;
    try {
      while (!this.isValue(")")) {
        if (this.atEnd()) this.syntaxFail("Unterminated parameter list");

        const paramNames = [];
        if (this.match("...")) {
          this.scope = curScope;
          const restFirst = this.peek();
          this.parseParamPattern(curScope, paramNames);
          if (restFirst && this.isBindingIdentifier(restFirst) && this.isValue("=")) {
            this.syntaxFail("Rest parameter cannot have a default initializer", this.peek());
          }
          if (this.isValue("=")) {
            this.syntaxFail("Rest parameter cannot have a default initializer", this.peek());
          }
          const nextScope = this.makeScope("function", curScope);
          for (const n of paramNames) nextScope.bindings.add(n);
          curScope = nextScope;
          if (this.isValue(",")) {
            this.syntaxFail("Rest parameter cannot have a trailing comma", this.peek());
          }
          break;
        }

        // Default expressions evaluate in curScope BEFORE advancing to nextScope with this param's bindings.
        this.scope = curScope;
        this.parseParamPattern(curScope, paramNames);
        if (this.match("=")) {
          this.scope = curScope;
          this.parseAssignmentExpression(true);
        }
        const nextScope = this.makeScope("function", curScope);
        for (const n of paramNames) nextScope.bindings.add(n);
        curScope = nextScope;
        if (!this.match(",")) break;
      }
      this.consume(")");
    } finally {
      this.scope = saved;
    }
    return { fullParamScope: curScope };
  }

  parseParamPattern(boundSoFar, collect) {
    const tok = this.peek();
    if (!tok) this.syntaxFail("Unexpected end of file in parameter pattern");

    if (this.isBindingIdentifier(tok)) {
      this.consume();
      collect.push(tok.value);
      return;
    }

    if (tok.type === "punct" && tok.value === "{") {
      this.consume("{");
      let curScope = this.makeScope("block", boundSoFar);
      const prevScope = this.scope;
      try {
        while (!this.isValue("}")) {
          if (this.atEnd()) this.syntaxFail("Unterminated object parameter pattern", tok);
          this.scope = curScope;
          if (this.match("...")) {
            const restTok = this.peek();
            if (!this.isBindingIdentifier(restTok)) {
              this.syntaxFail("Rest element in object parameter must be an identifier", restTok ?? tok);
            }
            this.consume();
            collect.push(restTok.value);
            const nextScope = this.makeScope("block", curScope);
            nextScope.bindings.add(restTok.value);
            curScope = nextScope;
            if (this.isValue(",")) {
              this.syntaxFail("Rest element cannot have a trailing comma", this.peek());
            }
            break;
          }
          const added = [];
          if (this.isValue("[")) {
            this.consume("[");
            this.parseExpression(true);
            this.consume("]");
            this.consume(":");
            this.parseParamPattern(curScope, added);
            this.scope = curScope;
            if (this.match("=")) this.parseAssignmentExpression(true);
          } else {
            const keyTok = this.peek();
            if (!keyTok || (keyTok.type !== "id" && keyTok.type !== "string" && keyTok.type !== "number")) {
              this.syntaxFail("Invalid key in object parameter pattern", keyTok ?? tok);
            }
            this.consume();
            if (this.match(":")) {
              this.parseParamPattern(curScope, added);
              this.scope = curScope;
              if (this.match("=")) this.parseAssignmentExpression(true);
            } else {
              if (!this.isBindingIdentifier(keyTok)) {
                this.syntaxFail(`Invalid shorthand parameter '${keyTok.value}'`, keyTok);
              }
              if (this.match("=")) this.parseAssignmentExpression(true);
              added.push(keyTok.value);
            }
          }
          const nextScope = this.makeScope("block", curScope);
          for (const n of added) { collect.push(n); nextScope.bindings.add(n); }
          curScope = nextScope;
          if (!this.match(",")) break;
        }
        this.consume("}");
      } finally {
        this.scope = prevScope;
      }
      return;
    }

    if (tok.type === "punct" && tok.value === "[") {
      this.consume("[");
      let curScope = this.makeScope("block", boundSoFar);
      const prevScope = this.scope;
      try {
        while (!this.isValue("]")) {
          if (this.atEnd()) this.syntaxFail("Unterminated array parameter pattern", tok);
          this.scope = curScope;
          if (this.match(",")) continue;
          if (this.match("...")) {
            const restFirst = this.peek();
            const restNames = [];
            this.parseParamPattern(curScope, restNames);
            this.scope = curScope;
            if (restFirst && this.isBindingIdentifier(restFirst) && this.isValue("=")) {
              this.syntaxFail("Rest element cannot have a default initializer", this.peek());
            }
            const nextScope = this.makeScope("block", curScope);
            for (const n of restNames) { collect.push(n); nextScope.bindings.add(n); }
            curScope = nextScope;
            if (this.isValue(",")) {
              this.syntaxFail("Rest element cannot have a trailing comma", this.peek());
            }
            break;
          }
          const elemNames = [];
          this.parseParamPattern(curScope, elemNames);
          this.scope = curScope;
          if (this.match("=")) this.parseAssignmentExpression(true);
          const nextScope = this.makeScope("block", curScope);
          for (const n of elemNames) { collect.push(n); nextScope.bindings.add(n); }
          curScope = nextScope;
          if (!this.match(",")) break;
        }
        this.consume("]");
      } finally {
        this.scope = prevScope;
      }
      return;
    }

    this.syntaxFail(`Unexpected token '${tok.value}' in parameter`, tok);
  }

  parseFunctionBody(paramScope) {
    this.consume("{");
    const saved = this.scope;
    const bodyScope = this.makeScope("function", paramScope);
    this.scope = bodyScope;
    try {
      while (!this.isValue("}")) {
        if (this.atEnd()) this.syntaxFail("Unterminated function body");
        this.parseStatement({ allowLexical: true });
      }
      this.consume("}");
    } finally {
      this.scope = saved;
    }
  }

  parseClass({ declaration, allowAnonymous, bindIn }) {
    const clsTok = this.consume("class");
    const saved = this.scope;
    let name = null;
    if (this.isBindingIdentifier(this.peek())) {
      name = this.consume().value;
    } else if (declaration && !allowAnonymous) {
      this.syntaxFail("Class declaration requires a name", this.peek() ?? clsTok);
    }

    if (declaration && name && bindIn) {
      this.bindName(name, bindIn, "lexical");
    }

    if (this.isId("extends")) {
      this.consume();
      this.parseLeftHandSideExpression();
    }

    const classScope = this.makeScope("class", saved);
    if (name) classScope.bindings.add(name);
    this.scope = classScope;

    try {
      this.consume("{");
      while (!this.isValue("}")) {
        if (this.atEnd()) this.syntaxFail("Unterminated class body", clsTok);
        if (this.match(";")) continue;

        if (this.isId("static") && this.isValue("{", 1)) {
          this.consume();
          this.parseBlock("static_block");
          continue;
        }

        if (this.isId("static") && !this.isValue("(", 1) && !this.isValue("=", 1) && !this.isValue(";", 1) && !this.isValue("}", 1)) {
          this.consume();
        }
        if (this.isId("async") && !this.isValue("(", 1) && !this.isValue("=", 1) && !this.isValue(";", 1) && !this.isValue("}", 1) && !this.peek(1)?.hadNewlineBefore) {
          this.consume();
        }
        this.match("*");
        if ((this.isId("get") || this.isId("set")) && !this.isValue("(", 1) && !this.isValue("=", 1) && !this.isValue(";", 1) && !this.isValue("}", 1) && !this.peek(1)?.hadNewlineBefore) {
          this.consume();
        }

        if (this.isValue("[")) {
          this.consume("[");
          this.parseExpression(true);
          this.consume("]");
        } else {
          const memberTok = this.peek();
          if (!memberTok || (memberTok.type !== "id" && memberTok.type !== "private_id" && memberTok.type !== "string" && memberTok.type !== "number")) {
            this.syntaxFail("Invalid class member name", memberTok ?? clsTok);
          }
          this.consume();
          if (memberTok.type === "private_id") {
            classScope.privateBindings.add(memberTok.value);
          }
        }

        if (this.isValue("(")) {
          const { fullParamScope } = this.parseFunctionParams(classScope, { bindArguments: true });
          this.parseFunctionBody(fullParamScope);
        } else {
          if (this.match("=")) this.parseAssignmentExpression(true);
          this.consumeSemicolon();
        }
      }
      this.consume("}");
    } finally {
      this.scope = saved;
    }
    return name;
  }

  parseExpression(allowIn = true, { allowCoverInit = false } = {}) {
    this.parseAssignmentExpression(allowIn, { allowCoverInit });
    while (this.match(",")) {
      if (this.pendingCoverInit) {
        this.syntaxFail("Invalid shorthand property initializer", this.pendingCoverInit);
      }
      this.parseAssignmentExpression(allowIn, { allowCoverInit: false });
    }
    if (!allowCoverInit && this.pendingCoverInit) {
      this.syntaxFail("Invalid shorthand property initializer", this.pendingCoverInit);
    }
  }

  isParenthesizedArrowAt(pos) {
    const tok = this.tokens[pos];
    if (!tok || tok.value !== "(") return false;
    const closeIdx = this.matchingClose.get(tok.index);
    if (closeIdx === undefined) return false;
    const after = this.tokens[closeIdx + 1];
    return Boolean(after && after.value === "=>" && !after.hadNewlineBefore);
  }

  parseAssignmentExpression(allowIn = true, { allowCoverInit = false } = {}) {
    const tok = this.peek();
    if (!tok) this.syntaxFail("Unexpected end of file in expression");

    if (this.isId("yield")) {
      this.consume();
      const next = this.peek();
      if (next && !next.hadNewlineBefore && !(next.type === "punct" && ["}", ")", "]", ";", ",", ":"].includes(next.value))) {
        this.match("*");
        this.parseAssignmentExpression(allowIn);
      }
      return;
    }

    if (tok.type === "punct" && tok.value === "(" && this.isParenthesizedArrowAt(this.pos)) {
      this.parseArrowFunction(false);
      return;
    }

    if (this.isId("async")) {
      const next = this.peek(1);
      if (next && !next.hadNewlineBefore) {
        if (next.type === "punct" && next.value === "(" && this.isParenthesizedArrowAt(this.pos + 1)) {
          this.consume("async");
          this.parseArrowFunction(false);
          return;
        }
        if (this.isBindingIdentifier(next)) {
          const arrowTok = this.peek(2);
          if (arrowTok && arrowTok.type === "punct" && arrowTok.value === "=>" && !arrowTok.hadNewlineBefore) {
            this.consume("async");
            this.parseArrowFunction(true);
            return;
          }
        }
      }
    }

    if (this.isBindingIdentifier(tok)) {
      const next = this.peek(1);
      if (next && next.type === "punct" && next.value === "=>" && !next.hadNewlineBefore) {
        this.parseArrowFunction(true);
        return;
      }
    }

    this.parseConditionalExpression(allowIn);

    const op = this.peek();
    if (op && op.type === "punct" && ASSIGNMENT_OPS.has(op.value)) {
      if (this.pendingCoverInit) {
        if (op.value !== "=") {
          this.syntaxFail("Invalid shorthand property initializer", this.pendingCoverInit);
        }
        this.pendingCoverInit = null;
      }
      this.consume();
      this.parseAssignmentExpression(allowIn);
      return;
    }
    if (!allowCoverInit && this.pendingCoverInit) {
      this.syntaxFail("Invalid shorthand property initializer", this.pendingCoverInit);
    }
  }

  parseArrowFunction(singleIdent) {
    const saved = this.scope;
    let fullParamScope;
    if (singleIdent) {
      const paramTok = this.consume();
      fullParamScope = this.makeScope("function", saved);
      fullParamScope.bindings.add(paramTok.value);
    } else {
      fullParamScope = this.parseFunctionParams(saved).fullParamScope;
    }
    const arrowTok = this.consume("=>");
    if (arrowTok.hadNewlineBefore) {
      this.syntaxFail("Illegal newline before '=>'", arrowTok);
    }
    if (this.isValue("{")) {
      this.parseFunctionBody(fullParamScope);
    } else {
      this.scope = fullParamScope;
      try {
        this.parseAssignmentExpression(true);
      } finally {
        this.scope = saved;
      }
    }
  }

  parseConditionalExpression(allowIn) {
    this.parseBinaryExpression(1, allowIn);
    if (this.match("?")) {
      if (this.pendingCoverInit) {
        this.syntaxFail("Invalid shorthand property initializer", this.pendingCoverInit);
      }
      this.parseAssignmentExpression(true);
      this.consume(":");
      this.parseAssignmentExpression(allowIn);
    }
  }

  parseBinaryExpression(minPrec, allowIn) {
    this.parseUnaryExpression();
    for (;;) {
      const opTok = this.peek();
      if (!opTok) break;
      const isKwOp = opTok.type === "id" && (opTok.value === "in" || opTok.value === "instanceof");
      if (opTok.type !== "punct" && !isKwOp) break;
      if (isKwOp && opTok.value === "in" && !allowIn) break;
      const prec = BINARY_PRECEDENCE.get(opTok.value);
      if (prec === undefined || prec < minPrec) break;
      if (this.pendingCoverInit) {
        this.syntaxFail("Invalid shorthand property initializer", this.pendingCoverInit);
      }
      this.consume();
      const nextMin = opTok.value === "**" ? prec : prec + 1;
      this.parseBinaryExpression(nextMin, allowIn);
    }
  }

  parseUnaryExpression() {
    const tok = this.peek();
    if (!tok) this.syntaxFail("Unexpected end of expression");

    if (tok.type === "punct" && (tok.value === "++" || tok.value === "--" || tok.value === "!" || tok.value === "~" || tok.value === "+" || tok.value === "-")) {
      this.consume();
      this.parseUnaryExpression();
      return;
    }
    if (tok.type === "id" && (tok.value === "typeof" || tok.value === "void" || tok.value === "delete" || tok.value === "await")) {
      this.consume();
      this.parseUnaryExpression();
      return;
    }

    this.parseLeftHandSideExpression();

    const post = this.peek();
    if (post && post.type === "punct" && (post.value === "++" || post.value === "--") && !post.hadNewlineBefore) {
      if (this.pendingCoverInit) {
        this.syntaxFail("Invalid shorthand property initializer", this.pendingCoverInit);
      }
      this.consume();
    }
  }

  parseLeftHandSideExpression() {
    if (this.isId("new")) {
      this.consume();
      if (this.match(".")) {
        this.consume("target");
        this.parsePostfixChain();
      } else {
        this.parseLeftHandSideExpression();
      }
      return;
    }

    this.parsePrimaryExpression();
    this.parsePostfixChain();
  }

  parsePostfixChain() {
    for (;;) {
      const tok = this.peek();
      if (!tok) break;
      if (tok.type === "punct" && (tok.value === "." || tok.value === "?.")) {
        if (this.pendingCoverInit) this.syntaxFail("Invalid shorthand property initializer", this.pendingCoverInit);
        const isOptional = tok.value === "?.";
        this.consume();
        if (isOptional && this.isValue("(")) {
          this.parseArguments();
          continue;
        }
        if (isOptional && this.isValue("[")) {
          this.consume("[");
          this.parseExpression(true);
          this.consume("]");
          continue;
        }
        const prop = this.peek();
        if (!prop || (prop.type !== "id" && prop.type !== "private_id")) {
          this.syntaxFail("Expected property name after '.'", prop ?? tok);
        }
        this.consume();
        if (prop.type === "private_id") this.recordPrivateRef(prop);
        continue;
      }
      if (tok.type === "punct" && tok.value === "[") {
        if (this.pendingCoverInit) this.syntaxFail("Invalid shorthand property initializer", this.pendingCoverInit);
        this.consume("[");
        this.parseExpression(true);
        this.consume("]");
        continue;
      }
      if (tok.type === "punct" && tok.value === "(") {
        if (this.pendingCoverInit) this.syntaxFail("Invalid shorthand property initializer", this.pendingCoverInit);
        this.parseArguments();
        continue;
      }
      if (tok.type === "template" || tok.type === "template_head") {
        if (this.pendingCoverInit) this.syntaxFail("Invalid shorthand property initializer", this.pendingCoverInit);
        this.parseTemplateLiteral();
        continue;
      }
      break;
    }
  }

  parseArguments() {
    this.consume("(");
    while (!this.isValue(")")) {
      if (this.atEnd()) this.syntaxFail("Unterminated argument list");
      this.match("...");
      this.parseAssignmentExpression(true);
      if (!this.match(",")) break;
    }
    this.consume(")");
  }

  parsePrimaryExpression() {
    const tok = this.peek();
    if (!tok) this.syntaxFail("Unexpected end of expression");

    if (tok.type === "number" || tok.type === "string" || tok.type === "regex") {
      this.consume();
      return;
    }

    if (tok.type === "template" || tok.type === "template_head") {
      this.parseTemplateLiteral();
      return;
    }

    if (tok.type === "private_id") {
      this.consume();
      this.recordPrivateRef(tok);
      return;
    }

    if (tok.type === "punct" && tok.value === "(") {
      this.consume("(");
      this.parseExpression(true);
      this.consume(")");
      return;
    }

    if (tok.type === "punct" && tok.value === "[") {
      this.parseArrayLiteral();
      return;
    }

    if (tok.type === "punct" && tok.value === "{") {
      this.parseObjectLiteral();
      return;
    }

    if (tok.type === "id") {
      if (tok.value === "import") {
        this.consume();
        if (this.match(".")) {
          const meta = this.peek();
          if (!meta || meta.type !== "id" || meta.value !== "meta") {
            this.syntaxFail("Expected 'meta' after 'import.'", meta ?? tok);
          }
          this.consume();
          return;
        }
        if (this.isValue("(")) {
          this.parseArguments();
          return;
        }
        this.syntaxFail("Unexpected 'import' in expression", tok);
      }

      if (tok.value === "function" || (tok.value === "async" && this.isId("function", 1) && !this.peek(1).hadNewlineBefore)) {
        this.parseFunction({ declaration: false, allowAnonymous: true, bindIn: null });
        return;
      }

      if (tok.value === "class") {
        this.parseClass({ declaration: false, allowAnonymous: true, bindIn: null });
        return;
      }

      if (tok.value === "this" || tok.value === "super" || tok.value === "null" || tok.value === "true" || tok.value === "false") {
        this.consume();
        return;
      }

      if (RESERVED_WORDS.has(tok.value)) {
        this.syntaxFail(`Unexpected reserved word '${tok.value}' in expression`, tok);
      }

      this.consume();
      this.recordRef(tok);
      return;
    }

    this.syntaxFail(`Unexpected token '${tok.value}' in expression`, tok);
  }

  parseTemplateLiteral() {
    const tok = this.consume();
    if (tok.type === "template") return;
    if (tok.type !== "template_head") {
      this.syntaxFail("Invalid template literal start", tok);
    }
    for (;;) {
      this.consume("${");
      this.parseExpression(true);
      this.consume("}");
      const part = this.consume();
      if (part.type === "template_tail") return;
      if (part.type !== "template_middle") {
        this.syntaxFail("Invalid template literal continuation", part);
      }
    }
  }

  parseArrayLiteral() {
    const open = this.consume("[");
    let firstCover = null;
    while (!this.isValue("]")) {
      if (this.atEnd()) this.syntaxFail("Unterminated array literal", open);
      if (this.match(",")) continue;
      this.match("...");
      this.parseAssignmentExpression(true, { allowCoverInit: true });
      if (this.pendingCoverInit && !firstCover) firstCover = this.pendingCoverInit;
      this.pendingCoverInit = null;
      if (!this.match(",")) break;
    }
    this.consume("]");
    if (firstCover) this.pendingCoverInit = firstCover;
  }

  parseObjectLiteral() {
    const open = this.consume("{");
    let firstCover = null;
    while (!this.isValue("}")) {
      if (this.atEnd()) this.syntaxFail("Unterminated object literal", open);
      if (this.match("...")) {
        this.parseAssignmentExpression(true);
        if (!this.match(",")) break;
        continue;
      }

      let isMethodMod = false;
      if (this.isId("async") && !this.isValue(":", 1) && !this.isValue(",", 1) && !this.isValue("}", 1) && !this.isValue("(", 1) && !this.isValue("=", 1) && !this.peek(1)?.hadNewlineBefore) {
        this.consume();
        isMethodMod = true;
      }
      if (this.match("*")) isMethodMod = true;
      if (!isMethodMod && (this.isId("get") || this.isId("set")) && !this.isValue(":", 1) && !this.isValue(",", 1) && !this.isValue("}", 1) && !this.isValue("(", 1) && !this.isValue("=", 1) && !this.peek(1)?.hadNewlineBefore) {
        this.consume();
        isMethodMod = true;
      }

      let keyTok = null;
      let isComputed = false;
      if (this.isValue("[")) {
        isComputed = true;
        this.consume("[");
        this.parseAssignmentExpression(true);
        this.consume("]");
      } else {
        keyTok = this.peek();
        if (!keyTok || (keyTok.type !== "id" && keyTok.type !== "string" && keyTok.type !== "number")) {
          this.syntaxFail("Invalid property key in object literal", keyTok ?? open);
        }
        this.consume();
      }

      if (this.isValue("(")) {
        const { fullParamScope } = this.parseFunctionParams(this.scope, { bindArguments: true });
        this.parseFunctionBody(fullParamScope);
      } else if (!isMethodMod && this.match(":")) {
        this.parseAssignmentExpression(true, { allowCoverInit: true });
        if (this.pendingCoverInit && !firstCover) firstCover = this.pendingCoverInit;
        this.pendingCoverInit = null;
      } else if (!isMethodMod && !isComputed && keyTok?.type === "id") {
        // Shorthand `{ prop }` or destructuring-assignment default `{ prop = expr }`.
        if (RESERVED_WORDS.has(keyTok.value)) {
          this.syntaxFail(`Reserved word '${keyTok.value}' cannot be used as shorthand property`, keyTok);
        }
        this.recordRef(keyTok);
        if (this.isValue("=")) {
          const eqTok = this.consume("=");
          if (!firstCover) firstCover = eqTok;
          this.parseAssignmentExpression(true);
        }
      } else {
        this.syntaxFail("Invalid object property definition", this.peek() ?? open);
      }

      if (!this.match(",")) break;
    }
    this.consume("}");
    if (firstCover) this.pendingCoverInit = firstCover;
  }
}

// governs: B-c9227fd3
function parseModule(filePath, source) {
  const lexed = tokenizeModule(filePath, source);
  if (!lexed.ok) {
    return {
      ok: false,
      errors: [lexed.error],
      imports: [],
      directExports: new Set(),
      starExports: [],
      reExports: [],
    };
  }
  const analyzer = new ModuleAnalyzer(filePath, lexed.tokens, lexed.matchingClose);
  try {
    const scopeErrors = analyzer.analyze();
    return {
      ok: true,
      errors: scopeErrors,
      imports: analyzer.imports,
      directExports: analyzer.directExports,
      starExports: analyzer.starExports,
      reExports: analyzer.reExports,
    };
  } catch (error) {
    if (error?.staticError) {
      return {
        ok: false,
        errors: [error.staticError],
        imports: [],
        directExports: new Set(),
        starExports: [],
        reExports: [],
      };
    }
    throw error;
  }
}

/**
 * Analyze lexical scopes and syntax for a single ES module source string.
 * Returns an array of `{ file, line, column, kind, symbol, message }` errors.
 */
// governs: B-c9227fd3
export function analyzeModuleScopes(filePath, source) {
  return parseModule(filePath, source).errors;
}

// governs: B-c9227fd3
function normalizeModuleKey(filePath) {
  const normalized = slashPath(filePath);
  return normalized.startsWith("./") ? normalized.slice(2) : normalized;
}

// governs: B-c9227fd3
function resolveRelativeSpecifier(fromFile, specifier) {
  if (typeof specifier !== "string" || (!specifier.startsWith("./") && !specifier.startsWith("../"))) {
    return null;
  }
  const clean = specifier.split(/[?#]/)[0];
  const fromNorm = normalizeModuleKey(fromFile);
  const hasLeadingSlash = fromNorm.startsWith("/");
  const baseParts = fromNorm.split("/").filter(Boolean);
  baseParts.pop();
  for (const segment of clean.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (baseParts.length === 0) return null;
      baseParts.pop();
    } else {
      baseParts.push(segment);
    }
  }
  return (hasLeadingSlash ? "/" : "") + baseParts.join("/");
}

// governs: B-c9227fd3
function hasExportedBinding(moduleMap, fileKey, exportName, visited = new Set()) {
  const visitKey = `${fileKey}\0${exportName}`;
  if (visited.has(visitKey)) return false;
  visited.add(visitKey);
  const mod = moduleMap.get(fileKey);
  if (!mod) return false;
  if (mod.directExports.has(exportName)) return true;
  for (const reExp of mod.reExports) {
    const isRelative = reExp.specifier.startsWith("./") || reExp.specifier.startsWith("../");
    for (const entry of reExp.entries) {
      if (entry.exported !== exportName) continue;
      if (!isRelative) return true;
      const target = resolveRelativeSpecifier(mod.file, reExp.specifier);
      if (target && hasExportedBinding(moduleMap, target, entry.imported, visited)) return true;
    }
  }
  if (exportName === "default") return false;
  for (const star of mod.starExports) {
    if (star.asNamespace !== null) continue;
    if (!star.specifier.startsWith("./") && !star.specifier.startsWith("../")) return true;
    const target = resolveRelativeSpecifier(mod.file, star.specifier);
    if (target && hasExportedBinding(moduleMap, target, exportName, visited)) return true;
  }
  return false;
}

// governs: B-c9227fd3
function validateParsedExports(parsedModules, moduleMap) {
  const errors = [];
  for (const mod of parsedModules) {
    for (const imp of mod.imports) {
      if (!imp.specifier.startsWith("./") && !imp.specifier.startsWith("../")) continue;
      const target = resolveRelativeSpecifier(mod.file, imp.specifier);
      if (!target || !moduleMap.has(target)) {
        errors.push(makeError(mod.file, imp.line, imp.column, "missing_import_target", imp.specifier, `Missing relative import target '${imp.specifier}'`));
        continue;
      }
      for (const binding of imp.bindings) {
        if (binding.imported === "*") continue;
        if (!hasExportedBinding(moduleMap, target, binding.imported)) {
          errors.push(makeError(mod.file, binding.line, binding.column, "missing_export", binding.imported, `Module '${imp.specifier}' does not export '${binding.imported}'`));
        }
      }
    }
    for (const star of mod.starExports) {
      if (!star.specifier.startsWith("./") && !star.specifier.startsWith("../")) continue;
      const target = resolveRelativeSpecifier(mod.file, star.specifier);
      if (!target || !moduleMap.has(target)) {
        errors.push(makeError(mod.file, star.line, star.column, "missing_import_target", star.specifier, `Missing relative re-export target '${star.specifier}'`));
      }
    }
    for (const reExp of mod.reExports) {
      if (!reExp.specifier.startsWith("./") && !reExp.specifier.startsWith("../")) continue;
      const target = resolveRelativeSpecifier(mod.file, reExp.specifier);
      if (!target || !moduleMap.has(target)) {
        errors.push(makeError(mod.file, reExp.line, reExp.column, "missing_import_target", reExp.specifier, `Missing relative re-export target '${reExp.specifier}'`));
        continue;
      }
      for (const entry of reExp.entries) {
        const visited = new Set([`${mod.file}\0${entry.exported}`]);
        if (!hasExportedBinding(moduleMap, target, entry.imported, visited)) {
          errors.push(makeError(mod.file, entry.line, entry.column, "missing_export", entry.imported, `Module '${reExp.specifier}' does not export '${entry.imported}'`));
        }
      }
    }
  }
  return errors;
}

/**
 * Validate static relative ESM imports and re-exports (including cross-root edges and cyclic `export * from` graphs)
 * across `{ file, source }` entries keyed under a shared base root.
 */
// governs: B-c9227fd3
export function validateRelativeExports(fileSources) {
  if (!Array.isArray(fileSources)) return [];
  const parsedModules = [];
  const moduleMap = new Map();
  const parseErrors = [];

  for (const entry of fileSources) {
    const file = normalizeModuleKey(entry?.file ?? "");
    const source = Buffer.isBuffer(entry?.source) ? entry.source.toString("utf8") : entry?.source;
    const parsed = parseModule(file, source);
    if (!parsed.ok) {
      parseErrors.push(...parsed.errors);
      continue;
    }
    const record = { file, ...parsed };
    parsedModules.push(record);
    moduleMap.set(file, record);
  }

  return [...parseErrors, ...validateParsedExports(parsedModules, moduleMap)];
}

// governs: B-c9227fd3
function isExcludedFile(name) {
  if (!name.endsWith(".mjs")) return true;
  if (name.endsWith(".test.mjs") || name.endsWith("-fixture.mjs") || name.startsWith("fixture-")) return true;
  return false;
}

// governs: B-c9227fd3
function collectMjsFiles(root, excludeDirs, out = []) {
  if (!existsSync(root)) return out;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (excludeDirs.has(entry.name)) continue;
      collectMjsFiles(join(root, entry.name), excludeDirs, out);
    } else if (entry.isFile() && !isExcludedFile(entry.name)) {
      out.push(join(root, entry.name));
    }
  }
  return out;
}

// governs: B-c9227fd3
function commonBaseRoot(resolvedRoots) {
  if (resolvedRoots.length === 0) return null;
  const normalized = resolvedRoots.map((root) => slashPath(root).replace(/\/+$/, "") || "/");
  if (normalized.length === 1) return normalized[0];
  let shared = normalized[0];
  for (let i = 1; i < normalized.length; i++) {
    while (shared && normalized[i] !== shared && !normalized[i].startsWith(shared.endsWith("/") ? shared : `${shared}/`)) {
      const idx = shared.lastIndexOf("/");
      if (idx <= 0) {
        shared = idx === 0 ? "/" : "";
        break;
      }
      shared = shared.slice(0, idx);
    }
  }
  return shared;
}

// governs: B-c9227fd3
function relativePosixFromBase(base, target) {
  const baseNorm = slashPath(resolve(base)).replace(/\/+$/, "");
  const targetNorm = slashPath(resolve(target));
  if (targetNorm === baseNorm) return "";
  if (targetNorm.startsWith(`${baseNorm}/`)) return targetNorm.slice(baseNorm.length + 1);
  return slashPath(target);
}

/**
 * Scan production `.mjs` modules under `roots` (and/or in-memory `includeFiles`) for syntax errors,
 * undeclared identifiers, and broken relative ESM imports/exports.
 */
// governs: B-c9227fd3
export function checkStaticIntegrity(roots, options = {}) {
  const rootList = Array.isArray(roots) ? roots : (roots ? [roots] : []);
  const excludeDirs = options.excludeDirs ? new Set(options.excludeDirs) : DEFAULT_EXCLUDE_DIRS;
  const resolvedRoots = rootList.map((root) => resolve(root));
  const baseRoot = options.baseRoot ? resolve(options.baseRoot) : commonBaseRoot(resolvedRoots);

  const fileEntries = new Map();
  for (const root of resolvedRoots) {
    for (const abs of collectMjsFiles(root, excludeDirs)) {
      const rel = normalizeModuleKey(baseRoot ? relativePosixFromBase(baseRoot, abs) : abs);
      fileEntries.set(rel, { file: rel, source: readFileSync(abs, "utf8") });
    }
  }

  if (Array.isArray(options.includeFiles)) {
    for (const entry of options.includeFiles) {
      const file = normalizeModuleKey(entry?.file ?? "");
      const source = Buffer.isBuffer(entry?.source) ? entry.source.toString("utf8") : entry?.source;
      fileEntries.set(file, { file, source });
    }
  }

  const sortedEntries = [...fileEntries.values()].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const parsedModules = [];
  const moduleMap = new Map();
  const errors = [];

  for (const entry of sortedEntries) {
    const parsed = parseModule(entry.file, entry.source);
    errors.push(...parsed.errors);
    if (parsed.ok) {
      const record = { file: entry.file, ...parsed };
      parsedModules.push(record);
      moduleMap.set(entry.file, record);
    }
  }

  errors.push(...validateParsedExports(parsedModules, moduleMap));
  errors.sort((a, b) => {
    if (a.file !== b.file) return a.file < b.file ? -1 : 1;
    if (a.line !== b.line) return a.line - b.line;
    if (a.column !== b.column) return a.column - b.column;
    if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
    return String(a.symbol ?? "").localeCompare(String(b.symbol ?? ""));
  });

  return {
    passed: errors.length === 0,
    files_scanned: sortedEntries.length,
    errors,
  };
}
