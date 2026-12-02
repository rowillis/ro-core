import { nativeVitestPlan, nativeVitestRetrySupported, nativeSelection, nativeSelectionRefusal, nativeSelectionEntries, nativeVitestEnvironment, readNativeVitest, nativeComposite, nativeObservationProblem, nativeRetryBasis } from './native-vitest.mjs';
import { recoverLegacyVitest, nativeUpgradeInputs } from './legacy-vitest.mjs';
import { changedTestInputs, classifyNodeRerunInputs, compareTestInputs, isCommitMetadataPathSafe, readCommitGddTreeModes, testInputSnapshot, unreadableTestInputs, reuseInvocation, unaffectedInvocation } from './test-reruns.mjs';
import { isRerunExemptMetadataPath } from './metadata-paths.mjs';
import { registrationSites } from './registration-sites.mjs';
import { bindListedResults, COMMENT_MARKERS, LIST_FORMATS, listedAnchors, locateListedTest, parseTestList } from './test-lists.mjs';
// Process designer: Rodney Willis
// Test configuration: `.gdd/tests.json`, written by `gdd test configure`, and
// by `gdd install` when the target has no file and a root marker names a stack.
// Matching uses the applies_to glob matcher. Listed files include the anchor
// scan plus configured runner matches. `gdd test all` runs those groups, parses
// the closed result forms, and writes one record under `.gdd/test-runs/`.
export { parseNodeReport } from "./node-results.mjs";
import { parseNodeReport } from "./node-results.mjs";
import { analyzeRegistrationDemands, registrationNames } from "./registration-demand.mjs";
import { moduleLoads, ordinaryModuleIdentity, unsupportedRegistrationSource } from "./registration-source.mjs";
import { attemptInvocationContext, INVOCATION_CHECKS, invocationWords, isPositiveIntFlagValue, NODE_TEMPLATE_FILES_SENTINEL, NODE_TEMPLATE_NAMES_SENTINEL, ordinaryReporter, recognizeDirectNodeTestCommand } from "./registration-context.mjs";
import { createHash } from "node:crypto";
import { cleanMergedParentExclusions, narrowBehaviorOverlap, narrowingBase, oldFileAt } from "./narrowing.mjs";
import { StringDecoder } from "node:string_decoder";
import { spawnSync } from "node:child_process";
import { appendFileSync, closeSync, fstatSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, posix, resolve, win32 } from "node:path";
import { isBuiltin } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ControllerError, conflictMarkerLine, escapesRoot, existsSync, fail, fingerprint, idPattern, lf, mkdirSync, paths, posixRelative, readdirSync, readJson, slashPath, withinRoot, writeJsonAtomic, writeTextAtomic } from "./core.mjs";
import { createPlatformAdapter, hostPlatformAdapter, resolveAdapterOption, resolvePlatformAdapter } from "./platform.mjs";
import { isPackedFile, packRecord, RunPackError, unpackRecord } from "./run-pack.mjs";
import { loadSchema, validate, validateAgainst } from "./schema.mjs";
import { changedDeclarations, extensionOf, fileAnchorIds, malformedRowsFromSplits, headerAnchorRowsFromSplits, isTestCaseDeclaration, testCaseRegistrations, listTrackedFiles, pathUnderPrefixes, readTestPaths, repoAnchorReferenceRows, splitRepoJsTsFiles, testPathMatcher } from "./anchors.mjs";
import { globToRegExp, listGoals, listReleases, pathMatches, readableBehaviors } from "./audit.mjs";
import { isDistributionPath, repoKind } from "./bundle.mjs";
import { gitCommonDir, gitProcessEnv } from "./refstore.mjs";
import { currentHead } from "./staleness.mjs";
import { testShell } from "./run.mjs";
import { envAnyCase } from "./models.mjs";
import { readTimestamp } from "./timestamp.mjs";
import { acquireSessionLock, acquireSuiteLock, beneathSuiteLock, journalSessionIds, readSession, sessionReplay, sessionStatus } from "./sessions.mjs";
import { splitDeclarations } from "./declarations.mjs";
import { isCloseAttemptFileName } from "./close-attempts.mjs";

// governs: none
const TESTS_REL = ".gdd/tests.json";
// governs: none
const TESTS_SCHEMA = "tests.schema.json";
// Closed set. Any other `{token}` would be executed as literal text.
// governs: B-913da929
const PLACEHOLDERS = new Set(["files", "literal_files", "file_regex", "names", "ids", "junit"]);
// governs: none
const RESULTS = new Set(["tap", "junit", "exit", "node"]);
// governs: none
const PLACEHOLDER = /\{([^{}]*)\}/g;
// governs: B-913da929, B-8f1acf91
const PRE_VERIFY_NAME_MAX = 80;
// governs: B-913da929, B-8f1acf91
const PRE_VERIFY_TIMEOUT_MIN = 1000;
// governs: B-913da929, B-8f1acf91
const PRE_VERIFY_TIMEOUT_MAX = 1800000;
// governs: B-8d4fc5be, B-8f1acf91
export const PRE_VERIFY_DEFAULT_TIMEOUT_MS = 300000;
// governs: B-8d4fc5be, B-8f1acf91
const PRE_VERIFY_EXCERPT_CHARS = 4096;

/** `{name}` tokens in command order. A brace pair is always a placeholder, never prose. */
// governs: none
function placeholders(command) {
  return [...String(command).matchAll(PLACEHOLDER)].map((match) => match[1]);
}

/**
 * Why `command` cannot be stored for `results`, or null when it can.
 * Targeted commands require a file placeholder; native whole-suite commands
 * permit only the optional report destination, never file or name filters.
 * `results: junit` is unreadable without `{junit}`, because the runner would
 * have nowhere to send the XML. A command beside a `list_command` selects by
 * listed test, so it needs `{ids}` or `{names}` instead of a file placeholder;
 * `{ids}` means nothing without a list.
 */
// governs: B-913da929
export function commandTemplateError(command, results, coarse = false, listed = false) {
  if (typeof command !== "string" || !command.trim()) {
    return { message: "a test command may not be empty", details: { flag: "command" } };
  }
  const names = placeholders(command);
  const unknown = names.find((name) => coarse ? name !== 'junit' : !PLACEHOLDERS.has(name));
  if (unknown !== undefined) {
    return {
      message: coarse ? `whole-suite commands may use only {junit}, not {${unknown}}` : `unknown placeholder {${unknown}}; a command may use {files}, {literal_files}, {file_regex}, {names}, {ids}, and {junit}`,
      details: { flag: "command", placeholder: unknown },
    };
  }
  if (!coarse && !listed && names.includes("ids")) {
    return { message: "{ids} names listed tests, so it needs list_command", details: { flag: "command", field: "list_command", placeholder: "ids" } };
  }
  if (listed && !coarse && !names.some(name => ["ids", "names"].includes(name))) {
    return { message: "a command beside list_command must contain {ids} or {names}", details: { flag: "command", field: "command", placeholder: "ids" } };
  }
  if (!coarse && !listed && !names.some(name => ["files", "literal_files", "file_regex"].includes(name))) {
    return { message: "a test command must contain {files}, {literal_files}, or {file_regex}", details: { flag: "command", placeholder: "files" } };
  }
  if (results === "junit" && !names.includes("junit")) {
    return { message: "results junit requires {junit} in the command", details: { flag: "command", field: "command", placeholder: "junit" } };
  }
  return null;
}

/** Why `pattern` is not a glob the applies_to matcher can name, or null. */
// governs: B-913da929
export function patternError(pattern) {
  if (typeof pattern !== "string" || !String(pattern).trim() || !pathMatches(pattern, pattern)) {
    return { message: "a test pattern may not be empty", details: { flag: "pattern", value: typeof pattern === "string" ? pattern : "" } };
  }
  return null;
}

/** Why `name` cannot identify a `pre_verify` check, or null. */
// governs: B-913da929
export function preVerifyNameError(name) {
  if (typeof name !== "string") {
    return { message: "a pre_verify name may not be empty", details: { flag: "pre-verify-name", value: "" } };
  }
  if (/[\x00-\x1f\x7f]/.test(name)) {
    return { message: "a pre_verify name may not contain ASCII control characters", details: { flag: "pre-verify-name", value: name } };
  }
  const trimmed = name.trim();
  if (!trimmed) {
    return { message: "a pre_verify name may not be empty", details: { flag: "pre-verify-name", value: name } };
  }
  if (trimmed.length > PRE_VERIFY_NAME_MAX) {
    return { message: `a pre_verify name may not exceed ${PRE_VERIFY_NAME_MAX} characters`, details: { flag: "pre-verify-name", value: name } };
  }
  return null;
}

/** Why `command` cannot be stored as a `pre_verify` exit-code check, or null. */
// governs: B-913da929
export function preVerifyCommandError(command) {
  if (typeof command !== "string" || !command.trim()) {
    return { message: "a pre_verify command may not be empty", details: { flag: "pre-verify-command" } };
  }
  const forbidden = placeholders(command).find((name) => PLACEHOLDERS.has(name));
  if (forbidden !== undefined) {
    return {
      message: `pre_verify commands run as direct exit-code checks and may not use suite placeholder {${forbidden}}`,
      details: { flag: "pre-verify-command", placeholder: forbidden },
    };
  }
  return null;
}

/** Parse and validate `--pre-verify-timeout-ms` against the closed positive integer bounds. */
// governs: B-913da929
export function parsePreVerifyTimeout(raw) {
  const trimmed = String(raw).trim();
  if (!/^[1-9][0-9]*$/.test(trimmed)) {
    fail("invalid_value", `--pre-verify-timeout-ms must be an integer between ${PRE_VERIFY_TIMEOUT_MIN} and ${PRE_VERIFY_TIMEOUT_MAX}`, {
      flag: "pre-verify-timeout-ms", value: String(raw),
    });
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < PRE_VERIFY_TIMEOUT_MIN || value > PRE_VERIFY_TIMEOUT_MAX) {
    fail("invalid_value", `--pre-verify-timeout-ms must be an integer between ${PRE_VERIFY_TIMEOUT_MIN} and ${PRE_VERIFY_TIMEOUT_MAX}`, {
      flag: "pre-verify-timeout-ms", value: String(raw),
    });
  }
  return value;
}

/** The first reason `pre_verify` is not the accepted form, or null. Schema shape is checked separately. */
// governs: B-913da929
function firstPreVerifyProblem(preVerify) {
  if (preVerify === undefined) return null;
  const seen = new Set();
  for (let index = 0; index < preVerify.length; index += 1) {
    const item = preVerify[index];
    const where = `pre_verify[${index}]`;
    const nameProblem = preVerifyNameError(item.name);
    if (nameProblem) return `${where}: ${nameProblem.message}`;
    const key = item.name.trim();
    if (seen.has(key)) return `${where}: pre_verify name ${key} is already configured`;
    seen.add(key);
    const commandProblem = preVerifyCommandError(item.command);
    if (commandProblem) return `${where}: ${commandProblem.message}`;
  }
  return null;
}

/** The first reason `entries` is not the accepted form, or null. Schema shape is checked separately. */
// governs: B-913da929
function firstEntryProblem(entries) {
  const seen = new Set();
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    const where = `entries[${index}]`;
    const pattern = patternError(entry.pattern);
    if (pattern) return `${where}: ${pattern.message}`;
    if (seen.has(entry.pattern)) return `${where}: pattern ${entry.pattern} is already configured`;
    seen.add(entry.pattern);
    const command = entryCommandProblem(entry);
    if (command) return `${where}: ${command.message}`;
  }
  return null;
}

/** Both configured forms share report validation; only targeted commands select files. */
// governs: B-913da929
function entryCommandProblem(entry) {
  const listProblem = listEntryProblem(entry);
  if (listProblem) return listProblem;
  if (entry.command === undefined && entry.coarse_command === undefined) return { message: 'a targeted or whole-suite command is required', details: { flag: 'command' } };
  for (const key of ['command', 'coarse_command']) {
    if (entry[key] === undefined) continue;
    const problem = commandTemplateError(entry[key], entry.results, key === 'coarse_command', entry.list_command !== undefined);
    if (problem) return problem;
  }
  return null;
}

/**
 * Why an entry's list fields are not the accepted form, or null. `list_format`
 * and `comment` are closed sets and mean nothing without `list_command`; an
 * entry with `list_command` needs both, `results: junit`, and a targeted
 * command. `list_command` itself may use only `{files}`.
 */
// governs: B-913da929
function listEntryProblem(entry) {
  const missing = (field, message) => ({ message, details: { flag: field.replace('_', '-'), field } });
  if (entry.list_format !== undefined && !LIST_FORMATS.has(entry.list_format)) {
    return { message: `list_format must be one of ${[...LIST_FORMATS].join(', ')}`, details: { flag: 'list-format', field: 'list_format', value: String(entry.list_format) } };
  }
  if (entry.comment !== undefined && !COMMENT_MARKERS.has(entry.comment)) {
    return { message: `comment must be one of ${[...COMMENT_MARKERS].join(', ')}`, details: { flag: 'comment', field: 'comment', value: String(entry.comment) } };
  }
  if (entry.list_command === undefined) {
    for (const field of ['list_format', 'comment']) if (entry[field] !== undefined) return missing('list_command', `${field} needs list_command`);
    return null;
  }
  if (typeof entry.list_command !== 'string' || !entry.list_command.trim()) return missing('list_command', 'a list command may not be empty');
  const unknown = placeholders(entry.list_command).find(name => name !== 'files');
  if (unknown !== undefined) return { message: `a list command may use only {files}, not {${unknown}}`, details: { flag: 'list-command', field: 'list_command', placeholder: unknown } };
  if (entry.list_format === undefined) return missing('list_format', 'an entry with list_command needs list_format');
  if (entry.comment === undefined) return missing('comment', 'an entry with list_command needs comment');
  if (entry.results !== 'junit') return missing('results', 'an entry with list_command needs results junit');
  if (entry.command === undefined) return missing('command', 'an entry with list_command needs a targeted command');
  return null;
}

/**
 * `.gdd/tests.json`, or an empty configuration when the file is absent.
 * A file that does not parse, does not match the schema, or holds an entry
 * the command would have refused is `unreadable_state`. The message names
 * the file and, when one entry is the problem, that entry. Nothing is inferred
 * from a shape that matched no accepted form. `schema_version` `"1.0"` is
 * required, the same way `.gdd/test-paths.json` requires it: a bare
 * `{ entries }` is not repaired into the accepted form.
 */
// governs: B-913da929
export function readTestsConfig(workspace, processRoot) {
  const absolute = paths.tests(workspace);
  if (!existsSync(absolute)) return { schema_version: "1.0", entries: [] };
  let value;
  try {
    value = JSON.parse(readFileSync(absolute, "utf8"));
  } catch (error) {
    fail("unreadable_state", `${TESTS_REL} does not parse: ${error.message}`, { path: TESTS_REL });
  }
  const errors = validateAgainst(processRoot, TESTS_SCHEMA, value, TESTS_REL);
  if (errors.length) fail("unreadable_state", errors[0], { path: TESTS_REL, entry: errors[0] });
  const problem = firstEntryProblem(value.entries);
  if (problem) fail("unreadable_state", `${TESTS_REL} ${problem}`, { path: TESTS_REL, entry: problem });
  const preVerifyProblem = firstPreVerifyProblem(value.pre_verify);
  if (preVerifyProblem) fail("unreadable_state", `${TESTS_REL} ${preVerifyProblem}`, { path: TESTS_REL, entry: preVerifyProblem });
  return value;
}

/**
 * Git-tracked paths that exist and match an anchor test-file pattern or a
 * configured runner pattern, and — in an adopter — are not files the distribution
 * installs. `error` is set when `.gdd/test-paths.json` cannot be read, because
 * which paths are tests is then unknown. Retained source-named TAP/text reports
 * are excluded unless a runner explicitly matches them. Configuration listing
 * and whole-suite discovery also exclude unconfigured plain fixture data;
 * anchor classification is unchanged.
 */
// governs: B-87de8d7f, B-f35d6733, B-0a5a789e
export function scannedTestFiles(workspace, processRoot, entries = [], { goal = false } = {}) {
  const testPaths = readTestPaths(workspace);
  if (testPaths.error) return { files: [], error: testPaths.error };
  const isTest = testPathMatcher(testPaths.patterns);
  const isAdopter = repoKind(workspace).kind !== "process_source";
  const files = listTrackedFiles(workspace, []).filter((file) => {
    const configured = entries.some(entry => pathMatches(entry.pattern, file));
    if (!isTest(file) && !configured) return false;
    const data = (!goal && isFixtureData(file)) || /\.(?:test|spec)\.[cm]?[jt]sx?\.(?:tap|txt)$/.test(file);
    if (data && !configured) return false;
    if (!existsSync(join(workspace, file))) return false;
    if (isAdopter && isDistributionPath(file, processRoot)) return false;
    return true;
  });
  files.sort();
  return { files, error: null };
}

/**
 * Each scanned file under the first entry whose pattern matches, or
 * `unconfigured`. `pathMatches` is the applies_to matcher, including its
 * directory rule, so a pattern and a path compare the same way a behavior
 * scope does.
 */
// governs: B-87de8d7f
export function assignTestFiles(entries, files) {
  const grouped = entries.map((entry) => ({
    ...entry, files: [],
  }));
  const unconfigured = [];
  for (const file of files) {
    const index = entries.findIndex((entry) => pathMatches(entry.pattern, file));
    if (index < 0) unconfigured.push(file);
    else grouped[index].files.push(file);
  }
  return { entries: grouped, unconfigured };
}

/** The no-flag answer: the configuration plus which scanned file falls where. Writes nothing. */
// governs: B-87de8d7f
export function listTestConfiguration(workspace, processRoot) {
  const config = readTestsConfig(workspace, processRoot);
  const scanned = scannedTestFiles(workspace, processRoot, config.entries);
  if (scanned.error) fail("test_paths_invalid", scanned.error, { path: ".gdd/test-paths.json" });
  return { ...assignTestFiles(config.entries, scanned.files), pre_verify: config.pre_verify ?? [] };
}

/**
 * Write `entries` and optional `pre_verify` checks when `changes` is non-empty.
 * The schema is the same gate `gdd test configure` uses, so a record that
 * configure would refuse is never stored by install either. A dry run writes nothing.
 */
// governs: B-913da929
function storeTestsRecord(workspace, processRoot, entries, { dryRun, changes, preVerify = null }) {
  const pre_verify = Array.isArray(preVerify) ? preVerify.map((item) => ({ ...item })) : [];
  const record = {
    schema_version: "1.0",
    entries,
    ...(pre_verify.length ? { pre_verify } : {}),
  };
  const errors = validateAgainst(processRoot, TESTS_SCHEMA, record, TESTS_REL);
  if (errors.length) fail("schema_violation", `the resulting tests configuration would not conform to the schema: ${errors[0]}`, { errors });
  if (!dryRun && changes.length) writeJsonAtomic(paths.tests(workspace), record);
  return { record, changes };
}

/**
 * Add, replace, or remove one entry. An existing pattern is updated in place
 * so configured order is the order entries were first added. An identical
 * update does not rewrite the file. A dry run writes nothing.
 */
// governs: B-913da929
export function writeTestsConfig(workspace, processRoot, { pattern, command, coarseCommand = null, results, list = {}, removing, dryRun }) {
  const current = readTestsConfig(workspace, processRoot);
  const entries = current.entries.map((entry) => ({ ...entry }));
  let changes;
  if (removing) {
    const index = entries.findIndex((entry) => entry.pattern === pattern);
    if (index < 0) fail("no_such_pattern", `${pattern} is not a configured test pattern`, { pattern });
    entries.splice(index, 1);
    changes = [`-.gdd/tests.json ${pattern}`];
  } else {
    const patternProblem = patternError(pattern);
    if (patternProblem) fail("invalid_value", patternProblem.message, patternProblem.details);
    const index = entries.findIndex((entry) => entry.pattern === pattern);
    const next = configuredTestEntry(entries[index], { pattern, command, coarseCommand, results, list });
    if (index < 0) {
      entries.push(next);
      changes = [`+.gdd/tests.json ${pattern}`];
    } else if (JSON.stringify(entries[index]) === JSON.stringify(next)) {
      changes = [];
    } else {
      entries[index] = next;
      changes = [`~.gdd/tests.json ${pattern}`];
    }
  }
  return storeTestsRecord(workspace, processRoot, entries, { dryRun, changes, preVerify: current.pre_verify });
}

/**
 * Add, update in place, or remove one `pre_verify` check while preserving
 * `entries` symmetrically. Omits `pre_verify` from `.gdd/tests.json` when empty.
 */
// governs: B-913da929
export function writePreVerifyConfig(workspace, processRoot, { name, command = null, timeoutMs = null, removing = false, dryRun = false }) {
  const current = readTestsConfig(workspace, processRoot);
  const entries = current.entries.map((entry) => ({ ...entry }));
  const preVerify = (current.pre_verify ?? []).map((item) => ({ ...item }));
  let changes;
  if (removing) {
    const nameProblem = preVerifyNameError(name);
    if (nameProblem) fail("invalid_value", nameProblem.message, { ...nameProblem.details, flag: "remove-pre-verify" });
    const target = name.trim();
    const index = preVerify.findIndex((item) => item.name.trim() === target);
    if (index < 0) fail("no_such_pattern", `${target} is not a configured pre_verify check`, { name: target });
    preVerify.splice(index, 1);
    changes = [`-pre_verify ${target}`];
  } else {
    const nameProblem = preVerifyNameError(name);
    if (nameProblem) fail("invalid_value", nameProblem.message, nameProblem.details);
    const commandProblem = preVerifyCommandError(command);
    if (commandProblem) fail("invalid_value", commandProblem.message, commandProblem.details);
    const trimmedName = name.trim();
    const trimmedCommand = command.trim();
    const next = {
      name: trimmedName,
      command: trimmedCommand,
      ...(timeoutMs !== null ? { timeout_ms: timeoutMs } : {}),
    };
    const index = preVerify.findIndex((item) => item.name.trim() === trimmedName);
    if (index < 0) {
      preVerify.push(next);
      changes = [`+pre_verify ${trimmedName}`];
    } else if (JSON.stringify(preVerify[index]) === JSON.stringify(next)) {
      changes = [];
    } else {
      preVerify[index] = next;
      changes = [`~pre_verify ${trimmedName}`];
    }
  }
  return storeTestsRecord(workspace, processRoot, entries, { dryRun, changes, preVerify });
}

/**
 * A native-command-only update preserves the existing targeted command and
 * report mode. `list` holds any of list_command, list_format and comment; an
 * entry with list_command defaults to results junit.
 */
// governs: B-913da929
function configuredTestEntry(previous, { pattern, command, coarseCommand, results, list = {} }) {
  const listCommand = list.list_command ?? previous?.list_command;
  const next = { ...previous, pattern, results: results ?? (command == null ? previous?.results : null) ?? (listCommand != null ? 'junit' : 'exit') };
  for (const field of ['list_command', 'list_format', 'comment']) if (list[field] != null) next[field] = list[field];
  if (command != null) next.command = command;
  if (coarseCommand != null) next.coarse_command = coarseCommand;
  if (!RESULTS.has(next.results)) fail("invalid_value", "results must be tap, junit, exit, or node", { flag: "results", value: next.results });
  const problem = entryCommandProblem(next);
  if (problem) fail('invalid_value', problem.message, problem.details);
  return next;
}

/** Root names, or an empty map when the directory is not there. Any other error is raised. */
// governs: none
function rootDirents(workspace) {
  let entries;
  try {
    entries = readdirSync(workspace, { withFileTypes: true });
  } catch (error) {
    if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return new Map();
    throw error;
  }
  return new Map(entries.map((entry) => [entry.name, entry]));
}

/**
 * `package.json` detects the node stack only in this form: a regular file
 * (not a symlink or directory) whose JSON is an object, whose `scripts` is
 * an object, and whose `scripts.test` is a string that is not blank.
 * Anything else — unreadable, a different JSON type, a missing or empty
 * script — is not a node stack. The script text is not read as a runner.
 */
// governs: B-231035fe
function nodeTestCommand(workspace, dirent) {
  if (!dirent || !dirent.isFile()) return false;
  let value;
  try {
    value = JSON.parse(readFileSync(join(workspace, dirent.name), "utf8"));
  } catch {
    return false;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const scripts = value.scripts;
  if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) return false;
  return typeof scripts.test === "string" && scripts.test.trim() !== "";
}

/** An Xcode project is a directory named `*.xcodeproj`. A file or a symlink is not one. */
// governs: B-231035fe
function xcodeprojPresent(dirents) {
  for (const entry of dirents.values()) {
    if (entry.isDirectory() && entry.name.endsWith(".xcodeproj")) return true;
  }
  return false;
}

/**
 * These tools test a package or a project. A source path in their argument
 * position is either rejected or taken as a name filter that matches nothing
 * and exits 0, which would record a pass for tests that did not run. `{files}`
 * stays the shell's positional parameters; the exit status is the tool's.
 */
// governs: none
function suiteCommand(command) {
  return `set -- {files}; ${command}`;
}

/**
 * One entry per stack, in this order. `present` accepts one form of the root
 * marker and no other. A marker that does not match is that stack absent,
 * not a guessed command.
 */
// governs: B-231035fe
const DETECTED_STACKS = [
  {
    id: "node",
    pattern: "**/*.test.*",
    command: "npm test -- {files}",
    present: (workspace, dirents) => nodeTestCommand(workspace, dirents.get("package.json")),
  },
  {
    id: "python",
    pattern: "**/*.py",
    command: "python -m pytest {files}",
    present: (_workspace, dirents) => ["pyproject.toml", "pytest.ini"].some((name) => dirents.get(name)?.isFile() === true),
  },
  {
    id: "swift",
    pattern: "**/*.swift",
    command: suiteCommand("swift test"),
    present: (_workspace, dirents) => dirents.get("Package.swift")?.isFile() === true,
  },
  {
    id: "xcode",
    pattern: "**/*.swift",
    command: suiteCommand("xcodebuild test"),
    present: (_workspace, dirents) => xcodeprojPresent(dirents),
  },
  {
    id: "go",
    pattern: "**/*_test.go",
    command: suiteCommand("go test ./..."),
    present: (_workspace, dirents) => dirents.get("go.mod")?.isFile() === true,
  },
  {
    id: "rust",
    pattern: "**/*.rs",
    command: suiteCommand("cargo test"),
    present: (_workspace, dirents) => dirents.get("Cargo.toml")?.isFile() === true,
  },
];

/**
 * The entries a root's markers name, with `results: exit`. Writes nothing.
 * A later stack whose pattern was already taken is omitted: the reader
 * refuses a repeated pattern, and Package.swift and an xcodeproj directory
 * would otherwise both claim the same swift glob.
 */
// governs: B-231035fe
export function detectDefaultTestEntries(workspace) {
  const dirents = rootDirents(workspace);
  const entries = [];
  const seen = new Set();
  for (const stack of DETECTED_STACKS) {
    if (!stack.present(workspace, dirents) || seen.has(stack.pattern)) continue;
    seen.add(stack.pattern);
    entries.push({ pattern: stack.pattern, command: stack.command, results: "exit" });
  }
  return entries;
}

/**
 * Install and upgrade. An existing `.gdd/tests.json` is left byte for byte,
 * including one that does not parse: overwrite is the thing refused, not a
 * repair. No detected stack writes no file. The actor is the approver only
 * when this call is what would write the file; installing is that approval.
 */
// governs: B-231035fe
export function applyDetectedTestConfiguration(workspace, processRoot, { dryRun, approver }) {
  const detected = detectDefaultTestEntries(workspace);
  if (existsSync(paths.tests(workspace))) return { detected, applied: false, kept: true };
  if (!detected.length) return { detected, applied: false, kept: false };
  const changes = detected.map((entry) => `+.gdd/tests.json ${entry.pattern}`);
  storeTestsRecord(workspace, processRoot, detected, { dryRun, changes });
  return {
    detected, applied: !dryRun, kept: false, approved_by: approver,
    ...(dryRun ? { dry_run: true } : {}),
  };
}

// A `kind: all` run no release cites is kept this long from `started_at`.
// Exactly this age is kept; only an older one is deleted. The controller has
// no daemon, so `gdd test all` does it before writing its own record.
// governs: none
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
// governs: none
const RUN_SCHEMA = "test-run.schema.json";
// governs: B-d4e38aa0
function safeRunNumbers(value) {
  if (typeof value === "number") return Number.isSafeInteger(value);
  if (value && typeof value === "object") return Object.values(value).every(safeRunNumbers);
  return true;
}

// governs: B-d4e38aa0
function runtimeParentProblem(item, byId) {
  if (item.parent_id !== null && (item.parent_id === item.instance_id || byId.get(item.parent_id)?.kind !== "container")) return "invalid runtime parent reference";
  const ancestors = new Set([item.instance_id]);
  let parent = item.parent_id;
  while (parent !== null) {
    if (ancestors.has(parent)) return "cyclic runtime parent reference";
    ancestors.add(parent);
    parent = byId.get(parent)?.parent_id ?? null;
  }
  return null;
}

// governs: B-d4e38aa0, B-94be1e29
function runtimeBindingProblem(item, invocation) {
  const source = item.binding.source;
  if (source) {
    if (invocation.report_validity !== "valid" || invocation.completion !== "complete") return "invalid or incomplete report cannot bind an instance";
    // A listed instance is bound by its runner id, so its report need not carry a position.
    if (source.listed_id === undefined && (!item.location?.file || !item.location.line || !item.location.column)) return "bound instance requires a location in the invocation";
    if (!invocation.files.includes(source.path)) return "bound instance requires a location in the invocation";
    if ((source.annotation === "behaviors") !== (source.verifies.length > 0)) return "inconsistent bound verifies metadata";
    if (source.annotation === "none" ? typeof source.none_reason !== "string" || source.none_reason.trim().length < 20 : source.none_reason !== null) return "inconsistent explicit-none metadata";
  }
  return null;
}

// governs: B-d4e38aa0
function runtimeCompletionProblem(invocation, mode) {
  if ((invocation.exit_code === null) === (invocation.signal === null)) return "invocation must record exactly one exit code or signal";
  if (mode === "exit") {
    if (invocation.instances.length || invocation.completion !== "coarse" || invocation.report_validity !== "unavailable") return "exit mode cannot claim runtime instances or report completeness";
  } else if (invocation.completion === "coarse" || invocation.report_validity === "unavailable" || (invocation.completion === "complete") !== (invocation.report_validity === "valid")) return "inconsistent report completion and validity";
  if (invocation.report_validity === "invalid" && !invocation.reasons.length) return "invalid report requires a reason";
  const passed = invocation.exit_code === 0 && invocation.signal === null
    && ["complete", "coarse"].includes(invocation.completion) && !invocation.instances.some((item) => item.outcome === "fail");
  if (invocation.verdict !== (passed ? "pass" : "fail")) return "invocation verdict contradicts completion, exit or outcomes";
  return null;
}

// governs: B-a5f20cf6, B-b16a6272
function nodeRetryConstituentsProblem(invocation) {
  const parts = [invocation.rerun_of, invocation.narrowing_basis, invocation.node_selected, invocation.node_fresh].filter(value => value !== undefined).length;
  if (!parts) return null;
  if (parts !== 4) return 'missing node retry constituents';
  if (invocation.native_observation || invocation.native_fresh || invocation.native_selected || invocation.legacy_recovery) {
    return 'node invocation cannot carry vitest observation fields';
  }
  const seenFiles = new Set();
  const selectedByFile = new Map();
  for (const item of invocation.node_selected) {
    if (!invocation.files.includes(item.file) || seenFiles.has(item.file)) return 'invalid node retry file selection';
    seenFiles.add(item.file);
    if (item.mode === 'names' && (!Array.isArray(item.names) || !item.names.length)) return 'node names selection requires non-empty names';
    if (item.mode === 'file' && item.names !== undefined) return 'node file selection cannot carry names';
    selectedByFile.set(item.file, item.mode);
  }
  if ((invocation.completion === 'complete') !== invocation.node_fresh.complete) return 'node completion contradicts fresh observation';
  if (invocation.node_fresh.files.length !== invocation.node_selected.length) return 'node fresh observation files disagree with selection';
  const freshSeen = new Set();
  const freshOutcomes = { pass: 0, fail: 0, skip: 0, todo: 0 };
  for (const entry of invocation.node_fresh.files) {
    if (freshSeen.has(entry.file) || selectedByFile.get(entry.file) !== entry.mode) return 'node fresh observation files disagree with selection';
    freshSeen.add(entry.file);
    if ((entry.exit_code === null) === (entry.signal === null)) return 'node fresh file must record exactly one exit code or signal';
    const executedCount = entry.outcomes.pass + entry.outcomes.fail;
    if ((executedCount === 0) !== (entry.executed_names.length === 0)) return 'node fresh executed_names disagree with outcomes';
    for (const key of Object.keys(freshOutcomes)) freshOutcomes[key] += entry.outcomes[key];
  }
  if (!invocation.node_fresh.complete) {
    if (invocation.completion !== 'incomplete' || invocation.report_validity !== 'invalid'
      || invocation.verdict !== 'fail' || !invocation.reasons.length) return 'incomplete node retry requires failed incomplete status and reason';
    if (invocation.instances.some(item => item.binding.status !== 'unavailable' || item.binding.source !== null)) {
      return 'incomplete node retry instances must remain unbound unavailable';
    }
    if (Object.keys(freshOutcomes).some(key => invocation.runtime_counts.outcomes[key] !== freshOutcomes[key])) {
      return 'incomplete node retry leaf outcomes must match fresh observation';
    }
  }
  return null;
}

// governs: B-a5f20cf6, B-b16a6272
function nativeInvocationProblem(invocation, mode) {
  const instances = invocation.instances;
  const retryParts = [invocation.rerun_of, invocation.native_fresh, invocation.native_selected].filter(Boolean).length;
  const nodeParts = [invocation.narrowing_basis, invocation.node_selected, invocation.node_fresh].filter(value => value !== undefined).length;
  if (mode === 'node') {
    if (invocation.native_observation || invocation.native_fresh || invocation.native_selected || invocation.legacy_recovery) {
      return 'node invocation cannot carry vitest observation fields';
    }
    return nodeRetryConstituentsProblem(invocation);
  }
  if (nodeParts) return 'node retry fields require results mode node';
  if (![0, 3].includes(retryParts)) return 'missing native retry constituents';
  if (invocation.native_observation) {
    if (mode !== 'vitest') return 'native observation requires the Vitest profile';
    const problem = nativeObservationProblem(invocation.native_observation);
    if (problem) return problem;
    if (invocation.native_fresh && nativeObservationProblem(invocation.native_fresh)) return 'invalid fresh native identity';
    if ((invocation.completion === 'complete') !== invocation.native_observation.complete) return 'native completion contradicts observation';
    const expected = nativeRuntimeReport(invocation.native_observation).points.map(point => [point.title, point.outcome, point.result_id, point.location, point.context, point.kind]);
    const actual = instances.map(item => [item.title, item.outcome, item.native_id, item.location, item.context, item.kind]);
    if (fingerprint(expected) !== fingerprint(actual)) return 'native runtime projection contradicts observations';
  } else if (mode === 'vitest' || retryParts) return 'missing native observation';
  return null;
}

