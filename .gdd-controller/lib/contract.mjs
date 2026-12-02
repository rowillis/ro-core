// Process designer: Rodney Willis
// The machine-readable contract a distribution bundle ships, and the bundle's
// identity. The contract is generated from the controller source -- the
// command registry, the flag readers, the `fail("code"` call sites, the
// schemas, the `paths` table and the `GDD_*` variables read -- so it cannot
// drift from the code without the check in validators/contract.test.mjs
// noticing. Only descriptions come from a hand-written file
// (manifests/integration.json), and that file is itself checked against what
// the source reads.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { TextDecoder } from "node:util";
import { existsSync, fail, fingerprint, lf, parseNodeVersion, paths, posixRelative, readJson, stable } from "./core.mjs";
import { ESCALATION, EVIDENCE_KINDS } from "./transitions.mjs";

// governs: none
export const CONTRACT_PATH = "manifests/contract.json";
/**
 * The last release, relative to the process-source workspace: it sits beside
 * the archive it describes and never ships, because only `gdd package` in
 * the process source reads it.
 */
// governs: none
export const RELEASE_PATH = "dist/release.json";
// governs: none
export const BUNDLE_MANIFEST_PATH = "manifests/bundle.json";
// governs: none
const INTEGRATION_PATH = "manifests/integration.json";

/**
 * The bundle's own identity record is written around the content it
 * describes, so hashing it into that content would make the digest depend on
 * itself.
 */
// governs: B-285de5c0
const DIGEST_EXCLUDED = new Set([`.gdd-controller/${BUNDLE_MANIFEST_PATH}`]);

/**
 * The last release recorded in `workspace`, or the state before any release:
 * version 0.0.0 with no contract, so the first release must be a major.
 */
// governs: B-d4825c54
export function readRelease(workspace) {
  const path = join(workspace, RELEASE_PATH);
  if (!existsSync(path)) return { schema_version: "1.0", version: "0.0.0", source_commit: null, content_digest: null, contract: null };
  return readJson(path);
}

