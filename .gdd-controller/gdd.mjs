#!/usr/bin/env node
// Process designer: Rodney Willis
// The GDD controller. Every change to canonical `.gdd` state goes through here.
// A language model chooses which command to run and supplies the content; it
// never writes state files. Preconditions, transitions, identifier allocation,
// fingerprints, schema conformance, and idempotency are decided by this code.
// governs: none
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureMergeDriver } from "./lib/bundle.mjs";
import { generateContract, readCheckedContract } from "./lib/contract.mjs";
import { ControllerError, MIN_NODE_VERSION, existsSync, fail, nodeVersionAtLeast } from "./lib/core.mjs";
import { controllerReferences } from "./lib/goal-snapshot.mjs";
import { helpModeFlags, renderHelpAll, renderHelpCommand, renderHelpGlobal, renderHelpGroup, renderHelpOverview, resolveHelpTopic } from "./lib/help.mjs";
import { runMergeDriver } from "./lib/merge-driver.mjs";
import { controllerLoaded, describeMergeDamage, identityVouchesForFiles, isInstalledController, mixedControllerFiles, unvouchedConflictMarkers, versionSkew } from "./lib/merge-guard.mjs";
import { literal, readableResult, references, responseRecords } from "./lib/presentation.mjs";
import { skippedPrunePrefixes } from "./lib/refstore.mjs";
import { attributesFrom, bool, commandNames, commands, makeContext, many, one, optionalValue, refuseSelfApproval, releaseAllGoalWriteLocks, requirePathFlag, required, withCarryWrite } from "./commands/_runtime.mjs";
import "./commands/usage.mjs";
import "./commands/sessions.mjs";
import "./commands/certify.mjs";
import "./commands/goals-close.mjs";
import "./commands/plans.mjs";
import "./commands/ideas.mjs";
import "./commands/releases.mjs";
import "./commands/work-findings-decisions.mjs";
import "./commands/behaviors.mjs";
import "./commands/outcomes.mjs";
import "./commands/reconcile.mjs";
import "./commands/tests.mjs";
import "./commands/models-run.mjs";
import "./commands/reads.mjs";
import "./commands/admin.mjs";
import "./commands/goals-graph.mjs";
import "./commands/goals-lifecycle.mjs";

// governs: none
const PROCESS_ROOT = resolve(dirname(fileURLToPath(import.meta.url)));

/* ------------------------------------------------------------ node floor */

/** Refuse `unsupported_node` before any command runs when Node is below the floor. */
// governs: B-3cda2741
function assertSupportedNode(version = process.versions.node) {
  if (nodeVersionAtLeast(version, MIN_NODE_VERSION)) return;
  fail(
    "unsupported_node",
    `gdd requires Node.js ${MIN_NODE_VERSION.join(".")} or newer; found ${version}.`,
    { found: version, floor: MIN_NODE_VERSION.join(".") },
  );
}

/* ------------------------------------------------------------ arguments */

/**
 * The exact, closed set of flags this codebase reads via bool() (gdd.mjs,
 * below: dry-run, history, json, manual, non-blocking, backfill,
 * resolves-defect, all, ci, stranded, behavior-evidence, outcomes, autonomous,
 * no-autonomous-repairs, write) or a bare
 * .has() presence check (clear-preserves, clear-retires, final-acceptance)
 * everywhere they're read. Compiled by reading every call site, not guessed.
 * A flag in this set never consumes the following space-separated token as
 * its value, wherever it sits in the command line, closing the case where a
 * bare boolean flag placed immediately before a positional argument
 * (including the command name itself) swallowed that argument instead of
 * leaving it for `positional`. This does not make the flag inert of a
 * value entirely: the inline `--flag=value` form is read before this set is
 * ever consulted (the ternary below), so `--dry-run=false` still reaches
 * bool()'s `one(flags, name) !== "false"` check and turns the flag off.
 */
