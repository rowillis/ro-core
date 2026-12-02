// Process designer: Rodney Willis
// Test path/input configuration, registry, execution, pruning, and quality handlers.
import { join } from "node:path";
import { closeSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { currentBranch } from "../lib/hooks.mjs";
import {
  ControllerError, appendEventLine, existsSync, fail, fingerprint, loadEvents, mkdirSync, paths, readJson, writeJsonAtomic,
} from "../lib/core.mjs";
import { acquireSessionLock, readLockOwner } from "../lib/sessions.mjs";
import { validateAgainst } from "../lib/schema.mjs";
import { listGoals } from "../lib/audit.mjs";
import {
  DRY_RUN_APPROVER, GoalTx, approvalExcusedByDryRun, bool, commands, define, getGoalWriteLock, lockGoalWrite, many, one, oneOf, optionalValue, replayCheck, required, resolveGoal, resolveGoalId, unlockGoalWrite,
} from "./_runtime.mjs";
import {
  REGISTRY_IN_FLIGHT, behaviorsAmendedBy, behaviorsEstablishedBy, inspectRegistryRunAuth, newestGoalRunEvidence, registryAuthState, registryRunAuthenticated,
} from "../lib/close-gates.mjs";
import { narrowedOverlap, nonDirectoryChangedPaths, recordedGoalChangedSet, recordedRemedies, registryReachSince } from "../lib/behavior-gates.mjs";
import { BUILTIN_TEST_PATTERNS, readTestPaths } from "../lib/anchors.mjs";
import { runQuality } from "../lib/quality.mjs";
import { TEST_PRESETS } from "../lib/test-lists.mjs";
import {
  REGISTRY_REASON_MIN, activeEntry, addEntry, applyTestChanged, applyUnaffectedRecovery, applyUnauthenticatedPasses, computeGreedyWaiverCover, emptyRegistry, importedFromRun, inputsReader, markAffected, pendingEntry, readRegistry, recordUnrunnable, refuseUnreadable, registryCounts, registryPassedBehaviors, registrySelection, registryShow, removeEntry, resolveGroupFlag, resolveListedFlag, resolveTestFlag, runDigests, scoreRun, stageRegistry, suitePlan,
} from "../lib/test-registry.mjs";
import {
  BUILTIN_TEST_INPUT_EXCLUSIONS, MAX_TEST_INPUT_WILDCARDS, authenticatedGoalRun, authenticatedTestAllParent, buildNarrowedPreview, listTestConfiguration, parsePreVerifyTimeout, passedBehaviors, pruneSupersededRuns, readTestInputs, readTestRun, runAllTests, runTargetedTests, selectCoarseTests, selectTargetedTests, testJobs, tooManyWildcards, writePreVerifyConfig, writeTestsConfig,
} from "../lib/testruns.mjs";

// governs: B-1d059360
function registryRecovered(context, tx, registry) {
  const changed = nonDirectoryChangedPaths(context, tx, recordedGoalChangedSet(context, tx));
  return changed.length ? applyUnaffectedRecovery(context.workspace, registry, context.now, registryReachSince(context, tx, changed)) : [];
}

/** The stored registry a run re-reads holds neither pre-run move yet, so each applies to it again in exact pre-run order. */
// governs: B-1d059360, B-2f5b07fa
function registryMovesAfterRun(context, tx, registry, recovered, resetUnauthenticated = []) {
  const counts = new Map();
  const count = (ids) => {
    for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  };
  count(recovered.length ? registryRecovered(context, tx, registry) : []);
  count(applyTestChanged(context.workspace, registry, context.now));
  const state = registryAuthState();
  count(resetUnauthenticated.length
    ? applyUnauthenticatedPasses(registry, (entry) => registryRunAuthenticated(context, tx, entry, state), context.now)
    : []);
  return counts;
}

/** The schema `.gdd/test-paths.json` conforms to. */
// governs: B-ddb71166
const TEST_PATHS_SCHEMA = "test-paths.schema.json";

/**
 * `gdd test-paths`: which paths this repository treats as test files -- the
 * built-in patterns, the repository's own additions from
 * `.gdd/test-paths.json`, and the two combined. Read-only; refuses
 * `test_paths_invalid` when the file exists but cannot be read.
 */
// governs: B-ddb71166
define("test-paths", (context) => {
  const testPaths = readTestPaths(context.workspace);
  if (testPaths.error) fail("test_paths_invalid", testPaths.error, { path: ".gdd/test-paths.json" });
  return {
    ok: true, command: "test-paths",
    source: existsSync(paths.testPaths(context.workspace)) ? "repository" : "built-in",
    builtin: [...BUILTIN_TEST_PATTERNS], repository: testPaths.patterns,
    effective: [...new Set([...BUILTIN_TEST_PATTERNS, ...testPaths.patterns])],
  };
});

/**
 * `gdd test-paths set --add P… --remove P… --approved-by W`: adds or removes
 * the repository's own test-harness patterns. Needs a person's approval
 * because widening the set exempts code from `governs:` (plan §7); an
 * autonomous grant does not cover it. A built-in pattern cannot be added
 * (it is already a test pattern) or removed (it is not the repository's).
 * Appends one `test_paths.set` event to `.gdd/test-paths.events.jsonl`.
 */
// governs: B-ddb71166
define("test-paths set", (context) => {
  const approver = approvalExcusedByDryRun(context) ? DRY_RUN_APPROVER : (() => {
    const given = one(context.flags, "approved-by");
    if (!given || given === true || !String(given).trim()) {
      fail("missing_approval", "changing the repository's test paths requires --approved-by naming the person who authorized it: a test path is exempt from governs:, and an autonomous grant does not cover that", { action: "test-paths set" });
    }
    return String(given).trim();
  })();
  const adds = [...new Set(many(context.flags, "add").map((value) => String(value).trim()))];
  const removes = [...new Set(many(context.flags, "remove").map((value) => String(value).trim()))];
  if (!adds.length && !removes.length) fail("missing_argument", "--add PATTERN or --remove PATTERN is required at least once", { flag: "add" });
  const empty = [...adds, ...removes].find((value) => !value);
  if (empty !== undefined) fail("invalid_value", "a test-path pattern may not be empty", { flag: "add" });
  const both = adds.find((value) => removes.includes(value));
  if (both) fail("invalid_value", `${both} is given to both --add and --remove; supply one`, { pattern: both });
  const builtin = [...adds, ...removes].find((value) => BUILTIN_TEST_PATTERNS.includes(value));
  if (builtin) fail("invalid_value", `${builtin} is a built-in test pattern; only the repository's own additions can be added or removed`, { pattern: builtin });
  const current = readTestPaths(context.workspace);
  if (current.error) fail("test_paths_invalid", current.error, { path: ".gdd/test-paths.json" });
  const unknown = removes.find((value) => !current.patterns.includes(value));
  if (unknown) fail("unknown_entry", `${unknown} is not one of the repository's test paths`, { pattern: unknown });
  const added = adds.filter((value) => !current.patterns.includes(value));
  const patterns = [...current.patterns.filter((value) => !removes.includes(value)), ...added];
  const record = { schema_version: "1.0", patterns };
  const errors = validateAgainst(context.processRoot, TEST_PATHS_SCHEMA, record, "test-paths.json");
  if (errors.length) fail("schema_violation", "the resulting test paths would not conform to the schema", { errors });
  const changes = [...added.map((value) => `+test-path ${value}`), ...removes.map((value) => `-test-path ${value}`)];
  const eventsPath = paths.testPathsEvents(context.workspace);
  const loaded = existsSync(eventsPath) ? loadEvents(eventsPath) : { events: [], errors: [] };
  if (loaded.errors.length) fail("unreadable_state", "cannot read .gdd/test-paths.events.jsonl", { errors: loaded.errors });
  const event = {
    schema_version: "1.0", id: `EVT-${String(loaded.events.length + 1).padStart(6, "0")}`, type: "test_paths.set",
    timestamp: context.now, actor: context.actor, approved_by: approver, added, removed: removes,
  };
  if (context.dryRun) return { ok: true, command: "test-paths set", applied: false, dry_run: true, changes, test_paths: record, event };
  writeJsonAtomic(paths.testPaths(context.workspace), record);
  appendEventLine(eventsPath, event);
  return { ok: true, command: "test-paths set", applied: true, changes, test_paths: record, event };
});

// governs: none
const TEST_INPUTS_SCHEMA = "test-inputs.schema.json";

/**
 * `gdd test-inputs`: the folders a test runner writes its caches to, which a
 * goal test run leaves out of its input snapshot — the built-in patterns, the
 * repository's own additions from `.gdd/test-inputs.json`, and both together.
 * Writes nothing; an unreadable file refuses rather than reading as empty.
 */
// governs: B-d3225264
define("test-inputs", (context) => {
  const configured = readTestInputs(context.workspace);
  if (configured.error) fail("test_inputs_invalid", configured.error, { path: ".gdd/test-inputs.json" });
  return {
    ok: true, command: "test-inputs",
    source: existsSync(paths.testInputs(context.workspace)) ? "repository" : "built-in",
    builtin: [...BUILTIN_TEST_INPUT_EXCLUSIONS], repository: configured.patterns,
    effective: [...new Set([...BUILTIN_TEST_INPUT_EXCLUSIONS, ...configured.patterns])],
  };
});

/**
 * `gdd test-inputs set --add P… --remove P… --approved-by W`: adds or removes
 * the repository's own runner cache folders. Needs a person's approval because
 * a listed folder is a claim that its files do not affect test outcomes, and a
 * wrong claim lets a stale pass look current; an autonomous grant does not
 * cover it. A built-in pattern cannot be added or removed. Appends one
 * `test_inputs.set` event to `.gdd/test-inputs.events.jsonl`.
 */
/**
 * One writer at a time changes the list. A held lock is waited for, never taken over: two writers
 * that both judged an owner dead could each remove the other's new lock, so a lock whose owner
 * is gone is refused with the file to delete, as a goal's write lock is.
 */
// governs: B-86f329fa
function withTestInputsWrite(context, action) {
  if (context.dryRun) return action();
  const root = join(context.workspace, ".gdd");
  mkdirSync(root, { recursive: true });
  const path = join(root, ".test-inputs.lock");
  const deadline = Date.now() + 5000;
  let fd;
  while (fd === undefined) {
    try { fd = acquireSessionLock(path, { reclaim: false }); }
    catch (error) {
      if (error.code !== "session_busy") throw error;
      if (Date.now() < deadline) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); continue; }
      let owner = null;
      try { const read = readLockOwner(path, Infinity); owner = read.state === "owned" ? String(read.pid) : null; } catch { /* released while being read */ }
      let running = null;
      if (owner) {
        try { process.kill(Number(owner), 0); running = true; } catch (killed) { running = killed.code !== "ESRCH"; }
      }
      fail("test_inputs_busy", running === false
        ? `${path} belongs to process ${owner}, which is no longer running; delete it if no test-inputs command is running`
        : "another test-inputs writer holds the list; retry after it finishes", { path, owner_pid: owner, owner_running: running });
    }
  }
  try { return action(); }
  finally { try { closeSync(fd); } finally { rmSync(path); } }
}

