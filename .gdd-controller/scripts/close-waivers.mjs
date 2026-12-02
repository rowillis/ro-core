#!/usr/bin/env node
// Process designer: Rodney Willis
//
// node .gdd-controller/scripts/close-waivers.mjs --goal G [--changed P]... [--assessed FILE]
//
// Runs `gdd goal close`. When close refuses `behavior_overlap_unaddressed`, it
// reads the goal's own diff (base_commit..HEAD) and the `// governs:` anchors in
// the changed files, waives each listed behavior with a reason that diff
// supports, and retries. A behavior anchored on a declaration the goal edited is
// never waived from the diff, nor is one close added through added_by
// (verified_by_changed_test, in_conflict_with) with no anchor in the changed
// files, where a path-only reason would be false: the helper exits 2 and lists it, and closes once
// --assessed supplies a written reason for each. Every other refusal is printed
// unchanged and exits 1; the helper never writes a deviation reason.
//
// Exit 0 closed, 1 refused, 2 stopped for a person's reason.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { anchorSpans, changedRanges, classify } from "../lib/waiver-classify.mjs";

// governs: none
const CONTROLLER = resolve(dirname(fileURLToPath(import.meta.url)), "..", "gdd.mjs");
// governs: none
const BEHAVIOR_ID =/^B-[0-9a-f]{8}$/;

// governs: none
function refuse(code, message, details = {}) {
  process.stdout.write(`${JSON.stringify({ ok: false, code, message, details }, null, 2)}\n`);
  process.exit(1);
}

/** Only --goal, repeatable --changed and --assessed; any other token refuses. */
// governs: none
function parseArguments(argv) {
  const parsed = { goal: null, changed: [], assessed: null };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const equals = token.indexOf("=");
    const flag = token.startsWith("--") && equals !== -1 ? token.slice(0, equals) : token;
    if (!["--goal", "--changed", "--assessed"].includes(flag)) {
      refuse("invalid_value", `close-waivers accepts only --goal, --changed and --assessed; got ${token}`, { given: token });
    }
    let value;
    if (flag !== token) value = token.slice(equals + 1);
    else {
      index += 1;
      value = argv[index];
    }
    if (typeof value !== "string" || !value.length) refuse("missing_argument", `${flag} needs a value`, { flag });
    if (flag === "--changed") parsed.changed.push(value);
    else if (parsed[flag.slice(2)] !== null) refuse("invalid_value", `${flag} was given more than once`, { flag });
    else parsed[flag.slice(2)] = value;
  }
  if (!parsed.goal) refuse("missing_argument", "--goal is required", { flag: "--goal" });
  return parsed;
}

/** `--assessed FILE`: a JSON object of B-xxxxxxxx to a non-empty string, else invalid_value. */
// governs: none
function readAssessed(file) {
  if (file === null) return new Map();
  let value;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    refuse("invalid_value", `--assessed ${file} is not readable JSON: ${error.message}`, { flag: "--assessed", given: file });
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    refuse("invalid_value", `--assessed ${file} must be a JSON object of behavior id to reason`, { flag: "--assessed", given: file });
  }
  const reasons = new Map();
  for (const [id, reason] of Object.entries(value)) {
    if (!BEHAVIOR_ID.test(id) || typeof reason !== "string" || !reason.trim()) {
      refuse("invalid_value", `--assessed ${file} entry ${id} must map a B-xxxxxxxx id to a non-empty string`, { flag: "--assessed", given: id });
    }
    reasons.set(id, reason.trim());
  }
  return reasons;
}

// governs: none
function git(workspace, args) {
  return execFileSync("git", args, { cwd: workspace, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
}

// governs: none
function runClose(workspace, parsed, unaffected) {
  const args = [CONTROLLER, "goal", "close", "--goal", parsed.goal, "--json"];
  for (const path of parsed.changed) args.push("--changed", path);
  for (const item of unaffected) args.push("--unaffected", item);
  const run = spawnSync(process.execPath, args, { cwd: workspace, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  let result = null;
  try {
    result = JSON.parse(run.stdout);
  } catch {
    result = null;
  }
  return { run, result };
}

/** Print what close printed and leave with its own exit code. */
// governs: none
function relay({ run }) {
  process.stdout.write(run.stdout);
  if (run.stderr) process.stderr.write(run.stderr);
  process.exit(run.status ?? 1);
}

// governs: B-53561a08
function main() {
  const parsed = parseArguments(process.argv.slice(2));
  const assessed = readAssessed(parsed.assessed);
  const workspace = git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();

  const first = runClose(workspace, parsed, []);
  const refusal = first.result;
  if (!refusal || refusal.ok !== false || refusal.code !== "behavior_overlap_unaddressed") relay(first);

  const goalId = refusal.details?.goal_id;
  const unaddressed = refusal.details?.unaddressed;
  const changed = refusal.details?.changed;
  if (typeof goalId !== "string" || !Array.isArray(unaddressed) || !Array.isArray(changed)) relay(first);
  const goalFile = join(workspace, ".gdd", "goals", goalId, "goal.json");
  const base = existsSync(goalFile) ? JSON.parse(readFileSync(goalFile, "utf8")).base_commit : null;
  if (typeof base !== "string") {
    refuse("invalid_value", `${goalFile} records no base_commit to read the goal's diff from`, { goal_id: goalId });
  }

  const head = git(workspace, ["rev-parse", "--short", "HEAD"]).trim();
  const anchored = new Map();
  const ranges = new Map();
  for (const path of changed) {
    anchored.set(path, anchorSpans(workspace, path));
    ranges.set(path, changedRanges(workspace, base, path));
  }

  const unaffected = [];
  const stops = [];
  for (const row of unaddressed) {
    const id = row.behavior_id;
    const found = classify(id, anchored, ranges);
    if (found.kind === "edited") {
      const reason = assessed.get(id);
      if (reason) unaffected.push(`${id}|${reason}`);
      else stops.push(`${id} at ${found.edited.path}:${found.edited.line}`);
    } else if (found.kind === "unedited") {
      unaffected.push(`${id}|This goal did not edit any declaration this rule is anchored at in ${found.files.join(", ")}; judged from the goal's diff up to ${head}, no test result was checked`);
    } else if (row.added_by) {
      const reason = assessed.get(id);
      if (reason) unaffected.push(`${id}|${reason}`);
      else stops.push(`${id} (${row.added_by}; no anchor in the changed files)`);
    } else {
      unaffected.push(`${id}|This rule has no anchor in the files this goal changed and applies to them by path only; judged from the goal's diff up to ${head}, no test result was checked`);
    }
  }

  if (stops.length) {
    process.stdout.write(`${goalId} not closed: each behavior below is anchored on a declaration this goal edited, or was added to the overlap by a changed test or a conflict, and needs a written reason (--assessed FILE):\n${stops.map((line) => `  ${line}`).join("\n")}\n`);
    process.exit(2);
  }
  relay(runClose(workspace, parsed, unaffected));
}

// governs: none
main();
