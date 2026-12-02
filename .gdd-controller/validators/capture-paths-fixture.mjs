// Process designer: Rodney Willis
//
// `behavior capture` refuses an --applies-to entry the current tree does not
// hold. Fixtures written before that rule use paths as labels for code that
// never existed. `installCapturePlaceholders`, which fixture-temp.mjs's
// `fixtureDir` calls before handing out a workspace, wraps this process's
// child_process launchers: a controller `behavior capture` gets an empty
// placeholder at each missing literal --applies-to path (and one file a glob
// that matches nothing does match) for that one command, removed as soon as
// it exits -- so every other command, and every git command a test runs
// itself, sees the tree the fixture built, with the path still missing. A
// placeholder written to in between is not a placeholder any more and stays.
// `<path>:<name>` entries are left for the test to satisfy. A workspace whose
// `.git` holds an empty `gdd-exact-capture-paths` file gets nothing: a test of
// the refusal itself writes one.
//
// Nothing runs when this module loads; the wrapping happens inside the first
// call, so the test files that load it stay readable to the targeted-selection
// analyzer. syncBuiltinESMExports carries the wrappers into every module's
// named imports of node:child_process, as fixture-temp.mjs does for mkdtemp.
// governs: none
import "./fixture-temp.mjs";
// governs: none
import childProcess from "node:child_process";
// governs: none
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
// governs: none
import { syncBuiltinESMExports } from "node:module";
// governs: none
import { dirname, extname, join, resolve, sep } from "node:path";

/**
 * Whether glob `pattern` matches repository-relative `path`: `**` any run of
 * segments, `*` and `?` within one, and a match also covers what lies under it.
 */
// governs: none
function globMatches(pattern, path) {
  let expression = "";
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index];
    if (character === "*" && pattern[index + 1] === "*") {
      expression += ".*";
      index++;
    } else if (character === "*") expression += "[^/]*";
    else if (character === "?") expression += "[^/]";
    else expression += /[.+^${}()|[\]\\]/.test(character) ? `\\${character}` : character;
  }
  return new RegExp(`^${expression}(/.*)?$`).test(path);
}

/** The --applies-to values in one argv, in the spaced or the `=` form. */
// governs: none
function appliesToValues(args) {
  const values = [];
  for (let index = 0; index < args.length; index++) {
    const arg = String(args[index]);
    if (arg === "--applies-to" && index + 1 < args.length) values.push(String(args[++index]));
    else if (arg.startsWith("--applies-to=")) values.push(arg.slice("--applies-to=".length));
  }
  return values;
}

/**
 * The placeholders one launch needs, created: `{ files, directories }`, or
 * null when it is not a controller `behavior capture` or needs none.
 */
// governs: none
function createPlaceholders(args, options) {
  if (!Array.isArray(args)) return null;
  const list = args.map(String);
  if (!list.some((arg) => /(^|[\\/])gdd\.mjs$/.test(arg))) return null;
  const at = list.findIndex((arg, index) => arg === "behavior" && list[index + 1] === "capture");
  if (at < 0 || list.includes("--help")) return null;
  const flag = list.indexOf("--workspace");
  const root = resolve(flag >= 0 ? list[flag + 1] : String(options?.cwd ?? process.cwd()));
  if (existsSync(join(root, ".git", "gdd-exact-capture-paths"))) return null;
  const created = { files: [], directories: [] };
  let present = null;
  for (const value of appliesToValues(list.slice(at + 2))) {
    if (!value || value.includes(":")) continue;
    let target = value;
    if (/[*?]/.test(value)) {
      // A glob that matches nothing gets one file it does match: each `**`
      // segment, `*` and `?` stands for `x`.
      present ??= existsSync(root) ? readdirSync(root, { recursive: true }).map((path) => String(path).split(sep).join("/")) : [];
      if (present.some((path) => globMatches(value, path))) continue;
      target = value.split("/").map((segment) => (segment === "**" ? "x" : segment.replace(/[*?]/g, "x"))).join("/");
      if (!globMatches(value, target)) continue;
    }
    const absolute = resolve(root, target);
    if (!absolute.startsWith(`${root}${sep}`) || existsSync(absolute)) continue;
    const file = extname(target) || target !== value ? absolute : join(absolute, ".gitkeep");
    for (let directory = dirname(file); directory !== root && !existsSync(directory); directory = dirname(directory)) {
      created.directories.push(directory);
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "");
    created.files.push(file);
  }
  return created.files.length ? created : null;
}

/** Remove what `createPlaceholders` made, unless it has been written to since. */
// governs: none
function removePlaceholders(created) {
  if (!created) return;
  for (const file of created.files) {
    if (existsSync(file) && readFileSync(file).length === 0) rmSync(file);
  }
  // Deepest first, so a directory emptied by removing its child goes too.
  for (const directory of [...created.directories].sort((a, b) => b.length - a.length)) {
    if (existsSync(directory) && readdirSync(directory).length === 0) rmdirSync(directory);
  }
}

// governs: none
function aroundSync(original) {
  return function withCapturePlaceholders(command, args, options) {
    const created = createPlaceholders(args, options);
    try {
      return original.apply(this, arguments);
    } finally {
      removePlaceholders(created);
    }
  };
}

// governs: none
function aroundAsync(original) {
  return function withCapturePlaceholders(command, args, options) {
    const created = createPlaceholders(args, options);
    const child = original.apply(this, arguments);
    if (created) child.once("close", () => removePlaceholders(created));
    return child;
  };
}

// governs: none
let installed = false;

/** Wrap this process's child_process launchers, once; later calls do nothing. */
// governs: none
export function installCapturePlaceholders() {
  if (installed) return;
  installed = true;
  childProcess.spawnSync = aroundSync(childProcess.spawnSync);
  childProcess.execFileSync = aroundSync(childProcess.execFileSync);
  childProcess.spawn = aroundAsync(childProcess.spawn);
  childProcess.execFile = aroundAsync(childProcess.execFile);
  syncBuiltinESMExports();
}
