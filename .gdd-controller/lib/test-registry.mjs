// Process designer: Rodney Willis
// The goal test registry: the tests one goal requires, their status and the
// history behind each. This module reads the file, builds entries, plans a run
// from them and scores a recorded run back onto them; gdd.mjs owns the commands
// and writes the file inside a GoalTx. See "Goal test registry" in
// controller/command-contract.md.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { listTrackedOrUnignoredFiles, readTestPaths, repoAnchorReferenceRows, splitRepoJsTsFiles, testPathMatcher } from "./anchors.mjs";
import { pathMatches } from "./audit.mjs";
import { ControllerError, existsSync, fail, fingerprint, lf, paths, readJson } from "./core.mjs";
import { decodeWithoutLoss, withoutAnchorLines } from "./declarations.mjs";
import { gitProcessEnv } from "./refstore.mjs";
import { validateAgainst } from "./schema.mjs";
import { assignTestFiles, readTestsConfig, registrationKey, scannedTestFiles, selectListedTests, targetedNames, testRegistrationsIn, unprovedRegistrationFiles } from "./testruns.mjs";

// governs: none
const SCHEMA = "test-registry.schema.json";
/** The shortest reason an agent may give for an empty selection or a move to PENDING. */
// governs: B-e7ec0f67
export const REGISTRY_REASON_MIN = 20;
/** How many rows of a large registry goal.md prints; registry.json holds the rest. */
// governs: B-e7ec0f67
const RENDERED_ROWS = 200;
// governs: none
const NO_DETAIL = Object.freeze({ reason: null, behaviors: [], paths: [], attribution: null });

// governs: none
function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

/** sha256 of a file's text with CRLF read as LF, so a checkout's line endings alone change no digest. */
// governs: B-286bcaf4, B-1d059360
function fileSha256(text) {
  return sha256(lf(text));
}

/**
 * The digest a test file's PASS is held to: the file with its whole-line
 * `governs:`/`verifies:` comments removed, so a commit that only adds, moves
 * or removes those lines leaves the pass standing. A file outside JS/TS, or
 * one the lexer cannot read, digests as its whole text.
 */
// governs: B-1d059360
function testFileSha256(text, path) {
  return sha256(withoutAnchorLines(path, lf(text)) ?? lf(text));
}

/** A test's or group's fixed id: the same across revisions and worktrees. */
// governs: B-e7ec0f67, B-286bcaf4
export function entryIdFor(identity) {
  return "T-" + fingerprint(identity).slice(0, 8);
}

/** The compact reference every summary cites instead of copying entries. */
// governs: B-286bcaf4
function registryDigest(registry) {
  return fingerprint({ entries: registry.entries, removed: registry.removed });
}

/** The file bytes the controller stores, so the event's fingerprint is of exactly these. */
// governs: B-286bcaf4
function serialized(registry) {
  return JSON.stringify(registry, null, 2) + "\n";
}

/** Read, in order, what a hand edit or a lost write would make wrong. */
// governs: B-286bcaf4
function registryProblem(processRoot, goalId, text) {
  let registry;
  try { registry = JSON.parse(text); } catch (error) { return { reason: "not JSON: " + error.message }; }
  const errors = validateAgainst(processRoot, SCHEMA, registry, "registry");
  if (errors.length) return { reason: "schema: " + errors.slice(0, 3).join("; ") };
  if (registry.goal_id !== goalId) return { reason: `the file names ${registry.goal_id}` };
  if (registry.digest !== registryDigest(registry)) return { reason: "its digest does not match its entries" };
  for (const entry of [...registry.entries, ...registry.removed]) {
    if (entry.entry_id !== entryIdFor(entry.identity)) return { reason: `${entry.entry_id} does not match its identity` };
    if (entry.history.at(-1).to !== entry.status) return { reason: `${entry.entry_id}'s status is not its last transition` };
  }
  return { registry };
}

/**
 * The registry as `missing`, `available` or `unreadable`. The newest event
 * carrying a `registry_fingerprint` must name these exact bytes, so a hand edit,
 * or a file deleted after a write, is unreadable rather than a registry.
 */
// governs: B-286bcaf4
export function readRegistry(workspace, processRoot, goalId, events) {
  const cited = events.findLast((event) => event.payload?.registry_fingerprint)?.payload.registry_fingerprint ?? null;
  const path = paths.registry(workspace, goalId);
  if (!existsSync(path)) return cited ? { state: "unreadable", reason: "the file is gone though the goal's events record one" } : { state: "missing" };
  let text;
  try { text = readFileSync(path, "utf8"); } catch (error) { return { state: "unreadable", reason: error.message }; }
  const { registry, reason } = registryProblem(processRoot, goalId, text);
  if (reason) return { state: "unreadable", reason };
  if (fileSha256(text) !== cited) return { state: "unreadable", reason: "the file is not the one the goal's newest registry event recorded" };
  return { state: "available", registry };
}

/** The refusal every subcommand that reads the file shares. */
// governs: B-286bcaf4
export function refuseUnreadable(goalId, read) {
  fail("registry_unreadable", `${goalId}'s test registry cannot be trusted: ${read.reason}`, { goal_id: goalId, reason: read.reason });
}

/** Raise the revision, recompute the digest and validate; returns what the transaction writes. */
// governs: B-e7ec0f67, B-286bcaf4
export function stageRegistry(processRoot, registry, now) {
  registry.revision += 1;
  registry.updated_at = now;
  registry.digest = registryDigest(registry);
  const errors = validateAgainst(processRoot, SCHEMA, registry, "registry");
  if (errors.length) fail("schema_violation", "the test registry would not conform to its schema", { errors });
  const text = serialized(registry);
  return { text, registry_fingerprint: sha256(text), registry_revision: registry.revision, registry_digest: registry.digest };
}

/** A registry before its first write, which stageRegistry brings to revision 1. */
// governs: B-e7ec0f67
export function emptyRegistry(goalId, now, initial_selection) {
  return { schema_version: "1.0", goal_id: goalId, revision: 0, digest: "0".repeat(64), created_at: now, updated_at: now, initial_selection, entries: [], removed: [] };
}

/** An exit-only PASS: no individual test observation stands behind it. */
// governs: B-e7ec0f67
function isExitOnlyPass(entry) {
  return entry.status === "PASS" && entry.history.at(-1).detail.attribution === "group_exit";
}

/** Counts only, for every routine record: never the entries themselves. */
// governs: B-e7ec0f67
export function registryCounts(registry) {
  const count = (status) => registry.entries.filter((entry) => entry.status === status).length;
  return {
    entries: registry.entries.length, pass: count("PASS"), pending: count("PENDING"), fail: count("FAIL"),
    exit_only: registry.entries.filter(isExitOnlyPass).length, revision: registry.revision, digest: registry.digest,
  };
}

/** The one registry tests line a brief's Gates at HEAD prints; any other wording is not a registry pass. */
// governs: B-f0d5f127
const REGISTRY_GATE_LINE = /^tests: (\d+) required, (\d+) passed, (\d+) by exit code only, (\d+) pending, (\d+) failed; registry revision \d+, digest [0-9a-f]{64}; \.gdd\/goals\/[^\s/]+\/registry\.json$/;

/**
 * Whether gate results show a passing registry: exactly one tests line, in the
 * closed registry form, every required entry passed, none pending or failed,
 * exit-only within passed, and no entry named not passing or stale at HEAD.
 * Unavailable, malformed or inconsistent results do not pass.
 */
// governs: B-f0d5f127
export function registryGatePassed(results) {
  const tests = results.filter((line) => line.startsWith("tests: "));
  if (tests.length !== 1) return false;
  const match = REGISTRY_GATE_LINE.exec(tests[0]);
  if (!match) return false;
  const [required, passed, exitOnly, pending, failed] = match.slice(1, 6).map(Number);
  return passed === required && pending === 0 && failed === 0 && exitOnly <= passed
    && !results.some((line) => line.startsWith("- not passing:") || line.startsWith("- stale at HEAD:"));
}

/** What `gdd status` says, and goal.md renders, without refusing on an unreadable file. */
// governs: B-e7ec0f67, B-286bcaf4
export function registryStatusBlock(read) {
  if (read.state === "available") return { state: "available", ...registryCounts(read.registry) };
  return read.state === "missing" ? { state: "missing" } : { state: "unreadable", reason: read.reason };
}

/** `#LINE` or `#LINE:COLUMN`: a source position, the one name a computed title leaves. */
// governs: B-947c5e1e
const POSITION_NAME = /^#(\d+)(?::(\d+))?$/;

/** The line and column a position name holds, or absence when the text is not one. */
// governs: B-947c5e1e
function parsePosition(text) {
  const found = POSITION_NAME.exec(text);
  if (!found) return null;
  return { line: Number(found[1]), column: found[2] === undefined ? null : Number(found[2]) };
}

/** How a positioned identity is written everywhere a person reads one. */
// governs: B-947c5e1e
function positionName({ line, column }) {
  return `#${line}:${column}`;
}

/** A person-readable name for an entry's test. */
// governs: B-947c5e1e
function entryLabel(entry) {
  const { identity } = entry;
  if (identity.kind === "group") return `group ${identity.entry_pattern} (${identity.files.length} files)`;
  return `${identity.file}::${identity.title ?? identity.listed_id ?? positionName(identity)}`;
}

/** One row of `test registry show` and of goal.md's Required tests table. */
// governs: B-e7ec0f67
function entryRow(entry) {
  const last = entry.history.at(-1);
  return {
    entry_id: entry.entry_id, test: entryLabel(entry), status: entry.status, source: entry.selection_source, by: last.by,
    last_cause: last.cause, reason: last.detail.reason, attribution: last.detail.attribution, run_id: last.run?.run_id ?? null,
    verifies: entry.verifies, behaviors: last.detail.behaviors, paths: last.detail.paths,
  };
}

