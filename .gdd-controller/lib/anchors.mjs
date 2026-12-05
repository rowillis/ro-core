// Process designer: Rodney Willis
// Reads anchors -- the recorded association between a piece of source and the
// behavior(s) it governs -- for both the JS/TS declarations lib/declarations.mjs
// splits and the whole-line forms S8 defines for every other language, and
// decides whether one `applies_to` entry needs an anchor at all or a recorded
// `file_grain` reason instead. See .gdd/plans/2026-09-every-behavior-anchored-
// and-consistent-and-close.md, sections "S1 -- The splitter" and "S8 -- Anchors
// outside JavaScript, file grain, and the documented convention".
//
// Pure over (workspace, paths, records): this module reads the working tree
// and behavior records handed to it, and writes nothing. It does not import
// gdd.mjs, so `gdd audit --anchors` and `gdd anchors propose` -- a later work
// item -- can reuse it from either side without a cycle.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, posix, resolve } from "node:path";
import { escapesRoot, fail, lf, paths, readJson, slashPath, withinRoot } from "./core.mjs";
import { resolveAdapterOption } from "./platform.mjs";
import { gitProcessEnv } from "./refstore.mjs";
import { changedNamelessPieces, narrowingBase, oldFileAt, sameDeclarationText } from "./narrowing.mjs";
import { lex, splitDeclarations } from "./declarations.mjs";
import { registrationSites } from "./registration-sites.mjs";
import { TEST_RUNNER_IMPORTS, importStatements, registrationNames, registrationLexicalBindings } from "./registration-modules.mjs";
import { commentBodyLines, scanComments } from "./comments.mjs";

/** Every extension the splitter (or its jsx/tsx refusal) recognizes as JS/TS. */
// governs: B-ac492e48, B-f43ba032
export const JS_TS_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".jsx", ".tsx"]);

/**
 * S8's whole-line anchor forms outside JS/TS, keyed by extension. Each form's
 * regex must match the WHOLE trimmed line -- nothing else on it -- and its
 * one capture group is the id list, in the same grammar S1 uses for `//
 * governs:` (ids separated by a comma and optional spaces, nothing else).
 */
// governs: B-ac492e48
const ID_LIST_BODY = "B-[0-9a-f]{8}(?:\\s*,\\s*B-[0-9a-f]{8})*";
// governs: B-ac492e48
const S8_FORMS = new Map([
  [".py", new RegExp(`^#\\s*governs:\\s*(${ID_LIST_BODY})$`)],
  [".sh", new RegExp(`^#\\s*governs:\\s*(${ID_LIST_BODY})$`)],
  [".rb", new RegExp(`^#\\s*governs:\\s*(${ID_LIST_BODY})$`)],
  [".yml", new RegExp(`^#\\s*governs:\\s*(${ID_LIST_BODY})$`)],
  [".yaml", new RegExp(`^#\\s*governs:\\s*(${ID_LIST_BODY})$`)],
  [".toml", new RegExp(`^#\\s*governs:\\s*(${ID_LIST_BODY})$`)],
  [".css", new RegExp(`^/\\*\\s*governs:\\s*(${ID_LIST_BODY})\\s*\\*/$`)],
  [".scss", new RegExp(`^/\\*\\s*governs:\\s*(${ID_LIST_BODY})\\s*\\*/$`)],
  [".html", new RegExp(`^<!--\\s*governs:\\s*(${ID_LIST_BODY})\\s*-->$`)],
  [".md", new RegExp(`^<!--\\s*governs:\\s*(${ID_LIST_BODY})\\s*-->$`)],
  [".xml", new RegExp(`^<!--\\s*governs:\\s*(${ID_LIST_BODY})\\s*-->$`)],
  [".svg", new RegExp(`^<!--\\s*governs:\\s*(${ID_LIST_BODY})\\s*-->$`)],
]);

/** The JS/TS fallback used when a file does not split: a whole `// governs: …` line. */
// governs: B-ac492e48
const JS_FALLBACK_FORM = new RegExp(`^//\\s*governs:\\s*(${ID_LIST_BODY})$`);

/** Whether `extension` has a whole-line S8 anchor form outside JS/TS. */
// governs: B-ac492e48, B-f43ba032
export function hasS8Form(extension) {
  return S8_FORMS.has(extension);
}

// governs: none
export function extensionOf(path) {
  return extname(String(path || "")).toLowerCase();
}

/** Whether an `applies_to` entry is a glob rather than a literal path. */
// governs: B-ac492e48
export function isGlobPattern(entry) {
  return /[*?]/.test(String(entry || ""));
}

/**
 * Closed literal-path parser for `behavior relocate`: validates and normalizes
 * a repository-relative literal file path without throwing, returning
 * `{ ok: true, path }` or `{ ok: false, reason, message }`.
 */
// governs: B-b33e9fe3, B-e5cfcea3
function parseLiteralRelocatePath(raw, workspace = null) {
  if (typeof raw !== "string") {
    return { ok: false, reason: "not_string", message: "relocate path must be a non-empty string" };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, reason: "empty", message: "relocate path must not be empty" };
  }
  if (trimmed.includes("\0")) {
    return { ok: false, reason: "null_byte", message: "relocate path must not contain null bytes" };
  }
  if (/^[A-Za-z]:/.test(trimmed)) {
    return { ok: false, reason: "drive_prefix", message: `relocate path must be workspace-relative, not a drive-prefixed path: ${raw}` };
  }
  // Unconditionally normalize backslashes so Windows paths compare identically on POSIX.
  const slashed = slashPath(trimmed, "\\");
  if (slashed.startsWith("/")) {
    return { ok: false, reason: "leading_slash", message: `relocate path must be workspace-relative, not absolute or UNC: ${raw}` };
  }
  if (slashed === "." || slashed === ".." || escapesRoot(slashed)) {
    return { ok: false, reason: "escapes_root", message: `relocate path must stay inside the workspace: ${raw}` };
  }
  if (/[*?[\]{}]/.test(slashed)) {
    return { ok: false, reason: "glob_syntax", message: `relocate path must be a literal file path without glob syntax: ${raw}` };
  }
  if (slashed.includes(":")) {
    return { ok: false, reason: "colon_fragment", message: `relocate path must be a literal file path without ':' fragments: ${raw}` };
  }
  const normalized = posix.normalize(slashed).replace(/\/+$/, "");
  if (!normalized || normalized === "." || normalized === ".." || normalized.startsWith("/") || escapesRoot(normalized)) {
    return { ok: false, reason: "escapes_root", message: `relocate path must name a file inside the workspace: ${raw}` };
  }
  if (normalized === ".git" || normalized.startsWith(".git/") || normalized === ".gdd" || normalized.startsWith(".gdd/")) {
    return { ok: false, reason: "reserved_dir", message: `relocate path cannot target .git or .gdd: ${raw}` };
  }
  if (workspace && !withinRoot(resolve(workspace), resolve(workspace, normalized))) {
    return { ok: false, reason: "outside_workspace", message: `relocate path escapes workspace root: ${raw}` };
  }
  return { ok: true, path: normalized };
}

/**
 * Validate and normalize a user-supplied literal file path for `behavior relocate`.
 * Refuses any invalid, escaping, absolute, Windows-drive, glob, colon, or `.git`/`.gdd`
 * path with `invalid_value`.
 */
// governs: B-b33e9fe3, B-e5cfcea3
export function literalRelocatePath(raw, workspace = null) {
  const parsed = parseLiteralRelocatePath(raw, workspace);
  if (!parsed.ok) {
    fail("invalid_value", parsed.message, { value: raw, reason: parsed.reason });
  }
  return parsed.path;
}

/**
 * Non-throwing normalization of stored `applies_to` or `file_grain` entries.
 * Returns normalized forward-slash relative path for literal entries, or `null`
 * for globs or non-literal patterns so stored catalog globs are preserved untouched.
 */
// governs: B-b33e9fe3, B-e5cfcea3
export function normalizeStoredLiteralPath(entry, workspace = null) {
  const parsed = parseLiteralRelocatePath(entry, workspace);
  return parsed.ok ? parsed.path : null;
}

/**
 * The splitter's name for a claim on declaration `name` in `split` (a
 * `splitDeclarations` result, or null for a file that does not split), as
 * `{ name }`: the splitter's own name when one declaration carries it
 * (`function windowFor`, `binding now`), or the bare identifier exactly one
 * `function`, `class`, or `binding` declaration binds. Anything else -- an
 * imported name, a bare name two declarations bind, a name nothing binds, a
 * file that does not split -- is `{ name: null, candidates }`, the splitter
 * names of every declaration binding the bare name, so an ambiguous claim can
 * say what to write instead.
 */
// governs: B-b6b0b8a2, B-07f77b10
export function declarationNamed(split, name) {
  const declarations = split && split.ok !== false && Array.isArray(split.declarations) ? split.declarations : [];
  if (declarations.some((decl) => decl.name === name)) return { name };
  const binding = declarations.filter((decl) => ["function", "class", "binding"].includes(decl.kind)
    && Array.isArray(decl.binds) && decl.binds.includes(name));
  if (binding.length === 1) return { name: binding[0].name };
  return { name: null, candidates: binding.map((decl) => decl.name) };
}

/**
 * The one recognized form of a `behavior capture --applies-to` entry, or null
 * when it matches none: `{ path }` for a path, directory, or glob (no colon),
 * or `{ path, name }` for `<path>:<name>` -- one colon, a non-empty literal
 * path before it and a non-empty declaration name after it, the grammar
 * `--reused` reads. An empty entry, an empty side, a second colon, or a glob
 * before the colon (a declaration lives in one file) matches no form.
 *
 * `path` is what gets checked and what gets stored, so the two cannot differ:
 * a literal path is in the one spelling `pathMatches` reaches a file with
 * (`./src//a.mjs` and `src/x/../a.mjs` are `src/a.mjs`, `./src/` is `src`), and
 * a glob keeps its syntax. The repository root (`.`, `./`, `src/..`) has no such
 * spelling and matches no form: no rule's code is the whole repository.
 */
// governs: B-07f77b10
export function appliesToEntryForm(entry) {
  const text = String(entry ?? "").trim();
  if (!text) return null;
  const literal = (path) => (normalizePathPrefixes([path])[0] ?? "").replace(/^\/+/, "");
  const parts = text.split(":");
  if (parts.length > 2) return null;
  if (parts.length === 2 && (!parts[1].trim() || isGlobPattern(parts[0]))) return null;
  if (parts.length === 1 && isGlobPattern(text)) return { path: text };
  const path = literal(parts[0].trim());
  if (!path) return null;
  return parts.length === 1 ? { path } : { path, name: parts[1].trim() };
}

/**
 * Every `behavior capture --applies-to` entry resolved against `files`, the
 * repository-relative paths in the current tree. A path, directory, or glob
 * resolves when `matches(pattern, file)` holds for at least one file of
 * `files` from the pattern's side -- the file is the pattern, sits under it,
 * or the glob matches it, never the pattern sitting under a file (a glob whose
 * only match is a file it names as a parent, `a.mjs/*` or `*.mjs/**`, resolves
 * nothing). A `<path>:<name>` entry resolves when `path` is one of `files` and
 * `declarationNamed` finds `name` in `split(path)` (a `splitDeclarations`
 * result, or null). Returns `{ paths, unresolved, malformed }`: the path of
 * each resolved entry in `appliesToEntryForm`'s spelling, deduplicated in order
 * (a declaration entry stores its path alone); `{ entry, reason }` for each that did not resolve, `reason`
 * `no_file` or `no_declaration`; and every entry matching no form of
 * `appliesToEntryForm`. Pure: the caller lists the tree and reads it.
 */
