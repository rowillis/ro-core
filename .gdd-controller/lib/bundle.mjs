// Process designer: Rodney Willis
// Assemble and install the GDD distribution. The bundle is the process tree
// under `.gdd-controller/`, the generated client surfaces, the read-only
// control-surface app at `.gdd-app/` (when the process-source checkout has
// one), and (when the adopting repo has no CI of its own) the workflow at
// `.github/workflows/gdd.yml`. The process-source marker is never part of a
// bundle.
import { dirname, extname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { chmodSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { TextDecoder } from "node:util";
import { gitProcessEnv } from "./refstore.mjs";
import { normalizePathPrefixes } from "./anchors.mjs";
import {
  existsSync, fail, lf, mkdirSync, paths, readJson, readdirSync, relative, walk, withinRoot,
} from "./core.mjs";
import { SURFACES, renderSurfaces } from "./surfaces.mjs";
import { SHORTCUT_NAMES, readShortcuts, shortcutClashWarning, shortcutOwnership } from "./shortcut.mjs";

// governs: B-38dc0d7d, B-c824e9b4, B-2e7ab8a8
export const SOURCE_MARKER = ".gdd-source.json";

// governs: B-c824e9b4
const ADOPTER_TOOLING = new Set([
  ".github/CODEOWNERS",
  ".github/dependabot.yml",
  ".github/actionlint.yaml",
  ".github/actionlint.yml",
]);
// governs: B-c824e9b4, B-c3ba458b
const ADOPTER_TOOLING_LOWER = new Set([...ADOPTER_TOOLING].map((entry) => entry.toLowerCase()));
// governs: B-f487245e, B-c3ba458b
const SHORTCUT_NAMES_LOWER = new Set([...SHORTCUT_NAMES].map((entry) => entry.toLowerCase()));

// governs: none
function posix(path) {
  return String(path).replaceAll("\\", "/");
}

// governs: B-38dc0d7d
function skipEntry(relativePath) {
  const parts = posix(relativePath).split("/");
  if (parts.some((part) => part === "node_modules" || part === ".git" || part === ".DS_Store")) return true;
  const base = parts[parts.length - 1] || "";
  if (base === ".DS_Store" || base.endsWith(".zip") || /\.tmp-/.test(base)) return true;
  return false;
}

// governs: B-38dc0d7d, B-c824e9b4
export function isSourceMarker(path) {
  const name = posix(path);
  return name === SOURCE_MARKER || name.endsWith(`/${SOURCE_MARKER}`);
}

// governs: B-2e7ab8a8, B-7d4981eb, B-68a11cfa
export function repoKind(workspace) {
  const path = join(workspace, SOURCE_MARKER);
  if (!existsSync(path)) return { kind: "adopter", marker: null, process_source: null };
  let marker;
  try {
    marker = readJson(path);
  } catch (error) {
    return {
      kind: "adopter", marker: null, process_source: null,
      warning: `${SOURCE_MARKER} is not readable JSON and was ignored: ${error.message}`,
    };
  }
  const source = typeof marker?.process_source === "string" ? marker.process_source.trim() : "";
  if (!source) {
    return {
      kind: "adopter", marker: null, process_source: null,
      warning: `${SOURCE_MARKER} does not name process_source and was ignored`,
    };
  }
  return { kind: "process_source", marker: SOURCE_MARKER, process_source: source };
}

/**
 * Every path prefix and exact-file path the distribution owns, derived from
 * the same sources `assembleBundle` reads rather than a second hard-coded
 * list. Only two roots are owned as whole directories: `.gdd-controller/`
 * (the process tree) and `.gdd-app/` (the control-surface app) -- both
 * trees an adopter has no reason to ever write into themselves. Every other
 * location this distribution writes to -- `.claude/skills/`, `.claude/
 * agents/`, and every sibling directory `SURFACES`/`AGENT_SURFACES` name --
 * is a directory an adopter also keeps their OWN files in (their own
 * skills, their own agents), so owning the whole directory there would
 * silently exempt an adopter's own code from classification and anchoring,
 * which is exactly WORK-0027's defect. Those get exact file names instead:
 * `renderSurfaces(processRoot)` is the same function `gdd install` and
 * `gdd surfaces build` call to produce the rendered skill, command, and
 * agent files, so asking it for their names can never omit or invent one
 * relative to what is actually written. `GDD_WORKFLOW` and each surface's
 * `instructions` file are exact files too, matching `assembleBundle`.
 *
 * `processRoot` is the process tree to render from -- ordinarily
 * `context.processRoot`, which defaults to wherever the running `gdd.mjs`
 * lives, so even inside a workspace under test this renders the real,
 * currently-shipping surface names rather than whatever an adopter's own
 * `.gdd-controller/` happens to contain. When `processRoot` has no
 * `interfaces/commands` to render from (no process tree available, or one
 * still missing the interface source), only the instruction files -- one
 * per surface, never a directory -- are known, so the exact-file list falls
 * back to those; the skill/command/agent surfaces are simply not counted as
 * distribution-owned in that case, which understates rather than overstates
 * what an adopter is exempt from.
 */
// governs: B-154c1b4f
export function distributionPathPrefixes(processRoot) {
  const prefixes = new Set([".gdd-controller/", ".gdd-app/"]);
  const files = new Set([GDD_WORKFLOW, ...SHORTCUT_NAMES]);
  let rendered = null;
  if (processRoot && existsSync(join(processRoot, "interfaces/commands"))) {
    try {
      rendered = Object.keys(renderSurfaces(processRoot));
    } catch (error) {
      // An interface source that is missing is the same "no process tree to render from" case as above; any other render failure propagates.
      if (!/ENOENT/.test(String(error?.code || error?.message || ""))) throw error;
    }
  }
  if (rendered) {
    for (const path of rendered) files.add(posix(path));
  } else {
    for (const surface of SURFACES) {
      if (surface.instructions) files.add(posix(surface.instructions));
    }
  }
  return { prefixes: [...prefixes], files: [...files] };
}

/**
 * Whether `path` (repository-relative, forward-slashed) is one the
 * distribution installs and an adopter may not edit: see
 * `distributionPathPrefixes`. Callers gate this on `repoKind` themselves --
 * this function does not consult it -- because the same predicate answers
 * "would `gdd install` overwrite this" regardless of which kind of repository
 * is asking; only what a caller does with a true answer differs by kind.
 * `processRoot` is passed straight through to `distributionPathPrefixes`.
 */
// governs: B-154c1b4f
export function isDistributionPath(path, processRoot) {
  const rel = normalizePathPrefixes([posix(path)])[0] ?? "";
  const { prefixes, files } = distributionPathPrefixes(processRoot);
  if (files.includes(rel)) return true;
  return prefixes.some((prefix) => rel === prefix.slice(0, -1) || rel.startsWith(prefix));
}

// governs: B-38dc0d7d
export function assertBundleSafe(files) {
  const shipped = Object.keys(files).filter(isSourceMarker);
  if (shipped.length) {
    fail("marker_in_bundle", "the process-source marker must not ship in a distribution", { files: shipped });
  }
}

/**
 * The files under `root` its repository ignores, as root-relative posix
 * paths: a checkout's own accumulation (the app's `.local/` activity log) is
 * not part of the process and must not ship or move the content digest.
 * Outside a repository nothing is ignored; a git failure inside one refuses.
 */
// governs: B-38dc0d7d
function ignoredUnder(root) {
  const env = gitProcessEnv();
  const inside = spawnSync("git", ["-C", root, "rev-parse", "--is-inside-work-tree"], { encoding: "utf8", env });
  if (inside.error?.code === "ENOENT" || inside.status !== 0) return new Set();
  const listed = spawnSync("git", ["-C", root, "ls-files", "--others", "--ignored", "--exclude-standard", "-z", "--", "."], { encoding: "utf8", env });
  if (listed.status !== 0) {
    fail("git_command_failed", `git ls-files failed under ${root}: ${String(listed.stderr).trim()}`, { root });
  }
  return new Set(listed.stdout.split("\0").filter(Boolean).map(posix));
}

// governs: B-e5cfcea3, B-38dc0d7d
const BINARY_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".avif", ".pdf",
  ".woff", ".woff2", ".ttf", ".otf", ".eot",
  ".zip", ".gz", ".tgz", ".tar", ".bz2", ".xz", ".7z",
  ".wasm", ".mp3", ".mp4", ".wav", ".ogg", ".webm",
  ".exe", ".dll", ".so", ".dylib", ".bin", ".dat", ".bundle", ".pack", ".idx",
]);

