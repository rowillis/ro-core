// Process designer: Rodney Willis
// Administration, maintenance, surfaces, packaging, installation, hooks, contract, and MCP server commands.
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { governingBehaviors, grainRows, landingCommands, landingWorktrees, listGoals, listIdeas, listReleases, unreadableBehaviors, validateLandingBranches } from "../lib/audit.mjs";
import { runBugReport } from "../lib/bug-report.mjs";
import { assembleBundle, assertWorkspaceStateContained, bundleLineEndingViolations, bundleVersion, ensureWorkspace, installFiles, installMergeBoundary, installShortcuts, repoKind, stampInstalledVersion } from "../lib/bundle.mjs";
import { citedGoalRunIds } from "../lib/close-gates.mjs";
import { BUNDLE_MANIFEST_PATH, CONTRACT_PATH, RELEASE_PATH, checkReleaseVersion, contentDigest, contractDigest, contractIsCurrent, generateContract, readCheckedContract, readRelease } from "../lib/contract.mjs";
import { existsSync, fail, lf, loadEvents, paths, posixRelative, readJson, readText, writeJsonAtomic, writeTextAtomic } from "../lib/core.mjs";
import { readTimestamp } from "../lib/cost.mjs";
import { beforeYouAccept, catalogChangedSince, controllerReferences, defectiveBehaviors, goalOutcomes, snapshotBeforeYouAccept } from "../lib/goal-snapshot.mjs";
import { renderHelpLinesForMcp } from "../lib/help.mjs";
import { INHERITED_GIT_VARIABLES, currentBranch, installHooks, mergeHeads, mergedGoalBranches, pushedGoalBranches } from "../lib/hooks.mjs";
import { storageConfig } from "../lib/ideastore.mjs";
import { mcpTools, serveMcp } from "../lib/mcp.mjs";
import { controllerFileDigests } from "../lib/merge-guard.mjs";
import { seedModels } from "../lib/models.mjs";
import { gitProcessEnv, runGit } from "../lib/refstore.mjs";
import { renderGoal, renderIdea } from "../lib/render.mjs";
import { validateAgainst } from "../lib/schema.mjs";
import { shortcutDrift } from "../lib/shortcut.mjs";
import { currentHead } from "../lib/staleness.mjs";
import { checkStaticIntegrity } from "../lib/static-integrity.mjs";
import { docSurfaceDrift, docSurfacePaths, ejectAgent, executeRetiredSkillPrune, nestedSurfaces, planRetiredSkillPrune, readCommands, readRetiredSkills, refuseInstallInsideProcess, renderDocSurfaces, renderSurfaces, retiredSkillsFromBundle, shippedAgents, surfaceDrift, surfaceOrphans } from "../lib/surfaces.mjs";
import { registryForRender } from "../lib/test-registry.mjs";
import { applyDetectedTestConfiguration, readTestRun, sharedTestRunPath, shellQuote } from "../lib/testruns.mjs";
import { FINDING_CLOSED, WORK_SETTLED } from "../lib/transitions.mjs";
import { readZip, writeZip } from "../lib/zip.mjs";
import { bool, closeCheck, commandNames, define, lockGoalWrite, one, optionalValue, requirePathFlag, required } from "./_runtime.mjs";

/** Read-only Git inspection; unexpected exits never become a cleanup claim. */
// governs: B-f5cabed5
function cleanupGit(context, ...args) {
  const result = runGit(context.workspace, args, { trim: false });
  if (!result.ok) fail('git_state_unreadable', 'cannot inspect repository cleanup state', { args, stderr: result.stderr });
  return result.stdout;
}

/** Ownership is an exact recorded branch, never a guessed identifier fragment. */
// governs: B-f5cabed5
function cleanupOwners(context) {
  const owners = new Map();
  const releases = listReleases(context.workspace).map(id => readJson(paths.release(context.workspace, id)));
  const releaseEvents = new Map(releases.map(release => [release.id, []]));
  // governs: B-f5cabed5
  const add = (record, branch, integration, events) => {
    if (!branch) return;
    if (owners.has(branch)) fail('cleanup_owner_ambiguous', 'multiple records own one branch', { branch });
    owners.set(branch, { id: record.id, status: record.status, integration, events: [record.created_at, ...events] });
  };
  for (const id of listGoals(context.workspace)) {
    const goal = readJson(paths.goal(context.workspace, id));
    const { events, errors } = loadEvents(paths.goalEvents(context.workspace, id));
    if (errors.length) fail('cleanup_history_unreadable', 'cannot assess owner activity', { goal_id: id, errors });
    add(goal, goal.branch, goal.integration_branch || 'main', events.map(event => event.timestamp));
    for (const event of events) {
      const times = releaseEvents.get(event.payload?.release_id);
      if (times) times.push(event.timestamp);
    }
  }
  for (const release of releases) add(release, release.branch || `release/${release.id.toLowerCase()}`, 'main', releaseEvents.get(release.id));
  return owners;
}

