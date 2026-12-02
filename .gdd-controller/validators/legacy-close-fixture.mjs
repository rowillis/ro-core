// Process designer: Rodney Willis
// governs: none
import "./fixture-temp.mjs";
// governs: none
import { execFileSync, spawnSync } from "node:child_process";
// governs: none
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
// governs: none
import { join } from "node:path";
// governs: none
import { fileURLToPath } from "node:url";

/**
 * Close now judges committed HEAD. Fixture closes write the product file and
 * then close in the same step, so commit those product paths first. `.gdd/`
 * stays dirty: the controller writes it, and it is not a changed path. A
 * directory that is not a fixture git repository is left alone.
 */
// governs: none
function commitFixtureProduct(workspace, message = "commit product paths before close") {
  if (!String(workspace).includes("gdd-test-run-")) return false;
  const inside = spawnSync("git", ["-C", workspace, "rev-parse", "--is-inside-work-tree"], { encoding: "utf8" });
  if (inside.status !== 0) return false;
  execFileSync("git", ["-C", workspace, "add", "-A", "--", ".", ":(exclude).gdd"]);
  const staged = spawnSync("git", ["-C", workspace, "diff", "--cached", "--quiet"], { encoding: "utf8" });
  if (staged.status === 0) return false;
  if (staged.status !== 1) throw new Error(staged.stderr || "git diff --cached failed");
  // -c supplies an author for this commit only. A hosted runner has no global
  // git identity, and this helper must not depend on the machine having one.
  execFileSync("git", [
    "-C", workspace,
    "-c", "user.name=Fixture",
    "-c", "user.email=fixture@example.invalid",
    "commit", "--quiet", "-m", message,
  ]);
  return true;
}

/**
 * Close derives its changed set from the goal's commits, and the product-path
 * commit above sweeps in whatever lies outside `.gdd/`. What a fixture writes
 * before its goal starts (the root shortcuts `init` installs, a reviewer
 * script) is setup, not the goal's change: commit it before `goal start`, so
 * the goal's range holds only what the goal itself changed.
 */
// governs: none
export function commitFixtureSetup(workspace) {
  return commitFixtureProduct(workspace, "commit fixture setup before the goal starts");
}

/**
 * A path beside the fixture workspace, not in it, for a script the fixture
 * runs (a reviewer that `certify configure` invokes). Close derives the goal's
 * changed set from the workspace's commits, and test tooling a fixture rewrites
 * mid-goal is not the goal's change. The directory sits in the same fixture run
 * directory, so it is reclaimed with it.
 */
// governs: none
export function fixtureToolPath(workspace, name) {
  const directory = `${workspace}-tools`;
  mkdirSync(directory, { recursive: true });
  return join(directory, name);
}

// governs: none
const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

/**
 * Close derives its changed set from the goal's commits, so a historical
 * fixture that commits a product file and closes with no --changed now has its
 * change judged: it records the behavior delta that change made. Captures
 * `statement` with --goal over `paths`. A path with no declaration to carry a
 * governs: anchor (a text file) gets a --file-grain reason; a path that has one
 * is anchored by the caller, which writes the returned id above it.
 */
// governs: none
export function captureFixtureDelta(workspace, goalId, statement, paths, { fileGrain = paths } = {}) {
  const args = [controller, "--workspace", workspace, "--actor", "tester", "behavior", "capture",
    "--statement", statement, "--goal", goalId];
  for (const path of paths) args.push("--applies-to", path);
  for (const path of fileGrain) args.push("--file-grain", `${path}|fixture text file with no declaration to anchor`);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, args, { encoding: "utf8", env });
  const parsed = run.stdout ? JSON.parse(run.stdout) : null;
  if (!parsed?.ok) throw new Error(`behavior capture failed: ${run.stdout || run.stderr}`);
  return parsed.behavior_id || parsed.behavior?.id;
}

/**
 * A goal in the form one in flight had before registries became the default,
 * for the tests of the targeted-run contract such a goal keeps until it migrates.
 */
// governs: none
export function targetedRunGoal(workspace, goalId) {
  const path = join(workspace, ".gdd/goals", goalId, "goal.json");
  const goal = JSON.parse(readFileSync(path, "utf8"));
  if (goal.test_registry_required !== true) return;
  delete goal.test_registry_required;
  goal.targeted_run_required = true;
  writeFileSync(path, `${JSON.stringify(goal, null, 2)}\n`);
}

