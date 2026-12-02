// Process designer: Rodney Willis
//
// `gdd quality` reclassifies one ripwire --quality-delta report. Ripwire's
// own exit code is not this command's. A quality-delta clone row names only
// the first-sorting member in `p` (ripwire's own contract: omitted, never
// faked, when none resolves) and the whole group as `members` plus `tokens`.
// `ripwire --clones` reports that same pair with every member path. This
// module reads those paths so a clone between product source and a review
// file stays inside the gate. It does not pass --scope, --quality-ack, or
// any acknowledgement through, and it writes nothing.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fail } from "./core.mjs";
import { resolveWindowsCommand } from "./models.mjs";
import { runGit } from "./refstore.mjs";

// governs: B-62dcae92
const CONTROLLER_GOAL_BASENAMES = new Set(["graph.json", "goal.json", "events.jsonl", "goal.md", "registry.json"]);
// A revision end. It cannot start with `-`, so git never reads it as a flag.
// governs: B-62dcae92
const RANGE_END = /^[A-Za-z0-9][A-Za-z0-9._/@^{}~-]*$/;

// governs: none
function normalizeSlashes(value) {
  let text = String(value).replaceAll("\\", "/");
  if (text.startsWith("./")) text = text.slice(2);
  return text;
}

/** A ripwire locator `path:line` or `path:line-line` as the file it names. */
// governs: none
export function locatorFile(locator) {
  return normalizeSlashes(locator).replace(/:(\d+)(?:-\d+)?$/, "");
}

/** A git path, unchanged apart from slash and `./` form. A `:line` suffix is a locator, not a git name. */
// governs: none
export function gitPath(path) {
  return normalizeSlashes(path);
}

// governs: B-62dcae92
export function isControllerGoalFile(path) {
  const parts = gitPath(path).split("/");
  const base = parts.at(-1);
  if (!CONTROLLER_GOAL_BASENAMES.has(base)) return false;
  for (let index = 0; index < parts.length - 1; index += 1) {
    if (parts[index] === ".gdd" && parts[index + 1] === "goals") return true;
  }
  return false;
}

/** A directory component equal to `reviews`. `reviews.md`, `reviews-archive`, and `Reviews` do not match. */
// governs: B-62dcae92
export function isReviewsPath(path) {
  const parts = gitPath(path).split("/");
  return parts.slice(0, -1).includes("reviews");
}

/**
 * `A..B`, both ends non-empty and each a single revision. Anything else,
 * including `A...B`, refuses `invalid_value`. `null` is the omitted flag:
 * the working tree against HEAD.
 */
// governs: B-62dcae92
export function parseQualityRange(value) {
  if (value === null || value === undefined) return null;
  const text = String(value);
  const parts = text.split("..");
  if (text.includes("...") || parts.length !== 2 || parts.some((end) => !RANGE_END.test(end))) {
    fail("invalid_value", "--range takes A..B, both ends non-empty; any other spelling is refused", { flag: "range", value: text });
  }
  return { from: parts[0], to: parts[1] };
}

// governs: none
function knownGating(value) {
  return value === true || value === false || value === 0 || value === 1 || value === "0" || value === "1";
}

// governs: B-62dcae92
function isGating(row) {
  return row.gating === true || row.gating === 1 || row.gating === "1";
}

// governs: none
function knownLocators(value) {
  if (typeof value === "string") return true;
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

// governs: none
function knownTokens(value) {
  if (typeof value === "number") return Number.isFinite(value);
  return typeof value === "string" && /^[0-9]+$/.test(value);
}

// governs: none
function refuseReport(message) {
  fail("quality_report_unreadable", message, {});
}

/** The quality-delta JSON object, or `quality_report_unreadable`. Only `r` is the row list. */
// governs: B-62dcae92
export function parseReport(stdout) {
  if (typeof stdout !== "string" || stdout.trim() === "") refuseReport("ripwire --quality-delta did not write a JSON report");
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    refuseReport("ripwire --quality-delta did not write a JSON report");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed) || !Array.isArray(parsed.r)) {
    refuseReport("ripwire --quality-delta JSON has no row list");
  }
  parsed.r.forEach((row, index) => {
    if (row === null || typeof row !== "object" || Array.isArray(row)) refuseReport(`row ${index} is not an object`);
    if (typeof row.kind !== "string" || row.kind === "") refuseReport(`row ${index} has no kind`);
    if (Object.hasOwn(row, "p") && !knownLocators(row.p)) refuseReport(`row ${index} path is not a string or a list of strings`);
    if (Object.hasOwn(row, "members") && typeof row.members !== "string") refuseReport(`row ${index} members is not a string`);
    if (typeof row.members === "string" && !knownTokens(row.tokens)) refuseReport(`row ${index} clone row has no token count`);
    if (Object.hasOwn(row, "gating") && !knownGating(row.gating)) refuseReport(`row ${index} gating value is not a recognized form`);
  });
  return parsed;
}