// governs: B-07f77b10, B-ac492e48
export function resolveAppliesTo(entries, files, { matches, split }) {
  const paths = [];
  const unresolved = [];
  const malformed = [];
  const fileSet = new Set(files.map((file) => normalizePathPrefixes([file])[0]));
  for (const entry of entries) {
    const form = appliesToEntryForm(entry);
    if (!form) {
      malformed.push(String(entry ?? ""));
      continue;
    }
    if (form.name === undefined) {
      // A trailing `/**` also matches the path above it, which may be a file.
      const beneath = form.path.replace(/\/\*\*$/, "/**/*");
      const spelled = form.path.replace(/^(?:\.?\/+)+/, "");
      const found = files.some((file) => matches(beneath, file) && !spelled.startsWith(`${normalizePathPrefixes([file])[0]}/`));
      if (!found) unresolved.push({ entry: String(entry), reason: "no_file" });
      else if (!paths.includes(form.path)) paths.push(form.path);
      continue;
    }
    if (!fileSet.has(form.path)) {
      unresolved.push({ entry: String(entry), reason: "no_file" });
      continue;
    }
    if (!declarationNamed(split(form.path), form.name).name) {
      unresolved.push({ entry: String(entry), reason: "no_declaration" });
      continue;
    }
    if (!paths.includes(form.path)) paths.push(form.path);
  }
  return { paths, unresolved, malformed };
}

/**
 * Every id named on any line of `text` that, trimmed, is exactly one of S8's
 * whole-line forms for `extension`. Returns an empty set for an extension S8
 * does not cover.
 */
// governs: B-ac492e48
export function readNonJsAnchorIds(text, extension) {
  const form = S8_FORMS.get(extension);
  const ids = new Set();
  if (!form) return ids;
  for (const rawLine of String(text).split("\n")) {
    const match = rawLine.trim().match(form);
    if (!match) continue;
    for (const id of match[1].match(/B-[0-9a-f]{8}/g)) ids.add(id);
  }
  return ids;
}

/**
 * Every id named on any line of `text` that, trimmed, is exactly a whole `//
 * governs: …` line -- the fallback S8 uses for a JS/TS file the splitter
 * cannot read (a JSX file, or one that fails to lex or compile). Unlike S1's
 * anchor grammar, which trusts only comments the lexer itself recorded, this
 * has no lexer to consult, so it reads the raw line; the cost is bounded to
 * `behavior_unanchored`, never to narrowing, per S8.
 */
// governs: B-ac492e48
export function readJsFallbackAnchorIds(text) {
  const ids = new Set();
  for (const rawLine of String(text).split("\n")) {
    const match = rawLine.trim().match(JS_FALLBACK_FORM);
    if (!match) continue;
    for (const id of match[1].match(/B-[0-9a-f]{8}/g)) ids.add(id);
  }
  return ids;
}

/**
 * Whether an existing file at `workspace`/`path` carries an anchor naming
 * `behaviorId`, and the line it was found on. For a JS/TS file this reads the
 * split when it succeeds (a `governs` array on some declaration) and falls
 * back to a whole-line `// governs:` scan when it does not; for an S8
 * language it reads the matching whole-line form. Returns
 * `{ found: false, line: null }` for a path this module has no anchor form
 * for, or when the anchor is simply absent.
 */
// governs: B-ac492e48, B-f43ba032
export function fileAnchorsBehavior(workspace, path, behaviorId, { readText = null, splits = null, s8AnchorIds = null } = {}) {
  const read = readText ?? ((target) => readFileSync(join(workspace, target), "utf8"));
  const extension = extensionOf(path);
  if (JS_TS_EXTENSIONS.has(extension)) {
    const norm = normalizePathPrefixes([path])[0] ?? path;
    const cachedSplit = splits ? (splits.get(norm) ?? splits.get(path)) : null;
    if (cachedSplit && cachedSplit.ok !== false && Array.isArray(cachedSplit.declarations)) {
      const decl = cachedSplit.declarations.find((d) => Array.isArray(d.governs) && d.governs.includes(behaviorId));
      return decl ? { found: true, line: decl.start_line } : { found: false, line: null };
    }
    const text = read(path);
    if (text === null || text === undefined) return { found: false, line: null };
    const split = splitDeclarations(text, path);
    if (split.ok) {
      const decl = split.declarations.find((d) => Array.isArray(d.governs) && d.governs.includes(behaviorId));
      return decl ? { found: true, line: decl.start_line } : { found: false, line: null };
    }
    const ids = readJsFallbackAnchorIds(text);
    if (!ids.has(behaviorId)) return { found: false, line: null };
    const lines = text.split("\n");
    const index = lines.findIndex((line) => {
      const match = line.trim().match(JS_FALLBACK_FORM);
      return match && match[1].match(/B-[0-9a-f]{8}/g).includes(behaviorId);
    });
    return { found: true, line: index + 1 };
  }
  if (S8_FORMS.has(extension)) {
    if (s8AnchorIds) {
      const norm = normalizePathPrefixes([path])[0] ?? path;
      let byId = s8AnchorIds.get(norm);
      if (byId === undefined) {
        const text = read(path);
        if (text === null || text === undefined) {
          byId = null;
        } else {
          byId = new Map();
          const form = S8_FORMS.get(extension);
          const lines = text.split("\n");
          for (let i = 0; i < lines.length; i += 1) {
            const match = lines[i].trim().match(form);
            if (!match) continue;
            for (const id of match[1].match(/B-[0-9a-f]{8}/g)) {
              if (!byId.has(id)) byId.set(id, i + 1);
            }
          }
        }
        s8AnchorIds.set(norm, byId);
      }
      if (!byId) return { found: false, line: null };
      const line = byId.get(behaviorId);
      return line !== undefined ? { found: true, line } : { found: false, line: null };
    }
    const text = read(path);
    if (text === null || text === undefined) return { found: false, line: null };
    const lines = text.split("\n");
    const form = S8_FORMS.get(extension);
    const index = lines.findIndex((line) => {
      const match = line.trim().match(form);
      return match && match[1].match(/B-[0-9a-f]{8}/g).includes(behaviorId);
    });
    if (index === -1) return { found: false, line: null };
    return { found: true, line: index + 1 };
  }
  return { found: false, line: null };
}

/**
 * Every behavior id an anchor in the file at `workspace`/`path` names, read
 * by the same three forms `fileAnchorsBehavior` above consults one id at a
 * time: the split's `governs` arrays for a JS/TS file, the whole-line
 * fallback when the split fails, and the S8 whole-line form for the other
 * languages. Empty for a path with no anchor form, or one that does not
 * exist -- `behaviors --applies-to` asks about paths that may not be files.
 */
// governs: B-b36ebd5b
export function fileAnchorIds(workspace, path) {
  const absolute = join(workspace, path);
  if (!existsSync(absolute) || statSync(absolute).isDirectory()) return new Set();
  return textAnchorIds(readFileSync(absolute, "utf8"), path);
}

/**
 * Every behavior id a `governs:` anchor in `text` names, read as the file at
 * `path` would be: `fileAnchorIds`' three forms over text the caller already
 * holds -- a file's base-commit version, say. `verifies:` is never counted.
 */
// governs: B-b36ebd5b, B-bcddb8c8
export function textAnchorIds(text, path) {
  const extension = extensionOf(path);
  if (JS_TS_EXTENSIONS.has(extension)) {
    const split = splitDeclarations(text, path);
    if (!split.ok) return readJsFallbackAnchorIds(text);
    const ids = new Set();
    for (const decl of split.declarations) {
      if (!Array.isArray(decl.governs)) continue;
      for (const id of decl.governs) ids.add(id);
    }
    return ids;
  }
  return readNonJsAnchorIds(text, extension);
}

/** Whether a behavior's recorded `file_grain` already covers one `applies_to` path. */
// governs: B-ac492e48
export function fileGrainCovers(behavior, path) {
  const entries = Array.isArray(behavior?.file_grain) ? behavior.file_grain : [];
  return entries.some((entry) => entry && typeof entry === "object" && entry.path === path);
}

/**
 * What kind of thing one `applies_to` entry names, for deciding whether it
 * needs an anchor or a recorded `file_grain` reason (S8):
 * - `"glob"`: contains `*` or `?`;
 * - `"directory"`: an existing directory in the workspace;
 * - `"json"`: a `.json` extension;
 * - `"jsts"`: an extension `splitDeclarations` reads or refuses by name (S1);
 * - `"s8"`: an extension one of the non-JS whole-line forms covers;
 * - `"unknown"`: anything else -- no extension at all, or one neither table
 *   names.
 *
 * None of a glob, directory, `.json`, or unknown-extension entry ever
 * resolves to one anchorable file the way a JS/TS or S8-language path does, so
 * each needs `file_grain` instead of an anchor -- a literal one only while its
 * path exists (`behaviorUnanchoredViolations` skips a missing path of any
 * kind).
 */
// governs: B-ac492e48, B-f43ba032
export function classifyAppliesToEntry(workspace, entry, { isDir = null } = {}) {
  if (isGlobPattern(entry)) return "glob";
  const dirCheck = isDir ?? ((target) => {
    const absolute = join(workspace, target);
    return existsSync(absolute) && statSync(absolute).isDirectory();
  });
  if (dirCheck(entry)) return "directory";
  const extension = extensionOf(entry);
  if (extension === ".json") return "json";
  if (JS_TS_EXTENSIONS.has(extension)) return "jsts";
  if (S8_FORMS.has(extension)) return "s8";
  return "unknown";
}

/**
 * Every `applies_to` entry of `behavior` that fails S8's `behavior_unanchored`
 * requirement: a `{ path, needs }` row per entry, `needs` being `"anchor"` for
 * an existing JS/TS or S8-language file with no matching anchor, or
 * `"file_grain_reason"` for a glob, an existing directory, or an existing
 * `.json` or unknown-extension file (or a JS/TS file anchored at no single
 * declaration) with no recorded `file_grain` entry covering it. A literal
 * entry naming a path that does not exist is skipped whatever its extension,
 * because there is nothing there to anchor or explain; only a glob, which
 * never names one path, is judged without looking for it.
 */
// governs: B-ac492e48, B-f43ba032
export function behaviorUnanchoredViolations(workspace, behavior, { hasFile = null, isDir = null, readText = null, splits = null, s8AnchorIds = null } = {}) {
  const dirCheck = isDir ?? ((target) => {
    const absolute = join(workspace, target);
    return existsSync(absolute) && statSync(absolute).isDirectory();
  });
  const existsCheck = hasFile
    ? (target) => hasFile(target) || dirCheck(target)
    : (target) => existsSync(join(workspace, target));
  const violations = [];
  for (const entry of behavior.applies_to || []) {
    const kind = classifyAppliesToEntry(workspace, entry, { isDir: dirCheck });
    if (kind !== "glob" && !existsCheck(entry)) continue; // nothing there to anchor or explain
    if (kind === "glob" || kind === "directory" || kind === "json" || kind === "unknown") {
      if (!fileGrainCovers(behavior, entry)) violations.push({ path: entry, needs: "file_grain_reason" });
      continue;
    }
    // kind is "jsts" or "s8": both name one concrete, anchorable file.
    if (fileGrainCovers(behavior, entry)) continue;
    const anchored = fileAnchorsBehavior(workspace, entry, behavior.id, { readText, splits, s8AnchorIds });
    if (!anchored.found) violations.push({ path: entry, needs: "anchor" });
  }
  return violations;
}