// governs: B-e5cfcea3, B-38dc0d7d
const WINDOWS_BATCH_EXTENSIONS = new Set([".cmd", ".bat"]);

// governs: B-e5cfcea3, B-38dc0d7d
const UTF8_STRICT = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// governs: B-e5cfcea3, B-38dc0d7d
function decodeShippedText(rel, bytes) {
  const buffer = asBuffer(bytes);
  const ext = extname(posix(rel)).toLowerCase();
  if (BINARY_EXTENSIONS.has(ext) || buffer.includes(0)) return { kind: "binary", buffer };
  try {
    const text = UTF8_STRICT.decode(buffer);
    return { kind: WINDOWS_BATCH_EXTENSIONS.has(ext) ? "crlf" : "lf", text, buffer };
  } catch {
    return { kind: "binary", buffer };
  }
}

/**
 * Normalize line endings for a file entering a GDD bundle: `.cmd`/`.bat`
 * UTF-8 scripts use CRLF; all other valid UTF-8 text files use LF; binary
 * extensions, NUL-containing payloads, invalid UTF-8 bytes, and bare `\r` are
 * preserved verbatim.
 */
// governs: B-e5cfcea3, B-38dc0d7d
export function normalizeBundleBytes(rel, bytes) {
  const entry = decodeShippedText(rel, bytes);
  if (entry.kind === "binary") return entry.buffer;
  if (entry.kind === "crlf") return Buffer.from(lf(entry.text).replace(/\n/g, "\r\n"), "utf8");
  return Buffer.from(lf(entry.text), "utf8");
}

