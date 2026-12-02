// Process designer: Rodney Willis
// The one place this app is allowed to write under `.gdd`, and the guard that
// keeps it to that one place.
//
// Plan S1: the server changes canonical state only by invoking the controller
// as a subprocess and never writes under `.gdd/` itself. The single exception
// is the plan editor, which writes `.gdd/plans/*.md` and its prototype — the
// two files `plan-policy.md` names as hand-editable. Everything else under
// `.gdd` is the controller's, and a write there from here would be a second
// writer of canonical state.
//
// The guard resolves only a bare file name inside `.gdd/plans/`. Not a path:
// a name. `../`, an absolute path, a nested directory, and a symlink-shaped
// name are all the same refusal, because the alternative is a sanitizer that
// has to be right about every escape rather than a rule that admits one shape.
import { writeFileSync, mkdirSync, openSync, closeSync, fstatSync, ftruncateSync, lstatSync, realpathSync, constants } from "node:fs";
import { join, resolve, sep } from "node:path";

// governs: none
export const PLANS_DIR = ".gdd/plans";

// Checked as its own component: an ancestor link is an escape even when the
// directory below it does not exist yet.
// governs: B-3654a219
export const GDD_DIR = ".gdd";

/**
 * The file names the plan editor may write: a plan document and the prototype
 * `gdd plan prototype` scaffolds beside it. The pattern is deliberately the
 * shape `lib/plans.mjs#prototypeFileName` produces, so the two agree.
 */
// governs: none
const WRITABLE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(md|prototype\.html)$/;

// governs: none
function refuse(code, message, details = {}) {
  return { ok: false, code, message, ...details };
}

/**
 * The absolute path a plan file name resolves to, or a refusal naming why it
 * did not. Every rejection carries `write_outside_plans` so a caller cannot
 * distinguish "escaped the directory" from "wrong extension" and start
 * treating one as recoverable.
 */
// governs: B-3654a219
export function resolvePlanPath(workspace, name) {
  if (typeof name !== "string" || !name.trim()) {
    return refuse("write_outside_plans", "a plan file name is required", { name: name ?? null });
  }
  const candidate = name.trim();
  // Checked before the pattern so the message names the actual problem: a
  // separator is a path, and this takes names.
  if (candidate.includes("/") || candidate.includes("\\") || candidate.includes("\u0000")) {
    return refuse("write_outside_plans", `${candidate} is a path; only a bare file name inside ${PLANS_DIR} may be written`, { name: candidate });
  }
  if (!WRITABLE_NAME.test(candidate)) {
    return refuse("write_outside_plans", `${candidate} is not a plan document or its prototype`, { name: candidate });
  }
  const dir = resolve(workspace, PLANS_DIR);
  // `O_NOFOLLOW` on the write guards the final component only. The directory
  // holding it can be a link too — a `.gdd/plans` symlink pointing at
  // `.gdd/elsewhere` is a permitted name, a real file, no link at the end, and
  // still a write to a path this guard exists to keep out of. So the directory
  // is resolved and required to be where it says it is. Both checks are
  // needed: this one cannot see a link at the leaf, and O_NOFOLLOW cannot see
  // one above it.
  // Compared against the workspace's OWN resolved path, not the literal one:
  // `realpathSync` also resolves symlinks above the workspace (on macOS
  // `/var` is a link to `/private/var`), and comparing a resolved path to an
  // unresolved one would refuse every legitimate write in such a tree. What
  // matters is whether the directory sits where it claims relative to the
  // workspace as the filesystem sees it.
  //
  // Checked one component at a time, deepest existing first. An earlier
  // version resolved `.gdd/plans` in one call and treated ANY failure as "not
  // created yet, therefore fine" — which is wrong whenever an ANCESTOR is a
  // link: a `.gdd` pointing outside the workspace with no `plans` inside it
  // yet failed to resolve, took the innocent branch, and `mkdirSync` then
  // created `plans` at the far end of the link. "Does not exist yet" and
  // "resolves somewhere else" are different answers and must not share a
  // branch.
  let workspaceRoot;
  try {
    workspaceRoot = realpathSync(workspace);
  } catch (error) {
    return refuse("write_failed", `the workspace could not be resolved: ${error.message}`, { name: candidate });
  }
  for (const [relative, expected] of [
    [GDD_DIR, resolve(workspaceRoot, GDD_DIR)],
    [PLANS_DIR, resolve(workspaceRoot, PLANS_DIR)],
  ]) {
    const here = resolve(workspace, relative);
    let real;
    try {
      real = realpathSync(here);
    } catch (error) {
      // realpath also fails on a symlink whose target is missing, and that
      // name is not absent: mkdirSync would follow it, or throw. Only a name
      // with nothing at it is innocent.
      let linked = false;
      try {
        linked = lstatSync(here).isSymbolicLink();
      } catch {
        linked = false;
      }
      if (linked || error.code !== "ENOENT") {
        return refuse("write_outside_plans", `${relative} is a symlink or cannot be resolved (${error.code || error.message}); a plan file is written only inside a real ${PLANS_DIR}`, { name: candidate });
      }
      // This component does not exist yet. That is innocent ONLY because every
      // shallower component was just proven to resolve where it claims, so
      // `mkdirSync` creates the rest inside the real workspace.
      continue;
    }
    if (real !== expected) {
      return refuse("write_outside_plans", `${relative} resolves to ${real}; a plan file is written only inside a real ${PLANS_DIR}`, { name: candidate });
    }
  }
  const path = resolve(dir, candidate);
  // The pattern already excludes a separator, so this cannot fail today. It
  // stays because it is the assertion that actually states the invariant —
  // the pattern is how the invariant is currently achieved, not the invariant
  // itself, and a later loosening of the pattern lands here rather than in
  // production.
  if (path !== join(dir, candidate) || !path.startsWith(`${dir}${sep}`)) {
    return refuse("write_outside_plans", `${candidate} resolves outside ${PLANS_DIR}`, { name: candidate });
  }
  return { ok: true, path, name: candidate };
}