// governs: B-86f329fa
define("test-inputs set", (context) => {
  const approver = approvalExcusedByDryRun(context) ? DRY_RUN_APPROVER : (() => {
    const given = one(context.flags, "approved-by");
    if (!given || given === true || !String(given).trim()) {
      fail("missing_approval", "changing the folders left out of a test run's input snapshot requires --approved-by naming the person who authorized it: a listed folder is a claim that its files do not affect test results, and an autonomous grant does not cover that", { flag: "approved-by" });
    }
    return String(given).trim();
  })();
  const adds = [...new Set(many(context.flags, "add").map((value) => String(value).trim()))];
  const removes = [...new Set(many(context.flags, "remove").map((value) => String(value).trim()))];
  if (!adds.length && !removes.length) fail("missing_argument", "--add PATTERN or --remove PATTERN is required at least once", { flag: "add" });
  if ([...adds, ...removes].some((value) => !value)) fail("invalid_value", "a test-input pattern may not be empty", { flag: "add" });
  const tooLong = [...adds, ...removes].find((value) => value.length > 300);
  if (tooLong) fail("invalid_value", "a test-input pattern may not exceed 300 characters", { flag: "add" });
  const heavy = adds.find((value) => tooManyWildcards(value));
  if (heavy) fail("invalid_value", `a test-input pattern may use at most ${MAX_TEST_INPUT_WILDCARDS} runs of *; ${heavy} would make every snapshot slow`, { flag: "add", pattern: heavy });
  const both = adds.find((value) => removes.includes(value));
  if (both) fail("invalid_value", `${both} is given to both --add and --remove; supply one`, { pattern: both });
  const builtin = [...adds, ...removes].find((value) => BUILTIN_TEST_INPUT_EXCLUSIONS.includes(value));
  if (builtin) fail("invalid_value", `${builtin} is a built-in pattern; only the repository's own additions can be added or removed`, { pattern: builtin });
  // The list is read, changed and written under one lock, so two approved changes at once both land.
  return withTestInputsWrite(context, () => {
    const current = readTestInputs(context.workspace);
    if (current.error) fail("test_inputs_invalid", current.error, { path: ".gdd/test-inputs.json" });
    const unknown = removes.find((value) => !current.patterns.includes(value));
    if (unknown) fail("unknown_entry", `${unknown} is not one of the repository's test-input patterns`, { pattern: unknown });
    const added = adds.filter((value) => !current.patterns.includes(value));
    const patterns = [...current.patterns.filter((value) => !removes.includes(value)), ...added];
    const record = { schema_version: "1.0", patterns };
    const errors = validateAgainst(context.processRoot, TEST_INPUTS_SCHEMA, record, "test-inputs.json");
    if (errors.length) fail("schema_violation", "the resulting test inputs would not conform to the schema", { errors });
    const changes = [...added.map((value) => `+test-input ${value}`), ...removes.map((value) => `-test-input ${value}`)];
    const eventsPath = paths.testInputsEvents(context.workspace);
    const loaded = existsSync(eventsPath) ? loadEvents(eventsPath) : { events: [], errors: [] };
    if (loaded.errors.length) fail("unreadable_state", "cannot read .gdd/test-inputs.events.jsonl", { errors: loaded.errors });
    const event = {
      schema_version: "1.0", id: `EVT-${String(loaded.events.length + 1).padStart(6, "0")}`, type: "test_inputs.set",
      timestamp: context.now, actor: context.actor, approved_by: approver, added, removed: removes,
    };
    if (context.dryRun) return { ok: true, command: "test-inputs set", applied: false, dry_run: true, changes, test_inputs: record, event };
    // The list and its approval history change together or not at all.
    const listPath = paths.testInputs(context.workspace);
    const before = existsSync(listPath) ? readFileSync(listPath) : null;
    writeJsonAtomic(listPath, record);
    try { appendEventLine(eventsPath, event); }
    catch (error) {
      if (before === null) rmSync(listPath, { force: true }); else writeFileSync(listPath, before);
      fail("write_failed", `the approval history could not be written, so the list is unchanged: ${error.message}`, { path: ".gdd/test-inputs.events.jsonl" });
    }
    return { ok: true, command: "test-inputs set", applied: true, changes, test_inputs: record, event };
  });
});