/**
 * Inspect assembled bundle entries and report any UTF-8 text file whose line
 * endings deviate from its canonical OS-independent form (CRLF for `.cmd`/
 * `.bat`, LF for all other valid UTF-8 text files).
 */
// governs: B-e5cfcea3, B-38dc0d7d
export function bundleLineEndingViolations(files) {
  const violations = [];
  for (const rel of Object.keys(files).sort()) {
    const entry = decodeShippedText(rel, files[rel]);
    if (entry.kind === "binary") continue;
    if (entry.kind === "crlf" && /(^|[^\r])\n/.test(entry.text)) {
      violations.push({
        file: rel,
        kind: "non_canonical_line_endings",
        expected: "crlf",
        message: `${rel} must use CRLF line endings`,
      });
    } else if (entry.kind === "lf" && entry.text.includes("\r\n")) {
      violations.push({
        file: rel,
        kind: "non_canonical_line_endings",
        expected: "lf",
        message: `${rel} must use LF line endings (found CRLF)`,
      });
    }
  }
  return violations;
}

/** Every file the distribution contains, as posix-path -> Buffer. */
// governs: B-38dc0d7d, B-93c406a3, B-e5cfcea3
export function assembleBundle(processRoot) {
  const files = {};
  const ignored = ignoredUnder(processRoot);
  for (const absolute of walk(processRoot)) {
    const rel = posix(relative(processRoot, absolute));
    if (skipEntry(rel) || ignored.has(rel)) continue;
    const dest = posix(join(".gdd-controller", rel));
    if (isSourceMarker(rel) || isSourceMarker(dest)) {
      fail("marker_in_bundle", "the process-source marker must not ship in a distribution", { files: [dest] });
    }
    files[dest] = normalizeBundleBytes(dest, readFileSync(absolute));
  }
  if (existsSync(join(processRoot, "interfaces/commands"))) {
    for (const [path, content] of Object.entries(renderSurfaces(processRoot))) {
      const dest = posix(path);
      files[dest] = normalizeBundleBytes(dest, Buffer.from(content));
    }
  }
  // The root shortcut ships from its one source under the process tree.
  Object.assign(files, readShortcuts(processRoot));
  const appRoot = join(dirname(processRoot), ".gdd-app");
  if (existsSync(appRoot)) {
    const appIgnored = ignoredUnder(appRoot);
    for (const absolute of walk(appRoot)) {
      const rel = posix(relative(appRoot, absolute));
      if (skipEntry(rel) || appIgnored.has(rel)) continue;
      const dest = posix(join(".gdd-app", rel));
      files[dest] = normalizeBundleBytes(dest, readFileSync(absolute));
    }
  }
  const workflow = join(dirname(processRoot), ".github/workflows/gdd.yml");
  if (existsSync(workflow)) {
    files[".github/workflows/gdd.yml"] = normalizeBundleBytes(".github/workflows/gdd.yml", readFileSync(workflow));
    // Keep exact optional bytes inside the digest-covered, always installed tree.
    files[".gdd-controller/manifests/bundle-workflow.yml"] = files[".github/workflows/gdd.yml"];
  }
  const inventory = ".gdd-controller/manifests/bundle-files.json";
  files[inventory] = Buffer.from(JSON.stringify([...new Set([...Object.keys(files), inventory])].sort()) + "\n");
  assertBundleSafe(files);
  return files;
}

// governs: B-c824e9b4
const GDD_WORKFLOW = ".github/workflows/gdd.yml";

/**
 * Whether the gdd.yml already at the target is GDD's own -- a previous
 * install's copy, safe to refresh -- rather than an adopter workflow that
 * merely shares the name. Decided by content: the shipped workflow opens
 * with this `name:` line, and an adopter's does not. A missing file is
 * GDD's to write.
 */