// governs: none
function locatorsOf(row) {
  if (!Object.hasOwn(row, "p")) return [];
  const values = Array.isArray(row.p) ? row.p : [row.p];
  return values.map((value) => normalizeSlashes(value)).filter((value) => value !== "");
}

// governs: none
function decodeXml(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (whole, entity) => {
    if (entity === "amp") return "&";
    if (entity === "lt") return "<";
    if (entity === "gt") return ">";
    if (entity === "quot") return "\"";
    if (entity === "apos") return "'";
    const code = entity.startsWith("#x") ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
    if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) return whole;
    return String.fromCodePoint(code);
  });
}

// governs: none
function attr(text, name) {
  const match = new RegExp(`(?:^|[\\s])${name}="([^"]*)"`).exec(text);
  return match ? decodeXml(match[1]) : null;
}

/**
 * Clone groups from `ripwire --clones` XML. `null` when the text is not
 * that form. An empty `<clones>` element is a readable report with no groups.
 */
// governs: none
export function parseCloneGroups(xml) {
  if (typeof xml !== "string") return null;
  const stripped = xml.replace(/<!--[\s\S]*?-->/g, "");
  if (!stripped.includes("<clones")) return null;
  const groups = [];
  for (const match of stripped.matchAll(/<group\b([^>]*)>([\s\S]*?)<\/group>/g)) {
    const tokens = attr(match[1], "tokens");
    if (tokens === null || !knownTokens(tokens)) return null;
    const members = [];
    for (const file of match[2].matchAll(/<f\b([^>]*)\/?>/g)) {
      const name = attr(file[1], "n");
      const locator = attr(file[1], "p");
      if (name === null || locator === null) return null;
      members.push({ name, locator: normalizeSlashes(locator) });
    }
    groups.push({ tokens, members });
  }
  const opened = stripped.match(/<group\b/g);
  if ((opened?.length ?? 0) !== groups.length) return null;
  return groups;
}

// governs: none
function sameNames(members, group) {
  const left = members.split(" | ").map((name) => name.trim()).filter((name) => name !== "").sort();
  const right = group.members.map((member) => member.name).sort();
  return left.length === right.length && left.every((name, index) => name === right[index]);
}

/**
 * Every member file of the one clone group that carries this row's token
 * count, member names, and printed locator. `unresolved` when the row is a
 * clone and that group is not exactly one: the row then stays inside the gate.
 */
// governs: B-62dcae92
export function memberPaths(row, groups) {
  const printed = locatorsOf(row);
  const printedFiles = [...new Set(printed.map(locatorFile).filter((path) => path !== ""))];
  if (typeof row.members !== "string") return { paths: printedFiles, unresolved: false };
  if (!Array.isArray(groups)) return { paths: printedFiles, unresolved: true };
  const matches = groups.filter((group) => String(group.tokens) === String(row.tokens) && sameNames(row.members, group)
    && (printed.length === 0 || printed.some((locator) => group.members.some((member) => member.locator === locator))));
  if (matches.length !== 1) return { paths: printedFiles, unresolved: true };
  return { paths: [...new Set(matches[0].members.map((member) => locatorFile(member.locator)).filter((path) => path !== ""))], unresolved: false };
}

// governs: B-62dcae92
function ineligible(path, changed) {
  if (isControllerGoalFile(path)) return true;
  return isReviewsPath(path) && !changed.has(path);
}

/**
 * Annotate each row. A row is outside the gate only when it names at least
 * one path and every path is ineligible. `changed` holds the git paths that
 * differ between the two ends, plus untracked working-tree paths when the
 * comparison is against HEAD.
 */
// governs: B-62dcae92
export function classifyRows(rows, changed, groups) {
  const annotated = rows.map((row) => {
    const { paths, unresolved } = memberPaths(row, groups);
    const outside = !unresolved && paths.length > 0 && paths.every((path) => ineligible(path, changed));
    return {
      ...row,
      outside_the_gate: outside,
      informational: row.kind === "short-horizon-churn",
      paths,
      ...(unresolved ? { member_paths_unresolved: true } : {}),
    };
  });
  const gating = annotated.filter((row) => isGating(row) && !row.informational && row.outside_the_gate === false).length;
  return { rows: annotated, gating };
}

// governs: B-62dcae92
export function renderQuality({ ran, range, gating, rows }) {
  if (ran === false) return "the comparison did not run\n";
  const lines = [`range: ${range ?? "working tree..HEAD"}`, `gating: ${gating}`];
  for (const row of rows) {
    const shown = row.p === undefined ? "" : Array.isArray(row.p) ? row.p.join(", ") : String(row.p);
    lines.push(`${row.kind}${shown === "" ? "" : ` ${shown}`}${row.outside_the_gate ? " outside the gate" : ""}${row.informational ? " informational" : ""}`);
  }
  return `${lines.join("\n")}\n`;
}