// governs: B-f5cabed5
function cleanupArtifact(context, owners, branch, commit) {
  const owner = owners.get(branch);
  const integration = owner?.integration || 'main';
  const exists = spawnSync('git', ['-C', context.workspace, 'show-ref', '--verify', '--quiet', `refs/heads/${integration}`], { encoding: 'utf8', env: gitProcessEnv() });
  if (![0, 1].includes(exists.status)) fail('git_state_unreadable', 'cannot inspect integration branch');
  let merged = null;
  if (exists.status === 0) {
    const result = spawnSync('git', ['-C', context.workspace, 'merge-base', '--is-ancestor', commit, `refs/heads/${integration}`], { encoding: 'utf8', env: gitProcessEnv() });
    if (![0, 1].includes(result.status)) fail('git_state_unreadable', 'cannot inspect commit ancestry');
    merged = result.status === 0;
  }
  const newest = Number(cleanupGit(context, 'log', '-1', '--format=%ct', commit).trim()) * 1000;
  const cutoff = Date.parse(context.now) - 14 * 24 * 60 * 60 * 1000;
  const activity = owner?.events.map(readTimestamp) || [];
  const stale = !owner || ['cancelled', 'migrated'].includes(owner.status)
    || newest < cutoff && activity.length > 0 && activity.every(time => time !== null && time < cutoff);
  return { owner: owner?.id || null, status: owner?.status || null, integration_branch: integration, merged, stale };
}