// governs: B-c824e9b4
const GDD_WORKFLOW_NAME = /^name:\s*GDD Process\s*$/m;

// governs: B-c824e9b4
function targetGddWorkflowIsOurs(target) {
  const path = join(target, GDD_WORKFLOW);
  if (!existsSync(path)) return true;
  return GDD_WORKFLOW_NAME.test(readFileSync(path, "utf8"));
}

// governs: B-c824e9b4
function targetHasAdopterCi(target) {
  const dir = join(target, ".github/workflows");
  if (!existsSync(dir)) return false;
  return readdirSync(dir).some((name) => {
    if (!(name.endsWith(".yml") || name.endsWith(".yaml"))) return false;
    return name !== "gdd.yml";
  });
}


/**
 * An archive path may only write inside `target`. Absolute names and `..`
 * segments are refused before anything is created.
 */
// governs: B-ca9c9884, B-28e01801
export function resolveInstallPath(target, rel) {
  const normalized = posix(rel);
  if (!normalized || normalized === ".") {
    fail("unsafe_archive_path", "archive path is empty", { path: rel });
  }
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
    fail("unsafe_archive_path", `archive path is absolute: ${rel}`, { path: rel });
  }
  const parts = normalized.split("/").filter((part) => part && part !== ".");
  if (parts.some((part) => part === "..")) {
    fail("unsafe_archive_path", `archive path escapes the install root: ${rel}`, { path: rel });
  }
  if (parts.some((part) => part.toLowerCase() === ".git")) {
    fail("unsafe_archive_path", `archive path targets .git metadata: ${rel}`, { path: rel });
  }
  const root = resolve(target);
  const dest = resolve(root, ...parts);
  if (!withinRoot(root, dest)) {
    fail("unsafe_archive_path", `archive path escapes the install root: ${rel}`, { path: rel });
  }
  // Lexical containment is not enough: a symlink already inside the target
  // would carry the write wherever it points, so no existing component of
  // the entry's path below the target may be a link.
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    if (!existsSync(current) && !isLink(current)) break;
    if (isLink(current)) {
      fail("unsafe_archive_path", `archive path passes through a symlink inside the install root: ${rel}`, { path: rel, link: current });
    }
  }
  return dest;
}