// governs: none
const FLAG_READER = /\b(one|required|bool|many|optionalValue|requirePathFlag|attributesFrom)\(\s*[\w.]+,\s*"([a-z][a-z0-9-]*)"/g;
// governs: none
const FLAG_PRESENCE = /\bflags\.(?:has|get)\(\s*"([a-z][a-z0-9-]*)"/g;
// governs: none
const FAIL_LITERAL = /\b(?:fail|new ControllerError)\(\s*"([a-z][a-z0-9_]*)"/g;
// governs: none
const TOP_LEVEL = /^(?:export\s+)?(?:async\s+)?(?:function\*?\s+(\w+)|(?:const|let|class)\s+(\w+))|^define\(\s*"([^"]+)"/;
// governs: none
const TOP_LEVEL_IMPORT = /^(?:import(?=\s|["'{*])|export\s+(?:\*|\{))/;

/**
 * Split a module into its top-level declarations, comment lines dropped so a
 * `fail("x"` quoted in prose is never read as a call. Each declaration runs
 * from its first line to the line before the next top-level one, and ends
 * before any unindented static import or re-export statement.
 */
// governs: B-6d9a97d6, B-77f56d7e
function topLevelBlocks(text) {
  const blocks = [];
  let current = null;
  for (const line of text.split("\n")) {
    const match = TOP_LEVEL.exec(line);
    if (match) {
      current = { name: match[1] || match[2] || null, command: match[3] || null, lines: [] };
      blocks.push(current);
    } else if (TOP_LEVEL_IMPORT.test(line)) {
      current = null;
      continue;
    }
    const trimmed = line.trim();
    if (!current || trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) continue;
    current.lines.push(line);
  }
  return blocks.map((block) => ({ ...block, body: block.lines.join("\n") }));
}

// governs: none
function matches(pattern, text, group = 1) {
  return [...text.matchAll(pattern)].map((match) => match[group]);
}

// governs: none
const READERS = "one|required|bool|many|optionalValue|requirePathFlag|attributesFrom";
/** The readers themselves take the flag name as a parameter; their literal call sites are read directly. */
// governs: none
const READER_NAMES = new Set(READERS.split("|"));
/** A reader given an identifier or a template for the flag name, not a literal. */
// governs: none
const FLAG_READER_COMPUTED = new RegExp(`\\b(${READERS})\\(\\s*[\\w.]+,\\s*(\\w+|\`[^\`]*\`)\\s*[,)]`, "g");
// governs: none
const FLAG_PRESENCE_COMPUTED = /\bflags\.(?:has|get)\(\s*(\w+|`[^`]*`)\s*\)/g;
/** `if (one(flags, "x") !== true) fail(...)`: any value is refused, so the flag is a boolean. A test that goes on to use the value (`--id`) is not this. */
// governs: none
const PRESENCE_TEST = /\bone\(\s*[\w.]+,\s*"([a-z][a-z0-9-]*)"\s*\)\s*!==\s*true\s*\)\s*fail\(/g;

/** The string literals of an array literal's source text. */
// governs: none
function literals(text) {
  return matches(/"([a-z][a-z0-9_-]*)"/g, text);
}

/** The arguments of each call to `name` in `body`, split at top-level commas. */
// governs: B-6d9a97d6
function callArguments(body, name) {
  const calls = [];
  for (const match of body.matchAll(new RegExp(`\\b${name}\\s*\\(`, "g"))) {
    const args = [];
    let depth = 0;
    let quote = null;
    let current = "";
    for (let index = match.index + match[0].length; index < body.length; index += 1) {
      const char = body[index];
      if (quote) {
        current += char;
        if (char === "\\") { current += body[index + 1] || ""; index += 1; } else if (char === quote) quote = null;
        continue;
      }
      if (char === "\"" || char === "'" || char === "`") { quote = char; current += char; continue; }
      if ("([{".includes(char)) depth += 1;
      if (")]}".includes(char)) {
        if (depth === 0) { args.push(current.trim()); break; }
        depth -= 1;
      }
      if (char === "," && depth === 0) { args.push(current.trim()); current = ""; continue; }
      current += char;
    }
    calls.push(args);
  }
  return calls;
}

/** The parameter names of every arrow or function declared in `body`, by name. */
// governs: B-6d9a97d6
function declaredParameters(body) {
  const declared = new Map();
  const patterns = [
    /\b(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*=>/g,
    /\bfunction\s+(\w+)\s*\(([^)]*)\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of body.matchAll(pattern)) {
      declared.set(match[1], match[2].split(",").map((part) => part.trim().replace(/\s*=.*$/, "")));
    }
  }
  return declared;
}

/**
 * The flag names an identifier stands for inside `body`: the members of an
 * array literal it iterates (`for (const flag of ["a", "b"])`,
 * `["a", "b"].some((flag) => …)`, `LIST.some((flag) => …)` over a
 * `const LIST = [...]` here or at the top
 * level), or the literal each call passes where it is a parameter of a
 * function declared here or of `self` (a top-level function's own
 * parameter, whose callers are resolved at their call sites instead).
 */
// governs: B-6d9a97d6
function bindingsOf(identifier, body, arrays) {
  const values = new Set();
  const listNamed = (name) => arrays.get(name) || literals((new RegExp(`\\bconst\\s+${name}\\s*=\\s*\\[([^\\]]*)\\]`).exec(body) || [])[1] || "");
  for (const match of body.matchAll(new RegExp(`\\bfor\\s*\\(\\s*const\\s+${identifier}\\s+of\\s+(\\[[^\\]]*\\]|\\w+)`, "g"))) {
    for (const value of match[1].startsWith("[") ? literals(match[1]) : listNamed(match[1])) values.add(value);
  }
  for (const match of body.matchAll(new RegExp(`(?:\\b(\\w+)|(\\[[^\\]]*\\]))\\.(?:some|every|map|filter|forEach|flatMap|find)\\(\\s*\\(?\\s*${identifier}\\s*\\)?\\s*=>`, "g"))) {
    for (const value of match[1] ? listNamed(match[1]) : literals(match[2])) values.add(value);
  }
  for (const [name, parameters] of declaredParameters(body)) {
    const position = parameters.indexOf(identifier);
    if (position < 0) continue;
    for (const args of callArguments(body, name)) {
      const literal = /^"([a-z][a-z0-9_-]*)"$/.exec(args[position] || "");
      if (literal) values.add(literal[1]);
    }
  }
  return values;
}

/** Expand a computed flag name — an identifier or a template over one — through its bindings. */
// governs: B-6d9a97d6
function expandFlagName(expression, body, arrays) {
  if (!expression.startsWith("`")) return [...bindingsOf(expression, body, arrays)];
  const template = expression.slice(1, -1);
  const holes = matches(/\$\{(\w+)\}/g, template);
  if (holes.length !== 1) return [];
  return [...bindingsOf(holes[0], body, arrays)].map((value) => template.replace(`\${${holes[0]}}`, value));
}

/** `fail(kind, …)` or `` fail(`no_such_${kind}`, …) ``: a refusal code computed from a name. */
// governs: none
const FAIL_COMPUTED = /\bfail\(\s*(\w+|`[^`]*`)\s*,/g;
/** `fail(plan.refusal.code, …)`: a code carried in a value some constructor built. */
// governs: none
const FAIL_CARRIED = /\bfail\(\s*[\w.]+\.code\s*,/g;

/** The parameter a computed code expression names, and the template it fills. */
// governs: B-6d9a97d6
function codeHole(expression) {
  if (!expression.startsWith("`")) return { name: expression, template: "${}" };
  const holes = matches(/\$\{(\w+)\}/g, expression);
  return holes.length === 1 ? { name: holes[0], template: expression.slice(1, -1).replace(`\${${holes[0]}}`, "${}") } : null;
}

/**
 * Every refusal code a body raises: literal `fail("code"` sites; computed
 * ones expanded through the same bindings flags use (an iterated array, a
 * local helper's literal arguments); codes a local constructor carries
 * (`const stop = (code, …) => ({ refusal: { code } })`, then
 * `fail(x.refusal.code)`, possibly in another function of the same closure)
 * taken from its literal calls; and, where the name
 * is the top-level function's own parameter, `forwards` resolved at each
 * caller. A computed site that resolves to nothing is counted as underivable.
 */
// governs: B-6d9a97d6
function refusalCodes(body, arrays, parameters = []) {
  const codes = new Set(matches(FAIL_LITERAL, body));
  const forwards = [];
  let underivable = 0;
  for (const expression of matches(FAIL_COMPUTED, body)) {
    const hole = codeHole(expression);
    const found = hole ? expandFlagName(expression, body, arrays) : [];
    for (const code of found) codes.add(code);
    const position = hole ? parameters.indexOf(hole.name) : -1;
    if (position >= 0) forwards.push({ position, template: hole.template });
    if (!found.length && position < 0) underivable += 1;
  }
  const constructed = new Set();
  for (const [name, names] of declaredParameters(body)) {
    const position = names.indexOf("code");
    if (position < 0) continue;
    for (const args of callArguments(body, name)) {
      const literal = /^"([a-z][a-z0-9_]*)"$/.exec(args[position] || "");
      if (literal) constructed.add(literal[1]);
    }
  }
  return { codes, forwards, underivable, constructed, carries: matches(FAIL_CARRIED, body, 0).length > 0 };
}

/** Codes a caller raises by passing a literal to a top-level function whose parameter names the code. */
// governs: B-6d9a97d6
function forwardedCodes(body, functions, called) {
  const codes = new Set();
  for (const name of called) {
    const entry = functions.get(name);
    if (!entry.codeForwards?.length) continue;
    for (const args of callArguments(body, name)) {
      for (const { position, template } of entry.codeForwards) {
        const literal = /^"([a-z][a-z0-9_]*)"$/.exec(args[position] || "");
        if (literal) codes.add(template.replace("${}", literal[1]));
      }
    }
  }
  return codes;
}

/**
 * Every flag a body reads, with the readers that read it: literal names,
 * names computed from an array or a local helper's arguments, and, for a
 * top-level function whose own parameter names the flag, `forwards` so each
 * caller's literal argument is read at the call site.
 */
// governs: B-6d9a97d6
function flagReads(body, arrays, parameters = []) {
  const reads = new Map();
  const forwards = [];
  const add = (name, reader) => {
    if (!reads.has(name)) reads.set(name, new Set());
    reads.get(name).add(reader);
  };
  const presenceTested = new Set(matches(PRESENCE_TEST, body));
  for (const match of body.matchAll(FLAG_READER)) add(match[2], match[1] === "one" && presenceTested.has(match[2]) ? "has" : match[1]);
  for (const name of matches(FLAG_PRESENCE, body)) add(name, "has");
  const computed = [
    ...[...body.matchAll(FLAG_READER_COMPUTED)].map((match) => [match[2], match[1]]),
    ...[...body.matchAll(FLAG_PRESENCE_COMPUTED)].map((match) => [match[1], "has"]),
  ];
  for (const [expression, reader] of computed) {
    for (const name of expandFlagName(expression, body, arrays)) add(name, reader);
    const position = parameters.indexOf(expression);
    if (position >= 0) forwards.push({ position, reader });
  }
  return { reads, forwards };
}

/** Reads a caller makes by passing a literal flag name to a top-level function that forwards it. */
// governs: B-6d9a97d6
function forwardedReads(body, functions, called) {
  const reads = new Map();
  for (const name of called) {
    const entry = functions.get(name);
    if (READER_NAMES.has(name) || !entry.forwards.length) continue;
    for (const args of callArguments(body, name)) {
      for (const { position, reader } of entry.forwards) {
        const literal = /^"([a-z][a-z0-9_-]*)"$/.exec(args[position] || "");
        if (!literal) continue;
        if (!reads.has(literal[1])) reads.set(literal[1], new Set());
        reads.get(literal[1]).add(reader);
      }
    }
  }
  return reads;
}

/**
 * The controller's modules as one index: each top-level name with the
 * refusal codes and flag reads in its body and the other indexed names it
 * mentions. A name declared in two modules is the union of both.
 */
// governs: B-6d9a97d6
function indexSources(processRoot) {
  const libRoot = join(processRoot, "lib");
  const commandsRoot = join(processRoot, "commands");
  const commandFiles = existsSync(commandsRoot)
    ? readdirSync(commandsRoot).filter((name) => name.endsWith(".mjs")).sort().map((name) => join(commandsRoot, name))
    : [];
  const files = [
    join(processRoot, "gdd.mjs"),
    ...commandFiles,
    ...readdirSync(libRoot).filter((name) => name.endsWith(".mjs")).sort().map((name) => join(libRoot, name)),
  ];
  const blocks = files.flatMap((file) => topLevelBlocks(readFileSync(file, "utf8")));
  // Top-level array literals, so `LIST.some((flag) => …)` in any block expands.
  const arrays = new Map();
  for (const block of blocks) {
    const list = /^(?:export\s+)?const\s+(\w+)\s*=\s*\[([^\]]*)\]/.exec(block.body);
    if (list) arrays.set(list[1], literals(list[2]));
  }
  const functions = new Map();
  const commands = [];
  let underivable = 0;
  for (const block of blocks) {
    const own = /^(?:export\s+)?(?:async\s+)?(?:function\*?\s+\w+\s*|const\s+\w+\s*=\s*(?:async\s*)?)\(([^)]*)\)/.exec(block.body);
    const parameters = own ? own[1].split(",").map((part) => part.trim().replace(/\s*=.*$/, "")) : [];
    const { reads, forwards } = flagReads(block.body, arrays, block.command ? [] : parameters);
    const raised = refusalCodes(block.body, arrays, block.command ? [] : parameters);
    underivable += raised.underivable;
    const { codes } = raised;
    const entry = { body: block.body, codes, reads, forwards, codeForwards: raised.forwards, constructed: raised.constructed, carries: raised.carries };
    if (block.command) commands.push({ name: block.command, ...entry });
    else if (block.name) {
      const existing = functions.get(block.name);
      functions.set(block.name, existing
        ? {
          body: `${existing.body}\n${entry.body}`, codes: new Set([...existing.codes, ...codes]),
          reads: mergeReads(existing.reads, reads), forwards: [...existing.forwards, ...forwards],
          codeForwards: [...existing.codeForwards, ...raised.forwards],
          constructed: new Set([...existing.constructed, ...raised.constructed]), carries: existing.carries || raised.carries,
        }
        : entry);
    }
  }
  // Command handlers are reachable too: one command may run another through
  // `commands["goal start"](context)`.
  const commandKey = (name) => `command:${name}`;
  for (const command of commands) functions.set(commandKey(command.name), command);
  // A name is reached when it is called or passed as an argument (a callback,
  // `define("x", renamedTo("y"))`), unless the body declares a local of the
  // same name, which shadows it.
  const mentions = (body) => {
    const locals = new Set(matches(/\b(?:const|let|var)\s+(\w+)/g, body));
    const used = [...matches(/\b(\w+)\s*\(/g, body), ...matches(/[(,]\s*(\w+)\s*(?=[,)])/g, body)];
    const delegated = matches(/\bcommands\[\s*"([^"]+)"\s*\]/g, body).map(commandKey);
    return new Set([...used.filter((name) => functions.has(name) && !name.startsWith("command:") && !locals.has(name)), ...delegated.filter((key) => functions.has(key))]);
  };
  // A command run with a flags Map built here from literals, not from the
  // caller's flags, reads only those: its refusals reach the caller, its
  // flag reads do not. A run whose flags may carry the caller's stays a call.
  const replacesFlags = (body, name) => {
    const fresh = (text) => /^new Map\(\s*\[/.test(text) && !/\bcontext\.flags\b/.test(text);
    const declared = [...body.matchAll(/\b(?:const|let)\s+flags\s*=\s*/g)]
      .map((match) => body.slice(match.index + match[0].length, body.indexOf(";", match.index)));
    const callee = `commands\\[\\s*"${name}"\\s*\\]`;
    const sites = callArguments(body, callee).map((args) => args[0] || "");
    return sites.length > 0 && sites.every((arg) => {
      const inline = /\bflags\s*:\s*/.exec(arg);
      if (inline) return fresh(arg.slice(inline.index + inline[0].length));
      return /[{,]\s*flags\s*[,}]/.test(arg) && declared.length > 0 && declared.every(fresh);
    });
  };
  for (const entry of [...functions.values()]) {
    entry.calls = mentions(entry.body);
    entry.replaced = new Set([...entry.calls].filter((key) => key.startsWith("command:") && replacesFlags(entry.body, key.slice("command:".length))));
    for (const key of entry.replaced) entry.calls.delete(key);
    entry.reads = mergeReads(entry.reads, forwardedReads(entry.body, functions, entry.calls));
    entry.codes = new Set([...entry.codes, ...forwardedCodes(entry.body, functions, entry.calls)]);
  }
  return { functions, commands, underivable };
}

// governs: none
function mergeReads(a, b) {
  const merged = new Map([...a].map(([name, readers]) => [name, new Set(readers)]));
  for (const [name, readers] of b) {
    if (!merged.has(name)) merged.set(name, new Set());
    for (const reader of readers) merged.get(name).add(reader);
  }
  return merged;
}

/**
 * Codes and flag reads of an entry plus everything it reaches by name; a
 * command run with its own flags Map, and all it reaches, adds codes only.
 */
// governs: B-6d9a97d6
function closure(entry, functions) {
  const seen = new Set();
  const stack = [...entry.calls];
  const codesOnly = [...(entry.replaced || [])];
  let codes = new Set(entry.codes);
  let reads = entry.reads;
  let constructed = new Set(entry.constructed);
  let carries = entry.carries;
  const reach = (callee) => {
    codes = new Set([...codes, ...callee.codes]);
    constructed = new Set([...constructed, ...callee.constructed]);
    carries ||= callee.carries;
  };
  while (stack.length) {
    const name = stack.pop();
    if (seen.has(name)) continue;
    seen.add(name);
    const callee = functions.get(name);
    reach(callee);
    reads = mergeReads(reads, callee.reads);
    stack.push(...callee.calls);
    codesOnly.push(...callee.replaced);
  }
  while (codesOnly.length) {
    const name = codesOnly.pop();
    if (seen.has(name)) continue;
    seen.add(name);
    const callee = functions.get(name);
    reach(callee);
    codesOnly.push(...callee.calls, ...callee.replaced);
  }
  // A refusal built by a constructor is raised where its `.code` is failed on.
  if (carries) codes = new Set([...codes, ...constructed]);
  return { codes, reads };
}

/** The literal set `parseArgs` never lets consume a value. */
// governs: B-6d9a97d6
function booleanFlags(processRoot) {
  const source = readFileSync(join(processRoot, "gdd.mjs"), "utf8");
  const declared = /const BOOLEAN_FLAGS = new Set\(\[([^\]]*)\]\)/.exec(source);
  if (!declared) fail("contract_underivable", "gdd.mjs no longer declares BOOLEAN_FLAGS; the contract generator cannot tell boolean flags apart");
  return new Set(matches(/"([^"]+)"/g, declared[1]));
}

/** repeatable when any reader collects every value, boolean when it is read as presence, else single. */
// governs: B-6d9a97d6
function flagKinds(reads, booleans, global = {}) {
  const flags = {};
  for (const name of [...reads.keys()].sort()) {
    const readers = reads.get(name);
    const kind = readers.has("many") || readers.has("attributesFrom") ? "repeatable"
      : booleans.has(name) || readers.has("bool") || (readers.size === 1 && readers.has("has")) ? "boolean"
        : "single";
    // A global flag is listed once; a command lists it again only when it
    // reads it differently (survey takes --workspace repeatedly).
    if (global[name]?.kind !== kind) flags[name] = { kind };
  }
  return flags;
}

// governs: none
function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Every `GDD_*` variable the controller's JavaScript or shipped scripts read or set for a child. */
// governs: B-6d9a97d6, B-e5cfcea3
function environmentReads(processRoot) {
  const found = new Map();
  const note = (name, file) => {
    if (!found.has(name)) found.set(name, new Set());
    found.get(name).add(file);
  };
  const scan = (dir, suffix, patterns) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir).filter((entry) => entry.endsWith(suffix)).sort()) {
      const file = join(dir, name);
      const text = readFileSync(file, "utf8");
      const constants = new Map([...text.matchAll(/const (\w+) = "(GDD_[A-Z0-9_]+)"/g)].map((match) => [match[1], match[2]]));
      for (const pattern of patterns) {
        for (const match of text.matchAll(pattern)) {
          const value = constants.get(match[1]) || match[1];
          if (/^GDD_[A-Z0-9_]+$/.test(value)) note(value, posixRelative(processRoot, file));
        }
      }
    }
  };
  const js = [/process\.env\.(\w+)/g, /process\.env\[\s*(\w+)\s*\]/g, /\b(GDD_[A-Z0-9_]+)\s*:/g];
  scan(processRoot, ".mjs", js);
  scan(join(processRoot, "commands"), ".mjs", js);
  scan(join(processRoot, "lib"), ".mjs", js);
  scan(join(processRoot, "scripts"), ".sh", [/\$\{?(GDD_[A-Z0-9_]+)/g]);
  return found;
}

/** Each `paths` entry rendered as a workspace-relative pattern. */
// governs: B-6d9a97d6
function pathPatterns() {
  const patterns = {};
  for (const [key, build] of Object.entries(paths)) {
    patterns[key] = relative(".", build(".", "<id>")).replaceAll("\\", "/");
  }
  return patterns;
}

// governs: B-6d9a97d6, B-e5cfcea3, B-1aec79ea
function readNormalizedSchema(filePath, name) {
  let rawText;
  let parsed;
  try {
    rawText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(filePath));
    parsed = JSON.parse(rawText);
  } catch (error) {
    fail("unreadable_state", `unreadable schema schemas/${name}: ${error.message}`, { path: `schemas/${name}` });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    fail("unreadable_state", `unreadable schema schemas/${name}: expected JSON object`, { path: `schemas/${name}` });
  }
  const normalized = lf(rawText);
  return { id: parsed.$id || null, path: `schemas/${name}`, sha256: sha256(Buffer.from(normalized, "utf8")) };
}

/**
 * The contract, generated from the process tree at `processRoot`.
 * `integration.json` supplies descriptions and the record-to-schema map; it
 * must describe exactly what the source reads, or this refuses
 * `contract_undocumented` naming the gap.
 */
// governs: B-6d9a97d6, B-8f81fbd0, B-e5cfcea3, B-1aec79ea
export function generateContract(processRoot) {
  const notes = readJson(join(processRoot, INTEGRATION_PATH));
  const { functions, commands, underivable } = indexSources(processRoot);
  const booleans = booleanFlags(processRoot);
  const main = functions.get("main");
  if (!main) fail("contract_underivable", "gdd.mjs no longer declares main(); global flags cannot be derived");
  const global = closure(main, functions);
  const globalFlags = flagKinds(global.reads, booleans);

  const commandContract = {};
  for (const command of [...commands].sort((a, b) => a.name.localeCompare(b.name))) {
    const reach = closure(command, functions);
    commandContract[command.name] = {
      flags: flagKinds(reach.reads, booleans, globalFlags),
      refusal_codes: [...reach.codes].sort(),
    };
  }

  const schemaRoot = join(processRoot, "schemas");
  const schemas = {};
  for (const name of readdirSync(schemaRoot).filter((entry) => entry.endsWith(".schema.json")).sort()) {
    schemas[name] = readNormalizedSchema(join(schemaRoot, name), name);
  }

  const patterns = pathPatterns();
  const gaps = [];
  const files = {};
  for (const [key, pattern] of Object.entries(patterns)) {
    const note = notes.paths?.[key];
    if (!note) { gaps.push(`paths.${key}`); continue; }
    if (note.schema && !schemas[note.schema]) gaps.push(`paths.${key}.schema ${note.schema} is not a shipped schema`);
    files[key] = { path: pattern, description: note.description, ...(note.schema ? { schema: note.schema } : {}) };
  }
  for (const key of Object.keys(notes.paths || {})) if (!patterns[key]) gaps.push(`paths.${key} (described but not in paths)`);

  const environment = {};
  const reads = environmentReads(processRoot);
  for (const name of [...reads.keys()].sort()) {
    const note = notes.environment?.[name];
    if (!note) { gaps.push(`environment.${name}`); continue; }
    environment[name] = { read_by: [...reads.get(name)].sort(), description: note.description };
  }
  for (const name of Object.keys(notes.environment || {})) if (!reads.has(name)) gaps.push(`environment.${name} (described but read nowhere)`);
  if (gaps.length) {
    fail("contract_undocumented", `manifests/integration.json does not match the source: ${gaps.join("; ")}`, { gaps });
  }

  return {
    schema_version: "1.0",
    name: "gdd",
    commands: commandContract,
    global_flags: globalFlags,
    global_refusal_codes: [...global.codes].sort(),
    underivable_refusal_sites: underivable,
    output: notes.output,
    schemas,
    artifacts: {
      evidence_kinds: [...EVIDENCE_KINDS],
      files,
      produced: notes.artifacts,
    },
    escalation: { act_alone: [...ESCALATION.act_alone], independent_assessment: [...ESCALATION.independent_assessment], person: [...ESCALATION.person] },
    environment,
    integration_points: notes.integration_points,
  };
}

/**
 * Closed set of contract paths whose values may change without changing what a
 * consumer can rely on: top-level `underivable_refusal_sites`,
 * `environment.<VAR>.read_by`, and prose `description` metadata. Unrecognized
 * keys and non-ignored locations (such as CLI `--description` flags) return false.
 */
// governs: B-d4825c54
function isDiffIgnored(segments, key) {
  switch (key) {
    case "underivable_refusal_sites":
      return segments.length === 0;
    case "read_by":
      return segments.length === 2 && segments[0] === "environment";
    case "description":
      return (segments.length === 2 && (segments[0] === "environment" || segments[0] === "integration_points" || segments[0] === "commands"))
        || (segments.length === 3 && segments[0] === "artifacts" && (segments[1] === "files" || segments[1] === "produced"));
    default:
      return false;
  }
}

/** Leaf path -> JSON value; an array of strings is a set, one leaf per member. */
// governs: B-d4825c54
function flatten(value, prefix = "", out = new Map(), segments = []) {
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    for (const item of value) out.set(`${prefix}[${item}]`, true);
    out.set(prefix, "[]");
  } else if (value && typeof value === "object" && !Array.isArray(value)) {
    const keys = Object.keys(value).filter((key) => !isDiffIgnored(segments, key));
    out.set(prefix, "{}");
    for (const key of keys) flatten(value[key], prefix ? `${prefix}.${key}` : key, out, [...segments, key]);
  } else {
    out.set(prefix, stable(value));
  }
  return out;
}