/** The whole registry as `test registry show` lists it, with each transition's provenance. */
// governs: B-e7ec0f67
export function registryShow(registry) {
  const rows = (entries) => entries.map((entry) => ({ ...entryRow(entry), history: entry.history }));
  return { ...registryCounts(registry), initial_selection: registry.initial_selection, active: rows(registry.entries), removed: rows(registry.removed) };
}

/** The rows goal.md prints: what still needs work first, capped for a large registry. */
// governs: B-e7ec0f67
export function renderedRegistry(registry) {
  const order = { FAIL: 0, PENDING: 1, PASS: 2 };
  const sorted = [...registry.entries].sort((a, b) => order[a.status] - order[b.status]);
  return { ...registryCounts(registry), initial_selection: registry.initial_selection, rows: sorted.slice(0, RENDERED_ROWS).map(entryRow), omitted: Math.max(0, sorted.length - RENDERED_ROWS) };
}

/** What goal.md renders: read from the file alone, because the event naming it is written after the render. */
// governs: B-e7ec0f67
export function registryForRender(workspace, goalId) {
  const path = paths.registry(workspace, goalId);
  if (!existsSync(path)) return null;
  try { return { state: "available", ...renderedRegistry(JSON.parse(readFileSync(path, "utf8"))) }; }
  catch (error) { return { state: "unreadable", reason: error.message }; }
}

/** Append one transition and make the entry's status and digest agree with it. */
// governs: none
function applyTransition(entry, { now, to, cause, by, run = null, detail = {}, testDigest = entry.test_digest }) {
  entry.history.push({ at: now, from: entry.status, to, cause, by, run, detail: { ...NO_DETAIL, ...detail } });
  entry.status = to;
  entry.test_digest = testDigest;
}

/** Whether a registry identity addresses a test by source file, line and column. */
// governs: B-947c5e1e, B-8d8eff85
function isPositionedIdentity(identity) {
  return identity?.kind === "test" && identity.title === undefined && identity.listed_id === undefined;
}

/** A new PENDING entry with its first transition. */
// governs: B-e7ec0f67, B-8d8eff85
export function pendingEntry({ identity, verifies, testDigest, registrationDigest = null, source, cause, by, now, detail = {} }) {
  return {
    entry_id: entryIdFor(identity), identity, status: "PENDING", selection_source: source, verifies, test_digest: testDigest,
    ...(isPositionedIdentity(identity) ? { registration_digest: registrationDigest ?? null } : {}),
    history: [{ at: now, from: null, to: "PENDING", cause, by, run: null, detail: { ...NO_DETAIL, ...detail } }],
  };
}

/** Put an entry in the active set, or bring a removed one back with its history. */
// governs: B-e7ec0f67, B-8d8eff85
export function addEntry(registry, entry, now) {
  const active = registry.entries.find((item) => item.entry_id === entry.entry_id);
  if (active) fail("invalid_value", `${entry.entry_id} is already in the registry: ${entryLabel(active)}`, { entry_id: entry.entry_id });
  const removed = registry.removed.findIndex((item) => item.entry_id === entry.entry_id);
  if (removed === -1) { registry.entries.push(entry); return; }
  const [back] = registry.removed.splice(removed, 1);
  const last = entry.history.at(-1);
  applyTransition(back, { now, to: "PENDING", cause: last.cause, by: last.by, detail: last.detail, testDigest: entry.test_digest });
  back.verifies = entry.verifies;
  back.selection_source = entry.selection_source;
  if (isPositionedIdentity(entry.identity)) back.registration_digest = entry.registration_digest ?? null;
  // A removed entry's status is REMOVED, which a transition's `from` cannot be read from later.
  back.history.at(-1).from = null;
  registry.entries.push(back);
}

/**
 * Find one active entry by its id or by the name `entryLabel` gives it. A positioned
 * entry also answers to its line alone, the way `--test` names one when it is added,
 * and several entries sharing that line refuse rather than guess between them.
 */
// governs: B-e7ec0f67, B-947c5e1e
export function activeEntry(registry, { entryId = null, test = null }) {
  const found = entryId
    ? registry.entries.find((entry) => entry.entry_id === entryId)
    : registry.entries.find((entry) => entry.identity.kind === "test" && entryLabel(entry) === test) ?? onThatLine(registry, test);
  if (!found) fail("no_such_test", `${entryId ?? test} is not an active entry in this registry`, { entry: entryId, test });
  return found;
}

/** The one positioned entry a `FILE::#LINE` name reaches, or absence when the name is not one. */
// governs: B-947c5e1e
function onThatLine(registry, test) {
  const split = typeof test === "string" ? test.lastIndexOf("::") : -1;
  if (split === -1) return undefined;
  const position = parsePosition(test.slice(split + 2));
  if (!position || position.column !== null) return undefined;
  const file = test.slice(0, split);
  const matching = registry.entries.filter((entry) => entry.identity.kind === "test" && entry.identity.title === undefined
    && entry.identity.listed_id === undefined && entry.identity.file === file && entry.identity.line === position.line);
  if (matching.length > 1) fail("ambiguous_test", `${test} names ${matching.length} entries in this registry; give the column too`, { test, entries: matching.map((entry) => entry.entry_id) });
  return matching[0];
}

/** An agent's own judgement that a recorded result no longer stands. */
// governs: B-e7ec0f67
export function markAffected(entry, reason, now) {
  if (entry.status === "PENDING") fail("invalid_value", `${entry.entry_id} is already PENDING`, { entry_id: entry.entry_id });
  applyTransition(entry, { now, to: "PENDING", cause: "agent_affected", by: "agent", detail: { reason } });
}

/** Move an entry out of the active set, keeping its history. */
// governs: B-e7ec0f67
export function removeEntry(registry, entry, reason, now, by = "agent") {
  registry.entries.splice(registry.entries.indexOf(entry), 1);
  applyTransition(entry, { now, to: "REMOVED", cause: "removed", by, detail: { reason } });
  registry.removed.push(entry);
}

/* identities -------------------------------------------------------------- */

/** The files an entry's result depends on directly. */
// governs: none
function entryFiles(entry) {
  return entry.identity.kind === "group" ? entry.identity.files : [entry.identity.file];
}

/** The configured owner of each path, or absence, in the same assignment a run uses. */
// governs: B-e7ec0f67
function ownersOf(workspace, processRoot, files) {
  const config = readTestsConfig(workspace, processRoot);
  const assigned = assignTestFiles(config.entries, [...new Set(files)]);
  return new Map(assigned.entries.flatMap((owner) => owner.files.map((file) => [file, owner])));
}

/** Every test a listed owner's own runner names in `files`, located and with its anchors. */
// governs: B-e7ec0f67
function listedTestsOf(workspace, owner, files) {
  const tests = [];
  const listing = selectListedTests(workspace, { ...owner, files }, { ids: new Set(), changedSet: new Set(files), tests, untraced_skipped: [] });
  return { tests, output: listing.output };
}

/** `FILE::TITLE`, or `FILE::#LINE`/`FILE::#LINE:COLUMN`, resolved against this checkout's registrations or runner list. */
// governs: B-e7ec0f67, B-947c5e1e
export function resolveTestFlag(workspace, processRoot, flag) {
  const split = String(flag).indexOf("::");
  if (split <= 0 || split + 2 >= String(flag).length) fail("invalid_value", "--test takes FILE::TITLE", { flag: "test", given: flag });
  const file = String(flag).slice(0, split);
  const title = String(flag).slice(split + 2);
  const owner = ownersOf(workspace, processRoot, [file]).get(file);
  if (!owner) fail("test_command_unconfigured", `no .gdd/tests.json entry owns ${file}`, { files: [file] });
  if (!existsSync(join(workspace, file))) fail("no_such_test", `${file} does not exist`, { file });
  const position = parsePosition(title);
  if (position === null && title.startsWith("#")) {
    fail("invalid_value", "--test takes FILE::TITLE for a literal title, or FILE::#LINE or FILE::#LINE:COLUMN for a source position", { flag: "test", given: flag });
  }
  if (owner.list_command !== undefined) {
    if (position) fail("invalid_value", `${owner.pattern} lists its own tests, so name one by the id that runner gives it, not by a source position`, { flag: "test", given: flag, pattern: owner.pattern });
    const named = listedTestsOf(workspace, owner, [file]).tests.filter((site) => site.title === title);
    return oneMatch(named, flag, (site) => ({ identity: { kind: "test", file, listed_id: site.listed_id }, verifies: site.verifies }));
  }
  const { registrations } = testRegistrationsIn(workspace, [file]);
  if (position) {
    const at = registrations.filter((site) => site.line === position.line && (position.column === null || site.column === position.column));
    return oneMatch(at, flag, (site) => ({ identity: { kind: "test", file, line: site.line, column: site.column }, verifies: [...site.verifies], registrationDigest: site.registration_digest ?? null }));
  }
  return oneMatch(registrations.filter((site) => site.title === title), flag, (site) => ({ identity: { kind: "test", file, title }, verifies: [...site.verifies] }));
}

/** No candidate or several candidates refuse; only one names the test. */
// governs: B-e7ec0f67
function oneMatch(matches, given, form) {
  if (!matches.length) fail("no_such_test", `${given} is not a test registration or listed test`, { test: given });
  if (matches.length > 1) fail("ambiguous_test", `${given} matches ${matches.length} tests`, { test: given, candidates: matches.map((site) => `${site.path}:${site.line}`) });
  return form(matches[0]);
}