// governs: B-ca9c9884
function isLink(path) {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

/**
 * The bundle ships as bytes -- the zip records no modes an install could
 * trust -- so what must be executable on arrival is decided by where it
 * lives: everything under `.gdd-controller/scripts/` is a program `certify
 * run` and the like invoke by path, and lands 0755.
 */
// governs: B-6f8ed47f
export const EXECUTABLE_PREFIX = ".gdd-controller/scripts/";

// governs: B-6f8ed47f, B-c824e9b4
export function installMode(rel) {
  const name = posix(rel);
  return name.startsWith(EXECUTABLE_PREFIX) || name === "gdd" ? 0o755 : 0o644;
}

// governs: B-6f8ed47f
function writeAtomicBytes(path, buffer, mode = 0o644) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}-${Date.now().toString(36)}`;
  writeFileSync(temporary, buffer, { mode });
  try {
    // writeFileSync's mode is filtered by the umask and ignored for a file
    // that already exists, so the mode install promises is set explicitly.
    chmodSync(temporary, mode);
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

// governs: B-ca9c9884
function workspaceStateDirectories(workspace) {
  return [
    paths.goalsRoot(workspace), paths.ideasRoot(workspace),
    paths.releasesRoot(workspace), paths.plansRoot(workspace),
    paths.behaviorsRoot(workspace),
  ];
}

/**
 * Install initializes the target's `.gdd` after copying the bundle; every
 * path that writes is held to the same containment as an archive entry, so
 * a symlinked `.gdd` (or any directory on the way) refuses before anything
 * is written rather than carrying the state outside the target.
 */
// governs: B-ca9c9884
export function assertWorkspaceStateContained(target) {
  for (const path of [...workspaceStateDirectories(target), paths.context(target)]) {
    resolveInstallPath(target, relative(target, path));
  }
  // The merge declaration and the ignore entries are written beside them.
  for (const rel of [".gitattributes", ".gitignore"]) resolveInstallPath(target, rel);
}

// governs: none
export function ensureWorkspace(workspace, now) {
  const changes = [];
  for (const root of workspaceStateDirectories(workspace)) {
    if (!existsSync(root)) changes.push(`+dir ${root}`);
    mkdirSync(root, { recursive: true });
  }
  if (!existsSync(paths.context(workspace))) {
    changes.push("+.gdd/context.json");
    mkdirSync(dirname(paths.context(workspace)), { recursive: true });
    writeAtomicBytes(
      paths.context(workspace),
      Buffer.from(`${JSON.stringify({ schema_version: "1.0", active_goal: null, updated_at: now }, null, 2)}\n`),
    );
  }
  return changes;
}

/**
 * Copy a bundle into `target`. Never writes the process-source marker, never
 * writes `.gdd/` from the bundle, never overwrites CODEOWNERS / dependabot /
 * actionlint, and skips the shipped workflow when the target already has
 * adopter CI. A previous install's own `gdd.yml` is refreshed.
 */
// governs: B-c824e9b4, B-c3ba458b, B-ca9c9884, B-c8a1f609, B-0d0d972a
export function installFiles(target, files, { dryRun = false } = {}) {
  const skipped = [];
  const written = [];
  const warnings = [];
  const adopterCi = targetHasAdopterCi(target);
  const planned = [];
  for (const name of Object.keys(files).sort()) {
    const raw = posix(name);
    if (raw.startsWith("/") || /^[a-zA-Z]:/.test(raw)) {
      fail("unsafe_archive_path", `archive path is absolute: ${name}`, { path: name });
    }
    if (raw.split("/").includes("..")) {
      fail("unsafe_archive_path", `archive path escapes the install root: ${name}`, { path: name });
    }
    const parts = raw.split("/").filter((part) => part && part !== ".");
    if (parts.some((part) => part.toLowerCase() === ".git")) {
      fail("unsafe_archive_path", `archive path targets .git metadata: ${name}`, { path: name });
    }
    const rel = parts.join("/");
    if (!rel || raw.endsWith("/")) {
      fail("unsafe_archive_path", `archive path is empty or a directory: ${name}`, { path: name });
    }
    const lower = rel.toLowerCase();
    if (lower === SOURCE_MARKER.toLowerCase() || lower.endsWith(`/${SOURCE_MARKER.toLowerCase()}`)) {
      skipped.push({ path: rel, reason: "process_source_marker" });
      continue;
    }
    if (lower === ".gdd" || lower.startsWith(".gdd/")) {
      skipped.push({ path: rel, reason: "adopter_state" });
      continue;
    }
    // A root gdd or gdd.cmd is overwritten only when it is GDD's own. Decided
    // before resolveInstallPath, which would refuse the whole install over a
    // symlink at the name; here a symlink is one more thing to leave alone.
    if (SHORTCUT_NAMES_LOWER.has(lower)) {
      const canonicalShortcut = SHORTCUT_NAMES.find((entry) => entry.toLowerCase() === lower) ?? rel;
      if (shortcutOwnership(join(target, canonicalShortcut), canonicalShortcut) === "clash") {
        skipped.push({ path: rel, reason: "shortcut_clash" });
        warnings.push(shortcutClashWarning(canonicalShortcut));
        continue;
      }
    }
    if (ADOPTER_TOOLING_LOWER.has(lower)) {
      skipped.push({ path: rel, reason: "adopter_tooling" });
      continue;
    }
    if (lower.startsWith(".github/workflows/")) {
      const shippedGddWorkflow = lower === GDD_WORKFLOW.toLowerCase() && targetGddWorkflowIsOurs(target);
      if (adopterCi || (!shippedGddWorkflow && existsSync(join(target, rel)))) {
        skipped.push({ path: rel, reason: "existing_ci" });
        continue;
      }
    }
    planned.push({ rel, dest: resolveInstallPath(target, rel), bytes: files[name] });
  }
  for (const item of planned) {
    written.push(item.rel);
    if (dryRun) continue;
    writeAtomicBytes(item.dest, asBuffer(item.bytes), installMode(item.rel));
  }
  return { written, skipped, warnings };
}

/**
 * The installed controller is replaced wholesale by each install, never
 * line-merged: a branch on another GDD version merged line by line can leave
 * a controller that does not load (B-0d0d972a). `merge=ours` keeps this
 * side's copy whole; git ships no `ours` driver, and a name it cannot find
 * falls back to a line merge, so install also defines the driver in the
 * target's local git config.
 */
// governs: B-0d0d972a, B-aeafff2c
export const MERGE_DECLARATION = ".gdd-controller/** merge=ours -diff";
// governs: B-fc03ce58
export const SESSION_MERGE_DECLARATION = ".gdd/sessions/events.jsonl merge=union";
// governs: B-aeafff2c
export const BEHAVIOR_VERIFICATIONS_MERGE_DECLARATION = ".gdd/behaviors/verifications.jsonl merge=union";
// governs: B-aeafff2c
export const BEHAVIOR_MERGE_DECLARATION = ".gdd/behaviors/B-*.json merge=gdd-behavior";
// governs: B-aeafff2c
export const OUTCOME_MERGE_DECLARATION = ".gdd/outcomes/O-*.json merge=gdd-outcome";
// governs: B-aeafff2c
export const GOAL_EVENTS_MERGE_DECLARATION = ".gdd/goals/*/events.jsonl merge=gdd-events";

/**
 * State true of one checkout only: the selected goal and the receipts this
 * machine issued. Two branches cannot merge it meaningfully (B-c8a1f609).
 */
// governs: B-c8a1f609
export const PER_CHECKOUT_FILES = [".gdd/context.json", ".gdd/.certify-receipts.json", ".gdd/.certify-last.json", ".gdd/session-todo.md"];
/** Generated readable projections that stay untracked and ignored per checkout. */
// governs: B-1ede1e12, B-c8a1f609
export const PER_CHECKOUT_GLOBS = [
  { pattern: ".gdd/goals/*/goal.md", sample: ".gdd/goals/GOAL-0001/goal.md" },
  { pattern: ".gdd/ideas/*/idea.md", sample: ".gdd/ideas/IDEA-0001/idea.md" },
  { pattern: ".gdd/sessions/SESSION-*/session.json", sample: ".gdd/sessions/SESSION-000000000000000000000000/session.json" },
  { pattern: ".gdd/.sessions.lock", sample: ".gdd/.sessions.lock" },
];
// governs: B-1ede1e12, B-c8a1f609
const PROJECTION_PATH = /^\.gdd\/(goals\/[^/]+\/goal\.md|ideas\/[^/]+\/idea\.md|sessions\/SESSION-[a-f0-9]{24}\/session\.json|\.sessions\.lock)$/;

// governs: none
function gitIn(target, args) {
  return spawnSync("git", ["-C", target, ...args], { encoding: "utf8", env: gitProcessEnv() });
}

// governs: none
function gitOrFail(target, args) {
  const result = gitIn(target, args);
  if (result.error || result.status !== 0) {
    fail("git_command_failed", `git ${args.join(" ")} failed in ${target}: ${String(result.stderr || result.error?.message || "").trim()}`, { target, args });
  }
  return result.stdout;
}

// governs: none
function insideWorkTree(target) {
  const result = gitIn(target, ["rev-parse", "--is-inside-work-tree"]);
  return !result.error && result.status === 0 && result.stdout.trim() === "true";
}

// governs: B-0d0d972a, B-aeafff2c, B-87833ded
function declaresAttribute(line, pattern, ...requiredAttrs) {
  const fields = line.trim().split(/\s+/).filter(Boolean);
  if (!fields.length || fields[0].startsWith("#")) return false;
  return fields[0] === pattern && requiredAttrs.every((attr) => fields.includes(attr));
}

/**
 * Whether a `.gitattributes` line is the merge declaration. A line is blank,
 * a `#` comment, or `<pattern> <attr>...`; anything else is left as it is.
 */