/** Collect local-only unshared cited RUN-*.json warnings for one worktree without modifying any files. */
// governs: B-f5cabed5, B-2f5b07fa
function cleanupUnsharedRunWarnings(context, treePath, driverPath) {
  const warnings = [];
  const sameCheckout = (() => {
    try { return realpathSync(treePath) === realpathSync(driverPath); }
    catch { return treePath === driverPath; }
  })();
  if (sameCheckout) return warnings;
  const seen = new Set();
  for (const goalId of listGoals(treePath)) {
    let graph;
    let events;
    try {
      graph = readJson(paths.graph(treePath, goalId));
      const loaded = loadEvents(paths.goalEvents(treePath, goalId));
      if (loaded.errors.length) continue;
      events = loaded.events;
    } catch { continue; }
    for (const runId of citedGoalRunIds(context, { workspace: treePath, goalId, graph, events })) {
      const localPath = join(treePath, ".gdd", "test-runs", `${runId}.json`);
      const sharedPath = sharedTestRunPath(treePath, runId);
      if (!sharedPath || !existsSync(localPath) || existsSync(sharedPath)) continue;
      const observed = readTestRun(treePath, context.processRoot, runId);
      const dirty = observed.status === "available" ? observed.record.dirty : null;
      const driverRunsDir = paths.testRuns(driverPath);
      const destPath = dirty === false ? sharedPath : join(driverRunsDir, `${runId}.json`);
      if (destPath === localPath || existsSync(destPath)) continue;
      const key = `${treePath}\0${runId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const copyCommand = `mkdir -p ${shellQuote(dirname(destPath))} && cp ${shellQuote(localPath)} ${shellQuote(destPath)}`;
      warnings.push({
        code: "unshared_local_test_run",
        worktree: treePath,
        goal_id: goalId,
        run_id: runId,
        local_path: localPath,
        destination_path: destPath,
        dirty,
        copy_command: copyCommand,
        message: `Worktree ${treePath} holds local-only cited run ${runId} (${dirty === false ? "clean commit, unshared" : dirty === true ? "dirty-tree run, never shared" : "unreadable"}); copy before removing worktree: ${copyCommand}`,
      });
    }
  }
  return warnings;
}

// governs: B-f5cabed5
define("cleanup", (context) => {
  const refs = cleanupGit(context, 'for-each-ref', '--format=%(refname)%00%(objectname)', 'refs/heads/');
  const owners = cleanupOwners(context);
  const branches = refs.trimEnd().split('\n').filter(Boolean).map(line => {
    const [ref, commit] = line.split('\0');
    const branch = ref.slice('refs/heads/'.length);
    const row = { branch, commit, ...cleanupArtifact(context, owners, branch, commit), git: [] };
    if (row.owner && row.merged && branch !== row.integration_branch) {
      validateLandingBranches(branch, row.integration_branch);
      row.git = landingCommands(context.workspace, branch, row.integration_branch);
    }
    return row;
  });
  const listedTrees = landingWorktrees(context.workspace);
  const driverPath = listedTrees[0]?.path || context.workspace;
  const worktrees = listedTrees.map(tree => {
    const branch = tree.branch?.replace(/^refs\/heads\//, '') || null;
    const recorded = branches.find(row => row.branch === branch);
    const commit = recorded?.commit || cleanupGit(context, '-C', tree.path, 'rev-parse', '--verify', 'HEAD').trim();
    const treeWarnings = existsSync(join(tree.path, ".gdd")) ? cleanupUnsharedRunWarnings(context, tree.path, driverPath) : [];
    return { path: tree.path, branch, commit, ...cleanupArtifact(context, owners, branch, commit), git: recorded?.git || [], ...(treeWarnings.length ? { warnings: treeWarnings } : {}) };
  });
  const stashLog = cleanupGit(context, 'stash', 'list', '--format=%gd%x00%H%x00%gs');
  const stashes = stashLog.trimEnd().split('\n').filter(Boolean).map(line => {
    const [stash, commit, message] = line.split('\0');
    const branch = /^(?:On|WIP on) ([^:]+):/.exec(message)?.[1] || null;
    return { stash, commit, branch, ...cleanupArtifact(context, owners, branch, commit), git: [] };
  });
  const warnings = worktrees.flatMap(tree => tree.warnings || []);
  return { ok: true, command: 'cleanup', branches, worktrees, stashes, git: [...new Set(branches.flatMap(row => row.git))], warnings };
});

/** `gdd hooks install`: writes the pre-merge-commit, pre-commit and pre-push hooks. Run only on request. */
// governs: B-7e7fed73
define("hooks install", (context) => {
  const written = installHooks(context.workspace, join(context.processRoot, "gdd.mjs"));
  return { ok: true, command: "hooks install", applied: true, hooks: written };
});

/**
 * What an installed hook runs. `pre-merge-commit` checks each commit a merge
 * into main brings in, and `pre-commit` checks the same while a merge into
 * main is in progress (MERGE_HEAD), because `git commit` completing one runs
 * pre-commit, not pre-merge-commit; `pre-push` checks each goal branch a push
 * of main newly carries. Any refusal refuses the hook, with the first
 * refusal's JSON.
 */
// governs: B-b212459c, B-bdd10489
define("hooks run", (context) => {
  const hook = required(context.flags, "hook");
  for (const name of INHERITED_GIT_VARIABLES) delete process.env[name];
  let targets;
  if (hook === "pre-merge-commit" || hook === "pre-commit") {
    if (currentBranch(context.workspace) !== "main") return { ok: true, command: "hooks run", hook, checked: [], skipped: "not merging into main" };
    targets = mergeHeads(context.workspace).flatMap((sha) => {
      const names = mergedGoalBranches(context.workspace, sha);
      return names.length ? names.map((branch) => ({ sha, branch })) : [];
    });
  } else if (hook === "pre-push") {
    const remote = optionalValue(context.flags, "remote");
    targets = pushedGoalBranches(context.workspace, remote, readFileSync(0, "utf8"));
  } else {
    fail("invalid_value", "--hook is pre-merge-commit, pre-commit or pre-push", { flag: "--hook", given: hook });
  }
  const checked = targets.map((target) => closeCheck(context, { head: target.sha, branch: target.branch, source: "hook" }));
  return { ok: true, command: "hooks run", hook, checked };
});

/**
 * Client surfaces are generated, not hand-maintained. `--install-root` is where
 * the client files live; it defaults to the workspace, which is the repository
 * root in every normal install. It is never the process tree itself, which ships
 * in the distribution bundle.
 */
// governs: B-9a76b3c7
const installRootOf = (context) => refuseInstallInsideProcess(
  context.processRoot, resolve(requirePathFlag(context.flags, "install-root", context.workspace)),
);

// governs: B-5e20f106, B-f487245e, B-be873c7f, B-b04dbc21, B-3a00dac8
define("surfaces build", (context) => {
  const installRoot = installRootOf(context);
  const files = renderSurfaces(context.processRoot, installRoot);
  const docFiles = renderDocSurfaces(context.processRoot, installRoot);
  const activeCommands = readCommands(context.processRoot).map((command) => command.name).filter(Boolean);
  const activeAgents = shippedAgents(context.processRoot);
  const retiredNames = readRetiredSkills(context.processRoot, { activeCommands, activeAgents });
  const prunePlan = planRetiredSkillPrune(installRoot, retiredNames, "path_escape");
  const drift = surfaceDrift(context.processRoot, installRoot);
  const docChanged = Object.entries(docFiles)
    .filter(([path, content]) => {
      const full = resolve(installRoot, path);
      return !existsSync(full) || lf(readText(full)) !== content;
    })
    .map(([path]) => path);
  if (!context.dryRun) {
    for (const [path, content] of Object.entries(files)) writeTextAtomic(resolve(installRoot, path), content);
    for (const [path, content] of Object.entries(docFiles)) writeTextAtomic(resolve(installRoot, path), content);
  }
  const prune = executeRetiredSkillPrune(installRoot, prunePlan, { dryRun: context.dryRun });
  // In the process source the root ./gdd and gdd.cmd are copies of
  // .gdd-controller/shortcut/, kept equal here and held equal by surfaces check.
  const shortcut = repoKind(installRoot).kind === "process_source"
    ? { drift: shortcutDrift(context.processRoot, installRoot), ...installShortcuts(installRoot, context.processRoot, { dryRun: context.dryRun }) }
    : null;
  return {
    ok: true, command: "surfaces build", applied: !context.dryRun,
    rendered: Object.keys(files).length + Object.keys(docFiles).length,
    changed: [...drift.map((item) => item.path), ...docChanged, ...(shortcut?.drift ?? []).map((item) => item.path)],
    orphans: surfaceOrphans(context.processRoot, installRoot),
    pruned: prune.pruned,
    skipped_unmanaged: prune.skipped_unmanaged,
    ...(shortcut?.warnings.length ? { warnings: shortcut.warnings } : {}),
  };
});

/**
 * Hand the adopter their own copy of a shipped prompt. This is the only
 * supported way to change one: the rendered client files are overwritten by the
 * next `surfaces build`, and `.gdd-controller/` is replaced wholesale by the
 * next upgrade, with no error and no record that the edit existed.
 */
// governs: B-77df7704
define("agents eject", (context) => {
  const installRoot = installRootOf(context);
  const name = required(context.flags, "agent");
  const ejected = ejectAgent(context.processRoot, installRoot, name);
  if (!context.dryRun) writeTextAtomic(ejected.target, ejected.content);
  return {
    ok: true, command: "agents eject", agent: name, path: ejected.path,
    applied: !context.dryRun, ...(context.dryRun ? { dry_run: true } : {}),
    changes: [`+agent override ${ejected.path}`],
    ejected_from: ejected.stamp,
    next: `edit ${ejected.path}, then \`gdd surfaces build\` to render it`,
  };
});

