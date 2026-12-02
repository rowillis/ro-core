// Process designer: Rodney Willis
//
// How a goal's diff relates to a waived behavior's `// governs:` anchors:
// `edited` when a changed hunk overlaps a declaration anchoring it, `unedited`
// when it is anchored in a changed file but no anchoring span changed,
// `path_only` when it has no anchor in a changed file. The bundled close helper
// (scripts/close-waivers.mjs) reads the working tree; `gdd report` reads both
// ends at named commits with classifyWaivers.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { JS_TS_EXTENSIONS, extensionOf, readJsFallbackAnchorRows, readNonJsAnchorRows } from "./anchors.mjs";
import { splitDeclarations } from "./declarations.mjs";
import { resolveWindowsCommand } from "./models.mjs";
import { gitProcessEnv } from "./refstore.mjs";

// governs: none
const COMMIT_ID = /^[0-9a-f]{7,64}$/;

/** git's stdout; a failing git throws, as the close helper always has. */
// governs: none
function git(workspace, args) {
  const env = gitProcessEnv();
  const resolved = resolveWindowsCommand("git", env);
  return execFileSync(resolved.file, [...resolved.prefix, ...args], { cwd: workspace, encoding: "utf8", env, maxBuffer: 256 * 1024 * 1024 });
}

/** True only when git exits 0, for existence probes whose "no" is an answer. */
// governs: none
function gitSucceeds(workspace, args) {
  const env = gitProcessEnv();
  const resolved = resolveWindowsCommand("git", env);
  return spawnSync(resolved.file, [...resolved.prefix, ...args], { cwd: workspace, stdio: "ignore", env }).status === 0;
}

/** `path` in the working tree, or in `commit`'s tree when one is named; null when absent there. */
// governs: B-53561a08
function readAt(workspace, path, commit) {
  if (commit === null) {
    const absolute = join(workspace, path);
    return existsSync(absolute) ? readFileSync(absolute, "utf8") : null;
  }
  if (git(workspace, ["ls-tree", "--name-only", commit, "--", path]).trim() === "") return null;
  return git(workspace, ["show", `${commit}:${path}`]);
}

/**
 * Every anchor of `path` as `{ behavior_id, line, start, end }`: `line` is the
 * `governs` comment, `start`..`end` the span it covers. A JS/TS declaration
 * covers its own lines; where the file does not split, or outside JS/TS, an
 * anchor covers its line to the next anchor or the end of the file. Read from
 * the working tree, or from `commit` when one is named.
 */
// governs: B-53561a08
export function anchorSpans(workspace, path, commit = null) {
  return spansIn(path, readAt(workspace, path, commit));
}

/** The anchors `anchorSpans` finds in `text`, the contents of `path`; none when the file is absent (null). */
// governs: B-53561a08
function spansIn(path, text) {
  if (text === null) return [];
  const extension = extensionOf(path);
  if (JS_TS_EXTENSIONS.has(extension)) {
    const split = splitDeclarations(text, path);
    if (split.ok) {
      const spans = [];
      for (const decl of split.declarations) {
        if (!Array.isArray(decl.governs)) continue;
        const lines = decl.text.split("\n");
        for (const id of decl.governs) {
          const offset = lines.findIndex((line) => /governs:/.test(line) && line.includes(id));
          spans.push({ behavior_id: id, line: decl.start_line + Math.max(offset, 0), start: decl.start_line, end: decl.end_line });
        }
      }
      return spans;
    }
  }
  const rows = JS_TS_EXTENSIONS.has(extension) ? readJsFallbackAnchorRows(text) : readNonJsAnchorRows(text, extension);
  const total = text.split("\n").length;
  return rows.map((row) => {
    const next = rows.find((other) => other.line > row.line);
    return { behavior_id: row.behavior_id, line: row.line, start: row.line, end: next ? next.line - 1 : total };
  });
}

/**
 * Each of `paths` in `commit`'s tree, read by one `git cat-file --batch`: its
 * text, or null when absent there or not a file. A path holding a newline
 * cannot be named on the batch's input and is read by `readAt` instead. A
 * reply outside git's two batch forms throws.
 */