// governs: B-0d0d972a, B-aeafff2c
function declaresMergeBoundary(line) {
  return declaresAttribute(line, ".gdd-controller/**", "merge=ours", "-diff");
}

// governs: B-fc03ce58
function declaresSessionMerge(line) {
  return declaresAttribute(line, ".gdd/sessions/events.jsonl", "merge=union");
}

// governs: B-aeafff2c
function declaresBehaviorVerificationsMerge(line) {
  return declaresAttribute(line, ".gdd/behaviors/verifications.jsonl", "merge=union");
}

// governs: B-aeafff2c, B-87833ded
const MANAGED_MERGE_DRIVERS = Object.freeze([
  {
    name: "ours",
    declaration: MERGE_DECLARATION,
    matchesInstall: declaresMergeBoundary,
    matchesEnsure: (line) => declaresAttribute(line, ".gdd-controller/**", "merge=ours"),
    configKey: "merge.ours.driver",
    driverValue: "true",
  },
  {
    name: "gdd-behavior",
    declaration: BEHAVIOR_MERGE_DECLARATION,
    matchesInstall: (line) => declaresAttribute(line, ".gdd/behaviors/B-*.json", "merge=gdd-behavior"),
    matchesEnsure: (line) => declaresAttribute(line, ".gdd/behaviors/B-*.json", "merge=gdd-behavior"),
    configKey: "merge.gdd-behavior.driver",
    driverValue: "node .gdd-controller/gdd.mjs merge-driver behavior %O %A %B %P",
  },
  {
    name: "gdd-outcome",
    declaration: OUTCOME_MERGE_DECLARATION,
    matchesInstall: (line) => declaresAttribute(line, ".gdd/outcomes/O-*.json", "merge=gdd-outcome"),
    matchesEnsure: (line) => declaresAttribute(line, ".gdd/outcomes/O-*.json", "merge=gdd-outcome"),
    configKey: "merge.gdd-outcome.driver",
    driverValue: "node .gdd-controller/gdd.mjs merge-driver outcome %O %A %B %P",
  },
  {
    name: "gdd-events",
    declaration: GOAL_EVENTS_MERGE_DECLARATION,
    matchesInstall: (line) => declaresAttribute(line, ".gdd/goals/*/events.jsonl", "merge=gdd-events"),
    matchesEnsure: (line) => declaresAttribute(line, ".gdd/goals/*/events.jsonl", "merge=gdd-events"),
    configKey: "merge.gdd-events.driver",
    driverValue: "node .gdd-controller/gdd.mjs merge-driver events %O %A %B %P",
  },
]);