// governs: B-d4e38aa0
function runtimeInvocationProblem(invocation, mode) {
  const instances = invocation.instances;
  const byId = new Map(instances.map((item) => [item.instance_id, item]));
  const counts = { leaves: 0, containers: 0, outcomes: { pass: 0, fail: 0, skip: 0, todo: 0 }, attribution: { bound: 0, unavailable: 0, ambiguous: 0, invalid: 0 } };
  for (const [index, item] of instances.entries()) {
    if (item.ordinal !== index + 1 || item.instance_id !== `${invocation.invocation_id}:${item.ordinal}`) return "invalid runtime instance identity or ordinal";
    const parentProblem = runtimeParentProblem(item, byId);
    if (parentProblem) return parentProblem;
    counts[item.kind === "test" ? "leaves" : "containers"] += 1;
    // Outcome and attribution counts describe leaves; containers are counted separately.
    if (item.kind === "test") {
      counts.outcomes[item.outcome] += 1;
      counts.attribution[item.binding.status] += 1;
    }
    const bindingProblem = runtimeBindingProblem(item, invocation);
    if (bindingProblem) return bindingProblem;
  }
  const actual = invocation.runtime_counts;
  if (counts.leaves !== actual.leaves || counts.containers !== actual.containers
    || Object.keys(counts.outcomes).some((key) => counts.outcomes[key] !== actual.outcomes[key])
    || Object.keys(counts.attribution).some((key) => counts.attribution[key] !== actual.attribution[key])) return "inconsistent runtime counts";
  const completionProblem = runtimeCompletionProblem(invocation, mode);
  if (completionProblem) return completionProblem;
  return nativeInvocationProblem(invocation, mode);
}

/** Shape validation precedes these cross-record identity and count checks. */
// governs: B-d4e38aa0, B-64c869dd, B-e5e42871
function runtimeRunProblem(record) {
  if (!safeRunNumbers(record)) return "unsafe numeric count or position";
  if (record.kind === "coarse" && (!record.goal || !record.groups.length)) return "coarse goal run requires a goal and nonempty configured scope";
  const ids = new Set();
  const coverage = record.static_annotation_coverage;
  if (coverage.declarations !== coverage.annotated + coverage.unannotated + coverage.explicit_none) return "inconsistent static annotation counts";
  for (const group of record.groups) {
    for (const invocation of group.invocations) {
      if (ids.has(invocation.invocation_id)) return "duplicate invocation identity";
      ids.add(invocation.invocation_id);
      const problem = runtimeInvocationProblem(invocation, group.results);
      if (problem) return problem;
    }
    const completion = ["unreadable", "incomplete", "coarse", "complete"].find((status) => group.invocations.some((item) => item.completion === status));
    if (group.completion !== completion || group.verdict !== (group.invocations.every((item) => item.verdict === "pass") ? "pass" : "fail")) return "group contradicts invocation completion or verdicts";
  }
  return selectionCountsProblem(record);
}

/** Records written before selection counts carry none of the three; a newer one carries all three, consistent with its kind. */
// governs: B-e5e42871
function selectionCountsProblem(record) {
  const counted = ["selected_tests", "total_tests", "total_from_run"].filter(key => Object.hasOwn(record, key));
  if (!counted.length) return null;
  if (counted.length !== 3) return "selection counts are partial";
  const consistent = record.kind === "targeted"
    ? (record.total_tests === null) === (record.total_from_run === null)
    : record.total_tests === record.selected_tests && record.total_from_run === null;
  return consistent ? null : "selection counts contradict the run kind";
}

/** Explicit version dispatch never upgrades a historical receipt's meaning. */
// governs: B-d4e38aa0
export function parseTestRunRecord(record, processRoot) {
  const unreadable = (reason) => ({ status: "unreadable", code: "test_run_unreadable", reason, record: null });
  if (!record || !["1.0", "2.0"].includes(record.schema_version)) return unreadable("unsupported or missing test run schema version");
  const errors = validateAgainst(processRoot, RUN_SCHEMA, record, "test run");
  if (errors.length) return unreadable(errors[0]);
  if (record.schema_version === "1.0") return { status: "available", record, interpretation: "legacy/source-inferred", targeted_eligible: false };
  const problem = runtimeRunProblem(record);
  if (problem) return unreadable(problem);
  return { status: "available", record, interpretation: "runtime" };
}

/** Shared clean-commit test-run directory under `<git-common-dir>/gdd/test-runs`, or null outside Git. */
// governs: B-2f5b07fa
export function sharedTestRunsDir(workspace) {
  const commonDir = gitCommonDir(workspace);
  if (!commonDir) return null;
  const canonical = existsSync(commonDir) ? realpathSync(commonDir) : commonDir;
  return join(canonical, "gdd", "test-runs");
}

/** Path to one shared clean-commit test run record under `<git-common-dir>/gdd/test-runs/`. */
// governs: B-2f5b07fa
export function sharedTestRunPath(workspace, id) {
  const dir = sharedTestRunsDir(workspace);
  return dir ? join(dir, `${id}.json`) : null;
}

// governs: B-d4e38aa0, B-69856dc1, B-2f5b07fa
function readTestRunFile(filePath, processRoot, id) {
  let text;
  try { text = readFileSync(filePath, "utf8"); } catch (error) {
    if (error.code === "ENOENT") return { state: "enoent" };
    return { state: "unreadable", result: { status: "unreadable", code: "test_run_unreadable", reason: error.message, record: null } };
  }
  let record;
  try { record = JSON.parse(text); } catch (error) {
    return { state: "unreadable", result: { status: "unreadable", code: "test_run_unreadable", reason: error.message, record: null } };
  }
  if (isPackedFile(record)) {
    try { record = unpackRecord(record); } catch (error) {
      if (!(error instanceof RunPackError)) throw error;
      return { state: "unreadable", result: { status: "unreadable", code: "test_run_unreadable", reason: error.message, record: null } };
    }
  }
  const result = parseTestRunRecord(record, processRoot);
  if (result.status !== "available") return { state: "unreadable", result };
  if (record.id !== id) return { state: "unreadable", result: { status: "unreadable", code: "test_run_unreadable", reason: "run identity differs from its reference", record: null } };
  return { state: "available", result };
}

/** `purged` is supplied only when a caller has a retained purge reference. */
// governs: B-d4e38aa0, B-69856dc1
export function readTestRun(workspace, processRoot, id, { purged = false } = {}) {
  if (typeof id !== "string" || !/^RUN-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}(?:-[0-9]+)?$/.test(id)) return { status: "unreadable", code: "test_run_unreadable", reason: "invalid run reference", record: null };
  const local = readTestRunFile(paths.testRun(workspace, id), processRoot, id);
  if (local.state === "unreadable") return local.result;
  if (local.state === "available") return local.result;
  const sharedPath = sharedTestRunPath(workspace, id);
  if (sharedPath !== null) {
    const shared = readTestRunFile(sharedPath, processRoot, id);
    if (shared.state === "unreadable") return shared.result;
    if (shared.state === "available") {
      // Dirty-tree runs are never read from the shared repository cache.
      if (shared.result.record.dirty !== false) {
        return { status: purged ? "purged" : "missing", id, record: null, shared_rejected: "dirty_run_not_shareable" };
      }
      return { ...shared.result, shared: true };
    }
  }
  return { status: purged ? "purged" : "missing", id, record: null };
}

/** Parse `RUN-<YYYYMMDDTHHMMSSZ>-<head8>[-<seq>].json` filename metadata, or null if malformed. */
// governs: B-fb64c266, B-8d4fc5be
function parseRunFilename(name) {
  const match = /^RUN-([0-9]{8}T[0-9]{6}Z)-([0-9a-f]{8})(?:-([0-9]+))?\.json$/.exec(name);
  if (!match) return null;
  return {
    id: name.slice(0, -".json".length),
    stamp: match[1],
    head8: match[2],
    suffix: match[3] ? Number(match[3]) : 1,
  };
}

/** Deterministic descending order for `RUN-*.json` filenames by timestamp, suffix, and id. */
// governs: B-fb64c266, B-8d4fc5be
function compareRunFilenamesDesc(a, b) {
  if (a.parsed === null && b.parsed === null) return b.name.localeCompare(a.name);
  if (a.parsed === null) return -1;
  if (b.parsed === null) return 1;
  if (b.parsed.stamp !== a.parsed.stamp) return b.parsed.stamp.localeCompare(a.parsed.stamp);
  if (b.parsed.suffix !== a.parsed.suffix) return b.parsed.suffix - a.parsed.suffix;
  return b.parsed.id.localeCompare(a.parsed.id);
}

/**
 * Scan candidate `RUN-*.json` filenames across local `.gdd/test-runs/` and
 * same-checkout `<git-common-dir>/gdd/test-runs/`, ordered newest first.
 */
// governs: B-fb64c266, B-8d4fc5be
function scanTestRunEntries(workspace, { head8 = null } = {}) {
  const dirs = [paths.testRuns(workspace), sharedTestRunsDir(workspace)].filter(Boolean);
  const seen = new Set();
  const entries = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.startsWith("RUN-") || !name.endsWith(".json") || seen.has(name)) continue;
      const parsed = parseRunFilename(name);
      if (head8 !== null) {
        if (parsed ? parsed.head8 !== head8 : !name.includes(`-${head8}`)) continue;
      }
      seen.add(name);
      entries.push({ name, parsed });
    }
  }
  return entries.sort(compareRunFilenamesDesc);
}

/** Build the `--dry-run` `narrowed_preview` payload without spawning runners or mutating state. */
// governs: B-7cd683c7, B-a5f20cf6, B-b16a6272, B-fb64c266
export function buildNarrowedPreview(previewRecord, parentRunId) {
  const BASIS_ORDER = { "unchanged-inputs": 1, "closed-local-imports": 2, "test-file-only": 3 };
  let widestBasis = null;
  const groups = previewRecord.groups.map(group => {
    const reused_invocations = [];
    const rerun_invocations = [];
    for (const inv of group.invocations) {
      if (inv.node_selection?.retained || inv.native_selection?.retained || inv.reused_from) {
        reused_invocations.push({
          invocation_id: inv.invocation_id,
          files: inv.files,
          reused_from: inv.reused_from ?? inv.node_selection?.reused_from ?? { run_id: parentRunId },
        });
      } else if (inv.node_selection) {
        if (inv.node_selection.narrowing_basis && (!widestBasis || BASIS_ORDER[inv.node_selection.narrowing_basis] > BASIS_ORDER[widestBasis])) {
          widestBasis = inv.node_selection.narrowing_basis;
        }
        rerun_invocations.push({
          files: inv.files,
          narrowing_basis: inv.node_selection.narrowing_basis,
          node_selected: inv.node_selection.node_selected,
        });
      } else if (inv.native_selection) {
        rerun_invocations.push({
          files: inv.files,
          native_selected: inv.native_selection.tests,
        });
      }
    }
    return { pattern: group.pattern, reused_invocations, rerun_invocations };
  });
  return {
    parent_run: parentRunId,
    ...(widestBasis ? { narrowing_basis: widestBasis } : {}),
    groups,
  };
}

/** Walk and authenticate every `rerun_of` / `reused_from` ancestor across `RUN-*.json` records. */
// governs: B-8d4fc5be, B-7cd683c7, B-a5f20cf6, B-fb64c266
export function authenticateCompositionChain(context, rootRecord) {
  const visiting = new Set();
  const verified = new Set();
  const loaded = new Map([[rootRecord.id, rootRecord]]);
  const commitModesCache = new Map();
  const commitModes = (commit) => {
    if (!commitModesCache.has(commit)) commitModesCache.set(commit, readCommitGddTreeModes(context.workspace, commit));
    return commitModesCache.get(commit);
  };
  const isSafeChainMetadata = (file, ancCommit, recordCommit) => isRerunExemptMetadataPath(file)
    && isCommitMetadataPathSafe(commitModes(ancCommit), file)
    && isCommitMetadataPathSafe(commitModes(recordCommit), file);
  const readAncestor = (runId) => {
    if (visiting.has(runId)) fail("full_run_unreadable", `cyclic parent chain at ${runId}`, { run_id: runId });
    if (loaded.has(runId)) return loaded.get(runId);
    const anc = readTestRun(context.workspace, context.processRoot, runId);
    if (anc.status !== "available") {
      fail("full_run_unreadable", `parent chain run ${runId} cannot be read: ${anc.reason ?? anc.status}`, { run_id: runId });
    }
    if (anc.record.schema_version !== "2.0" || anc.record.dirty !== false) {
      fail("full_run_unreadable", `parent chain run ${runId} is not a clean schema 2.0 record`, { run_id: runId });
    }
    loaded.set(runId, anc.record);
    return anc.record;
  };
  const visit = (record) => {
    if (visiting.has(record.id)) fail("full_run_unreadable", `cyclic parent chain at ${record.id}`, { run_id: record.id });
    if (verified.has(record.id)) return;
    visiting.add(record.id);
    if (record.dirty !== false) {
      fail("full_run_unreadable", `parent chain run ${record.id} was recorded on a dirty checkout`, { run_id: record.id });
    }
    if (Number.isSafeInteger(record.selected_tests) && Number.isSafeInteger(record.total_tests)) {
      const executed = record.groups.flatMap(g => g.invocations).reduce((sum, inv) => sum + inv.runtime_counts.outcomes.pass + inv.runtime_counts.outcomes.fail, 0);
      if (record.selected_tests !== record.total_tests || record.selected_tests !== executed) {
        fail("full_run_unreadable", `parent chain run ${record.id} leaf counts disagree with selected/total counts`, { run_id: record.id });
      }
    }
    const freshFileModeFiles = new Set(
      record.groups
        .filter(g => g.results === "node")
        .flatMap(g => g.invocations)
        .filter(i => !i.reused_from && i.rerun_of && i.node_fresh)
        .flatMap(i => (i.node_selected ?? []).filter(item => item.mode === "file").map(item => item.file)),
    );
    const hasIsolatedNodeRetry = record.groups.some(
      g => g.results === "node" && g.invocations.some(i => !i.reused_from && i.rerun_of && (i.narrowing_basis === "closed-local-imports" || i.narrowing_basis === "test-file-only")),
    );
    for (const group of record.groups) {
      for (const inv of group.invocations) {
        if (inv.reused_from) {
          const anc = readAncestor(inv.reused_from.run_id);
          const sourceInv = anc.groups.flatMap(g => g.invocations).find(item => item.invocation_id === inv.reused_from.invocation_id);
          if (!sourceInv || sourceInv.verdict !== "pass" || !anc.inputs || !record.inputs
            || fingerprint(reuseInvocation(sourceInv, inv.invocation_id, anc.id)) !== fingerprint(inv)) {
            fail("full_run_unreadable", `reused invocation ${inv.invocation_id} does not match parent ${anc.id}`, { run_id: record.id, parent_run: anc.id });
          }
          const effectiveAncInputs = group.results === "vitest" ? nativeUpgradeInputs(context.workspace, anc, record.inputs, record.commit) : anc.inputs;
          if (!effectiveAncInputs || effectiveAncInputs.environment !== record.inputs.environment) {
            fail("full_run_unreadable", `reused invocation ${inv.invocation_id} lacks matching parent inputs/environment`, { run_id: record.id, parent_run: anc.id });
          }
          const delta = changedTestInputs(effectiveAncInputs, record.inputs);
          const effectiveDelta = group.results === "node" ? delta.filter(file => !isSafeChainMetadata(file, anc.commit, record.commit)) : delta;
          if (effectiveDelta.length > 0 && (!hasIsolatedNodeRetry || effectiveDelta.some(file => !freshFileModeFiles.has(file) || inv.files.includes(file)))) {
            fail("full_run_unreadable", `reused invocation ${inv.invocation_id} parent inputs do not match ${anc.id}`, { run_id: record.id, parent_run: anc.id });
          }
          visit(anc);
        }
        if (!inv.reused_from && inv.rerun_of) {
          const anc = readAncestor(inv.rerun_of.run_id);
          const parentInv = anc.groups.flatMap(g => g.invocations).find(item => item.invocation_id === inv.rerun_of.invocation_id);
          if (!parentInv || parentInv.completion !== "complete" || parentInv.report_validity !== "valid"
            || parentInv.scope_fingerprint !== inv.scope_fingerprint) {
            fail("full_run_unreadable", `retried invocation ${inv.invocation_id} has invalid or mismatched parent ${anc.id}`, { run_id: record.id, parent_run: anc.id });
          }
          if (group.results === "node" && inv.node_fresh) {
            if (!record.inputs || !anc.inputs || record.inputs.environment !== anc.inputs.environment) {
              fail("full_run_unreadable", `node retry ${inv.invocation_id} lacks matching parent inputs/environment`, { run_id: record.id, parent_run: anc.id });
            }
            const delta = changedTestInputs(anc.inputs, record.inputs);
            const effectiveDelta = delta.filter(file => !isSafeChainMetadata(file, anc.commit, record.commit));
            if (inv.narrowing_basis === "unchanged-inputs" && effectiveDelta.length !== 0) {
              fail("full_run_unreadable", `node retry ${inv.invocation_id} claims unchanged-inputs despite changed inputs`, { run_id: record.id, parent_run: anc.id });
            }
            if (inv.narrowing_basis === "closed-local-imports" || inv.narrowing_basis === "test-file-only") {
              if (effectiveDelta.length === 0) {
                fail("full_run_unreadable", `node retry ${inv.invocation_id} claims ${inv.narrowing_basis} with zero changed inputs`, { run_id: record.id, parent_run: anc.id });
              }
              if (effectiveDelta.some(file => !freshFileModeFiles.has(file))) {
                fail("full_run_unreadable", `node retry ${inv.invocation_id} ${inv.narrowing_basis} edit was not executed in file mode`, { run_id: record.id, parent_run: anc.id });
              }
            }
            const mismatch = nodeRetryCompositeCountsMismatch(context.workspace, inv, parentInv);
            if (mismatch) {
              fail("full_run_unreadable", `node retry ${inv.invocation_id} composite counts mismatch: ${mismatch}`, { run_id: record.id, parent_run: anc.id });
            }
          } else if (!inv.legacy_recovery) {
            const effectiveAncInputs = group.results === "vitest" ? nativeUpgradeInputs(context.workspace, anc, record.inputs, record.commit) : anc.inputs;
            if (!effectiveAncInputs || !record.inputs || effectiveAncInputs.environment !== record.inputs.environment) {
              fail("full_run_unreadable", `retry ${inv.invocation_id} lacks matching parent inputs/environment`, { run_id: record.id, parent_run: anc.id });
            }
            const delta = changedTestInputs(effectiveAncInputs, record.inputs);
            if (delta.some(file => !inv.files.includes(file))) {
              fail("full_run_unreadable", `retry ${inv.invocation_id} parent inputs do not match ${anc.id}`, { run_id: record.id, parent_run: anc.id });
            }
          }
          visit(anc);
        }
      }
    }
    visiting.delete(record.id);
    verified.add(record.id);
  };
  visit(rootRecord);
}

/**
 * Resolve and authenticate the newest `kind: "all"` parent run for `gdd test all --rerun-failed`.
 * Requires a clean committed checkout (`B-b7618055`) and refuses newer corrupt runs or dirty/tampered ancestors.
 */
// governs: B-fb64c266, B-b7618055, B-7cd683c7, B-4a48f0b2, B-bc95f54c
export function authenticatedTestAllParent(workspace, processRoot) {
  const { dirty } = repositoryRevision(workspace, true);
  if (dirty) {
    fail("full_run_unreadable", "gdd test all --rerun-failed requires a clean committed checkout", { dirty: true });
  }
  const entries = scanTestRunEntries(workspace);
  let newestAll = null;
  const corrupt = [];
  for (const entry of entries) {
    if (!entry.parsed) {
      fail("full_run_unreadable", `unreadable test run record ${entry.name}`, { path: `.gdd/test-runs/${entry.name}` });
    }
    if (newestAll && entry.parsed.stamp < newestAll.entry.parsed.stamp) break;
    const observed = readTestRun(workspace, processRoot, entry.parsed.id);
    if (observed.status !== "available") {
      corrupt.push(entry);
      continue;
    }
    if (!newestAll && observed.record.kind === "all") {
      newestAll = { entry, record: observed.record };
    }
  }
  if (!newestAll) {
    if (corrupt.length) {
      fail("full_run_unreadable", `newest test run record ${corrupt[0].name} cannot be read`, { run_id: corrupt[0].parsed.id });
    }
    fail("test_rerun_stale", "failed-name retry requires a previous whole-suite run", { run_id: null, reason: "no_previous_run" });
  }
  const newerCorrupt = corrupt.find((item) => item.parsed.stamp >= newestAll.entry.parsed.stamp);
  if (newerCorrupt) {
    fail("full_run_unreadable", `newer test run record ${newerCorrupt.name} cannot be read`, { run_id: newerCorrupt.parsed.id });
  }
  const { record } = newestAll;
  if (record.schema_version !== "2.0" || record.dirty !== false) {
    fail("full_run_unreadable", `parent run ${record.id} is not a clean schema 2.0 record`, { run_id: record.id });
  }
  if (record.groups.some(group => group.invocations.some(inv => inv.node_fresh?.complete === false))) {
    fail("test_rerun_stale", "failed-name retry requires complete authenticated observations; the parent run is incomplete",
      { run_id: record.id, reason: "observation_incomplete" });
  }
  authenticateCompositionChain({ workspace, processRoot }, record);
  return record;
}

/**
 * Discover whether the newest readable `kind: "all"` run at `head` qualifies for
 * automatic reuse by `gdd release verify` (when `--rerun-failed` is false).
 */
// governs: B-8d4fc5be, B-0136909c, B-fb64c266, B-bc95f54c
export function discoverReusableSameHeadRun(context, head) {
  const { workspace, processRoot } = context;
  const ineligible = (reason, extra = {}) => ({ eligible: false, reason, ...extra });
  if (!head || !/^[0-9a-f]{40,64}$/.test(head)) return ineligible("invalid_head");
  const head8 = head.slice(0, 8);
  const entries = scanTestRunEntries(workspace, { head8 });
  let newestAll = null;
  let hasUnstampedCorrupt = false;
  const corruptStamped = [];
  for (const entry of entries) {
    if (!entry.parsed) {
      hasUnstampedCorrupt = true;
      continue;
    }
    if (newestAll && entry.parsed.stamp < newestAll.entry.parsed.stamp) break;
    const observed = readTestRun(workspace, processRoot, entry.parsed.id);
    if (observed.status !== "available") {
      corruptStamped.push(entry);
      continue;
    }
    const record = observed.record;
    if (!newestAll && record.kind === "all" && record.commit === head) {
      newestAll = { entry, record };
    }
  }
  if (hasUnstampedCorrupt) return ineligible("corrupt_run_at_head");
  if (!newestAll) {
    return ineligible(corruptStamped.length ? "corrupt_run_at_head" : "no_same_head_run");
  }
  if (corruptStamped.some((item) => item.parsed.stamp >= newestAll.entry.parsed.stamp)) {
    return ineligible("corrupt_run_at_head", { run_id: newestAll.record.id });
  }
  const { record } = newestAll;
  if (record.schema_version !== "2.0") return ineligible("unsupported_schema", { run_id: record.id });
  if (record.dirty !== false) return ineligible("dirty_run", { run_id: record.id });
  if (record.unconfigured.length > 0) return ineligible("unconfigured_test_files", { run_id: record.id });
  if (record.groups.some((group) => group.verdict !== "pass"
    || group.invocations.some((inv) => inv.verdict !== "pass" || inv.completion !== "complete" || inv.report_validity !== "valid"))) {
    const failed = record.groups.some((group) => group.verdict !== "pass" || group.invocations.some((inv) => inv.verdict !== "pass"));
    return ineligible(failed ? "latest_run_failed" : "observation_incomplete", { run_id: record.id });
  }
  if (!Number.isSafeInteger(record.selected_tests) || !Number.isSafeInteger(record.total_tests) || record.selected_tests !== record.total_tests) {
    return ineligible("observation_incomplete", { run_id: record.id });
  }
  let assigned;
  try {
    ({ assigned } = prepareTestRun(workspace, processRoot, [], null, false));
    preflightFileArguments(workspace, assigned, false);
  } catch (error) {
    if (error instanceof ControllerError) return ineligible("suite_configuration_invalid", { run_id: record.id, code: error.code });
    throw error;
  }
  if (assigned.unconfigured.length > 0) return ineligible("unconfigured_test_files", { run_id: record.id });
  const expectedEntries = assigned.entries.filter((entry) => entry.files.length > 0);
  if (record.groups.length !== expectedEntries.length) {
    return ineligible("scope_changed", { run_id: record.id });
  }
  for (let i = 0; i < expectedEntries.length; i += 1) {
    const entry = expectedEntries[i];
    const group = record.groups[i];
    const expectedResults = entry.native_suite && entry.results === "exit" ? "vitest" : entry.results;
    if (group.pattern !== entry.pattern || group.command !== entry.command || group.results !== expectedResults) {
      return ineligible("scope_changed", { run_id: record.id });
    }
    const expectedScopes = invocationScopes(entry, null, []);
    if (group.invocations.length !== expectedScopes.length) {
      return ineligible("scope_changed", { run_id: record.id });
    }
    for (let j = 0; j < expectedScopes.length; j += 1) {
      const files = expectedScopes[j];
      const inv = group.invocations[j];
      const expectedScopeFp = fingerprint({ pattern: entry.pattern, command: entry.command, results: entry.results, files, names: ".*" });
      if (inv.scope_fingerprint !== expectedScopeFp || fingerprint(inv.files) !== fingerprint(files)) {
        return ineligible("scope_changed", { run_id: record.id });
      }
    }
  }
  const inputsCmp = goalRunInputsComparison(workspace, record, null);
  if (inputsCmp.reason !== "same") {
    return ineligible(inputsCmp.reason, { run_id: record.id });
  }
  try {
    authenticateCompositionChain(context, record);
  } catch (error) {
    if (error instanceof ControllerError && error.code === "full_run_unreadable") {
      return ineligible("ancestor_chain_unreadable", { run_id: record.id });
    }
    throw error;
  }
  return { eligible: true, record };
}

/** The evidence node and its stored run must match the same controller receipt. */
// governs: B-48bb2bf9, B-a5f20cf6
function authenticatedGoalRunRecord(context, tx, evidence, state = null) {
  const { workspace, processRoot } = context;
  const { goalId, graph, events } = tx;
  const attributes = evidence?.attributes;
  if (!attributes || evidence.type !== 'evidence' || evidence.status !== 'verified' || attributes.admissible === false
    || attributes.kind !== 'test_run' || attributes.subject_id !== goalId
    || !graph.edges.some(edge => edge.source === evidence.id && edge.target === goalId && edge.relation === 'verifies')) {
    if (state) state.unreadable = true;
    return null;
  }
  const mode = attributes.mode ?? 'targeted';
  const receipt = events.find(event => event.type === 'evidence.recorded' && event.payload?.node_id === evidence.id
    && event.payload.kind === 'test_run' && event.payload.subject_id === goalId)?.payload;
  if (!['targeted', 'coarse'].includes(mode) || !receipt
    || receipt.evidence_fingerprint !== fingerprint({ ...attributes, admissible: true })) {
    if (state) state.unreadable = true;
    return null;
  }
  const observed = readTestRun(workspace, processRoot, attributes.run_id);
  if (observed.status === 'missing' || observed.status === 'purged') {
    if (state?.missingRunIds && typeof attributes.run_id === 'string') state.missingRunIds.add(attributes.run_id);
    else if (state) state.unreadable = true;
    return null;
  }
  const record = observed.record;
  if (observed.status !== 'available' || record.schema_version !== '2.0'
    || record.kind !== mode || record.goal !== goalId || record.commit !== attributes.commit || record.dirty !== attributes.dirty
    || receipt.run_fingerprint !== fingerprint(record)) {
    if (state) state.unreadable = true;
    return null;
  }
  return record;
}

// Ephemeral selection bases never replace retained failed observations or receipts.
// governs: B-a5f20cf6
const nativeRetryBases = new WeakMap();

/** Resolve the checked parent without modifying its retained failed observations. */
// governs: B-a5f20cf6
function authenticatedNativeParent(context, tx, record, invocation, state) {
  const ref = invocation.rerun_of;
  const previousEvidence = tx.graph.nodes.find(node => node.attributes?.run_id === ref.run_id);
  const parentRun = authenticatedGoalRun(context, tx, previousEvidence, state);
  let parent = parentRun?.groups.flatMap(group => group.invocations).find(item => item.invocation_id === ref.invocation_id);
  if (!parent || parentRun.dirty) return null;
  let inputs = parentRun.inputs;
  if (invocation.legacy_recovery) {
    try {
      const recovered = recoverLegacyVitest(context.workspace, parentRun, record.inputs, path => isBookkeepingPath(path, context.workspace));
      if (fingerprint(recovered.provenance) !== fingerprint(invocation.legacy_recovery)) return null;
      parent = recovered.invocation;
      inputs = recovered.inputs;
    } catch { return null; }
  } else {
    if (parent.scope_fingerprint !== invocation.scope_fingerprint) return null;
    inputs = nativeUpgradeInputs(context.workspace, parentRun, record.inputs, record.commit);
    parent = { ...parent, native_observation: nativeRetryBases.get(parent) ?? parent.native_observation };
  }
  return { parent, inputs };
}

/** A retry cannot survive loss or alteration of any authenticated parent constituent. */
// governs: B-a5f20cf6
function authenticateNativeRetry(context, tx, record, invocation, state) {
  if (!record.inputs || record.dirty) return false;
  const resolved = authenticatedNativeParent(context, tx, record, invocation, state);
  if (!resolved) return false;
  const { parent, inputs } = resolved;
  const selected = nativeSelection(context.workspace, { ...parent, inputs }, record.inputs, invocation.files);
  const combined = selected && nativeComposite(parent.native_observation, invocation.native_fresh, selected);
  if (!selected || fingerprint(selected) !== fingerprint(invocation.native_selected)) return false;
  const expected = combined ?? { ...invocation.native_fresh, complete: false };
  if (fingerprint(expected) !== fingerprint(invocation.native_observation) || !combined && invocation.verdict !== 'fail') return false;
  nativeRetryBases.set(invocation, combined ?? nativeRetryBasis(parent.native_observation, invocation.native_fresh, selected));
  return true;
}

// governs: B-a5f20cf6
function authenticatedConstituent(context, tx, record, invocation, state) {
  if (invocation.rerun_of && !authenticateNativeRetry(context, tx, record, invocation, state)) return false;
  if (!invocation.reused_from) return true;
  if (!record.inputs || record.dirty) return false;
  const ref = invocation.reused_from;
  const previousEvidence = tx.graph.nodes.find(node => node.attributes?.run_id === ref.run_id);
  const previous = authenticatedGoalRun(context, tx, previousEvidence, state);
  const source = previous?.groups.flatMap(group => group.invocations).find(item => item.invocation_id === ref.invocation_id);
  if (!source || source.verdict !== 'pass' || previous.dirty || !previous.inputs
    || fingerprint(reuseInvocation(source, invocation.invocation_id, previous.id)) !== fingerprint(invocation)) return false;
  return true;
}

/** Authenticate both the result and every retained constituent against controller events. */
// governs: B-b7618055, B-48bb2bf9, B-a5f20cf6
export function authenticatedGoalRun(context, tx, evidence, state = { visiting: new Set(), authenticated: new Map() }) {
  const { visiting, authenticated } = state;
  if (evidence && authenticated.has(evidence.id)) return authenticated.get(evidence.id);
  const record = authenticatedGoalRunRecord(context, tx, evidence, state);
  if (!record || visiting.has(record.id) || visiting.size > 1000) return null;
  visiting.add(record.id);
  if (!record.groups.flatMap(group => group.invocations).every(invocation => authenticatedConstituent(context, tx, record, invocation, state))) {
    visiting.delete(record.id);
    if (!state.missingRunIds?.size) state.unreadable = true;
    return null;
  }
  visiting.delete(record.id);
  authenticated.set(evidence.id, record);
  return record;
}

/** Inspect goal test_run authentication, separating missing run files from corrupt or mismatched runs. */
// governs: B-48bb2bf9, B-2f5b07fa
export function inspectGoalRun(context, tx, evidence, sharedState = null) {
  const state = {
    visiting: sharedState?.visiting ?? new Set(),
    authenticated: sharedState?.authenticated ?? new Map(),
    missingRunIds: new Set(),
    unreadable: false,
  };
  const record = authenticatedGoalRun(context, tx, evidence, state);
  if (record) return { status: 'available', record, missing_run_ids: [] };
  if (!state.unreadable && state.missingRunIds.size) {
    return { status: 'missing', record: null, missing_run_ids: [...state.missingRunIds] };
  }
  return { status: 'unreadable', record: null, missing_run_ids: [...state.missingRunIds] };
}

/**
 * The selection refusals a goal test assessment reads as inability to observe
 * the goal test requirement, by refusal code and the `details.cause` its
 * producer wrote. Anything else -- another code, a missing cause, a cause
 * outside its code's list such as `goal_base_commit_invalid` -- is not a test
 * observation and propagates unchanged. Classification never reads a message.
 */
// governs: none
export const WAIVABLE_SELECTION_CAUSES = Object.freeze({
  test_command_unconfigured: Object.freeze(["command_unconfigured", "names_filter_missing"]),
  test_selection_unavailable: Object.freeze([
    "ambiguous_file_arguments", "unsafe_partial_titles", "config_identity_unreadable", "config_changed_during_preparation",
    "registration_context_unproved", "source_unenumerable", "annotation_ownership_ambiguous", "whole_suite_only", "native_path_filter_unsupported",
  ]),
});

/** The waivable cause a refusal carries, or null when it is not one. */
// governs: none
export function waivableSelectionCause(error) {
  if (!(error instanceof ControllerError) || !Object.hasOwn(WAIVABLE_SELECTION_CAUSES, error.code)) return null;
  const cause = error.details?.cause;
  return typeof cause === "string" && WAIVABLE_SELECTION_CAUSES[error.code].includes(cause) ? cause : null;
}