/**
 * The two forms a `declarations_digest` is computed under, each named by the
 * tag its digest string starts with. `legacy` (`sha256:`) digests each unit's
 * bytes as read; `normalized` (`sha256+lf:`) first drops one BOM at the start
 * of the file and reads CRLF as LF, except inside the string literals and
 * template text the splitter found, so a line-ending or BOM conversion alone
 * changes nothing.
 */
// governs: B-951317f9
export const DIGEST_FORMS = Object.freeze({ legacy: "sha256:", normalized: "sha256+lf:" });

/** The form a stored digest string was computed under, or null for any tag outside `DIGEST_FORMS`. */
// governs: B-951317f9
export function digestFormOf(digest) {
  if (typeof digest !== "string") return null;
  for (const [form, tag] of Object.entries(DIGEST_FORMS)) {
    if (digest.startsWith(tag) && /^[0-9a-f]{64}$/.test(digest.slice(tag.length))) return form;
  }
  return null;
}

/**
 * `text`, which starts at offset `offset` of its (BOM-less) file, with every
 * CRLF read as LF except where it falls inside one of `keep` -- `[start, end)`
 * file offsets whose bytes stay exact.
 */
// governs: B-951317f9
function normalizedUnitText(text, offset = 0, keep = []) {
  let out = "";
  let at = 0;
  for (const span of keep) {
    const start = Math.max(span.start - offset, at);
    const end = Math.min(span.end - offset, text.length);
    if (end <= start) continue;
    out += lf(text.slice(at, start)) + text.slice(start, end);
    at = end;
  }
  return out + lf(text.slice(at));
}

/**
 * The `declarations_digest` preservation evidence carries, under `form` (a key
 * of `DIGEST_FORMS`; `legacy` when omitted, any other value refuses
 * `digest_form_unknown`): that form's tag, then sha256 over the sorted
 * `path:name` and text of every declaration whose `governs:` anchor names
 * `behaviorId`, across `files` -- the paths the behavior's `applies_to`
 * matched -- each read through `read(path)`, which returns the text or null
 * for a path with none. A whole-line anchor (an S8 language, or a JS/TS file
 * that does not split) anchors the whole file, so that file's text is the
 * unit, keyed `path:`. With no anchored unit at all the behavior is file
 * grain, and every matched file's text is a unit. When no matched file has
 * text there is no subject to digest, and the result is null rather than the
 * one constant every such behavior would otherwise share. Under `normalized` one
 * leading BOM is dropped before the file is split or read for anchors, a
 * declaration has CRLF read as LF outside the literal spans the splitter
 * found, which keep their exact bytes, and a whole-file unit has every CRLF
 * read as LF. Trailing whitespace is
 * dropped from each text, for the reason `changedDeclarations` gives. The
 * caller chooses the source, so the same digest can be taken from the working
 * tree or from a commit. The hash is fed one unit at a time, over the bytes
 * serializing the sorted units as one JSON array would give, so stored digests
 * stay comparable and a matched set larger than one string can hold still has
 * a digest. One file too large to read as a string refuses
 * `declaration_file_too_large`, naming it.
 */
// governs: B-951317f9, B-27287810
export function declarationsDigest(behaviorId, files, read, form = "legacy") {
  if (typeof form !== "string" || !Object.hasOwn(DIGEST_FORMS, form)) {
    fail("digest_form_unknown", `Digest form ${JSON.stringify(form)} is not one of ${Object.keys(DIGEST_FORMS).join(", ")}.`, { form });
  }
  // Whole-file units are hashed as they are read, in key order, and never held.
  const wholeHash = unitHash();
  const { anchored, whole } = declarationUnits(behaviorId, files, read, form === "normalized", wholeHash.add);
  if (!whole.length) return null;
  if (!anchored.length) return `${DIGEST_FORMS[form]}${wholeHash.hex()}`;
  const anchoredHash = unitHash();
  anchored
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
    .forEach(anchoredHash.add);
  return `${DIGEST_FORMS[form]}${anchoredHash.hex()}`;
}

/** Characters of unit text serialized at a time: small enough that escaping can never reach the string limit. */
// governs: none
const UNIT_CHUNK_LENGTH = 1024 * 1024;

/**
 * A sha256 over the JSON array of the `[key, text]` units given to `add`, in
 * that order. Text is serialized in chunks, and a chunk never ends between the
 * two halves of a surrogate pair, because `JSON.stringify` escapes a half alone
 * and would change the bytes.
 */
// governs: B-951317f9
function unitHash() {
  const hash = createHash("sha256").update("[");
  let count = 0;
  return {
    add: ([key, text]) => {
      hash.update(`${count++ ? "," : ""}[${JSON.stringify(key)},"`);
      for (let at = 0; at < text.length;) {
        let end = Math.min(at + UNIT_CHUNK_LENGTH, text.length);
        const last = text.charCodeAt(end - 1);
        if (end < text.length && last >= 0xD800 && last <= 0xDBFF) end -= 1;
        hash.update(JSON.stringify(text.slice(at, end)).slice(1, -1));
        at = end;
      }
      hash.update('"]');
    },
    hex: () => hash.update("]").digest("hex"),
  };
}

/**
 * What `declarationsDigest` hashed, named: the sorted `path:name` of every
 * declaration anchored to `behaviorId`, a whole-file anchor as its `path`, or
 * with no anchored unit at all (file grain) one `path` per matched file that
 * `read` found. Same arguments, so a refusal can say which code the digest
 * beside it covers.
 */
// governs: B-d3f53dd7
export function declarationsSubject(behaviorId, files, read) {
  const { anchored, whole } = declarationUnits(behaviorId, files, read);
  return [...new Set((anchored.length ? anchored.map(([key]) => key) : whole).map((key) => (key.endsWith(":") ? key.slice(0, -1) : key)))].sort();
}

/**
 * What `declarationsDigest` and `declarationsSubject` read: `anchored`, the
 * `[key, text]` units anchored to the behavior, and `whole`, the key of every
 * matched file with text. Each file's whole `[key, text]` unit goes to
 * `onWhole` as it is read, in key order, so a wide match holds no file's text
 * beyond its own turn.
 */
// governs: B-951317f9
function declarationUnits(behaviorId, files, read, normalized = false, onWhole = () => {}) {
  const anchored = [];
  const whole = [];
  const ordered = [...new Set(files)].sort((a, b) => (`${a}:` < `${b}:` ? -1 : 1));
  for (const path of ordered) {
    const read_ = readDeclarationFile(read, path);
    if (read_ === null) continue;
    // The normalized form drops the BOM before anything reads the file, so the
    // split, the anchors and every offset are those of the BOM-less text.
    const text = normalized && read_.charCodeAt(0) === 0xFEFF ? read_.slice(1) : read_;
    const fileUnit = [`${path}:`, (normalized ? normalizedUnitText(text) : text).replace(/\s+$/, "")];
    whole.push(fileUnit[0]);
    onWhole(fileUnit);
    const extension = extensionOf(path);
    if (JS_TS_EXTENSIONS.has(extension)) {
      const split = splitDeclarations(text, path);
      if (split.ok) {
        const lineStarts = normalized ? lineStartOffsets(text) : null;
        for (const decl of split.declarations) {
          if (Array.isArray(decl.governs) && decl.governs.includes(behaviorId)) {
            const declText = normalized
              ? normalizedUnitText(decl.text, lineStarts[decl.start_line - 1], split.literal_spans)
              : decl.text;
            anchored.push([`${path}:${decl.name === null ? "(nameless)" : decl.name}`, declText.replace(/\s+$/, "")]);
          }
        }
      } else if (readJsFallbackAnchorIds(text).has(behaviorId)) anchored.push(fileUnit);
    } else if (readNonJsAnchorIds(text, extension).has(behaviorId)) anchored.push(fileUnit);
  }
  return { anchored, whole };
}

/** `read(path)`, refusing by name a file Node cannot hold as a string; any other failure propagates. */
// governs: B-951317f9
function readDeclarationFile(read, path) {
  try {
    return read(path);
  } catch (error) {
    if (error?.code === "ERR_STRING_TOO_LONG" || error?.code === "ERR_FS_FILE_TOO_LARGE") {
      fail("declaration_file_too_large", `${path} is too large to read for a declarations digest. Narrow the applies_to that matches it.`, { path });
    }
    throw error;
  }
}

/** The offset in `text` at which each `\n`-separated line starts. */
// governs: B-951317f9
function lineStartOffsets(text) {
  const starts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
}

/* --------------------------------------------------- S11 -- migration aids */
//
// The functions below serve `gdd audit --anchors` and `gdd anchors propose`
// (S11). Where S1-S8 answer questions scoped to a goal's changed set or to
// one behavior's `applies_to`, these answer the same shape of question
// repository-wide, over every git-tracked file. Still pure: nothing here
// writes anywhere, and `gdd anchors propose` never decides anything -- it
// only ranks candidates for an agent to judge and act on by hand.

/**
 * The row-level twin of `readNonJsAnchorIds`: every `{ line, behavior_id }`
 * an S8 whole-line anchor form for `extension` names, one row per id per
 * matching line. Needed wherever a caller must report *where* a dangling
 * anchor was found, not only whether one exists.
 */
// governs: B-f43ba032
export function readNonJsAnchorRows(text, extension) {
  const form = S8_FORMS.get(extension);
  const rows = [];
  if (!form) return rows;
  String(text).split("\n").forEach((rawLine, index) => {
    const match = rawLine.trim().match(form);
    if (!match) return;
    for (const id of match[1].match(/B-[0-9a-f]{8}/g)) rows.push({ line: index + 1, behavior_id: id });
  });
  return rows;
}

/** The row-level twin of `readJsFallbackAnchorIds`, for the same reason. */
// governs: B-f43ba032
export function readJsFallbackAnchorRows(text) {
  const rows = [];
  String(text).split("\n").forEach((rawLine, index) => {
    const match = rawLine.trim().match(JS_FALLBACK_FORM);
    if (!match) return;
    for (const id of match[1].match(/B-[0-9a-f]{8}/g)) rows.push({ line: index + 1, behavior_id: id });
  });
  return rows;
}

/**
 * Every `{ path, line, text }` malformed-anchor-comment row across a map of
 * path -> split (as `splitDeclarations` returns for a file that splits ok).
 * Shared by `gdd goal close`'s changed-set gate (`enforceAnchors` in
 * gdd.mjs) and `gdd audit --anchors`'s repository-wide sweep: the extraction
 * rule is identical, only the scope of `splits` differs between the two
 * callers.
 */
// governs: B-825d86ac, B-f43ba032, B-bb4b7de4
export function malformedRowsFromSplits(splits, isTest = () => false) {
  const rows = [];
  for (const [path, split] of splits) {
    for (const decl of split.declarations) {
      const owned = new Set(isTest(path) ? testCaseRegistrations(decl, split.registration_declarations ?? split.declarations)
        .filter(site => site.metadata_valid).flatMap(site => site.none_lines) : []);
      for (const item of decl.malformed) if (!owned.has(item.line)) rows.push({ path, line: item.line, text: item.text });
    }
  }
  return rows;
}