// governs: none
function appendLine(path, line) {
  const before = existsSync(path) ? readFileSync(path, "utf8") : "";
  const separator = before && !before.endsWith("\n") ? "\n" : "";
  writeAtomicBytes(path, Buffer.from(`${before}${separator}${line}\n`));
}

// governs: B-1ede1e12, B-c8a1f609
function ignoreListed(target, rel) {
  const path = join(target, ".gitignore");
  if (!existsSync(path)) return false;
  return readFileSync(path, "utf8").split(/\r?\n/).some((line) => line.trim() === rel || line.trim() === `/${rel}`);
}

/**
 * Declare `.gdd-controller/` a whole-side merge unit, `.gdd/sessions/events.jsonl`
 * a union-merged append log, `.gdd/` JSON/JSONL files with custom `gdd-*` merge drivers,
 * and stop tracking per-checkout files and readable projections, leaving each working
 * file in place. Every step reads first and writes only what is missing, so a repeated
 * install changes nothing. Outside a git work tree only `.gitattributes` and `.gitignore` are written.
 */
// governs: B-0d0d972a, B-aeafff2c, B-c8a1f609, B-1ede1e12, B-fc03ce58
export function installMergeBoundary(target, { dryRun = false } = {}) {
  const report = { gitattributes: "unchanged", merge_driver: "unchanged", untracked: [], ignored: [] };
  const attributes = join(target, ".gitattributes");
  const attributeLines = existsSync(attributes) ? readFileSync(attributes, "utf8").split(/\r?\n/) : [];
  const missingAttributes = [
    ...(!attributeLines.some(declaresMergeBoundary) ? [MERGE_DECLARATION] : []),
    ...(!attributeLines.some(declaresSessionMerge) ? [SESSION_MERGE_DECLARATION] : []),
    ...(!attributeLines.some(declaresBehaviorVerificationsMerge) ? [BEHAVIOR_VERIFICATIONS_MERGE_DECLARATION] : []),
    ...MANAGED_MERGE_DRIVERS
      .filter((driver) => driver.name !== "ours" && !attributeLines.some(driver.matchesInstall))
      .map((driver) => driver.declaration),
  ];
  if (missingAttributes.length) {
    report.gitattributes = "appended";
    if (!dryRun) {
      for (const declaration of missingAttributes) appendLine(attributes, declaration);
    }
  }
  const git = insideWorkTree(target);
  if (git) {
    for (const driver of MANAGED_MERGE_DRIVERS) {
      const current = gitIn(target, ["config", "--local", "--get", driver.configKey]);
      if (current.status !== 0 || current.stdout.trim() !== driver.driverValue) {
        report.merge_driver = "defined";
        if (!dryRun) gitOrFail(target, ["config", "--local", driver.configKey, driver.driverValue]);
      }
    }
    const tracked = gitOrFail(target, ["ls-files", "-z", "--", ...PER_CHECKOUT_FILES, ".gdd/.sessions.lock", ".gdd/goals", ".gdd/ideas", ".gdd/sessions"]).split("\0").filter(Boolean).map(posix);
    const untrackedTargets = [
      ...PER_CHECKOUT_FILES.filter((path) => tracked.includes(path)),
      ...tracked.filter((path) => PROJECTION_PATH.test(path) && !PER_CHECKOUT_FILES.includes(path)).sort(),
    ];
    for (const rel of untrackedTargets) {
      report.untracked.push(rel);
      if (!dryRun) gitOrFail(target, ["rm", "--cached", "--quiet", "--", rel]);
    }
  } else {
    report.merge_driver = "not_a_git_repository";
  }
  const ignoreEntries = [
    ...PER_CHECKOUT_FILES.map((pattern) => ({ pattern, sample: pattern })),
    ...PER_CHECKOUT_GLOBS,
  ];
  for (const { pattern, sample } of ignoreEntries) {
    let ignored;
    if (git) {
      const check = gitIn(target, ["check-ignore", "--no-index", "-q", "--", sample]);
      if (check.error || (check.status !== 0 && check.status !== 1)) {
        fail("git_command_failed", `git check-ignore failed in ${target}: ${String(check.stderr || check.error?.message || "").trim()}`, { target, path: pattern });
      }
      ignored = check.status === 0;
    } else {
      ignored = ignoreListed(target, pattern);
    }
    if (ignored) continue;
    report.ignored.push(pattern);
    if (!dryRun) appendLine(join(target, ".gitignore"), pattern);
  }
  return report;
}

