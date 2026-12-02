// Process designer: Rodney Willis
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

/** Bounds on what an incomplete report keeps, so one broken run cannot bloat its record. */
// governs: B-b926a28c
const CAUSE_LIMITS = { causes: 50, messages: 3, characters: 500 };

/** A thrown value as bounded text; anything that is not an Error is kept as its string form. */
// governs: B-b926a28c
function causeMessage(error) {
  const text = error instanceof Error ? error.message : typeof error?.message === 'string' ? error.message : String(error);
  return text.slice(0, CAUSE_LIMITS.characters);
}

/** The first few messages of a list, with how many there were. */
// governs: B-b926a28c
function causeMessages(errors) {
  return { count: errors.length, messages: errors.slice(0, CAUSE_LIMITS.messages).map(causeMessage) };
}

// governs: B-a5f20cf6
function nativeTestObservation(module, test) {
  const states = { passed: 'pass', failed: 'fail', skipped: 'skip' };
  const outcome = test.options.mode === 'todo' ? 'todo' : states[test.result().state];
  // Vitest's CLI name filter uses spaces, unlike fullName's ' > '.
  const names = [test.name];
  for (let parent = test.parent; parent.type !== 'module'; parent = parent.parent) names.unshift(parent.name);
  return { file: module.moduleId, project: module.project.name, name: names.join(' '), isolated: module.project.config.isolate === true, outcome };
}

/**
 * A module's observations and, when it did not end cleanly, why: a state other
 * than passed, failed or skipped, its errors, or tests left without an outcome.
 */
// governs: B-a5f20cf6, B-b926a28c
function nativeModuleObservation(module) {
  const where = { file: module.moduleId, project: module.project.name };
  let state, errors, tests;
  try {
    state = module.state();
    errors = module.errors();
    tests = [...module.children.allTests()].map(test => nativeTestObservation(module, test));
  } catch (error) {
    return { complete: false, tests: [], causes: [{ kind: 'unrecognized', ...where, message: causeMessage(error) }] };
  }
  const causes = [];
  if (!['passed', 'failed', 'skipped'].includes(state)) causes.push({ kind: 'module_state', ...where, state: String(state) });
  if (!Array.isArray(errors)) causes.push({ kind: 'unrecognized', ...where, message: 'module errors are not a list' });
  else if (errors.length) causes.push({ kind: 'module_errors', ...where, ...causeMessages(errors) });
  const pending = tests.filter(test => !test.outcome);
  if (pending.length) causes.push({ kind: 'tests_without_outcome', ...where, count: pending.length, names: pending.slice(0, CAUSE_LIMITS.messages).map(test => test.name) });
  return { complete: !causes.length, tests: tests.filter(test => test.outcome), causes };
}

/** Why the run as a whole did not end cleanly: its end reason and unhandled errors. */
// governs: B-b926a28c
function nativeRunCauses(errors, reason) {
  const causes = [];
  if (!['passed', 'failed'].includes(reason)) causes.push({ kind: 'run_reason', reason: String(reason) });
  if (!Array.isArray(errors)) causes.push({ kind: 'unrecognized', message: 'run errors are not a list' });
  else if (errors.length) causes.push({ kind: 'run_errors', ...causeMessages(errors) });
  return causes;
}

/** Vitest 4's terminal callback includes project identity and unfinished/error states. */
// governs: B-a5f20cf6
export default class NativeVitestReporter {
  // governs: B-a5f20cf6, B-b926a28c
  onTestRunEnd(modules, errors, reason) {
    const observations = modules.map(nativeModuleObservation);
    const path = process.env.GDD_NATIVE_VITEST_REPORT;
    const leaf = process.env.GDD_NATIVE_VITEST_LEAF;
    // Fresh Vitest contexts load fresh reporter instances. Retain each tuple's
    // observations in the controller-owned scratch report without replacing it.
    const previous = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { leaf, complete: true, tests: [] };
    if (previous.leaf !== leaf || typeof previous.complete !== 'boolean' || !Array.isArray(previous.tests)) throw Error('invalid native reporter history');
    const found = [...nativeRunCauses(errors, reason), ...observations.flatMap(item => item.causes)];
    const incomplete = [...(Array.isArray(previous.incomplete) ? previous.incomplete : []), ...found];
    const complete = previous.complete && !found.length;
    const full_files = [...(previous.full_files ?? []), ...([undefined, 'true'].includes(process.env.GDD_NATIVE_VITEST_FULL_FILE)
      ? modules.map(module => ({ leaf, file: module.moduleId, project: module.project.name })) : [])];
    writeFileSync(path, JSON.stringify({ leaf, complete, tests: [...previous.tests, ...observations.flatMap(item => item.tests)],
      ...(full_files.length ? { full_files } : {}),
      ...(incomplete.length ? { incomplete: incomplete.slice(0, CAUSE_LIMITS.causes), ...((previous.incomplete_omitted ?? 0) + Math.max(0, incomplete.length - CAUSE_LIMITS.causes) ? { incomplete_omitted: (previous.incomplete_omitted ?? 0) + Math.max(0, incomplete.length - CAUSE_LIMITS.causes) } : {}) } : {}),
      ...(complete && reason === 'passed' && !modules.length && !previous.tests.length && !full_files.length
        && [undefined, 'true'].includes(process.env.GDD_NATIVE_VITEST_FULL_FILE) ? { empty: true } : {}) }));
  }
}