/** A runner's own id, found by listing every owner that has a list command. */
// governs: B-e7ec0f67
export function resolveListedFlag(workspace, processRoot, id) {
  const config = readTestsConfig(workspace, processRoot);
  const scanned = scannedTestFiles(workspace, processRoot, config.entries, { goal: true });
  if (scanned.error) fail("test_paths_invalid", scanned.error);
  const owners = assignTestFiles(config.entries, scanned.files).entries.filter((owner) => owner.list_command !== undefined && owner.files.length);
  if (!owners.length) fail("test_command_unconfigured", "no .gdd/tests.json entry has a list command, so no listed id can be found", { listed: id });
  const named = owners.flatMap((owner) => listedTestsOf(workspace, owner, owner.files).tests).filter((site) => site.listed_id === id);
  return oneMatch(named, id, (site) => ({ identity: { kind: "test", file: site.path, listed_id: id }, verifies: site.verifies }));
}

/** A group is only for results that observe no single test, or an owner with no file-aware command. */
// governs: B-e7ec0f67
export function resolveGroupFlag(workspace, processRoot, pattern) {
  const config = readTestsConfig(workspace, processRoot);
  const owner = config.entries.find((entry) => entry.pattern === pattern);
  if (!owner) fail("test_command_unconfigured", `no .gdd/tests.json entry has the pattern ${pattern}`, { pattern });
  if (owner.command && owner.results !== "exit") fail("invalid_value", `${pattern} reports individual tests; name them with --test or --listed`, { pattern, results: owner.results });
  const scanned = scannedTestFiles(workspace, processRoot, config.entries, { goal: true });
  if (scanned.error) fail("test_paths_invalid", scanned.error);
  const files = assignTestFiles(config.entries, scanned.files).entries.find((entry) => entry.pattern === pattern)?.files ?? [];
  if (!files.length) fail("no_such_test", `no test file matches ${pattern}`, { pattern });
  return { identity: { kind: "group", files: [...files].sort(), entry_pattern: pattern }, verifies: [] };
}

// governs: none
const ASCII_CMP = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// governs: none
const BEHAVIOR_ID_PATTERN = /^B-[0-9a-f]{8}$/;

/**
 * Compute deterministic greedy minimum-file set-cover over configured runnable
 * test suites for `targetBehaviors`, returning both the clean cover summary and
 * a map of `entry_id -> registrationDigest` for positioned entries.
 */
// governs: B-e7ec0f67, B-eb64b1d0
export function computeGreedyWaiverCover(workspace, processRoot, targetBehaviors) {
  if (!Array.isArray(targetBehaviors)) {
    fail("invalid_value", "target_behaviors must be an array of B-<8hex> identifiers", { target_behaviors: targetBehaviors });
  }
  for (const id of targetBehaviors) {
    if (typeof id !== "string" || !BEHAVIOR_ID_PATTERN.test(id)) {
      fail("invalid_value", `unrecognized target behavior identifier: ${String(id)}`, { behavior_id: id });
    }
  }
  const targetList = [...new Set(targetBehaviors)].sort(ASCII_CMP);
  if (!targetList.length) {
    return {
      cover: {
        algorithm: "greedy-min-file",
        target_behaviors: [],
        selected_files: [],
        selected_entries: [],
        covered_behaviors: [],
        uncovered_behaviors: [],
      },
      registrationDigests: new Map(),
    };
  }
  if (!existsSync(paths.tests(workspace))) {
    fail("test_command_unconfigured", "no .gdd/tests.json configuration exists", { path: ".gdd/tests.json" });
  }
  const config = readTestsConfig(workspace, processRoot);
  const scanned = scannedTestFiles(workspace, processRoot, config.entries, { goal: true });
  if (scanned.error) fail("test_paths_invalid", scanned.error, { path: ".gdd/test-paths.json" });
  const assigned = assignTestFiles(config.entries, scanned.files);
  const targetSet = new Set(targetList);
  const units = [];

  for (const owner of assigned.entries) {
    if (!owner.command || !owner.files.length) continue;
    const ownerFiles = [...owner.files].sort(ASCII_CMP);

    if (owner.results === "exit") {
      const { splits } = splitRepoJsTsFiles(workspace, ownerFiles);
      const rows = repoAnchorReferenceRows(workspace, ownerFiles, splits);
      const covered = new Set(rows.map((row) => row.behavior_id).filter((id) => targetSet.has(id)));
      if (!covered.size) continue;
      units.push({
        kind: "group",
        unitKey: owner.pattern,
        weight: ownerFiles.length,
        covered,
        files: ownerFiles,
        pattern: owner.pattern,
      });
      continue;
    }

    if (owner.list_command !== undefined) {
      let listed = null;
      try {
        listed = listedTestsOf(workspace, owner, ownerFiles);
      } catch (error) {
        if (error instanceof ControllerError) continue;
        throw error;
      }
      const byFile = new Map();
      for (const site of listed.tests) {
        if (!byFile.has(site.path)) byFile.set(site.path, []);
        byFile.get(site.path).push(site);
      }
      for (const file of ownerFiles) {
        const sites = byFile.get(file) ?? [];
        if (!sites.length) continue;
        const regs = sites.map((site) => {
          const verifies = [...new Set(site.verifies || [])].filter((id) => BEHAVIOR_ID_PATTERN.test(id)).sort(ASCII_CMP);
          return {
            identity: { kind: "test", file, listed_id: site.listed_id },
            verifies,
            line: Number.isInteger(site.line) ? site.line : 0,
            column: Number.isInteger(site.column) ? site.column : 0,
            tieKey: site.listed_id,
            registrationDigest: null,
          };
        });
        const covered = new Set(regs.flatMap((reg) => reg.verifies).filter((id) => targetSet.has(id)));
        if (!covered.size) continue;
        units.push({
          kind: "file",
          unitKey: file,
          weight: regs.length,
          covered,
          file,
          regs,
        });
      }
      continue;
    }

    for (const file of ownerFiles) {
      const { registrations } = testRegistrationsIn(workspace, [file]);
      if (!registrations.length) continue;
      const titleCounts = new Map();
      for (const site of registrations) {
        if (typeof site.title === "string" && site.title.length > 0) {
          titleCounts.set(site.title, (titleCounts.get(site.title) ?? 0) + 1);
        }
      }
      const regs = registrations.map((site) => {
        const uniqueLiteralTitle = typeof site.title === "string" && site.title.length > 0 && titleCounts.get(site.title) === 1;
        const identity = uniqueLiteralTitle
          ? { kind: "test", file, title: site.title }
          : { kind: "test", file, line: site.line, column: site.column };
        const verifies = [...new Set(site.verifies || [])].filter((id) => BEHAVIOR_ID_PATTERN.test(id)).sort(ASCII_CMP);
        return {
          identity,
          verifies,
          line: site.line,
          column: site.column,
          tieKey: uniqueLiteralTitle ? site.title : `${site.line}:${site.column}`,
          registrationDigest: uniqueLiteralTitle ? null : (site.registration_digest ?? null),
        };
      });
      const covered = new Set(regs.flatMap((reg) => reg.verifies).filter((id) => targetSet.has(id)));
      if (!covered.size) continue;
      units.push({
        kind: "file",
        unitKey: file,
        weight: regs.length,
        covered,
        file,
        regs,
      });
    }
  }

  const allCoverable = new Set();
  for (const unit of units) {
    for (const id of unit.covered) allCoverable.add(id);
  }
  const remaining = new Set(allCoverable);
  const coveredBehaviors = [...allCoverable].sort(ASCII_CMP);
  const uncoveredBehaviors = targetList.filter((id) => !allCoverable.has(id));
  const selectedFiles = [];
  const selectedFileSet = new Set();
  const addSelectedFile = (file) => {
    if (!selectedFileSet.has(file)) {
      selectedFileSet.add(file);
      selectedFiles.push(file);
    }
  };
  const selectedEntries = [];
  const registrationDigests = new Map();
  const pickedUnits = new Set();

  while (remaining.size > 0) {
    let bestUnit = null;
    let bestGain = 0;
    for (let index = 0; index < units.length; index += 1) {
      if (pickedUnits.has(index)) continue;
      const unit = units[index];
      let gain = 0;
      for (const id of unit.covered) {
        if (remaining.has(id)) gain += 1;
      }
      if (gain === 0) continue;
      if (
        !bestUnit
        || gain > bestGain
        || (gain === bestGain && (
          unit.weight < bestUnit.unit.weight
          || (unit.weight === bestUnit.unit.weight && (
            ASCII_CMP(unit.unitKey, bestUnit.unit.unitKey) < 0
            || (unit.unitKey === bestUnit.unit.unitKey && ASCII_CMP(unit.kind, bestUnit.unit.kind) < 0)
          ))
        ))
      ) {
        bestUnit = { index, unit };
        bestGain = gain;
      }
    }
    if (!bestUnit) break;
    pickedUnits.add(bestUnit.index);
    const chosen = bestUnit.unit;

    if (chosen.kind === "group") {
      const identity = { kind: "group", files: chosen.files, entry_pattern: chosen.pattern };
      const entryId = entryIdFor(identity);
      selectedEntries.push({
        entry_id: entryId,
        identity,
        verifies: [],
        covered_behaviors: [...chosen.covered].sort(ASCII_CMP),
        selection_source: "controller",
      });
      for (const file of chosen.files) addSelectedFile(file);
      for (const id of chosen.covered) remaining.delete(id);
      continue;
    }

    const needed = new Set([...chosen.covered].filter((id) => remaining.has(id)));
    const pickedRegs = new Set();
    while (needed.size > 0) {
      let bestReg = null;
      let bestRegGain = 0;
      for (let rIndex = 0; rIndex < chosen.regs.length; rIndex += 1) {
        if (pickedRegs.has(rIndex)) continue;
        const reg = chosen.regs[rIndex];
        let gain = 0;
        for (const id of reg.verifies) {
          if (needed.has(id)) gain += 1;
        }
        if (gain === 0) continue;
        if (
          !bestReg
          || gain > bestRegGain
          || (gain === bestRegGain && (
            reg.line < bestReg.reg.line
            || (reg.line === bestReg.reg.line && (
              reg.column < bestReg.reg.column
              || (reg.column === bestReg.reg.column && ASCII_CMP(reg.tieKey, bestReg.reg.tieKey) < 0)
            ))
          ))
        ) {
          bestReg = { index: rIndex, reg };
          bestRegGain = gain;
        }
      }
      if (!bestReg) break;
      pickedRegs.add(bestReg.index);
      const reg = bestReg.reg;
      const entryId = entryIdFor(reg.identity);
      const coveredByEntry = reg.verifies.filter((id) => targetSet.has(id)).sort(ASCII_CMP);
      selectedEntries.push({
        entry_id: entryId,
        identity: reg.identity,
        verifies: reg.verifies,
        covered_behaviors: coveredByEntry,
        selection_source: "controller",
      });
      if (isPositionedIdentity(reg.identity)) {
        registrationDigests.set(entryId, reg.registrationDigest ?? null);
      }
      for (const id of reg.verifies) {
        needed.delete(id);
        remaining.delete(id);
      }
    }
    addSelectedFile(chosen.file);
  }

  return {
    cover: {
      algorithm: "greedy-min-file",
      target_behaviors: targetList,
      selected_files: selectedFiles,
      selected_entries: selectedEntries,
      covered_behaviors: coveredBehaviors,
      uncovered_behaviors: uncoveredBehaviors,
    },
    registrationDigests,
  };
}