// governs: B-53561a08
function readAllAt(workspace, paths, commit) {
  const texts = new Map();
  const batched = paths.filter((path) => !path.includes("\n"));
  for (const path of paths) if (path.includes("\n")) texts.set(path, readAt(workspace, path, commit));
  if (!batched.length) return texts;
  const result = spawnSync("git", ["cat-file", "--batch"], {
    cwd: workspace, env: gitProcessEnv(), input: batched.map((path) => `${commit}:${path}\n`).join(""), maxBuffer: 2 * 1024 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.toString().trim() || `git cat-file exited ${result.status}`);
  const out = result.stdout;
  let at = 0;
  for (const path of batched) {
    const end = out.indexOf(10, at);
    if (end === -1) throw new Error(`git cat-file gave no reply for ${path}`);
    const header = out.toString("utf8", at, end);
    at = end + 1;
    if (header.endsWith(" missing")) { texts.set(path, null); continue; }
    const match = /^[0-9a-f]{40,64} (\w+) (\d+)$/.exec(header);
    if (!match) throw new Error(`git cat-file gave an unrecognised reply for ${path}: ${header}`);
    const size = Number(match[2]);
    texts.set(path, match[1] === "blob" ? out.toString("utf8", at, at + size) : null);
    at += size + 1;
  }
  return texts;
}

/**
 * New-side line ranges of every hunk of `path` from `base` to `head`, or to the
 * working tree when no head is named, so uncommitted edits count and an
 * untracked file is edited throughout; a pure deletion touches the line either
 * side.
 */
// governs: B-53561a08
export function changedRanges(workspace, base, path, head = null) {
  if (head === null && git(workspace, ["ls-files", "--", path]).trim() === "") {
    const absolute = join(workspace, path);
    return existsSync(absolute) ? [[1, readFileSync(absolute, "utf8").split("\n").length]] : [];
  }
  const diff = git(workspace, ["diff", "-U0", "--no-renames", "--no-ext-diff", base, ...(head === null ? [] : [head]), "--", path]);
  const ranges = [];
  for (const match of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    ranges.push(count === 0 ? [start, start + 1] : [start, start + count - 1]);
  }
  return ranges;
}

/**
 * How the goal's diff relates to one behavior's anchors in the changed files:
 * `edited` (with the first edited anchor's file and line), `unedited` (anchored
 * in a changed file, none of its spans touched), or `path_only`.
 */
// governs: B-53561a08
export function classify(behaviorId, anchored, ranges) {
  const files = new Set();
  let edited = null;
  for (const [path, spans] of anchored) {
    for (const span of spans) {
      if (span.behavior_id !== behaviorId) continue;
      files.add(path);
      if (!edited && ranges.get(path).some(([from, to]) => from <= span.end && to >= span.start)) edited = { path, line: span.line };
    }
  }
  if (edited) return { kind: "edited", edited };
  return files.size ? { kind: "unedited", files: [...files] } : { kind: "path_only" };
}

/**
 * Classify `behaviorIds` from the diff `base`..`head`, both named commits, with
 * anchors read from `head`'s tree. Either end outside the hex object-id form, or
 * not a commit in this clone, answers `{ ok: false, reason }` without running a
 * diff; otherwise `{ ok: true, changed, byBehavior }`. Every changed file is
 * read in one git process; only a file whose text names one of `behaviorIds`
 * can anchor it, so only those are split, and only one that anchors it is diffed.
 */
// governs: B-53561a08
export function classifyWaivers(workspace, { base, head, behaviorIds }) {
  for (const [end, value] of [["base", base], ["head", head]]) {
    if (typeof value !== "string" || !COMMIT_ID.test(value)) {
      return { ok: false, reason: `${end} commit ${JSON.stringify(value ?? null)} is not a commit id` };
    }
    if (!gitSucceeds(workspace, ["cat-file", "-e", `${value}^{commit}`])) {
      return { ok: false, reason: `${end} commit ${value} is not a commit in this clone` };
    }
  }
  const changed = git(workspace, ["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", base, head]).split("\0").filter(Boolean).sort();
  const anchored = new Map();
  const ranges = new Map();
  for (const [path, text] of readAllAt(workspace, changed, head)) {
    if (text === null || !behaviorIds.some((id) => text.includes(id))) continue;
    const spans = spansIn(path, text).filter((span) => behaviorIds.includes(span.behavior_id));
    if (!spans.length) continue;
    anchored.set(path, spans);
    ranges.set(path, changedRanges(workspace, base, path, head));
  }
  const byBehavior = new Map();
  for (const id of behaviorIds) byBehavior.set(id, classify(id, anchored, ranges));
  return { ok: true, changed, byBehavior };
}