// governs: B-a5c639c1
function gitText(workspace, args) {
  const result = runGit(workspace, args, { trim: false });
  if (!result.ok) {
    const detail = result.stderr.trim();
    fail("quality_diff_unreadable", `could not read the changed paths${detail ? `: ${detail.slice(0, 500)}` : ""}`, {});
  }
  return result.stdout;
}

// governs: none
function nulPaths(stdout) {
  return stdout.split("\0").filter((path) => path !== "").map(gitPath);
}

/** Paths that differ between the two ends. Untracked working-tree files count as changed. */
// governs: B-62dcae92
export function changedPaths(workspace, range) {
  const diff = ["diff", "--name-only", "--no-renames", "-z"];
  const stdout = range ? gitText(workspace, [...diff, range.from, range.to]) : gitText(workspace, [...diff, "HEAD"]);
  const paths = new Set(nulPaths(stdout));
  if (!range) {
    for (const path of nulPaths(gitText(workspace, ["ls-files", "--others", "--exclude-standard", "-z"]))) paths.add(path);
  }
  return paths;
}

// governs: none
function defaultSpawn(command, args, cwd) {
  const resolved = resolveWindowsCommand(command);
  return spawnSync(resolved.file, [...resolved.prefix, ...args], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

// governs: B-62dcae92
function readQualityDelta(workspace, range, spawn) {
  const args = [".", range ? `--quality-delta=${range.from}..${range.to}` : "--quality-delta", "--json"];
  const result = spawn(commandName(), args, workspace);
  if (result.error?.code === "ENOENT") return { absent: true };
  if (result.error) refuseReport(`ripwire could not be run: ${result.error.message}`);
  return { absent: false, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

// governs: none
function commandName() {
  return "ripwire";
}

// governs: none
function readCloneXml(cwd, spawn) {
  const result = spawn(commandName(), [".", "--clones"], cwd);
  if (result.error) refuseReport(`ripwire --clones could not be run: ${result.error.message}`);
  return result.stdout ?? "";
}

// governs: B-a5c639c1
function materialize(workspace, rev) {
  const root = mkdtempSync(join(tmpdir(), "gdd-quality-"));
  const tree = join(root, "tree");
  mkdirSync(tree);
  const tarPath = join(root, "tree.tar");
  const archived = runGit(workspace, ["archive", "--format=tar", "-o", tarPath, rev], { trim: false });
  const extracted = archived.ok
    ? spawnSync("tar", ["-x", "-f", "tree.tar", "-C", "tree"], { cwd: root, encoding: "utf8" })
    : null;
  if (!extracted || extracted.error || extracted.status !== 0) {
    rmSync(root, { recursive: true, force: true });
    const detail = (archived.stderr || extracted?.stderr || extracted?.error?.message || "").trim();
    fail("quality_diff_unreadable", `could not read revision ${rev}${detail ? `: ${detail.slice(0, 500)}` : ""}`, { revision: rev });
  }
  return { root, tree };
}

// governs: B-62dcae92
function absentResult(range) {
  const shown = range ? `${range.from}..${range.to}` : null;
  const body = { ran: false, range: shown, gating: 0, rows: [] };
  return {
    ok: true, command: "quality", ran: false, range: shown, gating: 0, process_exit: 0, rows: [],
    message: "the comparison did not run", render: renderQuality(body),
  };
}

/**
 * One comparison. `spawn(command, args, cwd)` defaults to `ripwire` on PATH.
 * Absent ripwire exits 0 and says the comparison did not run. A product row
 * ripwire marked gating exits 2 unless it is short-horizon-churn, which is
 * informational. Ripwire's exit code is ignored.
 */
// governs: B-62dcae92
export function runQuality({ workspace, range, spawn = defaultSpawn }) {
  const ends = parseQualityRange(range);
  const read = readQualityDelta(workspace, ends, spawn);
  if (read.absent) return absentResult(ends);
  let parsed;
  try {
    parsed = parseReport(read.stdout);
  } catch (error) {
    if (error?.code === "quality_report_unreadable" && read.stderr.trim() !== "") {
      refuseReport(`${error.message}: ${read.stderr.trim().slice(0, 500)}`);
    }
    throw error;
  }
  const changed = changedPaths(workspace, ends);
  const needsClones = parsed.r.some((row) => typeof row.members === "string");
  let root = null;
  try {
    let groups = null;
    if (needsClones) {
      const cwd = ends ? (root = materialize(workspace, ends.to)).tree : workspace;
      groups = parseCloneGroups(readCloneXml(cwd, spawn));
      if (groups === null) refuseReport("ripwire --clones did not write a clone report");
    }
    const classified = classifyRows(parsed.r, changed, groups);
    const shown = ends ? `${ends.from}..${ends.to}` : null;
    const body = { ran: true, range: shown, gating: classified.gating, rows: classified.rows };
    return {
      ok: true, command: "quality", ran: true, range: shown, gating: classified.gating,
      process_exit: classified.gating > 0 ? 2 : 0, rows: classified.rows, render: renderQuality(body),
    };
  } finally {
    if (root) rmSync(root.root, { recursive: true, force: true });
  }
}
