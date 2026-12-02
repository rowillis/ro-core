// Process designer: Rodney Willis
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { ControllerError, fail, fingerprint } from "./core.mjs";

/** Git's index supplies kind and object identity, including unpopulated gitlinks. */
// governs: B-08aedf05, B-a1038377, B-6a3b650b
function indexEntries(workspace) {
  const entries = new Map();
  const output = execFileSync("git", ["-C", workspace, "ls-files", "--stage", "-z"], { encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  for (const row of output.split("\0").filter(Boolean)) {
    const match = /^(100644|100755|120000|160000) ([a-f0-9]{40}|[a-f0-9]{64}) ([0-3])\t(.+)$/s.exec(row);
    if (!match) fail("review_code_state_unsupported", "Unrecognized Git index entry while fingerprinting reviewed code");
    const [, mode, object, stage, path] = match;
    entries.set(path, [...(entries.get(path) || []), { mode, object, stage }]);
  }
  return entries;
}

/** Directory traversal and Git entry paths stay inside the repository. */
// governs: B-08aedf05, B-a1038377, B-6a3b650b
function requireContained(workspace, path) {
  const local = relative(workspace, path);
  if (local === ".." || local.startsWith(`..${sep}`)) fail("review_code_state_unsafe", "A reviewed link points outside the repository", { path });
}

// governs: B-08aedf05, B-a1038377, B-6a3b650b
function entryStat(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    if (error.code === "ELOOP") fail("review_code_state_unsafe", "An entry's parent path contains an unresolvable symbolic link cycle", { path });
    throw error;
  }
}

/** lstat never treats a directory link or a special file as file bytes. */
// governs: B-08aedf05, B-a1038377, B-6a3b650b
function entryState(workspace, path, ancestors = new Set()) {
  if (ancestors.size >= 128) fail("review_code_state_unsafe", "Reviewed entry nesting exceeds the safe fingerprinting limit", { path });
  const stat = entryStat(path);
  if (!stat) return { kind: "missing" };
  const identity = `${stat.dev}:${stat.ino}`;
  if (ancestors.has(identity)) return { kind: "cycle" };
  const next = new Set([...ancestors, identity]);
  if (stat.isSymbolicLink()) {
    const target = readlinkSync(path);
    return { kind: "link", target, state: entryState(workspace, resolve(dirname(path), target), next) };
  }
  if (stat.isFile()) return { kind: "file", executable: Boolean(stat.mode & 0o111), bytes: fingerprint({ bytes: readFileSync(path).toString("base64") }) };
  if (stat.isDirectory()) {
    requireContained(workspace, realpathSync(path));
    const children = readdirSync(path).sort().filter(name => name !== ".git" && !(path === workspace && name === ".gdd"));
    return { kind: "directory", children: children.map(name => [name, entryState(workspace, join(path, name), next)]) };
  }
  fail("review_code_state_unsupported", "Reviewed code contains a special filesystem entry; only files, directories and symbolic links are supported", { path });
}

/** A populated gitlink binds its checkout commit as well as its current bytes. */
// governs: B-08aedf05, B-a1038377, B-6a3b650b
function gitlinkHead(path) {
  try { lstatSync(join(path, ".git")); } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  }
  const top = execFileSync("git", ["-C", path, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const canon = typeof realpathSync.native === "function" ? realpathSync.native : realpathSync;
  if (canon(top) !== canon(path)) fail("review_code_state_unsafe", "Gitlink does not name its own checkout", { path });
  return execFileSync("git", ["-C", path, "rev-parse", "--verify", "HEAD"], { encoding: "utf8" }).trim();
}

/** Caller supplies the tracked and unignored paths; canonical goal state stays excluded. */
// governs: B-08aedf05, B-a1038377, B-6a3b650b
export function repositoryCodeState(workspace, files) {
  workspace = realpathSync(workspace);
  try {
    const index = indexEntries(workspace);
    return fingerprint(files.filter(path => !path.startsWith(".gdd/")).sort().map(path => {
      const full = resolve(workspace, path);
      requireContained(workspace, full);
      const entries = index.get(path) || [];
      const state = entryState(workspace, full);
      const head = entries.some(entry => entry.mode === "160000") ? gitlinkHead(full) : null;
      return [path, { index: entries, state, head }];
    }));
  } catch (error) {
    if (error instanceof ControllerError) throw error;
    fail("review_code_state_unreadable", "Could not safely fingerprint reviewed repository entries", { error: error.code || error.message });
  }
}
