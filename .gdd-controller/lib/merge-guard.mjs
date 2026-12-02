// Process designer: Rodney Willis
// The installed controller checks itself before any command runs. A branch on
// another GDD version merged line by line can leave a controller from two
// versions, or one that does not load at all (B-0d0d972a). This module names
// that damage instead of a parser error. It imports node: builtins only, so it
// still loads when the rest of the controller does not: lib/load-guard.mjs,
// which the root shortcut preloads, reads it, and the controller calls it
// again before dispatch.
// governs: none
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** Where the two versions the guard compares are read from. */
// governs: B-0d0d972a
export const STAMP_PATH = ".gdd/context.json";
// governs: B-0d0d972a
export const IDENTITY_PATH = ".gdd-controller/manifests/bundle.json";

// governs: none
const VERSION = /^\d+\.\d+\.\d+$/;

// governs: none
function posix(path) {
  return path.split(sep).join("/");
}

// governs: none
function readIfPresent(path) {
  try {
    return readFileSync(path);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  }
}

/**
 * The 1-based line of the first merge conflict marker in `text`, or null. A
 * marker is `<<<<<<< ` or `>>>>>>> ` at the start of a line, or a line that
 * is `=======` alone or followed by a space; the same characters anywhere
 * else in a line are not one.
 */
// governs: B-0d0d972a
export function conflictMarkerLine(text) {
  const lines = String(text).split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].replace(/\r$/, "");
    if (line.startsWith("<<<<<<< ") || line.startsWith(">>>>>>> ") || line === "=======" || line.startsWith("======= ")) return index + 1;
  }
  return null;
}

/**
 * Whether `processRoot` is the controller installed in `workspace`. Only that
 * controller is compared with the workspace's install stamp: one run against
 * another workspace (a test, a sibling checkout) was not installed there.
 */
// governs: B-0d0d972a
export function isInstalledController(processRoot, workspace) {
  try {
    return realpathSync(processRoot) === realpathSync(join(workspace, ".gdd-controller"));
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
    throw error;
  }
}

/**
 * The version `install` stamped in `.gdd/context.json`, or null. A context
 * that is absent, unreadable, or stamps no `<major>.<minor>.<patch>` names
 * none: installs older than the stamp wrote none, and a reader that cannot
 * parse the context refuses on its own.
 */
// governs: B-0d0d972a
function installedVersion(workspace) {
  const bytes = readIfPresent(join(workspace, STAMP_PATH));
  if (!bytes) return null;
  try {
    const version = JSON.parse(bytes.toString("utf8"))?.installed_version;
    return typeof version === "string" && VERSION.test(version) ? version : null;
  } catch {
    return null;
  }
}

/**
 * The version the installed controller's identity names: `{ version }`, with
 * `marker_line` when the identity holds a conflict marker, or null when there
 * is no identity or it names no `<major>.<minor>.<patch>`.
 */
// governs: B-0d0d972a
function controllerIdentity(processRoot) {
  const bytes = readIfPresent(join(processRoot, "manifests/bundle.json"));
  if (!bytes) return null;
  const text = bytes.toString("utf8");
  const markerLine = conflictMarkerLine(text);
  if (markerLine) return { version: null, marker_line: markerLine };
  try {
    const version = JSON.parse(text)?.version;
    return typeof version === "string" && VERSION.test(version) ? { version } : null;
  } catch {
    return null;
  }
}

/**
 * Every file under the controller, sorted, except the test suite, which no
 * command loads and whose fixtures may spell markers. `rel` names it as the
 * bundle does, under `.gdd-controller/` however the workspace path was
 * spelled (a symlinked temporary directory, say).
 */
// governs: none
function controllerFiles(processRoot) {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (path !== join(processRoot, "validators")) walk(path);
      } else if (entry.isFile()) files.push(path);
    }
  };
  walk(processRoot);
  return files.sort().map((path) => ({ path, rel: `.gdd-controller/${posix(relative(processRoot, path))}` }));
}

/**
 * Files `controller_files` neither records nor checks: the identity itself,
 * which is written around the digests, and the test suite, which no command
 * loads. A file an operating system leaves beside others is not the bundle's.
 */
// governs: B-0d0d972a
function unrecorded(rel) {
  const base = rel.slice(rel.lastIndexOf("/") + 1);
  return rel === IDENTITY_PATH || rel.startsWith(".gdd-controller/validators/") || base === ".DS_Store" || base === "Thumbs.db";
}

/** SHA-256 of a controller file with CRLF read as LF, so a checkout's line endings are not damage. */
// governs: B-0d0d972a
function fileDigest(bytes) {
  return createHash("sha256").update(Buffer.from(bytes).toString("latin1").replace(/\r\n/g, "\n"), "latin1").digest("hex");
}