/**
 * `gdd test configure` records `.gdd/tests.json`, the commands the controller
 * will execute, so it needs a person's approval. `--remove` takes no value
 * here. It is a value flag on `envelope set` and `test-paths set`, so it
 * cannot be a global boolean, and this command reads it with `one()` the way
 * `release order` does: a value given to it is refused, and `--remove=false`
 * leaves the switch off. The pattern is named with `--pattern`. With no
 * pattern, command, results, or remove, it writes nothing and lists every
 * test file the anchor audit scans under the first matching entry, or as
 * unconfigured.
 */
// governs: B-87de8d7f, B-913da929
define("test configure", (context) => {
  const pattern = one(context.flags, "pattern");
  const command = one(context.flags, "command");
  const coarseCommand = one(context.flags, "coarse-command", null, true);
  const results = one(context.flags, "results");
  const preset = one(context.flags, "preset");
  const listFlags = { list_command: one(context.flags, "list-command"), list_format: one(context.flags, "list-format"), comment: one(context.flags, "comment") };
  const removeRaw = one(context.flags, "remove", null);
  const preVerifyName = one(context.flags, "pre-verify-name", null, true);
  const preVerifyCommand = one(context.flags, "pre-verify-command", null, true);
  const preVerifyTimeoutMs = one(context.flags, "pre-verify-timeout-ms", null, true);
  const removePreVerify = one(context.flags, "remove-pre-verify", null, true);
  if (pattern === true) fail("missing_argument", "--pattern needs a value", { flag: "pattern" });
  if (command === true) fail("missing_argument", "--command needs a value", { flag: "command" });
  if (coarseCommand === true) fail("missing_argument", "--coarse-command needs a value", { flag: "coarse-command" });
  if (results === true) fail("missing_argument", "--results needs a value", { flag: "results" });
  if (preset === true) fail("missing_argument", "--preset needs a value", { flag: "preset" });
  for (const [field, value] of Object.entries(listFlags)) {
    if (value === true) fail("missing_argument", `--${field.replace("_", "-")} needs a value`, { flag: field.replace("_", "-") });
  }
  if (preVerifyName === true) fail("missing_argument", "--pre-verify-name needs a value", { flag: "pre-verify-name" });
  if (preVerifyCommand === true) fail("missing_argument", "--pre-verify-command needs a value", { flag: "pre-verify-command" });
  if (preVerifyTimeoutMs === true) fail("missing_argument", "--pre-verify-timeout-ms needs a value", { flag: "pre-verify-timeout-ms" });
  if (removePreVerify === true) fail("missing_argument", "--remove-pre-verify needs a value", { flag: "remove-pre-verify" });
  if (preset !== null && !Object.hasOwn(TEST_PRESETS, preset)) {
    fail("invalid_value", `--preset must be one of ${Object.keys(TEST_PRESETS).join(", ")}`, { flag: "preset", value: String(preset) });
  }
  if (removeRaw !== null && removeRaw !== true && removeRaw !== "false") {
    fail("invalid_value", "--remove takes no value; name the pattern with --pattern", { flag: "remove", value: String(removeRaw) });
  }
  const removing = removeRaw === true;
  const listGiven = preset !== null || Object.values(listFlags).some(value => value !== null);
  const hasPatternFlags = pattern !== null || command !== null || coarseCommand !== null || results !== null || listGiven || removing;
  const hasPreVerifyFlags = preVerifyName !== null || preVerifyCommand !== null || preVerifyTimeoutMs !== null || removePreVerify !== null;
  const listing = !hasPatternFlags && !hasPreVerifyFlags;
  if (listing) {
    return { ok: true, command: "test configure", ...listTestConfiguration(context.workspace, context.processRoot) };
  }
  if (hasPreVerifyFlags && (hasPatternFlags || removeRaw !== null)) {
    fail("invalid_value", "cannot mix --pre-verify-* or --remove-pre-verify with test pattern configuration flags", { flag: "pre-verify-name" });
  }
  if (removePreVerify !== null && (preVerifyName !== null || preVerifyCommand !== null || preVerifyTimeoutMs !== null)) {
    fail("invalid_value", "--remove-pre-verify cannot be combined with --pre-verify-name, --pre-verify-command, or --pre-verify-timeout-ms", { flag: "remove-pre-verify" });
  }
  const approver = approvalExcusedByDryRun(context) ? DRY_RUN_APPROVER : (() => {
    const given = one(context.flags, "approved-by");
    if (!given || given === true || !String(given).trim()) {
      fail("missing_approval", "configuring a test command requires --approved-by naming the person who authorized it: the controller executes the command, and an autonomous grant does not cover that", { action: "test configure" });
    }
    return String(given).trim();
  })();
  if (hasPreVerifyFlags) {
    const written = removePreVerify !== null
      ? writePreVerifyConfig(context.workspace, context.processRoot, {
        name: String(removePreVerify),
        removing: true,
        dryRun: context.dryRun,
      })
      : (() => {
        if (preVerifyName === null) fail("missing_argument", "--pre-verify-name is required with --pre-verify-command", { flag: "pre-verify-name" });
        if (preVerifyCommand === null) fail("missing_argument", "--pre-verify-command is required with --pre-verify-name", { flag: "pre-verify-command" });
        const timeoutMs = preVerifyTimeoutMs !== null ? parsePreVerifyTimeout(preVerifyTimeoutMs) : null;
        return writePreVerifyConfig(context.workspace, context.processRoot, {
          name: String(preVerifyName),
          command: String(preVerifyCommand),
          timeoutMs,
          removing: false,
          dryRun: context.dryRun,
        });
      })();
    return {
      ok: true, command: "test configure", applied: !context.dryRun,
      ...(context.dryRun ? { dry_run: true } : {}),
      approved_by: approver,
      changes: written.changes,
      tests: written.record,
    };
  }
  if (removing && (command !== null || coarseCommand !== null || results !== null || listGiven)) {
    fail("invalid_value", "--remove drops a pattern; do not pass --command, --coarse-command, --results, --preset, --list-command, --list-format or --comment", { flag: "remove" });
  }
  if (pattern === null) fail("missing_argument", "--pattern is required", { flag: "pattern" });
  const patternText = String(pattern).trim();
  if (!patternText) fail("invalid_value", "a test pattern may not be empty", { flag: "pattern" });
  if (!removing && command === null && coarseCommand === null && !listGiven) fail("missing_argument", "--command, --coarse-command or --preset is required", { flag: "command" });
  // A preset fills every list field; an explicit flag overrides its one field.
  const presetFields = preset === null ? {} : TEST_PRESETS[preset];
  const commandText = command !== null ? String(command).trim() : presetFields.command ?? null;
  const coarseCommandText = coarseCommand === null ? null : String(coarseCommand).trim();
  if (!removing && command !== null && !commandText) fail("invalid_value", "a test command may not be empty", { flag: "command" });
  if (!removing && coarseCommand !== null && !coarseCommandText) fail("invalid_value", "a whole-suite command may not be empty", { flag: "coarse-command" });
  const resultsText = results !== null ? String(results).trim() : presetFields.results ?? null;
  const list = {};
  for (const [field, value] of Object.entries(listFlags)) {
    const text = value !== null ? String(value).trim() : presetFields[field] ?? null;
    if (value !== null && !text) fail("invalid_value", `--${field.replace("_", "-")} may not be empty`, { flag: field.replace("_", "-"), field });
    if (text !== null) list[field] = text;
  }
  const written = writeTestsConfig(context.workspace, context.processRoot, {
    pattern: patternText,
    command: commandText,
    coarseCommand: coarseCommandText,
    results: removing ? null : resultsText,
    list,
    removing,
    dryRun: context.dryRun,
  });
  return {
    ok: true, command: "test configure", applied: !context.dryRun,
    ...(context.dryRun ? { dry_run: true } : {}),
    approved_by: approver,
    changes: written.changes,
    tests: written.record,
  };
});