/** The worst completion any group of a run reached, in the order the record parser checks. */
// governs: none
function runCompletion(record) {
  return ["unreadable", "incomplete", "coarse", "complete"].find((status) => record.groups.some((group) => group.completion === status)) ?? null;
}

/**
 * A goal's test attempts in goal event order: each controller `evidence.recorded`
 * of kind `test_run` naming a node, and on a registry goal each `registry.updated`
 * a person's `test all` wrote with its run. Failed, unreadable and inadmissible
 * attempts are attempts too.
 */
// governs: none
function goalTestAttempts(tx) {
  return tx.events.filter((event) => event.type === "evidence.recorded" && event.payload?.kind === "test_run"
    && event.payload.subject_id === tx.goalId && typeof event.payload.node_id === "string"
    || tx.goal.test_registry_required === true && event.type === "registry.updated"
      && event.payload?.action === "test_all" && typeof event.payload.run_id === "string");
}

/**
 * What one attempt establishes, each of run_id, commit, dirty, verdict and
 * completion as `{ value, trust }` with trust `authenticated`, `unverified` or
 * `unknown`; a value is non-null only when authenticated. An evidence attempt's
 * verdict is the controller's receipt; its run_id, commit and dirty are
 * authenticated only when the node still fingerprints as the receipt says,
 * ignoring the ruling `evidence inadmissible` adds. A person's whole-suite
 * attempt names its run on the event, and its verdict, commit and dirty come
 * only from run bytes whose fingerprint the event holds. A ruling is read from
 * the newest `evidence.rejected` for the node and authenticates nothing.
 */
// governs: none
function testAttemptFacts(context, tx, event) {
  const fact = (value, trust) => ({ value: trust === "authenticated" ? value ?? null : null, trust });
  const readRun = (runId) => {
    const observed = readTestRun(context.workspace, context.processRoot, runId);
    if (observed.status === "available") {
      return fingerprint(observed.record) === event.payload.run_fingerprint ? { state: "intact", record: observed.record } : { state: "altered", record: null };
    }
    return { state: observed.status === "unreadable" ? "unreadable" : "missing", record: null };
  };
  const fromBytes = (run, value) => fact(run.record ? value(run.record) : null, run.state === "intact" ? "authenticated" : run.state === "altered" ? "unverified" : "unknown");
  const runVerdict = (record) => record.groups.every((group) => group.verdict === "pass") ? "pass" : "fail";
  if (event.type === "registry.updated") {
    const run = readRun(event.payload.run_id);
    return {
      source_event: event.id, evidence_id: null, run_id: fact(event.payload.run_id, "authenticated"),
      commit: fromBytes(run, (record) => record.commit), dirty: fromBytes(run, (record) => record.dirty),
      verdict: fromBytes(run, runVerdict), completion: fromBytes(run, runCompletion),
      run_record: run.state, admissible: true, inadmissible_reason: null, ruling_event: null,
    };
  }
  const nodeId = event.payload.node_id;
  const node = tx.graph.nodes.find((item) => item.id === nodeId && item.type === "evidence");
  const ruling = tx.events.filter((item) => item.type === "evidence.rejected" && item.payload?.node_id === nodeId).at(-1) ?? null;
  let nodeTrust = "unknown";
  if (node?.attributes) {
    const { inadmissible_reason: _reason, ...attributes } = node.attributes;
    nodeTrust = event.payload.evidence_fingerprint === fingerprint({ ...attributes, admissible: true }) ? "authenticated" : "unverified";
  }
  const run = nodeTrust === "authenticated" ? readRun(node.attributes.run_id) : { state: "unverified", record: null };
  const verdict = ["pass", "fail"].includes(event.payload.verdict) ? fact(event.payload.verdict, "authenticated") : fact(null, "unknown");
  return {
    source_event: event.id, evidence_id: nodeId,
    run_id: fact(node?.attributes?.run_id, nodeTrust), commit: fact(node?.attributes?.commit, nodeTrust), dirty: fact(node?.attributes?.dirty, nodeTrust),
    verdict, completion: run.state === "unverified" ? fact(null, nodeTrust === "unknown" ? "unknown" : "unverified") : fromBytes(run, runCompletion),
    run_record: run.state, admissible: ruling === null,
    inadmissible_reason: typeof ruling?.payload.reason === "string" ? ruling.payload.reason : null, ruling_event: ruling?.id ?? null,
  };
}

/**
 * The read-only snapshot of a goal's newest test attempt, for a close that must
 * say what it knows about its tests: the newest attempt in goal event order,
 * pass or not -- never the newest pass -- with each field's trust;
 * `observation_status` `none` without an attempt, `verified` when every field
 * is authenticated and `unverified` otherwise; and `known_failure`, the last
 * attempt whose fail verdict is authenticated, `current` unless a later attempt
 * authenticated a pass and `historical` then. A fail read from bytes that miss
 * their fingerprint is never a known failure. Nothing is written.
 */
// governs: none
export function goalTestObservation(context, tx) {
  const attempts = goalTestAttempts(tx);
  // Run bytes are read only where a fact needs them: the newest attempt, and a
  // whole-suite attempt whose verdict only its bytes carry.
  const facts = new Map();
  const factsOf = (event) => facts.get(event) ?? facts.set(event, testAttemptFacts(context, tx, event)).get(event);
  const verdictOf = (event) => event.type === "evidence.recorded"
    ? (["pass", "fail"].includes(event.payload.verdict) ? event.payload.verdict : null) : factsOf(event).verdict.value;
  const newest = attempts.length ? factsOf(attempts.at(-1)) : null;
  const failedAt = attempts.findLastIndex((event) => verdictOf(event) === "fail");
  const failed = failedAt === -1 ? null : factsOf(attempts[failedAt]);
  const fields = ["run_id", "commit", "dirty", "verdict", "completion"];
  return {
    observation_status: !newest ? "none" : fields.every((field) => newest[field].trust === "authenticated") ? "verified" : "unverified",
    newest_attempt: newest,
    known_failure: failed && {
      source_event: failed.source_event, evidence_id: failed.evidence_id, run_id: failed.run_id.value,
      standing: attempts.slice(failedAt + 1).some((event) => verdictOf(event) === "pass") ? "historical" : "current",
    },
  };
}

/** POSIX single quotes. `{files}` is one quoted word per path, not one string. */
// governs: none
export function shellQuote(text) {
  return `'${String(text).replaceAll("'", `'\\''`)}'`;
}

/** Escape a title so it is one alternative in `{names}`, not a regex operator. */
// governs: B-406fadd1, B-5128306f
function regexEscape(text) {
  // Escape code units that cannot round-trip through a shell command's UTF-8 argv or Git Bash script input.
  return String(text).replace(/[\0\r\n\uD800-\uDFFF\\^$.*+?()[\]{}|]/g, (character) =>
    character === "\r" ? "\\r"
      : character === "\n" ? "\\n"
      : character === "\0" || /[\uD800-\uDFFF]/.test(character)
        ? "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0")
        : "\\" + character);
}

/** Static annotation declarations, never predictions of runtime titles or counts. */
// governs: B-3a4c8236
export function testCasesIn(workspace, files) {
  const { splits } = splitRepoJsTsFiles(workspace, files);
  return files.flatMap((path) => (splits.get(path)?.declarations ?? [])
    .filter(decl => isTestCaseDeclaration(decl, splits.get(path).declarations)).map((decl) => ({
      path, title: decl.name, start_line: decl.start_line, end_line: decl.end_line,
      verifies: [...decl.verifies],
    })));
}

/** Source metadata only. Missing scanner support is visible and grants no binding. */
// governs: B-3a4c8236
export function testRegistrationsIn(workspace, files) {
  const { splits, unsplittable } = splitRepoJsTsFiles(workspace, files, { reportMissing: true });
  const registrations = files.flatMap((path) => (splits.get(path)?.declarations ?? [])
    .flatMap((decl) => testCaseRegistrations(decl, splits.get(path).declarations).map((site) => ({ path, ...site }))));
  return { registrations: registrations.map((site) => {
    const annotation = site.verifies.length ? 'behaviors' : site.none_reason ? 'none' : 'unannotated';
    return { ...site, annotation, none_reason: annotation === 'none' ? site.none_reason : null };
  }), diagnostics: unsplittable };
}

/** Normalize by real filesystem identity; suffixes and external symlinks never match. */
// governs: B-3a4c8236, B-e5cfcea3
function runtimeFile(workspace, file, files) {
  if (typeof file !== 'string' || !file || file.includes('\0')) return null;
  try {
    const root = realpathSync(workspace);
    const absolute = realpathSync(resolve(root, file));
    const rel = posixRelative(root, absolute);
    if (!rel || escapesRoot(rel)) return null;
    const matches = files.filter((path) => realpathSync(resolve(root, path)) === absolute);
    return matches.length === 1 ? matches[0] : null;
  } catch {
    return null;
  }
}

/** The reason a result carries no registration position; a runner reporting none proves no single test. */
// governs: B-3a4c8236
const POSITION_REQUIRED = 'reported registration file, line and column are required';

/** One binding per reported instance, never one result per source declaration.
 * Call after report validation; invalid/incomplete reports cannot grant authority.
 */
// governs: B-3a4c8236, B-35d0eb2d
export function bindRuntimeResults(workspace, files, registrations, points, { report_validity, completion } = {}) {
  return points.map((point) => {
    const unbound = (status, reason, candidates = []) => ({ ...point, binding: { status, reason, candidates, source: null } });
    if (report_validity !== 'valid' || completion !== 'complete') return unbound('invalid', 'report is not valid and complete');
    if (point.source_registration === false) return unbound('unavailable', 'runner reported a result without a source registration');
    const location = point.location;
    if (!location?.file || [location.line, location.column].includes(undefined)) return unbound('unavailable', POSITION_REQUIRED);
    const { file, line, column } = location;
    if (![line, column].every((n) => Number.isSafeInteger(n) && n > 0)) return unbound('invalid', 'invalid reported registration position');
    const path = runtimeFile(workspace, file, files);
    if (!path) return unbound('invalid', 'reported file is outside the invocation or workspace');
    const matches = registrations.filter((site) => site.path === path && site.line === line && site.column === column);
    const candidates = matches.map((site) => `${site.path}:${site.line}:${site.column}`);
    if (matches.length > 1) return unbound('ambiguous', 'multiple source registrations at the reported position', candidates);
    if (!matches.length) return unbound('unavailable', 'no recognized registration at the reported position');
    const site = matches[0];
    if (!site.metadata_valid) return unbound('invalid', 'registration annotation ownership or syntax is invalid', candidates);
    return { ...point, binding: { status: 'bound', reason: 'exact unique registration position', candidates,
      source: { path, line: site.line, column: site.column, verifies: [...site.verifies], annotation: site.annotation, none_reason: site.none_reason } } };
  });
}

/**
 * Quote each path after applying the explicitly configured file-filter
 * semantics. `{ids}` becomes one quoted argument per listed test id; a
 * template naming `{ids}` without an id list refuses rather than reach the
 * shell as a literal.
 */
// governs: B-406fadd1
export function expandCommand(template, { files, titles, junitPath, namesPattern, ids }) {
  if (placeholders(template).includes("ids") && !Array.isArray(ids)) {
    fail("test_selection_unavailable", "{ids} needs the listed test ids for this invocation", { placeholder: "ids", command: String(template) });
  }
  const names = shellQuote(namesPattern ?? titles.map(regexEscape).join("|"));
  const junit = shellQuote(junitPath ?? "");
  // Match only the template: replacement values may themselves contain brace tokens.
  return String(template).replace(/\{(files|literal_files|file_regex|names|ids|junit)\}/g, (_match, placeholder) =>
    placeholder === "names" ? names : placeholder === "junit" ? junit : placeholder === "ids" ? ids.map(shellQuote).join(" ") : files.map(file =>
      shellQuote(placeholder === "file_regex" ? "^" + regexEscape(file) + "$" : file)).join(" "));
}

/** Legacy file arguments cannot silently omit regex- or glob-sensitive paths. */
// governs: B-406fadd1, B-5128306f, B-e66944f0
export function preflightFileArguments(workspace, assigned, coarse, ...rest) {
  const adapter = rest.length === 0
    ? hostPlatformAdapter()
    : typeof rest[0] === "boolean"
      ? createPlatformAdapter(rest[0] ? "win32" : "posix")
      : resolvePlatformAdapter(rest[0]);
  for (const entry of assigned.entries) {
    if (!placeholders(entry.command).includes('files')) continue;
    const files = commandFiles(workspace, entry, entry.files, coarse);
    // Normalize Windows directory separators only on Windows so literal
    // backslashes on POSIX remain flagged as regex/glob metacharacters.
    if (!files.some(file => /[\\^$*+?()[\]{}|]/.test(adapter.normalizePath(file)))) continue;
    fail('test_selection_unavailable', 'ambiguous file argument semantics; configure {literal_files} for literal paths or {file_regex} for regex filters', { pattern: entry.pattern, files, cause: 'ambiguous_file_arguments' });
  }
}

/** Absolute arguments use the runner's canonical workspace identity. */
// governs: B-406fadd1
function commandFiles(workspace, entry, files, coarse) {
  const explicit = placeholders(entry.command).some(name => ['literal_files', 'file_regex'].includes(name));
  if (!coarse && !explicit) return files;
  const root = realpathSync(workspace);
  return files.map(file => resolve(root, file));
}

/**
 * TAP 13 and TAP 14, and nothing else. A line that is not a version line, a
 * plan, a diagnostic, a test point, a YAML block, or a pragma makes the whole
 * stream unreadable: a result is never inferred from output that matched no
 * form. A plan counts the top-level points, and a count that disagrees is
 * unreadable. `Bail out!` is unreadable: the stream did not finish. A
 * description's `\#` and `\\` are the escapes Node's reporter writes. YAML
 * is read only for `location`, `file`, or `filename` on the test point it
 * follows. Every nested point survives with a report-local identity and parent.
 */
// governs: B-fb64c266, B-5c6dfed9
export function parseTapReport(text) {
  const state = createTapState();
  for (const line of String(text).split(/\n/)) state.push(line.replace(/\r$/, ""));
  return state.finish();
}

/** Read `file` line by line. The suite log is not loaded as one string. */
// governs: B-5c6dfed9
function parseTapFile(file) {
  const state = createTapState();
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const buffer = Buffer.alloc(64 * 1024);
    const decoder = new StringDecoder("utf8");
    let leftover = "";
    let offset = 0;
    while (offset < size) {
      const read = readSync(fd, buffer, 0, buffer.length, offset);
      if (read === 0) break;
      offset += read;
      leftover += decoder.write(buffer.subarray(0, read));
      const lines = leftover.split("\n");
      leftover = lines.pop() ?? "";
      for (const line of lines) {
        state.push(line.replace(/\r$/, ""));
        if (state.failed) return state.finish();
      }
    }
    leftover += decoder.end();
    if (leftover.length) state.push(leftover.replace(/\r$/, ""));
  } finally {
    closeSync(fd);
  }
  return state.finish();
}

// governs: B-5c6dfed9
function createTapState() {
  const points = [];
  const frames = [{ indent: 0, points: [], plan: null, trailingPlan: false }];
  const announced = new Set();
  let version = null;
  let diagnostic = null;
  let reason = null;
  let completion = "unreadable";
  const failParse = (why, state = "unreadable") => { reason ??= why; completion = state; };
  return {
    get failed() { return reason !== null; },
    push(line) {
      if (reason) return;
      if (diagnostic) {
        const close = /^( *)\.\.\.\s*$/.exec(line);
        if (close && close[1].length === diagnostic.indent) { diagnostic = null; return; }
        if (line.trim() && /^ */.exec(line)[0].length < diagnostic.indent) {
          failParse("an unclosed diagnostic block", "incomplete"); return;
        }
        const key = /^( *)(location|file|filename):\s*(.*?)\s*$/.exec(line);
        if (key && key[1].length === diagnostic.indent) {
          const located = tapLocation(key[3]);
          Object.assign(diagnostic.point, located);
          diagnostic.point.location = located.file ? { file: located.file,
            ...(located.line ? { line: located.line } : {}), ...(located.column ? { column: located.column } : {}) } : null;
        }
        return;
      }
      if (!line.trim()) return;
      if (line.includes("\t")) { failParse("tabs are not supported TAP indentation"); return; }
      const versionLine = /^TAP version (13|14)$/.exec(line);
      if (versionLine) {
        if (version || points.length) failParse("a second TAP version line");
        else version = versionLine[1];
        return;
      }
      if (!version) { failParse("the first line is not TAP version 13 or 14"); return; }
      if (/^ *# Subtest:/.test(line)) {
        const depth = /^ */.exec(line)[0].length;
        if (announced.has(depth)) failParse("an announced subtest has no terminal result", "incomplete");
        announced.add(depth);
        return;
      }
      if (/^\s*#/.test(line) || /^\s*pragma [+-][A-Za-z0-9]+\s*$/.test(line)) return;
      if (/^\s*Bail out!/.test(line)) { failParse(line.trim(), "incomplete"); return; }
      const indent = /^ */.exec(line)[0].length;
      const yaml = /^( *)---\s*$/.exec(line);
      if (yaml) {
        const point = points.at(-1);
        if (!point || indent !== point.indent + 2) { failParse("a diagnostic without its own test point"); return; }
        diagnostic = { indent, point }; return;
      }
      let children = null;
      while (frames.at(-1).indent > indent) {
        const child = frames.pop();
        if (child.plan === null) { failParse("a nested stream has no plan", "incomplete"); return; }
        if (child.plan !== child.points.length) { failParse("a nested plan disagrees with its points"); return; }
        if (children) { failParse("a nested stream has no parent result", "incomplete"); return; }
        children = child.points;
      }
      if (frames.at(-1).indent < indent) {
        frames.push({ indent, points: [], plan: null, trailingPlan: false });
      }
      const frame = frames.at(-1);
      const plan = /^ *1\.\.(\d+)(\s+#.*)?$/.exec(line);
      if (plan) {
        if (children) { failParse("a nested stream has no parent result", "incomplete"); return; }
        const count = Number(plan[1]);
        if (!Number.isSafeInteger(count)) failParse("unsafe plan count");
        else if (frame.plan !== null) failParse("a second plan");
        else { frame.plan = count; frame.trailingPlan = frame.points.length > 0 || count === 0; }
        return;
      }
      const point = parseTapPoint(line);
      if (!point) { failParse(`unrecognized line: ${line.trim().slice(0, 80)}`); return; }
      if (frame.trailingPlan) { failParse("a point after a closing plan"); return; }
      if (point.number !== null && (!Number.isSafeInteger(point.number) || point.number !== frame.points.length + 1)) {
        failParse(`point ${point.number} is not ${frame.points.length + 1}`); return;
      }
      announced.delete(indent);
      point.indent = indent;
      point.ordinal = points.length + 1;
      point.result_id = `tap:${point.ordinal}`;
      point.parent_id = null;
      point.kind = children ? "container" : "test";
      point.nesting = frames.length - 1;
      point.context = [];
      point.location = null;
      if (children) {
        for (const child of children) child.parent_id = point.result_id;
        if (point.outcome === "pass" && children.some(child => child.outcome === "fail")) {
          failParse("a passing parent contains a failed child"); return;
        }
      }
      frame.points.push(point);
      points.push(point);
    },
    finish() {
      if (!reason && !version) failParse("the stream has no TAP version");
      if (!reason && announced.size) failParse("an announced subtest has no terminal result", "incomplete");
      if (!reason && diagnostic) failParse("an unclosed diagnostic block", "incomplete");
      if (!reason && frames.length !== 1) failParse("a nested stream has no parent result", "incomplete");
      const root = frames[0];
      if (!reason && root.plan === null) failParse("the stream has no plan", "incomplete");
      if (!reason && root.plan !== root.points.length) failParse(`the plan counts ${root.plan} and the stream has ${root.points.length}`);
      return finishInterchangeReport(points, reason, completion);
    },
  };
}

/** Result identifiers are report-local ordinals, never titles or source guesses. */
// governs: B-5c6dfed9
function finishInterchangeReport(points, reason, completion = "unreadable") {
  if (reason) return { ok: false, code: "results_unreadable", reason, completion, report_validity: "invalid", points };
  const byId = new Map(points.map(point => [point.result_id, point]));
  for (const point of points) {
    const context = [];
    let parent = byId.get(point.parent_id);
    while (parent) { context.unshift(parent.title); parent = byId.get(parent.parent_id); }
    point.context = context;
  }
  return { ok: true, completion: "complete", report_validity: "valid", points };
}

/** Node's TAP reporter writes `\\` for a backslash and `\#` for `#`. */
// governs: none
function unescapeTapDescription(text) {
  let out = "";
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\\" && index + 1 < text.length && (text[index + 1] === "\\" || text[index + 1] === "#")) {
      out += text[index + 1];
      index += 1;
      continue;
    }
    out += text[index];
  }
  return out;
}

/** `ok` / `not ok`, an optional number, a description, and an optional SKIP or TODO directive. */
// governs: B-5c6dfed9
function parseTapPoint(line) {
  const match = /^\s*(ok|not ok)(?=\s|$)(.*)$/.exec(line);
  if (!match) return null;
  let text = match[2].trim();
  let number = null;
  const numbered = /^(\d+)(?:\s+(.*))?$/.exec(text);
  if (numbered) {
    number = Number(numbered[1]);
    text = numbered[2] ?? "";
  }
  if (text.startsWith("- ")) text = text.slice(2);
  else if (text === "-") text = "";
  const directive = /^(.*?)(?:\s+#\s*(skip|todo)\b[\s\S]*)?$/i.exec(text);
  const rawTitle = (directive?.[2] ? directive[1] : text).trim();
  const title = unescapeTapDescription(rawTitle);
  const mark = directive?.[2]?.toLowerCase();
  const skipped = mark === "skip" || mark === "todo";
  const result = skipped ? "skip" : match[1] === "ok" ? "pass" : "fail";
  return { title, result, outcome: mark === "todo" ? "todo" : result, file: null, line: null, column: null, number };
}

/** A YAML scalar. `path:line:column` keeps the line so a point can name one case. */
// governs: B-5c6dfed9
function tapLocation(value) {
  const trimmed = value.trim();
  let scalar = trimmed;
  if (trimmed.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(trimmed)) return { file: null, line: null, column: null };
    scalar = trimmed.slice(1, -1).replaceAll("''", "'");
  } else if (trimmed.startsWith('"')) {
    try { scalar = JSON.parse(trimmed); } catch { return { file: null, line: null, column: null }; }
    if (typeof scalar !== "string") return { file: null, line: null, column: null };
  }
  const located = /^(.*):(\d+):(\d+)$/.exec(scalar);
  if (!located) return { file: scalar, line: null };
  const line = Number(located[2]);
  const column = Number(located[3]);
  return Number.isSafeInteger(line) && line > 0 && Number.isSafeInteger(column) && column > 0
    ? { file: located[1], line, column } : { file: located[1], line: null, column: null };
}

/**
 * JUnit XML reduced to the elements a result is read from. Any other element,
 * a document that does not parse, or a root that is not `testsuites` or
 * `testsuite` is unreadable. Classnames are context only. Explicit file/line/column positions and declared
 * suite totals are read without guessing source identity.
 */
// governs: B-fb64c266, B-5c6dfed9
export function parseJunitReport(text) {
  const elements = new Set(["testsuites", "testsuite", "testcase", "failure", "error", "skipped", "system-out", "system-err", "properties", "property"]);
  const source = String(text).replace(/^\uFEFF/, "");
  const points = [];
  const stack = [];
  let sawRoot = false;
  let sawDeclaration = false;
  let index = 0;
  const failParse = (reason, completion = "unreadable") => finishInterchangeReport(points, reason, completion);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(source) || /[\ud800-\udfff]/u.test(source)) return failParse("invalid XML character");
  while (index < source.length) {
    if (/\s/.test(source[index])) { index += 1; continue; }
    if (source.startsWith("<!--", index)) {
      const end = source.indexOf("-->", index + 4);
      if (end < 0) return failParse("an unclosed comment", "incomplete");
      const comment = source.slice(index + 4, end);
      if (comment.includes("--") || comment.endsWith("-")) return failParse("invalid XML comment");
      index = end + 3;
      continue;
    }
    if (source.startsWith("<?", index)) {
      const end = source.indexOf("?>", index + 2);
      if (end < 0) return failParse("an unclosed declaration", "incomplete");
      const declaration = source.slice(index, end + 2);
      if (sawDeclaration || sawRoot || index !== 0 || !/^<\?xml\s+version=(['"])1\.0\1(?:\s+encoding=(['"])[A-Za-z][A-Za-z0-9._-]*\2)?(?:\s+standalone=(['"])(?:yes|no)\3)?\s*\?>$/.test(declaration)) return failParse("unsupported or misplaced XML declaration");
      sawDeclaration = true;
      index = end + 2;
      continue;
    }
    if (source.startsWith("<![CDATA[", index)) {
      const end = source.indexOf("]]>", index + 9);
      if (end < 0) return failParse("an unclosed CDATA section", "incomplete");
      if (!["failure", "error", "skipped", "system-out", "system-err"].includes(stack.at(-1)?.name)) return failParse("CDATA outside a message element");
      index = end + 3;
      continue;
    }
    if (source[index] !== "<") {
      // Character data inside an element is the tool's message, not a verdict.
      // At the top level it matched no form. An entity this parser does not
      // know is not a form either.
      if (!stack.length) return failParse("text outside an element");
      if (!["failure", "error", "skipped", "system-out", "system-err"].includes(stack.at(-1).name)) return failParse("text outside a message element");
      const next = source.indexOf("<", index);
      const raw = source.slice(index, next < 0 ? source.length : next);
      if (raw.includes("]]>") || decodeXml(raw) === null) return failParse("an unrecognized entity");
      index = next < 0 ? source.length : next;
      continue;
    }
    const closing = source[index + 1] === "/";
    const start = index + (closing ? 2 : 1);
    const nameMatch = /^[A-Za-z_][\w.-]*/.exec(source.slice(start));
    if (!nameMatch) return failParse("a tag with no name");
    const name = nameMatch[0];
    if (!elements.has(name)) return failParse(`unrecognized element ${name}`);
    if (!closing && stack.length === 0) {
      if (sawRoot) return failParse("a second root element");
      if (name !== "testsuites" && name !== "testsuite") return failParse(`root ${name} is not testsuites or testsuite`);
      sawRoot = true;
    }
    index = start + name.length;
    if (closing) {
      while (index < source.length && /\s/.test(source[index])) index += 1;
      if (source[index] !== ">") return failParse("a closing tag carries an attribute");
      index += 1;
      if (!stack.length || stack[stack.length - 1].name !== name) return failParse(`a mismatched </${name}>`);
      const frame = stack.pop();
      const problem = closeJunitFrame(frame, stack, points);
      if (problem) return failParse(problem);
      continue;
    }
    const attributes = Object.create(null);
    let separated = false;
    while (index < source.length && source[index] !== ">" && source[index] !== "/") {
      if (/\s/.test(source[index])) { separated = true; index += 1; continue; }
      const attr = /^[A-Za-z_][\w.-]*/.exec(source.slice(index));
      if (!attr) return failParse("an attribute with no name");
      if (!separated) return failParse(`attribute ${attr[0]} is not separated`);
      separated = false;
      index += attr[0].length;
      while (index < source.length && /\s/.test(source[index])) index += 1;
      if (source[index] !== "=") return failParse(`attribute ${attr[0]} has no value`);
      index += 1;
      while (index < source.length && /\s/.test(source[index])) index += 1;
      const quote = source[index];
      if (quote !== '"' && quote !== "'") return failParse(`attribute ${attr[0]} is not quoted`);
      const end = source.indexOf(quote, index + 1);
      if (end < 0) return failParse(`attribute ${attr[0]} is not closed`);
      const rawValue = source.slice(index + 1, end);
      if (rawValue.includes("<")) return failParse(`attribute ${attr[0]} contains <`);
      const decoded = decodeXml(rawValue);
      if (decoded === null) return failParse(`attribute ${attr[0]} has an unrecognized entity`);
      if (Object.hasOwn(attributes, attr[0])) return failParse(`attribute ${attr[0]} is repeated`);
      attributes[attr[0]] = decoded;
      index = end + 1;
    }
    if (!junitChildAllowed(name, stack.at(-1)?.name)) return failParse(`misplaced element ${name}`);
    if (["testcase", "testsuite"].includes(name)) {
      for (const key of ["line", "column"]) {
        if (attributes[key] !== undefined && (!/^\d+$/.test(attributes[key]) || !Number.isSafeInteger(Number(attributes[key])) || Number(attributes[key]) < 1)) return failParse(`invalid ${key} position`);
      }
    }
    const owner = stack.at(-1);
    if (owner?.name === "testcase" && ["failure", "error", "skipped"].includes(name)) {
      if (owner.outcomeTag && owner.outcomeTag !== name) return failParse("conflicting testcase outcomes");
      owner.outcomeTag = name;
    }
    const frame = { name, attributes, start: points.length, point: name === "testcase" || name === "testsuite" ? junitPoint(attributes, name === "testsuite" ? "container" : "test") : null };
    if (source[index] === "/") {
      if (source[index + 1] !== ">") return failParse("a tag that does not close");
      index += 2;
      const problem = closeJunitFrame(frame, stack, points);
      if (problem) return failParse(problem);
      continue;
    }
    if (source[index] !== ">") return failParse("a tag that does not close");
    index += 1;
    stack.push(frame);
  }
  if (stack.length) return failParse("an unclosed element", "incomplete");
  if (!sawRoot) return failParse(source.trim() ? "the document has no testsuites or testsuite" : "an empty document");
  return finishInterchangeReport(points, null);
}

/** The interchange hierarchy is closed; outcome tags belong directly to cases. */
// governs: B-5c6dfed9
function junitChildAllowed(name, parent) {
  const children = {
    testsuites: ['testsuite'],
    testsuite: ['testsuite', 'testcase', 'properties', 'system-out', 'system-err'],
    testcase: ['failure', 'error', 'skipped', 'system-out', 'system-err'],
    properties: ['property'],
  };
  return parent ? (children[parent] ?? []).includes(name) : name === 'testsuites' || name === 'testsuite';
}

/** Closing a suite checks every declared count against its reported descendants. */
// governs: B-5c6dfed9
function closeJunitFrame(frame, stack, points) {
  if (frame.name === 'testcase') {
    const point = frame.point;
    point.ordinal = points.length + 1;
    point.result_id = `junit:${point.ordinal}`;
    points.push(point);
  }
  if (frame.name === 'testsuite' || frame.name === 'testsuites') {
    const leaves = points.slice(frame.start).filter(point => point.kind === 'test');
    const counts = { tests: leaves.length, failures: leaves.filter(p => p.failure_kind === 'failure').length,
      errors: leaves.filter(p => p.failure_kind === 'error').length, skipped: leaves.filter(p => p.outcome === 'skip').length };
    for (const [key, count] of Object.entries(counts)) {
      const value = frame.attributes[key];
      if (value !== undefined && (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) !== count)) {
        return `declared ${key} disagrees with reported cases`;
      }
    }
    if (frame.name === 'testsuite') {
      const point = frame.point;
      point.ordinal = points.length + 1;
      point.result_id = `junit:${point.ordinal}`;
      point.outcome = point.result = leaves.some(p => p.outcome === 'fail') ? 'fail' : 'pass';
      for (const child of points.slice(frame.start)) if (child.parent_id === null) child.parent_id = point.result_id;
      points.push(point);
    }
  }
  // Verdict tags have already been checked to be direct children of testcase.
  noteJunit(frame.name, stack);
  return null;
}

/** A testcase or suite keeps only its own explicit position; classname is context, never a file. */
// governs: B-5c6dfed9
function junitPoint(attributes, kind = 'test') {
  const file = attributes.file || null;
  const location = file ? { file } : {};
  for (const key of ['line', 'column']) {
    const value = attributes[key];
    if (value !== undefined && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0) location[key] = Number(value);
  }
  return { title: attributes.name ?? '', file, line: location.line ?? null, column: location.column ?? null,
    location: Object.keys(location).length ? location : null, result: 'pass', outcome: 'pass', kind,
    parent_id: null, context: [], classname: attributes.classname ?? null };
}

/** A child failure, error or skipped sets only its own testcase's verdict. */
// governs: B-5c6dfed9
function noteJunit(name, stack) {
  const parent = stack.at(-1);
  if (parent?.name !== 'testcase') return;
  if (name === 'failure' || name === 'error') {
    parent.point.outcome = parent.point.result = 'fail';
    parent.point.failure_kind = name;
  } else if (name === 'skipped' && parent.point.result !== 'fail') parent.point.outcome = parent.point.result = 'skip';
}

/** XML entities this parser accepts. Anything else is an unrecognized form. */
// governs: B-5c6dfed9
function decodeXml(text) {
  let out = "";
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== "&") { out += text[index]; continue; }
    const end = text.indexOf(";", index + 1);
    if (end < 0) return null;
    const token = text.slice(index + 1, end);
    const entities = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
    const named = Object.hasOwn(entities, token) ? entities[token] : null;
    if (named) out += named;
    else if (/^#(?:x[0-9a-fA-F]+|\d+)$/.test(token)) {
      const code = token[1] === 'x' ? Number.parseInt(token.slice(2), 16) : Number(token.slice(1));
      if (!(code === 9 || code === 10 || code === 13 || code >= 0x20 && code <= 0xd7ff || code >= 0xe000 && code <= 0xfffd || code >= 0x10000 && code <= 0x10ffff)) return null;
      out += String.fromCodePoint(code);
    }
    else return null;
    index = end;
  }
  return out;
}

/** Legacy projection retained until the runtime run writer replaces schema 1.0.
 * It grants source annotations only through the runtime binder, never through a
 * title, enclosing range or enumeration order. Unlocated observations stay unannotated.
 */
// governs: B-3a4c8236
export function assignParsedResults(workspace, cases, points) {
  const files = [...new Set(cases.map((entry) => entry.path))];
  const { registrations } = testRegistrationsIn(workspace, files);
  return bindRuntimeResults(workspace, files, registrations, points.map((point) => ({
    ...point, location: point.location ?? (point.file ? { file:point.file, line:point.line, column:point.column } : null),
  })), { report_validity: "valid", completion: "complete" }).map((point) => ({ path: point.binding.source?.path ?? '(unattributed)', title:point.title,
    verifies:point.binding.source?.verifies ?? [], result:point.result }));
}