/**
 * Every `{ path, line, text, where: "header" }` row for a governs:/verifies:
 * comment in a split file's header, above every declaration, across a map of
 * path -> split. Such a comment anchors nothing, so `goal close` refuses it as
 * malformed beside `malformedRowsFromSplits`' rows. `gdd audit --anchors`
 * does not read it (B-f43ba032 states the header is not reported there).
 */
// governs: B-825d86ac
export function headerAnchorRowsFromSplits(splits) {
  const rows = [];
  for (const [path, split] of splits) {
    for (const item of split.header_anchors || []) rows.push({ path, line: item.line, text: item.text, where: "header" });
  }
  return rows;
}

/**
 * Every `{ path, line, behavior_id }` governs/verifies reference across a map
 * of path -> split. One row per occurrence, not deduplicated -- a reference
 * repeated on two declarations is two things to check. See
 * `malformedRowsFromSplits` for why this is a sibling export rather than one
 * merged function.
 */
// governs: B-825d86ac, B-f43ba032
export function anchorReferenceRowsFromSplits(splits) {
  const rows = [];
  for (const [path, split] of splits) {
    for (const decl of split.declarations) {
      for (const id of Array.isArray(decl.governs) ? decl.governs : []) rows.push({ path, line: decl.start_line, behavior_id: id });
      for (const id of decl.verifies) rows.push({ path, line: decl.start_line, behavior_id: id });
    }
  }
  return rows;
}

/** Declaration kinds that never need a `governs`/`verifies` classification. */
// governs: B-f43ba032, B-d9fd1ddf
export const EXEMPT_DECLARATION_KINDS = new Set(["import", "reexport", "exports", "type"]);

/**
 * Every `{ path, line, name }` unclassified-declaration row across a map of
 * path -> split: a declaration whose `governs` is null and `verifies` is
 * empty, exempting import/reexport/exports (S1's own exemption), TypeScript
 * type-only `type` declarations, and the
 * header, which this never walks in the first place. A nameless declaration
 * is reported as `"(nameless)"`, the same convention gdd.mjs's
 * `declarationClassificationGaps` uses for a goal's changed set.
 */
// governs: B-f43ba032
export function unclassifiedDeclarationRows(splits) {
  const rows = [];
  for (const [path, split] of splits) {
    for (const decl of split.declarations) {
      if (EXEMPT_DECLARATION_KINDS.has(decl.kind)) continue;
      const classified = decl.governs !== null || decl.verifies.length > 0;
      if (!classified) rows.push({ path, line: decl.start_line, name: decl.name === null ? "(nameless)" : decl.name });
    }
  }
  return rows;
}

/* ------------------------------------------------------ test files (§7) */
//
// A test file is identified by its path alone: a built-in pattern, or one a
// repository added to `.gdd/test-paths.json` with `test-paths set`. In a test
// file a test case carries `// verifies: B-…` when it checks a behavior, a
// helper carries nothing, and no `governs:` comment of any form is allowed --
// a test checks a rule, it never decides one.

/** The test-file patterns every repository shares, before its own additions. */
// governs: B-ddb71166
export const BUILTIN_TEST_PATTERNS = Object.freeze([
  "**/*.test.*", "**/*.spec.*", "**/test/**", "**/tests/**", "**/__tests__/**",
  "**/fixtures/**", "**/*-test-support.*", "**/*.test-support.*",
]);

/**
 * One segment-aware glob, in the dialect `applies_to` and the envelope use:
 * `**` spans directories, `*` stays within one segment, `?` is one
 * character. A leading `**\/` matches at any directory boundary (or none),
 * never inside a segment, so `**\/test/**` names `a/test/x.mjs` and
 * `test/x.mjs` but not `latest/x.mjs`.
 */
// governs: B-ddb71166
function testPatternRegExp(pattern) {
  let body = pattern;
  let anyDepth = false;
  while (body.startsWith("**/")) { body = body.slice(3); anyDepth = true; }
  let expression = "";
  for (let index = 0; index < body.length; index += 1) {
    const character = body[index];
    if (character === "*" && body[index + 1] === "*") {
      index += 1;
      if (body[index + 1] === "/") { index += 1; expression += "(?:.*/)?"; } else expression += ".*";
    } else if (character === "*") expression += "[^/]*";
    else if (character === "?") expression += "[^/]";
    else expression += /[.+^${}()|[\]\\]/.test(character) ? `\\${character}` : character;
  }
  return new RegExp(`^${anyDepth ? "(?:.*/)?" : ""}${expression}$`);
}

/**
 * Parse raw `.gdd/test-paths.json` text into `{ patterns, error }`.
 * Shared by working-tree `readTestPaths` and git-tree baseline audits.
 */
// governs: B-ddb71166, B-f43ba032
export function parseTestPaths(rawText) {
  let value;
  try {
    value = JSON.parse(rawText);
  } catch (error) {
    return { patterns: [], error: `.gdd/test-paths.json does not parse: ${error.message}` };
  }
  const wellFormed = value && typeof value === "object" && !Array.isArray(value) && value.schema_version === "1.0"
    && Object.keys(value).every((key) => key === "schema_version" || key === "patterns")
    && Array.isArray(value.patterns) && value.patterns.every((entry) => typeof entry === "string" && entry.trim());
  if (!wellFormed) return { patterns: [], error: ".gdd/test-paths.json must be { schema_version: \"1.0\", patterns: [non-empty strings] }" };
  return { patterns: value.patterns, error: null };
}

/**
 * The repository's own additions from `.gdd/test-paths.json`, as
 * `{ patterns, error }`: an absent file adds nothing, and a file that does
 * not parse or does not hold `{ schema_version: "1.0", patterns: [string] }`
 * reports `error` rather than silently adding nothing, so a caller that
 * decides anything from it refuses instead of guessing.
 */
// governs: B-ddb71166
export function readTestPaths(workspace) {
  const path = paths.testPaths(workspace);
  if (!existsSync(path)) return { patterns: [], error: null };
  return parseTestPaths(readFileSync(path, "utf8"));
}

/**
 * A predicate `path -> boolean` over the built-in patterns plus `extra`,
 * compiled once. Paths are repository-relative with forward slashes, the
 * shape `listTrackedFiles` and `--changed` both hand around. Equivalent
 * relative spellings use the shared path-prefix normalizer.
 */
// governs: B-ddb71166
export function testPathMatcher(extra = []) {
  const expressions = [...BUILTIN_TEST_PATTERNS, ...extra].map(testPatternRegExp);
  return (path) => {
    const clean = (normalizePathPrefixes([path])[0] ?? "").replace(/^\/+/, "");
    return expressions.some((expression) => expression.test(clean));
  };
}

/**
 * A whole-line `governs:` comment in any language's line or block comment
 * form -- `//`, `#`, `--`, `;`, `/*`, `<!--` -- of any content. Used for
 * every file that is not JS/TS, whatever its extension, so a Go, Rust, C or
 * SQL test file is held to the same rule as a shell or Markdown one.
 */