// governs: B-5e8cc1fc, B-73d00976, B-3968c610, B-6beec482, B-c4746963, B-53f5909b, B-2a495ba6, B-2c90608e, B-dbffe079
const BOOLEAN_FLAGS = new Set([
  "acp-description", "all", "all-events", "anchors", "autonomous", "backfill", "behavior-evidence", "blocking", "ci", "clear-constraints", "clear-outcome-ids", "clear-outcomes", "clear-preserves", "clear-priority", "clear-retires", "envelope-clear", "clear-input-forms",
  "dry-run", "empty", "final-acceptance", "force", "full", "group", "history", "include-status", "include-tracked", "json", "launch-words", "manual",
  "no-autonomous-repairs", "no-wait", "non-blocking", "outcomes", "push", "record-deployment", "refresh-preservation", "rerun-failed", "resolves-defect", "restart-interval", "standing", "stdin-json", "stdout", "stranded", "sweep", "take-over", "text", "with-fast-gate", "write",
]);

// governs: B-5e8cc1fc
function parseArgs(argv) {
  const positional = [];
  const flags = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) { positional.push(token); continue; }
    const [name, inlineValue] = token.slice(2).split(/=(.*)/s);
    const next = argv[index + 1];
    const value = inlineValue !== undefined ? inlineValue
      : BOOLEAN_FLAGS.has(name) ? true
      // A flag token is "--name" or "--name=value", and a name never holds
      // whitespace, so a sentence that happens to open with "--" is this
      // flag's value, not another flag.
      : (next !== undefined && !/^--[^\s=]+(?:=|$)/.test(next)) ? (index += 1, next)
      : true;
    if (!flags.has(name)) flags.set(name, []);
    flags.get(name).push(value);
  }
  return { positional, flags };
}

/**
 * The flags main() refuses bare before any command runs, derived from this
 * file rather than listed: every name passed literally to many() or
 * attributesFrom(), less any name some command also reads as a single value
 * (one, required, bool, optionalValue, requirePathFlag), since a bare
 * `--goal` is a deliberate "no goal" to behavior amend. Those shared names
 * are still refused by many() itself wherever a command reads them as
 * repeatable; the chokepoint exists so a branch that never calls many() --
 * a callout that replaces the given values, a grant compared first -- cannot
 * let a bare occurrence through.
 */
// governs: B-587a518e
function dispatchRepeatableFlags() {
  const files = [join(PROCESS_ROOT, "gdd.mjs")];
  const commandsRoot = join(PROCESS_ROOT, "commands");
  if (existsSync(commandsRoot)) {
    for (const name of readdirSync(commandsRoot).filter((entry) => entry.endsWith(".mjs")).sort()) {
      files.push(join(commandsRoot, name));
    }
  }
  const source = files.map((file) => readFileSync(file, "utf8")).join("\n");
  const names = (pattern) => new Set([...source.matchAll(pattern)].map((match) => match[1]));
  const repeatable = names(/\b(?:many|attributesFrom)\(\s*[\w.]+,\s*"([^"]+)"/g);
  const single = names(/\b(?:one|required|bool|optionalValue|requirePathFlag)\(\s*[\w.]+,\s*"([^"]+)"/g);
  return new Set([...repeatable].filter((name) => !single.has(name)));
}
/** Refuses the first flag in dispatchRepeatableFlags() given with no value. */
// governs: B-587a518e
function refuseBareRepeatable(flags) {
  const repeatable = dispatchRepeatableFlags();
  for (const [name, values] of flags) {
    if (repeatable.has(name) && values.includes(true)) fail("missing_argument", `every --${name} needs a value`, { flag: name });
  }
}
/**
 * A flag the dispatched command does not read refuses by name, so a mistyped
 * `--aproved-by` never runs the command as though no approval were given, a
 * usage write never broadens scope, and an idea refine never reports
 * no_change for a flag it did not understand. The accepted set is the
 * contract's: global flags plus the command's own. The checked-in contract
 * answers first, because generating one reads every controller module; a
 * flag it does not list is judged again against a contract generated from the
 * running source, so a checked file older than the code never refuses a flag
 * the code reads. A retired or renamed command reads nothing and refuses only
 * to name its replacement, which tells the caller more than a refusal of the
 * flags the old command took, so it answers first.
 */