/**
 * Write a plan document or its prototype. The only fs write this app performs
 * under `.gdd`, and the only one it may perform: every other path is refused
 * before the write happens rather than after it fails.
 *
 * The name check is lexical, and a lexical check cannot see the filesystem.
 * An existing symlink at a permitted name — `escape.md` pointing at
 * `../context.json` — passes every string test and then `writeFileSync`
 * follows it, overwriting a file the guard was built to protect while
 * reporting success. So the write refuses to follow a link: `O_NOFOLLOW`
 * fails with ELOOP when the final component is a symlink, which turns the
 * bypass into an ordinary refusal at the moment of the write, where the
 * filesystem is the thing being consulted rather than the name.
 */
// governs: B-3654a219
export function writePlanFile(workspace, name, contents) {
  const target = resolvePlanPath(workspace, name);
  if (!target.ok) return target;
  if (typeof contents !== "string") {
    return refuse("invalid_contents", `${target.name} must be written as text`, { name: target.name });
  }
  mkdirSync(resolve(workspace, PLANS_DIR), { recursive: true });
  const existingTarget = lstatSync(target.path, { throwIfNoEntry: false });
  if (existingTarget?.isSymbolicLink()) {
    return refuse("write_outside_plans", `${target.name} is a symbolic link; a plan file is written only as a real file inside ${PLANS_DIR}`, { name: target.name });
  }
  let handle;
  try {
    // O_NOFOLLOW applies to the final component only, which is the whole
    // exposure here: every earlier component is `.gdd/plans` itself, fixed by
    // the guard rather than supplied by the caller.
    // Deliberately not O_TRUNC: truncation happens at open, before the link
    // count can be inspected, so a hard-linked file would already be destroyed
    // by the time the check ran. Opened without it, checked, then truncated.
    handle = openSync(target.path, constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW, 0o644);
    // A hard link is a second NAME for one file, with nothing about the name
    // to give it away: `2026-09-linked.md` linked to `.gdd/goal.json` is a
    // real file, not a symlink, at a permitted path, and writing it overwrites
    // canonical state. Link count is the only thing that distinguishes it.
    const stat = fstatSync(handle);
    if (stat.nlink > 1) {
      closeSync(handle);
      handle = undefined;
      return refuse("write_outside_plans", `${target.name} has ${stat.nlink} names; a plan file with another name elsewhere is not written`, { name: target.name });
    }
    ftruncateSync(handle, 0);
  } catch (error) {
    if (error.code === "ELOOP") {
      return refuse("write_outside_plans", `${target.name} is a symbolic link; a plan file is written only as a real file inside ${PLANS_DIR}`, { name: target.name });
    }
    return refuse("write_failed", `${target.name} could not be written: ${error.message}`, { name: target.name });
  }
  if (handle === undefined) return refuse("write_outside_plans", `${target.name} was not written`, { name: target.name });
  try {
    writeFileSync(handle, contents);
  } finally {
    closeSync(handle);
  }
  return { ok: true, command: "plan write", name: target.name, path: target.path, bytes: Buffer.byteLength(contents) };
}