// governs: B-647ba0be
const ANY_LANGUAGE_GOVERNS_LINE = /^\s*(?:\/\/|#|--|;|\/\*+|<!--)\s*governs:/;

/**
 * Every JS line terminator the lexer does not end a line comment at -- a
 * lone CR, U+2028, U+2029 -- rewritten to LF, one character for one, so no
 * offset moves and a comment after one is still seen on its own line.
 */
// governs: B-647ba0be
function withLfLineEnds(text) {
  return String(text).replace(/\r(?!\n)|[\u2028\u2029]/g, "\n");
}

/**
 * The whole-line fallback for a file that is not JS/TS: every line comment in
 * any language's form whose text starts `governs:`, and every line inside a
 * block comment opened by a line starting `/*` or `<!--` whose text, past any
 * leading `*`, starts `governs:` -- so a C or HTML block whose `governs:`
 * sits on the line after its opener is read too.
 */
// governs: B-647ba0be
function lineGovernsComments(text) {
  const rows = [];
  let closer = null;
  text.split("\n").forEach((line, index) => {
    const trimmed = line.trim();
    if (closer) {
      if (/^\*?\s*governs:/.test(trimmed)) rows.push({ line: index + 1, text: trimmed });
      if (trimmed.includes(closer)) closer = null;
      return;
    }
    if (ANY_LANGUAGE_GOVERNS_LINE.test(line)) rows.push({ line: index + 1, text: trimmed });
    if (trimmed.startsWith("/*") && !trimmed.includes("*/", 2)) closer = "*/";
    else if (trimmed.startsWith("<!--") && !trimmed.includes("-->", 4)) closer = "-->";
  });
  return rows;
}

/**
 * A test file's `governs:` comments, or the construct that stops them being
 * known: `{ rows, unscannable }`. `rows` holds every `governs:` comment,
 * `{ line, text }`, of any form -- ids, `none`, or malformed; line or block,
 * with `governs:` on any line of a block past `*` prefixes -- wherever it
 * sits; `line` is the line the `governs:` text is on. JS, TS, JSX and TSX are
 * read by `lib/comments.mjs`'s tokenizer, which never strips types and fails
 * closed: where its rules do not decide the next token it stops, and
 * `unscannable` is `{ line, construct }` (rows found before it are kept,
 * but the file is not known to be clean). Every other file goes through
 * `lineGovernsComments` and is never unscannable.
 */
// governs: B-647ba0be
export function scanTestFile(rawText, path) {
  const extension = extensionOf(path);
  if (!JS_TS_EXTENSIONS.has(extension)) return { rows: lineGovernsComments(withLfLineEnds(rawText)), unscannable: null };
  const typescript = [".ts", ".mts", ".cts", ".tsx"].includes(extension);
  const jsx = [".jsx", ".tsx"].includes(extension);
  const scan = scanComments(rawText, { typescript, jsx });
  const rows = [];
  for (const comment of scan.comments) {
    const lines = commentBodyLines(comment);
    const at = lines.findIndex((body) => /^governs:/.test(body));
    if (at < 0) continue;
    rows.push({ line: comment.line + at, text: comment.kind === "line" ? comment.text.trim() : lines[at] });
  }
  return { rows, unscannable: scan.refusal };
}


/** Recognize registration callees with file-level imports and lexical ownership. */
// governs: B-f73707b0
export function isTestCaseDeclaration(decl, declarations = [decl]) {
  return testCaseRegistrations(decl, declarations).length > 0;
}

/** Share individual registration ownership across audit, close and brief. */
// governs: B-f73707b0, B-bb4b7de4
export function testCaseRegistrations(decl, declarations = [decl]) {
  if (!Array.isArray(declarations)) declarations = [decl];
  if (['import', 'function', 'class'].includes(decl.kind)) return [];
  const context = registrationFileContext(decl, declarations);
  return registrationSites(decl, context.names, context.namespaces, {
    ...context, deferred: decl.kind === 'binding' ? context.bindings.deferred
      .map(([start, end]) => [start - context.offset, end - context.offset]) : [],
  });
}

// governs: none
const registrationContexts = new WeakMap();

// governs: B-f73707b0, B-bb4b7de4
function registrationFileContext(decl, declarations) {
  let context = registrationContexts.get(declarations);
  if (!context) {
    const names = registrationNames(declarations);
    const namespaces = new Set();
    for (const imported of declarations.flatMap(importStatements).filter(item => item.kind === 'import'
      && TEST_RUNNER_IMPORTS.includes(item.name))) {
      for (const entry of imported.entries ?? []) {
        if (['*', 'default'].includes(entry.imported)) namespaces.add(entry.local);
        if (['default', 'test', 'it', 'describe', 'suite'].includes(entry.imported)) names.add(entry.local);
      }
    }
    const text = registrationFileText(declarations);
    const lineOffsets = [0];
    for (let i = 0; i < text.length; i += 1) {
      if (text.charCodeAt(i) === 10) lineOffsets.push(i + 1);
    }
    context = { names, namespaces, lineOffsets, endOffset: text.length + 1, bindings: registrationLexicalBindings(text, names, namespaces) };
    registrationContexts.set(declarations, context);
  }
  const offset = context.lineOffsets[decl.start_line - 1] ?? context.endOffset;
  return { ...context, offset };
}

// governs: B-f73707b0, B-bb4b7de4
function registrationFileText(declarations) {
  // Keep file-level aliases in their lexical scopes, without parsing imports as
  // local declarations or shifting the registration's source coordinates.
  const lines = [];
  for (const item of declarations) {
    const body = (item.analysisText ?? item.text).split('\n');
    for (let index = 0; index < body.length; index += 1) {
      lines[item.start_line - 1 + index] = item.kind === 'import' ? '' : body[index];
    }
  }
  return Array.from({ length: lines.length }, (_, index) => lines[index] ?? '').join('\n');
}

/**
 * `gdd audit --anchors`'s `test_unverified` rows: every test case in a test
 * file's split that names no behavior in `verifies:`. Advisory -- a case with
 * nothing to verify is allowed.
 */
// governs: B-f73707b0
export function testUnverifiedRows(splits) {
  return testRegistrationRows(splits).filter(row => !registrationAnnotated(row.site))
    .map(({ path, line, decl }) => ({ path, line, name: decl.name ?? "(nameless)" }));
}

// governs: B-f73707b0
function registrationAnnotated(site) {
  return site.metadata_valid && Boolean(site.verifies.length || site.none_reason);
}

// governs: B-f73707b0, B-5471de00
function testRegistrationRows(splits) {
  return [...splits].flatMap(([path, split]) => split.declarations.flatMap(decl => {
    const sites = testCaseRegistrations(decl, split.registration_declarations ?? split.declarations);
    return sites.map(site => ({ path, decl, site, line: sites.length === 1 ? decl.start_line : site.line,
      name: sites.length === 1 ? decl.name : site.title ?? site.declaration_title }));
  }));
}

// governs: B-f73707b0
function testDeclarationAnnotated(decl, declarations) {
  const sites = testCaseRegistrations(decl, declarations);
  return !sites.length || sites.every(registrationAnnotated);
}

/**
 * Test cases that state why they verify no behavior. They are not
 * `test_unverified`: the reason is the annotation.
 */
// governs: B-f73707b0
export function testVerifiesNoneRows(splits) {
  return testRegistrationRows(splits).filter(({ site }) => site.metadata_valid && site.none_reason)
    .map(({ path, line, name, site }) => ({ path, line, name: name ?? "(nameless)", reason: site.none_reason }));
}

/** Compute both `test_unverified` and `test_verifies_none` in one registration pass. */
// governs: B-f73707b0
export function testRegistrationAuditRows(splits) {
  const rows = testRegistrationRows(splits);
  const testUnverified = rows.filter(row => !registrationAnnotated(row.site))
    .map(({ path, line, decl }) => ({ path, line, name: decl.name ?? "(nameless)" }));
  const testVerifiesNone = rows.filter(({ site }) => site.metadata_valid && site.none_reason)
    .map(({ path, line, name, site }) => ({ path, line, name: name ?? "(nameless)", reason: site.none_reason }));
  return { testUnverified, testVerifiesNone };
}

/**
 * git-tracked files under `workspace`, forward-slashed and repository-
 * relative, optionally narrowed to the paths at or under any of `prefixes`
 * (an exact tracked path, or a directory prefix). No prefixes means every
 * tracked file. Read-only: this runs `git ls-files`, never anything that
 * touches the index or the working tree.
 */
// governs: B-f43ba032
export function listTrackedFiles(workspace, prefixes = []) {
  const stdout = execFileSync("git", ["-C", workspace, "ls-files", "-z"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 512 * 1024 * 1024,
    env: gitProcessEnv(),
  });
  const all = stdout.split("\0").filter(Boolean);
  return all.filter((path) => pathUnderPrefixes(path, prefixes));
}

/**
 * Git-tracked files plus untracked files Git would not ignore, in the same
 * repository-relative shape as `listTrackedFiles`. Reuse proposals must see a
 * declaration before it is staged, while anchor audits deliberately retain
 * their tracked-only migration scope.
 */
// governs: B-98fdb2ff, B-e66944f0
export function listTrackedOrUnignoredFiles(workspace, prefixes = [], options = {}) {
  const adapter = resolveAdapterOption(options);
  const stdout = execFileSync("git", ["-C", workspace, "ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 512 * 1024 * 1024,
    env: gitProcessEnv(),
  });
  let paths = [...new Set(stdout.split("\0").filter(Boolean))];
  if (adapter.kind === "win32") {
    const env = gitProcessEnv();
    const cache = new Map();
    const isLink = (prefix) => {
      let hit = cache.get(prefix);
      if (hit === undefined) {
        try { hit = lstatSync(join(workspace, prefix)).isSymbolicLink(); } catch { hit = false; }
        cache.set(prefix, hit);
      }
      return hit;
    };
    const knownDirs = new Set(["."]);
    const collapsed = new Set(paths.map((path) => {
      const parts = path.split("/");
      for (let i = 1; i < parts.length; i++) {
        const prefix = parts.slice(0, i).join("/");
        if (isLink(prefix)) return prefix;
        knownDirs.add(prefix);
      }
      return path;
    }));
    const scope = normalizePathPrefixes(prefixes);
    const dirWithinScope = (dir) => !scope.length
      || scope.some((prefix) => dir === prefix || dir.startsWith(`${prefix}/`) || prefix.startsWith(`${dir}/`));
    const ignoreCheck = (rels) => {
      if (!rels.length) return new Set();
      const res = spawnSync("git", ["-C", workspace, "check-ignore", "-z", "--stdin"], {
        input: rels.join("\0"),
        encoding: "utf8",
        env,
      });
      return new Set((res.stdout || "").split("\0").filter(Boolean));
    };
    const linkCandidates = [];
    let frontier = ["."];
    while (frontier.length) {
      const unvisitedDirs = [];
      for (const dir of frontier) {
        let entries;
        try { entries = readdirSync(dir === "." ? workspace : join(workspace, dir), { withFileTypes: true }); }
        catch { continue; }
        for (const entry of entries) {
          if (entry.name === ".git") continue;
          const rel = dir === "." ? entry.name : `${dir}/${entry.name}`;
          if (entry.isSymbolicLink()) {
            if (!collapsed.has(rel) && (!scope.length || pathUnderPrefixes(rel, scope))) linkCandidates.push(rel);
          } else if (entry.isDirectory() && dirWithinScope(rel)) {
            unvisitedDirs.push(rel);
          }
        }
      }
      const ignoredDirs = ignoreCheck(unvisitedDirs.filter((d) => !knownDirs.has(d)));
      frontier = unvisitedDirs.filter((d) => knownDirs.has(d) || !ignoredDirs.has(d));
    }
    const ignoredLinks = ignoreCheck(linkCandidates);
    for (const candidate of linkCandidates) {
      if (!ignoredLinks.has(candidate)) collapsed.add(candidate);
    }
    paths = [...collapsed];
  }
  return paths.filter((path) => pathUnderPrefixes(path, prefixes)).sort();
}

/** Whether `path` is `prefixes` empty, or equal to, or nested under, one of them. */
// governs: B-f43ba032, B-d9fd1ddf
export function pathUnderPrefixes(path, prefixes) {
  if (!prefixes.length) return true;
  const normalized = normalizePathPrefixes([path])[0] ?? "";
  const scope = normalizePathPrefixes(prefixes);
  return !scope.length || scope.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`));
}

/**
 * `--path` prefixes in the repository-relative shape `pathUnderPrefixes`
 * compares: each loses its leading `./` segments and its trailing slashes,
 * so `./src/` is `src`. A prefix naming the repository root (`.`, `./`,
 * `./.`) narrows nothing, so the whole list becomes empty -- every path.
 * Literal paths also collapse internal dot segments and repeated separators;
 * glob bodies retain their syntax rather than being resolved as literal paths.
 */
// governs: B-f43ba032, B-d9fd1ddf
export function normalizePathPrefixes(prefixes) {
  const normalized = [];
  for (const prefix of prefixes) {
    const path = isGlobPattern(prefix) ? String(prefix) : posix.normalize(String(prefix));
    const trimmed = path.replace(/^(?:\.\/+)+/, "").replace(/\/+$/, "");
    if (trimmed === "" || trimmed === ".") return [];
    normalized.push(trimmed);
  }
  return normalized;
}

/**
 * Whether one `applies_to` entry names something in the working tree that
 * git does not track: an existing file absent from `tracked` (a Set of
 * repository-relative paths, as `listTrackedFiles` lists them), or an
 * existing directory with no file of `tracked` under it. A glob, or a path
 * that does not exist, names nothing in the working tree, so it is never
 * untracked here. Equivalent relative spellings use the same normalized
 * prefixes as `--path` when compared with Git's repository-relative paths.
 */
// governs: B-f43ba032
export function untrackedInWorkingTree(workspace, entry, tracked) {
  if (isGlobPattern(entry)) return false;
  const absolute = join(workspace, entry);
  if (!existsSync(absolute)) return false;
  const prefixes = normalizePathPrefixes([entry]);
  if (!statSync(absolute).isDirectory()) return !tracked.has(prefixes[0]);
  for (const path of tracked) if (pathUnderPrefixes(path, prefixes)) return false;
  return true;
}

/**
 * Splits every JS/TS path in `files`, sorted into the ones that split ok
 * (`splits`, keyed by path) and `{ path, reason }` for every one that does
 * not (`unsplittable`) -- `gdd audit --anchors`'s `unsplittable` list,
 * verbatim. `.jsx`/`.tsx` report `jsx_not_checkable`, `splitDeclarations`'s
 * own reason for them. A path missing from the working tree (one git still
 * lists but that was deleted uncommitted) has no text to read: it is skipped,
 * or with `reportMissing` reported as `missing_from_working_tree`, which the
 * audit asks for so a tracked file it could not read is never a silent gap.
 * `readText` replaces the working-tree read (a path's text, or null when it
 * has none), so a caller judging a commit reads the commit instead.
 */
// governs: B-f43ba032
export function splitRepoJsTsFiles(workspace, files, { reportMissing = false, readText = (path) => workingTreeText(workspace, path) } = {}) {
  const splits = new Map();
  const unsplittable = [];
  for (const path of files) {
    if (!JS_TS_EXTENSIONS.has(extensionOf(path))) continue;
    const text = readText(path);
    if (text === null) {
      if (reportMissing) unsplittable.push({ path, reason: "missing_from_working_tree" });
      continue;
    }
    const split = splitDeclarations(text, path);
    if (split.ok) splits.set(path, split);
    else unsplittable.push({ path, reason: split.reason });
  }
  return { splits, unsplittable };
}

/**
 * Every anchor reference across the repository: JS/TS declarations that
 * split (via `anchorReferenceRowsFromSplits`), the JS/TS fallback line for a
 * tracked JS/TS file that does not split (a `.jsx`/`.tsx` file, or one that
 * fails to lex or compile), and S8's whole-line forms for every other
 * tracked language -- as `{ path, line, behavior_id }` rows, one per
 * occurrence. `splits` is the map `splitRepoJsTsFiles` already computed for
 * `files`, so a file counted there is never re-read here. `readText` is the
 * same reader `splitRepoJsTsFiles` takes.
 */
// governs: B-f43ba032
export function repoAnchorReferenceRows(workspace, files, splits, readText = (path) => workingTreeText(workspace, path)) {
  const rows = [...anchorReferenceRowsFromSplits(splits)];
  for (const path of files) {
    if (splits.has(path)) continue;
    const extension = extensionOf(path);
    const isJsTsFallback = JS_TS_EXTENSIONS.has(extension);
    if (!isJsTsFallback && !S8_FORMS.has(extension)) continue;
    const text = readText(path);
    if (text === null) continue;
    const found = isJsTsFallback ? readJsFallbackAnchorRows(text) : readNonJsAnchorRows(text, extension);
    for (const row of found) rows.push({ path, ...row });
  }
  return rows;
}

// governs: B-f7b0ea14
const VERIFIES_HASH_LINE = new RegExp(`^\\s*#\\s*verifies:\\s*(${ID_LIST_BODY})\\s*$`);
// governs: B-f7b0ea14
const VERIFIES_SLASH_LINE = new RegExp(`^\\s*//\\s*verifies:\\s*(${ID_LIST_BODY})\\s*$`);

// governs: B-f7b0ea14
const PY_PROFILE = {
  verifiesRe: VERIFIES_HASH_LINE,
  trackDocstrings: true,
  trackBlockComments: false,
  allowRawStrings: false,
  annotationPrefix: /^\s*@/,
  definitionRe: /^\s*(?:async\s+)?def\s+([\p{L}_][\p{L}\p{N}_]*)\s*\(/u,
  titleFrom: (match) => match[1],
};
// governs: B-f7b0ea14
const JSTS_FALLBACK_PROFILE = {
  verifiesRe: VERIFIES_SLASH_LINE,
  trackDocstrings: false,
  trackBlockComments: true,
  allowRawStrings: false,
  annotationPrefix: null,
  definitionRe: /^\s*(?:(?:test|it)(?:\.(?:only|skip|todo|concurrent|sequential|fails))?)\s*\(\s*(['"`])((?:\\.|(?!\1).)+)\1/,
  titleFrom: (match) => match[2].replace(/\\(['"`\\])/g, "$1"),
};
// governs: B-f7b0ea14
const SH_PROFILE = {
  verifiesRe: VERIFIES_HASH_LINE,
  trackDocstrings: false,
  trackBlockComments: false,
  allowRawStrings: false,
  annotationPrefix: null,
  definitionRe: /^\s*(?:function\s+([\p{L}_][\p{L}\p{N}_-]*)(?:\s*\(\s*\))?(?=\s|$|\{)|([\p{L}_][\p{L}\p{N}_-]*)\s*\(\s*\)|@test\s+(['"])((?:\\.|(?!\3).)+)\3)/u,
  titleFrom: (match) => match[1] ?? match[2] ?? match[4].replace(/\\(['"\\])/g, "$1"),
};
// governs: B-f7b0ea14
const RB_PROFILE = {
  verifiesRe: VERIFIES_HASH_LINE,
  trackDocstrings: false,
  trackBlockComments: false,
  allowRawStrings: false,
  annotationPrefix: null,
  definitionRe: /^\s*(?:def\s+([\p{L}_][\p{L}\p{N}_?!]*)|(?:it|test|specify)(?:\s*\(\s*|\s+(?:\(\s*)?)(['"])((?:\\.|(?!\2).)+)\2)/u,
  titleFrom: (match) => match[1] ?? match[3].replace(/\\(['"\\])/g, "$1"),
};
// governs: B-f7b0ea14
const GO_PROFILE = {
  verifiesRe: VERIFIES_SLASH_LINE,
  trackDocstrings: false,
  trackBlockComments: true,
  allowRawStrings: false,
  annotationPrefix: null,
  definitionRe: /^\s*func\s+([\p{L}_][\p{L}\p{N}_]*)\s*\(/u,
  titleFrom: (match) => match[1],
};
// governs: B-f7b0ea14
const RS_PROFILE = {
  verifiesRe: VERIFIES_SLASH_LINE,
  trackDocstrings: false,
  trackBlockComments: true,
  allowRawStrings: true,
  annotationPrefix: /^\s*#\[/,
  definitionRe: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([\p{L}_][\p{L}\p{N}_]*)\s*\(/u,
  titleFrom: (match) => match[1],
};

/** Closed language profiles for `verifies:` scans outside split JS/TS declarations. */
// governs: B-f7b0ea14
const NON_SPLIT_VERIFIES_PROFILES = new Map([
  [".py", PY_PROFILE],
  [".js", JSTS_FALLBACK_PROFILE],
  [".mjs", JSTS_FALLBACK_PROFILE],
  [".cjs", JSTS_FALLBACK_PROFILE],
  [".ts", JSTS_FALLBACK_PROFILE],
  [".mts", JSTS_FALLBACK_PROFILE],
  [".cts", JSTS_FALLBACK_PROFILE],
  [".jsx", JSTS_FALLBACK_PROFILE],
  [".tsx", JSTS_FALLBACK_PROFILE],
  [".sh", SH_PROFILE],
  [".rb", RB_PROFILE],
  [".go", GO_PROFILE],
  [".rs", RS_PROFILE],
]);

/** Advance Python triple-quoted string state and bracket depth across one source line. */
// governs: B-f7b0ea14
function scanPythonLineState(line, activeDelim, depth) {
  let quote = null;
  let triple = activeDelim;
  let nextDepth = depth;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (triple) {
      if (ch === "\\") { i += 1; continue; }
      if (line.startsWith(triple, i)) { triple = null; i += 2; }
      continue;
    }
    if (quote) {
      if (ch === "\\") { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "#") break;
    if (line.startsWith('"""', i) || line.startsWith("'''", i)) {
      triple = line.slice(i, i + 3);
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === "(" || ch === "[" || ch === "{") nextDepth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") nextDepth = Math.max(0, nextDepth - 1);
  }
  return { triple, depth: nextDepth };
}

/** Advance block-comment, Rust raw-string, and bracket-depth state across one C-style source line. */
// governs: B-f7b0ea14
function scanBraceCommentLineState(line, state, { allowRawStrings = false, countBrackets = false } = {}) {
  let blockComment = state.blockComment;
  let rawHashes = state.rawHashes;
  let depth = countBrackets ? state.depth : 0;
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (blockComment) {
      if (ch === "*" && line[i + 1] === "/") { blockComment = false; i += 1; }
      continue;
    }
    if (rawHashes !== null) {
      if (ch === '"' && line.slice(i + 1, i + 1 + rawHashes) === "#".repeat(rawHashes)) {
        i += rawHashes;
        rawHashes = null;
      }
      continue;
    }
    if (quote) {
      if (ch === "\\") { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "/" && line[i + 1] === "/") break;
    if (ch === "/" && line[i + 1] === "*") { blockComment = true; i += 1; continue; }
    if (allowRawStrings && (ch === "r" || ch === "b") && (i === 0 || !/[\p{L}\p{N}_]/u.test(line[i - 1]))) {
      const rawMatch = /^(?:b?r)(#*)"/.exec(line.slice(i));
      if (rawMatch) { rawHashes = rawMatch[1].length; i += rawMatch[0].length - 1; continue; }
    }
    if (ch === '"') { quote = '"'; continue; }
    if (ch === "'") {
      if (allowRawStrings) {
        const charLit = /^'(?:\\.|[^'\\])'/.exec(line.slice(i));
        if (charLit) { i += charLit[0].length - 1; }
        continue;
      }
      quote = "'";
      continue;
    }
    if (!allowRawStrings && ch === "`") { quote = "`"; continue; }
    if (countBrackets) {
      if (ch === "(" || ch === "[" || ch === "{") depth += 1;
      else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
    }
  }
  return { blockComment, rawHashes, depth };
}

/**
 * `{ line, test }` sites in a non-JS/TS or unsplittable test file whose
 * contiguous `verifies:` comment block names `behaviorId`. Unrecognized
 * extensions, wrong markers, docstrings and stray comments emit nothing.
 */
// governs: B-f7b0ea14
export function nonSplitVerifiesSites(text, extension, behaviorId) {
  const profile = NON_SPLIT_VERIFIES_PROFILES.get(String(extension || "").toLowerCase());
  if (!profile) return [];
  const sites = [];
  const seenLines = new Set();
  const lines = String(text ?? "").split(/\r?\n/);
  let activeTriple = null;
  let braceState = { blockComment: false, rawHashes: null, depth: 0 };
  let hasMatch = false;
  let collecting = false;
  let bracketDepth = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const inAnnotation = collecting && bracketDepth > 0;
    const startedInBlock = profile.trackDocstrings
      ? activeTriple !== null
      : profile.trackBlockComments && (braceState.blockComment || braceState.rawHashes !== null);

    if (profile.trackDocstrings) {
      const state = scanPythonLineState(line, activeTriple, bracketDepth);
      activeTriple = state.triple;
      bracketDepth = inAnnotation ? state.depth : 0;
    } else if (profile.trackBlockComments) {
      const enteringAnnotation = !inAnnotation && collecting && !startedInBlock && Boolean(profile.annotationPrefix?.test(line));
      braceState = scanBraceCommentLineState(line, braceState, {
        allowRawStrings: profile.allowRawStrings,
        countBrackets: inAnnotation || enteringAnnotation,
      });
      bracketDepth = braceState.depth;
    }
    if (inAnnotation) continue;
    if (startedInBlock) { hasMatch = false; collecting = false; bracketDepth = 0; continue; }

    const verifiesMatch = profile.verifiesRe.exec(line);
    if (verifiesMatch) {
      const ids = verifiesMatch[1].match(/B-[0-9a-f]{8}/g) || [];
      hasMatch = collecting ? (hasMatch || ids.includes(behaviorId)) : ids.includes(behaviorId);
      collecting = true;
      continue;
    }
    if (collecting && profile.annotationPrefix?.test(line)) {
      if (profile.trackDocstrings) bracketDepth = scanPythonLineState(line, null, 0).depth;
      continue;
    }
    if (collecting && hasMatch) {
      const defMatch = profile.definitionRe.exec(line);
      if (defMatch && !seenLines.has(i + 1)) {
        seenLines.add(i + 1);
        sites.push({ line: i + 1, test: profile.titleFrom(defMatch) });
      }
    }
    hasMatch = false;
    collecting = false;
    bracketDepth = 0;
    braceState.depth = 0;
  }
  return sites;
}

/**
 * Where one behavior is declared and which tests check it, across `files`:
 * `anchors` holds `{ path, line, grain, declaration? }` for every `governs:`
 * anchor naming `behaviorId` -- `grain: "declaration"` with the declaration's
 * name for a JS/TS file that splits, `grain: "file"` for the whole-line
 * fallback of one that does not and for S8's other languages -- and
 * `verified_by` holds `{ path, line, test }` for every test case in a file
 * `isTest` names whose `verifies:` names it (across split JS/TS declarations
 * and closed non-JS/TS or unsplittable test profiles). A file that will not
 * split, or holds malformed anchor comments, contributes what its lines still
 * say and never refuses. Both lists are in path then line order.
 */
// governs: B-f7b0ea14
export function behaviorReferenceSites(workspace, files, behaviorId, { isTest = () => false, readText = (path) => workingTreeText(workspace, path) } = {}) {
  const anchors = [];
  const verifiedBy = [];
  const { splits } = splitRepoJsTsFiles(workspace, files, { readText });
  for (const [path, split] of splits) {
    for (const decl of split.declarations) {
      if (Array.isArray(decl.governs) && decl.governs.includes(behaviorId)) {
        // The line of the comment that names the behavior, since a declaration
        // starts at the blank lines and comments above it.
        const offset = decl.text.split("\n").findIndex((line) => ANY_LANGUAGE_GOVERNS_LINE.test(line) && line.includes(behaviorId));
        anchors.push({ path, line: decl.start_line + Math.max(offset, 0), grain: "declaration", ...(decl.name === null ? {} : { declaration: decl.name }) });
      }
      // Reading a whole large test file's registrations is costly, so only a
      // declaration whose text names the behavior is searched, against the
      // file's imports, functions and bindings (where an alias lives) without
      // its other calls.
      if (!isTest(path) || !(decl.analysisText ?? decl.text).includes(behaviorId)) continue;
      const scope = (split.registration_declarations ?? split.declarations).filter((item) => item === decl || item.kind !== "call");
      for (const site of testCaseRegistrations(decl, scope)) {
        if (!site.verifies.includes(behaviorId)) continue;
        verifiedBy.push({ path, line: site.line, test: site.title ?? site.declaration_title ?? "(nameless)" });
      }
    }
  }
  const nonSplitFiles = files.filter((path) => !splits.has(path));
  for (const row of repoAnchorReferenceRows(workspace, nonSplitFiles, new Map(), readText)) {
    if (row.behavior_id === behaviorId) anchors.push({ path: row.path, line: row.line, grain: "file" });
  }
  for (const path of nonSplitFiles) {
    if (!isTest(path)) continue;
    const text = readText(path);
    if (text === null || !text.includes(behaviorId)) continue;
    for (const site of nonSplitVerifiesSites(text, extensionOf(path), behaviorId)) {
      verifiedBy.push({ path, line: site.line, test: site.test });
    }
  }
  const order = (a, b) => a.path.localeCompare(b.path) || a.line - b.line;
  return { anchors: anchors.sort(order), verified_by: verifiedBy.sort(order) };
}

/**
 * Whether `behavior` carries only one kind of anchor, given the
 * `behaviorReferenceSites` read of `searched` (the files that name it): null
 * when it carries both, neither, or a governs-less verifies the record itself
 * explains -- a `file_grain` reason for every `applies_to` path says no single
 * declaration decides the rule. Otherwise the row close refuses with:
 * `needs: "verifies"` for a `governs:` anchor and no test case naming the
 * behavior, `needs: "governs"` for the opposite. Each row names the sites the
 * other kind was missing from and the files looked in.
 */
// governs: B-ac492e48
export function behaviorAnchorPairGap(behavior, sites, searched) {
  const looked = { behavior_id: behavior.id, searched };
  if (sites.anchors.length && !sites.verified_by.length) {
    return { ...looked, needs: "verifies", governs_at: sites.anchors.map((site) => `${site.path}:${site.line}`) };
  }
  if (!sites.verified_by.length || sites.anchors.length) return null;
  const appliesTo = behavior.applies_to || [];
  if (appliesTo.length && appliesTo.every((entry) => fileGrainCovers(behavior, entry))) return null;
  return { ...looked, needs: "governs", verified_at: sites.verified_by.map((site) => `${site.path}:${site.line}`) };
}

/** A path's working-tree text, or null when nothing exists there. */
// governs: B-f43ba032
function workingTreeText(workspace, path) {
  const absolute = join(workspace, path);
  return existsSync(absolute) ? readFileSync(absolute, "utf8") : null;
}

/**
 * Every anchor reference row (`{ path, line, behavior_id }`, as
 * `repoAnchorReferenceRows` returns) that names a behavior which does not
 * exist (`why: "unknown"`), exists but is retired (`why: "retired"`), or
 * whose record does not parse into a status of `active` or `retired`
 * (`why: "unreadable"`) -- one bad record is a row, never a refusal that
 * discards the rest of the audit. A reference naming an active behavior is
 * not dangling, so it is simply absent from the result. Behavior lookups are
 * memoized per id, since the same id is commonly referenced from more than
 * one row.
 */
// governs: B-f43ba032
export function danglingAnchorRows(workspace, references, { statusOf: customStatusOf = null } = {}) {
  const statusCache = new Map();
  const statusOf = customStatusOf ?? ((behaviorId) => {
    if (statusCache.has(behaviorId)) return statusCache.get(behaviorId);
    const file = paths.behavior(workspace, behaviorId);
    const status = existsSync(file) ? recordedStatus(file) : null;
    statusCache.set(behaviorId, status);
    return status;
  });
  const rows = [];
  for (const ref of references) {
    const status = statusOf(ref.behavior_id);
    if (status === null) rows.push({ ...ref, why: "unknown" });
    else if (status === "retired") rows.push({ ...ref, why: "retired" });
    else if (status === "unreadable") rows.push({ ...ref, why: "unreadable" });
  }
  return rows;
}

/**
 * A parsed behavior record's status (`active` or `retired`), else `"unreadable"`.
 */
// governs: B-f43ba032
export function behaviorStatusFromRecord(record) {
  const status = record && typeof record === "object" ? record.status : undefined;
  return status === "active" || status === "retired" ? status : "unreadable";
}

/**
 * A behavior record's `status` when it is one the schema names (`active` or
 * `retired`), else `"unreadable"`: a file that is not JSON, or JSON that is
 * not an object carrying one of those two. Only `readJson`'s own
 * `unreadable_state` refusal is caught; any other error still propagates,
 * `state_file_conflicted` for a record holding a conflict marker among them.
 */
// governs: B-f43ba032
function recordedStatus(file) {
  let record;
  try {
    record = readJson(file);
  } catch (error) {
    if (error?.code !== "unreadable_state") throw error;
    return "unreadable";
  }
  return behaviorStatusFromRecord(record);
}

/* ------------------------------------------------- propose: candidate scoring */
//
// Scoring rule for `gdd anchors propose`. A candidate is scored per
// (behavior, declaration) pair, by the tokens the two share:
//
// - a word from the declaration's name, split on camelCase and on
//   non-alphanumeric boundaries (`_`, `-`, `.`, spaces), lowercased: weight 1;
// - likewise for a word from one of the declaration's `binds`: weight 1;
// - a string literal (`'...'` or `"..."`, no template literals) among the
//   string tokens `lib/declarations.mjs`'s `lex` reads from the declaration's
//   text, so a quoted phrase inside a comment, regex or template is not one;
//   a declaration whose text does not lex has no literals:
//   - weight 4 when the literal, lowercased, is shaped like a refusal code
//     (snake_case: two or more `[a-z0-9]+` segments joined by `_`, e.g.
//     `behavior_overlap_unaddressed`) or like a command name (two or more
//     space-separated lowercase words, each of which may join segments with
//     `-`, e.g. `"goal close"` or `"plan to-goal"`);
//   - weight 2 for any other string literal.
//
// A name/binds word matches the behavior statement when it is one of the
// statement's own lowercased words (whole-word membership, so "in" does not
// match inside "flight"). A string-literal token matches when its lowercased
// text -- refusal codes and command names are compared exactly as spelled,
// underscores and spaces intact, since a behavior statement that names one
// quotes it verbatim -- appears as a substring of the statement's lowercased
// text. The score for one (behavior, declaration) pair is the sum of the
// weights of every declaration token that matched, each token counted once
// at its highest qualifying weight. `matched` lists the distinct matched
// token texts, sorted.

// governs: B-d9fd1ddf, B-98fdb2ff
function wordsOf(text) {
  return String(text || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^a-zA-Z0-9]+/)
    .map((word) => word.toLowerCase())
    .filter(Boolean);
}

/**
 * The `'...'` and `"..."` string literals in `decl`'s code, as `lex` reads
 * them: quotes inside comments, regexes and template text are not literals.
 * The splitter's type-stripped `analysisText` is lexed when present, so a
 * TypeScript declaration is read as the JavaScript the splitter itself read.
 */
// governs: B-d9fd1ddf, B-98fdb2ff
function stringLiteralsOf(decl) {
  const text = typeof decl.analysisText === "string" ? decl.analysisText : String(decl.text || "");
  const lexed = lex(text);
  return lexed.ok ? lexed.strings.map((string) => string.value) : [];
}

// governs: B-d9fd1ddf, B-98fdb2ff
const REFUSAL_CODE_SHAPE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;
// governs: B-d9fd1ddf, B-98fdb2ff
const COMMAND_NAME_SHAPE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\s+[a-z][a-z0-9]*(?:-[a-z0-9]+)*)+$/;

/**
 * `decl`'s candidate tokens: `{ text, weight, kind }`, `kind` deciding how
 * `tokenMatchesStatement` below checks it -- `"word"` for a name/binds word
 * (weight 1), `"literal"` for a string literal found in the declaration's
 * text (weight 4 when it is shaped like a refusal code or a command name,
 * else weight 2). A token repeated at a lower weight than one already seen
 * (the same literal appearing twice, say) keeps its higher weight.
 */
// governs: B-d9fd1ddf, B-98fdb2ff
function declarationTokens(decl) {
  const tokens = new Map(); // text -> { weight, kind }
  const add = (text, weight, kind) => {
    if (!text) return;
    const existing = tokens.get(text);
    if (!existing || existing.weight < weight) tokens.set(text, { weight, kind });
  };
  for (const word of wordsOf(decl.name)) add(word, 1, "word");
  for (const bind of decl.binds || []) for (const word of wordsOf(bind)) add(word, 1, "word");
  for (const literal of stringLiteralsOf(decl)) {
    const lowered = literal.toLowerCase();
    add(lowered, REFUSAL_CODE_SHAPE.test(lowered) || COMMAND_NAME_SHAPE.test(lowered) ? 4 : 2, "literal");
  }
  return tokens;
}

/** Add lower-weight statement words for each behavior a declaration governs. */
// governs: B-d9fd1ddf, B-98fdb2ff
function governedBehaviorTokens(decl, behaviors) {
  const tokens = new Map();
  const byId = new Map((behaviors || []).map((behavior) => [behavior.id, behavior]));
  for (const id of Array.isArray(decl.governs) ? decl.governs : []) {
    const behavior = byId.get(id);
    if (!behavior) continue;
    for (const word of wordsOf(behavior.statement)) tokens.set(word, { weight: 1, kind: "word" });
  }
  return tokens;
}

/** Score one token map with the token-boundary rules anchors propose already uses. */
// governs: B-d9fd1ddf, B-98fdb2ff
function scoreTokensAgainstQuery(tokens, query) {
  const queryLower = String(query || "").toLowerCase();
  const queryWords = new Set(wordsOf(queryLower));
  const shared = [];
  let score = 0;
  for (const [token, { weight, kind }] of tokens) {
    const matches = kind === "word" ? queryWords.has(token) : queryLower.includes(token);
    if (matches) { shared.push(token); score += weight; }
  }
  shared.sort();
  return { score, shared };
}

/**
 * The one ranker used by `anchors propose` and `reuse propose`. It preserves
 * anchors propose's token boundaries and literal weights while also making a
 * declaration's governing behavior statements searchable. Candidates with no
 * overlap never appear; ties are deterministic by declaration path and line.
 */
// governs: B-d9fd1ddf, B-98fdb2ff
export function rankReuseCandidates(query, { declarations = [], behaviors = [], limit = 20, exclude = new Set() } = {}) {
  const candidates = [];
  const excluded = exclude instanceof Set ? exclude : new Set(exclude);
  for (const entry of declarations) {
    const decl = entry.declaration || entry;
    const path = entry.path || "";
    const line = decl.start_line ?? entry.line ?? 0;
    const name = decl.name === null ? "(nameless)" : decl.name;
    const key = `declaration:${path}:${String(line).padStart(9, "0")}:${name}`;
    if (excluded.has(key)) continue;
    const tokens = declarationTokens(decl);
    for (const [token, value] of governedBehaviorTokens(decl, behaviors)) {
      const existing = tokens.get(token);
      if (!existing || existing.weight < value.weight) tokens.set(token, value);
    }
    const { score, shared } = scoreTokensAgainstQuery(tokens, query);
    if (!score) continue;
    const governing = Array.isArray(decl.governs) ? decl.governs : [];
    candidates.push({
      path, line, name, score, shared, governs: governing, _key: key,
    });
  }
  return candidates
    .sort((a, b) => b.score - a.score || a._key.localeCompare(b._key))
    .slice(0, limit)
    .map(({ _key, ...candidate }) => candidate);
}

/**
 * Score `decl` against `behavior`: see the scoring rule documented above
 * `wordsOf`. Returns `{ score, matched }`, `matched` sorted and deduplicated.
 */
// governs: B-d9fd1ddf, B-98fdb2ff
export function scoreDeclarationAgainstBehavior(decl, behavior) {
  const candidate = rankReuseCandidates(behavior.statement, { declarations: [{ declaration: decl }], limit: 1 })[0];
  return candidate ? { score: candidate.score, matched: candidate.shared } : { score: 0, matched: [] };
}

/** Highest score first, then by `tiebreakKey` ascending; zero-score dropped; capped at 5. */
// governs: B-d9fd1ddf, B-98fdb2ff
function topCandidates(candidates, tiebreakKey) {
  return candidates
    .filter((candidate) => candidate.score > 0)
    .sort((a, b) => b.score - a.score
      || (a[tiebreakKey] < b[tiebreakKey] ? -1 : a[tiebreakKey] > b[tiebreakKey] ? 1 : 0))
    .slice(0, 5);
}

/**
 * `gdd anchors propose`'s `unclassified` rows: for every unclassified
 * declaration across a map of path -> split (`unclassifiedDeclarationRows`'s
 * own criterion, walked here directly so each row can carry its ranked
 * candidates), every `behavior` scored against it, capped at 5.
 */
// governs: B-d9fd1ddf, B-98fdb2ff, B-f73707b0
export function proposeForUnclassified(splits, behaviors, isTest = () => false) {
  const rows = [];
  for (const [path, split] of splits) {
    const testFile = isTest(path);
    for (const decl of split.declarations) {
      if (EXEMPT_DECLARATION_KINDS.has(decl.kind)) continue;
      // In a test file only a case is proposed for, and only `verifies:`; a
      // helper carries no annotation, so nothing is proposed for it.
      if (testFile && testDeclarationAnnotated(decl, split.registration_declarations ?? split.declarations)) continue;
      const classified = decl.governs !== null || decl.verifies.length > 0;
      if (!testFile && classified) continue;
      const scored = behaviors.map((behavior) => ({ behavior_id: behavior.id, ...scoreDeclarationAgainstBehavior(decl, behavior) }));
      rows.push({
        path, line: decl.start_line, name: decl.name === null ? "(nameless)" : decl.name,
        annotation: testFile ? "verifies" : "governs",
        candidates: topCandidates(scored, "behavior_id"),
      });
    }
  }
  return rows;
}

/**
 * `gdd anchors propose`'s `unanchored` rows: for each `behavior` missing an
 * anchor in one of its `applies_to` files (`needs: "anchor"` from
 * `behaviorUnanchoredViolations` -- a `needs: "file_grain_reason"` gap names
 * a directory, glob, `.json` or unknown-extension entry, none of which has a
 * declaration to propose, so it is skipped here rather than reported with an
 * always-empty candidate list), every declaration in that file scored
 * against the behavior, capped at 5. A file that is not JS/TS (an S8
 * language) or that fails to split has no declarations either, so it is
 * reported with no candidates rather than skipped, matching S11's output
 * shape.
 */
// governs: B-d9fd1ddf, B-98fdb2ff, B-f73707b0
export function proposeForUnanchored(workspace, behaviors, isTest = () => false) {
  const rows = [];
  for (const behavior of behaviors) {
    for (const violation of behaviorUnanchoredViolations(workspace, behavior)) {
      if (violation.needs !== "anchor") continue;
      // A test file cannot carry `governs:`, so no declaration in it is a
      // candidate: the behavior is anchored there by a `file_grain` entry.
      if (isTest(violation.path)) {
        rows.push({ behavior_id: behavior.id, path: violation.path, candidates: [], needs: "file_grain_reason" });
        continue;
      }
      const extension = extensionOf(violation.path);
      if (!JS_TS_EXTENSIONS.has(extension)) {
        rows.push({ behavior_id: behavior.id, path: violation.path, candidates: [] });
        continue;
      }
      const text = readFileSync(join(workspace, violation.path), "utf8");
      const split = splitDeclarations(text, violation.path);
      if (!split.ok) {
        rows.push({ behavior_id: behavior.id, path: violation.path, candidates: [] });
        continue;
      }
      const scored = split.declarations
        .filter((decl) => !EXEMPT_DECLARATION_KINDS.has(decl.kind))
        .map((decl) => ({
          line: decl.start_line, name: decl.name === null ? "(nameless)" : decl.name,
          ...scoreDeclarationAgainstBehavior(decl, behavior),
        }));
      rows.push({ behavior_id: behavior.id, path: violation.path, candidates: topCandidates(scored, "line") });
    }
  }
  return rows;
}

/** Compare declaration texts as a multiset so equal duplicate cases stay unchanged. */
// governs: B-b8f18de9, B-08bf4e79, B-eb11db28
export function changedDeclarations(beforeSplit, afterSplit) {
  if (!beforeSplit) return afterSplit.declarations; // treat like added_file if base genuinely has none, or does not split
  const beforeByName = new Map(beforeSplit.declarations.filter((decl) => decl.name !== null).map((decl) => [decl.name, decl.text]));
  const changedNamed = afterSplit.declarations
    .filter((decl) => decl.name !== null && !(beforeByName.has(decl.name) && sameDeclarationText(beforeByName.get(decl.name), decl.text)));
  // The nameless pieces come from the one multiset comparison
  // `declarationGrain` narrows by, so the grain decision and the
  // classification demand can never disagree about which piece changed.
  const changedNameless = changedNamelessPieces(beforeSplit, afterSplit).changed.map((piece) => piece.declaration);
  return [...changedNamed, ...changedNameless];
}

/**
 * Every file the repository holds in its working tree: the tracked files plus
 * the untracked ones git does not ignore (`git ls-files --others
 * --exclude-standard`). A splittable file that exists but is not yet added
 * carries real anchors, and "every splittable file" (S10) has to mean it; an
 * ignored file is deliberately outside the repository and stays out. Forward-
 * slashed and repository-relative, like `listTrackedFiles`, deduplicated.
 */
// governs: B-52bf3e6e, B-16404322
export function listRepositoryFiles(workspace) {
  const tracked = listTrackedFiles(workspace, []);
  const untracked = execFileSync("git", ["-C", workspace, "ls-files", "--others", "--exclude-standard", "-z"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 512 * 1024 * 1024,
  }).split("\0").filter(Boolean);
  return [...new Set([...tracked, ...untracked])];
}

/** Every changed path with a JS/TS extension whose working-tree version exists. */
// governs: B-825d86ac, B-b8f18de9
export function changedJsTsPaths(workspace, changed) {
  return changed.filter((path) => JS_TS_EXTENSIONS.has(extname(path).toLowerCase())
    && existsSync(join(workspace, path)));
}

/**
 * The split of every changed JS/TS path's working-tree text, keyed by path,
 * for the paths that actually split. A path that fails to split carries no
 * anchor comments `enforceAnchors` can trust (S5 scopes `anchor_malformed` /
 * `anchor_unknown_behavior` / `anchor_retired_behavior` to "every changed
 * JS/TS file that splits"), so it is simply absent from the returned map.
 */
// governs: B-825d86ac
export function changedJsTsSplits(workspace, changed) {
  const splits = new Map();
  for (const path of changedJsTsPaths(workspace, changed)) {
    const text = readFileSync(join(workspace, path), "utf8");
    const split = splitDeclarations(text, path);
    if (split.ok) splits.set(path, split);
  }
  return splits;
}

/**
 * The goal as the declaration comparisons see it: `base_commit` replaced by
 * the commit `goal close` narrows from (`narrowingBase`, B-18abff70) -- the
 * merge base of HEAD and the integration branch, or `base_commit` itself
 * when that cannot stand for where the goal started. A declaration a merge
 * of the integration branch brought into the goal branch is then not the
 * goal's, so `work done --changed`'s new declarations, `goal close`'s
 * `declaration_unclassified` scope and the brief's classified declarations
 * ask only about what the goal itself changed. A goal with no `base_commit`
 * keeps none.
 */
// governs: B-b6b0b8a2
export function goalFromNarrowingBase(context, goal) {
  return { ...goal, base_commit: narrowingBase(context.workspace, goal).commit };
}

/**
 * The split of `path` at the goal's `base_commit`, or `null` when the base
 * has no such file or its text does not split. The one place the base
 * version is read for a declaration-by-declaration comparison outside
 * `declarationGrain` itself; `declarationsChangedFromBase` (the
 * `declaration_unclassified` scope) and `structuralDebtBlocking` both ride
 * on it rather than each reading the base again.
 */
// governs: B-b8f18de9, B-40801069
export function baseSplitOf(context, tx, path) {
  const before = oldFileAt(context.workspace, tx.goal.base_commit, path);
  if (!before.exists) return null;
  const beforeSplit = splitDeclarations(before.text, path);
  return beforeSplit.ok ? beforeSplit : null;
}

/**
 * The test-file predicate for this workspace: the built-in patterns plus the
 * repository's `.gdd/test-paths.json`. Refuses `test_paths_invalid` when that
 * file exists but cannot be read as `{ schema_version, patterns }`, because
 * which files are tests -- and so which may not carry `governs:` and which
 * are exempt from classification -- is then unknown.
 */
// governs: B-ddb71166
export function testFileMatcher(context) {
  const testPaths = readTestPaths(context.workspace);
  if (testPaths.error) fail("test_paths_invalid", testPaths.error, { path: ".gdd/test-paths.json" });
  return testPathMatcher(testPaths.patterns);
}

/**
 * A test-file predicate from raw `.gdd/test-paths.json` text (or null when
 * absent in the target tree), refusing `test_paths_invalid` if malformed.
 */
// governs: B-ddb71166, B-f43ba032
export function testFileMatcherFromText(rawText) {
  if (rawText === null || rawText === undefined) return testPathMatcher([]);
  const testPaths = parseTestPaths(rawText);
  if (testPaths.error) fail("test_paths_invalid", testPaths.error, { path: ".gdd/test-paths.json" });
  return testPathMatcher(testPaths.patterns);
}