/** True for exactly the ids the controller allocates for a run, `RUN-<UTC stamp>-<commit prefix>[-n]`, and nothing else. */
// governs: B-b7618055
function isRunId(id) {
  const processRoot = fileURLToPath(new URL('../', import.meta.url));
  return typeof id === 'string' && validate(id, loadSchema(processRoot, 'test-run.schema.json').$defs.runtime.properties.id).length === 0;
}

/** Only exact controller bookkeeping path identities qualify for the dirtiness exemption. */
// governs: B-b7618055, B-7cd683c7
function isBookkeepingPath(path, workspace, indexStatus = ' ') {
  const parts = path.split('/');
  if (parts[0] !== '.gdd') return false;
  // The locally selected goal and the installed bundle version stamp. The file is
  // git-ignored, belongs to one checkout alone, and is never an input any test reads,
  // so an install writing its own version into it changes nothing a recorded run ran.
  if (path === '.gdd/context.json') return true;
  if (path === '.gdd/session-todo.md') return isSessionTodoBookkeeping(workspace, indexStatus);
  if (parts[1] === 'sessions') return isSessionBookkeeping(workspace, path, indexStatus);
  if (parts[1] === 'goals' && parts.length === 4) {
    return idPattern('GOAL').test(parts[2]) && ['goal.json', 'graph.json', 'events.jsonl', 'goal.md', 'registry.json'].includes(parts[3]);
  }
  // A release record is controller state a release verify writes itself, between the run it
  // narrows and the narrowed run; it is never an input any test reads.
  if (parts[1] === 'releases' && parts.length === 3) {
    const release = /^(.*)\.json$/.exec(parts[2]);
    return release !== null && idPattern('REL').test(release[1]);
  }
  const processRoot = fileURLToPath(new URL('../', import.meta.url));
  if (parts[1] === 'test-runs' && parts.length === 3) {
    const match = /^(.*)\.(json|log)$/.exec(parts[2]);
    return match !== null && isRunId(match[1]);
  }
  if (parts[1] === 'close-attempts' && parts.length === 3) return isCloseAttemptFileName(parts[2]);
  if (isSealablePath(path)) return isSealedCertificationRecord(workspace, path, indexStatus);
  if (parts[1] === 'usage' && parts.length === 5 && /^[0-9a-f]{64}\.json$/.test(parts[4])) {
    return validate({ kind: parts[2], id: parts[3] }, loadSchema(processRoot, 'usage.schema.json').properties.subject).length === 0;
  }
  return false;
}

/** Only an untracked, regular, non-symlink `.gdd/session-todo.md` file qualifies as checkout-local bookkeeping. */
// governs: B-b7618055
function isSessionTodoBookkeeping(workspace, indexStatus) {
  if (indexStatus !== ' ' && indexStatus !== '?') return false;
  try {
    const dotGdd = lstatSync(join(workspace, '.gdd'));
    if (dotGdd.isSymbolicLink() || !dotGdd.isDirectory()) return false;
    const todo = lstatSync(join(workspace, '.gdd', 'session-todo.md'));
    if (todo.isSymbolicLink() || !todo.isFile()) return false;
  } catch {
    return false;
  }
  const env = gitProcessEnv();
  const tracked = spawnSync('git', ['-C', workspace, 'ls-files', '--cached', '-z', '--', '.gdd/session-todo.md'], { encoding: 'utf8', env });
  if (tracked.status !== 0 || tracked.stdout.split('\0').some(Boolean)) return false;
  const staged = spawnSync('git', ['-C', workspace, 'diff', '--cached', '--name-only', '-z', '--', '.gdd/session-todo.md'], { encoding: 'utf8', env });
  if (staged.status !== 0 || staged.stdout.split('\0').some(Boolean)) return false;
  return true;
}

/** Session output must retain its validated journal boundary, including disposable untracked cache verification. */
// governs: B-b7618055, B-700d3fde
function isSessionBookkeeping(workspace, path, indexStatus) {
  const isJournal = path === '.gdd/sessions/events.jsonl';
  const match = /^\.gdd\/sessions\/(SESSION-[a-f0-9]{24})\/session\.json$/.exec(path);
  if (!isJournal && !match) return false;
  const processRoot = fileURLToPath(new URL('../', import.meta.url));
  const context = { workspace, processRoot, intent: 'targeted provenance', explicitOperationId: null };
  try {
    const eventsPath = paths.sessionEvents(workspace);
    const eventsExist = existsSync(eventsPath);
    const events = eventsExist ? sessionReplay(context).events : [];
    const ids = journalSessionIds(events);
    if (isJournal) {
      if (!ids.length) return false;
      if (!isRegularSessionArtifact(workspace, '.gdd/sessions/events.jsonl', indexStatus)) return false;
      for (const id of ids) {
        const record = readSession(context, id);
        if (sessionStatus({ ...context, now: record.recorded_at }, record).timing !== 'known') return false;
      }
      return true;
    }
    if (eventsExist) {
      if (!isRegularSessionArtifact(workspace, '.gdd/sessions/events.jsonl', ' ')) return false;
      for (const id of ids) {
        const record = readSession(context, id);
        if (sessionStatus({ ...context, now: record.recorded_at }, record).timing !== 'known') return false;
      }
    }

    const sessionId = match[1];
    if (indexStatus !== ' ' && indexStatus !== '?') return false;
    const env = gitProcessEnv();
    const tracked = spawnSync('git', ['-C', workspace, 'ls-files', '--cached', '-z', '--', path], { encoding: 'utf8', env });
    if (tracked.status !== 0 || tracked.stdout.split('\0').some(Boolean)) return false;
    const staged = spawnSync('git', ['-C', workspace, 'diff', '--cached', '--name-only', '-z', '--', path], { encoding: 'utf8', env });
    if (staged.status !== 0 || staged.stdout.split('\0').some(Boolean)) return false;
    if (!isRegularSessionArtifact(workspace, path, indexStatus)) return false;
    const raw = readFileSync(join(workspace, path), 'utf8');
    if (conflictMarkerLine(raw) !== null) return false;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.id !== sessionId) return false;
    if (validateAgainst(processRoot, 'session.schema.json', parsed).length > 0) return false;
    if (ids.includes(sessionId)) {
      const snapFingerprint = fingerprint(parsed);
      return events.some((event) => event.session_id === sessionId && fingerprint(event.payload.record) === snapFingerprint);
    }
    const ignored = spawnSync('git', ['-C', workspace, 'check-ignore', '--no-index', '-q', '--', path], { encoding: 'utf8', env });
    return ignored.status === 0;
  } catch { return false; } // Unreadable, unauthenticated, or forged session output remains dirty.
}

/** A restored worktree cannot hide a staged symlink or different session bytes. */
// governs: B-b7618055, B-e5cfcea3
function isRegularSessionArtifact(workspace, path, indexStatus) {
  const parts = path.split('/');
  for (let length = 1; length <= parts.length; length++) {
    const stat = lstatSync(join(workspace, ...parts.slice(0, length)));
    if (length === parts.length ? !stat.isFile() : !stat.isDirectory()) return false;
  }
  if (indexStatus === ' ' || indexStatus === '?') return true;
  const index = spawnSync('git', ['-C', workspace, 'ls-files', '--stage', '--', path], { encoding: 'utf8', env: gitProcessEnv() });
  if (index.status !== 0 || !/^100(644|755) [a-f0-9]+ 0\t/.test(index.stdout)) return false;
  const staged = spawnSync('git', ['-C', workspace, 'show', `:${path}`], { encoding: 'utf8', env: gitProcessEnv() });
  return staged.status === 0 && lf(staged.stdout) === lf(readFileSync(join(workspace, path), 'utf8'));
}

/**
 * The names `certify run` and `evidence record` write: the live and last receipts, and the reviewer's
 * stderr log and returned report under `.gdd/reviews/<goal>/`. A name of this shape is only a candidate;
 * its bytes must still match the digest sealed when the controller wrote it.
 */
// governs: B-b7618055
function isCertificationRecordPath(path) {
  if (path === '.gdd/.certify-receipts.json' || path === '.gdd/.certify-last.json') return true;
  const parts = path.split('/');
  return parts.length === 4 && parts[1] === 'reviews' && idPattern('GOAL').test(parts[2])
    && /^[^/]+\.(stderr\.log|report\.json|exhausted\.json)$/.test(parts[3]);
}

/**
 * A file inside one run's own directory: `.gdd/runs/<goal>/<run>/…` for `gdd run` and proposal
 * assessments, `.gdd/runs/plans/<plan>/<run>/…` for plan advisor runs. Like a certification record, the
 * shape only nominates a file; its bytes must match the seal written when the run finished.
 */
// governs: B-b7618055
function isRunOutputPath(path) {
  const parts = path.split('/');
  if (parts[0] !== '.gdd' || parts[1] !== 'runs' || parts.some(part => part === '' || part === '.' || part === '..')) return false;
  return parts[2] === 'plans' ? parts.length >= 6 : idPattern('GOAL').test(parts[2]) && parts.length >= 5;
}

// governs: B-b7618055
const isSealablePath = (path) => isCertificationRecordPath(path) || isRunOutputPath(path);

/**
 * Where the seals live: a file in this checkout's own git directory, which git status never lists and no
 * commit carries. null outside a git checkout, where no clean check reads a seal.
 */
// governs: B-b7618055
function certificationSealsPath(workspace) {
  const found = spawnSync('git', ['-C', workspace, 'rev-parse', '--path-format=absolute', '--git-path', 'gdd/certification-records.json'], { encoding: 'utf8', env: gitProcessEnv() });
  return found.status === 0 && found.stdout.trim() ? found.stdout.trim() : null;
}

/** Seals the controller has recorded, by workspace-relative path; anything unreadable seals nothing. */
// governs: B-b7618055
function readCertificationSeals(file) {
  if (!file || !existsSync(file)) return {};
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    return value && value.version === 1 && value.files && typeof value.files === 'object' && !Array.isArray(value.files) ? value.files : {};
  } catch { return {}; } // A damaged seal file authenticates nothing, so every record it named stays dirty.
}

// governs: B-b7618055
const certificationDigest = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

/**
 * Records the digests of files the controller has just written, in one write of the seal file. Seals
 * for files no longer on disk are dropped. A lost race between two writers loses a seal, and the file it
 * named then counts as dirty.
 */
// governs: B-b7618055
function sealFiles(workspace, absolutePaths) {
  const named = absolutePaths.map(absolute => ({ absolute, path: posixRelative(workspace, absolute) }));
  for (const { path } of named) {
    if (!isSealablePath(path)) fail('invalid_value', `${path} is not controller output the controller seals`, { path });
  }
  const file = certificationSealsPath(workspace);
  if (!file) return;
  const files = {};
  for (const [name, digest] of Object.entries(readCertificationSeals(file))) {
    if (isSealablePath(name) && existsSync(join(workspace, name))) files[name] = digest;
  }
  for (const { absolute, path } of named) files[path] = certificationDigest(readFileSync(absolute));
  mkdirSync(dirname(file), { recursive: true });
  writeJsonAtomic(file, { version: 1, files });
}

/** Seals one certification record the controller has just written, so an edited, forged or foreign copy stays dirty. */
// governs: B-b7618055
export function sealCertificationRecord(workspace, absolutePath) {
  sealFiles(workspace, [absolutePath]);
}

/**
 * Seals every regular file in a finished run's directory, at any depth: the brief, each rung's stdout and
 * stderr, and whatever the rung left there. Symbolic links and other non-regular entries are not sealed,
 * so they stay dirty. A run that never finishes leaves its directory unsealed, and dirty.
 */
// governs: B-b7618055
export function sealRunOutput(workspace, dir) {
  const found = [];
  const walk = (at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const absolute = join(at, entry.name);
      if (entry.isDirectory()) walk(absolute);
      else if (entry.isFile()) found.push(absolute);
    }
  };
  if (existsSync(dir)) walk(dir);
  if (found.length) sealFiles(workspace, found);
}

/** Controller output is exempt only as the regular file, with the exact bytes, the controller sealed. */
// governs: B-b7618055
function isSealedCertificationRecord(workspace, path, indexStatus) {
  const sealed = readCertificationSeals(certificationSealsPath(workspace))[path];
  if (typeof sealed !== 'string') return false;
  try {
    return isRegularSessionArtifact(workspace, path, indexStatus) && certificationDigest(readFileSync(join(workspace, path))) === sealed;
  } catch { return false; } // A record missing or unreadable as it is checked stays dirty.
}

/** The caller supplies its authoritative held lock, never ownership inferred from a PID file. */
// governs: B-b7618055
function isOwnedControllerLock(workspace, entry, lock) {
  if (!lock || !Number.isInteger(lock.fd)) return false;
  const relativePath = lock.kind === 'carry' ? '.gdd/.carry.lock'
    : lock.kind === undefined && idPattern('GOAL').test(lock.goalId) ? `.gdd/goals/${lock.goalId}/.write.lock` : null;
  if (!relativePath) return false;
  const path = join(workspace, relativePath);
  if (entry !== `?? ${relativePath}` || lock.path !== path) return false;
  try {
    const held = fstatSync(lock.fd);
    const current = lstatSync(path);
    return held.isFile() && current.isFile() && held.dev === current.dev && held.ino === current.ino
      && readFileSync(path, 'utf8') === `${process.pid}\n`;
  } catch { return false; }
}

/**
 * The workspace paths `from..to` changes that are not controller bookkeeping, in git's order: what makes a
 * run recorded at `from` no longer describe `to`. A diff git cannot make refuses `git_command_failed`.
 */
// governs: B-b7618055, B-9ab1b387
export function committedChangesOutsideBookkeeping(workspace, from, to) {
  const diff = spawnSync("git", ["-C", workspace, "diff", "--relative", "--name-only", "-z", "--no-renames", from, to, "--"], { encoding: "utf8", env: gitProcessEnv(), maxBuffer: 1 << 28 });
  if (diff.status !== 0) fail("git_command_failed", `git diff failed: ${String(diff.stderr || diff.error?.message || "").trim()}`, { workspace, from, to });
  return diff.stdout.split('\0').filter(Boolean).filter(path => !isBookkeepingPath(path, workspace));
}

/**
 * True when each of `paths` has at `commit` exactly the bytes it had at `base`, or is absent at both.
 * A commit git does not have describes nothing, so it is false; a diff git cannot make refuses `git_command_failed`.
 */
// governs: B-7d943de1
export function unchangedSinceBase(workspace, base, commit, paths) {
  if (!paths.length) return true;
  const known = spawnSync("git", ["-C", workspace, "cat-file", "-e", `${commit}^{commit}`], { encoding: "utf8", env: gitProcessEnv() });
  if (known.status !== 0) return false;
  const diff = spawnSync("git", ["-C", workspace, "diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", base, commit, "--", ...paths.map(path => `:(literal)${path}`)],
    { encoding: "utf8", env: gitProcessEnv(), maxBuffer: 1 << 28 });
  if (diff.status !== 0) fail("git_command_failed", `git diff failed: ${String(diff.stderr || diff.error?.message || "").trim()}`, { workspace, from: base, to: commit });
  return diff.stdout === "";
}

/**
 * The test files `record` shows failing: the file of a failing invocation that ran only it, and the file of
 * each failing testcase bound to its registration.
 */
// governs: B-7d943de1
export function failingRunFiles(record) {
  const files = new Set();
  for (const invocation of record.groups.flatMap(group => group.invocations)) {
    if (invocation.verdict !== "fail") continue;
    if (invocation.files.length === 1) files.add(invocation.files[0]);
    for (const instance of invocation.instances ?? []) {
      if (instance.outcome === "fail" && instance.binding?.source?.path) files.add(instance.binding.source.path);
    }
  }
  return files;
}

/** Classify NUL-delimited `git status --porcelain=v1 -z` entries into non-`.gdd/` and `.gdd/` paths. */
// governs: B-fb64c266, B-b7618055, B-473384e9, B-9da8d4a1
function classifyStatusEntries(workspace, entries, targeted, ownedGoalLock) {
  const nonGddPaths = new Set();
  const gddPaths = new Set();
  let unclassifiableDirty = false;
  const addPath = (path) => (path === '.gdd' || path.startsWith('.gdd/') ? gddPaths : nonGddPaths).add(path);
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (entry.length < 4 || entry[2] !== ' ') {
      unclassifiableDirty = true;
      continue;
    }
    const isRenameOrCopy = /[RC]/.test(entry.slice(0, 2));
    const path = entry.slice(3);
    const origPath = isRenameOrCopy ? entries[++index] : null;
    if (isRenameOrCopy && (typeof origPath !== 'string' || !origPath)) unclassifiableDirty = true;
    if (targeted && (isOwnedControllerLock(workspace, entry, ownedGoalLock) || isOwnedControllerLock(workspace, entry, ownedGoalLock?.carry))) continue;
    if (!(targeted && isBookkeepingPath(path, workspace, entry[0]))) addPath(path);
    if (isRenameOrCopy && typeof origPath === 'string' && origPath && !(targeted && isBookkeepingPath(origPath, workspace))) addPath(origPath);
  }
  return { unclassifiableDirty, nonGddPaths, gddPaths };
}

/** Collect dirty `.gdd/` paths from ignored test-runs, session-todo, and session trees. */
// governs: B-fb64c266, B-b7618055, B-473384e9, B-9da8d4a1
function collectTargetedGddDirtiness(workspace, gddPaths) {
  const ignored = spawnSync("git", ["-C", workspace, "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", ":(icase).gdd/test-runs"], { encoding: "utf8", env: gitProcessEnv(), maxBuffer: 1 << 28 });
  if (ignored.status !== 0) fail("git_command_failed", `git ls-files failed: ${String(ignored.stderr || ignored.error?.message || "").trim()}`, { workspace });
  for (const path of ignored.stdout.split('\0').filter(Boolean)) {
    const hidden = /^\.gdd\/test-runs\/RUN-[^/]*\.scratch\//i.test(path) || /^\.gdd\/test-runs\/RUN-[^/]*\.(json|log)(\/|$)/i.test(path);
    const scratch = /^\.gdd\/test-runs\/(RUN-[^/]+)\.scratch\//.exec(path);
    if (hidden && !isBookkeepingPath(path, workspace) && !(scratch && isRunId(scratch[1]))) gddPaths.add(path);
  }
  const cachedTodo = spawnSync("git", ["-C", workspace, "ls-files", "--cached", "-z", "--", ".gdd/session-todo.md"], { encoding: "utf8", env: gitProcessEnv() });
  if (cachedTodo.status !== 0) fail("git_command_failed", `git ls-files failed: ${String(cachedTodo.stderr || cachedTodo.error?.message || "").trim()}`, { workspace });
  if (!cachedTodo.stdout.split('\0').some(Boolean)) {
    try {
      lstatSync(join(workspace, '.gdd', 'session-todo.md'));
      if (!isBookkeepingPath('.gdd/session-todo.md', workspace)) gddPaths.add('.gdd/session-todo.md');
    } catch (error) {
      if (error.code !== 'ENOENT') gddPaths.add('.gdd/session-todo.md');
    }
  }
  if (sessionTreeDirty(workspace)) {
    let dotGddInvalid = false;
    try {
      const st = lstatSync(join(workspace, '.gdd'));
      dotGddInvalid = st.isSymbolicLink() || !st.isDirectory();
    } catch { dotGddInvalid = true; }
    gddPaths.add(dotGddInvalid ? '.gdd' : '.gdd/sessions');
  }
}

/** Targeted provenance ignores only controller output, never selection/configuration inputs. */
// governs: B-fb64c266, B-b7618055, B-473384e9, B-9da8d4a1
export function repositoryRevision(workspace, targeted = false, ownedGoalLock = null, { includePaths = false } = {}) {
  const commit = currentHead(workspace);
  if (!/^[0-9a-f]{40,64}$/.test(commit)) {
    fail("git_command_failed", "gdd test all needs a git commit to name the run, and this workspace has none", { workspace });
  }
  const status = spawnSync("git", ["-C", workspace, "status", "--porcelain=v1", "-z", "--untracked-files=all"], {
    encoding: "utf8",
    env: gitProcessEnv(),
  });
  if (status.status !== 0) {
    fail("git_command_failed", `git status failed: ${String(status.stderr || "").trim()}`, { workspace });
  }
  const entries = status.stdout.split('\0');
  if (entries.pop() !== '') {
    return includePaths ? { commit, dirty: true, unclassifiable_dirty: true, non_gdd_paths: [], gdd_paths: [] } : { commit, dirty: true };
  }
  const { unclassifiableDirty, nonGddPaths, gddPaths } = classifyStatusEntries(workspace, entries, targeted, ownedGoalLock);
  if (targeted) collectTargetedGddDirtiness(workspace, gddPaths);
  const dirty = unclassifiableDirty || nonGddPaths.size > 0 || gddPaths.size > 0;
  if (!includePaths) return { commit, dirty };
  return {
    commit,
    dirty,
    unclassifiable_dirty: unclassifiableDirty,
    non_gdd_paths: [...nonGddPaths].sort(),
    gdd_paths: [...gddPaths].sort(),
  };
}

/**
 * Targeted disk scan over `.gdd/sessions/SESSION-*` (even when gitignored) so symlinked,
 * conflict-marked, malformed, forged, or foreign session artifacts always fail clean checks.
 */
// governs: B-b7618055
function sessionTreeDirty(workspace) {
  let gddStat = null;
  try { gddStat = lstatSync(join(workspace, '.gdd')); } catch (error) {
    if (error.code === 'ENOENT') return false;
    return true;
  }
  if (gddStat.isSymbolicLink() || !gddStat.isDirectory()) return true;
  const sessionsDir = join(workspace, '.gdd', 'sessions');
  let sessionsStat = null;
  try { sessionsStat = lstatSync(sessionsDir); } catch (error) {
    if (error.code === 'ENOENT') return false;
    return true;
  }
  if (sessionsStat.isSymbolicLink() || !sessionsStat.isDirectory()) return true;
  const env = gitProcessEnv();
  for (const entry of readdirSync(sessionsDir)) {
    if (!/^SESSION-/i.test(entry)) continue;
    const dir = join(sessionsDir, entry);
    let dirStat;
    try { dirStat = lstatSync(dir); } catch { return true; }
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return true;
    const walkSessionDir = (currentDir, prefix) => {
      for (const child of readdirSync(currentDir)) {
        const childAbs = join(currentDir, child);
        const childRel = `${prefix}/${child}`;
        let childStat;
        try { childStat = lstatSync(childAbs); } catch { return true; }
        if (childStat.isSymbolicLink()) return true;
        if (childStat.isDirectory()) {
          if (walkSessionDir(childAbs, childRel)) return true;
          continue;
        }
        if (!childStat.isFile()) return true;
        const cached = spawnSync('git', ['-C', workspace, 'ls-files', '--cached', '-z', '--', childRel], { encoding: 'utf8', env });
        if (cached.status !== 0) fail('git_command_failed', `git ls-files failed: ${String(cached.stderr || cached.error?.message || '').trim()}`, { workspace });
        if (!cached.stdout.split('\0').some(Boolean) && !isBookkeepingPath(childRel, workspace)) return true;
      }
      return false;
    };
    if (walkSessionDir(dir, `.gdd/sessions/${entry}`)) return true;
  }
  return false;
}

/** True when any release file contains `runId`. An unreadable release refuses rather than being treated as a citation or as none. */
// governs: B-fb64c266
function citedByRelease(workspace, runId) {
  const root = paths.releasesRoot(workspace);
  if (!existsSync(root)) return false;
  for (const name of readdirSync(root)) {
    if (!name.endsWith(".json")) continue;
    let text;
    try {
      text = readFileSync(join(root, name), "utf8");
    } catch (error) {
      fail("unreadable_state", `.gdd/releases/${name} cannot be read: ${error.message}`, { path: `.gdd/releases/${name}` });
    }
    if (text.includes(runId)) return true;
  }
  return false;
}

/** A goal's test registry citing a run keeps that run: goal close authenticates it later. */
// governs: B-9c432645
function citedByRegistry(workspace, runId) {
  return listGoals(workspace).some((goalId) => registryText(workspace, goalId).includes(runId));
}

/** A registry's stored text, or nothing when the goal has none. */
// governs: B-9c432645
function registryText(workspace, goalId) {
  const path = paths.registry(workspace, goalId);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

/**
 * Delete `kind: all` runs older than 30 days that no release or goal test registry cites. A file
 * that does not parse, or that is not a `kind: all` run, is left where it
 * is: its age and its citations are then unknown. A targeted run is not
 * deleted here.
 */
// governs: B-fb64c266, B-69856dc1
function purgeExpiredAllRuns(workspace, processRoot, now) {
  const root = paths.testRuns(workspace);
  if (!existsSync(root)) return [];
  const current = readTimestamp(now);
  const purged = [];
  for (const name of readdirSync(root)) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -".json".length);
    let value;
    try {
      value = JSON.parse(readFileSync(join(root, name), "utf8"));
    } catch {
      continue;
    }
    // A packed record keeps these top-level fields as they are inside its body.
    const packed = isPackedFile(value) ? value : null;
    if (packed) value = value.body;
    if (!value || value.kind !== "all" || value.id !== id || typeof value.started_at !== "string") continue;
    const started = readTimestamp(value.started_at);
    if (started === null || current === null || current - started <= RETENTION_MS) continue;
    if (citedByRelease(workspace, id) || citedByRegistry(workspace, id)) continue;
    // A packed file the reader would refuse, whether in its packed form or as the record it unpacks to, is unreadable here too.
    if (packed && readTestRun(workspace, processRoot, id).status !== "available") continue;
    rmSync(join(root, name), { force: true });
    rmSync(join(root, `${id}.log`), { force: true });
    rmSync(join(root, `${id}.scratch`), { recursive: true, force: true });
    purged.push(id);
  }
  return purged.sort();
}

/** The three names a run leaves in `.gdd/test-runs`; git is told to ignore them, so they stay out of commits. */
// governs: B-2fa1f532
const RUN_RECORD_EXCLUDES = [".gdd/test-runs/RUN-*.json", ".gdd/test-runs/RUN-*.log", ".gdd/test-runs/RUN-*.scratch/"];

/**
 * Runs `action` while holding a lock beside the exclude file, so two first runs do not both append the
 * lines. The lock is waited for up to three seconds and never taken from its recorded owner, as the
 * other controller locks are: two runs that both judged an owner gone could each remove the other's
 * new lock and append together. A run that cannot take it throws, appends nothing, and the caller
 * logs why; the next run adds the lines.
 */
// governs: B-2fa1f532
function withExcludeFileLock(file, action) {
  const path = `${file}.gdd.lock`;
  const deadline = Date.now() + 3000;
  for (;;) {
    let fd;
    try { fd = acquireSessionLock(path, { reclaim: false }); }
    catch (error) {
      if (error.code !== "session_busy") throw error;
      // Only a regular file is read: a pipe would block the read for good. Whatever else sits at the path, or cannot be read, leaves its owner unknown, and the wait ends at the deadline.
      let owner = "";
      let released = false;
      try {
        if (lstatSync(path).isFile()) owner = readFileSync(path, "utf8").trim();
      } catch (unread) {
        released = unread.code === "ENOENT";
      }
      let running = true;
      if (/^[1-9][0-9]*$/.test(owner)) {
        try { process.kill(Number(owner), 0); } catch (killed) { running = killed.code !== "ESRCH"; }
      }
      if (!running) throw new Error(`${path} belongs to process ${owner}, which is no longer running; delete it if no gdd run is starting`);
      if (Date.now() >= deadline) throw new Error(`${path} is still held by process ${owner || "unknown"} after 3 seconds`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, released ? 1 : 10);
      continue;
    }
    try { return action(); }
    finally { closeSync(fd); rmSync(path, { force: true }); }
  }
}