// governs: none
define("agents list", (context) => ({
  ok: true, command: "agents list", agents: shippedAgents(context.processRoot),
}));

// governs: B-f487245e, B-2f2d2596, B-9a76b3c7, B-b04dbc21
define("surfaces check", (context) => {
  const installRoot = installRootOf(context);
  const drift = [
    ...surfaceDrift(context.processRoot, installRoot),
    ...docSurfaceDrift(context.processRoot, installRoot),
    // The root shortcut is checked only where it is a copy of this process
    // tree: in an adopter, install may have left a person's own gdd there.
    ...(repoKind(installRoot).kind === "process_source" ? shortcutDrift(context.processRoot, installRoot) : []),
  ];
  const orphans = surfaceOrphans(context.processRoot, installRoot);
  const nested = nestedSurfaces(context.processRoot, installRoot);
  return {
    ok: drift.length === 0 && orphans.length === 0 && nested.length === 0,
    command: "surfaces check",
    code: drift.length || orphans.length || nested.length ? "surfaces_stale" : undefined,
    rendered: Object.keys(renderSurfaces(context.processRoot, installRoot)).length + docSurfacePaths(context.processRoot, installRoot).length,
    drift, orphans, nested,
  };
});

/**
 * Rewrite every projection from the snapshots. The controller already does this
 * on each state change, so this command exists for the two cases it cannot
 * cover: state written before projections existed, and a file someone edited or
 * deleted. It reads canonical state and writes markdown; it changes no state,
 * appends no event, and is safe to run at any time.
 */