/** Historical fixtures predate targeted runs and landing. Dedicated landing
 * tests use their own CLI harness and never synthesize a landing record.
 * The third argument is the close's parsed result (after the command), or a
 * boolean before it: false skips committing the product paths first, for
 * tests that need an uncommitted change at close. The fourth,
 * `{ headBound: true }`, keeps each manual certification's head stamp, for
 * tests of certification_head_mismatch itself. */
// governs: none
export function preTargetedCloseFixture(workspace, args, result = null, { headBound = false } = {}) {
  const commitPaths = result !== false;
  if (typeof result === "boolean") result = null;
  let command = args[0] === "goal" ? args.slice(0, 2).join(" ") : args[0];
  // Close refuses a certification whose head the product code has since left
  // (certification_head_mismatch), so the product paths a fixture wrote are
  // committed before a reviewer is run on it too, as a producer commits before review.
  if (!result && commitPaths && isCertifyRun(args)) {
    commitFixtureProduct(workspace);
    return;
  }
  // After a successful historical close, prepare landing before callers take snapshots.
  if (result) {
    if (!result.ok || command !== "goal close" || args.includes("--dry-run")) return;
    command = "next";
  }
  if (!["goal close", "goal accept", "next"].includes(command)) return;
  if (command === "goal close" && commitPaths) commitFixtureProduct(workspace);
  const index = args.indexOf("--goal");
  const contextPath = join(workspace, ".gdd/context.json");
  const given = index >= 0 ? args[index + 1] : existsSync(contextPath) ? JSON.parse(readFileSync(contextPath, "utf8")).active_goal : null;
  const directory = join(workspace, ".gdd/goals");
  if (!given || given.startsWith("--") || !existsSync(directory)) return;
  const matches = readdirSync(directory).filter(id => id === given || id.includes(given));
  if (matches.length !== 1) return;
  const path = join(directory, matches[0], "goal.json");
  if (!existsSync(path)) return;
  if (command === "goal close" && !headBound) unbindFixtureCertification(workspace, join(directory, matches[0], "graph.json"));
  const goal = JSON.parse(readFileSync(path, "utf8"));
  if (!prepareLegacyCloseState(goal, command === "goal close")) return;
  if (command !== "goal close") prepareLegacyLandingGit(workspace);
  writeFileSync(path, JSON.stringify(goal));
}

/**
 * Historical fixtures also predate head-bound certification: they record a
 * manual certification, then commit product code before closing. A manual
 * certification stamped with a commit other than the closing HEAD loses its
 * manual_head_commit, as a record written before the stamp existed, so close
 * records certification_head_unbound instead of refusing
 * certification_head_mismatch. A stamp equal to HEAD is kept.
 */
// governs: none
function unbindFixtureCertification(workspace, path) {
  if (!existsSync(path)) return;
  const head = spawnSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8" });
  if (head.status !== 0) return;
  const closing = head.stdout.trim();
  const graph = JSON.parse(readFileSync(path, "utf8"));
  let changed = false;
  for (const node of graph.nodes || []) {
    if (node.type !== "evidence" || node.attributes?.kind !== "certification" || node.attributes.manual !== true) continue;
    if (!Object.hasOwn(node.attributes, "manual_head_commit") || node.attributes.manual_head_commit === closing) continue;
    delete node.attributes.manual_head_commit;
    changed = true;
  }
  if (changed) writeFileSync(path, `${JSON.stringify(graph, null, 2)}\n`);
}

/** `certify run`, short of a dry run. */
// governs: none
function isCertifyRun(args) {
  return args[0] === "certify" && args[1] === "run" && !args.includes("--dry-run");
}

/** Historical synthetic landing still needs readable current artifact state. */
// governs: none
function prepareLegacyLandingGit(workspace) {
  const probe = spawnSync("git", ["-C", workspace, "rev-parse", "--git-dir"], { encoding: "utf8" });
  if (probe.status === 0) return;
  const initialized = spawnSync("git", ["-C", workspace, "init", "-q", "-b", "main"], { encoding: "utf8" });
  if (initialized.status !== 0) throw new Error(`Cannot prepare historical landing Git state: ${initialized.stderr}`);
}

// governs: none
function prepareLegacyCloseState(goal, closing) {
  if (closing) {
    if (!Object.hasOwn(goal, "targeted_run_required") && !Object.hasOwn(goal, "test_registry_required")) return false;
    delete goal.targeted_run_required;
    delete goal.test_registry_required;
  } else {
    if (Object.hasOwn(goal, "targeted_run_required") || Object.hasOwn(goal, "test_registry_required") || !["satisfied", "accepted"].includes(goal.status) || goal.landed_at) return false;
    goal.landed_at = goal.updated_at;
  }
  return true;
}