/** A path as a literal gitignore pattern: git reads `[`, `*`, `?` and `\` in it, and a leading `#` or `!`. */
// governs: B-2fa1f532
const escapeGitignore = (path) => path.replace(/[\\[\]*?]/g, "\\$&").replace(/^[#!]/, "\\$&");

/**
 * Makes sure the repository's shared exclude file (`git rev-parse --git-path info/exclude`, read by
 * every worktree and never committed) holds the run-record names, adding only the lines it lacks. A
 * workspace below the repository root gets its lines prefixed with that path, written as a literal
 * pattern, because a pattern with a slash in it is anchored at the top. A line counts as present the
 * way git reads it: trailing spaces and a carriage return are dropped, leading whitespace is part of
 * the pattern. The file is read first and the lock is taken only to append, so a lock that cannot be
 * taken never reports lines that are already there as missing. `runId`, when given, is the run about to
 * write its files, so a rule that singles out that run's name is found too.
 * Returns null when the lines are there, else the reason they could not be added, for the run's log.
 */
// governs: B-2fa1f532
export function ensureRunRecordsExcluded(workspace, runId = null) {
  const found = spawnSync("git", ["-C", workspace, "rev-parse", "--git-path", "info/exclude", "--show-prefix"], { encoding: "utf8", env: gitProcessEnv() });
  if (found.status !== 0) return `run records were not added to the repository's exclude file: ${(found.stderr || found.error?.message || "git rev-parse failed").trim()}`;
  const [location, prefix = ""] = found.stdout.split("\n");
  const file = resolve(workspace, location.trim());
  const wanted = RUN_RECORD_EXCLUDES.map(line => escapeGitignore(prefix.replace(/\n$/, "")) + line);
  const read = () => {
    const present = existsSync(file) ? readFileSync(file, "utf8") : "";
    const have = new Set(present.split("\n").map(line => line.replace(/\r$/, "").replace(/ +$/, "")));
    return { present, missing: wanted.filter(line => !have.has(line)) };
  };
  const append = (all) => withExcludeFileLock(file, () => {
    const { present, missing } = read();
    const lines = all ? wanted : missing;
    if (!lines.length) return;
    appendFileSync(file, `${present === "" || present.endsWith("\n") ? "" : "\n"}# gdd: run records stay out of commits; gdd test prune removes the superseded ones\n${lines.join("\n")}\n`);
  });
  try {
    if (read().missing.length) {
      mkdirSync(dirname(file), { recursive: true });
      append(false);
    }
    // The lines being in the file does not mean git obeys them: a later negation, or a rule that outranks the file, shows the records again.
    let shown = shownRunRecordRule(workspace, runId);
    if (shown !== null && shown.source !== null && resolve(workspace, shown.source) === file) {
      // A later rule in this very file wins over the earlier lines, so the lines are said again after it.
      append(true);
      shown = shownRunRecordRule(workspace, runId);
    }
    return shown === null ? null : `run records stay visible to git: ${shown.reason}`;
  } catch (error) {
    return `run records were not added to the exclude file ${file}: ${error.message}`;
  }
}

/**
 * Asks git whether a run's own record, log and scratch folder are ignored, as it would decide it now,
 * for the run that is about to write them and for a name no date-specific rule can single out.
 * Returns null when all of them are, else `{ source, reason }`: the file holding the rule that shows one
 * (null when no rule names it) and a sentence for the log.
 */
// governs: B-2fa1f532
function shownRunRecordRule(workspace, runId) {
  const samples = [".gdd/test-runs/RUN-00000000T000000Z-00000000", ...(runId ? [`.gdd/test-runs/${runId}`] : [])]
    .flatMap(stem => [`${stem}.json`, `${stem}.log`, `${stem}.scratch/report.txt`]);
  const checked = spawnSync("git", ["-C", workspace, "check-ignore", "-v", "-n", "--no-index", "--", ...samples], { encoding: "utf8", env: gitProcessEnv() });
  if (checked.status !== 0 && checked.status !== 1) return { source: null, reason: `git check-ignore could not confirm it: ${(checked.stderr || checked.error?.message || "no reason given").trim()}` };
  for (const line of checked.stdout.split("\n").filter(Boolean)) {
    const [rule, path] = line.split("\t");
    const match = /^([^:]*):([^:]*):(.*)$/.exec(rule ?? "");
    const [source, number, pattern] = match ? match.slice(1) : ["", "", ""];
    if (pattern === "" || pattern.startsWith("!")) {
      return { source: source || null, reason: source ? `${source}:${number} (${pattern}) shows ${path}` : `no rule ignores ${path}` };
    }
  }
  return null;
}

/** A run id that any goal's evidence cites, whether or not its record is still on disk. A graph that cannot be read refuses: its citations are unknown. */
// governs: B-a0fdf0fb
function runIdCited(workspace, id) {
  for (const goalId of listGoals(workspace)) {
    const path = paths.graph(workspace, goalId);
    if (!existsSync(path)) continue;
    let text;
    try { text = readFileSync(path, "utf8"); }
    catch (error) { fail("unreadable_state", `.gdd/goals/${goalId}/graph.json cannot be read, so the run ids it cites are unknown: ${error.message}`, { path: `.gdd/goals/${goalId}/graph.json` }); }
    if (text.includes(`"${id}"`)) return true;
  }
  return false;
}

/**
 * Delete a goal's superseded run records: those its own evidence cites that are neither the run of its
 * latest or newest admissible test evidence nor, followed through `reused_from` and `rerun_of`, a
 * parent of one. A goal whose keep set cannot be read keeps everything. A record git tracks is kept
 * unless `includeTracked`. The scratch folder and log go first and the record last, so an interruption
 * leaves a valid record. Returns what was deleted and what was kept, with the reason.
 */
// governs: B-88f2f5a5
// governs: B-88f2f5a5
function citedByOtherGoal(workspace, goalId, runId) {
  return listGoals(workspace).some((other) => {
    if (other === goalId) return false;
    if (registryText(workspace, other).includes(runId)) return true;
    const graphPath = paths.graph(workspace, other);
    return existsSync(graphPath) && readFileSync(graphPath, "utf8").includes(runId);
  });
}

/**
 * Delete a goal's superseded targeted/coarse runs once no standing citation,
 * active retry lineage or tracked file holds them; shared clean mirrors not
 * cited by another goal are removed alongside the local record.
 */
// governs: B-88f2f5a5
export function pruneSupersededRuns(workspace, processRoot, goalId, { dryRun = false, includeTracked = false } = {}) {
  const graph = readJson(paths.graph(workspace, goalId));
  const newestFirst = (a, b) => b.id.localeCompare(a.id, "en", { numeric: true });
  const cited = graph.nodes.filter(node => node.type === "evidence" && node.attributes?.kind === "test_run"
    && node.attributes.subject_id === goalId && typeof node.attributes.run_id === "string").sort(newestFirst);
  const newest = cited.find(node => node.status === "verified" && node.attributes.admissible !== false
    && graph.edges.some(edge => edge.source === node.id && edge.target === goalId && edge.relation === "verifies"));
  const keep = new Map();
  for (const [node, reason] of [[cited[0], "latest"], [newest, "newest"]]) if (node && !keep.has(node.attributes.run_id)) keep.set(node.attributes.run_id, reason);
  for (const id of registryText(workspace, goalId).match(/RUN-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}(?:-[0-9]+)?/g) ?? []) if (!keep.has(id)) keep.set(id, "registry");
  const queue = [...keep.keys()];
  let readable = true;
  while (queue.length && readable) {
    const observed = readTestRun(workspace, processRoot, queue.shift());
    if (observed.status !== "available" || observed.record.schema_version !== "2.0") { readable = false; break; }
    for (const invocation of observed.record.groups.flatMap(group => group.invocations)) {
      for (const ref of [invocation.reused_from, invocation.rerun_of]) {
        if (ref?.run_id && !keep.has(ref.run_id)) { keep.set(ref.run_id, "parent"); queue.push(ref.run_id); }
      }
    }
  }
  const ids = [...new Set(cited.map(node => node.attributes.run_id))].filter(isRunId);
  const deleted = [];
  const kept = [];
  const tracked = listTrackedFiles(workspace, [".gdd/test-runs"]);
  const root = paths.testRuns(workspace);
  for (const id of ids) {
    const record = join(root, `${id}.json`);
    const shared = sharedTestRunPath(workspace, id);
    const sharedOnly = !existsSync(record) && Boolean(shared && existsSync(shared));
    if (!existsSync(record) && !sharedOnly) continue;
    if (!readable) { kept.push({ run_id: id, reason: "lineage_unreadable" }); continue; }
    if (keep.has(id)) { kept.push({ run_id: id, reason: keep.get(id) }); continue; }
    const observed = readTestRun(workspace, processRoot, id);
    if (observed.status !== "available" || observed.record.schema_version !== "2.0" || !["targeted", "coarse"].includes(observed.record.kind) || observed.record.goal !== goalId) {
      kept.push({ run_id: id, reason: "not_a_goal_run" });
      continue;
    }
    const names = [`${id}.scratch`, `${id}.log`, `${id}.json`];
    // A scratch folder is a directory, so it is tracked when git lists any file beneath it.
    const isTracked = name => tracked.some(path => path === `.gdd/test-runs/${name}` || path.startsWith(`.gdd/test-runs/${name}/`));
    if (!includeTracked && names.some(isTracked)) { kept.push({ run_id: id, reason: "tracked" }); continue; }
    let bytes = 0;
    for (const name of names) {
      const path = join(root, name);
      try { bytes += lstatSync(path).isDirectory() ? 0 : lstatSync(path).size; } catch { continue; }
      if (!dryRun) rmSync(path, { recursive: true, force: true });
    }
    if (shared && existsSync(shared) && !citedByOtherGoal(workspace, goalId, id)) {
      try {
        bytes += lstatSync(shared).size;
        if (!dryRun) rmSync(shared, { force: true });
      } catch {}
    }
    deleted.push({ run_id: id, bytes });
  }
  return { goal_id: goalId, deleted, kept, lineage_unreadable: !readable };
}

/** Plan deletions without mutating state; unknown coverage retains every run. */
// governs: B-70f2f880
export function coveredTargetedRuns(workspace, processRoot, release) {
  const covered = new Set(release.goal_ids);
  const citations = new Map();
  try {
    for (const id of listReleases(workspace)) {
      const record = JSON.parse(readFileSync(paths.release(workspace, id), "utf8"));
      if (record.id !== id || validateAgainst(processRoot, "release.schema.json", record, "release").length) return [];
      for (const goal of record.goal_ids) covered.add(goal);
    }
    for (const goal of listGoals(workspace)) {
      const graph = JSON.parse(readFileSync(paths.graph(workspace, goal), "utf8"));
      if (graph.goal_id !== goal || validateAgainst(processRoot, "graph.schema.json", graph, "graph").length) return [];
      for (const node of graph.nodes) {
        if (node.type !== "evidence" || node.attributes?.kind !== "test_run") continue;
        const id = node.attributes.run_id;
        if (typeof id !== "string") return [];
        if (!citations.has(id)) citations.set(id, new Set());
        citations.get(id).add(goal);
      }
    }
  } catch {
    return [];
  }
  return [...citations].filter(([id, goals]) => {
    if (![...goals].some(goal => release.goal_ids.includes(goal)) || [...goals].some(goal => !covered.has(goal))) return false;
    const run = readTestRun(workspace, processRoot, id);
    return run.status === "available" && run.record.kind === "targeted"
      && (!run.record.goal || covered.has(run.record.goal));
  }).map(([id]) => id).sort();
}

// governs: none
function runStamp(now) {
  return String(now).replace(/\.\d+(?=Z$)/, "").replace(/[-:]/g, "");
}

// governs: B-a0fdf0fb
function allocateRunId(workspace, now, commit) {
  // A deleted record leaves its id cited by evidence, so a file test alone would hand the id out again.
  const taken = id => {
    const shared = sharedTestRunPath(workspace, id);
    return existsSync(paths.testRun(workspace, id)) || (shared !== null && existsSync(shared)) || runIdCited(workspace, id);
  };
  const base = `RUN-${runStamp(now)}-${commit.slice(0, 8)}`;
  if (!taken(base)) return base;
  let suffix = 2;
  while (taken(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

/**
 * Read `name` from `env`, matching keys case-insensitively on `win32`. Treats
 * `undefined` and `null` as unset and empty strings as defined.
 */
// governs: B-4f4fdb6e
function readSuiteEnvEntry(env, name, caseInsensitive) {
  if (!env || typeof env !== "object") return { defined: false, value: undefined };
  if (!caseInsensitive) {
    if (!Object.hasOwn(env, name)) return { defined: false, value: undefined };
    const raw = env[name];
    return raw === undefined || raw === null ? { defined: false, value: undefined } : { defined: true, value: String(raw) };
  }
  const upper = name.toUpperCase();
  let fallback = null;
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() !== upper) continue;
    const raw = env[key];
    if (raw === undefined || raw === null) continue;
    if (key === upper) return { defined: true, value: String(raw) };
    if (fallback === null) fallback = String(raw);
  }
  return fallback === null ? { defined: false, value: undefined } : { defined: true, value: fallback };
}

/**
 * Strip `FORCE_COLOR` (the suite writes to files, not a terminal; inherited
 * `FORCE_COLOR` also makes Node warn about `NO_COLOR`) and `undefined`
 * values without mutating `env`.
 */
// governs: B-fb64c266, B-c8117655, B-4f4fdb6e
function copySuiteEnvWithoutForceColor(env, caseInsensitive) {
  const out = {};
  if (!env || typeof env !== "object") return out;
  for (const key of Object.keys(env)) {
    if (env[key] === undefined) continue;
    const upper = caseInsensitive ? key.toUpperCase() : key;
    if (upper === "FORCE_COLOR" || upper === "GDD_RUN_SANDBOX") continue;
    out[key] = env[key];
  }
  return out;
}

/**
 * Resolve and validate the per-user OS compile-cache directory outside `TMPDIR`
 * scratch: `XDG_CACHE_HOME` or `HOME`/OS homedir (`Library/Caches` on darwin,
 * `.cache` on other POSIX) on POSIX; `LOCALAPPDATA`, `XDG_CACHE_HOME`, or
 * `USERPROFILE`/OS homedir (`AppData\Local`) case-insensitively on `win32`.
 * Returns `{ cacheDir, resolvedPaths }` or `null` on invalid/colliding paths.
 */
// governs: B-4f4fdb6e, B-e66944f0
export function resolveSuiteCacheDir(env, opts = {}) {
  if (!opts || typeof opts !== "object" || Array.isArray(opts)) {
    fail("invalid_value", "resolveSuiteCacheDir options must be an object", { opts });
  }
  const resolvedHostPlatform = Object.hasOwn(opts, "hostPlatform")
    ? createPlatformAdapter(opts.hostPlatform).hostPlatform
    : hostPlatformAdapter().hostPlatform;
  const { platform, win32Mode, pathApi, realpath, stat, probeHomedir, cacheName } = opts;
  const fallbackHome = () => {
    try {
      if (typeof probeHomedir === "function") return probeHomedir();
      if (platform === resolvedHostPlatform) return homedir();
    } catch {
      return null;
    }
    return null;
  };
  let rawRoot;
  let segments = [];
  if (win32Mode) {
    const cacheEnv = ["LOCALAPPDATA", "XDG_CACHE_HOME"].map(name => readSuiteEnvEntry(env, name, true)).find(entry => entry.defined && entry.value.length > 0);
    if (cacheEnv) {
      rawRoot = cacheEnv.value;
    } else {
      const profileEnv = readSuiteEnvEntry(env, "USERPROFILE", true);
      if (profileEnv.defined && profileEnv.value.length > 0) rawRoot = profileEnv.value;
      else rawRoot = fallbackHome();
      if (!rawRoot) return null;
      segments = ["AppData", "Local"];
    }
  } else {
    const xdgEnv = readSuiteEnvEntry(env, "XDG_CACHE_HOME", false);
    if (xdgEnv.defined && xdgEnv.value.length > 0) {
      rawRoot = xdgEnv.value;
    } else {
      const homeEnv = readSuiteEnvEntry(env, "HOME", false);
      if (homeEnv.defined && homeEnv.value.length > 0) rawRoot = homeEnv.value;
      else rawRoot = fallbackHome();
      if (!rawRoot) return null;
      segments = platform === "darwin" ? ["Library", "Caches"] : [".cache"];
    }
  }
  if (typeof rawRoot !== "string" || rawRoot.length === 0 || rawRoot.includes("\0") || /[\r\n]/.test(rawRoot)) return null;
  if (!pathApi.isAbsolute(rawRoot)) return null;
  let canonicalRoot;
  try {
    canonicalRoot = realpath(rawRoot);
    if (typeof canonicalRoot !== "string" || !pathApi.isAbsolute(canonicalRoot)) return null;
    if (!stat(canonicalRoot).isDirectory()) return null;
  } catch {
    return null;
  }
  let current = canonicalRoot;
  const resolvedPaths = [canonicalRoot];
  let missing = false;
  for (const seg of [...segments, cacheName]) {
    current = pathApi.join(current, seg);
    resolvedPaths.push(current);
    if (missing) continue;
    let entryStat;
    try {
      entryStat = stat(current);
    } catch (error) {
      if (error?.code === "ENOENT") {
        missing = true;
        continue;
      }
      return null;
    }
    const isDirOrLink = entryStat.isDirectory() || (typeof entryStat.isSymbolicLink === "function" && entryStat.isSymbolicLink());
    if (!isDirOrLink) return null;
    try {
      const resolved = realpath(current);
      if (typeof resolved !== "string" || !pathApi.isAbsolute(resolved) || !stat(resolved).isDirectory()) return null;
      current = resolved;
      resolvedPaths.push(current);
    } catch {
      return null;
    }
  }
  return { cacheDir: current, resolvedPaths };
}

/**
 * Collect canonical (and absolute raw) workspace and `.gdd` roots so a cache
 * path beneath the workspace or an externalized `.gdd` symlink is always
 * refused. Returns `null` when workspace or an existing `.gdd` cannot resolve.
 */
// governs: B-4f4fdb6e
function workspaceContainmentRoots(workspace, pathApi, realpath, stat) {
  let canonicalWorkspace;
  try {
    canonicalWorkspace = realpath(workspace);
  } catch {
    return null;
  }
  if (typeof canonicalWorkspace !== "string" || !pathApi.isAbsolute(canonicalWorkspace)) return null;
  const gddRaw = pathApi.join(workspace, ".gdd");
  const roots = [canonicalWorkspace, pathApi.join(canonicalWorkspace, ".gdd")];
  if (pathApi.isAbsolute(workspace)) roots.push(workspace, gddRaw);
  let gddExists = true;
  try {
    stat(gddRaw);
  } catch (error) {
    if (error?.code === "ENOENT") gddExists = false;
    else return null;
  }
  if (gddExists) {
    try {
      const canonicalGdd = realpath(gddRaw);
      if (typeof canonicalGdd !== "string" || !pathApi.isAbsolute(canonicalGdd)) return null;
      roots.push(canonicalGdd);
    } catch {
      return null;
    }
  }
  return roots;
}

// governs: B-fb64c266, B-c8117655, B-4f4fdb6e, B-e66944f0
export function testSuiteEnv(env = process.env, workspace = null, probe = {}) {
  const adapter = resolveAdapterOption(probe);
  const platform = adapter.hostPlatform;
  const win32Mode = adapter.kind === "win32";
  const pathApi = probe.path ?? adapter.path;
  const suiteEnv = copySuiteEnvWithoutForceColor(env, win32Mode);
  if (readSuiteEnvEntry(env, "NODE_COMPILE_CACHE", win32Mode).defined) return suiteEnv;
  if (readSuiteEnvEntry(env, "NODE_DISABLE_COMPILE_CACHE", win32Mode).defined) return suiteEnv;
  const realpath = probe.realpath ?? realpathSync;
  const stat = probe.stat ?? lstatSync;
  const uid = probe.uid !== undefined ? probe.uid : (!win32Mode && typeof process.getuid === "function" ? process.getuid() : null);
  const cacheName = uid !== null && uid !== undefined ? `gdd-node-compile-cache-${uid}` : "gdd-node-compile-cache";
  const resolved = resolveSuiteCacheDir(env, { platform, win32Mode, pathApi, realpath, stat, probeHomedir: probe.homedir, cacheName });
  if (!resolved) return suiteEnv;
  if (workspace !== null && workspace !== undefined && workspace !== "") {
    const roots = workspaceContainmentRoots(workspace, pathApi, realpath, stat);
    if (!roots) return suiteEnv;
    if (resolved.resolvedPaths.some(candidate => roots.some(root => withinRoot(root, candidate, pathApi)))) {
      return suiteEnv;
    }
  }
  suiteEnv.NODE_COMPILE_CACHE = resolved.cacheDir;
  return suiteEnv;
}

/** Preserve Windows verbatim shell argv and avoid MSYS2 `-c` backslash/path rewriting. */
// governs: B-5128306f, B-fb64c266, B-4f4fdb6e, B-e66944f0
function shellExecutionSpec(shell, command, stdoutPath, suiteEnv, target = hostPlatformAdapter()) {
  const adapter = resolvePlatformAdapter(target);
  if (adapter.kind !== "win32") return { args: shell.args, scriptPath: null, env: suiteEnv };
  const env = adapter.shellEnv(suiteEnv);
  const scriptPath = `${resolve(stdoutPath)}.sh`;
  writeFileSync(scriptPath, `${command}\n`, "utf8");
  return { args: ["-c", `. ${shellQuote(scriptPath)}`], scriptPath, env };
}

/**
 * Run `command` with stdout and stderr each in its own file. The bytes are
 * not accumulated in the process. Returns the actual exit status or signal.
 */
// governs: B-fb64c266, B-4f4fdb6e, B-5128306f, B-e66944f0
export function runShell(workspace, command, stdoutPath, stderrPath, env = process.env, probe = {}) {
  const adapter = resolveAdapterOption(probe);
  const shell = testShell(command, { ...probe, platform: adapter.hostPlatform });
  const stdoutFd = openSync(stdoutPath, "w");
  const stderrFd = openSync(stderrPath, "w");
  let scriptPath = null;
  try {
    const suiteEnv = testSuiteEnv(env, workspace, { ...probe, adapter });
    const spec = shellExecutionSpec(shell, command, stdoutPath, suiteEnv, adapter);
    scriptPath = spec.scriptPath;
    const result = spawnSync(shell.file, spec.args, {
      cwd: workspace,
      stdio: ["ignore", stdoutFd, stderrFd],
      env: spec.env,
    });
    if (result.error) throw result.error;
    return { exit_code: result.status, signal: result.signal };
  } finally {
    closeSync(stdoutFd);
    closeSync(stderrFd);
    if (scriptPath) rmSync(scriptPath, { force: true });
  }
}

// governs: B-c8117655
const RUN_POOL = fileURLToPath(new URL("./run-pool.mjs", import.meta.url));

// Inline child runner for pre_verify so timeouts kill the whole process group
// (detached PGID on POSIX; taskkill /T /F on win32), keep bounded tail buffers,
// and flush stdout before exiting so >64 KB outputs never truncate JSON.
// governs: B-8d4fc5be, B-fb64c266, B-8f1acf91
const PRE_VERIFY_CHILD_RUNNER = [
  'import { readFileSync } from "node:fs";',
  'import { spawn, spawnSync } from "node:child_process";',
  'const cfg = JSON.parse(readFileSync(0, "utf8"));',
  'const isWin = cfg.platform === "win32";',
  'const TAIL_BYTES = 65536;',
  'let settled = false;',
  'let timedOut = false;',
  'let overflow = false;',
  'let spawnErr = null;',
  'const outState = { chunks: [], bytes: 0 };',
  'const errState = { chunks: [], bytes: 0 };',
  'let totalBytes = 0;',
  'let grace = null;',
  'let timer = null;',
  'let child = null;',
  'const finish = (status = null, signal = null) => {',
  '  if (settled) return;',
  '  settled = true;',
  '  if (timer) clearTimeout(timer);',
  '  if (grace) clearTimeout(grace);',
  '  const stdout = Buffer.concat(outState.chunks).toString("utf8");',
  '  const stderr = Buffer.concat(errState.chunks).toString("utf8");',
  '  const payload = JSON.stringify({',
  '    status,',
  '    signal: timedOut ? "SIGKILL" : signal,',
  '    timedOut,',
  '    stdout,',
  '    stderr,',
  '    errorCode: timedOut ? "ETIMEDOUT" : overflow ? "ENOBUFS" : (spawnErr?.code || null),',
  '    errorMessage: spawnErr ? String(spawnErr.message || spawnErr) : null,',
  '  });',
  '  process.stdout.end(payload, () => process.exit(0));',
  '};',
  'const killTree = () => {',
  '  if (!child?.pid) return;',
  '  if (isWin) {',
  '    try { spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); } catch {}',
  '    try { child.kill("SIGKILL"); } catch {}',
  '    return;',
  '  }',
  '  try { process.kill(-child.pid, "SIGKILL"); } catch {}',
  '  try { child.kill("SIGKILL"); } catch {}',
  '};',
  'const abortAndSettle = () => {',
  '  killTree();',
  '  try { child.stdout?.destroy(); } catch {}',
  '  try { child.stderr?.destroy(); } catch {}',
  '  grace = setTimeout(() => finish(null, "SIGKILL"), 50);',
  '  grace.unref();',
  '};',
  'child = spawn(cfg.file, cfg.args, {',
  '  cwd: cfg.cwd,',
  '  env: process.env,',
  '  detached: !isWin,',
  '  windowsHide: true,',
  '  stdio: ["ignore", "pipe", "pipe"],',
  '});',
  'const onChunk = (state) => (buf) => {',
  '  if (settled || timedOut || overflow) return;',
  '  totalBytes += buf.length;',
  '  if (totalBytes > cfg.maxBuffer) {',
  '    overflow = true;',
  '    abortAndSettle();',
  '    return;',
  '  }',
  '  if (buf.length >= TAIL_BYTES) {',
  '    state.chunks = [buf.subarray(buf.length - TAIL_BYTES)];',
  '    state.bytes = TAIL_BYTES;',
  '    return;',
  '  }',
  '  state.chunks.push(buf);',
  '  state.bytes += buf.length;',
  '  while (state.chunks.length > 1 && state.bytes - state.chunks[0].length >= TAIL_BYTES) {',
  '    state.bytes -= state.chunks.shift().length;',
  '  }',
  '};',
  'child.stdout.on("data", onChunk(outState));',
  'child.stderr.on("data", onChunk(errState));',
  'child.on("error", (err) => {',
  '  spawnErr = err;',
  '  finish(null, null);',
  '});',
  'child.on("close", (code, signal) => finish(code, signal));',
  'timer = setTimeout(() => {',
  '  timedOut = true;',
  '  abortAndSettle();',
  '}, cfg.timeoutMs);',
].join("\n");

// governs: B-8d4fc5be, B-fb64c266, B-8f1acf91
function runPreVerifyCommand(shell, { cwd, env, timeoutMs, maxBuffer, platform }) {
  const outer = spawnSync(process.execPath, ["--input-type=module", "-e", PRE_VERIFY_CHILD_RUNNER], {
    input: JSON.stringify({ file: shell.file, args: shell.args, cwd, timeoutMs, maxBuffer, platform }),
    env,
    encoding: "utf8",
    maxBuffer: maxBuffer + 1024 * 1024,
    timeout: timeoutMs + 5000,
    killSignal: "SIGKILL",
  });
  if (outer.status === 0 && outer.stdout) {
    try {
      const parsed = JSON.parse(outer.stdout);
      let error = null;
      if (parsed.errorCode || parsed.errorMessage) {
        error = new Error(parsed.errorMessage || parsed.errorCode);
        if (parsed.errorCode) error.code = parsed.errorCode;
      }
      return {
        status: parsed.status ?? null,
        signal: parsed.signal ?? null,
        stdout: parsed.stdout || "",
        stderr: parsed.stderr || "",
        error,
      };
    } catch {
      // Fall through to outer fallback error handling.
    }
  }
  return {
    status: outer.status ?? null,
    signal: outer.signal ?? (outer.error?.code === "ETIMEDOUT" ? "SIGKILL" : null),
    stdout: "",
    stderr: outer.stderr || "",
    error: outer.error || new Error(`pre_verify runner exited with status ${outer.status ?? "unknown"}`),
  };
}

/**
 * Run configured `pre_verify` exit-code checks sequentially from `workspace`
 * via `testShell`, under `suiteLock` (`GDD_SUITE_LOCK_HELD`), aborting on the
 * first failure, signal, or timeout while preserving `test_shell_unavailable`.
 */
// governs: B-8d4fc5be, B-fb64c266, B-4062f738, B-8f1acf91, B-e66944f0
export function runPreVerifyChecks(workspace, preVerify = [], options = {}) {
  const { env = process.env, suiteLock = null, isFile } = options;
  const platformAdapter = resolveAdapterOption(options);
  const resolvedPlatform = platformAdapter.hostPlatform;
  const completed_checks = [];
  return beneathSuiteLock(suiteLock, () => {
    const effectiveEnv = env === process.env
      ? process.env
      : { ...env, ...(process.env.GDD_SUITE_LOCK_HELD !== undefined ? { GDD_SUITE_LOCK_HELD: process.env.GDD_SUITE_LOCK_HELD } : {}) };
    const suiteEnv = testSuiteEnv(effectiveEnv, workspace, { adapter: platformAdapter });
    for (const item of preVerify) {
      const shell = testShell(item.command, { platform: resolvedPlatform, env: effectiveEnv, ...(isFile ? { isFile } : {}) });
      const timeoutMs = item.timeout_ms ?? PRE_VERIFY_DEFAULT_TIMEOUT_MS;
      const startedMs = Date.now();
      const checkEnv = { ...suiteEnv };
      const preDir = platformAdapter.kind === "win32" ? mkdtempSync(join(tmpdir(), "gdd-pre-verify-")) : null;
      let result;
      try {
        const spec = preDir
          ? shellExecutionSpec(shell, item.command, join(preDir, "check"), checkEnv, platformAdapter)
          : { args: shell.args, scriptPath: null, env: checkEnv };
        result = runPreVerifyCommand({ file: shell.file, args: spec.args }, {
          cwd: workspace,
          env: spec.env,
          timeoutMs,
          maxBuffer: RECORD_CEILING_BYTES,
          platform: resolvedPlatform,
        });
      } finally {
        if (preDir) rmSync(preDir, { recursive: true, force: true });
      }
      const duration_ms = Date.now() - startedMs;
      const timed_out = result.error?.code === "ETIMEDOUT";
      const exit_code = result.status ?? null;
      const signal = result.signal ?? (timed_out ? "SIGKILL" : null);
      if (result.status !== 0 || result.signal || result.error) {
        const combined = `${result.stdout || ""}${result.stderr || ""}`;
        const raw = combined || (result.error && !timed_out ? String(result.error.message || result.error) : "");
        const chars = [...raw];
        const output_excerpt = chars.length > PRE_VERIFY_EXCERPT_CHARS
          ? chars.slice(-PRE_VERIFY_EXCERPT_CHARS).join("")
          : raw;
        return {
          ok: false,
          failed_check: item.name,
          command: item.command,
          exit_code,
          signal,
          timed_out,
          duration_ms,
          output_excerpt,
          completed_checks,
        };
      }
      completed_checks.push({
        name: item.name,
        duration_ms,
        exit_code: 0,
        signal: null,
        timed_out: false,
      });
    }
    return { ok: true, completed_checks };
  });
}

/**
 * Run several commands at once, at most `limit` at a time, each through the same shell
 * and with stdout and stderr in its own files exactly as `runShell` writes them. Returns
 * each command's exit status or signal in the order given. One command, or a limit of
 * one, runs through `runShell` itself. A command that cannot start fails loudly.
 */
// governs: B-c8117655, B-4f4fdb6e, B-5128306f, B-e66944f0
export function runShells(workspace, jobs, limit, env = process.env) {
  const adapter = hostPlatformAdapter();
  if (jobs.length <= 1 || limit <= 1) return jobs.map(job => runShell(workspace, job.command, job.stdoutPath, job.stderrPath, env, { adapter }));
  let suiteEnv = testSuiteEnv(env, workspace, { adapter });
  const scripts = [];
  try {
    const request = { cwd: workspace, limit, jobs: jobs.map(job => {
      const shell = testShell(job.command, { platform: adapter.hostPlatform });
      const spec = shellExecutionSpec(shell, job.command, job.stdoutPath, suiteEnv, adapter);
      suiteEnv = spec.env;
      if (spec.scriptPath) scripts.push(spec.scriptPath);
      return { file: shell.file, args: spec.args, stdout: job.stdoutPath, stderr: job.stderrPath };
    }) };
    const pooled = spawnSync(process.execPath, [RUN_POOL], { cwd: workspace, input: JSON.stringify(request), encoding: "utf8", env: suiteEnv, maxBuffer: 1 << 24 });
    if (pooled.error) throw pooled.error;
    let results = null;
    try { results = JSON.parse(pooled.stdout); } catch { results = null; }
    if (pooled.status !== 0 || !Array.isArray(results) || results.length !== jobs.length) {
      throw new Error(`the concurrent test runner failed (exit ${pooled.status}, signal ${pooled.signal}): ${String(pooled.stderr).slice(0, 2000)}`);
    }
    const unstarted = results.findIndex(result => typeof result?.error === "string");
    if (unstarted >= 0) throw new Error(`test command could not start: ${jobs[unstarted].command}: ${results[unstarted].error}`);
    return results.map(result => ({ exit_code: result.exit_code, signal: result.signal }));
  } finally {
    for (const scriptPath of scripts) rmSync(scriptPath, { force: true });
  }
}

/**
 * How many of a goal test run's per-file invocations run at once: `GDD_TEST_JOBS` when it
 * is set to a positive whole number, else the platform adapter's `defaultTestConcurrency()`
 * (`cpuCount - 1` on POSIX, capped at `8` on `win32`, at least `1`). An empty value counts
 * as unset; any other value refuses `invalid_value`.
 */
// governs: B-c8117655, B-e66944f0
export function testJobs(given = process.env.GDD_TEST_JOBS, options = {}) {
  const adapter = resolveAdapterOption(options);
  if (given === undefined || given === "") return adapter.defaultTestConcurrency();
  if (typeof given !== "string" || !/^[1-9][0-9]*$/.test(given) || !Number.isSafeInteger(Number(given))) {
    fail("invalid_value", "GDD_TEST_JOBS must be a positive whole number of test invocations to run at once", { variable: "GDD_TEST_JOBS", value: given });
  }
  return Number(given);
}

/**
 * Inject or replace `--test-concurrency=<N>` right after `--test` on direct
 * `results: "node"` `node --test` commands matched by the shared recognizer.
 * Explicit `GDD_TEST_JOBS` overrides any template flag; unset `GDD_TEST_JOBS`
 * preserves an explicit template flag and injects only on `win32`.
 */
// governs: B-c8117655, B-a3669d30, B-e66944f0, B-bddad7c3
export function injectNodeTestConcurrency(command, options = {}) {
  const { workspace, entry, testJobs: givenJobs, execPath, canonicalRoot, path, realpathSync: customRealpath, ...adapterOpts } = options;
  const adapter = resolveAdapterOption(adapterOpts);
  const rawJobs = Object.hasOwn(options, "testJobs") ? givenJobs : process.env.GDD_TEST_JOBS;
  const jobs = testJobs(rawJobs, { adapter });
  if (!entry || entry.native_suite || entry.results !== "node") return command;
  const recognized = recognizeDirectNodeTestCommand(command, {
    workspace,
    adapter,
    substitutePlaceholders: false,
    ...(execPath !== undefined ? { execPath } : {}),
    ...(canonicalRoot !== undefined ? { canonicalRoot } : {}),
    ...(path !== undefined ? { path } : {}),
    ...(customRealpath !== undefined ? { realpathSync: customRealpath } : {}),
  });
  if (!recognized.ok) return command;
  const hasExplicitJobs = rawJobs !== undefined && rawJobs !== "";
  const { spans } = recognized;
  const flagSpans = [];
  for (let i = 2; i < spans.length && spans[i].word.startsWith("--"); i += 1) {
    const word = spans[i].word;
    if (word === "--test-concurrency" || (word.startsWith("--test-concurrency=") && !isPositiveIntFlagValue(word, "--test-concurrency="))) {
      return command;
    }
    if (word.startsWith("--test-concurrency=")) flagSpans.push(i);
  }
  if (!hasExplicitJobs && (flagSpans.length > 0 || adapter.kind === "posix")) {
    return command;
  }
  let out = command;
  for (let idx = flagSpans.length - 1; idx >= 0; idx -= 1) {
    const spanIndex = flagSpans[idx];
    out = out.slice(0, spans[spanIndex - 1].end) + out.slice(spans[spanIndex].end);
  }
  const insertAt = spans[1].end;
  return out.slice(0, insertAt) + ` --test-concurrency=${jobs}` + out.slice(insertAt);
}

/** Append `source` onto an open log. One chunk at a time, so the suite output is not one string. */
// governs: none
function appendToLog(logFd, source) {
  const fd = openSync(source, "r");
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    const size = fstatSync(fd).size;
    let offset = 0;
    while (offset < size) {
      const read = readSync(fd, buffer, 0, buffer.length, offset);
      if (read === 0) break;
      writeSync(logFd, buffer, 0, read);
      offset += read;
    }
  } finally {
    closeSync(fd);
  }
}

/** Runtime counts describe reported leaves; static registrations stay separate. */
// governs: B-fb64c266
function runtimeCounts(instances) {
  const counts = { leaves: 0, containers: 0, outcomes: { pass: 0, fail: 0, skip: 0, todo: 0 }, attribution: { bound: 0, unavailable: 0, ambiguous: 0, invalid: 0 } };
  for (const item of instances) {
    if (item.kind === "container") counts.containers += 1;
    else {
      counts.leaves += 1;
      counts.outcomes[item.outcome] += 1;
      counts.attribution[item.binding.status] += 1;
    }
  }
  return counts;
}

/** A listed testcase the runner executed: a test that was neither skipped nor todo. */
// governs: B-94be1e29, B-b2f81460
function listedInstanceRan(instance) {
  return instance.kind === "test" && !["skip", "todo"].includes(instance.outcome);
}

/**
 * Why a valid listed invocation still fails: `result_missing` names each
 * selected id the report has no testcase for, `unselected_ran` each testcase
 * that ran without binding one selected id, and `runner_failed` a runner
 * that exited non-zero although every selected id passed.
 */
// governs: B-94be1e29
function listedRunReasons(sites, instances, exited, parsed) {
  if (parsed.report_validity !== "valid" || parsed.completion !== "complete") return [];
  const reported = new Set(instances.filter(item => item.binding.status === "bound").map(item => item.binding.source.listed_id));
  const missing = sites.map(site => site.listed_id).filter(id => !reported.has(id));
  const unselected = instances.filter(item => listedInstanceRan(item) && item.binding.status !== "bound").map(item => item.title);
  const reasons = [...(missing.length ? [`result_missing: the JUnit report has no testcase for ${missing.join(", ")}`] : []),
    ...(unselected.length ? [`unselected_ran: the JUnit report has testcases that ran without binding one selected id: ${unselected.join(", ")}`] : [])];
  if (reasons.length) return reasons;
  const passed = sites.every(site => instances.filter(item => item.binding.source?.listed_id === site.listed_id).every(item => item.outcome === "pass"));
  if (passed && (exited.exit_code !== 0 || exited.signal !== null)) return [`runner_failed: the runner exited ${exited.signal ?? exited.exit_code} with every selected id passing`];
  return [];
}

/**
 * Preserve report-local hierarchy under a unique invocation identity. A
 * targeted list_command invocation binds by listed id instead of position.
 */
// governs: B-fb64c266, B-94be1e29, B-3a4c8236
export function runtimeInstances(workspace, files, registrations, parsed, invocationId, listed = null) {
  const points = listed ? bindListedResults(parsed.points, listed.sites, listed.format, parsed) : bindRuntimeResults(workspace, files, registrations, parsed.points, parsed);
  const ids = new Map(points.map((point, index) => [point.result_id, invocationId + ":" + (index + 1)]));
  return points.map((point, index) => ({
    instance_id: invocationId + ":" + (index + 1), ordinal: index + 1,
    title: point.title, outcome: point.outcome, kind: point.kind,
    parent_id: ids.get(point.parent_id) ?? null, context: point.context ?? [],
    native_id: point.result_id ?? null, diagnostic: point.diagnostic ?? null,
    location: point.location ?? null, binding: point.binding,
  }));
}

/** Parse only the configured report form; missing output is an explicit invalid report. */
// governs: B-fb64c266, B-5c6dfed9
function invocationReport(mode, stdoutPath, junitPath) {
  if (mode === "exit") return { points: [], completion: "coarse", report_validity: "unavailable" };
  try {
    if (mode === "tap") return parseTapFile(stdoutPath);
    if (mode === "junit") return parseJunitReport(readFileSync(junitPath, "utf8"));
    if (mode === "node") return parseNodeReport(readFileSync(stdoutPath, "utf8"));
    return { points: [], completion: "unreadable", report_validity: "invalid", reason: "unknown report mode", code: "results_unreadable" };
  } catch (error) {
    return { points: [], completion: "unreadable", report_validity: "invalid", reason: error.message, code: "results_unreadable" };
  }
}

/**
 * Which way a native observation fell short: rejected process reports, each
 * named by its directory and reason; a retry whose fresh results did not
 * match the selected tests; or reports that recorded nothing.
 */
// governs: B-b926a28c
function nativeIncompleteReason(observation, retried) {
  const rejected = observation.rejected_reports ?? [];
  if (rejected.length) {
    const where = new Map(observation.plan.map(leaf => [leaf.id, leaf.cwd || '.']));
    const shown = rejected.slice(0, 5).map(report => `${where.get(report.leaf) ?? report.leaf}: ${report.reason}`);
    return `native reports rejected for ${rejected.length} of ${observation.plan.length} processes: ` + shown.join(' | ')
      + (rejected.length > shown.length ? ` | and ${rejected.length - shown.length} more` : '');
  }
  if (retried) return 'native retry identities differ: the fresh results do not match the tests selected for rerun';
  return 'native reports recorded no tests, files or empty processes';
}

/** Native names remain runtime identities and never claim source annotation binding. */
// governs: B-a5f20cf6
export function nativeRuntimeReport(observation, { retried = false } = {}) {
  const valid = observation.complete;
  return { completion: valid ? 'complete' : 'incomplete', report_validity: valid ? 'valid' : 'invalid',
    ...(valid ? {} : { reason: nativeIncompleteReason(observation, retried), code: 'results_unreadable' }),
    points: observation.tests.map(item => ({ result_id: item.id, title: item.name, outcome: item.outcome,
      kind: 'test', parent_id: null, context: [item.leaf, item.project], location: { file: item.file }, source_registration: false })) };
}

/** Recheck immediately before execution, then bind only the configured report. */
// governs: B-fb64c266, B-5c6dfed9, B-b2f81460, B-b7618055, B-a3669d30, B-94be1e29, B-464107c4
function executePreparedInvocation(workspace, options) {
  const started = startPreparedInvocation(workspace, options);
      // registration-preflight.test.mjs observes execution at this exact line.
      const exited = runShell(workspace, options.command, started.stdoutPath, started.stderrPath, started.env);
  return finishPreparedInvocation(workspace, options, started, exited);
}

/** The recheck and output paths an invocation needs before its command runs. */
// governs: B-fb64c266, B-5c6dfed9, B-b2f81460, B-b7618055, B-a3669d30, B-94be1e29, B-464107c4
function startPreparedInvocation(workspace, { entry, files, command, configuration, selection, scratch, sequence, native = null }) {
      const listed = selection && entry.list_command !== undefined ? listedSites(selection, files) : null;
      if (selection && !listed && !(selection.registry && entry.results === "exit")) {
        recheckRegistrationInvocation(workspace, files, command, configuration, wholeFiles(selection, { unprovedOnly: true }));
      }
      const stdoutPath = join(scratch, sequence + ".stdout");
      const stderrPath = join(scratch, sequence + ".stderr");
      const env = native ? { ...nativeVitestEnvironment(scratch, native.plan, native.selected, native.parent), GDD_NATIVE_WORKSPACE: realpathSync(workspace) } : process.env;
      return { listed, stdoutPath, stderrPath, env };
}

/** Bind only the configured report of a command that has run, and append it to the run log. */
// governs: B-fb64c266, B-5c6dfed9, B-b2f81460, B-b7618055, B-a3669d30, B-94be1e29
function finishPreparedInvocation(workspace, { entry, files, command, registrations, invocation_id, scratch, junitPath, id, native = null }, { listed, stdoutPath, stderrPath }, exited) {
      const fresh = native ? readNativeVitest(workspace, scratch, native.plan, native.selected, native.parent?.native_observation) : null;
      const combined = native?.selected ? nativeComposite(native.parent.native_observation, fresh, native.selected) : fresh;
      const observation = combined ?? { ...fresh, complete: false };
      const parsed = native ? nativeRuntimeReport(observation, { retried: Boolean(native.selected) && fresh.complete }) : invocationReport(entry.results, stdoutPath, junitPath);
      const instances = runtimeInstances(workspace, files, registrations, parsed, invocation_id, listed && { sites: listed, format: entry.list_format });
      const verdict = exited.exit_code === 0 && exited.signal === null && ["complete", "coarse"].includes(parsed.completion) && !instances.some(item => item.outcome === "fail") ? "pass" : "fail";
      const result = { invocation_id, files, command, ...exited,
        ...(native ? { native_observation: observation, ...(native.selected ? { rerun_of: { run_id: native.run_id, invocation_id: native.parent.invocation_id }, native_fresh: fresh, native_selected: native.selected,
          ...(native.legacy ? { legacy_recovery: native.legacy } : {}) } : {}) } : {}), completion: parsed.completion, report_validity: parsed.report_validity,
        reasons: [...(parsed.reason ? [parsed.code + ": " + parsed.reason] : []), ...(listed ? listedRunReasons(listed, instances, exited, parsed) : [])],
        verdict, instances, runtime_counts: runtimeCounts(instances) };
      const logFd = openSync(paths.testRun(workspace, id).replace(/\.json$/, ".log"), "a");
      try {
        writeSync(logFd, "# " + entry.pattern + "\n# " + command + "\n# exit " + exited.exit_code + " signal " + exited.signal + "\n");
        appendToLog(logFd, stdoutPath);
        writeSync(logFd, "\n# stderr\n");
        appendToLog(logFd, stderrPath);
      } finally { closeSync(logFd); }
  return result;
}

/** Resolve the scratch parent before any execution or canonical run mutation. */
// governs: B-fb64c266, B-a5c2e4cd
function testScratchRoot(workspace) {
  const configured = tmpdir();
  if (!isAbsolute(configured)) fail("invalid_value", "test scratch root must be an absolute directory", { path: configured });
  let root, canonical, directory;
  try {
    const canon = typeof realpathSync.native === "function" ? realpathSync.native : realpathSync;
    root = canon(configured);
    directory = lstatSync(root).isDirectory();
    canonical = join(canon(workspace), ".gdd");
    if (rootDirents(workspace).has(".gdd")) canonical = canon(canonical);
  } catch (error) {
    fail("invalid_value", "test scratch root cannot be validated: " + error.message, { path: configured });
  }
  if (!directory) fail("invalid_value", "test scratch root must resolve to a directory", { path: configured });
  if (withinRoot(canonical, root)) fail("invalid_value", "test scratch root must be outside canonical .gdd state", { path: configured });
  return root;
}

/** Folders a test runner writes its own caches to; their files do not decide a test's result. */
// governs: B-d3225264, B-a3a1a8a4
export const BUILTIN_TEST_INPUT_EXCLUSIONS = Object.freeze(['**/node_modules/.vite/**', '**/node_modules/.cache/**']);

/**
 * The repository's own additions from `.gdd/test-inputs.json`, as `{ patterns, error }`:
 * an absent file adds nothing, and one that does not parse or does not hold
 * `{ schema_version: "1.0", patterns: [string] }` reports `error`, so a caller that
 * decides anything from it refuses instead of guessing.
 */
/**
 * More runs of `*` than this make a path that does not match take minutes to reject (the matcher
 * backtracks), and every listed file is matched on every snapshot, so such a pattern is refused.
 */
// governs: B-d3225264, B-86f329fa
export const MAX_TEST_INPUT_WILDCARDS = 4;

// governs: B-d3225264, B-86f329fa
export function tooManyWildcards(pattern) {
  return (String(pattern).match(/\*+/g) ?? []).length > MAX_TEST_INPUT_WILDCARDS;
}

// governs: B-d3225264, B-a3a1a8a4
export function readTestInputs(workspace) {
  const path = paths.testInputs(workspace);
  // An entry that exists but cannot be followed (a dangling link) is not an absent file.
  try { lstatSync(path); }
  catch (error) { return error.code === 'ENOENT' ? { patterns: [], error: null } : { patterns: [], error: `.gdd/test-inputs.json cannot be read: ${error.message}` }; }
  let text;
  try { text = readFileSync(path, 'utf8'); }
  catch (error) { return { patterns: [], error: `.gdd/test-inputs.json cannot be read: ${error.message}` }; }
  let value;
  try { value = JSON.parse(text); }
  catch (error) { return { patterns: [], error: `.gdd/test-inputs.json does not parse: ${error.message}` }; }
  const wellFormed = value && typeof value === 'object' && !Array.isArray(value) && value.schema_version === '1.0'
    && Object.keys(value).every(key => key === 'schema_version' || key === 'patterns')
    && Array.isArray(value.patterns) && value.patterns.every(entry => typeof entry === 'string' && entry.trim() && entry.length <= 300 && !tooManyWildcards(entry));
  if (!wellFormed) return { patterns: [], error: `.gdd/test-inputs.json must be { schema_version: "1.0", patterns: [non-empty strings of at most 300 characters with at most ${MAX_TEST_INPUT_WILDCARDS} runs of *] }` };
  return { patterns: value.patterns, error: null };
}

/**
 * A pattern leaves out what it names and what lies beneath it, never a directory above it, and a
 * pattern ending in `/**` names only what lies beneath its folder, not the folder itself. A
 * folder reached through a package link would otherwise take the link with it and hide a
 * retargeted package. `pathMatches` is the overlap matcher and also matches those ancestors, so
 * the pattern is matched against the path and each directory above it, exactly.
 */
// governs: B-a3a1a8a4
function excludedByPattern(pattern, path) {
  const clean = value => String(value).normalize('NFC').replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
  const named = clean(pattern);
  const target = clean(path);
  if (!named || !target) return false;
  const beneath = named.endsWith('/**');
  let expression;
  try { expression = globToRegExp(beneath ? named.slice(0, -3) : named); }
  catch { return false; } // an uncompilable pattern names nothing
  const segments = target.split('/');
  for (let length = beneath ? segments.length - 1 : segments.length; length >= 1; length--) {
    if (expression.test(segments.slice(0, length).join('/'))) return true;
  }
  return false;
}

/**
 * Snapshot the same controller bookkeeping exemptions used by checkout freshness,
 * leaving out the listed runner cache folders. An unreadable list is an unknown
 * input, so no snapshot is taken, nothing is reused, and the list is named as the problem.
 * A run's own output is left out by its shape, before its seal exists: an agent started by
 * `gdd run` is still writing it while the test run that agent started executes.
 */
// governs: B-b7618055, B-a5f20cf6, B-a3a1a8a4
function goalTestInputs(workspace, ownedGoalLock, onProblem = null) {
  const configured = readTestInputs(workspace);
  if (configured.error) { onProblem?.(configured.error, '.gdd/test-inputs.json'); return null; }
  const patterns = [...BUILTIN_TEST_INPUT_EXCLUSIONS, ...configured.patterns];
  const excluded = path => patterns.some(pattern => excludedByPattern(pattern, path));
  return testInputSnapshot(workspace, path => isBookkeepingPath(path, workspace)
    || isRunOutputPath(path)
    || isOwnedControllerLock(workspace, '?? ' + path, ownedGoalLock)
    || isOwnedControllerLock(workspace, '?? ' + path, ownedGoalLock?.carry)
    || excluded(path), onProblem);
}

/** Only an authenticated unaffected pass with complete selected coverage can replace execution. */
// governs: B-a5f20cf6
function retainedTestInvocation(workspace, { previous, inputs, scope_fingerprint, selection, files, testFiles, configuration, invocation_id }) {
  const retained = previous?.groups.flatMap(group => group.invocations).find(item => item.scope_fingerprint === scope_fingerprint);
  if (!retained || !unaffectedInvocation(workspace, previous, inputs, retained, { targeted: selection !== null, testFiles })) return null;
  if (selection) {
    if (!targetedCoverage([retained], { tests: selection.tests.filter(site => files.includes(site.path)), whole_files: selection.whole_files }).passed) return null;
    recheckRegistrationInvocation(workspace, files, retained.command, configuration, wholeFiles(selection, { unprovedOnly: true }));
  }
  return reuseInvocation(retained, invocation_id, previous.id);
}

/** Legacy recovery is separate from ordinary structured parent selection. */
// governs: B-a5f20cf6
function preparedNativeParent(workspace, previous, inputs, scope) {
  // Modern null snapshots mark unsafe inputs, not a historical exit-only receipt.
  if (previous && !Object.hasOwn(previous, 'inputs') && previous.groups.some(group => group.results === 'exit')) {
    try {
      const recovered = recoverLegacyVitest(workspace, previous, inputs, path => isBookkeepingPath(path, workspace));
      if (recovered.invocation.command !== scope.command || fingerprint(recovered.invocation.files) !== fingerprint(scope.files)) throw Error('legacy scope differs');
      return { parent: recovered.invocation, inputs: recovered.inputs, legacy: recovered.provenance };
    } catch (error) { fail('test_legacy_recovery_unavailable', error.message); }
  }
  const parent = previous?.groups.flatMap(group => group.invocations).find(item => item.scope_fingerprint === scope.scope_fingerprint);
  return { parent: parent && { ...parent, native_observation: nativeRetryBases.get(parent) ?? parent.native_observation },
    inputs: previous && nativeUpgradeInputs(workspace, previous, inputs), legacy: null };
}

/** Prepare native retry identity before any execution or report mutation. */
// governs: B-a5f20cf6, B-4a48f0b2, B-7cd683c7
function preparedNativeInvocation(workspace, { entry, previous, inputs, files, scope_fingerprint, rerunFailed }) {
  const nativePlan = entry.native_suite && entry.results === 'exit' ? nativeVitestPlan(workspace, entry.command) : null;
  if (!nativePlan) {
    if (rerunFailed) fail('test_rerun_stale', 'failed-name retry requires a recognized native plan', { run_id: previous?.id ?? null, reason: 'unrecognized_plan' });
    return null;
  }
  const retrySupported = nativePlan.every(leaf => nativeVitestRetrySupported(leaf.args));
  // Fresh execution needs no historical proof, including legacy retry recovery.
  if (!retrySupported && !rerunFailed) return { plan: nativePlan, parent: null, selected: null };
  // A run recorded before input snapshots exist is recoverable only as a coarse
  // goal run. Any other kind, a release composition run among them, can never be
  // narrowed, so it refuses by the snapshot it lacks rather than by a legacy
  // recovery it was never eligible for.
  if (rerunFailed && previous && !Object.hasOwn(previous, 'inputs') && previous.kind !== 'coarse') {
    fail('test_rerun_stale', 'failed-name retry requires complete authenticated native observations and unchanged or provably isolated inputs',
      { run_id: previous.id, reason: 'no_input_snapshot', log: `.gdd/test-runs/${previous.id}.log` });
  }
  const { parent, inputs: priorInputs, legacy } = preparedNativeParent(workspace, previous, inputs, { command: entry.command, files, scope_fingerprint });
  const selected = !previous?.dirty ? nativeSelection(workspace, parent && { ...parent, inputs: priorInputs }, inputs, files) : null;
  const native = { plan: nativePlan, parent, selected: selected?.length ? selected : null, run_id: previous?.id, legacy };
  native.retained = rerunFailed && parent?.verdict === 'pass' && selected?.length === 0;
  // A single unsupported leaf requires the original configured pipeline. Do not
  // replace its CLI semantics or retain other leaves under a partial retry.
  if (native.selected && !retrySupported) fail('test_rerun_stale', 'configured Vitest options do not support exact native retry', { run_id: previous?.id ?? null, reason: 'unsupported_options' });
  if (rerunFailed && !native.selected && !native.retained) {
    const why = !previous ? { reason: 'no_previous_run' } : !parent ? { reason: 'scope_changed' } : nativeSelectionRefusal({ ...parent, inputs: priorInputs }, inputs);
    fail('test_rerun_stale', 'failed-name retry requires complete authenticated native observations and unchanged or provably isolated inputs',
      { run_id: previous?.id ?? null, ...why, ...(why.reason === 'no_input_snapshot' ? { log: `.gdd/test-runs/${previous.id}.log` } : {}) });
  }
  return native;
}

// governs: B-a5f20cf6
function nativeInvocationPreview(native) {
  if (!native) return {};
  if (native.retained) return { native_selection: { parent_run: native.run_id, tests: [], processes: 0, retained: true } };
  return { native_selection: { parent_run: native.selected ? native.run_id : null,
    tests: native.selected ? nativeSelectionEntries(native.parent.native_observation, native.selected) : null,
    ...(native.legacy ? { legacy_recovery: native.legacy, retained_summaries: native.parent.native_observation.legacy.summaries } : {}),
    processes: native.plan.length } };
}

/** Validate the closed release-verify Node CLI option & placeholder profile. */
// governs: B-a5f20cf6, B-e5cfcea3, B-a3669d30
function nodeTestRerunPlan(workspace, entry, runId = null, options = {}) {
  if (entry.native_suite || entry.results !== 'node' || typeof entry.command !== 'string') return null;
  const ph = placeholders(entry.command);
  const unsupportedPh = ph.find(name => !['files', 'literal_files', 'file_regex', 'names'].includes(name));
  if (unsupportedPh !== undefined) {
    fail('test_rerun_stale', `results: "node" rerun does not support {${unsupportedPh}} placeholder`, { run_id: runId, reason: 'unsupported_options', placeholder: unsupportedPh });
  }
  if (!ph.some(name => ['files', 'literal_files', 'file_regex'].includes(name))) {
    fail('test_rerun_stale', 'results: "node" rerun requires a file placeholder ({files}, {literal_files}, or {file_regex})', { run_id: runId, reason: 'unrecognized_plan' });
  }
  const recognized = recognizeDirectNodeTestCommand(entry.command, { workspace, substitutePlaceholders: true, ...options });
  if (!recognized.ok) {
    if (recognized.reason === 'not_literal') {
      fail('test_rerun_stale', 'results: "node" rerun requires literal command words', { run_id: runId, reason: 'unrecognized_plan' });
    }
    fail('test_rerun_stale', 'results: "node" rerun requires node --test command', { run_id: runId, reason: 'unrecognized_plan' });
  }
  const { words, adapter } = recognized;
  const root = options.canonicalRoot ?? realpathSync(workspace);
  let hasReporter = false;
  let hasNamePatternTemplate = false;
  let hasFilePlaceholder = false;
  for (const word of words.slice(2)) {
    if (word === NODE_TEMPLATE_FILES_SENTINEL) {
      hasFilePlaceholder = true;
      continue;
    }
    if (word === NODE_TEMPLATE_NAMES_SENTINEL || (word.includes(NODE_TEMPLATE_NAMES_SENTINEL) && !word.startsWith('--test-name-pattern='))) {
      fail('test_rerun_stale', 'results: "node" rerun only allows {names} in --test-name-pattern={names}', { run_id: runId, reason: 'unsupported_options' });
    }
    if (word.startsWith('--test-reporter=')) {
      let ok = false;
      try {
        ok = ordinaryReporter(word, root, adapter);
      } catch (error) {
        if (error instanceof ControllerError) throw error;
        fail('test_rerun_stale', 'results: "node" rerun reporter cannot be read', { run_id: runId, reason: 'unrecognized_plan' });
      }
      if (!ok) {
        fail('test_rerun_stale', 'results: "node" rerun requires the shipped node-test-reporter.mjs', { run_id: runId, reason: 'unrecognized_plan' });
      }
      hasReporter = true;
      continue;
    }
    if (word.startsWith('--test-name-pattern=')) {
      const value = word.slice('--test-name-pattern='.length);
      if (value !== NODE_TEMPLATE_NAMES_SENTINEL || hasNamePatternTemplate) {
        fail('test_rerun_stale', 'results: "node" rerun refuses literal or duplicate --test-name-pattern options', { run_id: runId, reason: 'unsupported_options', flag: word });
      }
      hasNamePatternTemplate = true;
      continue;
    }
    if (isPositiveIntFlagValue(word, '--test-concurrency=') || isPositiveIntFlagValue(word, '--test-timeout=')) continue;
    fail('test_rerun_stale', `results: "node" rerun does not support option ${word}`, { run_id: runId, reason: 'unsupported_options', flag: word });
  }
  if (!hasReporter || !hasFilePlaceholder) {
    fail('test_rerun_stale', 'results: "node" rerun requires --test-reporter pointing to the shipped reporter and a file placeholder', { run_id: runId, reason: 'unrecognized_plan' });
  }
  return { entry, hasNamePatternTemplate };
}

/** Map each instance in `invocation` to its normalized workspace-relative file path when provable. */
// governs: B-a5f20cf6, B-e5cfcea3
function nodeInvocationInstanceFiles(workspace, invocation) {
  const fileOf = new Map();
  for (const inst of invocation.instances) {
    if (invocation.files.length === 1) {
      fileOf.set(inst.instance_id, invocation.files[0]);
      continue;
    }
    if (inst.binding?.source?.path) {
      fileOf.set(inst.instance_id, inst.binding.source.path);
      continue;
    }
    if (inst.location?.file) {
      const rel = runtimeFile(workspace, inst.location.file, invocation.files);
      if (rel) fileOf.set(inst.instance_id, rel);
    }
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const inst of invocation.instances) {
      if (inst.parent_id === null) continue;
      if (!fileOf.has(inst.instance_id) && fileOf.has(inst.parent_id)) {
        fileOf.set(inst.instance_id, fileOf.get(inst.parent_id));
        changed = true;
      } else if (!fileOf.has(inst.parent_id) && fileOf.has(inst.instance_id)) {
        fileOf.set(inst.parent_id, fileOf.get(inst.instance_id));
        changed = true;
      }
    }
  }
  return fileOf;
}