// governs: B-0abfa70f, B-501953cd, B-11c2cd37, B-67003c84, B-df3289b9, B-3723384b
// governs: B-419d989c
define("render", (context) => {
  const written = [];
  // Keyed by behavior_id + path rather than pushed straight into an array: the
  // same corrupt record or misnamed file is read once per goal whose scope
  // reaches it, and the response reports each broken file once, not once per
  // goal that happened to touch it.
  const unreadableByKey = new Map();
  for (const goalId of listGoals(context.workspace)) {
    written.push(posixRelative(context.workspace, paths.goalDocument(context.workspace, goalId)));
    if (context.dryRun) continue;
    lockGoalWrite(context, goalId);
    const goal = readJson(paths.goal(context.workspace, goalId));
    const graph = readJson(paths.graph(context.workspace, goalId));
    const unreadable = unreadableBehaviors(context.workspace, goal, graph);
    for (const row of unreadable) unreadableByKey.set(`${row.behavior_id}|${row.path}`, row);
    writeTextAtomic(
      paths.goalDocument(context.workspace, goalId),
      renderGoal(goal, graph, {
        reference: controllerReferences(context.workspace, { goal, graph }),
        defectiveBehaviors: defectiveBehaviors(context.workspace, goal),
        catalogChanged: catalogChangedSince(context.workspace, goal),
        governing: governingBehaviors(context.workspace, goal, graph),
        unreadable,
        grain: grainRows(context.workspace, goal),
        beforeYouAccept: goal.status === "satisfied" ? snapshotBeforeYouAccept(context.workspace, goal, graph, null) : null,
        outcomes: goalOutcomes(context.workspace, goal),
        tests: registryForRender(context.workspace, goalId),
      }),
    );
  }
  // A ref-backed idea's projection is written fresh inside the same commit as
  // every change to it (see ideastore.mjs); there is no working-tree copy to
  // go stale or be hand-edited, so there is nothing here for render to redo.
  if (storageConfig(context.workspace).mode !== "ref") {
    for (const ideaId of listIdeas(context.workspace)) {
      written.push(posixRelative(context.workspace, paths.ideaDocument(context.workspace, ideaId)));
      if (context.dryRun) continue;
      writeTextAtomic(paths.ideaDocument(context.workspace, ideaId), renderIdea(readJson(paths.idea(context.workspace, ideaId)), controllerReferences(context.workspace)));
    }
  }
  const unreadable = [...unreadableByKey.values()];
  return {
    ok: true, command: "render", applied: !context.dryRun, written,
    // Named the same way `status`, `next`, `behaviors`, and `bugs` already
    // name it: the goal.md note this same run just wrote is not the only
    // place a corrupt or misnamed record has to show up.
    ...(unreadable.length ? { unreadable_behaviors: unreadable } : {}),
  };
});

// governs: B-afe7a66c, B-28cc5a0d
define("init", (context) => {
  const changes = context.dryRun ? [] : ensureWorkspace(context.workspace, context.now);
  if (context.dryRun) {
    for (const root of [
      paths.goalsRoot(context.workspace), paths.ideasRoot(context.workspace),
      paths.releasesRoot(context.workspace), paths.plansRoot(context.workspace),
      paths.behaviorsRoot(context.workspace),
    ]) {
      if (!existsSync(root)) changes.push(`+dir ${root}`);
    }
    if (!existsSync(paths.context(context.workspace))) changes.push("+.gdd/context.json");
    if (!existsSync(paths.models(context.workspace))) changes.push("+.gdd/models.json");
  } else if (seedModels(context.workspace)) {
    changes.push("+.gdd/models.json");
  }
  // The root shortcut, under install's clash rule: a gdd or gdd.cmd that is
  // not GDD's own is left alone and reported, never overwritten.
  const shortcut = installShortcuts(context.workspace, context.processRoot, { dryRun: context.dryRun });
  for (const path of shortcut.written) changes.push(`+${path}`);
  return {
    ok: true, command: "init", applied: !context.dryRun, changes,
    ...(shortcut.skipped.length ? { skipped: shortcut.skipped, warnings: shortcut.warnings } : {}),
  };
});

/** Refuses `not_process_source` unless the workspace builds the process. */
// governs: B-38dc0d7d, B-c824e9b4
function requireProcessSource(workspace, message) {
  const kind = repoKind(workspace);
  if (kind.kind !== "process_source") {
    fail("not_process_source", message, { workspace, ...(kind.warning ? { warning: kind.warning } : {}) });
  }
}

/**
 * The commit a bundle is built from and whether the tree differed from it.
 * Both are null outside a git checkout rather than guessed.
 */
// governs: B-285de5c0
function sourceIdentity(workspace) {
  const commit = currentHead(workspace);
  if (!/^[0-9a-f]{40}$/.test(commit)) return { source_commit: null, source_dirty: null };
  const status = spawnSync("git", ["-C", workspace, "status", "--porcelain"], { encoding: "utf8", env: gitProcessEnv() });
  if (status.status !== 0) fail("git_command_failed", `git status failed in ${workspace}: ${String(status.stderr).trim()}`, { workspace });
  return { source_commit: commit, source_dirty: status.stdout.trim().length > 0 };
}

// governs: B-38dc0d7d
const BUNDLE_STATIC_EXCLUDED_DIRS = new Set(["node_modules", ".git", "test", "test-support", "fixtures", "client"]);

/**
 * Collect shipped production `.mjs` module buffers from an assembled bundle,
 * matching `checkStaticIntegrity`'s directory and test/fixture exclusions.
 */