/**
 * Re-assert the local merge drivers declared in `.gitattributes`, and say what
 * was found. Git reads `merge.<name>.driver` from a config file and never from
 * the tree, on purpose -- a driver is a command git would run -- so a clone
 * starts without local drivers even when `.gitattributes` declares them.
 * Defining only the declared managed drivers on every command keeps each checkout
 * protected without mutating `.gitattributes`. Nothing here throws: a checkout
 * whose git config cannot be written still runs its command.
 */
// governs: B-87833ded
export function ensureMergeDriver(target) {
  const attributes = join(target, ".gitattributes");
  if (!existsSync(attributes)) return "undeclared";
  const lines = readFileSync(attributes, "utf8").split(/\r?\n/);
  const declared = MANAGED_MERGE_DRIVERS.filter((driver) => lines.some(driver.matchesEnsure));
  if (!declared.length) return "undeclared";
  let defined = false;
  let unwritable = false;
  for (const driver of declared) {
    const current = gitIn(target, ["config", "--local", "--get", driver.configKey]);
    if (current.status === 0 && current.stdout.trim() === driver.driverValue) continue;
    const set = gitIn(target, ["config", "--local", driver.configKey, driver.driverValue]);
    if (set.error || set.status !== 0) unwritable = true;
    else defined = true;
  }
  if (unwritable) return "unwritable";
  return defined ? "defined" : "unchanged";
}

/**
 * The `<major>.<minor>.<patch>` a bundle's identity names, or null for a
 * bundle with none, an unreadable one, or another form: no stamp is then
 * written, and the load-time guard skips the version comparison rather
 * than refusing an install for a stamp it could not have written.
 */
// governs: B-0d0d972a, B-aeafff2c
export function bundleVersion(files) {
  const raw = files[".gdd-controller/manifests/bundle.json"];
  if (raw === undefined) return null;
  let manifest;
  try {
    manifest = JSON.parse(asBuffer(raw).toString("utf8"));
  } catch {
    return null;
  }
  return typeof manifest?.version === "string" && /^\d+\.\d+\.\d+$/.test(manifest.version) ? manifest.version : null;
}

/**
 * Record in `.gdd/context.json` the version this install wrote, so a later
 * command can tell a controller from another version (a line merge) apart
 * from the one installed here. A bundle with no identity leaves the stamp
 * as it was; the same version already stamped writes nothing.
 */
// governs: B-0d0d972a, B-aeafff2c
export function stampInstalledVersion(target, version, { dryRun = false } = {}) {
  if (!version) return { installed_version: null, stamp: "unchanged" };
  const path = paths.context(target);
  let current = {};
  if (existsSync(path)) {
    try {
      current = readJson(path);
    } catch (error) {
      fail("unreadable_state", `${relative(target, path)} is not readable JSON: ${error.message}`, { path });
    }
  }
  if (current.installed_version === version) return { installed_version: version, stamp: "unchanged" };
  if (!dryRun) {
    writeAtomicBytes(path, Buffer.from(`${JSON.stringify({ ...current, installed_version: version }, null, 2)}\n`));
  }
  return { installed_version: version, stamp: "written" };
}

/**
 * Write the root shortcut into `target` from `processRoot`, under the same
 * rule `installFiles` applies: absent or GDD's own is written, anything else
 * is left and reported. `init` uses this; `install` gets the same files
 * through the bundle.
 */
// governs: B-28cc5a0d, B-f487245e
export function installShortcuts(target, processRoot, { dryRun = false } = {}) {
  return installFiles(target, readShortcuts(processRoot), { dryRun });
}

// governs: none
function asBuffer(value) {
  return Buffer.isBuffer(value) ? value : Buffer.from(String(value), "utf8");
}