/**
 * Deterministic greedy minimum-file set-cover over configured runnable test
 * suites for `targetBehaviors`.
 */
// governs: B-e7ec0f67, B-eb64b1d0
export function greedyWaiverCover(workspace, processRoot, targetBehaviors) {
  return computeGreedyWaiverCover(workspace, processRoot, targetBehaviors).cover;
}

/* digests ----------------------------------------------------------------- */

/** Which non-test files anchor each behavior, read from the checkout or from one commit. */
// governs: B-1d059360
function anchoredFiles(workspace, ids, commit) {
  const byBehavior = new Map();
  if (!ids.length) return byBehavior;
  const args = ["-C", workspace, "grep", "-l", "-F", ...ids.flatMap((id) => ["-e", id]), ...(commit ? [commit] : ["--untracked"]), "--", ":!.gdd"];
  const found = spawnSync("git", args, { encoding: "utf8", env: gitProcessEnv(), maxBuffer: 64 * 1024 * 1024 });
  if (found.status === 1) return byBehavior;
  if (found.status !== 0) fail("git_command_failed", "cannot find the files anchored to a test's behaviors", { stderr: found.stderr });
  const testPaths = readTestPaths(workspace);
  if (testPaths.error) fail("test_paths_invalid", testPaths.error);
  const isTest = testPathMatcher(testPaths.patterns);
  const files = found.stdout.split("\n").filter(Boolean).map((line) => (commit ? line.slice(commit.length + 1) : line)).filter((path) => !isTest(path));
  const readText = fileReader(workspace, commit);
  const { splits } = splitRepoJsTsFiles(workspace, files, { readText });
  const wanted = new Set(ids);
  for (const row of repoAnchorReferenceRows(workspace, files, splits, readText)) {
    if (!wanted.has(row.behavior_id)) continue;
    if (!byBehavior.has(row.behavior_id)) byBehavior.set(row.behavior_id, new Set());
    byBehavior.get(row.behavior_id).add(row.path);
  }
  return byBehavior;
}

/** A path's text in the working tree or at a commit, or null when absent. */
// governs: B-1d059360
function fileReader(workspace, commit) {
  if (commit) return (path) => {
    const shown = spawnSync("git", ["-C", workspace, "show", `${commit}:${path}`], { env: gitProcessEnv(), maxBuffer: 1 << 28 });
    return shown.status === 0 ? decodeWithoutLoss(shown.stdout) : null;
  };
  return (path) => {
    try { return decodeWithoutLoss(readFileSync(join(workspace, path))); } catch { return null; }
  };
}

/** Whether `path` in `workspace` resolves to a directory on disk; absent paths return false. */
// governs: B-1d059360
export function isDirectoryPath(workspace, path) {
  try {
    return statSync(join(workspace, path)).isDirectory();
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR" || error.code === "ELOOP") return false;
    throw error;
  }
}

/** Whether `path` in `workspace` is an ordinary regular file (not a directory or symlink). */
// governs: B-1d059360
function isRegularFilePath(workspace, path) {
  try {
    return lstatSync(join(workspace, path)).isFile();
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR" || error.code === "ELOOP") return false;
    throw error;
  }
}