/**
 * File one defect per behavior a safely bound failed runtime leaf names.
 * `results_unreadable` files nothing: the stream matched no form, so a
 * behavior id in it is not a verdict. A behavior that already carries a
 * defect is named and left as it is. Any other refusal from report-defect
 * is named and not rethrown: one unknown id does not discard the run.
 */
// governs: B-fb64c266
function fileTestDefects(context, run) {
  const defects_filed = [];
  const defects_already_reported = [];
  const defects_unfiled = [];
  const unannotated_failures = [];
  const seen = new Set();
  const observations = run.record.groups.flatMap(group => group.invocations.flatMap(invocation =>
    invocation.instances.map(instance => ({ invocation, instance }))));
  for (const { invocation, instance } of observations) {
    if (instance.outcome !== "fail") continue;
    const source = instance.binding.source;
    const item = { path: source?.path ?? null, title: instance.title, verifies: source?.verifies ?? [] };
    if (instance.kind !== "test" || invocation.report_validity !== "valid" || invocation.completion !== "complete" || instance.binding.status !== "bound" || !item.verifies.length) {
      unannotated_failures.push({ path: item.path, title: item.title, result: instance.outcome, instance_id: instance.instance_id, binding: instance.binding.status });
      continue;
    }
    const report = `Failed in ${run.record.id} at ${run.record.commit}: ${instance.instance_id} ${item.path}:${source.line}:${source.column} — ${item.title}`;
    for (const id of item.verifies) {
      if (seen.has(id)) continue;
      seen.add(id);
      try {
        commands["behavior report-defect"]({
          ...context,
          actor: "gdd test all",
          dryRun: false,
          flags: new Map([["behavior", [id]], ["report", [report]]]),
        });
        defects_filed.push({ behavior_id: id, path: item.path, title: item.title });
      } catch (error) {
        if (!(error instanceof ControllerError)) throw error;
        if (error.code === "already_reported") {
          defects_already_reported.push({ behavior_id: id, reported_at: error.details.reported_at, path: item.path, title: item.title });
        } else {
          defects_unfiled.push({ behavior_id: id, code: error.code, path: item.path, title: item.title });
        }
      }
    }
  }
  return { defects_filed, defects_already_reported, defects_unfiled, unannotated_failures };
}

/**
 * Delete a goal's superseded run records from disk. `--goal G` names one goal, else every goal is
 * considered; `--include-tracked` also deletes records git tracks; `--dry-run` deletes nothing.
 */
// governs: B-88f2f5a5
define("test prune", (context) => {
  // A --goal with no value must not read as "every goal": this command deletes files.
  const given = one(context.flags, "goal", null);
  if (context.flags.has("goal") && (given === true || given === "" || given === null)) {
    fail("missing_argument", "--goal needs a goal id or a fragment of one; leave it out to prune every goal", { flag: "goal" });
  }
  const goals = given === null ? listGoals(context.workspace) : [resolveGoal(context, given)];
  const includeTracked = bool(context.flags, "include-tracked");
  const pruned = goals.map((goalId) => {
    lockGoalWrite(context, goalId);
    try { return pruneSupersededRuns(context.workspace, context.processRoot, goalId, { dryRun: context.dryRun, includeTracked }); }
    finally { unlockGoalWrite(goalId); }
  }).filter((item) => item.deleted.length || item.kept.length);
  return {
    ok: true, command: "test prune", dry_run: context.dryRun, applied: !context.dryRun, goals: pruned,
    freed_bytes: pruned.reduce((total, item) => total + item.deleted.reduce((sum, run) => sum + run.bytes, 0), 0),
  };
});

/**
 * Which goal's registry a whole-suite run updates, or why none. Named with
 * --goal, or else the goal that is both active and checked out; nothing else
 * is ever guessed at, and a standalone run stays exactly that.
 */
// governs: B-9c432645, B-286bcaf4
function testAllAssociation(context) {
  const given = one(context.flags, "goal", null);
  if (given === true || given === "") fail("missing_argument", "--goal needs a goal id or a fragment of one", { flag: "goal" });
  let goalId = given === null ? null : resolveGoal(context, given);
  const unassociated = (reason, extra = {}) => ({ goalId: null, reason, ...extra });
  if (goalId === null) {
    const contextPath = paths.context(context.workspace);
    goalId = existsSync(contextPath) ? readJson(contextPath).active_goal ?? null : null;
    if (!goalId) return unassociated("no_active_goal");
    if (!existsSync(paths.goal(context.workspace, goalId))) return unassociated("no_active_goal");
    if (readJson(paths.goal(context.workspace, goalId)).branch !== currentBranch(context.workspace)) return unassociated("branch_mismatch");
  }
  const goal = readJson(paths.goal(context.workspace, goalId));
  if (!REGISTRY_IN_FLIGHT.includes(goal.status)) return unassociated("goal_not_in_flight");
  if (goal.test_registry_required !== true) return unassociated("registry_missing");
  const loaded = loadEvents(paths.goalEvents(context.workspace, goalId));
  const read = readRegistry(context.workspace, context.processRoot, goalId, loaded.events);
  if (read.state === "missing") return unassociated("registry_missing");
  if (read.state === "unreadable" || loaded.errors.length) return unassociated("registry_unreadable", { detail: read.reason ?? "unreadable events" });
  const plan = suitePlan(context.workspace, context.processRoot, read.registry);
  const verifiesOf = (entry) => plan.sites.get(entry.entry_id)?.site?.verifies ?? entry.verifies;
  return { goalId, plan, verifiesOf, started: new Map(read.registry.entries.map((entry) => [entry.entry_id, entry.history.length])),
    before: runDigests(context.workspace, read.registry, verifiesOf) };
}

/** Score a person's whole-suite run onto the associated registry, in one transaction. */
// governs: B-9c432645, B-8d8eff85
function scoreAssociatedRun(context, association, run) {
  const { goalId, plan, verifiesOf, started, before } = association;
  const tx = new GoalTx(context, goalId);
  const read = readRegistry(context.workspace, context.processRoot, goalId, tx.events);
  if (read.state !== "available") {
    unlockGoalWrite(goalId);
    return { associated_goal: null, association_reason: read.state === "missing" ? "registry_missing" : "registry_unreadable" };
  }
  const ranFiles = new Set(run.record.groups.flatMap((group) => group.invocations).flatMap((invocation) => invocation.files));
  const currentPlan = suitePlan(context.workspace, context.processRoot, read.registry);
  const currentVerifiesOf = (entry) => currentPlan.sites.get(entry.entry_id)?.site?.verifies ?? entry.verifies;
  const covered = new Map();
  const unattributed = [];
  for (const entry of read.registry.entries) {
    const located = currentPlan.sites.get(entry.entry_id);
    if (located?.problem === "unattributed") { unattributed.push(entry.entry_id); continue; }
    const files = entry.identity.kind === "group" ? entry.identity.files : [entry.identity.file];
    if (files.every((file) => ranFiles.has(file))) covered.set(entry.entry_id, located?.site ?? { path: entry.identity.file, line: 0, column: 0, verifies: entry.verifies, problem: located?.problem });
  }
  tx.context = { ...context, intent: `${context.intent} run ${run.record.id}` };
  const summary = scoreRun(read.registry, { record: run.record, evidenceId: null, by: "human", now: context.now, covered, started,
    before, after: runDigests(context.workspace, read.registry, currentVerifiesOf) });
  const receipt = tx.stageRegistry(read.registry);
  tx.commit("registry.updated", { action: "test_all", changed: summary.moved.length, run_id: run.record.id, run_fingerprint: fingerprint(run.record), ...receipt });
  return { associated_goal: goalId, association_reason: null, registry: registryCounts(read.registry), ...summary, ...(unattributed.length ? { unattributed } : {}) };
}