// governs: B-38dc0d7d
function bundledRuntimeModules(files) {
  const includeFiles = [];
  for (const [file, source] of Object.entries(files)) {
    const normalized = String(file).replaceAll("\\", "/");
    const parts = normalized.split("/");
    const name = parts.at(-1) || "";
    if (!name.endsWith(".mjs")) continue;
    if (name.endsWith(".test.mjs") || name.endsWith("-fixture.mjs") || name.startsWith("fixture-")) continue;
    if (parts.slice(0, -1).some((part) => BUNDLE_STATIC_EXCLUDED_DIRS.has(part))) continue;
    includeFiles.push({ file: normalized, source });
  }
  return includeFiles;
}

/**
 * Write `dist/GDD.zip` from this process-source repository. The marker that
 * identifies a process source is never part of the archive; finding it in the
 * file list is a failed build, not a file to skip quietly. The checked-in
 * contract must match the code, bundled runtime `.mjs` modules must pass
 * static scope and relative export integrity before version checks or output
 * writes, the version must state at least the change since the last release,
 * and the bundle carries its identity in manifests/bundle.json. The release is
 * recorded in dist/release.json once the archive is written; a rebuild of
 * identical content leaves it as it was.
 */
// governs: B-38dc0d7d, B-d4825c54, B-285de5c0, B-0d0d972a, B-e5cfcea3
define("package", (context) => {
  requireProcessSource(context.workspace, "gdd package only runs in the repository that builds the process");
  const { processRoot } = context;
  const contract = generateContract(processRoot);
  if (!contractIsCurrent(readCheckedContract(processRoot), contract)) {
    fail("contract_stale", `${CONTRACT_PATH} does not match the controller source; run \`gdd contract --write\` and commit it`, {
      path: join(processRoot, CONTRACT_PATH),
    });
  }
  const release = readRelease(context.workspace);
  const version = optionalValue(context.flags, "version") ?? release.version;
  const source = sourceIdentity(context.workspace);
  const files = assembleBundle(processRoot);
  const integrity = checkStaticIntegrity([], { includeFiles: bundledRuntimeModules(files) });
  const eolErrors = bundleLineEndingViolations(files);
  const integrityErrors = [...integrity.errors, ...eolErrors];
  if (integrityErrors.length) {
    const first = integrityErrors[0];
    const location = first ? ` (${first.file}${first.line ? `:${first.line}` : ""}: ${first.message})` : "";
    fail("bundle_integrity_failed", `assembled bundle failed static integrity checks with ${integrityErrors.length} error(s)${location}`, {
      errors: integrityErrors,
    });
  }
  const digest = contentDigest(files);
  const { required_bump, diff } = checkReleaseVersion(release, contract, digest, version);
  const manifest = {
    schema_version: "1.0", name: "gdd", version, ...source,
    content_digest: { algorithm: "sha256", value: digest },
    contract_digest: contractDigest(contract),
    previous_version: release.version,
    contract_diff: { required_bump, ...diff },
    controller_files: controllerFileDigests(files),
  };
  const manifestErrors = validateAgainst(processRoot, "bundle-manifest.schema.json", manifest, "bundle.json");
  if (manifestErrors.length) fail("schema_violation", `the bundle manifest does not match its schema: ${manifestErrors.join("; ")}`, { errors: manifestErrors });
  const nextRelease = version === release.version ? release : {
    schema_version: "1.0", version, source_commit: source.source_commit, content_digest: digest, contract,
  };
  files[`.gdd-controller/${BUNDLE_MANIFEST_PATH}`] = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  const output = resolve(requirePathFlag(context.flags, "output", join(context.workspace, "dist/GDD.zip")));
  const names = Object.keys(files).sort();
  const payload = Object.values(files).reduce((sum, value) => sum + (Buffer.isBuffer(value) ? value.length : Buffer.byteLength(String(value))), 0);
  const bytes = context.dryRun ? payload : writeZip(output, files);
  if (!context.dryRun && nextRelease !== release) writeJsonAtomic(join(context.workspace, RELEASE_PATH), nextRelease);
  return {
    ok: true, command: "package", applied: !context.dryRun,
    output, bytes, files: names, file_count: names.length, identity: manifest,
  };
});

/**
 * Which GDD this is. An adopter reports the identity its installed bundle
 * shipped, or `identity: null` for a bundle packaged before identities
 * existed; the process source reports its working tree against the last
 * release. Writes nothing.
 */