/** Regular non-symlink blob paths (mode 100xxx) held at `commit`. */
// governs: B-1d059360
function regularFilesAtCommit(workspace, commit) {
  const result = spawnSync("git", ["-C", workspace, "ls-tree", "-r", "-z", commit], { encoding: "utf8", env: gitProcessEnv(), maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) fail("git_failed", `git ls-tree ${commit} failed: ${String(result.stderr || "").trim() || "no output"}`, { commit });
  if (typeof result.stdout !== "string") fail("git_failed", "git ls-tree output was not text");
  const entries = result.stdout.split("\0");
  if (entries.pop() !== "") fail("git_failed", "git ls-tree output was not NUL-terminated");
  const files = [];
  for (const entry of entries) {
    const match = /^([0-7]{6}) (blob|tree|commit) [0-9a-f]{40,64}\t([^\0]+)$/.exec(entry);
    if (!match) fail("git_failed", "git ls-tree output had an unrecognized entry", { entry });
    if (match[2] === "blob" && match[1].startsWith("100")) files.push(match[3]);
  }
  return files;
}

/** Whether `path` was recorded as a git tree (directory) at `commit`. */
// governs: B-1d059360
export function isTreeAtCommit(workspace, commit, path) {
  if (!commit) return false;
  const checked = spawnSync("git", ["-C", workspace, "cat-file", "-t", `${commit}:${path}`], { encoding: "utf8", env: gitProcessEnv() });
  return checked.status === 0 && checked.stdout.trim() === "tree";
}

/** Non-test regular files matched by each active behavior's `applies_to`, symmetric across commit and worktree reads. */
// governs: B-1d059360
function appliesToFiles(workspace, ids, commit, byBehavior) {
  const patternsById = new Map();
  for (const id of ids) {
    const file = paths.behavior(workspace, id);
    if (!existsSync(file)) continue;
    let record;
    try { record = readJson(file); } catch { continue; }
    if (!record || record.status !== "active" || !Array.isArray(record.applies_to) || !record.applies_to.length) continue;
    patternsById.set(id, record.applies_to);
  }
  if (!patternsById.size) return;
  const testPaths = readTestPaths(workspace);
  if (testPaths.error) fail("test_paths_invalid", testPaths.error);
  const isTest = testPathMatcher(testPaths.patterns);
  const candidates = (commit ? regularFilesAtCommit(workspace, commit) : listTrackedOrUnignoredFiles(workspace).filter((path) => isRegularFilePath(workspace, path)))
    .filter((path) => path !== ".gdd" && !path.startsWith(".gdd/") && !isTest(path));
  for (const [id, patterns] of patternsById) {
    for (const path of candidates) {
      if (!patterns.some((pattern) => pathMatches(pattern, path))) continue;
      if (!byBehavior.has(id)) byBehavior.set(id, new Set());
      byBehavior.get(id).add(path);
    }
  }
}

/**
 * The digests behind PASS: a test file's, or a group's sorted file digests, and
 * the protected code the entry's behaviors anchor or govern via `applies_to`. A run
 * compares both to spot a change while it ran, and `work done` compares the second
 * for a reached behavior. Goal close compares only the test's own digest at HEAD.
 */
// governs: B-1d059360, B-8d8eff85
export function inputsReader(workspace, behaviorIds, commit = null) {
  const uniqueIds = [...new Set(behaviorIds)];
  const anchored = anchoredFiles(workspace, uniqueIds, commit);
  appliesToFiles(workspace, uniqueIds, commit, anchored);
  const readText = fileReader(workspace, commit);
  const fileDigests = new Map();
  const digestOf = (path) => {
    if (!fileDigests.has(path)) {
      const text = readText(path);
      fileDigests.set(path, text === null ? null : fileSha256(text));
    }
    return fileDigests.get(path);
  };
  const testFileDigests = new Map();
  const testDigestOf = (path) => {
    if (!testFileDigests.has(path)) {
      const text = readText(path);
      testFileDigests.set(path, text === null ? null : testFileSha256(text, path));
    }
    return testFileDigests.get(path);
  };
  const combine = (identity, of) => {
    if (identity.kind !== "group") return of(identity.file);
    const digests = identity.files.map(of);
    return digests.includes(null) ? null : sha256(digests.sort().join("\n"));
  };
  const testDigest = (identity) => combine(identity, testDigestOf);
  // A digest stored before anchor lines were ignored covers the whole file.
  const testUnchanged = (identity, stored) => stored !== null && (testDigest(identity) === stored || combine(identity, digestOf) === stored);
  const inputsDigest = (identity, verifies) => {
    const files = [...new Set(verifies.flatMap((id) => [...(anchored.get(id) ?? [])]))];
    return sha256(JSON.stringify({ test_digest: testDigest(identity), anchored: files.map(digestOf).map((item) => item ?? "missing").sort() }));
  };
  return { testDigest, testUnchanged, inputsDigest };
}

/** The behaviors whose anchored files a set of entries depends on. */
// governs: B-1d059360
function verifiedBy(entries) {
  return entries.flatMap((entry) => entry.verifies);
}

/**
 * A position-keyed test whose registration source at `(line, column)` changed
 * (such as inserting a test above its line) transitions back to `PENDING` with
 * `test_registration_changed`, and any test whose own bytes changed transitions
 * `PASS` to `PENDING` with `test_changed`.
 */
// governs: B-1d059360, B-8d8eff85
export function applyTestChanged(workspace, registry, now) {
  const reader = inputsReader(workspace, []);
  const moved = [];
  const positioned = registry.entries.filter((entry) => isPositionedIdentity(entry.identity));
  const posFiles = [...new Set(positioned.map((entry) => entry.identity.file))].filter((file) => existsSync(join(workspace, file)));
  const siteByKey = posFiles.length
    ? new Map(testRegistrationsIn(workspace, posFiles).registrations.map((site) => [`${site.path}\t${site.line}\t${site.column}`, site]))
    : new Map();
  for (const entry of positioned) {
    const site = siteByKey.get(`${entry.identity.file}\t${entry.identity.line}\t${entry.identity.column}`);
    if (!site || typeof entry.registration_digest !== "string" || site.registration_digest === entry.registration_digest) continue;
    const digest = reader.testDigest(entry.identity);
    applyTransition(entry, {
      now,
      to: "PENDING",
      cause: "test_registration_changed",
      by: "controller",
      detail: { reason: `test registration at ${positionName(entry.identity)} in ${entry.identity.file} changed`, paths: entryFiles(entry) },
      testDigest: digest,
    });
    entry.registration_digest = site.registration_digest;
    moved.push(entry.entry_id);
  }
  for (const entry of registry.entries) {
    const digest = reader.testDigest(entry.identity);
    if (entry.status !== "PASS" || reader.testUnchanged(entry.identity, entry.test_digest)) continue;
    applyTransition(entry, { now, to: "PENDING", cause: "test_changed", by: "controller", detail: { paths: entryFiles(entry) }, testDigest: digest });
    moved.push(entry.entry_id);
  }
  return moved;
}

/**
 * What changed since one entry's run, read per entry from `reachSince(commit)`.
 * The run's commit speaks for the run only when the entry's inputs read there
 * hash to the digest the run stored, which a dirty run over other files still
 * does. Null when they do not, or the commit is gone: the commit says nothing.
 */
// governs: B-1d059360
function sinceRunReader(workspace, entries, reachSince) {
  const ids = verifiedBy(entries);
  const readers = new Map();
  const readerAt = (commit) => {
    if (!readers.has(commit)) {
      let reader = null;
      try { reader = inputsReader(workspace, ids, commit); }
      catch (error) { if (!(error instanceof ControllerError)) throw error; }
      readers.set(commit, reader);
    }
    return readers.get(commit);
  };
  return (entry, run) => {
    if (readerAt(run.commit)?.inputsDigest(entry.identity, entry.verifies) !== run.inputs_digest) return null;
    const reach = reachSince(run.commit);
    const behaviors = entry.verifies.filter((id) => reach.has(id));
    return { behaviors, paths: [...new Set(behaviors.map((id) => reach.get(id)))] };
  };
}

/**
 * A positioned entry names its registration by where that registration sits, so an
 * ordinary edit above it leaves the entry naming nothing: it can never be scored
 * again, and it holds the close open as PENDING for good. Anchored auto-add records
 * the same test afresh at its new position, so the stranded entry is retired here
 * rather than left for a person to find and remove by hand. A file that is gone, or
 * that this checkout holds no registration in, says nothing and retires nothing.
 */
// governs: B-947c5e1e
function retireMovedPositions(workspace, registry, now) {
  const positioned = registry.entries.filter((entry) => entry.identity.kind === "test" && entry.identity.title === undefined && entry.identity.listed_id === undefined);
  if (!positioned.length) return [];
  const files = [...new Set(positioned.map((entry) => entry.identity.file))].filter((file) => existsSync(join(workspace, file)));
  const { registrations } = testRegistrationsIn(workspace, files);
  const scanned = new Set(registrations.map((site) => site.path));
  const held = new Set(registrations.map((site) => `${site.path}\t${site.line}\t${site.column}`));
  const retired = [];
  for (const entry of positioned) {
    const { file, line, column } = entry.identity;
    if (!scanned.has(file) || held.has(`${file}\t${line}\t${column}`)) continue;
    removeEntry(registry, entry, `no registration sits at ${positionName(entry.identity)} in ${file} any more`, now, "controller");
    retired.push(entry.entry_id);
  }
  return retired;
}

/**
 * At `work done`: a PASS entry goes PENDING only when the code behind it differs
 * from what its run saw and a behavior it verifies was reached by a change since
 * that run, and each test anchored to a reached behavior that the registry has
 * never held is added. When its run's commit cannot speak for the run, what changed
 * since is unknown and the PASS stands: the agent decides what a change affects.
 * A directory path or a run whose commit cannot speak for the run claims nothing.
 */
// governs: B-1d059360
export function applyControllerReach(workspace, processRoot, registry, reached, now, { waived = new Set(), reachSince }) {
  const paths = new Map(reached.map((row) => [row.behavior_id, row.path]));
  const ids = [...paths.keys()];
  const retired = retireMovedPositions(workspace, registry, now);
  const moved = applyTestChanged(workspace, registry, now);
  if (!ids.length && !reachSince) return { moved, added: [], retired };
  const reader = inputsReader(workspace, [...ids, ...verifiedBy(registry.entries)]);
  const sinceRun = reachSince ? sinceRunReader(workspace, registry.entries, reachSince) : () => null;
  for (const entry of registry.entries.filter((item) => item.status === "PASS")) {
    if (reader.inputsDigest(entry.identity, entry.verifies) === entry.history.at(-1).run.inputs_digest) continue;
    const stale = sinceRun(entry, entry.history.at(-1).run);
    if (!stale?.behaviors.length) continue;
    applyTransition(entry, { now, to: "PENDING", cause: "controller_affected", by: "controller", detail: stale });
    moved.push(entry.entry_id);
  }
  const added = [];
  const known = new Set([...registry.entries, ...registry.removed].map((entry) => entry.entry_id));
  const addable = ids.filter((id) => !waived.has(id));
  for (const candidate of addable.length ? anchoredTests(workspace, processRoot, addable) : []) {
    const entryId = entryIdFor(candidate.identity);
    if (known.has(entryId)) continue;
    known.add(entryId);
    const hit = candidate.verifies.filter((id) => addable.includes(id));
    registry.entries.push(pendingEntry({ ...candidate, testDigest: reader.testDigest(candidate.identity), source: "controller", cause: "controller_added", by: "controller", now,
      detail: { behaviors: hit, paths: [...new Set(hit.map((id) => paths.get(id)))] } }));
    added.push(entryId);
  }
  return { moved, added, retired };
}

/**
 * A controller_affected entry whose test still reads as it did and whose protected
 * code no change since its cited run reached returns to PASS on that same run, with
 * nothing executed. An agent's own move to PENDING, and a run the commit cannot
 * speak for, stay as they are.
 */
// governs: B-1d059360
export function applyUnaffectedRecovery(workspace, registry, now, reachSince) {
  const demoted = registry.entries.filter((entry) => entry.status === "PENDING" && entry.history.at(-1).cause === "controller_affected"
    && entry.history.at(-2)?.to === "PASS" && entry.history.at(-2).run);
  if (!demoted.length) return [];
  const reader = inputsReader(workspace, verifiedBy(demoted));
  const sinceRun = sinceRunReader(workspace, demoted, reachSince);
  const recovered = [];
  for (const entry of demoted) {
    const { run, detail } = entry.history.at(-2);
    if (!reader.testUnchanged(entry.identity, entry.test_digest)) continue;
    const unchanged = reader.inputsDigest(entry.identity, entry.verifies) === run.inputs_digest;
    if (!unchanged && sinceRun(entry, run)?.behaviors.length !== 0) continue;
    applyTransition(entry, { now, to: "PASS", cause: "reach_recovered", by: "controller", run,
      detail: { reason: "no change since this run reached what the test protects", attribution: detail.attribution } });
    recovered.push(entry.entry_id);
  }
  return recovered;
}

/** Tests whose `verifies` anchor names one of `ids`, by literal title or, where the file computes the title, by position. */
// governs: B-1d059360, B-947c5e1e
function anchoredTests(workspace, processRoot, ids) {
  const config = readTestsConfig(workspace, processRoot);
  const scanned = scannedTestFiles(workspace, processRoot, config.entries, { goal: true });
  if (scanned.error) return [];
  const found = [];
  const wanted = new Set(ids);
  for (const owner of assignTestFiles(config.entries, scanned.files).entries) {
    const files = owner.files.filter((file) => { const text = fileReader(workspace, null)(file); return text !== null && ids.some((id) => text.includes(id)); });
    if (!files.length) continue;
    if (owner.list_command !== undefined) {
      // A runner that cannot list now leaves its tests out; it says nothing about them.
      let listed = { tests: [] };
      try { listed = listedTestsOf(workspace, owner, files); }
      catch (error) { if (!(error instanceof ControllerError)) throw error; }
      for (const site of listed.tests) if (site.verifies.some((id) => wanted.has(id))) found.push({ identity: { kind: "test", file: site.path, listed_id: site.listed_id }, verifies: site.verifies });
      continue;
    }
    for (const site of testRegistrationsIn(workspace, files).registrations) {
      if (!site.verifies.some((id) => wanted.has(id))) continue;
      const identity = typeof site.title === "string" && site.title.length > 0
        ? { kind: "test", file: site.path, title: site.title }
        : { kind: "test", file: site.path, line: site.line, column: site.column };
      found.push({ identity, verifies: [...site.verifies], ...(identity.title === undefined ? { registrationDigest: site.registration_digest ?? null } : {}) });
    }
  }
  return found;
}

/* running ----------------------------------------------------------------- */

/**
 * What a registry run executes. Every PENDING and FAIL entry is selected,
 * grouped by owner. An exit-only owner and a file a runner cannot filter by name
 * run whole, so a PASS entry in that invocation reruns as a side effect and is
 * scored again; `covered` is every entry the run will observe. An entry with no
 * registration left in its file cannot run and is reported, not guessed at.
 */
// governs: B-464107c4
export function registrySelection(workspace, processRoot, registry) {
  const wanted = registry.entries.filter((entry) => entry.status !== "PASS");
  const owners = ownersOf(workspace, processRoot, registry.entries.flatMap(entryFiles));
  const human = wanted.filter((entry) => entryFiles(entry).some((file) => owners.get(file) && !owners.get(file).command));
  if (human.length) {
    fail("registry_run_requires_human", `${human.map((entry) => entry.entry_id).join(", ")} can run only through a whole-suite command, which a person starts: gdd test all --goal ${registry.goal_id}`, {
      goal_id: registry.goal_id, entries: human.map((entry) => entry.entry_id), command: `gdd test all --goal ${registry.goal_id}`,
    });
  }
  const unowned = wanted.flatMap(entryFiles).filter((file) => !owners.has(file) && existsSync(join(workspace, file)));
  if (unowned.length) fail("test_command_unconfigured", "registered test files have no configured command", { files: [...new Set(unowned)] });
  const plan = entrySites(workspace, processRoot, registry.entries, owners, { strict: true, listedFor: wanted });
  const rows = new Map();
  const unrunnable = [];
  const addRow = (site) => rows.set(registrationKey(site), site);
  const wholeFile = (file) => {
    const found = plan.registrations.filter((site) => site.path === file);
    if (!found.length) addRow({ path: file, title: file, line: 0, column: 0, verifies: [], literal_title: null });
    for (const site of found) addRow(testRow(site));
  };
  for (const entry of wanted) {
    if (entry.identity.kind === "group") {
      if (!entry.identity.files.every((file) => owners.has(file))) { unrunnable.push({ entry, cause: "run_not_reported" }); continue; }
      entry.identity.files.forEach(wholeFile);
      continue;
    }
    const located = plan.sites.get(entry.entry_id);
    if (located.problem) { unrunnable.push({ entry, cause: located.problem }); continue; }
    if (owners.get(entry.identity.file).results === "exit") wholeFile(entry.identity.file);
    else if (located.site.listed_id !== undefined) addRow(located.site);
    else registrationTree(located.site, plan.registrations).forEach(addRow);
  }
  // A name filter is sound only over registrations the selection analysis proves;
  // a file it cannot prove runs whole, under the refusal it gave.
  const filtered = [...new Set([...rows.values()].map((site) => site.path))]
    .filter((file) => owners.get(file) && owners.get(file).list_command === undefined && owners.get(file).results !== "exit" && existsSync(join(workspace, file)));
  const whole_files = [];
  const unproved = filtered.length ? unprovedRegistrationFiles(workspace, processRoot, filtered) : new Map();
  for (const [file, row] of [...unproved].sort(([a], [b]) => a.localeCompare(b))) {
    wholeFile(file);
    whole_files.push({ path: file, ...row, included: "holds a selected registration" });
  }
  for (const file of new Set([...rows.values()].map((site) => site.path))) {
    const owner = owners.get(file);
    if (!owner || owner.list_command !== undefined || unproved.has(file)) continue;
    const here = plan.registrations.filter((site) => site.path === file);
    try { targetedNames(owner, [file], here, [...rows.values()].filter((site) => site.path === file), { registry: true }); }
    catch (error) {
      if (!(error instanceof ControllerError) || !["test_selection_unavailable", "test_command_unconfigured"].includes(error.code)) throw error;
      wholeFile(file);
    }
  }
  const tests = [...rows.values()];
  const lines = tests.map((item) => `${item.path}\t${item.title}`).sort();
  const selection = { tests, fingerprint: "sha256:" + sha256(lines.join("\n")), untraced_skipped: [], governing_behaviors: [], registry: true, ...(whole_files.length ? { whole_files } : {}) };
  Object.defineProperty(selection, "list_output", { value: plan.listOutput, enumerable: false });
  const covered = new Map();
  for (const entry of registry.entries) {
    const located = plan.sites.get(entry.entry_id);
    const inRun = entry.identity.kind === "group" ? entry.identity.files.every((file) => [...rows.values()].some((site) => site.path === file))
      : located?.site && rows.has(registrationKey(located.site));
    if (inRun) covered.set(entry.entry_id, located?.site ?? null);
  }
  return { selection, covered, unrunnable, owners, wanted: wanted.map((entry) => entry.entry_id) };
}

/** Reset PASS entries whose cited test run cannot be authenticated so `test run` re-executes them. */
// governs: B-2f5b07fa
export function applyUnauthenticatedPasses(registry, isAuthenticated, now) {
  const moved = [];
  for (const entry of registry.entries) {
    if (entry.status !== "PASS" || isAuthenticated(entry)) continue;
    applyTransition(entry, {
      now,
      to: "PENDING",
      cause: "test_run_unauthenticated",
      by: "controller",
      detail: { reason: "PASS entry cites a missing or unauthenticated test run; resetting for rerun", paths: entryFiles(entry) },
    });
    moved.push(entry.entry_id);
  }
  return moved;
}

/** A registration in the shape a selection row has. */
// governs: B-464107c4, B-8d8eff85
function testRow(site) {
  return { path: site.path, title: site.title ?? site.declaration_title ?? `(registration ${site.line}:${site.column})`, line: site.line, column: site.column, verifies: site.verifies, literal_title: site.title, registration_digest: site.registration_digest ?? null };
}

/**
 * Every test a name filter must run to reach this one: its top-level test and
 * all the tests nested in that. A nested test whose enclosing test the scan did
 * not find has no known top level, so it stands alone.
 */
// governs: B-464107c4
function registrationTree(row, registrations) {
  const inFile = registrations.filter((site) => site.path === row.path);
  const at = ({ line, column }) => inFile.find((site) => site.line === line && site.column === column);
  let root = at(row);
  while (root?.parent && at(root.parent)) root = at(root.parent);
  if (!root) return [row];
  const tree = [root];
  for (const site of tree) tree.push(...inFile.filter((item) => item.parent?.line === site.line && item.parent?.column === site.column));
  return tree.map(testRow);
}

/**
 * Each test entry's site in this checkout, or the reason it has none. A listed
 * owner is asked only for `listedFor`, since listing runs the runner. `strict`
 * lets a list failure refuse; otherwise those entries are simply `unattributed`.
 */
// governs: B-464107c4, B-947c5e1e
function entrySites(workspace, processRoot, entries, owners, { strict, listedFor }) {
  const sites = new Map();
  const listOutput = [];
  const sourceFiles = [...new Set(entries.flatMap(entryFiles).filter((file) => owners.has(file) && owners.get(file).list_command === undefined))];
  const { registrations } = testRegistrationsIn(workspace, sourceFiles.filter((file) => existsSync(join(workspace, file))));
  const listedSites = new Map();
  const unattributed = [];
  const byOwner = new Map();
  for (const entry of listedFor) {
    if (entry.identity.kind !== "test") continue;
    const owner = owners.get(entry.identity.file);
    if (owner?.list_command === undefined || !existsSync(join(workspace, entry.identity.file))) continue;
    if (!byOwner.has(owner)) byOwner.set(owner, new Set());
    byOwner.get(owner).add(entry.identity.file);
  }
  for (const [owner, files] of byOwner) {
    try {
      const listed = listedTestsOf(workspace, owner, [...files]);
      listOutput.push(listed.output);
      for (const site of listed.tests) listedSites.set(`${site.path}\t${site.listed_id}`, { ...site, list_format: owner.list_format });
    } catch (error) {
      if (strict || !(error instanceof ControllerError)) throw error;
      for (const file of files) unattributed.push(file);
    }
  }
  for (const entry of entries) {
    if (entry.identity.kind !== "test") continue;
    const { file, title, listed_id: listedId } = entry.identity;
    if (listedId !== undefined) {
      const site = listedSites.get(`${file}\t${listedId}`);
      if (site) sites.set(entry.entry_id, { site });
      else if (unattributed.includes(file)) sites.set(entry.entry_id, { problem: "unattributed" });
      else sites.set(entry.entry_id, { problem: "run_not_reported" });
      continue;
    }
    const matching = title === undefined
      ? registrations.filter((site) => site.path === file && site.line === entry.identity.line && site.column === entry.identity.column)
      : registrations.filter((site) => site.path === file && site.title === title);
    if (matching.length === 1) sites.set(entry.entry_id, { site: testRow(matching[0]) });
    else sites.set(entry.entry_id, { problem: matching.length ? "run_ambiguous" : "run_not_reported" });
  }
  return { sites, registrations, listOutput };
}

/** Which active entries a whole-suite run covered, read from the files its invocations ran. */
// governs: B-9c432645
export function suitePlan(workspace, processRoot, registry) {
  const owners = ownersOf(workspace, processRoot, registry.entries.flatMap(entryFiles));
  return { owners, ...entrySites(workspace, processRoot, registry.entries, owners, { strict: false, listedFor: registry.entries }) };
}

/** Digests of every entry a run might score, so a change during the run is visible. */
// governs: B-8d8eff85
export function runDigests(workspace, registry, verifiesOf) {
  const reader = inputsReader(workspace, registry.entries.flatMap((entry) => verifiesOf(entry)));
  return new Map(registry.entries.map((entry) => {
    const verifies = verifiesOf(entry);
    return [entry.entry_id, { test_digest: reader.testDigest(entry.identity), inputs_digest: reader.inputsDigest(entry.identity, verifies) }];
  }));
}

/** An invocation carries results the entry can use only when its report is whole and it did not die. */
// governs: B-8d8eff85
function invocationBroken(invocation) {
  if (invocation.completion !== "complete" || invocation.report_validity !== "valid") return true;
  if (invocation.signal !== null || invocation.exit_code === null) return true;
  return invocation.exit_code !== 0 && !invocation.instances.some((item) => item.outcome === "fail");
}

/** The instances of one invocation that report this site. */
// governs: B-8d8eff85, B-947c5e1e
function observationsOf(invocation, entry, site) {
  const { identity } = entry;
  if (identity.listed_id !== undefined) return invocation.instances.filter((item) => item.binding.status === "bound" && item.binding.source?.listed_id === identity.listed_id);
  const bound = invocation.instances.filter((item) => item.binding.status === "bound" && item.binding.source?.path === site.path
    && item.binding.source.line === site.line && item.binding.source.column === site.column);
  if (bound.length) return bound;
  // A positioned entry has no title to fall back on: only its own position speaks for it.
  if (identity.title === undefined) return [];
  // A native runner reports names without source positions.
  return invocation.instances.filter((item) => item.kind === "test" && item.binding.status === "unavailable" && item.title === identity.title
    && String(item.location?.file ?? "").endsWith(identity.file));
}

// governs: B-8d8eff85
const SHARED_TITLE_REASON = "several registrations in the file carry this title";

/** Why an entry's title does not name exactly one test in its file. */
// governs: B-8d8eff85
function unnamedReason(cause) {
  return cause === "run_ambiguous" ? SHARED_TITLE_REASON : "the file has no test by this name";
}

/** The closed rule for a structured result, with one row per observation form. */
// governs: B-8d8eff85
function structuredOutcome(entry, site, invocations) {
  if (!invocations.length) return { to: "PENDING", cause: "run_not_reported", invocation: null, reason: "no invocation of this run ran its file" };
  const broken = invocations.find(invocationBroken);
  if (broken) return { to: "PENDING", cause: "run_incomplete", invocation: broken, reason: `${broken.completion} report, exit ${broken.signal ?? broken.exit_code}: no pass from this invocation is kept` };
  // A whole-suite run still ran a file whose title names no one test; no result can be this test.
  if (site.problem) return { to: "PENDING", cause: site.problem, invocation: invocations[0], reason: unnamedReason(site.problem) };
  const seen = invocations.flatMap((invocation) => observationsOf(invocation, entry, site).map((item) => ({ item, invocation })));
  const invocation = seen[0]?.invocation ?? invocations[0];
  // An entry named by its position alone is answered by every test that position registers: one
  // source site inside a loop registers one case per iteration, and they are that entry together.
  const positioned = entry.identity.listed_id === undefined && entry.identity.title === undefined;
  const runnerAmbiguous = invocations.flatMap((item) => item.instances).some((item) => item.binding.status === "ambiguous"
    && item.binding.candidates.some((text) => text === entry.identity.listed_id || text === `${site.path}:${site.line}:${site.column}`));
  if (runnerAmbiguous || (seen.length > 1 && !positioned)) {
    return { to: "PENDING", cause: "run_ambiguous", invocation, reason: `${seen.length} results could be this test` };
  }
  if (!seen.length) return { to: "PENDING", cause: "run_not_reported", invocation, reason: "the report has no result for this test" };
  const outcomes = seen.map(({ item }) => item.outcome);
  if (outcomes.length > 1) {
    if (outcomes.includes("fail")) return { to: "FAIL", cause: "run_fail", invocation: seen.find(({ item }) => item.outcome === "fail").invocation, attribution: "case" };
    if (outcomes.every((item) => item === "pass")) return { to: "PASS", cause: "run_pass", invocation, attribution: "case" };
  }
  const outcome = outcomes.find((item) => item !== "pass") ?? outcomes[0];
  if (outcome === "pass") return { to: "PASS", cause: "run_pass", invocation, attribution: "case" };
  if (outcome === "fail") return { to: "FAIL", cause: "run_fail", invocation, attribution: "case" };
  if (outcome === "skip" || outcome === "todo") return { to: "PENDING", cause: "run_skipped", invocation, reason: `the runner reported ${outcome}` };
  return { to: "PENDING", cause: "run_incomplete", invocation, reason: `unrecognized result ${outcome}` };
}

/** Exit-only: the exit code speaks for every entry the invocation covered. */
// governs: B-8d8eff85
function groupOutcome(invocations) {
  const failed = invocations.find((invocation) => (invocation.results === "exit"
    ? invocation.exit_code !== 0 || invocation.signal !== null : invocation.verdict !== "pass"));
  const broken = invocations.find((invocation) => invocation.results !== "exit" && !["complete", "coarse"].includes(invocation.completion));
  if (broken) return { to: "PENDING", cause: "run_incomplete", invocation: broken, reason: `${broken.completion} report: no pass from this invocation is kept` };
  if (failed) return { to: "FAIL", cause: "run_fail", invocation: failed, attribution: "group_exit" };
  return { to: "PASS", cause: "run_pass", invocation: invocations.at(-1), attribution: "group_exit" };
}

/** Result mode comes from the record's configured mode, never from the report's shape. */
// governs: B-8d8eff85
function entryOutcome(entry, site, flat) {
  const covering = entryFiles(entry).map((file) => flat.filter((invocation) => invocation.files.includes(file)));
  const invocations = [...new Set(covering.flat())];
  if (entry.identity.kind === "group" || invocations.some((invocation) => invocation.results === "exit")) {
    if (covering.some((list) => !list.length)) return null;
    // The file's exit code cannot vouch for a test its title no longer names.
    if (site?.problem) return { to: "PENDING", cause: site.problem, invocation: invocations[0], reason: unnamedReason(site.problem) };
    return groupOutcome(invocations);
  }
  return structuredOutcome(entry, site, invocations);
}

/**
 * Score a recorded run onto the registry as it reads now. An entry that gained a
 * transition after the run started keeps its newer status; its observation is
 * listed under `superseded_results` and never applied. A test or its protected
 * code that changed during the run stays PENDING. A goal run that stored a null
 * input snapshot supplies no pass, because a PASS stands in for running the test
 * later; a failure it saw is still a failure. A person's `test all` takes no
 * snapshot at all, so its record has no `inputs` and is not an unstable run.
 */
// governs: B-8d8eff85
export function scoreRun(registry, { record, evidenceId, by, now, covered, started, before, after }) {
  const flat = record.groups.flatMap((group) => group.invocations.map((invocation) => ({ ...invocation, results: group.results })));
  const summary = { superseded_results: [], changed_during_run: [], inputs_unstable: [], not_reported: [], ambiguous: [], incomplete: [], skipped: [], moved: [] };
  for (const entry of registry.entries) {
    if (!covered.has(entry.entry_id)) continue;
    const outcome = entryOutcome(entry, covered.get(entry.entry_id), flat);
    if (!outcome) continue;
    if (entry.history.length > (started.get(entry.entry_id) ?? Infinity)) {
      summary.superseded_results.push({ entry_id: entry.entry_id, observed: outcome.to, kept: entry.status });
      continue;
    }
    const digests = after.get(entry.entry_id);
    const site = covered.get(entry.entry_id);
    if (site) entry.verifies = [...site.verifies];
    const registrationChanged = isPositionedIdentity(entry.identity) && typeof entry.registration_digest === "string"
      && site && typeof site.registration_digest === "string" && site.registration_digest !== entry.registration_digest;
    if (isPositionedIdentity(entry.identity)) entry.registration_digest = site?.registration_digest ?? null;
    const changed = fingerprint(before.get(entry.entry_id)) !== fingerprint(digests);
    const unstable = record.inputs === null && outcome.to === "PASS";
    const result = registrationChanged
      ? { to: "PENDING", cause: "test_registration_changed", invocation: null, reason: `test registration at ${positionName(entry.identity)} in ${entry.identity.file} changed` }
      : changed ? { to: "PENDING", cause: "changed_during_run", invocation: outcome.invocation, reason: "the test or its protected code changed while it ran" }
        : unstable ? { to: "PENDING", cause: "run_inputs_unstable", invocation: outcome.invocation, reason: "the run's inputs changed while it ran, so it supplies no pass; the run result's unstable_inputs names them" }
          : outcome;
    const run = result.invocation ? {
      run_id: record.id, evidence_id: evidenceId, invocation_id: result.invocation.invocation_id, commit: record.commit, dirty: record.dirty, inputs_digest: digests.inputs_digest,
    } : null;
    applyTransition(entry, { now, to: result.to, cause: result.cause, by, run, testDigest: digests.test_digest,
      detail: { reason: result.reason ?? null, attribution: result.attribution ?? (run ? "none" : null) } });
    summary.moved.push({ entry_id: entry.entry_id, status: result.to, cause: result.cause });
    const bucket = { changed_during_run: "changed_during_run", run_inputs_unstable: "inputs_unstable", run_not_reported: "not_reported", run_ambiguous: "ambiguous", run_incomplete: "incomplete", run_skipped: "skipped" }[result.cause];
    if (bucket) summary[bucket].push({ entry_id: entry.entry_id, test: entryLabel(entry), reason: result.reason });
  }
  return summary;
}

/** An entry a run could not reach is reported on it once, with no run to cite. */
// governs: B-8d8eff85
export function recordUnrunnable(unrunnable, now) {
  const moved = [];
  for (const { entry, cause } of unrunnable) {
    if (entry.history.at(-1).cause === cause) continue;
    applyTransition(entry, { now, to: "PENDING", cause, by: "controller", detail: { reason: unnamedReason(cause) } });
    moved.push(entry.entry_id);
  }
  return moved;
}

/** The behaviors an entry's PASS speaks for: its verifies, or for a group every behavior anchored in its files. */
// governs: B-464107c4
function behaviorsOfEntry(workspace, entry) {
  if (entry.identity.kind !== "group") return entry.verifies;
  const files = entryFiles(entry);
  return repoAnchorReferenceRows(workspace, files, splitRepoJsTsFiles(workspace, files).splits).map((row) => row.behavior_id);
}

/**
 * What a run moved to PASS: the union of the verifies of each case entry, and
 * for a group every behavior anchored in its files, those also labelled exit-only.
 */
// governs: B-464107c4
export function registryPassedBehaviors(workspace, registry, summary) {
  const moved = new Set(summary.moved.filter((row) => row.status === "PASS").map((row) => row.entry_id));
  const passed = new Set();
  const exitOnly = new Set();
  for (const entry of registry.entries) {
    if (!moved.has(entry.entry_id)) continue;
    const exitAttributed = entry.history.at(-1).detail.attribution === "group_exit";
    const ids = behaviorsOfEntry(workspace, entry);
    for (const id of ids) {
      passed.add(id);
      if (exitAttributed) exitOnly.add(id);
    }
  }
  return { passed_behaviors: [...passed].sort(), passed_behaviors_exit_only: [...exitOnly].sort() };
}

/* close, certification and disclosures ------------------------------------ */

/** How many entries a close refusal names; the count says how many more there are. */
// governs: B-2f5b07fa
const REFUSAL_ROWS = 50;
/** How many entries a Before you accept warning names before giving a count. */
// governs: B-514f5598
const DISCLOSURE_ROWS = 20;

/** A refusal's or a brief's view of some entries: each one's id, test, status and last cause, bounded. */
// governs: B-2f5b07fa, B-926a444f
export function namedEntries(entries, limit = REFUSAL_ROWS) {
  return {
    entries: entries.slice(0, limit).map((entry) => ({ entry_id: entry.entry_id, test: entryLabel(entry), status: entry.status, last_cause: entry.history.at(-1).cause, reason: entry.history.at(-1).detail.reason })),
    total: entries.length,
  };
}

/**
 * Each PASS entry whose own test bytes read at `commit` differ from the ones it
 * passed on. A later commit to the code it protects does not reset a pass: the
 * coding agent names an affected test, and `work done` moves one it can reach.
 */
// governs: B-2f5b07fa, B-b7d67e23, B-926a444f
export function stalePasses(workspace, registry, commit) {
  const reader = inputsReader(workspace, [], commit);
  return registry.entries.filter((entry) => entry.status === "PASS" && !reader.testUnchanged(entry.identity, entry.test_digest));
}

/**
 * The behaviors a registry's standing passes speak for: every PASS entry `usable`
 * accepts and whose inputs still match at `commit`, whichever run or commit each
 * passed in. `exitOnly` holds those no individually observed test also passed.
 */
// governs: B-b7d67e23, B-926a444f
export function registryCredit(workspace, registry, commit, usable = () => true) {
  const stale = new Set(stalePasses(workspace, registry, commit).map((entry) => entry.entry_id));
  const observed = new Set();
  const byExit = new Set();
  for (const entry of registry.entries) {
    if (entry.status !== "PASS" || stale.has(entry.entry_id) || !usable(entry)) continue;
    const bucket = isExitOnlyPass(entry) ? byExit : observed;
    for (const id of behaviorsOfEntry(workspace, entry)) bucket.add(id);
  }
  return { passed: new Set([...observed, ...byExit]), exitOnly: new Set([...byExit].filter((id) => !observed.has(id))) };
}

/** The compact reference a routine record carries: counts and a digest, never entries. */
// governs: B-59b7515c
export function registryReference(counts) {
  return { entries: counts.entries, pass: counts.pass, exit_only: counts.exit_only, revision: counts.revision, digest: counts.digest };
}

/** Up to DISCLOSURE_ROWS entry names, then how many were left out. */
// governs: B-514f5598
function disclosedNames(entries) {
  const names = entries.slice(0, DISCLOSURE_ROWS).map((entry) => `${entry.entry_id} ${entryLabel(entry)}`).join("; ");
  return entries.length > DISCLOSURE_ROWS ? `${names}; and ${entries.length - DISCLOSURE_ROWS} more` : names;
}

/** The reason an empty active set stands on: the one the selection gave, or the newest removal's. */
// governs: B-514f5598
function emptyReason(registry) {
  if (registry.initial_selection.kind === "empty" && !registry.removed.length) return registry.initial_selection.reason;
  const newest = registry.removed.map((entry) => entry.history.at(-1)).sort((left, right) => String(left.at).localeCompare(String(right.at))).at(-1);
  return newest?.detail.reason ?? registry.initial_selection.reason ?? "no reason is recorded";
}

/**
 * What Before you accept says about a registry goal's tests, in the order a
 * person reads it: the counts and the record, a warning naming every pass only
 * an exit code stands behind, an empty registry with its reason, and each pass a
 * person's whole-suite run supplied, by run.
 */
// governs: B-514f5598
export function registryDisclosures(goalId, read) {
  const source = `.gdd/goals/${goalId}/registry.json`;
  if (read.state !== "available") {
    return [{ kind: "tests", source, text: read.state === "missing" ? "This goal requires a test registry and has none." : `The test registry cannot be trusted: ${read.reason}.` }];
  }
  const { registry } = read;
  const counts = registryCounts(registry);
  const rows = [{ kind: "tests", source, text: `${counts.entries} required, ${counts.pass} passed, ${counts.exit_only} by exit code only; registry revision ${counts.revision}, digest ${counts.digest}; ${source}` }];
  const exitOnly = registry.entries.filter(isExitOnlyPass);
  if (exitOnly.length) rows.push({ kind: "tests_exit_only", source, text: `WARNING: no individual test observation exists for these ${exitOnly.length}; a successful exit code is all that stands behind them: ${disclosedNames(exitOnly)}` });
  if (!registry.entries.length) rows.push({ kind: "tests_empty", source, text: `No test is required of this goal: ${emptyReason(registry)}` });
  const byRun = new Map();
  for (const entry of registry.entries) {
    const last = entry.history.at(-1);
    if (entry.status === "PASS" && last.by === "human") byRun.set(last.run.run_id, [...(byRun.get(last.run.run_id) ?? []), entry]);
  }
  for (const [runId, entries] of byRun) rows.push({ kind: "tests_human_run", source, text: `${runId}, a person's whole-suite run, passed these ${entries.length}: ${disclosedNames(entries)}` });
  return rows;
}

/* migration --------------------------------------------------------------- */

/**
 * The entries a recorded run can vouch for, read from its invocations. A coarse
 * pass or any exit-only invocation is one group; a report that is whole gives
 * its bound tests. A test reported twice says nothing, so it is left out. An
 * incomplete invocation contributes no pass.
 */
// governs: B-2bb813f3
export function importedFromRun(workspace, record, evidenceId, verdict, now) {
  const observed = [];
  const repeated = new Set();
  const remember = (identity, verifies, to, attribution, invocation) => {
    const entryId = entryIdFor(identity);
    if (observed.some((row) => row.entryId === entryId)) { repeated.add(entryId); return; }
    observed.push({ entryId, identity, verifies, to, attribution, invocation });
  };
  for (const group of record.groups) {
    for (const invocation of group.invocations) {
      const files = [...invocation.files].sort();
      if (group.results === "exit" || (record.kind === "coarse" && verdict === "pass")) {
        // Another group's failure fails the run; this entry answers only to its own exit.
        remember({ kind: "group", files, entry_pattern: group.pattern }, [], invocation.exit_code === 0 && invocation.signal === null ? "PASS" : "FAIL", "group_exit", invocation);
        continue;
      }
      if (invocation.completion !== "complete" || invocation.report_validity !== "valid") continue;
      for (const item of invocation.instances) {
        if (item.binding?.status !== "bound" || !["pass", "fail"].includes(item.outcome)) continue;
        const { path, listed_id: listedId, verifies } = item.binding.source;
        remember({ kind: "test", file: path, ...(listedId !== undefined ? { listed_id: listedId } : { title: item.title }) }, [...verifies], item.outcome === "pass" ? "PASS" : "FAIL", "case", invocation);
      }
    }
  }
  const usable = observed.filter((row) => !repeated.has(row.entryId));
  const reader = inputsReader(workspace, usable.flatMap((row) => row.verifies), record.commit);
  return usable.map((row) => {
    const testDigest = reader.testDigest(row.identity);
    return {
      entry_id: row.entryId, identity: row.identity, status: row.to, selection_source: "migration", verifies: row.verifies, test_digest: testDigest,
      history: [{ at: now, from: null, to: row.to, cause: "migrated", by: "controller",
        run: { run_id: record.id, evidence_id: evidenceId, invocation_id: row.invocation.invocation_id, commit: record.commit, dirty: record.dirty, inputs_digest: reader.inputsDigest(row.identity, row.verifies) },
        detail: { ...NO_DETAIL, attribution: row.attribution } }],
    };
  });
}
