// Process designer: Rodney Willis
// The architectural invariants of the controller, locked as tests so the
// behaviors that record them (file-grain, over the paths each governs) have
// something that fails before the overlap check ever asks. Per
// .gdd/plans/2026-09-structural-debt-is-caught-not-just-correctness.md S4.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import test from "node:test";

import { repoKind } from "../lib/bundle.mjs";
import { lex, splitDeclarations } from "../lib/declarations.mjs";
import { fileURLToPath } from "node:url";

const processRoot = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "");
const repositoryRoot = resolve(processRoot, "..");
const controller = join(processRoot, "gdd.mjs");
const libDir = join(processRoot, "lib");
const commandsDir = join(processRoot, "commands");

/** Every file under `dir`, recursively, whose name passes `keep`. */
function filesUnder(dir, keep) {
  return entriesUnder(dir, keep, false);
}

/** Every directory under `dir`, recursively, whose name passes `keep`; its contents are still walked. */
function directoriesUnder(dir, keep) {
  return entriesUnder(dir, keep, true);
}

function entriesUnder(dir, keep, directories) {
  const found = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    const isDirectory = statSync(path).isDirectory();
    if (isDirectory === directories && keep(entry)) found.push(path);
    if (isDirectory) found.push(...entriesUnder(path, keep, directories));
  }
  return found.sort();
}

/**
 * Every module under lib/, whatever JavaScript or TypeScript extension it
 * carries and however deep: an invariant over `lib/*.mjs` alone is one a
 * `.js` or `.cjs` file beside them could break without being read.
 */
const MODULE_EXTENSIONS = /\.(m|c)?[jt]sx?$/;
function libModules(rootDir = processRoot) {
  const dir = join(rootDir, "lib");
  const modules = existsSync(dir) ? filesUnder(dir, (name) => MODULE_EXTENSIONS.test(name)) : [];
  if (rootDir === processRoot) assert.ok(modules.length >= 20, `${modules.length} modules under lib/`);
  return modules;
}

function commandModules(rootDir = processRoot) {
  const dir = join(rootDir, "commands");
  return existsSync(dir) ? filesUnder(dir, (name) => MODULE_EXTENSIONS.test(name)) : [];
}

function topLevelCommandModules(rootDir = processRoot) {
  const dir = join(rootDir, "commands");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".mjs"))
    .sort()
    .map((name) => join(dir, name));
}

/**
 * Every module specifier a file names: the splitter's `import` and
 * `reexport` declarations, plus dynamic `import()` and `require()` calls
 * with a literal argument, which the splitter reads as expressions rather
 * than declarations. A CommonJS `.cjs` file has only the latter.
 */