// governs: B-5eda26cb, B-fa2ad83d
function refuseUnreadFlags(name, flags) {
  const accepted = (contract) => contract?.commands?.[name]
    ? new Set([...Object.keys(contract.global_flags), ...Object.keys(contract.commands[name].flags)]) : null;
  const checked = accepted(readCheckedContract(PROCESS_ROOT));
  if (checked && [...flags.keys()].every((flag) => checked.has(flag))) return;
  const generated = generateContract(PROCESS_ROOT);
  const codes = generated.commands[name]?.refusal_codes ?? [];
  if (codes.length && codes.every((code) => code === "retired_command" || code === "renamed_command")) return;
  const allowed = accepted(generated);
  for (const flag of flags.keys()) {
    if (allowed.has(flag)) continue;
    const hint = name === "idea refine" && flag === "retire-constraint"
      ? "; to retire a constraint, pass --clear-constraints with a --constraint for each one to keep" : "";
    fail("unknown_flag", `${name} does not accept --${flag}${hint}`, { command: name, flag });
  }
}
/**
 * Help is answered before dispatch and has no contract entry of its own, so
 * it accepts the global flags (plus `--help` and `--all`, its own spellings)
 * and refuses any other flag by name rather than printing help as though it
 * were absent.
 */
// governs: B-5eda26cb, B-fa2ad83d
function refuseUnreadHelpFlags(argv) {
  const { flags } = parseArgs(argv);
  const globals = (readCheckedContract(PROCESS_ROOT) ?? generateContract(PROCESS_ROOT)).global_flags;
  for (const flag of flags.keys()) {
    if (flag === "help" || flag === "all" || Object.hasOwn(globals, flag)) continue;
    fail("unknown_flag", `help does not accept --${flag}`, { command: "help", flag });
  }
}


/* ---------------------------------------------------------------- entry */

/**
 * A request for help is `--help` or `-h` as a whole argument, wherever it
 * stands in argv; text that merely contains it is a value like any other.
 */
// governs: B-fa2ad83d
const isHelpRequest = (token) => token === "--help" || token === "-h";

/**
 * The contract used to render per-command flags and `gdd help global`:
 * reads the checked contract when present, else generates it from source.
 */
// governs: B-fa2ad83d
function helpContract() {
  return readCheckedContract(PROCESS_ROOT) ?? generateContract(PROCESS_ROOT);
}

/**
 * Resolve and render a CLI help request without reading workspace state or
 * running any command handler. Leading `help <unknown>` refuses
 * `unknown_help_topic` (exit 1); non-`help` `<unknown> --help` prints the
 * concise overview (exit 0).
 */
// governs: B-fa2ad83d, B-a13b5c99
function renderHelpRequest(argv, { leadingHelp }) {
  const stripped = argv.slice(leadingHelp ? 1 : 0).filter((token) => !isHelpRequest(token));
  const { positional, flags } = parseArgs(stripped);
  if (!positional.length) {
    if (leadingHelp && !argv.some(isHelpRequest)) refuseUnreadHelpFlags(argv);
    const mode = helpModeFlags(flags);
    if (mode.json) {
      return `${JSON.stringify({ ok: true, command: "help", commands: commandNames() }, null, 2)}\n`;
    }
    if (mode.all) return renderHelpAll(helpContract());
    return renderHelpOverview();
  }
  const resolved = resolveHelpTopic(positional, new Set(commandNames()));
  if (resolved.kind === "global") return renderHelpGlobal(helpContract());
  if (resolved.kind === "command") return renderHelpCommand(resolved.target, helpContract());
  if (resolved.kind === "group") return renderHelpGroup(resolved.target);
  if (leadingHelp) {
    const hint = resolved.suggestions.length ? ` Did you mean: ${resolved.suggestions.join(", ")}?` : "";
    fail(
      "unknown_help_topic",
      `unknown help topic: ${resolved.topic}.${hint} Valid groups: ${resolved.groups.join(", ")}. Run \`gdd help\` for an overview.`,
      { topic: resolved.topic, suggestions: resolved.suggestions, groups: resolved.groups },
    );
  }
  return renderHelpOverview();
}

/** Exit 1 when the command refused. Otherwise an integer `process_exit` on the result, or 0. */
// governs: B-62dcae92
function processExitCode(result) {
  if (result.ok === false) return 1;
  return Number.isInteger(result.process_exit) ? result.process_exit : 0;
}