// governs: B-4aa15f53
define("version", (context) => {
  const { processRoot, workspace } = context;
  if (repoKind(workspace).kind === "process_source") {
    const release = readRelease(workspace);
    const digest = contentDigest(assembleBundle(processRoot));
    return {
      ok: true, command: "version", kind: "process_source", source: "working",
      identity: {
        name: "gdd", version: release.version, ...sourceIdentity(workspace),
        content_digest: { algorithm: "sha256", value: digest },
        released: digest === release.content_digest,
        release_commit: release.source_commit,
      },
    };
  }
  const path = join(processRoot, BUNDLE_MANIFEST_PATH);
  if (!existsSync(path)) {
    return {
      ok: true, command: "version", kind: "adopter", source: "installed", identity: null,
      reason: `${posixRelative(workspace, path)} is absent: this bundle was packaged before bundles carried an identity`,
    };
  }
  const manifest = readJson(path);
  const errors = validateAgainst(processRoot, "bundle-manifest.schema.json", manifest, "bundle.json");
  if (errors.length) fail("schema_violation", `${posixRelative(workspace, path)} does not match its schema: ${errors.join("; ")}`, { path, errors });
  return { ok: true, command: "version", kind: "adopter", source: "installed", identity: manifest };
});

// governs: B-8c8b7197
function bugReportVersionString(processRoot, workspace) {
  try {
    if (repoKind(workspace).kind === "process_source") {
      const release = readRelease(workspace);
      const version = typeof release?.version === "string" ? release.version.trim() : "";
      let commit = "";
      try {
        const identity = sourceIdentity(workspace);
        if (typeof identity?.source_commit === "string") commit = identity.source_commit.trim().slice(0, 7);
      } catch {
        commit = typeof release?.source_commit === "string" ? release.source_commit.trim().slice(0, 7) : "";
      }
      if (version && commit) return `${version} (commit ${commit})`;
      if (version) return version;
      return "unknown";
    }
    const manifestPath = join(processRoot, BUNDLE_MANIFEST_PATH);
    if (!existsSync(manifestPath)) return "unknown";
    const manifest = readJson(manifestPath);
    const version = typeof manifest?.version === "string" ? manifest.version.trim() : "";
    const commit = typeof manifest?.source_commit === "string" ? manifest.source_commit.trim().slice(0, 7) : "";
    if (version && commit) return `${version} (commit ${commit})`;
    if (version) return version;
    return "unknown";
  } catch {
    return "unknown";
  }
}

// governs: B-8c8b7197
function bugReportStatusSummary(workspace) {
  try {
    const contextPath = paths.context(workspace);
    if (!existsSync(contextPath)) return "status: no active goal";
    const ctx = readJson(contextPath);
    const goalId = typeof ctx?.active_goal === "string" ? ctx.active_goal.trim() : "";
    if (!goalId) return "status: no active goal";
    const goalPath = paths.goal(workspace, goalId);
    const graphPath = paths.graph(workspace, goalId);
    if (!existsSync(goalPath) || !existsSync(graphPath)) return `status: active goal ${goalId} (records unavailable)`;
    const goal = readJson(goalPath);
    const graph = readJson(graphPath);
    const nodes = Object.values(graph?.nodes || {});
    const openWork = nodes.filter((n) => n.type === "work_item" && !WORK_SETTLED.includes(n.status)).length;
    const openFindings = nodes.filter((n) => n.type === "finding" && !FINDING_CLOSED.includes(n.status)).length;
    const pendingDecisions = nodes.filter((n) => n.type === "decision" && n.status === "pending").length;
    return [
      `active_goal: ${goalId}`,
      `status: ${goal.status || "unknown"}`,
      `title: ${goal.title || "(untitled)"}`,
      `open_work: ${openWork}`,
      `open_findings: ${openFindings}`,
      `pending_decisions: ${pendingDecisions}`,
    ].join("\n");
  } catch (error) {
    return `status: unavailable (${error?.code || error?.message || "read error"})`;
  }
}

// governs: B-8c8b7197
define("bug report", async (context) => {
  const { processRoot, workspace, flags, dryRun } = context;
  return await runBugReport({
    workspace,
    dryRun,
    stdinJson: bool(flags, "stdin-json"),
    includeStatus: bool(flags, "include-status"),
    title: optionalValue(flags, "title") ?? undefined,
    description: optionalValue(flags, "description") ?? undefined,
    repro: optionalValue(flags, "repro") ?? undefined,
    evidenceFile: optionalValue(flags, "evidence-file") ?? undefined,
    severity: optionalValue(flags, "severity") ?? undefined,
    reporter: optionalValue(flags, "reporter") ?? undefined,
    idempotencyKey: optionalValue(flags, "idempotency-key") ?? undefined,
    getVersion: () => bugReportVersionString(processRoot, workspace),
    getStatusSummary: () => bugReportStatusSummary(workspace),
  });
});

/**
 * The contract generated from this process tree, and whether the checked-in
 * copy matches it. `--write` regenerates the checked-in copy, in the process
 * source only: an adopter's copy arrives with the bundle.
 */