/**
 * The `controller_files` record `gdd package` writes into the identity: each
 * bundle file under `.gdd-controller/`, by workspace-relative path, with its
 * digest. A merge driver runs only for a file both sides changed, so a merge
 * across versions keeps this side's identity while files only the other side
 * changed, added or deleted arrive from it; comparing every file with this
 * record is what finds that mix.
 */
// governs: B-0d0d972a
export function controllerFileDigests(files) {
  const digests = {};
  for (const rel of Object.keys(files).sort()) {
    if (rel.startsWith(".gdd-controller/") && !unrecorded(rel)) digests[rel] = fileDigest(files[rel]);
  }
  return digests;
}

/**
 * The `controller_files` record the installed identity holds, or null when
 * there is no identity, it does not parse, or it records none.
 */
// governs: B-0d0d972a
function recordedControllerFiles(processRoot) {
  const bytes = readIfPresent(join(processRoot, "manifests/bundle.json"));
  if (!bytes) return null;
  let recorded;
  try {
    recorded = JSON.parse(bytes.toString("utf8"))?.controller_files;
  } catch {
    return null;
  }
  return recorded && typeof recorded === "object" && !Array.isArray(recorded) ? recorded : null;
}

/**
 * Whether the installed identity records its controller files, so that
 * `mixedControllerFiles` finding none out of place proves the controller
 * whole. The install stamp is per checkout and untracked, so a pull or a
 * branch switch brings a whole controller on another version than the stamp;
 * a version skew is damage only for an identity that cannot vouch for its files.
 */
// governs: B-0d0d972a
export function identityVouchesForFiles(processRoot) {
  return recordedControllerFiles(processRoot) !== null;
}

/**
 * The controller files that are not the ones its identity records:
 * `{ changed, missing, added }`, each sorted, or null when they all are or
 * the identity records none (a bundle packaged before it did, or one whose
 * identity does not parse, which `versionSkew` judges).
 */
// governs: B-0d0d972a
export function mixedControllerFiles(processRoot, workspace) {
  const recorded = recordedControllerFiles(processRoot);
  if (!recorded) return null;
  const changed = [];
  const added = [];
  const present = new Set();
  for (const { path, rel } of controllerFiles(processRoot)) {
    if (unrecorded(rel)) continue;
    present.add(rel);
    if (!Object.hasOwn(recorded, rel)) added.push(rel);
    else if (recorded[rel] !== fileDigest(readFileSync(path))) changed.push(rel);
  }
  const missing = Object.keys(recorded).filter((rel) => !present.has(rel)).sort();
  return changed.length || missing.length || added.length ? { changed, missing, added } : null;
}

/** Each controller file holding a conflict marker, with the marker's line. */
// governs: B-0d0d972a
export function conflictedControllerFiles(processRoot, workspace) {
  const found = [];
  for (const { path, rel } of controllerFiles(processRoot)) {
    const line = conflictMarkerLine(readFileSync(path).toString("latin1"));
    if (line) found.push({ path: rel, line });
  }
  return found;
}

/**
 * The conflict markers `mixedControllerFiles` cannot see: those in a
 * controller whose identity exists but records no files. An identity that
 * records them already finds a marked file, whose digest then differs; with no
 * identity there is no installed bundle to judge, so both give none.
 */
// governs: B-0d0d972a
export function unvouchedConflictMarkers(processRoot, workspace) {
  if (!readIfPresent(join(processRoot, "manifests/bundle.json")) || identityVouchesForFiles(processRoot)) return [];
  return conflictedControllerFiles(processRoot, workspace);
}

// governs: none
const PARSE_CHECK = `import vm from "node:vm";
import { readFileSync } from "node:fs";
const failures = [];
for (const file of JSON.parse(readFileSync(0, "utf8"))) {
  try { new vm.SourceTextModule(readFileSync(file, "utf8"), { identifier: file }); }
  catch (error) { failures.push({ file, message: String(error && error.message) }); }
}
process.stdout.write(JSON.stringify(failures));`;

/**
 * Each controller module that does not parse, with the parser's message, so a
 * load failure names its file: the loader's own error does not. One child
 * process parses them all; a child that cannot report says so instead.
 */
// governs: B-0d0d972a
export function unparseableControllerModules(processRoot, workspace) {
  const modules = controllerFiles(processRoot).filter(({ path }) => path.endsWith(".mjs"));
  const byPath = new Map(modules.map(({ path, rel }) => [path, rel]));
  const child = spawnSync(process.execPath, ["--no-warnings", "--experimental-vm-modules", "--input-type=module", "-e", PARSE_CHECK], {
    input: JSON.stringify(modules.map(({ path }) => path)), encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
  });
  if (child.error || child.status !== 0) {
    return { unavailable: String(child.error?.message || child.stderr || `exit ${child.status}`).trim() };
  }
  try {
    return { failures: JSON.parse(child.stdout).map(({ file, message }) => ({ path: byPath.get(file) || posix(file), message })) };
  } catch (error) {
    return { unavailable: `the parse check printed no report: ${error.message}` };
  }
}