/**
 * A selection flag's value. `--group` is a bare boolean elsewhere, so its pattern
 * may arrive as an operand and a bare occurrence is legal until matched to one:
 * this reads the flag directly and refuses an unmatched one itself.
 */
// governs: B-e7ec0f67
function registrySelectionFlags(context, operands) {
  const groups = context.flags.get("group") ?? [];
  const inline = groups.filter((value) => value !== true);
  const bare = groups.length - inline.length;
  if (bare !== operands.length) fail("invalid_value", "every --group needs a pattern, and test registry takes no other operand", { flag: "group", operands });
  return { tests: many(context.flags, "test"), listed: many(context.flags, "listed"), groups: [...inline, ...operands] };
}

/** The identities named on the command line, each resolved to one test or group. */
// governs: B-e7ec0f67
function resolveRegistrySelection(context, { tests, listed, groups }) {
  const { workspace, processRoot } = context;
  return [
    ...tests.map((value) => resolveTestFlag(workspace, processRoot, value)),
    ...listed.map((value) => resolveListedFlag(workspace, processRoot, value)),
    ...groups.map((value) => resolveGroupFlag(workspace, processRoot, value)),
  ];
}

/** A reason an agent owes when it says a recorded result no longer stands. */
// governs: B-e7ec0f67
function registryReason(context) {
  const reason = one(context.flags, "reason", null);
  if (reason === null || reason === true || String(reason).trim().length < REGISTRY_REASON_MIN) {
    fail("invalid_value", `--reason must say why in at least ${REGISTRY_REASON_MIN} characters`, { flag: "reason", minimum: REGISTRY_REASON_MIN });
  }
  return String(reason).trim();
}

/** A new entry per named identity, PENDING, carrying the digest of its test as it reads now. */
// governs: B-e7ec0f67, B-8d8eff85
function newRegistryEntries(context, resolved, { cause, by = "agent", source = "agent", detail = {} }) {
  const reader = inputsReader(context.workspace, []);
  return resolved.map(({ identity, verifies, registrationDigest = null }) => pendingEntry({ identity, verifies, testDigest: reader.testDigest(identity), registrationDigest, source, cause, by, now: context.now, detail }));
}