// governs: B-6d9a97d6
define("contract", (context) => {
  const { processRoot, workspace } = context;
  const contract = generateContract(processRoot);
  const current = contractIsCurrent(readCheckedContract(processRoot), contract);
  const path = posixRelative(workspace, join(processRoot, CONTRACT_PATH));
  if (bool(context.flags, "write")) {
    requireProcessSource(workspace, "gdd contract --write only runs in the repository that builds the process; an adopter's contract arrives with the bundle");
    const write = !current && !context.dryRun;
    if (write) writeJsonAtomic(join(processRoot, CONTRACT_PATH), contract);
    return { ok: true, command: "contract", applied: write, path, stale: !current && context.dryRun };
  }
  return { ok: true, command: "contract", path, stale: !current, contract };
});
/**
 * Copy the distribution into another repository. `--from` is a zip produced by
 * `package`; without it the live process tree is assembled the same way.
 * Existing CI, CODEOWNERS, dependabot, actionlint, adopter `.gdd` state, and
 * the process-source marker are left alone. When the target has no
 * `.gdd/tests.json`, a stack detected from a root marker is written there;
 * installing is the approval, and the actor is who it names.
 */
// governs: B-c824e9b4, B-ca9c9884, B-231035fe, B-aeafff2c, B-c8a1f609, B-3a00dac8
define("install", (context) => {
  const target = resolve(required(context.flags, "target"));
  if (repoKind(target).kind === "process_source") {
    fail("install_into_process_source", "refusing to install over the process-source repository", { target });
  }
  const from = one(context.flags, "from");
  let files;
  if (from && from !== true) {
    try {
      files = readZip(resolve(from));
    } catch (error) {
      fail("unreadable_archive", `cannot read ${from}: ${error.message}`, { from });
    }
    const manifestKeyLower = `.gdd-controller/${BUNDLE_MANIFEST_PATH}`.toLowerCase();
    const manifestKey = Object.keys(files).find((key) => key.replaceAll("\\", "/").toLowerCase() === manifestKeyLower);
    const rawManifest = manifestKey === undefined ? undefined : files[manifestKey];
    if (rawManifest !== undefined) {
      let manifest;
      try {
        manifest = JSON.parse(Buffer.isBuffer(rawManifest) ? rawManifest.toString("utf8") : String(rawManifest));
      } catch (error) {
        fail("unreadable_archive", `invalid bundle manifest in ${from}: ${error.message}`, { from, reason: "invalid_manifest" });
      }
      if (manifest?.content_digest !== undefined) {
        const alg = manifest.content_digest?.algorithm;
        const expected = manifest.content_digest?.value;
        const actual = contentDigest(files);
        if (alg !== "sha256" || typeof expected !== "string" || actual !== expected) {
          fail("unreadable_archive", `bundle content_digest mismatch in ${from}`, {
            from, reason: "content_digest_mismatch", expected: expected ?? null, actual,
          });
        }
      }
    }
  } else {
    requireProcessSource(context.workspace, "install from the live tree requires a process-source workspace; pass --from GDD.zip");
    files = assembleBundle(context.processRoot);
  }
  assertWorkspaceStateContained(target);
  const retiredNames = retiredSkillsFromBundle(files);
  const prunePlan = planRetiredSkillPrune(target, retiredNames, "unsafe_archive_path");
  const result = installFiles(target, files, { dryRun: context.dryRun });
  const mergeBoundary = installMergeBoundary(target, { dryRun: context.dryRun });
  const initialized = context.dryRun ? [] : ensureWorkspace(target, context.now);
  const stamp = stampInstalledVersion(target, bundleVersion(files), { dryRun: context.dryRun });
  const tests = applyDetectedTestConfiguration(target, context.processRoot, {
    dryRun: context.dryRun, approver: context.actor,
  });
  const prune = executeRetiredSkillPrune(target, prunePlan, { dryRun: context.dryRun });
  return {
    ok: true, command: "install", applied: !context.dryRun, target,
    written: result.written, skipped: result.skipped, initialized, tests,
    pruned: prune.pruned,
    skipped_unmanaged: prune.skipped_unmanaged,
    merge_boundary: { ...mergeBoundary, ...stamp },
    ...(result.warnings.length ? { warnings: result.warnings } : {}),
  };
});

/**
 * Serves until end of input. The protocol owns stdout, so the result says
 * so and main() prints nothing after the stream.
 */
// governs: B-42eaa03c
define("mcp", (context) => {
  const contract = generateContract(context.processRoot);
  const server = {
    entry: fileURLToPath(new URL("../gdd.mjs", import.meta.url)),
    workspace: context.workspace,
    processRoot: context.processRoot,
    version: `contract-${contract.schema_version}`,
    tools: mcpTools(commandNames(), contract, renderHelpLinesForMcp()),
  };
  const messages = serveMcp(server);
  return { ok: true, command: "mcp", messages, stdout_owned: true };
});