/** What changed between two contracts, by leaf path. */
// governs: B-d4825c54
export function diffContracts(previous, next) {
  const before = flatten(previous || {});
  const after = flatten(next);
  const added = [...after.keys()].filter((key) => !before.has(key)).sort();
  const removed = [...before.keys()].filter((key) => !after.has(key)).sort();
  const changed = [...after.keys()].filter((key) => before.has(key) && before.get(key) !== after.get(key)).sort();
  return { added, removed, changed };
}

// governs: none
const BUMP_RANK = { none: 0, patch: 1, minor: 2, major: 3 };

/**
 * The smallest bump the change requires: anything removed or changed breaks a
 * consumer (major), additions do not (minor), different content with an
 * unchanged contract is a patch, identical content needs none. A first
 * release, with no contract to compare against, is a major.
 */
// governs: B-d4825c54
export function requiredBump(release, contract, digest) {
  if (!release.contract) return "major";
  const diff = diffContracts(release.contract, contract);
  if (diff.removed.length || diff.changed.length) return "major";
  if (diff.added.length) return "minor";
  return digest === release.content_digest ? "none" : "patch";
}

// governs: B-d4825c54
export function assertSemver(version, flag = "--version") {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(String(version))) {
    fail("invalid_value", `${flag} must be a semantic version MAJOR.MINOR.PATCH: ${version}`, { flag, value: version });
  }
  return String(version);
}