/** Extract unambiguous failing files and per-file failing leaves from a parent Node invocation. */
// governs: B-a5f20cf6, B-7cd683c7
function extractNodeFailingFiles(workspace, parent, runId) {
  if (parent.completion !== 'complete' || parent.report_validity !== 'valid') {
    fail('test_rerun_stale', 'failed-name retry requires complete authenticated observations; parent invocation is incomplete', { run_id: runId, reason: 'observation_incomplete' });
  }
  const failingFiles = new Set();
  const mandatoryFileMode = new Set();
  const failingLeavesByFile = new Map();
  const fileOf = nodeInvocationInstanceFiles(workspace, parent);
  const failingInstances = parent.instances.filter(item => (item.kind === 'test' || item.kind === 'container') && item.outcome === 'fail');
  for (const inst of failingInstances) {
    const file = fileOf.get(inst.instance_id) ?? null;
    if (!file) {
      if (parent.files.length === 1) {
        const only = parent.files[0];
        failingFiles.add(only);
        mandatoryFileMode.add(only);
        continue;
      }
      fail('test_rerun_stale', 'multi-file parent invocation contains a failing test without a verified workspace file path', { run_id: runId, reason: 'observation_incomplete' });
    }
    failingFiles.add(file);
    if (inst.kind === 'container') {
      mandatoryFileMode.add(file);
      continue;
    }
    if (!failingLeavesByFile.has(file)) failingLeavesByFile.set(file, []);
    failingLeavesByFile.get(file).push(inst);
  }
  if (parent.verdict === 'fail' && !failingFiles.size) {
    if (parent.files.length === 1 && (parent.exit_code !== 0 || parent.signal !== null)) {
      const only = parent.files[0];
      failingFiles.add(only);
      mandatoryFileMode.add(only);
    } else {
      fail('test_rerun_stale', 'failing parent invocation has no attributable failing files', { run_id: runId, reason: 'observation_incomplete' });
    }
  }
  return { failingFiles, mandatoryFileMode, failingLeavesByFile, fileOf };
}

/** Decide per-file `"names"` vs whole-file `"file"` selection for a Node retry. */
// governs: B-a5f20cf6, B-7cd683c7
function selectNodeFileMode(workspace, file, { plan, parent, failingLeavesByFile, mandatoryFileMode, fileOf, affectedSet }) {
  const failingLeaves = failingLeavesByFile.get(file) ?? [];
  if (affectedSet.has(file) || !failingLeaves.length || mandatoryFileMode.has(file) || !plan.hasNamePatternTemplate) {
    return { file, mode: 'file' };
  }
  const { registrations, diagnostics } = testRegistrationsIn(workspace, [file]);
  if (diagnostics.length) return { file, mode: 'file' };
  const fileRegs = registrations.filter(site => site.path === file);
  if (!fileRegs.length || fileRegs.some(site => !site.metadata_valid || site.parent || site.title === null)) {
    return { file, mode: 'file' };
  }
  const staticTitles = fileRegs.map(site => site.title);
  if (new Set(staticTitles).size !== staticTitles.length) return { file, mode: 'file' };
  const parentFileInsts = parent.instances.filter(inst => fileOf.get(inst.instance_id) === file);
  if (parentFileInsts.some(inst => inst.kind === 'container' || inst.parent_id !== null)) {
    return { file, mode: 'file' };
  }
  const parentFileLeaves = parentFileInsts.filter(inst => inst.kind === 'test');
  if (new Set(parentFileLeaves.map(inst => inst.title)).size !== parentFileLeaves.length) {
    return { file, mode: 'file' };
  }
  const regAt = new Map(fileRegs.map(site => [`${site.line}:${site.column}`, site]));
  for (const leaf of failingLeaves) {
    if (leaf.parent_id !== null || leaf.binding?.status !== 'bound' || leaf.binding.source?.path !== file) {
      return { file, mode: 'file' };
    }
    const site = regAt.get(`${leaf.binding.source.line}:${leaf.binding.source.column}`);
    if (!site || site.title !== leaf.title) return { file, mode: 'file' };
  }
  return { file, mode: 'names', names: [...new Set(failingLeaves.map(leaf => leaf.title))] };
}

/** Pre-validate and plan all `results: "node"` groups before spawning any child process. */
// governs: B-a5f20cf6, B-7cd683c7, B-4a48f0b2, B-e66944f0
function prepareNodeSuiteRerun(workspace, { assigned, previous, inputs, adapter }) {
  const nodeEntries = assigned.entries.filter(entry => entry.files.length && !entry.native_suite && entry.results === 'node');
  if (!nodeEntries.length) return null;
  const runId = previous?.id ?? null;
  if (!previous) fail('test_rerun_stale', 'failed-name retry requires a previous failed run', { run_id: null, reason: 'no_previous_run' });
  if (previous.dirty) fail('test_rerun_stale', 'failed-name retry requires a clean parent run', { run_id: runId, reason: 'observation_incomplete' });
  const preparedEntries = new Map();
  const allFailingFiles = new Set();
  for (const entry of nodeEntries) {
    const plan = nodeTestRerunPlan(workspace, entry, runId, ...(adapter !== undefined ? [{ adapter }] : []));
    const scope_fingerprint = fingerprint({ pattern: entry.pattern, command: entry.command, results: entry.results, files: entry.files, names: '.*' });
    const parent = previous.groups.flatMap(group => group.invocations).find(item => item.scope_fingerprint === scope_fingerprint);
    if (!parent) fail('test_rerun_stale', 'test configuration or file scope changed since parent run', { run_id: runId, reason: 'scope_changed' });
    const extracted = extractNodeFailingFiles(workspace, parent, runId);
    for (const file of extracted.failingFiles) allFailingFiles.add(file);
    preparedEntries.set(entry, { plan, parent, scope_fingerprint, ...extracted });
  }
  const allTestFiles = [...new Set(assigned.entries.flatMap(entry => entry.files))].sort();
  const classified = classifyNodeRerunInputs(workspace, {
    previous, inputs, allTestFiles, failingFiles: allFailingFiles, allowTestFileOnly: true,
  });
  if (!classified.ok) {
    const { ok: _ok, ...why } = classified;
    fail('test_rerun_stale', 'failed-name retry requires complete authenticated observations and unchanged or provably isolated inputs',
      { run_id: runId, ...why });
  }
  const affectedSet = classified.affectedFiles;
  const byEntry = new Map();
  for (const [entry, info] of preparedEntries.entries()) {
    const selectedFiles = entry.files.filter(file => info.failingFiles.has(file) || affectedSet.has(file));
    if (!selectedFiles.length && info.parent.verdict === 'pass') {
      byEntry.set(entry, { retained: true, parent: info.parent, run_id: runId, narrowing_basis: classified.narrowing_basis, selected: null });
      continue;
    }
    const selected = selectedFiles.map(file => selectNodeFileMode(workspace, file, { ...info, affectedSet }));
    byEntry.set(entry, { retained: false, parent: info.parent, run_id: runId, narrowing_basis: classified.narrowing_basis, selected });
  }
  return byEntry;
}

/** True when `title` matches Node's zero-match synthetic file-wrapper pass for `file`. */
// governs: B-a5f20cf6
function isNodeFileWrapperTitle(workspace, title, file, argumentFile) {
  if (typeof title !== 'string' || !title) return false;
  if (title === file || title === argumentFile || slashPath(title) === file) return true;
  try {
    const canon = typeof realpathSync.native === 'function' ? realpathSync.native : realpathSync;
    const root = canon(workspace);
    const target = isAbsolute(title) ? title : resolve(root, title);
    try { return posixRelative(root, canon(target)) === file; }
    catch { return posixRelative(root, target) === file; }
  } catch {
    return false;
  }
}

/** Re-index merged instances contiguously with remapped `parent_id` references. */
// governs: B-a5f20cf6, B-7cd683c7
function reindexNodeInstances(items, invocation_id) {
  const idMap = new Map(items.map((item, index) => [item.instance_id, `${invocation_id}:${index + 1}`]));
  return items.map((item, index) => ({
    ...item,
    instance_id: `${invocation_id}:${index + 1}`,
    ordinal: index + 1,
    parent_id: item.parent_id === null ? null : (idMap.get(item.parent_id) ?? null),
  }));
}

/** Verify a complete Node retry's merged leaf counts equal carried-forward parent leaves plus fresh outcomes. */
// governs: B-7cd683c7, B-a5f20cf6
export function nodeRetryCompositeCountsMismatch(workspace, invocation, parentInvocation) {
  if (!invocation?.node_fresh?.complete) return null;
  const parentFileOf = nodeInvocationInstanceFiles(workspace, parentInvocation);
  const selectedByFile = new Map(invocation.node_selected.map(item => [item.file, item]));
  const carried = { pass: 0, fail: 0, skip: 0, todo: 0 };
  const skippedTitlesByFile = new Map();
  for (const inst of parentInvocation.instances) {
    if (inst.kind !== 'test') continue;
    const f = parentFileOf.get(inst.instance_id);
    const sel = f ? selectedByFile.get(f) : null;
    if (sel?.mode === 'file') continue;
    if (sel?.mode === 'names' && sel.names.includes(inst.title)) {
      if (!skippedTitlesByFile.has(f)) skippedTitlesByFile.set(f, new Set());
      if (!skippedTitlesByFile.get(f).has(inst.title)) {
        skippedTitlesByFile.get(f).add(inst.title);
        continue;
      }
    }
    carried[inst.outcome] += 1;
  }
  const fresh = { pass: 0, fail: 0, skip: 0, todo: 0 };
  for (const entry of invocation.node_fresh.files) {
    for (const key of Object.keys(fresh)) fresh[key] += entry.outcomes[key];
  }
  for (const key of Object.keys(fresh)) {
    if (invocation.runtime_counts.outcomes[key] !== carried[key] + fresh[key]) {
      return `merged ${key} count ${invocation.runtime_counts.outcomes[key]} disagrees with carried ${carried[key]} + fresh ${fresh[key]}`;
    }
  }
  return null;
}