function specifiersOf(path, rootDir = processRoot) {
  const text = readFileSync(path, "utf8");
  const split = splitDeclarations(text, relative(rootDir, path));
  const named = split.ok
    ? split.declarations.filter((decl) => decl.kind === "import" || decl.kind === "reexport").map((decl) => decl.name.replace(/^(import|reexport) /, ""))
    : [...text.matchAll(/^\s*(?:import|export)\b[^;]*?from\s*["'`]([^"'`]+)["'`]/gm)].map((m) => m[1]);
  // Dynamic loads through the lexer, not a regex over raw text: a
  // `require("x")` inside a comment or a string is not a load, and the lexer
  // already knows where every comment and string is.
  const lexed = lex(text);
  const called = [];
  if (lexed.ok) {
    const strings = lexed.strings.map((s) => ({ ...s, kind: "string" }));
    const puncts = lexed.puncts.map((p) => ({ ...p, kind: "punct" }));
    const idents = lexed.idents.map((t) => ({ ...t, kind: "ident" }));
    const stream = [...strings, ...puncts, ...idents].sort((a, b) => a.pos - b.pos);
    for (let i = 0; i + 2 < stream.length; i += 1) {
      const [word, open, arg] = [stream[i], stream[i + 1], stream[i + 2]];
      if (word.kind === "ident" && (word.name === "import" || word.name === "require")
        && open.kind === "punct" && open.char === "(" && arg.kind === "string") called.push(arg.value);
    }
  }
  return [...named, ...called];
}

/** The splitter's own view of a file, asserted to split -- an invariant over a file that does not split is not checkable. */
function splitOf(path) {
  const split = splitDeclarations(readFileSync(path, "utf8"), relative(processRoot, path));
  assert.equal(split.ok, true, `${relative(processRoot, path)} does not split: ${split.reason}`);
  return split;
}

/** The `[start, end)` character span of a declaration, from its 1-based inclusive lines. */
function spanOf(text, decl) {
  const lineStarts = [0];
  for (let i = 0; i < text.length; i += 1) if (text[i] === "\n") lineStarts.push(i + 1);
  return [lineStarts[decl.start_line - 1] ?? 0, lineStarts[decl.end_line] ?? text.length];
}

/** A declaration's text as code lines: block comments and `//` lines removed, blank lines dropped. */
function codeLinesOf(declText) {
  return declText.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\r\n?/g, "\n").split("\n")
    .filter((line) => line.trim() !== "" && !line.trim().startsWith("//"));
}

function lineOf(text, pos) {
  return text.slice(0, pos).split("\n").length;
}

/**
 * Valid unaliased named imports from `commands/_runtime.mjs` for `commands` or
 * `define`, keyed by declaration start/end char spans and count of imported
 * target names (`commands`, `define`).
 */
function runtimeNamedImportSpans(text, decls, filePath, targetName) {
  const runtimePath = resolve(join(processRoot, "commands/_runtime.mjs"));
  const spans = [];
  let count = 0;
  for (const decl of decls) {
    if (decl.kind !== "import") continue;
    const spec = decl.name.slice("import ".length);
    if (!spec.startsWith(".")) continue;
    if (resolve(dirname(filePath), spec) !== runtimePath) continue;
    const parsed = lex(decl.text);
    if (!parsed.ok) continue;
    const stream = [
      ...parsed.idents.map((t) => ({ pos: t.pos, kind: "ident", text: t.name })),
      ...parsed.puncts.map((p) => ({ pos: p.pos, kind: "punct", text: p.char })),
      ...parsed.strings.map((s) => ({ pos: s.pos, kind: "string", text: s.value })),
    ].sort((a, b) => a.pos - b.pos);
    // Recognize only `import { a, b, ... } from "./_runtime.mjs";` with no `as` aliasing.
    const open = stream.findIndex((t) => t.kind === "punct" && t.text === "{");
    const close = stream.findIndex((t) => t.kind === "punct" && t.text === "}");
    if (open !== 1 || close <= open) continue;
    const clause = stream.slice(open + 1, close);
    if (clause.some((t) => t.kind === "ident" && t.text === "as")) continue;
    const matched = clause.filter((t) => t.kind === "ident" && t.text === targetName).length;
    if (matched > 0) {
      spans.push(spanOf(text, decl));
      count += matched;
    }
  }
  return { spans, count };
}

/**
 * Every `commands` identifier in `files` that is not a read. A read is
 * `commands[<key>]` followed by `(` (a call through the registry) or a
 * ternary `?` (main's truthiness probe); the one declaring `const commands = …`,
 * the one write inside the `define` declaration, the read-only
 * `commandNames` listing, and unaliased named imports from `_runtime.mjs` are
 * exempt, and everything else -- a member assignment, an alias, a spread, an
 * argument position -- is a write for this purpose, since any of them can
 * install a handler.
 */
function registryWritesOutsideDefine(entries) {
  // The three exempt declarations are exempt only in their one known shape
  // (allowing an optional `export ` prefix in commands/_runtime.mjs):
  // an initializer that installs a handler, a define body that writes a
  // second key, or a commandNames that does more than list, is not the
  // declaration this exemption was written for.
  const exact = {
    "binding commands": "const commands = Object.create(null);",
    "binding define": "const define = (name, handler) => { commands[name] = handler; };",
    "binding commandNames": "const commandNames = () => Object.keys(commands).sort();",
  };
  const exemptSeen = new Map();
  const writes = [];
  for (const { path, text, lexed, split } of entries) {
    const exempt = [];
    for (const decl of split.declarations) {
      if (!(decl.name in exact)) continue;
      const normalized = codeLinesOf(decl.text).join("\n").replace(/^export\s+/, "");
      assert.equal(normalized, exact[decl.name], `${relative(processRoot, path)}: ${decl.name} is not the one shape the registry scan exempts`);
      exemptSeen.set(decl.name, (exemptSeen.get(decl.name) || 0) + 1);
      exempt.push(spanOf(text, decl));
    }
    const { spans: importExempt } = runtimeNamedImportSpans(text, split.declarations, path, "commands");
    exempt.push(...importExempt);
    const puncts = lexed.puncts;
    for (const ident of lexed.idents.filter((t) => t.name === "commands")) {
      if (exempt.some(([start, end]) => ident.pos >= start && ident.pos < end)) continue;
      let k = puncts.findIndex((p) => p.pos > ident.pos);
      // `{ commands: … }` / `, commands: …` is an object-literal KEY that
      // happens to spell the name; it never touches the binding.
      const before = puncts[k - 1]?.char;
      const isKey = puncts[k]?.char === ":" && puncts[k].pos === ident.pos + "commands".length && (before === "{" || before === ",");
      if (isKey) continue;
      // `x.commands` / `x?.commands` is a PROPERTY of another object -- a
      // contract's command table, say -- that happens to spell the name. The
      // module binding is never reached through a member access, so whatever
      // follows (`[name].flags`, `?.[name]`, an assignment) touches that other
      // object, not the registry. `commands.phantom = …`,
      // `Object.assign(commands, …)` and `const c = commands` all name the
      // binding directly and are still caught below.
      if (before === ".") continue;
      if (k === -1 || puncts[k].char !== "[") { writes.push({ file: relative(processRoot, path), pos: ident.pos, line: lineOf(text, ident.pos) }); continue; }
      let depth = 0;
      for (; k < puncts.length; k += 1) {
        if (puncts[k].char === "[") depth += 1;
        else if (puncts[k].char === "]" && (depth -= 1) === 0) break;
      }
      const after = puncts[k + 1]?.char;
      const afterThat = puncts[k + 2]?.char;
      // A ternary's `?` is followed by an operand, never by another `?` (`??=`)
      // or a `.` (`?.`), both of which reach the registry as a write or a call
      // this scan does not vouch for.
      const isRead = after === "(" || (after === "?" && afterThat !== "?" && afterThat !== ".");
      if (!isRead) writes.push({ file: relative(processRoot, path), pos: ident.pos, line: lineOf(text, ident.pos) });
    }
  }
  for (const name of Object.keys(exact)) {
    assert.equal(exemptSeen.get(name) || 0, 1, `expected exactly one ${name} declaration across gdd.mjs and commands/*.mjs`);
  }
  return writes;
}

const builtins = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));

// verifies: B-fa344808
test("the controller declares no runtime dependency: no package.json anywhere under the process root, and the repository's declares none", (t) => {
  assert.deepEqual(filesUnder(processRoot, (name) => name === "package.json").map((path) => relative(processRoot, path)), [],
    "a package.json anywhere under .gdd-controller is a place a dependency could be declared");
  assert.deepEqual(directoriesUnder(processRoot, (name) => name === "node_modules").map((path) => relative(processRoot, path)), [],
    "a node_modules anywhere under .gdd-controller is an installed dependency");
  // Nothing the controller loads resolves to a package: every specifier
  // in gdd.mjs, under commands/, and under lib/, static or dynamic, is a
  // node: built-in or a relative path.
  for (const path of [controller, ...commandModules(), ...libModules()]) {
    for (const specifier of specifiersOf(path)) {
      assert.ok(builtins.has(specifier) || specifier.startsWith("./") || specifier.startsWith("../"),
        `${relative(processRoot, path)} loads ${specifier}`);
    }
  }
  // In an adopter only the root package.json part is skipped; the rest above still ran.
  checkRootPackage({ skip: (reason) => t.diagnostic(reason) }, repositoryRoot);
});

// The root package.json is the process source's own only in the process
// source; an adopter's root package.json declares the adopter's dependencies,
// which are not GDD's, so there this returns before asserting.
function checkRootPackage(t, root) {
  if (repoKind(root).kind !== "process_source") {
    t.skip("the root package.json is judged only in the process source; this repository has no .gdd-source.json");
    return "skipped";
  }
  const rootPackage = join(root, "package.json");
  if (!existsSync(rootPackage)) return "absent";
  const manifest = JSON.parse(readFileSync(rootPackage, "utf8"));
  for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
    assert.deepEqual(Object.keys(manifest[field] || {}), [], `${field} in the repository's package.json`);
  }
  return "checked";
}