// governs: B-3cda2741, B-77407c06, B-587a518e, B-c824e9b4, B-28cc5a0d, B-18e49cc7, B-f80ac8e0, B-6bf0f408
// governs: B-1d2d9ff1
// governs: B-165ab79a
// governs: B-42eaa03c
// governs: B-fa2ad83d
// governs: B-5d6fadee, B-631fc0a0
async function main() {
  assertSupportedNode();
  const argv = process.argv.slice(2);
  if (argv[0] === "merge-driver") {
    process.exitCode = runMergeDriver(argv.slice(1), PROCESS_ROOT);
    return;
  }
  if (!argv.length) {
    process.stdout.write(renderHelpOverview());
    return;
  }
  if (argv[0] === "help" || argv[0] === "--help" || argv[0] === "-h" || argv.some(isHelpRequest)) {
    process.stdout.write(renderHelpRequest(argv, { leadingHelp: argv[0] === "help" }));
    return;
  }
  const { positional, flags } = parseArgs(argv);
  refuseBareRepeatable(flags);
  const twoWord = positional.slice(0, 2).join(" ");
  const name = commands[twoWord] ? twoWord : commands[positional[0]] ? positional[0] : null;
  if (!name) {
    fail("unknown_command", `unknown command: ${positional.join(" ") || "(none)"}. Run \`gdd help\` for the command list.`);
  }
  refuseUnreadFlags(name, flags);
  const context = makeContext(name, flags);
  refuseSelfApproval(context);
  refuseMergeDamage(context);
  // A merge driver lives in a config file git never reads from the tree, so a
  // clone starts without it however the cloned .gitattributes reads. Every
  // command defines it again for its own checkout (B-5d6fadee).
  ensureMergeDriver(context.workspace);
  // The words after the command's own name, for a command that takes an
  // action word (`models provider add`).
  context.operands = positional.slice(name.split(" ").length);
  let result;
  try {
    const raw = await withCarryWrite(context, () => commands[name](context));
    result = withContextWarnings(withPruneSkipped(raw), context);
  }
  catch (error) { if (error instanceof ControllerError) error.presentation = context.completionPresentation; throw error; }
  finally { releaseAllGoalWriteLocks(); }
  // A command may set `render`: a human-readable string, printed instead of
  // the JSON object unless --json overrides it. `next` keeps JSON as its
  // default and prints the render only with --text.
  // A result may carry `warnings`: something the person must see although the
  // command succeeded (install leaving a root gdd that is not GDD's own). They
  // stay in the JSON and are also printed to stderr, which --json does not
  // silence, so neither a script reading stdout nor a person misses them.
  for (const warning of Array.isArray(result.warnings) ? result.warnings : []) {
    const owner = warning.idea_id || warning.goal_id || warning.behavior_id;
    const ref = references([{ item: { id: owner }, source: "command warning" }]);
    process.stderr.write(`warning: ${owner ? `${ref(owner)} — ` : ""}${literal(warning.message)}\n`);
  }
  if (result.stdout_owned) {
    // gdd mcp wrote its protocol stream to stdout; nothing may follow it.
  } else if (!bool(flags, "json") && (result.render || bool(flags, "text"))) {
    const ownerId = result.goal_id || result.idea_id || null;
    if (result.render) {
      process.stdout.write(result.render);
    } else process.stdout.write(readableResult(result, controllerReferences(context.workspace, { extraRecords: responseRecords(result) }), ownerId, context.completionPresentation?.subjects));
  } else {
    const { render, ...payload } = result;
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  }
  process.exitCode = processExitCode(result);
}

/**
 * Every command but `install` refuses when the controller installed in this
 * workspace holds files its identity does not record, or, for an identity that
 * records none, names another version than this checkout's install stamp or
 * holds a conflict marker, or leaves a conflict marker in any controller file:
 * a merge mixed two controllers. A whole controller on another version than the
 * stamp arrived by a pull or a branch switch and is not refused. `install` is
 * exempt because reinstalling is the fix.
 * A controller run against another workspace is not compared.
 */