/** Execute sequential per-file `node --test` child invocations and build a lossless composite invocation. */
// governs: B-a5f20cf6, B-7cd683c7, B-8d4fc5be, B-b16a6272, B-c8117655, B-bddad7c3
function executeNodeRerunInvocation(workspace, { entry, files, command, registrations, invocation_id, scratch, sequence, id, nodeRerun, adapter }) {
  const logPath = paths.testRun(workspace, id).replace(/\.json$/, '.log');
  const childResults = [];
  const incompleteReasons = [];
  for (let idx = 0; idx < nodeRerun.selected.length; idx += 1) {
    const item = nodeRerun.selected[idx];
    const childFiles = commandFiles(workspace, entry, [item.file], false);
    const namesPattern = item.mode === 'names' ? `^(?:${item.names.map(regexEscape).join('|')})$` : '.*';
    const childCommand = injectNodeTestConcurrency(
      expandCommand(entry.command, { files: childFiles, titles: [], namesPattern, junitPath: '' }),
      { workspace, entry, ...(adapter !== undefined ? { adapter } : {}) },
    );
    const stdoutPath = join(scratch, `${sequence}.${idx}.stdout`);
    const stderrPath = join(scratch, `${sequence}.${idx}.stderr`);
    const exited = runShell(workspace, childCommand, stdoutPath, stderrPath, process.env);
    const logFd = openSync(logPath, 'a');
    try {
      writeSync(logFd, '# ' + entry.pattern + '\n# ' + childCommand + '\n# exit ' + exited.exit_code + ' signal ' + exited.signal + '\n');
      appendToLog(logFd, stdoutPath);
      writeSync(logFd, '\n# stderr\n');
      appendToLog(logFd, stderrPath);
    } finally { closeSync(logFd); }
    const parsed = invocationReport('node', stdoutPath, null);
    const fileRegs = registrations.filter(site => site.path === item.file);
    const rawFresh = runtimeInstances(workspace, [item.file], fileRegs, parsed, `${invocation_id}:child-${idx}`);
    let filtered = rawFresh;
    let hasZeroMatchWrapper = false;
    let missingNames = [];
    let unexpectedExecuted = [];
    if (item.mode === 'names') {
      const selectedSet = new Set(item.names);
      const isWrapper = inst => inst.kind === 'test' && inst.outcome === 'pass'
        && inst.location?.line === 1 && inst.location?.column === 1
        && isNodeFileWrapperTitle(workspace, inst.title, item.file, childFiles[0]) && !selectedSet.has(inst.title);
      hasZeroMatchWrapper = rawFresh.some(isWrapper);
      filtered = rawFresh.filter(inst => !isWrapper(inst) && !(inst.kind === 'test' && inst.outcome === 'skip' && !selectedSet.has(inst.title)));
      const executedTitles = new Set(filtered.filter(inst => inst.kind === 'test' && ['pass', 'fail'].includes(inst.outcome)).map(inst => inst.title));
      missingNames = item.names.filter(name => !executedTitles.has(name));
      unexpectedExecuted = filtered.filter(inst => inst.kind === 'test' && ['pass', 'fail'].includes(inst.outcome) && !selectedSet.has(inst.title)).map(inst => inst.title);
    }
    const childValid = parsed.completion === 'complete' && parsed.report_validity === 'valid';
    if (!childValid) incompleteReasons.push(`node_retry_incomplete: child invocation for ${item.file} exited with completion=${parsed.completion} / report_validity=${parsed.report_validity}`);
    if (hasZeroMatchWrapper) incompleteReasons.push(`node_retry_incomplete: zero-match synthetic file-wrapper pass in ${item.file}`);
    if (missingNames.length) incompleteReasons.push(`node_retry_incomplete: unmatched selected test name(s) in ${item.file}: ${missingNames.join(', ')}`);
    if (unexpectedExecuted.length) incompleteReasons.push(`node_retry_incomplete: unexpected test execution in ${item.file}: ${unexpectedExecuted.join(', ')}`);
    const leaves = filtered.filter(inst => inst.kind === 'test');
    const outcomes = { pass: 0, fail: 0, skip: 0, todo: 0 };
    for (const leaf of leaves) outcomes[leaf.outcome] += 1;
    const executed_names = [...new Set(leaves.filter(leaf => ['pass', 'fail'].includes(leaf.outcome)).map(leaf => leaf.title))].sort();
    childResults.push({
      file: item.file, mode: item.mode, names: item.names ?? null,
      filtered, childComplete: childValid && !hasZeroMatchWrapper && !missingNames.length && !unexpectedExecuted.length,
      freshFile: { file: item.file, mode: item.mode, exit_code: exited.exit_code, signal: exited.signal, completion: parsed.completion, report_validity: parsed.report_validity, outcomes, executed_names },
    });
  }
  const allComplete = childResults.every(item => item.childComplete);
  const node_fresh = { complete: allComplete, files: childResults.map(item => item.freshFile) };
  const nonZero = childResults.find(item => item.freshFile.exit_code !== null && item.freshFile.exit_code !== 0);
  const signaled = childResults.find(item => item.freshFile.signal !== null);
  const exit_code = nonZero ? nonZero.freshFile.exit_code : signaled ? null : 0;
  const signal = nonZero ? null : signaled ? signaled.freshFile.signal : null;
  let instances;
  if (allComplete) {
    const parentFileOf = nodeInvocationInstanceFiles(workspace, nodeRerun.parent);
    const fileModeResults = new Map(childResults.filter(c => c.mode === 'file').map(c => [c.file, [...c.filtered]]));
    const namesModeResults = new Map();
    for (const c of childResults.filter(item => item.mode === 'names')) {
      const byTitle = new Map();
      for (const inst of c.filtered) {
        if (!byTitle.has(inst.title)) byTitle.set(inst.title, []);
        byTitle.get(inst.title).push(inst);
      }
      namesModeResults.set(c.file, byTitle);
    }
    const merged = [];
    const emittedWhole = new Set();
    for (const inst of nodeRerun.parent.instances) {
      const f = parentFileOf.get(inst.instance_id);
      if (fileModeResults.has(f)) {
        if (!emittedWhole.has(f)) {
          emittedWhole.add(f);
          merged.push(...fileModeResults.get(f));
        }
        continue;
      }
      if (namesModeResults.has(f)) {
        const byTitle = namesModeResults.get(f);
        if (inst.kind === 'test' && byTitle.has(inst.title)) {
          const fresh = byTitle.get(inst.title);
          if (fresh.length) merged.push(fresh.shift());
          continue;
        }
      }
      merged.push(inst);
    }
    for (const [f, fresh] of fileModeResults.entries()) {
      if (!emittedWhole.has(f)) merged.push(...fresh);
    }
    for (const byTitle of namesModeResults.values()) {
      for (const rest of byTitle.values()) merged.push(...rest);
    }
    instances = reindexNodeInstances(merged, invocation_id);
  } else {
    const reasonText = incompleteReasons[0] ?? 'node_retry_incomplete';
    const rawIncomplete = childResults.flatMap(c => c.filtered.map(inst => ({
      ...inst,
      binding: { status: 'unavailable', reason: reasonText, candidates: [], source: null },
    })));
    instances = reindexNodeInstances(rawIncomplete, invocation_id);
  }
  const completion = allComplete ? 'complete' : 'incomplete';
  const report_validity = allComplete ? 'valid' : 'invalid';
  const verdict = allComplete && exit_code === 0 && signal === null && !instances.some(item => item.outcome === 'fail') ? 'pass' : 'fail';
  return {
    invocation_id, files, command, exit_code, signal,
    rerun_of: { run_id: nodeRerun.run_id, invocation_id: nodeRerun.parent.invocation_id },
    narrowing_basis: nodeRerun.narrowing_basis,
    node_selected: nodeRerun.selected,
    node_fresh,
    completion, report_validity,
    reasons: allComplete ? [] : incompleteReasons,
    verdict, instances, runtime_counts: runtimeCounts(instances),
  };
}