// verifies: B-34b30cc0
test("the root package.json check skips in an adopter whose own package.json declares dependencies", () => {
  const adopter = fixtureDir("gdd-invariants-adopter-");
  writeFileSync(join(adopter, "package.json"), JSON.stringify({ dependencies: { express: "^5.0.0" } }));
  let skipped = null;
  assert.equal(checkRootPackage({ skip: (reason) => { skipped = reason; } }, adopter), "skipped");
  assert.match(skipped, /\.gdd-source\.json/);
  writeFileSync(join(adopter, ".gdd-source.json"), JSON.stringify({ process_source: ".gdd-controller" }));
  assert.throws(() => checkRootPackage({ skip: () => assert.fail("skipped in a process source") }, adopter), /dependencies in the repository's package\.json/);
});

/**
 * The command names `gdd help`'s table advertises, parsed line by line. An
 * entry is an indented line opening with lowercase words; its command is
 * the longest leading run of those words that is a defined name (`goal
 * start`, `models set`, `init`), and every ` | <word>` alternative on the
 * same line is `<group> <word>` under a grouped entry (`goal pause | resume
 * | block`) or a one-word command under a one-word entry (`status | next |
 * audit`) -- never the other shape, since `goal pause | status` must not
 * validate through the one-word `status`. A leading run that names nothing
 * defined is kept verbatim so the caller can report it as a phantom. The
 * table ends at the `Identifiers` heading; the prose after it is not
 * entries, and nothing here reads the help text as a whole.
 */
function helpTable(help, definedSet) {
  const trailer = help.indexOf("\nIdentifiers\n");
  assert.ok(trailer > 0, "help has no Identifiers trailer");
  const advertised = new Set();
  for (const line of help.slice(0, trailer).split("\n")) {
    const m = /^  ([a-z][a-z-]*(?: [a-z][a-z-]*)*)/.exec(line);
    if (!m) continue;
    const words = m[1].split(" ");
    const command = words.length > 1 && definedSet.has(`${words[0]} ${words[1]}`) ? `${words[0]} ${words[1]}`
      : definedSet.has(words[0]) ? words[0] : m[1];
    advertised.add(command);
    const group = command.includes(" ") && definedSet.has(command) ? command.split(" ")[0] : null;
    for (const alt of [...line.matchAll(/ \| ([a-z][a-z-]*(?: [a-z][a-z-]*)?)/g)].map((a) => a[1])) {
      advertised.add(group ? `${group} ${alt}` : alt);
    }
  }
  return advertised;
}

// verifies: B-e998c944
test("every command is a top-level define() call in gdd.mjs or commands/*.mjs whose first argument is a string literal, and gdd help and the defined set agree in both directions", () => {
  const files = [controller, ...topLevelCommandModules()];
  const entries = files.map((path) => {
    const text = readFileSync(path, "utf8");
    const split = splitOf(path);
    const lexed = lex(text);
    assert.equal(lexed.ok, true, `${relative(processRoot, path)} lexes`);
    return { path, text, split, lexed };
  });
  const calls = entries.flatMap((entry) => entry.split.declarations.filter((decl) => decl.kind === "call" && decl.name.startsWith("call define ")));
  const defined = calls.map((decl) => decl.name.slice("call define ".length));
  // The live registry, as the running controller reports it, is exactly the
  // set the splitter's top-level define() calls name. A handler installed
  // any other way is in the registry at run time whether or not a scan of
  // the text can see how it got there, so this is the assertion the source
  // scans below are only a complement to.
  for (const argv of [["help", "--json"], ["help", "--json", "--workspace", tmpdir()]]) {
    const registry = JSON.parse(spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" }).stdout);
    assert.equal(registry.ok, true, argv.join(" "));
    assert.deepEqual(registry.commands, [...defined].sort(), `the live registry (${argv.join(" ")}) and the top-level define() calls differ`);
  }
  // The registry itself is reached only through `define`: every other
  // `commands` identifier across the controller and command modules is a read
  // -- `commands[...]` followed by a call `(` or a truthiness `?` -- or an
  // unaliased import from _runtime.mjs, so nothing installs a handler beside
  // define (`commands.phantom = …`, `Object.assign(commands, …)`, an alias
  // `const c = commands`) without failing here.
  assert.deepEqual(registryWritesOutsideDefine(entries), [], "writes to `commands` outside `define`");
  // Every `define` identifier across the files is the single `define` binding
  // in _runtime.mjs, an unaliased import `{ define }` from _runtime.mjs, or
  // one of those top-level `define("<literal>", ...)` calls: a define() nested
  // inside a function, or one whose first argument is computed, would be a
  // command the splitter cannot name and the brief cannot classify.
  let totalIdentifiers = 0;
  let totalDeclaring = 0;
  let totalImports = 0;
  for (const { path, text, split, lexed } of entries) {
    const identifiers = lexed.idents.filter((t) => t.name === "define").length;
    const declaring = split.declarations.filter((decl) => decl.name === "binding define").length;
    const imported = runtimeNamedImportSpans(text, split.declarations, path, "define").count;
    const fileCalls = split.declarations.filter((decl) => decl.kind === "call" && decl.name.startsWith("call define ")).length;
    assert.equal(fileCalls, identifiers - declaring - imported,
      `${relative(processRoot, path)}: every \`define\` identifier must be the declaring binding, an import from _runtime.mjs, or a top-level command declaration with a literal name`);
    totalIdentifiers += identifiers;
    totalDeclaring += declaring;
    totalImports += imported;
  }
  assert.equal(totalDeclaring, 1, "exactly one top-level `define` declaration across gdd.mjs and commands/*.mjs");
  assert.equal(defined.length, totalIdentifiers - totalDeclaring - totalImports, "every `define` identifier is a top-level command declaration with a literal name");
  assert.ok(defined.length >= 90, `${defined.length} commands defined`);
  assert.equal(new Set(defined).size, defined.length, "no command is defined twice");

  const help = spawnSync(process.execPath, [controller, "help", "--all"], { encoding: "utf8" }).stdout;
  assert.ok(help.includes("Usage: node gdd.mjs <command> [flags]"), help.slice(0, 200));
  const definedSet = new Set(defined);
  const advertised = helpTable(help, definedSet);

  // Forward: every defined command is advertised, except a spelling that
  // exists only to refuse by name -- decided by running it in an empty
  // workspace and reading the refusal code, never by what its text happens
  // to contain: a handler that merely mentions `retired_command` still
  // executes, and an executing command help does not list is a gap.
  const scratch = fixtureDir("gdd-invariants-");
  spawnSync(process.execPath, [controller, "--workspace", scratch, "init"], { encoding: "utf8" });
  const refusesByName = (name) => {
    const result = spawnSync(process.execPath, [controller, "--workspace", scratch, ...name.split(" ")], { encoding: "utf8" });
    // Any output that is not a JSON refusal -- a rendered result, nothing at
    // all, an ordinary refusal for a missing flag -- means the command runs.
    let parsed;
    try { parsed = JSON.parse(result.stdout); } catch { return false; }
    return parsed.ok === false && (parsed.code === "retired_command" || parsed.code === "renamed_command");
  };
  // And the refusal has to be all the handler is: a handler that refuses
  // without flags but runs with one is not "defined only to refuse". Its
  // declaration has to have exactly the token shape of one of the two
  // refusal forms -- `renamedTo(<string>)`, or a body that is one
  // `fail("retired_command", <string>, { replacement, ...(context.command ?
  // { was } : {}) })` -- with every string literal read as one STR token, so
  // no identifier, bracket, string-keyed access, ternary or extra call can
  // ride along under either name.
  const RENAMED_SHAPE = "define ( STR , renamedTo ( STR ) ) ;";
  const RETIRED_SHAPE = "define ( STR , ( context ) => { fail ( STR , STR , { replacement : STR , ... ( context . command ? { was : context . command } : { } ) , } ) ; } ) ;";
  const refusalShaped = (decl) => {
    const body = lex(decl.text);
    if (!body.ok || body.templateText.length || body.regexes.length) return false;
    const stream = [
      ...body.idents.map((t) => ({ pos: t.pos, text: t.name })),
      ...body.puncts.map((p) => ({ pos: p.pos, text: p.char })),
      ...body.strings.map((str) => ({ pos: str.pos, text: "STR" })),
    ].sort((a, b) => a.pos - b.pos).map((t) => t.text).join(" ")
      .replace(/\. \. \./g, "...").replace(/= >/g, "=>");
    return stream === RENAMED_SHAPE || stream === RETIRED_SHAPE;
  };
  const byName = new Map(calls.map((decl) => [decl.name.slice("call define ".length), decl]));
  const live = defined.filter((name) => !(refusesByName(name) && refusalShaped(byName.get(name))));
  assert.ok(live.length < defined.length, "the fixture expects at least one retired or renamed spelling");
  assert.deepEqual(live.filter((name) => !advertised.has(name)), [], "commands defined but absent from gdd help's table");

  // Reverse: everything the table advertises is defined. A phantom entry in
  // help is as much a break as a defined command help forgets.
  assert.deepEqual([...advertised].filter((name) => !definedSet.has(name)), [], "commands gdd help advertises that no define() provides");
});

function checkLibBoundary(rootDir) {
  const libRoot = join(rootDir, "lib");
  for (const path of libModules(rootDir)) {
    const name = relative(rootDir, path);
    for (const specifier of specifiersOf(path, rootDir)) {
      if (builtins.has(specifier)) {
        assert.ok(specifier.startsWith("node:"), `${name} loads ${specifier} without the node: prefix`);
        continue;
      }
      assert.ok(specifier.startsWith("./") || specifier.startsWith("../"), `${name} loads a package: ${specifier}`);
      const target = resolve(dirname(path), specifier);
      assert.ok(target.startsWith(libRoot + sep), `${name} loads ${specifier}, which resolves outside lib/`);
      assert.ok(existsSync(target), `${name} loads ${specifier}, which does not exist`);
    }
  }
}

function checkCommandsDag(rootDir) {
  const libRoot = join(rootDir, "lib");
  const runtimePath = resolve(join(rootDir, "commands/_runtime.mjs"));
  for (const path of commandModules(rootDir)) {
    const name = relative(rootDir, path);
    const isRuntime = resolve(path) === runtimePath;
    for (const specifier of specifiersOf(path, rootDir)) {
      if (builtins.has(specifier)) {
        assert.ok(specifier.startsWith("node:"), `${name} loads ${specifier} without the node: prefix`);
        continue;
      }
      assert.ok(specifier.startsWith("./") || specifier.startsWith("../"), `${name} loads a package: ${specifier}`);
      const target = resolve(dirname(path), specifier);
      const inLib = target.startsWith(libRoot + sep);
      const isAllowedRuntime = !isRuntime && target === runtimePath;
      assert.ok(
        inLib || isAllowedRuntime,
        isRuntime
          ? `${name} loads ${specifier}, which resolves outside lib/`
          : `${name} loads ${specifier}, which is neither inside lib/ nor commands/_runtime.mjs`,
      );
      assert.ok(existsSync(target), `${name} loads ${specifier}, which does not exist`);
    }
  }
}

// verifies: B-ad1270ed
test("nothing under lib/ loads gdd.mjs, statically or dynamically, whatever its extension", () => {
  for (const path of libModules()) {
    for (const specifier of specifiersOf(path)) {
      if (!specifier.startsWith(".")) continue;
      assert.notEqual(resolve(dirname(path), specifier), controller, `${relative(processRoot, path)} loads gdd.mjs`);
    }
  }
});

// verifies: B-8cc01a0e
test("every specifier a module under lib/ loads is a node: built-in or a relative path resolving to a file inside lib/", () => {
  checkLibBoundary(processRoot);
});

// verifies: B-8cc01a0e, B-ad1270ed, B-aad41fb0
test("commands/ obeys a strict downward DAG: commands/*.mjs load only node:, lib/, or ./_runtime.mjs, _runtime.mjs loads only node: or lib/, and violations fail loudly", () => {
  checkCommandsDag(processRoot);

  const makeTree = (prefix, files) => {
    const root = fixtureDir(prefix);
    for (const [rel, content] of Object.entries(files)) {
      const full = join(root, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
    return root;
  };

  const valid = makeTree("gdd-dag-valid-", {
    "gdd.mjs": 'import "./commands/a.mjs";\n',
    "lib/core.mjs": "export const x = 1;\n",
    "commands/_runtime.mjs": 'import { x } from "../lib/core.mjs";\nexport const y = x;\n',
    "commands/a.mjs": 'import { y } from "./_runtime.mjs";\nimport { x } from "../lib/core.mjs";\nexport const z = x + y;\n',
  });
  checkLibBoundary(valid);
  checkCommandsDag(valid);

  const libToCommands = makeTree("gdd-dag-lib-to-cmd-", {
    "gdd.mjs": "//\n",
    "lib/bad.mjs": 'import { y } from "../commands/_runtime.mjs";\n',
    "commands/_runtime.mjs": "export const y = 1;\n",
  });
  assert.throws(() => checkLibBoundary(libToCommands), /resolves outside lib\//);

  const cmdToCmd = makeTree("gdd-dag-cmd-to-cmd-", {
    "gdd.mjs": "//\n",
    "lib/core.mjs": "export const x = 1;\n",
    "commands/_runtime.mjs": "export const y = 1;\n",
    "commands/a.mjs": 'import { z } from "./b.mjs";\n',
    "commands/b.mjs": "export const z = 2;\n",
  });
  assert.throws(() => checkCommandsDag(cmdToCmd), /neither inside lib\/ nor commands\/_runtime\.mjs/);

  const cmdToEntrypoint = makeTree("gdd-dag-cmd-to-gdd-", {
    "gdd.mjs": "export const entry = 1;\n",
    "lib/core.mjs": "export const x = 1;\n",
    "commands/_runtime.mjs": "export const y = 1;\n",
    "commands/a.mjs": 'import { entry } from "../gdd.mjs";\n',
  });
  assert.throws(() => checkCommandsDag(cmdToEntrypoint), /neither inside lib\/ nor commands\/_runtime\.mjs/);

  const runtimeToCmd = makeTree("gdd-dag-rt-to-cmd-", {
    "gdd.mjs": "//\n",
    "lib/core.mjs": "export const x = 1;\n",
    "commands/_runtime.mjs": 'import { z } from "./a.mjs";\n',
    "commands/a.mjs": "export const z = 2;\n",
  });
  assert.throws(() => checkCommandsDag(runtimeToCmd), /resolves outside lib\//);

  const cmdToPkg = makeTree("gdd-dag-cmd-to-pkg-", {
    "gdd.mjs": "//\n",
    "lib/core.mjs": "export const x = 1;\n",
    "commands/_runtime.mjs": "export const y = 1;\n",
    "commands/a.mjs": 'import foo from "some-pkg";\n',
  });
  assert.throws(() => checkCommandsDag(cmdToPkg), /loads a package: some-pkg/);
});

// verifies: B-cded3c78
test("every controller document opens with the designer line, except the command sources the surface generator renders", () => {
  const skipped = join(processRoot, "interfaces", "commands");
  const documents = filesUnder(processRoot, (name) => name.endsWith(".md")).filter((path) => !path.startsWith(skipped + sep));
  assert.ok(documents.length >= 40, `${documents.length} documents`);
  const opener = "<!-- Process designer: Rodney Willis -->";
  const wrong = documents.filter((path) => {
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    // An agent definition opens with YAML front matter the host reads first;
    // the designer line is the first line after it.
    const start = lines[0] === "---" ? lines.indexOf("---", 1) + 1 : 0;
    return lines.slice(start).find((line) => line.trim() !== "") !== opener;
  }).map((path) => relative(processRoot, path));
  assert.deepEqual(wrong, [], "documents that do not open with the designer line");
});
