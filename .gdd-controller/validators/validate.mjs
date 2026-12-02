#!/usr/bin/env node
// Process designer: Rodney Willis
// Read-only validator CLI. All logic lives in ../lib/audit.mjs so that gdd.mjs
// enforces exactly the predicates this reports. This file never writes.
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, fingerprint, matchId, paths, readJson } from "../lib/core.mjs";
import {
  dashboardForGoal, ideaPortfolioItem, listGoals, listIdeas,
  processErrors, selectNextAction, staticIntegrityErrors, testFileGovernsErrors, validateBehaviors, validateGoal, validateIdea,
} from "../lib/audit.mjs";
import { validateSessions } from "../lib/sessions.mjs";

// governs: none
const PROCESS_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// governs: none
const INSTALL_ROOT = resolve(PROCESS_ROOT, "..");

// governs: none
function option(args, name, fallback = null) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

// governs: none
function print(value) {
  console.log(JSON.stringify(value, null, 2));
}

// governs: B-647ba0be, B-e50e5bee, B-4b7ca233, B-fc03ce58, B-c9227fd3
function main() {
  const args = process.argv.slice(2);
  const workspace = resolve(option(args, "--workspace", "."));
  const processRoot = resolve(option(args, "--process-root", PROCESS_ROOT));
  const installRoot = processRoot === PROCESS_ROOT ? INSTALL_ROOT : resolve(processRoot, "..");
  const processResult = { passed: true, errors: [] };
  if (existsSync(processRoot)) {
    processResult.errors = processErrors(processRoot, installRoot);
    processResult.passed = processResult.errors.length === 0;
  }

  const explicitGoal = option(args, "--goal");
  let goalIds = [];
  // A fragment names a goal here for the same reason it does in the controller.
  if (explicitGoal) goalIds = [matchId(listGoals(workspace), explicitGoal)];
  else if (args.includes("--all")) goalIds = listGoals(workspace);
  else if (existsSync(paths.context(workspace))) {
    const active = readJson(paths.context(workspace)).active_goal;
    if (active) goalIds = [active];
  }

  if (args.includes("--ideas")) {
    print({ ideas: listIdeas(workspace).map((id) => ideaPortfolioItem(workspace, id)) });
    return;
  }
  const explicitIdea = option(args, "--idea");
  if (explicitIdea) {
    const idea = validateIdea(processRoot, workspace, matchId(listIdeas(workspace), explicitIdea));
    const result = { passed: processResult.passed && idea.passed, process: processResult, ideas: [idea] };
    print(result);
    process.exitCode = result.passed ? 0 : 1;
    return;
  }

  const fingerprintSubject = option(args, "--fingerprint");
  if (fingerprintSubject) {
    if (goalIds.length !== 1) throw new Error("--fingerprint requires one --goal or active goal");
    const graph = readJson(paths.graph(workspace, goalIds[0]));
    const subject = (graph.nodes || []).find((node) => node.id === fingerprintSubject);
    if (!subject) throw new Error(`unknown subject ${fingerprintSubject}`);
    console.log(fingerprint(subject.attributes || {}));
    return;
  }
  if (args.includes("--dashboard")) {
    const ids = explicitGoal ? goalIds : listGoals(workspace);
    print({ goals: ids.map((id) => dashboardForGoal(workspace, id)) });
    return;
  }
  if (args.includes("--next")) {
    if (goalIds.length !== 1) throw new Error("--next requires one --goal or active goal");
    print(selectNextAction(processRoot, workspace, goalIds[0]));
    return;
  }
  if (!goalIds.length && !args.includes("--allow-empty")) {
    throw new Error("no goal selected; use --goal, --all, or --allow-empty");
  }
  const goals = goalIds.map((id) => validateGoal(processRoot, workspace, id, args.includes("--ci")));
  // The behavior catalog is checked on every run, not only when a goal is named:
  // a merge can corrupt a behavior with no goal involved at all.
  const behaviorErrors = validateBehaviors(processRoot, workspace);
  const behaviors = { passed: behaviorErrors.length === 0, errors: behaviorErrors };
  // CI also refuses a governs: comment anywhere in a tracked test file (plan §7).
  const testFileErrors = args.includes("--ci") ? testFileGovernsErrors(processRoot, workspace) : [];
  const testFiles = { passed: testFileErrors.length === 0, errors: testFileErrors };
  const staticIntegrityErrorList = args.includes("--ci") ? staticIntegrityErrors(processRoot, installRoot) : [];
  const staticIntegrity = { passed: staticIntegrityErrorList.length === 0, errors: staticIntegrityErrorList };
  const sessionErrors = validateSessions(processRoot, workspace);
  const sessions = { passed: sessionErrors.length === 0, errors: sessionErrors };
  const result = {
    passed: processResult.passed && behaviors.passed && testFiles.passed && staticIntegrity.passed && sessions.passed && goals.every((goal) => goal.passed),
    process: processResult, behaviors, test_files: testFiles, static_integrity: staticIntegrity, sessions, goals,
  };
  print(result);
  process.exitCode = result.passed ? 0 : 1;
}

// governs: none
try { main(); }
catch (error) { console.error(`gdd-validate: ${error.message}`); process.exitCode = 2; }