/** Execution and retention share a single prepared invocation identity. */
// governs: B-a5f20cf6, B-94be1e29, B-c8117655, B-7cd683c7, B-bddad7c3
function preparedTestInvocation(workspace, { entry, files, invocation_id, selection, registrations, previous, inputs, assigned, configuration, scratchRoot, dryRun, sequence, coarse, id, goal, rerunFailed, narrowable, nodeRerun = null, defer = false, adapter }) {
  const scope_fingerprint = fingerprint({ pattern: entry.pattern, command: entry.command, results: entry.results, files,
    names: runNames(selection, entry, files, registrations) });
  if (nodeRerun) {
    if (nodeRerun.retained) {
      return dryRun
        ? { invocation_id, files, command: entry.command, exit_code: null, signal: null,
          node_selection: { parent_run: nodeRerun.run_id, retained: true, reused_from: { run_id: nodeRerun.run_id, invocation_id: nodeRerun.parent.invocation_id } } }
        : reuseInvocation(nodeRerun.parent, invocation_id, previous.id);
    }
    const scratch = dryRun ? join(scratchRoot, id + "-preview") : mkdtempSync(join(scratchRoot, "gdd-test-output-"));
    try {
      const argumentFiles = commandFiles(workspace, entry, files, coarse);
      const command = injectNodeTestConcurrency(
        expandCommand(entry.command, { files: argumentFiles, titles: [], namesPattern: ".*", junitPath: "" }),
        { workspace, entry, ...(adapter !== undefined ? { adapter } : {}) },
      );
      if (dryRun) {
        return { invocation_id, files, command, exit_code: null, signal: null,
          node_selection: { parent_run: nodeRerun.run_id, narrowing_basis: nodeRerun.narrowing_basis, node_selected: nodeRerun.selected, retained: false } };
      }
      return { ...executeNodeRerunInvocation(workspace, { entry, files, command, registrations, invocation_id, scratch, sequence, id, nodeRerun, adapter }), scope_fingerprint };
    } finally {
      if (!dryRun) rmSync(scratch, { recursive: true, force: true });
    }
  }
  // A coarse goal run and a narrowable composition run both record the native observation a later retry authenticates against.
  const native = coarse || narrowable ? preparedNativeInvocation(workspace, { entry, previous, inputs, files, scope_fingerprint, rerunFailed }) : null;
  if (native?.retained && !dryRun) return reuseInvocation(native.parent, invocation_id, previous.id);
  // A listed invocation's coverage is bound by id, so it always executes fresh.
  const retained = dryRun || selection && entry.list_command !== undefined ? null : retainedTestInvocation(workspace, { previous, inputs, scope_fingerprint, selection, files,
    testFiles: assigned.entries.flatMap(item => item.files), configuration, invocation_id });
  if (retained) return retained;
  // Live reporter bytes must not change canonical-state snapshots taken by tests.
  const scratch = dryRun ? join(scratchRoot, id + "-preview") : mkdtempSync(join(scratchRoot, "gdd-test-output-"));
  let kept = false;
  try {
    const junitPath = join(scratch, sequence + ".xml");
    const namesPattern = runNames(selection, entry, files, registrations);
    // Workspace runners may change directory before consuming these arguments.
    const argumentFiles = commandFiles(workspace, entry, files, coarse);
    const command = injectNodeTestConcurrency(
      expandCommand(entry.command, { files: argumentFiles, titles: [], namesPattern, junitPath, ids: runIds(selection, entry, files, argumentFiles) }),
      { workspace, entry, ...(adapter !== undefined ? { adapter } : {}) },
    );
    if (dryRun) {
      return { invocation_id, files, command, exit_code: null, signal: null,
        ...nativeInvocationPreview(native) };
    }
    const options = { entry, files, command, configuration, selection, registrations, invocation_id, scratch, sequence, junitPath, id, native };
    if (defer && !native) {
      // The command runs later beside its group's other invocations; finishing or discarding it removes its scratch.
      const started = startPreparedInvocation(workspace, options);
      kept = true;
      const discard = () => rmSync(scratch, { recursive: true, force: true });
      return { deferred: { command, started, discard, finish: (exited) => {
        try { return { ...finishPreparedInvocation(workspace, options, started, exited), ...(goal || narrowable ? { scope_fingerprint } : {}) }; } finally { discard(); }
      } } };
    }
    return { ...executePreparedInvocation(workspace, options), ...(goal || narrowable ? { scope_fingerprint } : {}) };
  } finally {
    if (!dryRun && !kept) rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Run a group's deferred invocations at most `jobs` at a time, then finish each in
 * sequence order, so the record and the run log read as a one-at-a-time run would.
 */
// governs: B-c8117655
function runDeferredInvocations(workspace, invocations, jobs) {
  const waiting = invocations.flatMap((item, index) => item.deferred ? [index] : []);
  if (!waiting.length) return;
  try {
    const exits = runShells(workspace, waiting.map(index => ({ command: invocations[index].deferred.command,
      stdoutPath: invocations[index].deferred.started.stdoutPath, stderrPath: invocations[index].deferred.started.stderrPath })), jobs);
    waiting.forEach((index, at) => { invocations[index] = invocations[index].deferred.finish(exits[at]); });
  } finally {
    for (const index of waiting) if (invocations[index]?.deferred) invocations[index].deferred.discard();
  }
}

// governs: B-a5f20cf6, B-fb64c266
function finishTestGroup(group, dryRun) {
  if (group.invocations.some(item => item.native_observation)) group.results = 'vitest';
  group.completion = dryRun ? null : ["unreadable", "incomplete", "coarse", "complete"].find(status => group.invocations.some(item => item.completion === status));
  group.verdict = dryRun ? null : group.invocations.every(item => item.verdict === "pass") ? "pass" : "fail";
}

/** No stored record may pass this many bytes; GitHub refuses a file over 100 MB and warns over 50 MB. */
// governs: B-0ac100c9
const RECORD_CEILING_BYTES = 48 * 1024 * 1024;

/** `GDD_TEST_RUN_RECORD_LIMIT` can lower the ceiling, never raise it. */
// governs: B-0ac100c9
function recordCeiling() {
  const given = process.env.GDD_TEST_RUN_RECORD_LIMIT;
  if (given === undefined) return RECORD_CEILING_BYTES;
  if (!/^[1-9][0-9]*$/.test(given) || Number(given) > RECORD_CEILING_BYTES) {
    fail("invalid_value", `GDD_TEST_RUN_RECORD_LIMIT must be a positive whole number of bytes no larger than ${RECORD_CEILING_BYTES}`, { variable: "GDD_TEST_RUN_RECORD_LIMIT" });
  }
  return Number(given);
}

/** The five largest parts of a packed body, so a refusal says what to exclude. */
// governs: B-0ac100c9
function largestRecordParts(body) {
  const parts = [];
  const add = (part, value) => { if (value !== undefined) parts.push({ part, bytes: Buffer.byteLength(JSON.stringify(value)) }); };
  add("inputs", body.inputs);
  (body.groups ?? []).forEach((group, g) => (group.invocations ?? []).forEach((invocation, i) => {
    const at = `groups[${g}].invocations[${i}]`;
    add(`${at}.instances`, invocation.instances);
    for (const key of ["native_observation", "native_fresh"]) {
      const observation = invocation[key];
      if (!observation) continue;
      add(`${at}.${key}.tests`, observation.tests ?? observation.test_rows);
      add(`${at}.${key}.rejected_reports`, observation.rejected_reports);
    }
  }));
  return parts.sort((a, b) => b.bytes - a.bytes).slice(0, 5);
}

/**
 * The text a run record is stored as: packed when unpacking gives back a record with the
 * same fingerprint, plain with the reason otherwise, so a finished run is never lost.
 * A text over the ceiling is refused and the caller writes nothing.
 */
// governs: B-8434a42f, B-0ac100c9
export function storedRunText(record) {
  let text;
  let plainBecause = null;
  let body = null;
  try {
    const packed = packRecord(record);
    if (fingerprint(unpackRecord(packed)) !== fingerprint(record)) throw new Error("unpacking does not give back the record that was built");
    text = JSON.stringify(packed) + "\n";
    body = packed.body;
  } catch (error) {
    plainBecause = error.message;
    try { text = JSON.stringify(record, null, 2) + "\n"; } catch (tooBig) {
      // A record too large to serialize as one text is over any ceiling.
      if (!(tooBig instanceof RangeError)) throw tooBig;
      fail("test_run_record_too_large", `${record.id} is too large to serialize as one text; its largest parts are ${largestRecordParts(record).map(item => `${item.part} ${item.bytes}`).join(", ")}`,
        { run_id: record.id, bytes: null, ceiling: recordCeiling(), packed: false, largest_parts: largestRecordParts(record) });
    }
  }
  const bytes = Buffer.byteLength(text);
  const ceiling = recordCeiling();
  if (bytes > ceiling) {
    fail("test_run_record_too_large", `${record.id} would be stored in ${bytes} bytes, over the ${ceiling} byte ceiling; its largest parts are ${largestRecordParts(body ?? record).map(item => `${item.part} ${item.bytes}`).join(", ")}`,
      { run_id: record.id, bytes, ceiling, packed: plainBecause === null, largest_parts: largestRecordParts(body ?? record) });
  }
  return { text, plainBecause };
}

/** Run configured groups in order, recording only reported instances and group exit facts. */
// governs: B-fb64c266, B-5c6dfed9, B-b2f81460, B-b7618055, B-a3669d30, B-a5c2e4cd, B-64c869dd
// governs: B-a5f20cf6, B-23f6b36f, B-2fa1f532, B-e5e42871, B-4062f738, B-94be1e29, B-a3a1a8a4, B-c8117655
// governs: B-7cd683c7
export function runAllTests(workspace, processRoot, { prefixes = [], now, dryRun = false, selection = null, goal = null, coarse = false, ownedGoalLock = null, previous = null, rerunFailed = false, narrowable = false, noWait = false, command = null, preAcquiredSuiteLock = null, lockEnteredMs = null, ...adapterOpts } = {}) {
  const enteredMs = lockEnteredMs ?? Date.now();
  // A limit the run could not honor is refused before the suite runs, not after.
  if (!dryRun) recordCeiling();
  const adapter = resolveAdapterOption(adapterOpts);
  // Validate GDD_TEST_JOBS fail-fast across test run, test all, and release verify (including --dry-run).
  const jobs = testJobs(process.env.GDD_TEST_JOBS, { adapter });
  const scratchRoot = testScratchRoot(workspace);
  const { assigned, registrations, static_annotation_coverage, configuration } = prepareTestRun(workspace, processRoot, prefixes, selection, coarse);
  preflightFileArguments(workspace, assigned, coarse);
  const { commit, dirty } = repositoryRevision(workspace, selection !== null || coarse || narrowable, ownedGoalLock);
  // A goal run records what it saw on a clean or dirty checkout, so a later brief can prove it
  // unchanged. Reuse of earlier passes and native retries still read nothing from a dirty run.
  // A narrowable whole-suite run snapshots inputs only on a clean checkout (`!dirty`).
  const snapshot = goal || (narrowable && !dirty) ? goalTestInputs(workspace, ownedGoalLock) : null;
  const inputs = dirty ? null : snapshot;
  const nodeSuitePlan = rerunFailed && narrowable && !selection
    ? (() => {
      const nonEmpty = assigned.entries.filter(entry => entry.files.length);
      if (nonEmpty.some(entry => !(entry.native_suite && entry.results === 'exit') && !(!entry.native_suite && entry.results === 'node' && entry.list_command === undefined))) {
        fail('test_rerun_stale', 'failed-name retry requires a recognized native plan', { run_id: previous?.id ?? null, reason: 'unrecognized_plan' });
      }
      if (!nonEmpty.length) {
        if (!previous) fail('test_rerun_stale', 'failed-name retry requires a previous failed run', { run_id: null, reason: 'no_previous_run' });
        if (previous.dirty) fail('test_rerun_stale', 'failed-name retry requires a clean parent run', { run_id: previous.id, reason: 'observation_incomplete' });
        if (previous.groups.length) fail('test_rerun_stale', 'test configuration or file scope changed since parent run', { run_id: previous.id, reason: 'scope_changed' });
        const cmp = goalRunInputsComparison(workspace, previous, ownedGoalLock);
        if (cmp.reason !== 'same') fail('test_rerun_stale', 'failed-name retry requires unchanged inputs and environment', { run_id: previous.id, ...cmp });
      }
      const plan = prepareNodeSuiteRerun(workspace, { assigned, previous, inputs, adapter });
      for (const entry of nonEmpty) {
        if (!entry.native_suite) continue;
        for (const files of invocationScopes(entry, selection, registrations)) {
          const scope_fingerprint = fingerprint({ pattern: entry.pattern, command: entry.command, results: entry.results, files,
            names: runNames(selection, entry, files, registrations) });
          preparedNativeInvocation(workspace, { entry, previous, inputs, files, scope_fingerprint, rerunFailed: true });
        }
      }
      return plan;
    })()
    : null;
  const purged = dryRun ? [] : purgeExpiredAllRuns(workspace, processRoot, now);
  const id = allocateRunId(workspace, now, commit);
  // Whole-suite, coarse and multi-group runs queue on the machine's suite lock before their first command.
  const suiteLock = dryRun ? null
    : preAcquiredSuiteLock ?? ((selection === null || assigned.entries.filter(entry => entry.files.length).length > 1)
      ? acquireSuiteLock({ workspace, goalId: goal, runId: id, command: command ?? (goal ? "test run" : "test all"), noWait, onWait: reportSuiteWait })
      : null);
  try {
    const startedMs = Date.now();
    // Waiting is not run time: a queued run starts when it takes the lock, on the clock `now` was read from.
    const startedAt = suiteLock?.queued_ms ? new Date(readTimestamp(now) + startedMs - enteredMs).toISOString() : now;
    const groups = [];
    if (!dryRun) mkdirSync(paths.testRuns(workspace), { recursive: true });
    // The record, log and scratch folder stay out of commits; a repository that cannot say so is told in the log.
    const excludeNote = dryRun ? null : ensureRunRecordsExcluded(workspace, id);
    let sequence = 0;
    beneathSuiteLock(suiteLock, () => {
      for (const entry of assigned.entries) {
        if (!entry.files.length) continue;
        const group = { pattern: entry.pattern, command: entry.command, results: entry.results, invocations: [] };
        const scopes = invocationScopes(entry, selection, registrations).flatMap(files => selection && entry.list_command === undefined ? files.map(file => [file]) : [files]);
        // A selection's per-file invocations are prepared in order, run side by side, and finished in order.
        const defer = !dryRun && selection !== null && scopes.length > 1 && jobs > 1;
        try {
          for (const files of scopes) {
            sequence += 1;
            const invocation_id = id + ":inv-" + sequence;
            group.invocations.push(preparedTestInvocation(workspace, { entry, files, invocation_id, selection, registrations,
              previous, inputs, assigned, configuration, scratchRoot, dryRun, sequence, coarse, id, goal, rerunFailed, narrowable,
              nodeRerun: nodeSuitePlan?.get(entry) ?? null, defer, adapter }));
          }
        } catch (error) {
          // A later invocation refused before anything ran: the earlier ones' scratch folders go with the run.
          for (const item of group.invocations) item.deferred?.discard();
          throw error;
        }
        if (defer) runDeferredInvocations(workspace, group.invocations, jobs);
        finishTestGroup(group, dryRun);
        groups.push(group);
      }
    });
    let afterProblem = null;
    const after = snapshot ? goalTestInputs(workspace, ownedGoalLock, (message, path) => { afterProblem ??= { message, path }; }) : null;
    const stable = snapshot !== null && after !== null && fingerprint(snapshot) === fingerprint(after);
    // A snapshot that changed while the run executed is discarded; name the files so the person can act on them.
    const unstable = snapshot !== null && !dryRun && !stable ? (after ? changedTestInputs(snapshot, after) : unreadableTestInputs(workspace, snapshot, afterProblem)) : [];
    const record = { schema_version: "2.0", id, ...runScope(goal, coarse), commit, dirty, started_at: startedAt, duration_ms: Date.now() - startedMs,
      ...(suiteLock && !suiteLock.nested ? { queued_ms: suiteLock.queued_ms } : {}), ...(suiteLock?.reclaimed ? { reclaimed: suiteLock.reclaimed } : {}),
      groups, unconfigured: assigned.unconfigured, static_annotation_coverage,
      ...(goal || narrowable ? { inputs: (goal || !dirty) && stable ? snapshot : null } : {}),
      ...selectionCounts(workspace, processRoot, runScope(goal, coarse).kind, commit, groups, dryRun) };
    if (!dryRun) {
      const checked = parseTestRunRecord(record, processRoot);
      if (checked.status !== "available") fail("schema_violation", "the test run would not conform: " + checked.reason);
      const stored = storedRunText(record);
      writeTextAtomic(paths.testRun(workspace, id), stored.text);
      if (record.dirty === false) {
        const sharedPath = sharedTestRunPath(workspace, id);
        if (sharedPath !== null) writeTextAtomic(sharedPath, stored.text);
      }
      if (excludeNote !== null) {
        appendFileSync(paths.testRun(workspace, id).replace(/\.json$/, ".log"), `\n# ${excludeNote}\n`);
      }
      for (const listed of selection?.list_output ?? []) {
        appendFileSync(paths.testRun(workspace, id).replace(/\.json$/, ".log"), `\n# list ${listed.pattern}\n# ${listed.command}\n${listed.stdout}\n# stderr\n${listed.stderr}\n`);
      }
      if (stored.plainBecause !== null && groups.length) {
        appendFileSync(paths.testRun(workspace, id).replace(/\.json$/, ".log"), `\n# stored plain, not packed: ${stored.plainBecause}\n`);
      }
      if (unstable.length && groups.length) {
        appendFileSync(paths.testRun(workspace, id).replace(/\.json$/, ".log"),
          `\n# inputs changed while the run executed (${unstable.length}); the run stores no input snapshot, so it cannot supply reused or retried passes\n${unstable.slice(0, 50).map(path => "# " + path).join("\n")}\n`);
      } else if (snapshot !== null && !stable && afterProblem && groups.length) {
        appendFileSync(paths.testRun(workspace, id).replace(/\.json$/, ".log"),
          `\n# the inputs could not be read again after the run (${afterProblem.message}); the run stores no input snapshot, so it cannot supply reused or retried passes\n`);
      }
    }
    return { record, relativePath: ".gdd/test-runs/" + id + ".json", logPath: !dryRun && (groups.length || excludeNote !== null) ? ".gdd/test-runs/" + id + ".log" : null,
      ...(unstable.length ? { unstable_inputs: { total: unstable.length, paths: unstable.slice(0, 20) } } : {}),
      purged, passed: !dryRun && groups.every(group => group.verdict === "pass")
        && (!groups.some(group => group.invocations.some(item => item.reused_from || item.rerun_of)) || record.inputs !== null) };
  } finally { if (!preAcquiredSuiteLock) suiteLock?.release(); }
}

/** A queued run says once, on stderr, whose run it waits behind; stdout stays the command's one JSON result. */
// governs: B-4062f738
export function reportSuiteWait(holder, path) {
  const goal = holder.goal_id ? `, goal ${holder.goal_id}` : "";
  const run = holder.run_id ? `, run ${holder.run_id}` : "";
  process.stderr.write(`gdd: waiting for the suite lock (${path}) held by ${holder.command} since ${holder.started_at}: pid ${holder.pid} on ${holder.host}, workspace ${holder.workspace}${goal}${run}\n`);
}

/**
 * Source identity never depends on a runtime title or enumeration order. A
 * listed test is its runner id, since pytest parameters share one definition.
 */
// governs: B-94be1e29
export function registrationKey(site) {
  if (site.listed_id !== undefined) return `${site.path}\tlisted\t${site.listed_id}`;
  return `${site.path}\t${site.line}\t${site.column}`;
}

/**
 * A workspace below the repository root, as `git rev-parse --show-prefix` names it, or null at the root.
 * Git prints the paths it reports for a change from the root, so they cannot be matched to workspace paths.
 */
// governs: B-3f3b0cf7
function workspacePrefix(workspace) {
  const found = spawnSync("git", ["-C", workspace, "rev-parse", "--show-prefix"], { encoding: "utf8", env: gitProcessEnv() });
  if (found.status !== 0) fail("git_command_failed", `git rev-parse failed: ${String(found.stderr || found.error?.message || "").trim()}`, { workspace });
  return found.stdout.trim() || null;
}

/** Compute changed paths and source registrations using close's declaration reach. */
// governs: B-08bf4e79, B-a3669d30, B-3f3b0cf7, B-94be1e29
export function selectTargetedTests(workspace, processRoot, goal) {
  const prefix = workspacePrefix(workspace);
  if (prefix !== null) {
    fail("workspace_below_repository_root", `the workspace is ${prefix} inside the repository, and a targeted run matches the changes git reports from the repository root against workspace paths, so it would select no test and pass; run it from the repository root, or use --mode coarse`, { workspace, prefix });
  }
  const changed = goalChangedPaths(workspace, goal);
  const config = readTestsConfig(workspace, processRoot);
  const scanned = scannedTestFiles(workspace, processRoot, config.entries, { goal: true });
  if (scanned.error) fail("test_paths_invalid", scanned.error);
  const ids = targetedBehaviorIds(workspace, goal, changed);
  const changedSet = new Set(changed);
  // Files under a list_command entry are enumerated by their runner, never the JS/TS scanner.
  const listedEntries = assignTestFiles(config.entries, scanned.files).entries.filter(entry => entry.list_command !== undefined);
  const listedFiles = new Set(listedEntries.flatMap(entry => entry.files));
  const sourceConfig = { ...config, entries: config.entries.filter(entry => entry.list_command === undefined) };
  const sourceFiles = scanned.files.filter(file => !listedFiles.has(file));
  const tests = [];
  const untraced_skipped = [];
  let whole = { whole_files: [], unproved_skipped: [] };
  if (!listedEntries.length || sourceConfig.entries.length) {
    const { splits, registrations, unproved } = selectionRegistrations(workspace, sourceFiles, sourceConfig);
    const own = changedTestRegistrations(workspace, goal.base_commit, { files: [...splits.keys()], changedSet, splits, registrations });
    for (const site of registrations) {
      const row = { path: site.path, title: site.title ?? site.declaration_title ?? `(registration ${site.line}:${site.column})`,
        line: site.line, column: site.column, verifies: site.verifies, literal_title: site.title };
      if (own.has(registrationKey(site)) || (site.metadata_valid && site.verifies.some(id => ids.has(id)))) tests.push(row);
      else if (!site.metadata_valid || site.annotation === "unannotated") untraced_skipped.push(row);
    }
    whole = unprovedSelection(workspace, unproved, { changedSet, ids, tests });
    // A registration scanned in an unproved file cannot be bound to its runtime
    // result, so it is never selected by title; its file runs whole instead.
    tests.splice(0, tests.length, ...tests.filter(row => !unproved.has(row.path)));
    whole.whole_files.push(...unisolatedFiles(registrations, tests));
    whole.whole_files.sort((a, b) => a.path.localeCompare(b.path));
    // A whole file runs every registration it holds, so none of them is skipped.
    const wholePaths = new Set(whole.whole_files.map(row => row.path));
    untraced_skipped.splice(0, untraced_skipped.length, ...untraced_skipped.filter(row => !wholePaths.has(row.path)));
  } else {
    const uncovered = sourceFiles.filter(path => changedSet.has(path) && !isFixtureData(path));
    if (uncovered.length) fail("test_command_unconfigured", "selected test files have no configured command", { files: uncovered, cause: "command_unconfigured" });
  }
  const listing = listedEntries.filter(entry => entry.files.length).map(entry => selectListedTests(workspace, entry, { ids, changedSet, tests, untraced_skipped }));
  const lines = [...tests.map(item => `${item.path}\t${item.title}`), ...whole.whole_files.map(row => `${row.path}\t(whole file)`)].sort();
  const fingerprint = "sha256:" + createHash("sha256").update(lines.join("\n")).digest("hex");
  const selection = { tests, fingerprint, untraced_skipped, governing_behaviors: [...ids].sort(),
    ...(whole.whole_files.length || whole.unproved_skipped.length ? whole : {}),
    ...(listing.length ? { listing: listing.map(({ output: _output, ...summary }) => summary) } : {}) };
  // The raw list output goes to the run log, not into the selection a dry run prints.
  Object.defineProperty(selection, "list_output", { value: listing.map(item => item.output), enumerable: false });
  return selection;
}

/**
 * Run a list_command entry's list command over its files, locate each listed
 * test's definition and read its anchors. A test is selected when the goal
 * added or changed its file or its anchors name a reached behavior; an
 * unlocated test is never selected and is reported under untraced_skipped
 * with its reason. A list command that exits non-zero refuses
 * `test_selection_unavailable` with reason `list_failed`.
 */
// governs: B-94be1e29, B-08bf4e79, B-fb64c266
export function selectListedTests(workspace, entry, { ids, changedSet, tests, untraced_skipped, probe = {} }) {
  const command = expandCommand(entry.list_command, { files: entry.files, titles: [], namesPattern: ".*", junitPath: "" });
  const shell = testShell(command, probe);
  const listed = spawnSync(shell.file, shell.args, { cwd: workspace, encoding: "utf8", maxBuffer: RECORD_CEILING_BYTES });
  if (listed.error || listed.status !== 0) {
    fail("test_selection_unavailable", `the list command for ${entry.pattern} did not finish cleanly`, { reason: "list_failed", pattern: entry.pattern, command,
      exit_code: listed.status ?? null, signal: listed.signal ?? null, stderr: String(listed.stderr ?? listed.error?.message ?? "").slice(-2000) });
  }
  const records = parseTestList(workspace, entry, listed.stdout);
  const texts = new Map();
  const malformed = [];
  let selected = 0;
  for (const record of records) {
    if (!texts.has(record.file)) {
      try { texts.set(record.file, readFileSync(join(workspace, record.file), "utf8")); }
      catch { texts.set(record.file, null); }
    }
    const text = texts.get(record.file);
    const located = text === null ? { reason: "definition_not_found" } : locateListedTest(text, entry, record);
    const row = { path: record.file, title: record.name, listed_id: record.id };
    if (located.reason) {
      untraced_skipped.push({ ...row, line: record.line, column: null, verifies: [], literal_title: record.name, reason: located.reason });
      continue;
    }
    const anchors = listedAnchors(text, entry.comment, located.line);
    malformed.push(...anchors.malformed.map(item => ({ path: record.file, ...item })));
    const site = { ...row, line: located.line, column: located.column, verifies: anchors.verifies, literal_title: record.name,
      annotation: anchors.annotation, none_reason: anchors.none_reason, pattern: entry.pattern };
    if (changedSet.has(record.file) || site.verifies.some(id => ids.has(id))) { tests.push(site); selected += 1; }
    else if (site.annotation === "unannotated") untraced_skipped.push(site);
  }
  if (malformed.length) fail("anchor_malformed", "cannot select tests with malformed anchors", { rows: [...new Map(malformed.map(row => [`${row.path}:${row.line}`, row])).values()] });
  return { pattern: entry.pattern, command, listed: records.length, selected, output: { pattern: entry.pattern, command, stdout: listed.stdout, stderr: listed.stderr } };
}

/** Explicit whole-suite fallback requires an unprovable targeted selection. */
// governs: B-64c869dd, B-94be1e29
export function selectCoarseTests(workspace, processRoot, goal) {
  const changed = new Set(goalChangedPaths(workspace, goal));
  const config = readTestsConfig(workspace, processRoot);
  const scanned = scannedTestFiles(workspace, processRoot, config.entries, { goal: true });
  if (scanned.error) fail("test_paths_invalid", scanned.error);
  const assigned = assignTestFiles(config.entries, scanned.files);
  const uncovered = assigned.unconfigured.filter(path => changed.has(path) && !isFixtureData(path));
  if (!config.entries.length || uncovered.length) fail("test_command_unconfigured", "coarse goal runs require configured commands for changed goal test files", { files: uncovered, cause: "command_unconfigured" });
  if (!assigned.entries.some(entry => entry.files.length) || assigned.entries.some(entry => !entry.files.length)) fail("test_scope_empty", "coarse goal runs require a nonempty scope for every configured command");
  // A list_command entry proves targeted support by listing, not by Node startup analysis.
  let unsupported = assigned.entries.some(entry => !entry.command || entry.list_command === undefined && invocationScopes(entry, null, []).some(files => {
    const command = expandCommand(entry.command, { files, titles: [], namesPattern: ".*", junitPath: "" });
    return !registrationInputProof(workspace, null, { command, files }).ok;
  }));
  if (!unsupported) {
    try {
      const selection = selectTargetedTests(workspace, processRoot, goal);
      prepareTestRun(workspace, processRoot, [], selection);
      // A targeted selection that skips unproved files does not cover the
      // configured suite, so the explicit whole-suite route stays available.
      // governs: B-53ccee58
      if (selection.unproved_skipped?.length) unsupported = true;
    } catch (error) {
      if (error.code !== "test_selection_unavailable") throw error;
      unsupported = true;
    }
  }
  if (!unsupported) fail("coarse_run_unnecessary", "the goal supports targeted selection; use gdd test run without --mode coarse");
  const fingerprint = "sha256:" + createHash("sha256").update(JSON.stringify({ entries: assigned.entries, unconfigured: assigned.unconfigured })).digest("hex");
  return { mode: "coarse", fingerprint, files: assigned.entries.flatMap(entry => entry.files), unconfigured: assigned.unconfigured };
}

/** Shared goal diff excludes clean mid-branch integration/sibling merges while keeping uncommitted edits. */
// governs: B-08bf4e79, B-64c869dd, B-889a1033
export function goalChangedPaths(workspace, goal) {
  if (typeof goal?.base_commit !== "string" || !/^[0-9a-f]{40,64}$/.test(goal.base_commit)) fail("test_selection_unavailable", "test selection requires a goal base commit", { cause: "goal_base_commit_invalid" });
  const base = narrowingBase(workspace, goal);
  const committedFrom = base.commit || goal.base_commit;
  const excluded = cleanMergedParentExclusions(workspace, goal, committedFrom);
  const env = gitProcessEnv();
  const listPaths = (args) => {
    const res = spawnSync("git", ["-C", workspace, ...args], { encoding: "utf8", env, maxBuffer: 1 << 28 });
    if (res.status !== 0) fail("git_command_failed", "cannot compute the goal's changed paths", { stderr: res.stderr || res.error?.message || "" });
    if (res.stdout && !res.stdout.endsWith("\0")) fail("git_command_failed", "cannot compute the goal's changed paths", { stderr: "git's path list did not end with a NUL" });
    return res.stdout.split("\0").filter(Boolean).map((path) => path.normalize("NFC")).filter((path) => path !== ".gdd" && !path.startsWith(".gdd/"));
  };
  const committed = listPaths(["diff", "--relative", "--no-renames", "--name-only", "-z", `${committedFrom}..HEAD`, "--"])
    .filter((path) => !excluded.has(path));
  const uncommitted = listPaths(["diff", "--relative", "--no-renames", "--name-only", "-z", "HEAD", "--"]);
  const untracked = listPaths(["ls-files", "--others", "--exclude-standard", "-z"]);
  return [...new Set([...committed, ...uncommitted, ...untracked])];
}

/** Explicit test names retain executable-test obligations even in fixture directories. */
// governs: B-0a5a789e, B-64c869dd
function isFixtureData(path) {
  return /(?:^|\/)fixtures\/.*\.(?:json|md)$/.test(path) && !/\.(?:test|spec)\./.test(path);
}

/** The files a targeted selection runs whole; unprovedOnly keeps those whose registrations were never proved. */
// governs: B-53ccee58
function wholeFiles(selection, { unprovedOnly = false } = {}) {
  return (selection?.whole_files ?? []).filter(row => !unprovedOnly || !row.proved).map(row => row.path);
}

/**
 * A proved file holding a selected registration beside unselected ones runs
 * whole when a literal-title name filter cannot isolate the selection: nested
 * registrations, a computed selected title, or an unselected title that is
 * computed or equal to a selected one. Running it whole is a superset of the
 * selection, so every instance it reports must pass and each selected
 * registration must still be observed passing.
 */
// governs: B-53ccee58, B-b2f81460
function unisolatedFiles(registrations, tests) {
  const rows = [];
  for (const path of [...new Set(tests.map(site => site.path))].sort()) {
    const all = registrations.filter(site => site.path === path);
    const selected = tests.filter(site => site.path === path);
    const keys = new Set(selected.map(registrationKey));
    const other = all.filter(site => !keys.has(registrationKey(site)));
    if (!other.length) continue;
    const reason = all.some(site => site.parent) ? "nested registrations cannot be isolated by literal-title filters"
      : selected.some(site => site.literal_title === null) || other.some(site => site.title === null || selected.some(item => item.literal_title === site.title))
        ? "computed or indistinguishable titles cannot be isolated by literal-title filters" : null;
    if (reason) rows.push({ path, reason, diagnostics: 0, included: "holds a selected registration", proved: true });
  }
  return rows;
}

/**
 * A registry run's filter names whole top-level tests; a name filter runs each
 * with the tests inside it and never reaches the tests inside any other. An
 * unselected computed title cannot be proved different, but a test that matches
 * anyway binds to its own position and is credited to no entry.
 */
// governs: B-464107c4
function registryTreeNames(entry, files, all, selected, other) {
  if (!placeholders(entry.command).includes("names")) fail("test_command_unconfigured", "partial test files require a configured {names} filter", { pattern: entry.pattern, files, cause: "names_filter_missing" });
  const nested = new Set(all.filter(site => site.parent).map(registrationKey));
  const roots = selected.filter(site => !nested.has(registrationKey(site)));
  if (roots.some(site => site.literal_title === null || other.some(item => !item.parent && item.title === site.literal_title))) {
    fail("test_selection_unavailable", "a selected top-level test has a computed or indistinguishable title; the runner cannot isolate it", { files, cause: "unsafe_partial_titles" });
  }
  return "^(?:" + roots.map(site => regexEscape(site.literal_title)).join("|") + ")$";
}

/** Partial files require literal, unique titles and a configured runner name filter. */
// governs: B-b2f81460, B-464107c4, B-53ccee58
export function targetedNames(entry, files, registrations, tests, { registry = false, whole = [] } = {}) {
  if (!registry && files.every(file => whole.includes(file))) return ".*";
  const all = registrations.filter(site => files.includes(site.path));
  const selected = tests.filter(site => files.includes(site.path));
  const keys = new Set(selected.map(registrationKey));
  const other = all.filter(site => !keys.has(registrationKey(site)));
  if (!other.length) return ".*";
  if (registry) return registryTreeNames(entry, files, all, selected, other);
  if (all.some(site => site.parent)) {
    fail("test_selection_unavailable", "partial files with nested registrations cannot be isolated safely by literal-title filters", { files, cause: "unsafe_partial_titles" });
  }
  if (!placeholders(entry.command).includes("names")) fail("test_command_unconfigured", "partial test files require a configured {names} filter", { pattern: entry.pattern, files, cause: "names_filter_missing" });
  if (selected.some(site => site.literal_title === null) || other.some(site => site.title === null || selected.some(item => item.literal_title === site.title))) {
    fail("test_selection_unavailable", "partial selection has computed or indistinguishable titles; the runner cannot isolate registrations safely", { files, cause: "unsafe_partial_titles" });
  }
  return "^(?:" + selected.map(site => regexEscape(site.literal_title)).join("|") + ")$";
}

/** Selected registrations pass only with complete bound passing runtime observations. */
// governs: B-b2f81460, B-b7618055
export function runTargetedTests(workspace, processRoot, goal, selection, { now, ownedGoalLock = null, previous = null } = {}) {
  const run = runAllTests(workspace, processRoot, { selection, goal: goal.id, now, ownedGoalLock, previous });
  const invocations = run.record.groups.flatMap(group => group.invocations);
  const coverage = targetedCoverage(invocations, selection);
  return { ...run, tests: coverage.tests, passed: run.passed && coverage.passed };
}

/**
 * Reused invocations owe the same exact, complete coverage as freshly executed
 * ones. A list_command invocation answers only for the testcases that ran: its
 * containers and the skipped or todo testcases its name filter left out need
 * no binding, but a testcase that ran without binding one selected id fails.
 */
// governs: B-b2f81460, B-a5f20cf6, B-94be1e29
export function targetedCoverage(invocations, selection) {
  const selectedKeys = new Set(selection.tests.map(registrationKey));
  const listedFiles = new Set(selection.tests.filter(site => site.listed_id !== undefined).map(site => site.path));
  const whole = new Set(wholeFiles(selection));
  // An unproved file runs whole: every instance it reports must complete without failing, bound or not.
  const wholeInvocation = invocation => invocation.files.length > 0 && invocation.files.every(file => whole.has(file));
  const wholePassed = invocations.filter(wholeInvocation).every(invocation => invocation.completion === "complete"
    && invocation.report_validity === "valid" && invocation.instances.every(instance => instance.outcome !== "fail"));
  const owed = invocation => wholeInvocation(invocation) ? []
    : invocation.files.every(file => listedFiles.has(file)) ? invocation.instances.filter(listedInstanceRan) : invocation.instances;
  const exact = wholePassed && invocations.flatMap(owed).every(instance =>
    instance.binding.status === "bound" && (instance.outcome === "skip" || selectedKeys.has(registrationKey(instance.binding.source))));
  const tests = selection.tests.map(site => {
    const observations = invocations.filter(invocation => invocation.completion === "complete" && invocation.report_validity === "valid")
      .flatMap(invocation => invocation.instances).filter(instance => instance.binding.status === "bound" && registrationKey(instance.binding.source) === registrationKey(site));
    const result = !observations.length ? "not_reported" : observations.every(instance => instance.outcome === "pass") ? "pass" : "fail";
    return { ...site, result };
  });
  return { tests, passed: exact && tests.every(site => site.result === "pass") };
}

/**
 * The sorted ids of every behavior a verifying test in this run executed and
 * passed, for goal close to read from committed state. A targeted run names
 * the behaviors of each selected test that passed. A coarse run observes no
 * single case: when it passed, it names every behavior a test in the files its
 * invocations executed verifies, read as goal close reads verifying tests;
 * when it did not, it names none.
 */
// governs: B-b2f81460, B-64c869dd
export function passedBehaviors(workspace, run, coarse) {
  const ids = new Set();
  if (coarse) {
    if (!run.passed) return [];
    const files = [...new Set(run.record.groups.flatMap(group => group.invocations).flatMap(invocation => Array.isArray(invocation.files) ? invocation.files : []))];
    const { splits } = splitRepoJsTsFiles(workspace, files);
    for (const row of repoAnchorReferenceRows(workspace, files, splits)) ids.add(row.behavior_id);
  } else {
    for (const item of run.tests) if (item.result === "pass") for (const id of item.verifies ?? []) ids.add(id);
  }
  return [...ids].filter(id => typeof id === "string").sort();
}

/** Reach and explicit goal promises share one behavior selection set. */
// governs: B-08bf4e79
function targetedBehaviorIds(workspace, goal, changed) {
  const { records, unreadable, misnamed } = readableBehaviors(workspace);
  if (unreadable.length || misnamed.length) fail("behavior_state_unreadable", "cannot select tests from an unreadable behavior catalog", { unreadable, misnamed });
  const byId = new Map(records.map(record => [record.id, record]));
  const candidates = new Map(changed.map(path => {
    const ids = fileAnchorIds(workspace, path);
    const rows = records.filter(record => (record.applies_to ?? []).some(pattern => pathMatches(pattern, path)));
    for (const id of ids) if (!rows.some(record => record.id === id)) rows.push(byId.get(id) ?? { id, applies_to: [path] });
    return [path, rows];
  }));
  const narrowed = narrowBehaviorOverlap(workspace, goal.base_commit, changed, path => candidates.get(path) ?? [], id => byId.get(id) ?? null);
  const ids = new Set(narrowed.behaviors.map(record => record.id));
  for (const item of goal.constraints ?? []) if (item.behavior_id) ids.add(item.behavior_id);
  for (const id of goal.retires ?? []) ids.add(id);
  for (const record of records) if (record.source?.goal_id === goal.id || record.amended_by?.includes(goal.id)) ids.add(record.id);
  return ids;
}

/** Reuse close's declaration text comparison to select the goal's own cases. */
// governs: B-08bf4e79, B-5128306f
function changedTestRegistrations(workspace, baseCommit, { files, changedSet, splits, registrations }) {
  const own = new Set();
  for (const path of files.filter(path => changedSet.has(path))) {
    const before = oldFileAt(workspace, baseCommit, path);
    const baseSplit = before.exists ? splitDeclarations(lf(before.text), path) : null;
    const afterSplit = splits.get(path);
    const normalizedAfter = afterSplit ? {
      ...afterSplit,
      declarations: afterSplit.declarations.map(decl => ({ ...decl, text: typeof decl.text === "string" ? lf(decl.text) : decl.text })),
    } : afterSplit;
    for (const decl of changedDeclarations(baseSplit?.ok ? baseSplit : null, normalizedAfter).filter(decl => isTestCaseDeclaration(decl, splits.get(path).declarations))) {
      for (const site of registrations.filter(site => site.path === path && site.line >= decl.start_line && site.line <= decl.end_line)) own.add(registrationKey(site));
    }
  }
  return own;
}

/** Validate every group before the first external command can run. */
// governs: B-b2f81460, B-94be1e29
function preflightTargetedCommands(selection, assigned, registrations) {
  if (!selection) return;
  if (assigned.unconfigured.length) fail("test_command_unconfigured", "selected test files have no configured command", { files: assigned.unconfigured, cause: "command_unconfigured" });
  for (const entry of assigned.entries.filter(item => item.files.length && item.list_command === undefined)) {
    for (const files of invocationScopes(entry, selection, registrations)) targetedNames(entry, files, registrations, selection.tests, { registry: selection.registry === true, whole: wholeFiles(selection) });
  }
}

/**
 * Partial files need their own name filter; fully selected files share an
 * unrestricted invocation. A list_command entry runs its selected ids once.
 */
// governs: B-b2f81460, B-5c6dfed9, B-fb64c266, B-64c869dd, B-94be1e29
function invocationScopes(entry, selection, registrations) {
  if (entry.native_suite) return [entry.files];
  if (selection && entry.list_command !== undefined) return [entry.files];
  if (["tap", "junit"].includes(entry.results)) return entry.files.map(file => [file]);
  if (!selection) return [entry.files];
  const keys = new Set(selection.tests.map(registrationKey));
  const whole = new Set(wholeFiles(selection));
  const partial = new Set(registrations.filter(site => entry.files.includes(site.path) && !whole.has(site.path) && !keys.has(registrationKey(site))).map(site => site.path));
  const full = entry.files.filter(file => !partial.has(file) && !whole.has(file));
  return [...(full.length ? [full] : []), ...entry.files.filter(file => partial.has(file) || whole.has(file)).map(file => [file])];
}

/**
 * The `{names}` filter. A list_command entry names its selected tests as one
 * alternation. vitest tests it against a test's whole name, so its filter is
 * anchored and a test whose name only contains a selected one stays skipped;
 * any testcase a filter still lets run unselected fails the run.
 */
// governs: B-94be1e29
function runNames(selection, entry, files, registrations) {
  if (selection && entry.list_command !== undefined) {
    const alternation = "(?:" + listedSites(selection, files).map(site => listedNamePattern(entry, site.title)).join("|") + ")";
    return entry.list_format === "vitest-json" ? "^" + alternation + "$" : alternation;
  }
  return selection ? targetedNames(entry, files, registrations, selection.tests, { registry: selection.registry === true, whole: wholeFiles(selection) }) : ".*";
}

/**
 * One listed name as a `{names}` alternative. vitest lists a nested test as
 * its suite path joined by ' > ' but filters on that path joined by spaces, so
 * each ' > ' matches either; a title holding a literal ' > ' still matches.
 */
// governs: B-94be1e29
function listedNamePattern(entry, title) {
  if (entry.list_format !== "vitest-json") return regexEscape(title);
  return title.split(" > ").map(regexEscape).join("(?: | > )");
}

/** The selected listed tests in `files`. */
// governs: B-94be1e29
function listedSites(selection, files) {
  return selection.tests.filter(site => site.listed_id !== undefined && files.includes(site.path));
}

/**
 * The `{ids}` an invocation passes. A targeted list_command invocation passes
 * its selected listed ids; a whole-suite one passes its files, which every
 * preset runner accepts as a filter. Other entries have none.
 */
// governs: B-94be1e29
function runIds(selection, entry, files, argumentFiles) {
  if (entry.list_command === undefined) return undefined;
  return selection ? listedSites(selection, files).map(site => site.listed_id) : argumentFiles;
}

// governs: B-b2f81460, B-64c869dd
function runScope(goal, coarse = false) {
  return goal ? { kind: coarse ? "coarse" : "targeted", goal } : { kind: "all" };
}

/**
 * The leaf instances a run executed, passed or failed; skipped and todo leaves did not run.
 * An invocation without a complete, valid report has no countable instances, so the run has no count.
 */
// governs: B-e5e42871, B-b16a6272
function executedTestCount(groups) {
  const invocations = groups.flatMap(group => group.invocations);
  if (invocations.some(item => item.completion !== "complete" || item.report_validity !== "valid")) return null;
  return invocations.reduce((sum, item) => sum + item.runtime_counts.outcomes.pass + item.runtime_counts.outcomes.fail, 0);
}

/**
 * A run's selected and suite counts. A whole-suite run is its own total. A targeted run takes its
 * total from the newest counted `all` or `coarse` run whose commit is the run's commit or an
 * ancestor of it, naming that run, or carries none when no such run is on disk. A dry run executes nothing and has none.
 */
// governs: B-e5e42871
function selectionCounts(workspace, processRoot, kind, commit, groups, dryRun) {
  if (dryRun) return {};
  const selected = executedTestCount(groups);
  if (kind !== "targeted") return { selected_tests: selected, total_tests: selected, total_from_run: null };
  const root = paths.testRuns(workspace);
  const ids = existsSync(root) ? readdirSync(root).filter(name => /^RUN-[0-9]{8}T[0-9]{6}Z-.*\.json$/.test(name)).map(name => name.slice(0, -".json".length)) : [];
  // An id begins with its start second, so newer seconds are read first and older ones only when needed.
  // Within one second the id's commit part says nothing about order; `started_at` and the suffix do.
  const stamps = [...new Set(ids.map(id => id.slice(4, 20)))].sort().reverse();
  const suffix = id => Number(/^-(\d+)$/.exec(id.slice(29))?.[1] ?? 1);
  for (const stamp of stamps) {
    const counted = ids.filter(id => id.slice(4, 20) === stamp).map(id => readTestRun(workspace, processRoot, id))
      .filter(({ status, record }) => status === "available" && record.schema_version === "2.0" && ["all", "coarse"].includes(record.kind) && Number.isSafeInteger(record.total_tests))
      .map(({ record }) => record)
      .filter(record => record.commit === commit || spawnSync("git", ["-C", workspace, "merge-base", "--is-ancestor", record.commit, commit], { env: gitProcessEnv() }).status === 0)
      .sort((a, b) => (readTimestamp(b.started_at) ?? 0) - (readTimestamp(a.started_at) ?? 0) || suffix(b.id) - suffix(a.id) || b.id.localeCompare(a.id));
    if (counted.length) return { selected_tests: selected, total_tests: counted[0].total_tests, total_from_run: counted[0].id };
  }
  return { selected_tests: selected, total_tests: null, total_from_run: null };
}

/** Retain preparation bytes, including absence. Execution may not renew identity
 * using a configuration that never produced the prepared command.
 */
// governs: B-a3669d30
function preparedConfiguration(workspace) {
  const path = paths.tests(workspace);
  try { return existsSync(path) ? readFileSync(path, 'utf8') : null; }
  catch { fail('test_selection_unavailable', 'test configuration identity is unreadable', { cause: 'config_identity_unreadable' }); }
}

/** A fresh source/environment proof must still describe the prepared command's
 * configuration. Check both sides of analysis before permitting execution.
 */
// governs: B-08bf4e79, B-a3669d30, B-464107c4, B-53ccee58
function recheckRegistrationInvocation(workspace, files, command, configuration, whole = [], { startupOnly = false } = {}) {
  const current = () => preparedConfiguration(workspace) === configuration;
  if (!current()) fail('test_selection_unavailable', 'test configuration changed after invocation preparation', { cause: 'config_changed_during_preparation' });
  for (const path of startupOnly ? [null] : files) {
    const proof = registrationInputProof(workspace, whole.includes(path) ? null : path, { command, files });
    if (!proof.ok) fail('test_selection_unavailable', 'registration invocation context is unproved', { diagnostics: proof.diagnostics, cause: 'registration_context_unproved' });
  }
  if (!current()) fail('test_selection_unavailable', 'test configuration changed during invocation preflight', { cause: 'config_changed_during_preparation' });
}

/** Scan, assign and validate selection before creating scratch output. */
// governs: B-fb64c266, B-b2f81460, B-a3669d30, B-64c869dd, B-94be1e29
function prepareTestRun(workspace, processRoot, prefixes, selection, coarse = false) {
  const configuration = preparedConfiguration(workspace);
  const config = readTestsConfig(workspace, processRoot);
  const scanned = scannedTestFiles(workspace, processRoot, config.entries, { goal: selection !== null || coarse });
  if (scanned.error) fail("test_paths_invalid", scanned.error, { path: ".gdd/test-paths.json" });
  const selected = selection ? [...new Set([...selection.tests.map(item => item.path), ...wholeFiles(selection)])] : scanned.files.filter((file) => pathUnderPrefixes(file, prefixes));
  const assigned = assignTestFiles(config.entries, selected);
  assigned.entries = invocationEntries(assigned.entries, selection, prefixes);
  // A runner-listed file has no JS/TS registrations; its runner reports it by id.
  const listedFiles = new Set(assigned.entries.filter(entry => entry.list_command !== undefined).flatMap(entry => entry.files));
  const { registrations, diagnostics } = testRegistrationsIn(workspace, selected.filter(file => !listedFiles.has(file)));
  preflightTargetedCommands(selection, assigned, registrations);
  const static_annotation_coverage = { declarations: registrations.length, annotated: 0, unannotated: 0, explicit_none: 0, diagnostics: diagnostics.map(item => typeof item === "string" ? item : JSON.stringify(item)) };
  for (const site of registrations) {
    const bucket = site.metadata_valid ? { behaviors: "annotated", none: "explicit_none", unannotated: "unannotated" }[site.annotation] : "unannotated";
    static_annotation_coverage[bucket] += 1;
  }
  return { assigned, registrations, static_annotation_coverage, configuration };
}

/** Native suite commands retain their own discovery and never stand in for targeted commands. */
// governs: B-64c869dd, B-fb64c266
export function invocationEntries(entries, selection, prefixes) {
  if (selection) return entries;
  return shareNativeSuites(entries.map(entry => {
    if (entry.coarse_command === undefined) return entry;
    if (prefixes.length) fail('test_selection_unavailable', 'native whole-suite commands do not support path filtering', { pattern: entry.pattern, cause: 'native_path_filter_unsupported' });
    return { ...entry, command: entry.coarse_command, native_suite: true };
  }));
}

/**
 * Entries that name one native whole-suite command under one report mode run it
 * once. They become one entry whose pattern lists theirs and whose files are
 * theirs together; the strings must match exactly, so a command spelled
 * differently is never guessed to be the same suite.
 */
// governs: B-64c869dd, B-fb64c266
export function shareNativeSuites(entries) {
  const shared = [];
  for (const entry of entries) {
    const twin = entry.native_suite && shared.find(item => item.native_suite && item.command === entry.command && item.results === entry.results);
    if (!twin) shared.push(entry);
    else shared[shared.indexOf(twin)] = { ...twin, pattern: twin.pattern + " + " + entry.pattern, files: [...twin.files, ...entry.files].sort() };
  }
  return shared;
}

/** Unknown source forms and ambiguous annotation ownership cannot produce an empty pass. */
// governs: B-08bf4e79, B-0a5a789e, B-bb4b7de4, B-a3669d30, B-af027a1d
function selectionRegistrations(workspace, files, config) {
  // Archived reports can retain test source names without being executable source, unless a configured runner claims the path.
  files = files.filter(path => ![".txt", ".tap"].includes(extensionOf(path)) || config.entries.some(entry => pathMatches(entry.pattern, path)));
  // Fixture data stays a test file for anchor rules, but has no registrations.
  // Explicit .test/.spec names still claim executable source and must be scanned.
  files = files.filter(path => !isFixtureData(path));
  authenticateSelectionStartup(workspace, files, config);
  const { splits, unsplittable } = splitRepoJsTsFiles(workspace, files, { reportMissing: true });
  if (unsplittable.length) fail("test_selection_unavailable", "test source cannot be enumerated safely", { diagnostics: unsplittable, cause: "source_unenumerable" });
  const unsupported = files.filter(path => !splits.has(path));
  if (unsupported.length) fail("test_selection_unavailable", "test source uses a language the registration scanner cannot enumerate", { files: unsupported, cause: "source_unenumerable" });
  const { registrations, diagnostics } = testRegistrationsIn(workspace, files);
  const ordinaryModule = ordinaryModuleIdentity(workspace, registrationSites);
  const unproved = new Map();
  const sourceProblems = [...splits].flatMap(([path, split]) => {
    const loads = moduleLoads(readFileSync(join(workspace, path), 'utf8'), path, true, registrationSites);
    if (!loads || loads.some(specifier => !ordinaryModule(path, specifier))) return [{ path, reason: 'unresolved module load' }];
    const proof = registrationInputProof(workspace, path, registrationInvocation(workspace, path, assignTestFiles(config.entries, files)));
    if (!proof.ok) return proof.diagnostics.map(diagnostic => ({ path, ...diagnostic }));
    if (!registrations.some(site => site.path === path)) {
      const pureHelper = split.declarations.every(decl => ['import', 'reexport', 'exports', 'function'].includes(decl.kind))
        && moduleLoads(readFileSync(join(workspace, path), 'utf8'), path, false, registrationSites)?.every(specifier => ordinaryModule(path, specifier));
      if (!pureHelper) return [{ path, reason: 'no recognized executable registrations' }];
    }
    return split.declarations
      .filter(decl => unsupportedRegistrationSource(decl, registrationNames(split.declarations), specifier => ordinaryModule(path, specifier), registrationSites))
      .map(decl => ({ path, start_line: decl.start_line, declaration: decl.name }));
  });
  // A file whose registrations cannot be proved no longer refuses every goal's
  // selection; the caller runs it whole or reports it as unproved_skipped.
  for (const problem of sourceProblems) {
    if (!unproved.has(problem.path)) unproved.set(problem.path, { first: problem, count: 0 });
    unproved.get(problem.path).count += 1;
  }
  // A declaration may contain independent explained-none registrations. Only
  // a valid local owner can discharge the splitter's aggregate conflict row.
  const malformed = [...malformedRowsFromSplits(splits, () => true), ...headerAnchorRowsFromSplits(splits)];
  if (malformed.length) fail("anchor_malformed", "cannot select tests with malformed anchors", { rows: malformed });
  if (diagnostics.length) fail("test_selection_unavailable", "test registrations cannot be enumerated safely", { diagnostics, cause: "source_unenumerable" });
  const invalid = registrations.filter(site => !site.metadata_valid);
  if (invalid.length) fail("test_selection_unavailable", "registration annotation ownership is ambiguous", { registrations: invalid, cause: "annotation_ownership_ambiguous" });
  return { splits, registrations, unproved };
}

/**
 * The files among `files` whose registrations targeted selection cannot prove,
 * each with its first reason, under the configured source entries. A refusal
 * of the whole analysis leaves every file unproved, with its code and message.
 */
// governs: B-464107c4, B-08bf4e79
export function unprovedRegistrationFiles(workspace, processRoot, files) {
  const config = readTestsConfig(workspace, processRoot);
  const sourceConfig = { ...config, entries: config.entries.filter(entry => entry.list_command === undefined) };
  try {
    const { unproved } = selectionRegistrations(workspace, files, sourceConfig);
    return new Map([...unproved].map(([path, { first, count }]) => [path, { reason: unprovedReason(first), diagnostics: count, code: "test_selection_unavailable" }]));
  } catch (error) {
    if (!(error instanceof ControllerError)) throw error;
    return new Map(files.map(path => [path, { reason: error.message, diagnostics: 1, code: error.code }]));
  }
}

/** The reason an unproved file's first diagnostic gives. */
// governs: B-53ccee58
function unprovedReason(first) {
  return first.reason ?? first.missing ?? (first.declaration ? "unsupported registration declaration " + first.declaration : "unproved registration source");
}

/**
 * Whether a file whose registrations could not be proved may hold a test that
 * matters to the goal: the goal changed it, a scanned registration in it was
 * selected, or its own text names a reached behavior. A runtime result binds a
 * behavior only to a registration located in the invoked test file itself, so
 * a test that could verify a reached behavior must name it in that file's
 * text. Such a file runs whole, without a name filter; any other unproved file
 * is reported under unproved_skipped with its first reason, never dropped
 * silently.
 */
// governs: B-53ccee58
function unprovedSelection(workspace, unproved, { changedSet, ids, tests }) {
  const whole_files = [];
  const unproved_skipped = [];
  for (const [path, { first, count }] of [...unproved].sort(([a], [b]) => a.localeCompare(b))) {
    const row = { path, reason: unprovedReason(first), diagnostics: count };
    let text = null;
    try { text = readFileSync(join(workspace, path), "utf8"); } catch { /* unreadable text cannot rule the file out */ }
    const why = changedSet.has(path) ? "changed by the goal"
      : tests.some(site => site.path === path) ? "holds a selected registration"
      : text === null ? "source unreadable"
      : [...ids].some(id => text.includes(id)) ? "names a reached behavior" : null;
    if (why) whole_files.push({ ...row, included: why });
    else unproved_skipped.push(row);
  }
  return { whole_files, unproved_skipped };
}

/** Filtered and executable scopes share the source proof's startup authority. */
// governs: B-08bf4e79, B-a3669d30, B-64c869dd
function authenticateSelectionStartup(workspace, files, config) {
  if (!config.entries.length) fail(files.length ? 'test_command_unconfigured' : 'test_selection_unavailable', 'selection has no proved startup invocation', { cause: files.length ? 'command_unconfigured' : 'registration_context_unproved' });
  for (const entry of assignTestFiles(config.entries, files).entries) {
    if (!entry.command) fail('test_selection_unavailable', 'whole-suite-only configuration cannot establish targeted selection', { pattern: entry.pattern, cause: 'whole_suite_only' });
    for (const scope of entry.files.length ? invocationScopes(entry, null, []) : [[]]) {
      const command = expandCommand(entry.command, { files: scope, titles: [], namesPattern: '.*', junitPath: '' });
      const proof = registrationInputProof(workspace, null, { command, files: scope });
      if (!proof.ok) {
        const [first] = proof.diagnostics;
        fail('test_selection_unavailable', 'unproved selection startup/native identity: ' + startupRefusalSentence(first),
          { diagnostics: proof.diagnostics, check: first?.check ?? null, pattern: entry.pattern, supported: SUPPORTED_SELECTION_STARTUP, cause: 'registration_context_unproved' });
      }
    }
  }
}

/** What an operator can configure instead when targeted selection cannot prove its startup command. Advice only. */
// governs: B-a3669d30
const SUPPORTED_SELECTION_STARTUP = "Targeted selection proves only a direct node --test command run from the repository root: the Node executable that runs the controller, then --test, then only --test-name-pattern=, --test-reporter= (tap, spec, dot or ./.gdd-controller/lib/node-test-reporter.mjs), and --test-concurrency=<N> flags, then {files}, in an environment without NODE_OPTIONS, NODE_PATH, NODE_TEST_CONTEXT, LD_PRELOAD, DYLD_*, BASH_FUNC_*, BASH_ENV or ENV; use results node, tap or junit, because results exit observes no single test and records each selected test as not_reported. For other runners configure a listed entry with gdd test configure --preset vitest, pytest or playwright. A workspace fan-out such as npm test can stay as the entry's coarse_command for whole-suite runs.";

/** The refusal sentence for a failed startup check, with the words that failed it. */
// governs: B-a3669d30
function startupRefusalSentence(diagnostic) {
  const sentence = INVOCATION_CHECKS[diagnostic?.check] ?? 'the startup command could not be proved';
  const named = diagnostic?.check === 'environment_not_ordinary' ? diagnostic.variables.join(', ')
    : diagnostic?.check === 'executable_not_node' ? diagnostic.executable + (diagnostic.resolved ? '' : ', which is not on PATH')
    : diagnostic?.check === 'runner_flag_unsupported' ? diagnostic.flag
    : diagnostic?.check === 'runner_not_node_test' ? diagnostic.word ?? 'no runner word'
    : diagnostic?.check === 'unreadable' ? diagnostic.message : null;
  return named === null ? sentence : sentence + ' (' + named + ')';
}

/** Use the same assignment and expansion as execution, with a per-child entry. */
// governs: B-08bf4e79, B-a3669d30
function registrationInvocation(workspace, path, assigned) {
  const entry = assigned.entries.find(item => item.files.includes(path));
  if (!entry) return null;
  const files = invocationScopes(entry, null, []).find(scope => scope.includes(path));
  return { files, command: expandCommand(entry.command, { files, titles: [], namesPattern: '.*', junitPath: '' }) };
}

/** Gather canonical local source identities; retain loader checks independently. */
// governs: B-08bf4e79, B-a3669d30, B-e5cfcea3
function registrationInputProof(workspace, path, invocation = null) {
  const root = realpathSync(workspace);
  const sources = new Map();
  const pending = path === null ? [] : [path];
  while (pending.length) {
    const local = pending.pop();
    if (sources.has(local)) continue;
    let source;
    try { source = readFileSync(join(root, local), 'utf8'); }
    catch { return { ok: false, diagnostics: [{ module: local, reason: 'unreadable registration source identity' }] }; }
    sources.set(local, source);
    const split = splitDeclarations(source, local);
    if (!split.ok) return { ok: false, diagnostics: [{ module: local, reason: split.reason }] };
    const loads = moduleLoads(source, local, true, registrationSites);
    if (!loads) return { ok: false, diagnostics: [{ module: local, reason: 'unproved registration module loads' }] };
    for (const specifier of loads) {
      if (isBuiltin(specifier)) continue;
      if (!/^\.\.?\//.test(specifier)) return { ok: false, diagnostics: [{ module: local, reason: 'unresolved registration dependency' }] };
      let absolute;
      try { absolute = realpathSync(resolve(root, dirname(local), specifier)); }
      catch { return { ok: false, diagnostics: [{ module: local, reason: 'unreadable registration dependency' }] }; }
      const dependency = posixRelative(root, absolute);
      if (escapesRoot(dependency)) return { ok: false, diagnostics: [{ module: local, reason: 'registration dependency outside workspace' }] };
      pending.push(dependency);
    }
  }
  const attempt = invocation ? attemptInvocationContext({ workspace, ...invocation, sources, configPath: join(root, '.gdd/tests.json') }) : { check: 'no_configured_command', detail: {} };
  const invocationContext = attempt.proof ?? null;
  if (!invocationContext) return { ok: false, diagnostics: [{ module: path, reason: 'unproved registration startup/native identity', check: attempt.check, ...attempt.detail }] };
  if (path === null) return { ok: true, diagnostics: [] };
  return analyzeRegistrationDemands(sources, path, { limit: 50000, moduleURL: module => pathToFileURL(join(root,module)).href, invocationContext });
}

/** Composite close evidence must still describe current ignored inputs and environment. */
// governs: B-a5f20cf6
export function goalRunInputsCurrent(workspace, record, ownedGoalLock) {
  return goalRunInputsComparison(workspace, record, ownedGoalLock).reason === 'same';
}

/**
 * Whether a recorded goal run's input snapshot still describes the checkout, from the closed
 * set `same`, `no_input_snapshot`, `inputs_unavailable` (with the problem), `inputs_changed`
 * and `environment_changed`. The current snapshot uses the run's own exemptions and locks.
 */
// governs: B-a5f20cf6, B-a3a1a8a4
export function goalRunInputsComparison(workspace, record, ownedGoalLock) {
  if (!record.inputs) return { reason: 'no_input_snapshot' };
  let problem = null;
  const current = goalTestInputs(workspace, ownedGoalLock, (message, path) => { problem ??= path ? message + ' (' + path + ')' : message; });
  if (!current) return { reason: 'inputs_unavailable', problem: problem ?? 'the input snapshot could not be taken' };
  return compareTestInputs(record.inputs, current);
}
