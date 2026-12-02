// Process designer: Rodney Willis
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { nativeSelectionEntries, nativeVitestRetrySupported } from './native-vitest.mjs';

/** Each tuple receives its filter before browser or worker initialization. */
// governs: B-a5f20cf6
async function runNativeTuple(createVitest, options, tests) {
  const names = tests.filter(item => item.name !== undefined).map(item => item.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = tests[0].name === undefined ? undefined : new RegExp(`^(?:${names.join('|')})$`);
  process.env.GDD_NATIVE_VITEST_FULL_FILE = pattern ? '' : 'true';
  const ctx = await createVitest('test', { ...options, ...(pattern ? { testNamePattern: pattern } : {}) });
  try {
    await ctx.createCoverageProvider();
    await ctx.report('onInit', ctx);
    const specifications = (await ctx.globTestSpecifications()).filter(spec =>
      realpathSync(join(process.env.GDD_NATIVE_WORKSPACE, tests[0].file)) === realpathSync(spec.moduleId)
      && tests[0].project === spec.project.name);
    if (specifications.length !== 1 || !('testNamePattern' in specifications[0])) throw Error('unproved exact native specification');
    // Browser specification transport JSON-serializes RegExp as {}, which
    // overrides the correctly revived global filter. Node transport retains it.
    if (pattern && !specifications[0].project.isBrowserEnabled()) specifications[0].testNamePattern = pattern;
    const result = await ctx.runTestSpecifications(specifications);
    const allowed = pattern ? ['passed'] : ['passed', 'skipped'];
    if (result.unhandledErrors.length || result.testModules.some(module => !allowed.includes(module.state()))) process.exitCode = 1;
  } finally { await ctx.close(); }
}

/** Run specifications, with a separate literal name filter on each project/file tuple. */
// governs: B-a5f20cf6
async function retryNativeVitest(leaf, selected) {
  if (!nativeVitestRetrySupported(leaf.args)) throw Error('Unknown option in native retry profile');
  const { createVitest, parseCLI } = await import(pathToFileURL(join(dirname(leaf.cli), 'dist/node.js')).href);
  // Positional selectors and project unions are replaced by exact specifications.
  const { options } = parseCLI(['vitest', ...leaf.args]);
  delete options.project;
  if (options.exclude) { options.cliExclude = options.exclude; delete options.exclude; }
  Object.assign(options, { run: true, watch: false, cache: false, reporters: ['default', fileURLToPath(new URL('./native-vitest-reporter.mjs', import.meta.url))] });
  process.env.TEST = 'true';
  process.env.VITEST = 'true';
  process.env.NODE_ENV ??= 'test';
  const tuples = new Map();
  for (const item of selected) {
    const key = JSON.stringify([item.file, item.project]);
    if (!tuples.has(key)) tuples.set(key, []);
    tuples.get(key).push(item);
  }
  // Browser runners capture configuration during initialization. Create each
  // exact tuple with its literal filter already present, before any browser starts.
  for (const tests of tuples.values()) {
    await runNativeTuple(createVitest, options, tests);
  }
  process.exit(process.exitCode ?? 0);
}

// governs: B-a5f20cf6
const controlPath = process.env.GDD_NATIVE_VITEST_CONTROL;
// Only the exact planned Vitest entry process receives filters or reporters.
// governs: B-a5f20cf6
if (controlPath && process.argv[1]) {
  const control = JSON.parse(readFileSync(controlPath, 'utf8'));
  const leaf = control.plan.find(item => realpathSync(join(process.env.GDD_NATIVE_WORKSPACE, item.cwd)) === realpathSync(process.cwd())
    && item.cli === realpathSync(process.argv[1]) && JSON.stringify(item.args) === JSON.stringify(process.argv.slice(2)));
  if (leaf) {
    const selected = control.selected === null ? null : nativeSelectionEntries(control.parent, control.selected).filter(item => item.leaf === leaf.id);
    if (selected?.length === 0) process.exit(0);
    process.env.GDD_NATIVE_VITEST_LEAF = leaf.id;
    process.env.GDD_NATIVE_VITEST_REPORT = join(control.scratch, `${leaf.id}.json`);
    if (selected) await retryNativeVitest(leaf, selected);
    if (!leaf.args.includes('--cache=false')) process.argv.push('--cache=false');
    process.argv.push('--reporter=default', `--reporter=${fileURLToPath(new URL('./native-vitest-reporter.mjs', import.meta.url))}`);
  }
}
