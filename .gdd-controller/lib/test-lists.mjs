// Process designer: Rodney Willis
// Runner-listed tests: the closed output forms a `.gdd/tests.json` entry's
// `list_command` may print, the comment markers its `verifies:` anchors use,
// and the presets `gdd test configure --preset` fills an entry from. A preset
// is data only. Each parser yields `{ id, file, name, line }` records, or
// refuses `test_selection_unavailable` with a `details.reason` from a closed
// set; nothing is inferred from output that matched no accepted form.
import { realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { escapesRoot, fail, posixRelative } from "./core.mjs";
import { pathMatches } from "./audit.mjs";
import { verifiesNoneReason } from "./declarations.mjs";

// governs: B-a8e486b2, B-913da929
export const LIST_FORMATS = new Set(["pytest-collect", "vitest-json", "playwright-json", "gdd-list"]);
// governs: B-913da929
export const COMMENT_MARKERS = new Set(["#", "//", "--"]);

/** Every field an entry with `list_command` needs; explicit flags override single fields. */
// governs: B-913da929
export const TEST_PRESETS = Object.freeze({
  pytest: Object.freeze({
    list_command: "python -m pytest --rootdir=. --collect-only -q {files}",
    list_format: "pytest-collect",
    command: "python -m pytest --rootdir=. --junitxml={junit} {ids}",
    comment: "#",
    results: "junit",
  }),
  vitest: Object.freeze({
    list_command: "npx vitest list --json {files}",
    list_format: "vitest-json",
    command: "npx vitest run --reporter=junit --outputFile={junit} {files} -t {names}",
    comment: "//",
    results: "junit",
  }),
  playwright: Object.freeze({
    list_command: "npx playwright test --list --reporter=json {files}",
    list_format: "playwright-json",
    command: "PLAYWRIGHT_JUNIT_OUTPUT_NAME={junit} npx playwright test --reporter=junit {ids}",
    comment: "//",
    results: "junit",
  }),
});

// `path::name` or `path::Class::name`, with an optional `[param]` suffix.
// governs: B-a8e486b2
const PYTEST_ID = /^(?<file>[^\s:][^:]*)::(?:[\p{L}_][\p{L}\p{N}_]*::)?(?<name>[\p{L}_][\p{L}\p{N}_]*(?:\[.*\])?)$/u;
// The trailing line of `pytest --collect-only -q`.
// governs: B-a8e486b2
const PYTEST_SUMMARY = /^(?:\d+(?:\/\d+)? tests? collected|no tests collected)(?: \(\d+ deselected\))? in \d+(?:\.\d+)?s(?: \(\d+(?::\d+)+\))?$/;
// governs: B-a8e486b2
const GDD_LIST_KEYS = ["file", "id", "line", "name"];

/** Refuse with a closed `details.reason`; the entry's pattern and format are always named. */
// governs: B-a8e486b2
function refuse(entry, reason, message, extra = {}) {
  fail("test_selection_unavailable", message, { reason, pattern: entry.pattern, list_format: entry.list_format, ...extra });
}

/**
 * The repository-relative path a listed file names. An absolute path is read
 * against the workspace or its real path, since runners print either; any
 * path outside the workspace or not matching the entry's pattern refuses
 * `list_outside_pattern`.
 */
// governs: B-a8e486b2
function listedFile(workspace, entry, raw, where) {
  let file = String(raw);
  if (isAbsolute(file)) {
    const roots = [workspace, realpathSync(workspace)];
    const relative = roots.map(root => posixRelative(root, file)).find(rel => !escapesRoot(rel));
    file = relative ?? file;
  }
  file = file.replace(/^\.\//, "");
  const segments = file.split("/");
  if (!file || isAbsolute(file) || escapesRoot(file) || segments.some(segment => segment === "" || segment === "." || segment === "..")
    || !pathMatches(entry.pattern, file)) {
    refuse(entry, "list_outside_pattern", `listed test file ${raw} is not inside the workspace under ${entry.pattern}`, { file: String(raw), ...where });
  }
  return file;
}

/** Output lines with their 1-based numbers; a final newline does not add a line. */
// governs: B-a8e486b2
function numberedLines(stdout) {
  const lines = String(stdout).split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines.map((text, index) => ({ text, line: index + 1 }));
}

/** `pytest --collect-only -q`: one node id per line, blank lines, then one summary line. */
// governs: B-a8e486b2
function parsePytestCollect(workspace, entry, stdout) {
  const records = [];
  let summarized = false;
  for (const { text, line } of numberedLines(stdout)) {
    if (!text.trim()) continue;
    const match = summarized ? null : PYTEST_ID.exec(text);
    if (match) {
      const file = listedFile(workspace, entry, match.groups.file, { line });
      records.push({ id: text, file, name: match.groups.name, line: null, source_line: line });
    } else if (!summarized && PYTEST_SUMMARY.test(text)) {
      summarized = true;
    } else {
      refuse(entry, "list_unreadable", `list output line ${line} is not a pytest node id or summary line`, { line, text });
    }
  }
  return records;
}

/** Parse the whole output as one JSON value, refusing `list_unreadable` when it is not one. */
// governs: B-a8e486b2
function parseJsonOutput(entry, stdout) {
  try {
    return JSON.parse(String(stdout));
  } catch (error) {
    refuse(entry, "list_unreadable", `list output is not one JSON value: ${error.message}`, { line: null });
  }
}

/** True for a plain JSON object. */
// governs: none
function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** `vitest list --json`: one array of objects with string `name` and `file`. */
// governs: B-a8e486b2
function parseVitestJson(workspace, entry, stdout) {
  const value = parseJsonOutput(entry, stdout);
  if (!Array.isArray(value)) refuse(entry, "list_unreadable", "vitest list output is not a JSON array", { line: null, location: "" });
  return value.map((item, index) => {
    const location = `[${index}]`;
    if (!isObject(item) || typeof item.name !== "string" || !item.name || typeof item.file !== "string" || !item.file) {
      refuse(entry, "list_unreadable", `vitest list item ${location} needs a string name and file`, { line: null, location });
    }
    const file = listedFile(workspace, entry, item.file, { location });
    return { id: `${file}::${item.name}`, file, name: item.name, line: null, location };
  });
}

/**
 * `playwright test --list --reporter=json`: specs nested under `suites`, each
 * with string `title`, string `file` and integer `line`. Spec files are read
 * against `config.rootDir` when the report names one. A top-level suite is a
 * file; the titled suites below it are `describe` blocks, and a spec's name
 * is their titles and its own joined by ` › `, as Playwright's JUnit reporter
 * names its testcase. A report that carries errors is not a complete listing.
 */
// governs: B-a8e486b2
function parsePlaywrightJson(workspace, entry, stdout) {
  const report = parseJsonOutput(entry, stdout);
  if (!isObject(report) || !Array.isArray(report.suites)) refuse(entry, "list_unreadable", "playwright list output is not a JSON report with suites", { line: null, location: "" });
  if (report.errors !== undefined && (!Array.isArray(report.errors) || report.errors.length)) {
    refuse(entry, "list_unreadable", "playwright list output reports errors", { line: null, location: "errors" });
  }
  const rootDir = isObject(report.config) && typeof report.config.rootDir === "string" && isAbsolute(report.config.rootDir) ? report.config.rootDir : null;
  const records = [];
  const walk = (suites, path, titles) => suites.forEach((suite, index) => {
    const location = `${path}[${index}]`;
    if (!isObject(suite) || (suite.specs !== undefined && !Array.isArray(suite.specs)) || (suite.suites !== undefined && !Array.isArray(suite.suites))
      || (titles && suite.title !== undefined && typeof suite.title !== "string")) {
      refuse(entry, "list_unreadable", `playwright suite ${location} is not a suite`, { line: null, location });
    }
    // An anonymous describe adds no title, as in Playwright's own title path.
    const describes = titles ? [...titles, ...(suite.title ? [suite.title] : [])] : [];
    (suite.specs ?? []).forEach((spec, specIndex) => {
      const at = `${location}.specs[${specIndex}]`;
      if (!isObject(spec) || typeof spec.title !== "string" || typeof spec.file !== "string" || !spec.file || !Number.isInteger(spec.line) || spec.line < 1) {
        refuse(entry, "list_unreadable", `playwright spec ${at} needs a string title, string file and positive integer line`, { line: null, location: at });
      }
      const raw = isAbsolute(spec.file) || !rootDir ? spec.file : join(rootDir, spec.file);
      const file = listedFile(workspace, entry, raw, { location: at });
      records.push({ id: `${file}:${spec.line}`, file, name: [...describes, spec.title].join(" › "), line: spec.line, location: at });
    });
    walk(suite.suites ?? [], `${location}.suites`, describes);
  });
  walk(report.suites, "suites", null);
  return records;
}

/** `gdd-list`: NDJSON, exactly `id`, `file`, `name` and `line` per object. */
// governs: B-a8e486b2
function parseGddList(workspace, entry, stdout) {
  return numberedLines(stdout).map(({ text, line }) => {
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      refuse(entry, "list_unreadable", `list output line ${line} is not a JSON object`, { line, text });
    }
    const keys = isObject(value) ? Object.keys(value).sort() : [];
    if (JSON.stringify(keys) !== JSON.stringify(GDD_LIST_KEYS) || typeof value.id !== "string" || !value.id
      || typeof value.file !== "string" || typeof value.name !== "string" || !value.name
      || !(value.line === null || (Number.isInteger(value.line) && value.line >= 1))) {
      refuse(entry, "list_unreadable", `list output line ${line} needs exactly a string id, file and name and an integer or null line`, { line, text });
    }
    const file = listedFile(workspace, entry, value.file, { line });
    return { id: value.id, file, name: value.name, line: value.line, source_line: line };
  });
}

// governs: B-a8e486b2
const PARSERS = { "pytest-collect": parsePytestCollect, "vitest-json": parseVitestJson, "playwright-json": parsePlaywrightJson, "gdd-list": parseGddList };

/**
 * The tests `entry`'s list command printed, as `{ id, file, name, line }` in
 * output order. A line or item the format does not accept refuses
 * `list_unreadable`, a file outside the workspace or pattern refuses
 * `list_outside_pattern`, and a repeated id refuses `id_duplicate`.
 */
// governs: B-a8e486b2
export function parseTestList(workspace, entry, stdout) {
  const parser = PARSERS[entry.list_format];
  if (!parser) refuse(entry, "list_unreadable", `unknown list format ${entry.list_format}`, { line: null });
  const parsed = parser(workspace, entry, stdout);
  const seen = new Set();
  return parsed.map(({ source_line, location, ...record }) => {
    if (seen.has(record.id)) {
      refuse(entry, "id_duplicate", `listed test id ${record.id} appears more than once`, { id: record.id, ...(source_line ? { line: source_line } : { location }) });
    }
    seen.add(record.id);
    return record;
  });
}

/** Escape text for use inside a regular expression. */
// governs: none
function literal(text) {
  return String(text).replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
}

/**
 * The definition lines a name may have in `lines`, for the anchor marker the
 * entry uses: `def <name>` for `#` (pytest, without a `[param]` suffix), and
 * a string literal equal to the title as the first argument of `test(` or
 * `it(` for `//`. `--` has no definition form, so it finds nothing.
 */
// governs: B-94be1e29
function definitionMatches(lines, comment, name) {
  const pattern = comment === "#" ? new RegExp(`^(\\s*)(?:async\\s+)?def\\s+${literal(name.replace(/\[.*\]$/s, ""))}\\s*\\(`)
    : comment === "//" ? new RegExp(`(?:^|[^\\w$.])(test|it)\\s*\\(\\s*(['"\`])${literal(name)}\\2`) : null;
  if (!pattern) return [];
  return lines.flatMap((text, index) => {
    const match = pattern.exec(text);
    if (!match) return [];
    const column = comment === "#" ? match[1].length + 1 : match.index + match[0].indexOf(match[1]) + 1;
    return [{ line: index + 1, column }];
  });
}

/**
 * Where a listed test is defined in `text`, as `{ line, column }`, or
 * `{ reason }` when it is unlocated. A reported line is used when the file
 * has it; otherwise the name must have exactly one definition line, so a
 * test is never matched by guessing: none is `definition_not_found` and more
 * than one is `definition_ambiguous`. A vitest name is its suite path joined
 * by ` > `, so when the whole name has no definition its final title is
 * looked up the same way.
 */
// governs: B-94be1e29
export function locateListedTest(text, entry, record) {
  const lines = String(text).split(/\r?\n/);
  if (record.line !== null) {
    const at = lines[record.line - 1];
    if (at === undefined || !at.trim()) return { reason: "definition_not_found" };
    return { line: record.line, column: at.length - at.trimStart().length + 1 };
  }
  let found = definitionMatches(lines, entry.comment, record.name);
  if (!found.length && entry.list_format === "vitest-json" && record.name.includes(" > ")) {
    found = definitionMatches(lines, entry.comment, record.name.split(" > ").at(-1));
  }
  if (found.length > 1) return { reason: "definition_ambiguous" };
  return found[0] ?? { reason: "definition_not_found" };
}

/**
 * The `verifies:` anchors on the contiguous lines directly above a
 * definition, each starting after whitespace with the entry's comment
 * marker, in the existing anchor grammar: a behavior id list, or one
 * `none — <reason>` of at least twenty characters. Anything else on such a
 * line, an exemption beside ids, or two exemptions is `malformed`.
 */
// governs: B-94be1e29
export function listedAnchors(text, comment, line) {
  const lines = String(text).split(/\r?\n/);
  const form = new RegExp(`^\\s*${literal(comment)}\\s*verifies:(.*)$`);
  const verifies = new Set();
  const none = [];
  const malformed = [];
  for (let index = line - 2; index >= 0; index -= 1) {
    const match = form.exec(lines[index]);
    if (!match) break;
    const value = match[1].trim();
    const reason = verifiesNoneReason(value);
    if (/^B-[0-9a-f]{8}(?:\s*,\s*B-[0-9a-f]{8})*$/.test(value)) for (const id of value.match(/B-[0-9a-f]{8}/g)) verifies.add(id);
    else if (reason?.ok) none.push({ line: index + 1, text: lines[index].trim(), reason: reason.reason });
    else malformed.push({ line: index + 1, text: lines[index].trim() });
  }
  if (verifies.size || none.length > 1) malformed.push(...none.map(item => ({ line: item.line, text: item.text })));
  const none_reason = !verifies.size && none.length === 1 ? none[0].reason : null;
  const annotation = verifies.size ? "behaviors" : none_reason ? "none" : "unannotated";
  return { verifies: [...verifies].sort(), annotation, none_reason, malformed: malformed.sort((a, b) => a.line - b.line) };
}

/**
 * Whether a JUnit testcase reports `site`. pytest writes the node id as a
 * dotted module `classname` (plus the class) and the final id segment as
 * `name`; every other format reports the file, or a path ending at it, as
 * `file` or `classname`, and the listed name as `name`.
 */
// governs: B-94be1e29
function reportsSite(point, site, format) {
  if (format === "pytest-collect") {
    const parts = site.listed_id.split("::");
    const classname = [parts[0].replace(/\.py$/, "").replaceAll("/", "."), ...parts.slice(1, -1)].join(".");
    return point.classname === classname && point.title === parts.at(-1);
  }
  const file = point.file ?? point.classname;
  return typeof file === "string" && !!file && (file === site.path || site.path.endsWith("/" + file.replace(/^\.\//, ""))) && point.title === site.title;
}

/**
 * One binding per reported instance, matched to a selected listed test by its
 * id rather than a source position. Only a valid complete report binds; a
 * testcase that reports no selected test, or more than one, stays an unbound
 * instance and credits no behavior.
 */
// governs: B-94be1e29
export function bindListedResults(points, sites, format, { report_validity, completion } = {}) {
  return points.map((point) => {
    const unbound = (status, reason, candidates = []) => ({ ...point, binding: { status, reason, candidates, source: null } });
    if (report_validity !== "valid" || completion !== "complete") return unbound("invalid", "report is not valid and complete");
    if (point.kind !== "test") return unbound("unavailable", "a container reports no listed test");
    const matches = sites.filter(site => reportsSite(point, site, format));
    const candidates = matches.map(site => site.listed_id);
    if (matches.length > 1) return unbound("ambiguous", "the testcase reports more than one selected listed test", candidates);
    if (!matches.length) return unbound("unavailable", "the testcase reports no selected listed test");
    const site = matches[0];
    return { ...point, binding: { status: "bound", reason: "listed test id", candidates,
      source: { path: site.path, line: site.line, column: site.column, verifies: [...site.verifies], annotation: site.annotation, none_reason: site.none_reason, listed_id: site.listed_id } } };
  });
}