// governs: B-0d0d972a
function refuseMergeDamage(context) {
  if (context.command === "install" || !isInstalledController(context.processRoot, context.workspace)) return;
  const skew = versionSkew(context.processRoot, context.workspace);
  const mixed = mixedControllerFiles(context.processRoot, context.workspace);
  if (!mixed && (!skew || identityVouchesForFiles(context.processRoot))
    && !unvouchedConflictMarkers(context.processRoot, context.workspace).length) return;
  const { message, details } = describeMergeDamage({ processRoot: context.processRoot, workspace: context.workspace, skew, mixed });
  fail("controller_merge_damaged", message, details);
}

/**
 * Something a command's shared lookups saw that the person must see although
 * the command went on (an unreadable idea left out of resolving --idea),
 * appended to the result's own warnings, so main() prints it with them.
 */
// governs: B-f80ac8e0
function withContextWarnings(result, context) {
  if (!context.warnings?.length) return result;
  return { ...result, warnings: [...(Array.isArray(result.warnings) ? result.warnings : []), ...context.warnings] };
}

/**
 * A command whose idea listing skipped its pruning fetch, because the remote
 * held no idea refs while this checkout held some, says so on its result.
 */
// governs: B-18e49cc7
function withPruneSkipped(result) {
  if (!skippedPrunePrefixes().includes("refs/gdd/ideas/")) return result;
  return { ...result, prune_skipped: "remote holds no idea refs" };
}

// governs: B-77407c06
// governs: B-1d2d9ff1
function refusalPresentation(error, argv) {
  const flags = parseArgs(argv).flags;
  const given = one(flags, "workspace");
  const workspace = resolve(typeof given === "string" ? given : ".");
  const result = { ok: false, code: error.code, message: error.message, details: error.details };
  if (bool(flags, "json") || !bool(flags, "text")) return `${JSON.stringify(result, null, 2)}\n`;
  const render = ref => {
    const owner = error.presentation?.goal_id || error.details?.goal_id || null;
    const identities = Object.entries(error.details || {}).filter(([key, value]) =>
      ["goal_id", "idea_id", "release_id", "node_id", "behavior_id", "outcome_id", "subject_id", "decision_id", "finding_id"].includes(key) && typeof value === "string");
    // A complete root identity in `given` is distinct from a lookup fragment.
    if (!identities.length && /^no_such_(?:goal|idea|release)$/.test(error.code) && /^(?:GOAL|IDEA|REL)-[A-Za-z0-9][A-Za-z0-9-]*$/.test(error.details?.given || "")) identities.push(["given", error.details.given]);
    if (owner && !identities.some(([key]) => key === "goal_id")) identities.push(["goal_id", owner]);
    return `${identities.map(([key, id]) => `${literal(key.replace(/_/g, " "))}: ${ref(id, owner)}\n`).join("")}${readableResult(result, ref, owner, error.presentation?.subjects)}`;
  };
  if (error.code === "unknown_help_topic" || (error.code === "unknown_flag" && error.details?.command === "help")) {
    return render(references([]));
  }
  try {
    const ref = controllerReferences(workspace);
    return `${render(ref)}${ref.unavailableIdeas ? `Descriptions unavailable: ${literal(ref.unavailableIdeas)}\n` : ""}`;
  } catch (unavailable) {
    // Broken descriptive records cannot replace the original refusal code or details.
    return `${render(references([]))}Descriptions unavailable: ${literal(unavailable.message)}\n`;
  }
}

// governs: B-77407c06, B-1d2d9ff1
function handleControllerRefusal(error) {
  if (!(error instanceof ControllerError)) return false;
  (error.stream === "stderr" ? process.stderr : process.stdout).write(refusalPresentation(error, process.argv.slice(2)));
  process.exitCode = 1;
  return true;
}

// A reader that closes stdout early (`| head`, quitting a pager) is ordinary
// shell use: the result was never going to be read, so gdd ends with the
// command's own exit code instead of crashing on the unhandled EPIPE.
// governs: B-6a8602f6
process.stdout.on("error", error => {
  if (error.code !== "EPIPE") throw error;
  process.exit(process.exitCode ?? 0);
});

// Every module has loaded: an error from here on is the command's own.
// governs: B-0d0d972a
controllerLoaded();

// governs: B-77407c06
try {
  await main();
} catch (error) {
  if (!handleControllerRefusal(error)) {
    process.stderr.write(`gdd: ${error.stack || error.message}\n`);
    process.exitCode = 2;
  }
}