/**
 * The version skew between the installed controller and this checkout's
 * install stamp, or null. With no stamp, or a controller with no identity,
 * there is nothing to compare: an older install is never refused for a stamp
 * it could not have written. An identity holding a conflict marker is skew
 * with or without a stamp: it names no version and records no files, so
 * nothing else could find the merge that marked it.
 * Costs one read of `.gdd/context.json` and one of the identity.
 */
// governs: B-0d0d972a
export function versionSkew(processRoot, workspace) {
  const installed = installedVersion(workspace);
  const identity = controllerIdentity(processRoot);
  if (!identity) return null;
  if (identity.marker_line) return { installed_version: installed, controller_version: null, identity_marker_line: identity.marker_line };
  if (!installed || identity.version === installed) return null;
  return { installed_version: installed, controller_version: identity.version };
}

/**
 * The refusal for a damaged controller: `{ message, details }` naming both
 * versions and every file the guard found. `load_error` is the loader's own
 * message when the controller did not load; `mixed` is what
 * `mixedControllerFiles` found, read here when the caller has not.
 */
// governs: B-0d0d972a
export function describeMergeDamage({ processRoot, workspace, skew = null, loadError = null, mixed = mixedControllerFiles(processRoot, workspace) }) {
  const conflicted = conflictedControllerFiles(processRoot, workspace);
  const parse = loadError ? unparseableControllerModules(processRoot, workspace) : null;
  const installed = skew?.installed_version ?? installedVersion(workspace);
  const controller = skew ? skew.controller_version : controllerIdentity(processRoot)?.version ?? null;
  const reasons = [];
  const stamped = `this checkout installed ${installed ? `GDD ${installed}` : "no recorded version"} (${STAMP_PATH} installed_version)`;
  if (skew?.identity_marker_line) {
    reasons.push(`the controller's ${IDENTITY_PATH} holds a conflict marker at line ${skew.identity_marker_line}, so it names no version, and ${stamped}`);
  } else if (skew) {
    reasons.push(`the controller's ${IDENTITY_PATH} names GDD ${controller} but ${stamped}`);
  } else {
    reasons.push(`the controller's ${IDENTITY_PATH} names ${controller ? `GDD ${controller}` : "no version"} and ${stamped}`);
  }
  if (loadError) reasons.push(`the controller does not load: ${loadError}`);
  if (mixed) {
    const parts = [["changed", mixed.changed], ["missing", mixed.missing], ["not in it", mixed.added]]
      .filter(([, list]) => list.length).map(([label, list]) => `${label}: ${list.join(", ")}`);
    reasons.push(`files that are not the ones ${IDENTITY_PATH} records (${parts.join("; ")})`);
  }
  if (conflicted.length) reasons.push(`conflict markers in ${conflicted.map(({ path, line }) => `${path}:${line}`).join(", ")}`);
  if (parse?.failures?.length) reasons.push(`modules that do not parse: ${parse.failures.map(({ path, message }) => `${path} (${message})`).join(", ")}`);
  const files = [...new Set([
    ...(skew ? [IDENTITY_PATH, ...(installed ? [STAMP_PATH] : [])] : []),
    ...(mixed ? [...mixed.changed, ...mixed.missing, ...mixed.added] : []),
    ...conflicted.map(({ path }) => path),
    ...(parse?.failures || []).map(({ path }) => path),
  ])];
  const message = `the installed GDD controller was damaged by a merge across versions: ${reasons.join("; ")}. `
    + `Reinstall the GDD bundle over it (gdd install --from <GDD.zip> --target ${workspace}, run from a controller that loads) instead of resolving the conflict by hand.`;
  return {
    message,
    details: {
      installed_version: installed, controller_version: controller, files,
      conflict_markers: conflicted,
      ...(mixed ? { mixed_files: mixed } : {}),
      ...(parse ? { unparseable: parse.failures || [], ...(parse.unavailable ? { parse_check_unavailable: parse.unavailable } : {}) } : {}),
      ...(loadError ? { load_error: loadError } : {}),
    },
  };
}

// governs: none
let armed = null;

/**
 * Called by `lib/load-guard.mjs` with the handler it armed for load
 * failures, so `controllerLoaded` can disarm it.
 */
// governs: B-0d0d972a
export function loadGuardArmed(handler) {
  armed = handler;
}

/**
 * Called by the controller once every module has loaded: from then on an
 * uncaught error is the command's, not the loader's.
 */
// governs: B-0d0d972a
export function controllerLoaded() {
  if (armed) process.removeListener("uncaughtException", armed);
  armed = null;
}