/** The bump from one version to the next, or `regressed` when it goes backwards. */
// governs: B-d4825c54
export function bumpBetween(from, to) {
  const [a, b] = [parseNodeVersion(from), parseNodeVersion(to)];
  for (const [index, level] of ["major", "minor", "patch"].entries()) {
    if (b[index] > a[index]) return level;
    if (b[index] < a[index]) return "regressed";
  }
  return "none";
}

/**
 * Refuses a version that goes backwards or under-states the change; returns
 * the diff and the required bump for the manifest.
 */
// governs: B-d4825c54
export function checkReleaseVersion(release, contract, digest, version) {
  assertSemver(version);
  const required = requiredBump(release, contract, digest);
  const given = bumpBetween(release.version, version);
  const diff = diffContracts(release.contract, contract);
  const details = { previous_version: release.version, version, required_bump: required, given_bump: given, diff };
  if (given === "regressed") {
    fail("version_regressed", `version ${version} is below the last release ${release.version}`, details);
  }
  if (BUMP_RANK[given] < BUMP_RANK[required]) {
    fail("version_understated", `the change since ${release.version} requires a ${required} bump; ${version} is a ${given === "none" ? "rebuild at the same version" : `${given} bump`}`, details);
  }
  return { required_bump: required, diff };
}

/** SHA-256 over the sorted `<path>\0<sha256>\n` lines of a bundle, less its build records. */
// governs: B-285de5c0
export function contentDigest(files) {
  const lines = Object.keys(files)
    .filter((path) => !DIGEST_EXCLUDED.has(path))
    .sort()
    .map((path) => {
      const bytes = files[path];
      return `${path}\0${sha256(Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes), "utf8"))}\n`;
    });
  return sha256(lines.join(""));
}

// governs: none
export function contractDigest(contract) {
  return fingerprint(contract);
}

/** The contract checked in beside the code, or null when it is missing. */
// governs: B-6d9a97d6
export function readCheckedContract(processRoot) {
  const path = join(processRoot, CONTRACT_PATH);
  return existsSync(path) ? readJson(path) : null;
}

// governs: B-6d9a97d6
export function contractIsCurrent(checked, generated) {
  return checked !== null && stable(checked) === stable(generated);
}