// governs: B-e7ec0f67, B-eb64b1d0
function targetBehaviorsForGreedyInit(context, tx) {
  const remedies = recordedRemedies(tx);
  const waivedIds = remedies.unaffected
    .map((value) => value.slice(0, value.indexOf("|")))
    .filter((id) => /^B-[0-9a-f]{8}$/.test(id));
  const changed = recordedGoalChangedSet(context, tx);
  const disposed = new Set([
    ...(tx.goal.constraints || []).map((item) => item.behavior_id).filter(Boolean),
    ...(tx.goal.retires || []),
    ...(tx.goal.resolves || []),
    ...behaviorsEstablishedBy(context, tx.goalId),
    ...behaviorsAmendedBy(context, tx.goalId),
  ]);
  let overlapIds = [];
  if (changed.length) {
    const live = narrowedOverlap(context, tx, changed, "worktree");
    overlapIds = live.behaviors
      .filter((behavior) => !disposed.has(behavior.id) && !live.unchangedAnchored(behavior))
      .map((behavior) => behavior.id);
  }
  return [...new Set([...waivedIds, ...overlapIds])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * The first fill. A goal that does not yet carry test_registry_required imports
 * what its newest admissible run can vouch for and sets the flag in the same
 * transaction, whichever testing rule it was started under; a
 * run that cannot say which tests passed imports nothing, and the agent's list
 * then starts PENDING. On modern registry goals with no manual flags,
 * defaults to greedy minimum-file set-cover over waived/undisposed overlapping
 * behaviors. Satisfied, accepted, cancelled and migrated goals keep
 * their records.
 */
// governs: B-e7ec0f67, B-2bb813f3, B-eb64b1d0
function registryInit(context, tx, operands) {
  const { workspace, processRoot, now } = context;
  const goalId = tx.goalId;
  const read = readRegistry(workspace, processRoot, goalId, tx.events);
  if (read.state === "available") fail("registry_exists", `${goalId} already has a test registry; use test registry add`, { goal_id: goalId });
  if (read.state === "unreadable") refuseUnreadable(goalId, read);
  const migrating = tx.goal.test_registry_required !== true;
  if (migrating ? !["active", "paused", "awaiting_human"].includes(tx.goal.status) : !REGISTRY_IN_FLIGHT.includes(tx.goal.status)) {
    fail("registry_not_applicable", `${goalId} is ${tx.goal.status} and keeps its existing test records`, { goal_id: goalId, status: tx.goal.status });
  }
  const named = registrySelectionFlags(context, operands);
  const empty = bool(context.flags, "empty");
  const anyNamed = named.tests.length + named.listed.length + named.groups.length > 0;
  if (empty && anyNamed) fail("invalid_value", "--empty says no test applies, so it cannot name tests", { flags: ["--empty", "--test", "--listed", "--group"] });
  const reason = empty ? registryReason(context) : null;
  const resolved = resolveRegistrySelection(context, named);
  const imported = migrating ? migratedEntries(context, tx) : { entries: [], run_id: null, state: null };

  if (!migrating && !empty && !anyNamed) {
    const targetBehaviors = targetBehaviorsForGreedyInit(context, tx);
    if (!targetBehaviors.length) {
      fail("missing_argument", "name the tests with --test, --listed or --group, or say none apply with --empty --reason", { flags: ["--test", "--listed", "--group", "--empty"] });
    }
    const { cover, registrationDigests } = computeGreedyWaiverCover(workspace, processRoot, targetBehaviors);
    if (!cover.selected_entries.length) {
      if (context.dryRun) {
        return {
          ok: true,
          command: "test registry init",
          goal_id: goalId,
          dry_run: true,
          applied: false,
          registry: { entries: 0, pass: 0, pending: 0, fail: 0, exit_only: 0, revision: 0, digest: null },
          ...cover,
        };
      }
      fail("missing_argument", `${goalId} has target behaviors (${cover.uncovered_behaviors.join(", ")}) with zero runnable test coverage in configured suites; add verifying tests or pass --empty --reason`, {
        goal_id: goalId,
        algorithm: cover.algorithm,
        target_behaviors: cover.target_behaviors,
        uncovered_behaviors: cover.uncovered_behaviors,
      });
    }
    const registry = emptyRegistry(goalId, now, { by: "agent", at: now, kind: "agent", reason: null, imported_run_id: null });
    const reader = inputsReader(workspace, []);
    for (const item of cover.selected_entries) {
      registry.entries.push(pendingEntry({
        identity: item.identity,
        verifies: item.verifies,
        testDigest: reader.testDigest(item.identity),
        registrationDigest: registrationDigests.get(item.entry_id) ?? null,
        source: "controller",
        cause: "selected",
        by: "controller",
        now,
        detail: {
          reason: "greedy minimum-file tested-waiver cover",
          behaviors: item.covered_behaviors,
          paths: [],
          attribution: null,
        },
      }));
    }
    const receipt = tx.stageRegistry(registry);
    const commitResult = tx.commit("registry.updated", {
      action: "init",
      kind: registry.initial_selection.kind,
      changed: registry.entries.length,
      ...receipt,
    });
    return {
      ...commitResult,
      registry: registryCounts(registry),
      ...cover,
    };
  }

  if (!empty && !anyNamed && !imported.entries.length) {
    fail("missing_argument", migrating
      ? `${goalId}'s record gives nothing to import (${imported.state}); name its tests with --test, --listed or --group, or say none apply with --empty --reason`
      : "name the tests with --test, --listed or --group, or say none apply with --empty --reason", { flags: ["--test", "--listed", "--group", "--empty"] });
  }
  const selectionKind = () => {
    if (empty) return { kind: "empty", reason: migrating ? `${reason} (earlier record: ${imported.state ?? "imported"})` : reason, imported_run_id: null };
    if (!migrating) return { kind: "agent", reason: null, imported_run_id: null };
    if (imported.entries.length) return { kind: "migrated", reason: null, imported_run_id: imported.run_id };
    return { kind: "migrated_pending", reason: `No usable earlier result: ${imported.state}`, imported_run_id: null };
  };
  const registry = emptyRegistry(goalId, now, { by: migrating ? "controller" : "agent", at: now, reason: null, imported_run_id: null, ...selectionKind() });
  registry.entries.push(...imported.entries);
  for (const entry of newRegistryEntries(context, resolved, { cause: "selected" })) {
    if (!registry.entries.some((item) => item.entry_id === entry.entry_id)) registry.entries.push(entry);
  }
  if (migrating) tx.goal.test_registry_required = true;
  const receipt = tx.stageRegistry(registry);
  return { ...tx.commit("registry.updated", { action: "init", kind: registry.initial_selection.kind, changed: registry.entries.length, ...receipt }), registry: registryCounts(registry) };
}

/** What the newest admissible run can vouch for, or the state of a record that vouches for nothing. */
// governs: B-2bb813f3
function migratedEntries(context, tx) {
  const evidence = newestGoalRunEvidence(tx);
  if (!evidence) return { entries: [], run_id: null, state: "no test run is recorded" };
  const record = authenticatedGoalRun(context, tx, evidence);
  if (!record) return { entries: [], run_id: null, state: `run ${evidence.attributes.run_id ?? "unnamed"} is missing, unreadable or cannot be authenticated` };
  if (record.inputs === null) return { entries: [], run_id: null, state: `run ${record.id}'s inputs changed while it ran, so it supplies no pass` };
  const entries = importedFromRun(context.workspace, record, evidence.id, evidence.attributes.verdict, context.now);
  return entries.length ? { entries, run_id: record.id, state: null } : { entries, run_id: null, state: `run ${record.id} cannot say which tests passed` };
}

/** Agent commands on an existing registry. Nothing here can set PASS. */
// governs: B-e7ec0f67, B-286bcaf4
function registryChange(context, tx, action, operands) {
  const read = readRegistry(context.workspace, context.processRoot, tx.goalId, tx.events);
  if (read.state === "missing") fail("registry_missing", `${tx.goalId} has no test registry yet; run gdd test registry init --goal ${tx.goalId}`, { goal_id: tx.goalId });
  if (read.state === "unreadable") refuseUnreadable(tx.goalId, read);
  const { registry } = read;
  let changed = 0;
  if (action === "add") {
    const named = registrySelectionFlags(context, operands);
    const resolved = resolveRegistrySelection(context, named);
    if (!resolved.length) fail("missing_argument", "name the tests with --test, --listed or --group", { flags: ["--test", "--listed", "--group"] });
    for (const entry of newRegistryEntries(context, resolved, { cause: "agent_added" })) { addEntry(registry, entry, context.now); changed += 1; }
  } else {
    if (operands.length) fail("invalid_value", `test registry ${action} takes no operand`, { operands });
    const reason = registryReason(context);
    const entries = [...many(context.flags, "entry").map((entryId) => activeEntry(registry, { entryId })), ...many(context.flags, "test").map((test) => activeEntry(registry, { test }))];
    if (!entries.length) fail("missing_argument", "name the entry with --entry or --test", { flags: ["--entry", "--test"] });
    for (const entry of new Set(entries)) {
      if (action === "pending") markAffected(entry, reason, context.now);
      else removeEntry(registry, entry, reason, context.now);
      changed += 1;
    }
  }
  const receipt = tx.stageRegistry(registry);
  return { ...tx.commit("registry.updated", { action, changed, ...receipt }), registry: registryCounts(registry) };
}

/** `test registry init|add|pending|remove|show`: the agent-maintained list of what a goal requires. */
// governs: B-e7ec0f67, B-286bcaf4
define("test registry", (context) => {
  const [action, ...operands] = context.operands;
  if (!["init", "add", "pending", "remove", "show"].includes(action)) fail("invalid_value", "test registry takes init, add, pending, remove or show", { given: action ?? null });
  const goalId = resolveGoalId(context);
  if (action === "show") {
    const loaded = loadEvents(paths.goalEvents(context.workspace, goalId));
    const read = readRegistry(context.workspace, context.processRoot, goalId, loaded.events);
    if (read.state === "unreadable") refuseUnreadable(goalId, read);
    if (read.state === "missing") return { ok: true, command: "test registry show", goal_id: goalId, state: "missing", path: null };
    const shown = registryShow(read.registry);
    const graph = readJson(paths.graph(context.workspace, goalId));
    const snapshotTx = { goalId, graph, events: loaded.events };
    const state = registryAuthState();
    let authenticated = 0;
    let missingFromCheckout = 0;
    let unreadable = 0;
    const missingRunIds = new Set();
    const active = shown.active.map((row, index) => {
      const entry = read.registry.entries[index];
      if (entry.status !== "PASS") return row;
      const auth = inspectRegistryRunAuth(context, snapshotTx, entry, state);
      if (auth.authenticated) authenticated += 1;
      else if (auth.status === "missing" && auth.missing_run_ids.length) {
        missingFromCheckout += 1;
        for (const id of auth.missing_run_ids) missingRunIds.add(id);
      } else {
        unreadable += 1;
      }
      const run_auth_status = auth.authenticated ? "authenticated"
        : auth.status === "missing" ? "missing_from_checkout" : "test_run_unreadable";
      return {
        ...row,
        run_authenticated: auth.authenticated,
        run_auth_status,
        ...(auth.missing_run_ids.length ? { missing_run_ids: auth.missing_run_ids } : {}),
      };
    });
    return {
      ok: true,
      command: "test registry show",
      goal_id: goalId,
      state: "available",
      path: `.gdd/goals/${goalId}/registry.json`,
      ...shown,
      active,
      run_authentication: {
        authenticated,
        missing_from_checkout: missingFromCheckout,
        unreadable,
        missing_run_ids: [...missingRunIds],
      },
    };
  }
  const tx = new GoalTx(context, goalId);
  const result = action === "init" ? registryInit(context, tx, operands) : registryChange(context, tx, action, operands);
  return { ...result, command: `test registry ${action}` };
});

/**
 * `gdd test all` runs every configured group, in configuration order, and
 * writes one run record. A file under no entry is reported and the other
 * groups still run. The command exits nonzero when a test does not pass;
 * `ok` stays true because the run was recorded. `--dry-run` expands the
 * commands and writes nothing, files nothing, and does not claim a verdict.
 */
// governs: B-fb64c266, B-4062f738, B-9c432645, B-b7618055, B-bc95f54c, B-c8117655
define("test all", (context) => {
  const prefixes = many(context.flags, "path");
  for (const prefix of prefixes) {
    if (!String(prefix).trim()) fail("invalid_value", "--path may not be empty", { flag: "path" });
  }
  const rerunFailed = bool(context.flags, "rerun-failed");
  if (rerunFailed && prefixes.length) {
    fail("invalid_value", "--rerun-failed cannot be combined with --path", { flag: "rerun-failed" });
  }
  testJobs();
  const previous = rerunFailed ? authenticatedTestAllParent(context.workspace, context.processRoot) : null;
  const association = context.dryRun ? null : testAllAssociation(context);
  const run = runAllTests(context.workspace, context.processRoot, {
    prefixes,
    now: context.now,
    dryRun: context.dryRun,
    narrowable: prefixes.length === 0,
    ...(previous ? { previous, rerunFailed: true } : {}),
    noWait: bool(context.flags, "no-wait"),
  });
  const filed = context.dryRun
    ? { defects_filed: [], defects_already_reported: [], defects_unfiled: [], unannotated_failures: [] }
    : fileTestDefects(context, run);
  return {
    ok: true,
    command: "test all",
    ...(context.dryRun ? { dry_run: true } : {}),
    id: run.record.id,
    path: context.dryRun ? null : run.relativePath,
    log: run.logPath,
    commit: run.record.commit,
    dirty: run.record.dirty,
    duration_ms: run.record.duration_ms,
    ...(run.record.queued_ms !== undefined ? { queued_ms: run.record.queued_ms } : {}),
    ...(run.record.reclaimed ? { reclaimed: run.record.reclaimed } : {}),
    groups: run.record.groups,
    ...(context.dryRun && previous ? { narrowed_preview: buildNarrowedPreview(run.record, previous.id) } : {}),
    schema_version: run.record.schema_version,
    static_annotation_coverage: run.record.static_annotation_coverage,
    unconfigured: run.record.unconfigured,
    ...(run.unstable_inputs ? { unstable_inputs: run.unstable_inputs } : {}),
    purged: run.purged,
    passed: context.dryRun ? null : run.passed,
    process_exit: context.dryRun || run.passed ? 0 : 1,
    ...filed,
    ...(association === null ? {} : association.goalId === null
      ? { associated_goal: null, association_reason: association.reason, ...(association.detail ? { association_detail: association.detail } : {}) }
      : scoreAssociatedRun(context, association, run)),
  };
});

/** A registry goal's run: every PENDING and FAIL entry, scored back in one transaction with its evidence. */
// governs: B-464107c4, B-8d8eff85, B-286bcaf4, B-c8117655
function runRegistryGoal(context, tx) {
  const { workspace, processRoot, now } = context;
  const goalId = tx.goalId;
  for (const flag of ["mode", "rerun-failed"]) {
    if (context.flags.has(flag)) fail("invalid_value", `--${flag} does not apply to a goal with a test registry: test run runs its PENDING and FAIL entries`, { flag });
  }
  testJobs();
  const read = readRegistry(workspace, processRoot, goalId, tx.events);
  if (read.state === "missing") fail("registry_missing", `${goalId} has no test registry yet; run gdd test registry init --goal ${goalId}`, { goal_id: goalId });
  if (read.state === "unreadable") refuseUnreadable(goalId, read);
  const started = new Map(read.registry.entries.map((entry) => [entry.entry_id, entry.history.length]));
  const recovered = registryRecovered(context, tx, read.registry);
  const testChanged = applyTestChanged(workspace, read.registry, now);
  const authState = registryAuthState();
  const unauthenticated = applyUnauthenticatedPasses(read.registry, (entry) => registryRunAuthenticated(context, tx, entry, authState), now);
  const changed = [...testChanged, ...unauthenticated, ...recovered];
  const plan = registrySelection(workspace, processRoot, read.registry);
  const executes = plan.selection.tests.length > 0;
  if (context.dryRun) {
    return { ok: true, command: "test run", goal_id: goalId, dry_run: true, applied: false, ...plan.selection, selected_entries: plan.wanted, covered_entries: [...plan.covered.keys()],
      registry: registryCounts(read.registry), passed: null };
  }
  if (context.explicitOperationId && replayCheck(context, tx.events).replayed) return tx.commit("evidence.recorded", {});
  if (!executes) {
    // Nothing to execute: no run is recorded, and a result already in hand is not repeated.
    const moved = [...changed, ...recordUnrunnable(plan.unrunnable, now)];
    const receipt = moved.length ? tx.stageRegistry(read.registry) : null;
    if (receipt) tx.commit("registry.updated", { action: "run", changed: moved.length, ...receipt });
    else unlockGoalWrite(goalId);
    const counts = registryCounts(read.registry);
    return { ok: true, command: "test run", goal_id: goalId, executed: false, registry: counts,
      not_reported: plan.unrunnable.map(({ entry, cause }) => ({ entry_id: entry.entry_id, cause })),
      passed: counts.pending === 0 && counts.fail === 0, process_exit: counts.pending === 0 && counts.fail === 0 ? 0 : 1 };
  }
  const verifiesOf = (entry) => plan.covered.get(entry.entry_id)?.verifies ?? entry.verifies;
  const before = runDigests(workspace, read.registry, verifiesOf);
  const run = runAllTests(workspace, processRoot, {
    selection: plan.selection, goal: goalId, now, ownedGoalLock: { ...getGoalWriteLock(goalId), goalId }, noWait: bool(context.flags, "no-wait"),
  });
  const current = readRegistry(workspace, processRoot, goalId, loadEvents(paths.goalEvents(workspace, goalId)).events);
  if (current.state !== "available") refuseUnreadable(goalId, current.state === "missing" ? { reason: "the file disappeared during the run" } : current);
  const after = runDigests(workspace, current.registry, verifiesOf);
  // Each executed run is a new observation, even when the command is repeated.
  tx.context = { ...context, intent: `${context.intent} run ${run.record.id}` };
  const subject = tx.node(goalId);
  const node = tx.addNode("evidence", "Registry test run", { status: "verified", attributes: {} });
  tx.addEdge(node.id, goalId, "verifies");
  // A test that changed or lost run auth before the run is PENDING in the stored registry too.
  const applied = registryMovesAfterRun(context, tx, current.registry, recovered, unauthenticated);
  const summary = scoreRun(current.registry, { record: run.record, evidenceId: node.id, by: "controller", now, covered: plan.covered,
    started: new Map([...started].map(([id, length]) => [id, length + (applied.get(id) ?? 0)])), before, after });
  recordUnrunnable(plan.unrunnable.map(({ entry, cause }) => ({ entry: current.registry.entries.find((item) => item.entry_id === entry.entry_id), cause })).filter(({ entry }) => entry), now);
  // A test the run could not reach is named beside the ones it reported nothing for.
  for (const { entry, cause } of plan.unrunnable) summary[cause === "run_ambiguous" ? "ambiguous" : "not_reported"].push({ entry_id: entry.entry_id, reason: cause });
  const selected = new Set(plan.wanted);
  const passedSelected = current.registry.entries.filter((entry) => selected.has(entry.entry_id) && entry.status === "PASS").length;
  const passed = passedSelected === selected.size;
  const receipt = tx.stageRegistry(current.registry);
  const counts = registryCounts(current.registry);
  node.title = "Registry test run " + (passed ? "pass" : "fail");
  node.attributes = {
    kind: "test_run", mode: "targeted", verdict: passed ? "pass" : "fail", subject_id: goalId,
    fingerprint: plan.selection.fingerprint, commit: run.record.commit, dirty: run.record.dirty,
    tests: selected.size, passed: passedSelected, failed: selected.size - passedSelected, untraced_skipped: [],
    duration_ms: run.record.duration_ms, run_id: run.record.id,
    selected_tests: run.record.selected_tests, total_tests: run.record.total_tests, total_from_run: run.record.total_from_run,
    ...registryPassedBehaviors(workspace, current.registry, summary),
    registry_revision: counts.revision, registry_digest: counts.digest, entries_pass: counts.pass, entries_pending: counts.pending, entries_fail: counts.fail, exit_only_entries: counts.exit_only,
    summary: `Controller ran ${selected.size} selected registry entries and scored ${summary.moved.length} from the run.`,
    references: [run.relativePath], admissible: true,
    subject_fingerprint: fingerprint(subject.attributes || {}),
  };
  tx.commit("evidence.recorded", { node_id: node.id, subject_id: goalId, kind: "test_run", verdict: node.attributes.verdict,
    run_fingerprint: fingerprint(run.record), evidence_fingerprint: fingerprint(node.attributes), ...receipt });
  return { ok: true, command: "test run", goal_id: goalId, executed: true, id: run.record.id, path: run.relativePath, log: run.logPath,
    commit: run.record.commit, dirty: run.record.dirty, duration_ms: run.record.duration_ms,
    ...(run.record.queued_ms !== undefined ? { queued_ms: run.record.queued_ms } : {}), ...(run.record.reclaimed ? { reclaimed: run.record.reclaimed } : {}),
    groups: run.record.groups, fingerprint: plan.selection.fingerprint, registry: counts, ...summary,
    ...(run.unstable_inputs ? { unstable_inputs: run.unstable_inputs } : {}), passed, process_exit: passed ? 0 : 1 };
}

/** Run a goal's selected registrations and record controller-observed coverage. */
// governs: B-b2f81460, B-e58b8f35, B-b7618055, B-64c869dd, B-48bb2bf9
// governs: B-a5f20cf6, B-23f6b36f, B-e5e42871, B-4062f738, B-464107c4, B-53ccee58, B-c8117655
define("test run", (context) => {
  const mode = one(context.flags, "mode", "targeted", true);
  oneOf(mode, ["targeted", "coarse"], "test run mode");
  if (context.flags.has("path")) fail("invalid_value", "goal test runs do not accept --path; coarse mode runs the whole configured suite");
  testJobs();
  const goalId = resolveGoalId(context);
  const tx = new GoalTx(context, goalId);
  if (tx.goal.test_registry_required === true) return runRegistryGoal(context, tx);
  const coarse = mode === "coarse";
  const rerunFailed = bool(context.flags, "rerun-failed");
  if (rerunFailed && !coarse) fail("invalid_value", "--rerun-failed requires --mode coarse; targeted follow-ups select failed and affected files automatically");
  const selection = coarse ? selectCoarseTests(context.workspace, context.processRoot, tx.goal) : selectTargetedTests(context.workspace, context.processRoot, tx.goal);
  const latest = tx.graph.nodes.filter(node => node.attributes?.kind === 'test_run' && node.attributes.subject_id === goalId)
    .sort((a, b) => b.id.localeCompare(a.id, 'en', { numeric: true }))[0];
  const previous = (latest?.attributes.verdict === 'fail' || rerunFailed) && (latest?.attributes.mode ?? 'targeted') === mode
    ? authenticatedGoalRun(context, tx, latest) : null;
  if (coarse && latest?.attributes.verdict === 'fail' && !previous) {
    const candidate = readTestRun(context.workspace, context.processRoot, latest.attributes.run_id).record;
    if (candidate && !Object.hasOwn(candidate, 'inputs') && candidate.groups.some(group => group.results === 'exit')) fail('test_legacy_recovery_unavailable', 'legacy run is not authenticated by its controller evidence and event');
  }
  if (context.dryRun) {
    // Both modes prepare the run without executing it, so a selection the run would refuse is refused here too.
    const preview = runAllTests(context.workspace, context.processRoot, coarse
      ? { now: context.now, dryRun: true, goal: goalId, coarse: true, previous, rerunFailed, ownedGoalLock: { ...getGoalWriteLock(goalId), goalId } }
      : { selection, goal: goalId, now: context.now, dryRun: true });
    return { ok: true, command: "test run", goal_id: goalId, mode, dry_run: true, ...selection, ...(coarse ? { groups: preview.record.groups } : {}), passed: null };
  }
  if (context.explicitOperationId && replayCheck(context, tx.events).replayed) return tx.commit("evidence.recorded", {});
  const options = {
    now: context.now, ownedGoalLock: { ...getGoalWriteLock(goalId), goalId }, previous, noWait: bool(context.flags, "no-wait"),
  };
  const run = coarse ? runAllTests(context.workspace, context.processRoot, { ...options, goal: goalId, coarse: true, rerunFailed })
    : runTargetedTests(context.workspace, context.processRoot, tx.goal, selection, options);
  const invocations = run.record.groups.flatMap(group => group.invocations);
  const retries = invocations.filter(invocation => invocation.rerun_of);
  const instability = retries.length ? ` Native retries retained parent failures visibly: ${retries.map(item => `${item.rerun_of.run_id} (${item.native_selected.length} failed or affected names)`).join(', ')}.${retries.some(item => item.legacy_recovery) ? ' Legacy Git summaries retain aggregate passes, without historical environment/input snapshots; retry passes do not prove absence of flakiness.' : ''}` : '';
  const reusedInvocations = invocations.filter(invocation => invocation.reused_from).length;
  // Each executed run is a new observation, even when the command is repeated.
  tx.context = { ...context, intent: `${context.intent} run ${run.record.id}` };
  const subject = tx.node(goalId);
  const attributes = {
    kind: "test_run", mode, verdict: run.passed ? "pass" : "fail", subject_id: goalId,
    fingerprint: selection.fingerprint, commit: run.record.commit, dirty: run.record.dirty,
    ...(!coarse ? { tests: run.tests.length, passed: run.tests.filter(item => item.result === "pass").length,
      failed: run.tests.filter(item => item.result !== "pass").length, untraced_skipped: selection.untraced_skipped } : {}),
    duration_ms: run.record.duration_ms, run_id: run.record.id,
    selected_tests: run.record.selected_tests, total_tests: run.record.total_tests, total_from_run: run.record.total_from_run,
    passed_behaviors: passedBehaviors(context.workspace, run, coarse),
    summary: coarse ? `Controller checked the configured suite with ${invocations.length - reusedInvocations} fresh and ${reusedInvocations} authenticated retained invocations; coarse scope does not establish targeted registration coverage.${instability}`
      : `Controller checked exact selected runtime coverage with ${invocations.length - reusedInvocations} fresh and ${reusedInvocations} authenticated retained invocations.`,
    ...(coarse ? { unconfigured: selection.unconfigured } : {}),
    references: [run.relativePath], admissible: true,
    subject_fingerprint: fingerprint(subject.attributes || {}),
  };
  const node = tx.addNode("evidence", (coarse ? "Coarse whole-suite test run " : "Targeted test run ") + attributes.verdict, { status: "verified", attributes });
  tx.addEdge(node.id, goalId, "verifies");
  tx.commit("evidence.recorded", { node_id: node.id, subject_id: goalId, kind: "test_run", verdict: attributes.verdict,
    run_fingerprint: fingerprint(run.record), evidence_fingerprint: fingerprint(attributes) });
  return { ok: true, command: "test run", goal_id: goalId, mode, id: run.record.id, path: run.relativePath,
    log: run.logPath, commit: run.record.commit, dirty: run.record.dirty, duration_ms: run.record.duration_ms,
    ...(run.record.queued_ms !== undefined ? { queued_ms: run.record.queued_ms } : {}), ...(run.record.reclaimed ? { reclaimed: run.record.reclaimed } : {}),
    groups: run.record.groups, fingerprint: selection.fingerprint, tests: run.tests, ...(coarse ? { unconfigured: selection.unconfigured } : {}),
    untraced_skipped: selection.untraced_skipped, ...(selection.whole_files ? { whole_files: selection.whole_files, unproved_skipped: selection.unproved_skipped } : {}),
    ...(run.unstable_inputs ? { unstable_inputs: run.unstable_inputs } : {}),
    passed: run.passed, process_exit: run.passed ? 0 : 1 };
});

// governs: B-62dcae92
define("quality", (context) => runQuality({
  workspace: context.workspace,
  range: optionalValue(context.flags, "range"),
}));
