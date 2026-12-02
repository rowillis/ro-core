// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import {
  narrowBehaviorOverlap,
  narrowedFromFields,
  narrowingBase,
  parseRawDiffTree,
} from "../lib/narrowing.mjs";

delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const testrunsUrl = pathToFileURL(fileURLToPath(new URL("../lib/testruns.mjs", import.meta.url))).href;
const FIXTURE_NONE = ["--input-form", "none|sibling merge fixture goal"];

function git(root, ...args) {
  return execFileSync(
    "git",
    ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args],
    { encoding: "utf8" },
  ).trim();
}

function write(root, relative, content) {
  const target = join(root, relative);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, content);
}

function commit(root, message) {
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", message);
  return git(root, "rev-parse", "HEAD");
}

function gdd(root, args) {
  if (args[0] === "goal" && (args[1] === "close" || args[1] === "accept")) preTargetedCloseFixture(root, args, false);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  const result = spawnSync(process.execPath, [controller, "--workspace", root, ...args], { encoding: "utf8", env });
  assert.ok(result.stdout, result.stderr);
  return JSON.parse(result.stdout);
}

function probeTargetedSelection(root, processRoot, goalId) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  const script = `import { readFileSync } from "node:fs"; import { join } from "node:path"; import { goalChangedPaths, selectTargetedTests } from ${JSON.stringify(testrunsUrl)}; const g = JSON.parse(readFileSync(join(${JSON.stringify(root)}, ".gdd/goals", ${JSON.stringify(goalId)}, "goal.json"), "utf8")); console.log(JSON.stringify({ changed: goalChangedPaths(${JSON.stringify(root)}, g), selection: selectTargetedTests(${JSON.stringify(root)}, ${JSON.stringify(processRoot)}, g), goal: g }));`;
  const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  return JSON.parse(res.stdout);
}

function captureAnchoredBehavior(root, statement, appliesTo) {
  const res = gdd(root, ["behavior", "capture", "--statement", statement, "--applies-to", appliesTo]);
  assert.equal(res.ok, true, JSON.stringify(res));
  return res.behavior_id;
}

function createSatisfiedSiblingBranch(root, branchName, baseCommit, defectRoot, { title, onChange, onRecord }) {
  git(root, "checkout", "--quiet", "-b", branchName, baseCommit);
  const started = gdd(root, [
    "goal", "start",
    "--title", title,
    "--outcome", `${title} ships cleanly in its branch`,
    "--success", `${title} verifies cleanly`,
    ...FIXTURE_NONE,
    "--from-defect", defectRoot,
  ]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  onChange();
  commit(root, `${branchName} source`);
  if (onRecord) onRecord(goalId);
  const resolvedRes = gdd(root, ["behavior", "amend", "--behavior", defectRoot, "--resolves-defect"]);
  assert.equal(resolvedRes.ok, true, JSON.stringify(resolvedRes));
  const testEvd = gdd(root, [
    "evidence", "record", "--goal", goalId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "sibling passed", "--reference", "test/sib",
  ]);
  assert.equal(testEvd.ok, true, JSON.stringify(testEvd));
  const certEvd = gdd(root, [
    "evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification",
    "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
    "--summary", "sibling certified for fixture",
  ]);
  assert.equal(certEvd.ok, true, JSON.stringify(certEvd));
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const tip = commit(root, `${branchName} close`);
  return { goalId, branchName, tip };
}

function setupSiblingFixture(prefix, { sameDefectPerSibling = false } = {}) {
  const root = fixtureDir(prefix);
  git(root, "init", "--quiet", "--initial-branch=main");
  write(root, ".gitignore", ".gdd/context.json\n");
  assert.equal(gdd(root, ["init"]).ok, true);

  const bSib1 = captureAnchoredBehavior(root, "sibOne returns the first sibling baseline constant.", "src/app.mjs");
  const bSib2 = captureAnchoredBehavior(root, "sibTwo returns the second sibling baseline constant.", "src/app.mjs");
  const bOurs = captureAnchoredBehavior(root, "ours returns our feature baseline constant.", "src/app.mjs");
  const bCaller = captureAnchoredBehavior(root, "caller delegates to leaf cleanly.", "src/app.mjs");
  const bLeaf = captureAnchoredBehavior(root, "leaf computes the shared core value.", "src/app.mjs");

  const makeDefect = (tag) => {
    const res = gdd(root, [
      "behavior", "capture",
      "--statement", `Fixture defect for ${tag}.`,
      "--applies-to", `test/${tag}.mjs`,
      "--defect", `fixture defect ${tag}`,
    ]);
    assert.equal(res.ok, true, JSON.stringify(res));
    return res.behavior_id;
  };
  const d1 = makeDefect("sib1");
  const d2 = sameDefectPerSibling ? makeDefect("sib2") : d1;
  const dOurs = makeDefect("ours");

  const renderApp = ({ sib1 = 1, sib2 = 1, ours = 1, leaf = 1 } = {}) => [
    `// governs: ${bSib1}`,
    `export function sibOne() { return ${sib1}; }`,
    `// governs: ${bSib2}`,
    `export function sibTwo() { return ${sib2}; }`,
    `// governs: ${bOurs}`,
    `export function ours() { return ${ours}; }`,
    `// governs: ${bLeaf}`,
    `export function leaf() { return ${leaf}; }`,
    `// governs: ${bCaller}`,
    "export function caller() { return leaf(); }",
    "",
  ].join("\n");

  write(root, "src/app.mjs", renderApp());
  write(root, "src/app.test.mjs", [
    "import test from \"node:test\";",
    "import assert from \"node:assert/strict\";",
    `// verifies: ${bSib1}, ${bSib2}, ${bOurs}, ${bCaller}, ${bLeaf}`,
    "test(\"app baseline\", () => { assert.ok(true); });",
    "",
  ].join("\n"));
  const mainBase = commit(root, "baseline app and behaviors");
  return { root, mainBase, bSib1, bSib2, bOurs, bCaller, bLeaf, d1, d2, dOurs, renderApp };
}

// verifies: B-18abff70
test("SC-0001: narrowingBase, work done, and goal close advance past clean satisfied sibling merges with sibling_merge grain metadata", () => {
  const f = setupSiblingFixture("gdd-sib-sc1-", { sameDefectPerSibling: true });
  const sib1 = createSatisfiedSiblingBranch(f.root, "goal/sib1", f.mainBase, f.d1, {
    title: "Sibling One",
    onChange: () => write(f.root, "src/sib1.mjs", "// governs: none\nexport function helperOne() { return 10; }\n"),
    onRecord: (goalId) => {
      const cap = gdd(f.root, ["behavior", "capture", "--goal", goalId, "--statement", "helperOne returns 10.", "--applies-to", "src/sib1.mjs", "--file-grain", "src/sib1.mjs|no single declaration owns this fixture rule"]);
      assert.equal(cap.ok, true, JSON.stringify(cap));
    },
  });
  const sib2 = createSatisfiedSiblingBranch(f.root, "goal/sib2", f.mainBase, f.d2, {
    title: "Sibling Two",
    onChange: () => write(f.root, "src/sib2.mjs", "// governs: none\nexport function helperTwo() { return 20; }\n"),
    onRecord: (goalId) => {
      const cap = gdd(f.root, ["behavior", "capture", "--goal", goalId, "--statement", "helperTwo returns 20.", "--applies-to", "src/sib2.mjs", "--file-grain", "src/sib2.mjs|no single declaration owns this fixture rule"]);
      assert.equal(cap.ok, true, JSON.stringify(cap));
    },
  });

  git(f.root, "checkout", "--quiet", "-b", "goal/ours", f.mainBase);
  const started = gdd(f.root, [
    "goal", "start",
    "--title", "Our Feature",
    "--outcome", "Our feature updates only ours without re-asking siblings",
    "--success", "Our feature closes without sibling waivers",
    ...FIXTURE_NONE,
    "--from-defect", f.dOurs,
  ]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const oursId = started.goal_id;
  const work = gdd(f.root, ["work", "add", "--goal", oursId, "--title", "Implement ours", "--capability", "implement"]);
  assert.equal(work.ok, true, JSON.stringify(work));
  const workId = work.event.payload.node_id;
  const workStarted = gdd(f.root, ["work", "start", "--goal", oursId, "--node", workId]);
  assert.equal(workStarted.ok, true, JSON.stringify(workStarted));

  git(f.root, "merge", "--no-ff", "--quiet", "-m", "merge satisfied sibling 1", sib1.branchName);
  const m2 = (() => {
    git(f.root, "merge", "--no-ff", "--quiet", "-m", "merge satisfied sibling 2", sib2.branchName);
    return git(f.root, "rev-parse", "HEAD");
  })();

  // Clean goal edit on top of the two clean satisfied sibling merges.
  write(f.root, "src/app.mjs", f.renderApp({ ours: 42 }));
  commit(f.root, "ours changes only ours()");

  const goalRecord = JSON.parse(readFileSync(join(f.root, `.gdd/goals/${oursId}/goal.json`), "utf8"));
  const baseInfo = narrowingBase(f.root, goalRecord);
  const expectedSiblings = [sib1.goalId, sib2.goalId].sort();
  assert.deepEqual(baseInfo, {
    commit: m2,
    from: "sibling_merge",
    sibling_goal_ids: expectedSiblings,
    base_merge_base: f.mainBase,
  });
  assert.deepEqual(narrowedFromFields(baseInfo), {
    narrowed_from: "sibling_merge",
    narrowed_from_commit: m2,
    sibling_goal_ids: expectedSiblings,
    base_merge_base: f.mainBase,
  });

  // work done reports only ours behavior, recording sibling_merge grain fields.
  const doneBlocked = gdd(f.root, [
    "work", "done", "--goal", oursId, "--node", workId,
    "--satisfies", "SC-0001", "--claim", "Implements ours cleanly past satisfied sibling merges.",
  ]);
  assert.equal(doneBlocked.ok, false, JSON.stringify(doneBlocked));
  assert.equal(doneBlocked.code, "behavior_overlap_unaddressed");
  assert.deepEqual(doneBlocked.details.unaddressed.map((r) => r.behavior_id), [f.bOurs]);
  assert.deepEqual(doneBlocked.details.grain.map((r) => ({ path: r.path, narrowed_from: r.narrowed_from, sibling_goal_ids: r.sibling_goal_ids, base_merge_base: r.base_merge_base })), [{
    path: "src/app.mjs",
    narrowed_from: "sibling_merge",
    sibling_goal_ids: expectedSiblings,
    base_merge_base: f.mainBase,
  }]);

  const workDoneOk = gdd(f.root, [
    "work", "done", "--goal", oursId, "--node", workId,
    "--satisfies", "SC-0001", "--claim", "Implements ours cleanly past satisfied sibling merges.",
    "--unaffected", `${f.bOurs}|ours now returns 42 without altering baseline contract`,
    "--statement-read", `${f.bOurs}|the sentence describes ours return contract cleanly`,
  ]);
  assert.equal(workDoneOk.ok, true, JSON.stringify(workDoneOk));

  assert.equal(gdd(f.root, ["behavior", "amend", "--behavior", f.dOurs, "--resolves-defect"]).ok, true);
  assert.equal(gdd(f.root, [
    "evidence", "record", "--goal", oursId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "ours works", "--reference", "test/ours",
  ]).ok, true);
  assert.equal(gdd(f.root, [
    "evidence", "record", "--goal", oursId, "--subject", oursId, "--kind", "certification",
    "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
    "--summary", "ours certified",
  ]).ok, true);
  commit(f.root, "ours ready for close");

  // goal close before addressing overlap refuses only f.bOurs (not bSib1/bSib2) and emits sibling_merge grain.
  const closeBlocked = gdd(f.root, ["goal", "close", "--goal", oursId]);
  assert.equal(closeBlocked.ok, false, JSON.stringify(closeBlocked));
  assert.equal(closeBlocked.code, "behavior_overlap_unaddressed");
  assert.deepEqual(closeBlocked.details.unaddressed.map((r) => r.behavior_id), [f.bOurs]);
  assert.equal(closeBlocked.details.grain[0].narrowed_from, "sibling_merge");
  assert.deepEqual(closeBlocked.details.grain[0].sibling_goal_ids, expectedSiblings);
  assert.equal(closeBlocked.details.grain[0].base_merge_base, f.mainBase);

  const amendedOurs = gdd(f.root, [
    "behavior", "amend", "--goal", oursId, "--behavior", f.bOurs,
    "--statement", "ours returns the updated feature value cleanly.",
  ]);
  assert.equal(amendedOurs.ok, true, JSON.stringify(amendedOurs));
  const closed = gdd(f.root, ["goal", "close", "--goal", oursId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const events = readFileSync(join(f.root, `.gdd/goals/${oursId}/events.jsonl`), "utf8")
    .trim().split("\n").map(JSON.parse);
  const satisfied = events.find((e) => e.type === "goal.satisfied");
  assert.equal(satisfied.payload.grain[0].narrowed_from, "sibling_merge");
  assert.deepEqual(satisfied.payload.grain[0].sibling_goal_ids, expectedSiblings);
  assert.equal(satisfied.payload.grain[0].base_merge_base, f.mainBase);
});

// verifies: B-18abff70
test("SC-0002 & Rule 17: narrowing stops on manual diff --cc, octopus, extra non-sibling edits, prior 1-parent commits, and malformed metadata", () => {
  const f = setupSiblingFixture("gdd-sib-sc2-", { sameDefectPerSibling: true });
  const sib1 = createSatisfiedSiblingBranch(f.root, "goal/sib1", f.mainBase, f.d1, {
    title: "Sibling Diff",
    onChange: () => write(f.root, "src/app.mjs", f.renderApp({ sib1: 11 })),
    onRecord: (goalId) => {
      const am = gdd(f.root, ["behavior", "amend", "--goal", goalId, "--behavior", f.bSib1, "--statement", "sibOne returns updated sibling constant 11."]);
      assert.equal(am.ok, true, JSON.stringify(am));
    },
  });

  // Case A: Non-empty git diff --cc (both sides modified src/app.mjs -> auto-merged hunks).
  git(f.root, "checkout", "--quiet", "-b", "goal/conflict-cc", f.mainBase);
  write(f.root, "src/app.mjs", f.renderApp({ ours: 9 }));
  commit(f.root, "ours edits bottom of shared file");
  // Reset back on branch2 so merge happens at root or merges sib1 whose diff overlaps file path src/app.mjs:
  git(f.root, "checkout", "--quiet", "-b", "goal/sib-conflict-trigger", f.mainBase);
  git(f.root, "merge", "--no-ff", "--quiet", "-m", "clean sib1", sib1.branchName);
  const cleanMerged = git(f.root, "rev-parse", "HEAD");
  // Second branch with manual conflict edit in merge commit itself.
  git(f.root, "checkout", "--quiet", "-b", "goal/manual-cc", f.mainBase);
  try {
    git(f.root, "merge", "--no-ff", "--no-commit", sib1.branchName);
  } catch { /* expected if any */ }
  write(f.root, "src/app.mjs", f.renderApp({ sib1: 11, ours: 77 }));
  commit(f.root, "merge sib1 with extra manual edit making diff --cc non-empty");
  assert.deepEqual(
    narrowingBase(f.root, { id: "GOAL-MANUAL", base_commit: f.mainBase, integration_branch: "main" }),
    { commit: f.mainBase, from: "merge_base" },
    "non-empty diff --cc merge must stop before advancing",
  );
  // Sanity: the sibling branch clean merge commit did advance before further cases.
  git(f.root, "checkout", "--quiet", "goal/sib-conflict-trigger");
  assert.equal(narrowingBase(f.root, { id: "GOAL-CLEAN", base_commit: f.mainBase, integration_branch: "main" }).commit, cleanMerged);

  // Case B: Octopus merge (3+ parents).
  const sib2 = createSatisfiedSiblingBranch(f.root, "goal/sib2", f.mainBase, f.d2, {
    title: "Sibling Two",
    onChange: () => write(f.root, "src/sib2.mjs", "// governs: none\nexport function s2() { return 2; }\n"),
    onRecord: (goalId) => {
      const cap = gdd(f.root, ["behavior", "capture", "--goal", goalId, "--statement", "s2 returns 2 cleanly.", "--applies-to", "src/sib2.mjs", "--file-grain", "src/sib2.mjs|no single declaration owns this fixture rule"]);
      assert.equal(cap.ok, true, JSON.stringify(cap));
    },
  });
  git(f.root, "checkout", "--quiet", "-b", "goal/octopus", f.mainBase);
  git(f.root, "merge", "--no-ff", "--no-edit", "--quiet", sib1.branchName, sib2.branchName);
  assert.equal(git(f.root, "rev-list", "--parents", "-n", "1", "HEAD").split(/\s+/).length, 4);
  assert.deepEqual(
    narrowingBase(f.root, { id: "GOAL-OCTO", base_commit: f.mainBase, integration_branch: "main" }),
    { commit: f.mainBase, from: "merge_base" },
    "octopus merge must stop before advancing",
  );

  // Case C: Clean 2-parent merge that carries extra non-.gdd/ edits after sibling's satisfiedCommit.
  git(f.root, "checkout", "--quiet", "-b", "goal/extra-post-close", sib1.tip);
  write(f.root, "src/extra.mjs", "export function sneaky() { return 999; }\n");
  commit(f.root, "extra non-gdd change outside sibling satisfiedCommit");
  git(f.root, "checkout", "--quiet", "-b", "goal/ours-extra", f.mainBase);
  git(f.root, "merge", "--no-ff", "--quiet", "-m", "merge with extra file", "goal/extra-post-close");
  assert.deepEqual(
    narrowingBase(f.root, { id: "GOAL-EXTRA", base_commit: f.mainBase, integration_branch: "main" }),
    { commit: f.mainBase, from: "merge_base" },
    "extra non-.gdd/ change outside satisfied sibling diff must stop",
  );

  // Case D: Goal's own 1-parent commit before sibling merge stops walk at mainBase.
  git(f.root, "checkout", "--quiet", "-b", "goal/own-first", f.mainBase);
  write(f.root, "src/ours_early.mjs", "export const early = 1;\n");
  commit(f.root, "ours 1-parent commit before sibling merge");
  git(f.root, "merge", "--no-ff", "--quiet", "-m", "merge sib1 after own commit", sib1.branchName);
  assert.deepEqual(
    narrowingBase(f.root, { id: "GOAL-OWN-FIRST", base_commit: f.mainBase, integration_branch: "main" }),
    { commit: f.mainBase, from: "merge_base" },
    "walking stops at 1-parent commit so goal's own earlier work is never skipped",
  );

  // Case E: Invalid / corrupted / unsatisfied sibling metadata falls back safely.
  git(f.root, "checkout", "--quiet", "-b", "goal/corrupt-meta", sib1.tip);
  const sibGoalPath = join(f.root, `.gdd/goals/${sib1.goalId}/goal.json`);
  const badGoal = JSON.parse(readFileSync(sibGoalPath, "utf8"));
  badGoal.base_commit = "0".repeat(40); // unreachable commit hash
  writeFileSync(sibGoalPath, `${JSON.stringify(badGoal, null, 2)}\n`);
  commit(f.root, "corrupt sibling base_commit to unreachable sha");
  git(f.root, "checkout", "--quiet", "-b", "goal/ours-corrupt", f.mainBase);
  git(f.root, "merge", "--no-ff", "--quiet", "-m", "merge corrupt sibling", "goal/corrupt-meta");
  assert.deepEqual(
    narrowingBase(f.root, { id: "GOAL-CORRUPT", base_commit: f.mainBase, integration_branch: "main" }),
    { commit: f.mainBase, from: "merge_base" },
    "unreachable sibling base_commit must fall back safely",
  );

  // Case F: Unrecognized git diff-tree raw forms (Rule 17 closed-set parser).
  assert.deepEqual(parseRawDiffTree(""), []);
  assert.deepEqual(parseRawDiffTree(null), null);
  assert.deepEqual(parseRawDiffTree(":100644 100644 " + "a".repeat(40) + " " + "b".repeat(40) + " M\0x.mjs\0"), [
    { path: "x.mjs", oldMode: "100644", oldSha: "a".repeat(40), mode: "100644", sha: "b".repeat(40) },
  ]);
  assert.equal(parseRawDiffTree(":100644 100644 " + "a".repeat(40) + " " + "b".repeat(40) + " X\0x.mjs\0"), null);
  assert.equal(parseRawDiffTree(":100644 100644 " + "a".repeat(40) + " " + "b".repeat(40) + " R100\0a.mjs\0b.mjs\0"), null);
  assert.equal(parseRawDiffTree(":100644 100644 " + "a".repeat(40) + " " + "b".repeat(40) + " M\0no-trailing-nul"), null);
});

// verifies: B-18abff70
test("CON-0003: transitive caller safety stays intact on goal's own changes after advancing past clean sibling merge", () => {
  const f = setupSiblingFixture("gdd-sib-con3-");
  const sib1 = createSatisfiedSiblingBranch(f.root, "goal/sib1", f.mainBase, f.d1, {
    title: "Sibling Independent",
    onChange: () => write(f.root, "src/app.mjs", f.renderApp({ sib1: 55 })),
    onRecord: (goalId) => {
      const am = gdd(f.root, ["behavior", "amend", "--goal", goalId, "--behavior", f.bSib1, "--statement", "sibOne returns updated sibling constant 55."]);
      assert.equal(am.ok, true, JSON.stringify(am));
    },
  });

  git(f.root, "checkout", "--quiet", "-b", "goal/ours-reach", f.mainBase);
  git(f.root, "merge", "--no-ff", "--quiet", "-m", "clean merge sib1", sib1.branchName);
  const mergedCommit = git(f.root, "rev-parse", "HEAD");
  write(f.root, "src/app.mjs", f.renderApp({ sib1: 55, leaf: 99 }));
  commit(f.root, "goal modifies leaf() only");

  const baseInfo = narrowingBase(f.root, { id: "GOAL-REACH", base_commit: f.mainBase, integration_branch: "main" });
  assert.equal(baseInfo.from, "sibling_merge");
  assert.equal(baseInfo.commit, mergedCommit);

  const byId = new Map([
    [f.bSib1, { id: f.bSib1, status: "active", applies_to: ["src/app.mjs"] }],
    [f.bSib2, { id: f.bSib2, status: "active", applies_to: ["src/app.mjs"] }],
    [f.bOurs, { id: f.bOurs, status: "active", applies_to: ["src/app.mjs"] }],
    [f.bLeaf, { id: f.bLeaf, status: "active", applies_to: ["src/app.mjs"] }],
    [f.bCaller, { id: f.bCaller, status: "active", applies_to: ["src/app.mjs"] }],
  ]);
  const overlap = narrowBehaviorOverlap(
    f.root,
    baseInfo.commit,
    ["src/app.mjs"],
    () => [...byId.values()],
    (id) => byId.get(id) ?? null,
    () => [],
  );
  const asked = overlap.behaviors.map((b) => b.id).sort();
  assert.deepEqual(asked, [f.bCaller, f.bLeaf].sort());
  assert.equal(asked.includes(f.bSib1), false);
});

// verifies: B-18abff70
test("FIND-0001: clean sibling merges that auto-merge .gdd/sessions/events.jsonl or .gdd/plans/*.md advance narrowingBase", () => {
  const f = setupSiblingFixture("gdd-sib-f1-", { sameDefectPerSibling: true });
  write(f.root, ".gitattributes", ".gdd/sessions/events.jsonl merge=union\n");
  write(f.root, ".gdd/sessions/events.jsonl", "{\"id\":\"EVT-000001\"}\n");
  const planLines = ["# Plan", "", "- row 1", "", "p1", "p2", "p3", "p4", "p5", "", "- row 2", ""];
  write(f.root, ".gdd/plans/stream.md", planLines.join("\n"));
  const baseCommit = commit(f.root, "add session journal and stream plan");

  const sib1 = createSatisfiedSiblingBranch(f.root, "goal/sib1", baseCommit, f.d1, {
    title: "Sibling Union One",
    onChange: () => {
      write(f.root, "src/sib1.mjs", "// governs: none\nexport const x1 = 1;\n");
      appendFileSync(join(f.root, ".gdd/sessions/events.jsonl"), "{\"id\":\"EVT-h1111111111111111\"}\n");
      const nextPlan = [...planLines];
      nextPlan[2] = "- row 1 stamped";
      write(f.root, ".gdd/plans/stream.md", nextPlan.join("\n"));
    },
    onRecord: (goalId) => {
      const cap = gdd(f.root, ["behavior", "capture", "--goal", goalId, "--statement", "x1 returns 1.", "--applies-to", "src/sib1.mjs", "--file-grain", "src/sib1.mjs|no single declaration owns this fixture rule"]);
      assert.equal(cap.ok, true, JSON.stringify(cap));
    },
  });

  const sib2 = createSatisfiedSiblingBranch(f.root, "goal/sib2", baseCommit, f.d2, {
    title: "Sibling Union Two",
    onChange: () => {
      write(f.root, "src/sib2.mjs", "// governs: none\nexport const x2 = 2;\n");
      appendFileSync(join(f.root, ".gdd/sessions/events.jsonl"), "{\"id\":\"EVT-h2222222222222222\"}\n");
      const nextPlan = [...planLines];
      nextPlan[10] = "- row 2 stamped";
      write(f.root, ".gdd/plans/stream.md", nextPlan.join("\n"));
    },
    onRecord: (goalId) => {
      const cap = gdd(f.root, ["behavior", "capture", "--goal", goalId, "--statement", "x2 returns 2.", "--applies-to", "src/sib2.mjs", "--file-grain", "src/sib2.mjs|no single declaration owns this fixture rule"]);
      assert.equal(cap.ok, true, JSON.stringify(cap));
    },
  });

  git(f.root, "checkout", "--quiet", "-b", "goal/ours-f1", baseCommit);
  git(f.root, "merge", "--no-ff", "--quiet", "-m", "merge sib1", sib1.branchName);
  git(f.root, "merge", "--no-ff", "--quiet", "-m", "merge sib2", sib2.branchName);
  const m2 = git(f.root, "rev-parse", "HEAD");
  write(f.root, "src/app.mjs", f.renderApp({ ours: 88 }));
  commit(f.root, "ours edit after auto-merged .gdd files");

  assert.deepEqual(
    narrowingBase(f.root, { id: "GOAL-OURS-F1", base_commit: baseCommit, integration_branch: "main" }),
    {
      commit: m2,
      from: "sibling_merge",
      sibling_goal_ids: [sib1.goalId, sib2.goalId].sort(),
      base_merge_base: baseCommit,
    },
  );
});

// verifies: B-18abff70
test("FIND-0002: clean 3-way auto-merge of two siblings editing disjoint regions of the same file advances narrowingBase", () => {
  const f = setupSiblingFixture("gdd-sib-f2-", { sameDefectPerSibling: true });
  const renderShared = (a = 1, b = 1, c = 1) => [
    `// governs: ${f.bSib1}`,
    `export function sibOne() { return ${a}; }`,
    "// pad 1", "// pad 2", "// pad 3", "// pad 4", "// pad 5",
    `// governs: ${f.bSib2}`,
    `export function sibTwo() { return ${b}; }`,
    "// pad 6", "// pad 7", "// pad 8", "// pad 9", "// pad 10",
    `// governs: ${f.bOurs}`,
    `export function ours() { return ${c}; }`,
    "",
  ].join("\n");
  write(f.root, "src/shared.mjs", renderShared());
  const cap1 = gdd(f.root, ["behavior", "amend", "--behavior", f.bSib1, "--applies-to", "src/app.mjs", "--applies-to", "src/shared.mjs"]);
  assert.equal(cap1.ok, true, JSON.stringify(cap1));
  const cap2 = gdd(f.root, ["behavior", "amend", "--behavior", f.bSib2, "--applies-to", "src/app.mjs", "--applies-to", "src/shared.mjs"]);
  assert.equal(cap2.ok, true, JSON.stringify(cap2));
  const cap3 = gdd(f.root, ["behavior", "amend", "--behavior", f.bOurs, "--applies-to", "src/app.mjs", "--applies-to", "src/shared.mjs"]);
  assert.equal(cap3.ok, true, JSON.stringify(cap3));
  write(f.root, "src/shared.test.mjs", [
    "import test from \"node:test\";",
    "import assert from \"node:assert/strict\";",
    `// verifies: ${f.bSib1}, ${f.bSib2}, ${f.bOurs}`,
    "test(\"shared baseline\", () => { assert.ok(true); });",
    "",
  ].join("\n"));
  const baseCommit = commit(f.root, "shared source with separated functions");

  const sib1 = createSatisfiedSiblingBranch(f.root, "goal/sib1", baseCommit, f.d1, {
    title: "Sibling Shared Top",
    onChange: () => write(f.root, "src/shared.mjs", renderShared(10, 1, 1)),
    onRecord: (goalId) => {
      assert.equal(gdd(f.root, ["behavior", "amend", "--goal", goalId, "--behavior", f.bSib1, "--statement", "sibOne returns 10."]).ok, true);
    },
  });
  const sib2 = createSatisfiedSiblingBranch(f.root, "goal/sib2", baseCommit, f.d2, {
    title: "Sibling Shared Mid",
    onChange: () => write(f.root, "src/shared.mjs", renderShared(1, 20, 1)),
    onRecord: (goalId) => {
      assert.equal(gdd(f.root, ["behavior", "amend", "--goal", goalId, "--behavior", f.bSib2, "--statement", "sibTwo returns 20."]).ok, true);
    },
  });

  git(f.root, "checkout", "--quiet", "-b", "goal/ours-f2", baseCommit);
  git(f.root, "merge", "--no-ff", "--quiet", "-m", "merge sib1", sib1.branchName);
  git(f.root, "merge", "--no-ff", "--quiet", "-m", "merge sib2", sib2.branchName);
  const m2 = git(f.root, "rev-parse", "HEAD");
  write(f.root, "src/shared.mjs", renderShared(10, 20, 30));
  commit(f.root, "ours edits ours() in shared module");

  const baseInfo = narrowingBase(f.root, { id: "GOAL-OURS-F2", base_commit: baseCommit, integration_branch: "main" });
  assert.deepEqual(baseInfo, {
    commit: m2,
    from: "sibling_merge",
    sibling_goal_ids: [sib1.goalId, sib2.goalId].sort(),
    base_merge_base: baseCommit,
  });

  const byId = new Map([
    [f.bSib1, { id: f.bSib1, status: "active", applies_to: ["src/shared.mjs"] }],
    [f.bSib2, { id: f.bSib2, status: "active", applies_to: ["src/shared.mjs"] }],
    [f.bOurs, { id: f.bOurs, status: "active", applies_to: ["src/shared.mjs"] }],
  ]);
  const overlap = narrowBehaviorOverlap(
    f.root,
    baseInfo.commit,
    ["src/shared.mjs"],
    () => [...byId.values()],
    (id) => byId.get(id) ?? null,
    () => [],
  );
  assert.deepEqual(overlap.behaviors.map((b) => b.id), [f.bOurs]);
});

// verifies: B-18abff70
test("FIND-0003: stops before already-landed sibling reversions, --theirs/--ours conflict overwrites, and pulled main reversions", () => {
  // Case 3a: already-landed sibling goal + goal accept + uncertified reversion.
  const fA = setupSiblingFixture("gdd-sib-f3a-");
  const sibA = createSatisfiedSiblingBranch(fA.root, "goal/sib1", fA.mainBase, fA.d1, {
    title: "Sibling Landed",
    onChange: () => write(fA.root, "src/app.mjs", fA.renderApp({ sib1: 1 })),
    onRecord: (goalId) => {
      assert.equal(gdd(fA.root, ["behavior", "amend", "--goal", goalId, "--behavior", fA.bSib1, "--statement", "sibOne returns v1 baseline."]).ok, true);
    },
  });
  git(fA.root, "checkout", "--quiet", "main");
  git(fA.root, "merge", "--no-ff", "--quiet", "-m", "land sib1", sibA.branchName);
  write(fA.root, "src/app.mjs", fA.renderApp({ sib1: 2 }));
  const c2 = commit(fA.root, "main newer fix v2");

  git(fA.root, "checkout", "--quiet", "-b", "goal/other", c2);
  const acc = gdd(fA.root, ["goal", "accept", "--goal", sibA.goalId, "--approved-by", "Rodney Willis"]);
  assert.equal(acc.ok, true, JSON.stringify(acc));
  write(fA.root, "src/app.mjs", fA.renderApp({ sib1: 1 }));
  commit(fA.root, "accept landed sibling and uncertifiedly revert app.mjs to v1");

  git(fA.root, "checkout", "--quiet", "-b", "goal/ours-3a", c2);
  git(fA.root, "merge", "--no-ff", "--quiet", "-m", "merge other", "goal/other");
  write(fA.root, "src/app.mjs", fA.renderApp({ sib1: 1, ours: 9 }));
  commit(fA.root, "ours edit");
  assert.deepEqual(
    narrowingBase(fA.root, { id: "GOAL-3A", base_commit: c2, integration_branch: "main" }),
    { commit: c2, from: "merge_base" },
    "already-landed sibling must never credit an uncertified reversion",
  );

  // Case 3b: conflicted sibling merge resolved via --theirs (and --ours) must stop before conflict resolution.
  for (const strategy of ["--theirs", "--ours"]) {
    const fB = setupSiblingFixture(`gdd-sib-f3b-${strategy.slice(2)}-`, { sameDefectPerSibling: true });
    const sib1 = createSatisfiedSiblingBranch(fB.root, "goal/sib1", fB.mainBase, fB.d1, {
      title: "Conflict Sibling 1",
      onChange: () => write(fB.root, "src/app.mjs", fB.renderApp({ sib1: 10 })),
      onRecord: (goalId) => {
        assert.equal(gdd(fB.root, ["behavior", "amend", "--goal", goalId, "--behavior", fB.bSib1, "--statement", "sibOne returns 10."]).ok, true);
      },
    });
    const sib2 = createSatisfiedSiblingBranch(fB.root, "goal/sib2", fB.mainBase, fB.d2, {
      title: "Conflict Sibling 2",
      onChange: () => {
        write(fB.root, "src/app.mjs", fB.renderApp({ sib1: 20 }));
        write(fB.root, "src/sib2.mjs", "// governs: none\nexport const extra = 2;\n");
      },
      onRecord: (goalId) => {
        assert.equal(gdd(fB.root, ["behavior", "amend", "--goal", goalId, "--behavior", fB.bSib1, "--statement", "sibOne returns 20."]).ok, true);
      },
    });
    git(fB.root, "checkout", "--quiet", "-b", "goal/ours-3b", fB.mainBase);
    git(fB.root, "merge", "--no-ff", "--quiet", "-m", "merge sib1", sib1.branchName);
    const m1 = git(fB.root, "rev-parse", "HEAD");
    let conflict = false;
    try { git(fB.root, "merge", "--no-ff", sib2.branchName); } catch { conflict = true; }
    assert.equal(conflict, true);
    git(fB.root, "checkout", strategy, "src/app.mjs");
    git(fB.root, "checkout", "--theirs", `.gdd/behaviors/${fB.bSib1}.json`);
    git(fB.root, "add", "src/app.mjs", `.gdd/behaviors/${fB.bSib1}.json`);
    git(fB.root, "commit", "--quiet", "--no-edit");
    const baseB = narrowingBase(fB.root, { id: "GOAL-3B", base_commit: fB.mainBase, integration_branch: "main" });
    assert.equal(baseB.commit, m1, `${strategy} conflict resolution must stop at m1 before the overwritten merge`);
    assert.deepEqual(baseB.sibling_goal_ids, [sib1.goalId]);
  }

  // Case 3c: sibling pulled main c1 into baseCommit..satisfiedCommit; uncertified branch reverts main c2 -> c1.
  const fC = setupSiblingFixture("gdd-sib-f3c-");
  git(fC.root, "checkout", "--quiet", "-b", "goal/sib1", fC.mainBase);
  const startedC = gdd(fC.root, [
    "goal", "start",
    "--title", "Sibling Main Pull",
    "--outcome", "Sibling Main Pull ships cleanly",
    "--success", "Sibling Main Pull closes cleanly",
    ...FIXTURE_NONE,
    "--from-defect", fC.d1,
  ]);
  assert.equal(startedC.ok, true, JSON.stringify(startedC));
  const sib1Id = startedC.goal_id;
  commit(fC.root, "sib1 start");

  git(fC.root, "checkout", "--quiet", "main");
  write(fC.root, "src/app.mjs", fC.renderApp({ sib1: 5 }));
  commit(fC.root, "main c1");

  git(fC.root, "checkout", "--quiet", "goal/sib1");
  git(fC.root, "merge", "--no-ff", "--quiet", "-m", "sib1 pulls main c1", "main");
  write(fC.root, "src/sib1.mjs", "// governs: none\nexport const s = 1;\n");
  commit(fC.root, "sib1 code");
  assert.equal(gdd(fC.root, ["behavior", "capture", "--goal", sib1Id, "--statement", "sib1 returns 1.", "--applies-to", "src/sib1.mjs", "--file-grain", "src/sib1.mjs|no single declaration owns this fixture rule"]).ok, true);
  assert.equal(gdd(fC.root, ["behavior", "amend", "--behavior", fC.d1, "--resolves-defect"]).ok, true);
  assert.equal(gdd(fC.root, ["evidence", "record", "--goal", sib1Id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "ok", "--reference", "t"]).ok, true);
  assert.equal(gdd(fC.root, ["evidence", "record", "--goal", sib1Id, "--subject", sib1Id, "--kind", "certification", "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--summary", "ok"]).ok, true);
  assert.equal(gdd(fC.root, ["goal", "close", "--goal", sib1Id]).ok, true);
  commit(fC.root, "sib1 close");

  git(fC.root, "checkout", "--quiet", "main");
  write(fC.root, "src/app.mjs", fC.renderApp({ sib1: 6 }));
  const c2C = commit(fC.root, "main c2");

  git(fC.root, "checkout", "--quiet", "-b", "goal/bad", c2C);
  let mergeConflictC = false;
  try { git(fC.root, "merge", "--no-ff", "goal/sib1"); } catch { mergeConflictC = true; }
  if (mergeConflictC) {
    git(fC.root, "checkout", "--ours", ".gdd/context.json");
    git(fC.root, "add", ".gdd/context.json");
  }
  write(fC.root, "src/app.mjs", fC.renderApp({ sib1: 5 }));
  commit(fC.root, "bad merges sib1 and reverts main c2 back to c1");

  git(fC.root, "checkout", "--quiet", "-b", "goal/ours-3c", c2C);
  git(fC.root, "merge", "--no-ff", "--quiet", "-m", "merge bad", "goal/bad");
  write(fC.root, "src/ours_only.mjs", "// governs: none\nexport const o = 1;\n");
  commit(fC.root, "ours edit");
  assert.deepEqual(
    narrowingBase(fC.root, { id: "GOAL-3C", base_commit: c2C, integration_branch: "main" }),
    { commit: c2C, from: "merge_base" },
    "main commit pulled into sibling before close must not credit an uncertified reversion",
  );
});

// verifies: B-18abff70
test("FIND-0004: advances when merge-base enters via second parent or clean integration merges while blocking dirty main merges", () => {
  // Case 4a: feature branch at c0 cleanly merges satisfied sib1 branched from newer main commit c1
  // (where c1 also landed another goal and both c1 and sib1 edited disjoint regions of shared_with_main.mjs).
  const fA = setupSiblingFixture("gdd-sib-f4a-", { sameDefectPerSibling: true });
  write(fA.root, "src/shared_with_main.mjs", [
    "// governs: none",
    "export const top = () => 1;",
    "// filler a",
    "// filler b",
    "// filler c",
    "// filler d",
    "// filler e",
    "// governs: none",
    "export const bottom = () => 1;",
    "",
  ].join("\n"));
  const dLandedRes = gdd(fA.root, [
    "behavior", "capture",
    "--statement", "Fixture defect for landed main goal.",
    "--applies-to", "test/landed.mjs",
    "--defect", "fixture defect landed",
  ]);
  assert.equal(dLandedRes.ok, true, JSON.stringify(dLandedRes));
  const c0A = commit(fA.root, "shared file baseline c0");

  const landedSib = createSatisfiedSiblingBranch(fA.root, "goal/landed", c0A, dLandedRes.behavior_id, {
    title: "Landed Main Sibling",
    onChange: () => {
      write(fA.root, "src/landed.mjs", "// governs: none\nexport const landed = () => 1;\n");
    },
    onRecord: (goalId) => {
      assert.equal(gdd(fA.root, ["behavior", "capture", "--goal", goalId, "--statement", "landed returns 1.", "--applies-to", "src/landed.mjs", "--file-grain", "src/landed.mjs|no single declaration owns this fixture rule"]).ok, true);
    },
  });
  git(fA.root, "checkout", "--quiet", "main");
  git(fA.root, "merge", "--no-ff", "--quiet", "-m", "land earlier sibling into main", landedSib.branchName);
  write(fA.root, "src/shared_with_main.mjs", [
    "// governs: none",
    "export const top = () => 10;",
    "// filler a",
    "// filler b",
    "// filler c",
    "// filler d",
    "// filler e",
    "// governs: none",
    "export const bottom = () => 1;",
    "",
  ].join("\n"));
  const c1A = commit(fA.root, "main c1 top edit");

  const sib1A = createSatisfiedSiblingBranch(fA.root, "goal/sib1-from-c1", c1A, fA.d1, {
    title: "Sibling From C1",
    onChange: () => {
      write(fA.root, "src/shared_with_main.mjs", [
        "// governs: none",
        "export const top = () => 10;",
        "// filler a",
        "// filler b",
        "// filler c",
        "// filler d",
        "// filler e",
        "// governs: none",
        "export const bottom = () => 20;",
        "",
      ].join("\n"));
      write(fA.root, "src/app.mjs", fA.renderApp({ sib1: 2 }));
    },
    onRecord: (goalId) => {
      assert.equal(gdd(fA.root, ["behavior", "amend", "--goal", goalId, "--behavior", fA.bSib1, "--statement", "sibOne returns 2."]).ok, true);
    },
  });

  git(fA.root, "checkout", "--quiet", "-b", "goal/ours-4a", c0A);
  git(fA.root, "merge", "--no-ff", "--quiet", "-m", "clean merge sib1 from c1", sib1A.branchName);
  const m1A = git(fA.root, "rev-parse", "HEAD");
  write(fA.root, "src/app.mjs", fA.renderApp({ sib1: 2, ours: 2 }));
  commit(fA.root, "ours edit after sib1 from c1");

  const baseA = narrowingBase(fA.root, { id: "GOAL-4A", base_commit: c0A, integration_branch: "main" });
  assert.deepEqual(baseA, {
    commit: m1A,
    from: "sibling_merge",
    sibling_goal_ids: [sib1A.goalId],
    base_merge_base: c1A,
  });

  // Case 4b: merges sib0 (from c0), cleanly pulls main (c1), then merges sib1 (from c1), then ours commit.
  const fB = setupSiblingFixture("gdd-sib-f4b-", { sameDefectPerSibling: true });
  const sib0B = createSatisfiedSiblingBranch(fB.root, "goal/sib0", fB.mainBase, fB.d1, {
    title: "Sibling Zero",
    onChange: () => write(fB.root, "src/app.mjs", fB.renderApp({ sib1: 2 })),
    onRecord: (goalId) => {
      assert.equal(gdd(fB.root, ["behavior", "amend", "--goal", goalId, "--behavior", fB.bSib1, "--statement", "sibOne returns 2."]).ok, true);
    },
  });
  git(fB.root, "checkout", "--quiet", "main");
  write(fB.root, "src/main1.mjs", "// governs: none\nexport const mainVal = () => 1;\n");
  const c1B = commit(fB.root, "main c1");
  const sib1B = createSatisfiedSiblingBranch(fB.root, "goal/sib1", c1B, fB.d2, {
    title: "Sibling One",
    onChange: () => write(fB.root, "src/sib1.mjs", "// governs: none\nexport const sibOneExtra = () => 1;\n"),
    onRecord: (goalId) => {
      assert.equal(gdd(fB.root, ["behavior", "capture", "--goal", goalId, "--statement", "sibOneExtra returns 1.", "--applies-to", "src/sib1.mjs", "--file-grain", "src/sib1.mjs|no single declaration owns this fixture rule"]).ok, true);
    },
  });

  git(fB.root, "checkout", "--quiet", "-b", "goal/ours-4b", fB.mainBase);
  git(fB.root, "merge", "--no-ff", "--quiet", "-m", "merge sib0", sib0B.branchName);
  git(fB.root, "merge", "--no-ff", "--quiet", "-m", "pull main c1 cleanly", "main");
  git(fB.root, "merge", "--no-ff", "--quiet", "-m", "merge sib1", sib1B.branchName);
  const m2B = git(fB.root, "rev-parse", "HEAD");
  write(fB.root, "src/app.mjs", fB.renderApp({ sib1: 2, ours: 3 }));
  commit(fB.root, "ours edit");

  const baseB = narrowingBase(fB.root, { id: "GOAL-4B", base_commit: fB.mainBase, integration_branch: "main" });
  assert.deepEqual(baseB, {
    commit: m2B,
    from: "sibling_merge",
    sibling_goal_ids: [sib0B.goalId, sib1B.goalId].sort(),
    base_merge_base: c1B,
  });

  // Case 4c (safety): dirty 2-parent integration pull after an earlier sibling merge must stop at merge_base.
  const fC = setupSiblingFixture("gdd-sib-f4c-", { sameDefectPerSibling: true });
  const sib0C = createSatisfiedSiblingBranch(fC.root, "goal/sib0", fC.mainBase, fC.d1, {
    title: "Clean Sibling Zero",
    onChange: () => write(fC.root, "src/app.mjs", fC.renderApp({ sib1: 3 })),
    onRecord: (goalId) => {
      assert.equal(gdd(fC.root, ["behavior", "amend", "--goal", goalId, "--behavior", fC.bSib1, "--statement", "sibOne returns 3."]).ok, true);
    },
  });
  git(fC.root, "checkout", "--quiet", "main");
  write(fC.root, "src/app.mjs", fC.renderApp({ sib1: 99 }));
  const c1C = commit(fC.root, "main c1 conflicting sib1 edit");
  const sib1C = createSatisfiedSiblingBranch(fC.root, "goal/sib1", c1C, fC.d2, {
    title: "Sibling One After Dirty Main Merge",
    onChange: () => write(fC.root, "src/sib1.mjs", "// governs: none\nexport const extra = () => 1;\n"),
    onRecord: (goalId) => {
      assert.equal(gdd(fC.root, ["behavior", "capture", "--goal", goalId, "--statement", "extra returns 1.", "--applies-to", "src/sib1.mjs", "--file-grain", "src/sib1.mjs|no single declaration owns this fixture rule"]).ok, true);
    },
  });

  git(fC.root, "checkout", "--quiet", "-b", "goal/ours-4c", fC.mainBase);
  git(fC.root, "merge", "--no-ff", "--quiet", "-m", "merge sib0", sib0C.branchName);
  let dirtyConflict = false;
  try { git(fC.root, "merge", "--no-ff", "main"); } catch { dirtyConflict = true; }
  assert.equal(dirtyConflict, true);
  git(fC.root, "checkout", "--theirs", "src/app.mjs");
  git(fC.root, "add", "src/app.mjs");
  git(fC.root, "commit", "--quiet", "--no-edit");
  git(fC.root, "merge", "--no-ff", "--quiet", "-m", "merge sib1", sib1C.branchName);
  write(fC.root, "src/ours_only.mjs", "// governs: none\nexport const o = () => 1;\n");
  commit(fC.root, "ours edit");

  assert.deepEqual(
    narrowingBase(fC.root, { id: "GOAL-4C", base_commit: fC.mainBase, integration_branch: "main" }),
    { commit: c1C, from: "merge_base" },
    "dirty integration pull must never advance behind or past merge_base",
  );

  // Case 4d (safety): clean integration pull alone with no sibling merges falls back to merge_base (never sibling_merge).
  const fD = setupSiblingFixture("gdd-sib-f4d-");
  git(fD.root, "checkout", "--quiet", "main");
  write(fD.root, "src/main1.mjs", "// governs: none\nexport const m = () => 1;\n");
  const c1D = commit(fD.root, "main c1 only");
  git(fD.root, "checkout", "--quiet", "-b", "goal/ours-4d", fD.mainBase);
  git(fD.root, "merge", "--no-ff", "--quiet", "-m", "pull main cleanly only", "main");
  write(fD.root, "src/ours_only.mjs", "// governs: none\nexport const o = () => 1;\n");
  commit(fD.root, "ours edit");
  assert.deepEqual(
    narrowingBase(fD.root, { id: "GOAL-4D", base_commit: fD.mainBase, integration_branch: "main" }),
    { commit: c1D, from: "merge_base" },
    "clean integration pull without sibling merges must not report sibling_merge",
  );
});

// verifies: B-18abff70
test("DEC-0002: skips leading and intervening .gdd/-only 1-parent commits before clean sibling merges while stopping on any non-.gdd/ 1-parent commit", () => {
  // (a) Leading .gdd/-only 1-parent init commit + clean sibling merge M1.
  const fA = setupSiblingFixture("gdd-sib-d2a-", { sameDefectPerSibling: true });
  const sib1A = createSatisfiedSiblingBranch(fA.root, "goal/sib1", fA.mainBase, fA.d1, {
    title: "Sibling Alpha",
    onChange: () => write(fA.root, "src/app.mjs", fA.renderApp({ sib1: 12 })),
    onRecord: (goalId) => {
      assert.equal(gdd(fA.root, ["behavior", "amend", "--goal", goalId, "--behavior", fA.bSib1, "--statement", "sibOne returns 12."]).ok, true);
    },
  });
  git(fA.root, "checkout", "--quiet", "-b", "goal/ours-d2a", fA.mainBase);
  const startA = gdd(fA.root, [
    "goal", "start",
    "--title", "Ours Init First",
    "--outcome", "Ours ships cleanly after committed goal start",
    "--success", "Ours verifies cleanly",
    ...FIXTURE_NONE,
    "--from-defect", fA.dOurs,
  ]);
  assert.equal(startA.ok, true, JSON.stringify(startA));
  commit(fA.root, "chore(gdd): commit goal start (.gdd-only 1-parent)");
  git(fA.root, "merge", "--no-ff", "--quiet", "-m", "merge sib1", sib1A.branchName);
  const m1A = git(fA.root, "rev-parse", "HEAD");
  write(fA.root, "src/app.mjs", fA.renderApp({ sib1: 12, ours: 2 }));
  commit(fA.root, "ours code change");
  assert.deepEqual(
    narrowingBase(fA.root, { id: startA.goal_id, base_commit: fA.mainBase, integration_branch: "main" }),
    {
      commit: m1A,
      from: "sibling_merge",
      sibling_goal_ids: [sib1A.goalId],
      base_merge_base: fA.mainBase,
    },
  );

  // (b) Combined FIND-0004 + DEC-0002: branch at c0 commits .gdd-only init, merges sib1 from newer main c1.
  const fB = setupSiblingFixture("gdd-sib-d2b-", { sameDefectPerSibling: true });
  git(fB.root, "checkout", "--quiet", "main");
  write(fB.root, "src/main_new.mjs", "// governs: none\nexport const m = () => 1;\n");
  const c1B = commit(fB.root, "main advances to c1");
  const sib1B = createSatisfiedSiblingBranch(fB.root, "goal/sib1", c1B, fB.d1, {
    title: "Sibling From C1 After Init",
    onChange: () => write(fB.root, "src/app.mjs", fB.renderApp({ sib1: 21 })),
    onRecord: (goalId) => {
      assert.equal(gdd(fB.root, ["behavior", "amend", "--goal", goalId, "--behavior", fB.bSib1, "--statement", "sibOne returns 21."]).ok, true);
    },
  });
  git(fB.root, "checkout", "--quiet", "-b", "goal/ours-d2b", fB.mainBase);
  const startB = gdd(fB.root, [
    "goal", "start",
    "--title", "Ours C0 Init With C1 Sibling",
    "--outcome", "Ours ships cleanly after init + c1 sibling merge",
    "--success", "Ours verifies cleanly",
    ...FIXTURE_NONE,
    "--from-defect", fB.dOurs,
  ]);
  assert.equal(startB.ok, true, JSON.stringify(startB));
  commit(fB.root, "chore(gdd): commit goal start at c0");
  git(fB.root, "merge", "--no-ff", "--quiet", "-m", "merge sib1 from c1", sib1B.branchName);
  const m1B = git(fB.root, "rev-parse", "HEAD");
  write(fB.root, "src/app.mjs", fB.renderApp({ sib1: 21, ours: 3 }));
  commit(fB.root, "ours edit after sib1 from c1");
  assert.deepEqual(
    narrowingBase(fB.root, { id: startB.goal_id, base_commit: fB.mainBase, integration_branch: "main" }),
    {
      commit: m1B,
      from: "sibling_merge",
      sibling_goal_ids: [sib1B.goalId],
      base_merge_base: c1B,
    },
  );

  // (c) Intervening .gdd/-only commit between M1 and M2 plus trailing .gdd/-only commit after M2 -> returns M2 (not trailing).
  const fC = setupSiblingFixture("gdd-sib-d2c-", { sameDefectPerSibling: true });
  const sib1C = createSatisfiedSiblingBranch(fC.root, "goal/sib1", fC.mainBase, fC.d1, {
    title: "Sibling C1",
    onChange: () => write(fC.root, "src/app.mjs", fC.renderApp({ sib1: 31 })),
    onRecord: (goalId) => {
      assert.equal(gdd(fC.root, ["behavior", "amend", "--goal", goalId, "--behavior", fC.bSib1, "--statement", "sibOne returns 31."]).ok, true);
    },
  });
  const sib2C = createSatisfiedSiblingBranch(fC.root, "goal/sib2", fC.mainBase, fC.d2, {
    title: "Sibling C2",
    onChange: () => write(fC.root, "src/sib2.mjs", "// governs: none\nexport const s2 = () => 32;\n"),
    onRecord: (goalId) => {
      assert.equal(gdd(fC.root, ["behavior", "capture", "--goal", goalId, "--statement", "s2 returns 32.", "--applies-to", "src/sib2.mjs", "--file-grain", "src/sib2.mjs|no single declaration owns this fixture rule"]).ok, true);
    },
  });
  git(fC.root, "checkout", "--quiet", "-b", "goal/ours-d2c", fC.mainBase);
  const startC = gdd(fC.root, [
    "goal", "start",
    "--title", "Ours Intervening And Trailing",
    "--outcome", "Ours ships cleanly with intervening and trailing .gdd-only commits",
    "--success", "Ours verifies cleanly",
    ...FIXTURE_NONE,
    "--from-defect", fC.dOurs,
  ]);
  assert.equal(startC.ok, true, JSON.stringify(startC));
  commit(fC.root, "chore(gdd): leading init commit");
  git(fC.root, "merge", "--no-ff", "--quiet", "-m", "merge sib1", sib1C.branchName);
  assert.equal(gdd(fC.root, ["work", "add", "--goal", startC.goal_id, "--title", "Intervening work item"]).ok, true);
  commit(fC.root, "chore(gdd): intervening .gdd-only work add");
  git(fC.root, "merge", "--no-ff", "--quiet", "-m", "merge sib2", sib2C.branchName);
  const m2C = git(fC.root, "rev-parse", "HEAD");
  assert.equal(gdd(fC.root, ["work", "add", "--goal", startC.goal_id, "--title", "Trailing work item"]).ok, true);
  commit(fC.root, "chore(gdd): trailing .gdd-only commit after last merge");
  write(fC.root, "src/app.mjs", fC.renderApp({ sib1: 31, ours: 4 }));
  commit(fC.root, "ours code change after trailing metadata");
  assert.deepEqual(
    narrowingBase(fC.root, { id: startC.goal_id, base_commit: fC.mainBase, integration_branch: "main" }),
    {
      commit: m2C,
      from: "sibling_merge",
      sibling_goal_ids: [sib1C.goalId, sib2C.goalId].sort(),
      base_merge_base: fC.mainBase,
    },
  );

  // (d) .gdd/-only 1-parent commit(s) with no sibling merge -> falls back to merge_base.
  git(fC.root, "checkout", "--quiet", "-b", "goal/ours-d2d", fC.mainBase);
  const startD = gdd(fC.root, [
    "goal", "start",
    "--title", "No Sibling Goal",
    "--outcome", "Ships cleanly",
    "--success", "Verifies cleanly",
    ...FIXTURE_NONE,
    "--from-defect", fC.dOurs,
  ]);
  assert.equal(startD.ok, true, JSON.stringify(startD));
  commit(fC.root, "chore(gdd): .gdd-only commit with no sibling merges");
  write(fC.root, "src/ours_d2d.mjs", "// governs: none\nexport const x = () => 1;\n");
  commit(fC.root, "ours code");
  assert.deepEqual(
    narrowingBase(fC.root, { id: startD.goal_id, base_commit: fC.mainBase, integration_branch: "main" }),
    { commit: fC.mainBase, from: "merge_base" },
    ".gdd-only commits with no sibling merge must keep merge_base",
  );

  // (e) 1-parent commit touching .gdd-controller/extra.mjs or src/app.mjs before M1 -> stops cleanly at merge_base.
  git(fC.root, "checkout", "--quiet", "-b", "goal/ours-d2e-prefix", fC.mainBase);
  write(fC.root, ".gdd-controller/extra.mjs", "// governs: none\nexport const extra = () => 1;\n");
  commit(fC.root, "touch .gdd-controller/extra.mjs (.gdd prefix without slash)");
  git(fC.root, "merge", "--no-ff", "--quiet", "-m", "merge sib2 after .gdd-controller edit", sib2C.branchName);
  assert.deepEqual(
    narrowingBase(fC.root, { id: "GOAL-D2E-PREFIX", base_commit: fC.mainBase, integration_branch: "main" }),
    { commit: fC.mainBase, from: "merge_base" },
    ".gdd-controller/ path must never be treated as .gdd/ metadata",
  );

  git(fC.root, "checkout", "--quiet", "-b", "goal/ours-d2e-src", fC.mainBase);
  write(fC.root, "src/app.mjs", fC.renderApp({ ours: 99 }));
  commit(fC.root, "touch src/app.mjs before sib2 merge");
  git(fC.root, "merge", "--no-ff", "--quiet", "-m", "merge sib2 after src edit", sib2C.branchName);
  assert.deepEqual(
    narrowingBase(fC.root, { id: "GOAL-D2E-SRC", base_commit: fC.mainBase, integration_branch: "main" }),
    { commit: fC.mainBase, from: "merge_base" },
    "non-.gdd source commit before sibling merge must keep merge_base",
  );

  // (f) Anti-spoofing: a leading .gdd/-only commit + `-X ours` merge cannot forge an unsatisfied sibling as satisfied.
  git(fC.root, "checkout", "--quiet", "-b", "goal/sib-unsat", fC.mainBase);
  const unsatStart = gdd(fC.root, [
    "goal", "start",
    "--title", "Unsatisfied Sibling",
    "--outcome", "Remains active and must not be skipped",
    "--success", "Unsatisfied sibling verifies cleanly",
    ...FIXTURE_NONE,
    "--from-defect", fC.d1,
  ]);
  assert.equal(unsatStart.ok, true, JSON.stringify(unsatStart));
  write(fC.root, "src/app.mjs", fC.renderApp({ sib1: 77 }));
  const unsatTip = commit(fC.root, "unsatisfied sibling edit");

  git(fC.root, "checkout", "--quiet", "-b", "goal/ours-d2f", fC.mainBase);
  write(
    fC.root,
    `.gdd/goals/${unsatStart.goal_id}/goal.json`,
    `${JSON.stringify({ schema_version: "1.0", id: unsatStart.goal_id, status: "satisfied", base_commit: fC.mainBase }, null, 2)}\n`,
  );
  write(
    fC.root,
    `.gdd/goals/${unsatStart.goal_id}/events.jsonl`,
    `${JSON.stringify({ type: "goal.satisfied", payload: { head_commit: unsatTip } })}\n`,
  );
  commit(fC.root, "chore(gdd): forged sibling satisfaction");
  git(fC.root, "merge", "--no-ff", "--quiet", "-X", "ours", "-m", "merge unsat sibling with forged metadata", "goal/sib-unsat");
  assert.deepEqual(
    narrowingBase(fC.root, { id: "GOAL-D2F", base_commit: fC.mainBase, integration_branch: "main" }),
    { commit: fC.mainBase, from: "merge_base" },
    "forged .gdd/ metadata on ours/mergeCommit must never satisfy an unsatisfied secondParent sibling",
  );
});

// verifies: B-86942264, B-08bf4e79, B-889a1033
test("SC-0001: mid-branch clean main/origin/integration/sibling merges exclude unrelated upstream files across work done, close-check, audit, test selection, and goal close while keeping --changed and local edits", () => {
  const f = setupSiblingFixture("gdd-mid-merge-sc1-", { sameDefectPerSibling: true });
  const processRoot = fileURLToPath(new URL("../", import.meta.url));
  const reporter = process.platform === "win32"
    ? new URL("../lib/node-test-reporter.mjs", import.meta.url).href
    : fileURLToPath(new URL("../lib/node-test-reporter.mjs", import.meta.url));

  // Add unrelated upstream file & test, plus configured test runner.
  write(f.root, "src/main_unrelated.mjs", "// governs: none\nexport function mainOnly() { return 1; }\n");
  const bMain = captureAnchoredBehavior(f.root, "mainOnly returns the main-only value.", "src/main_unrelated.mjs");
  write(f.root, "src/main_unrelated.mjs", `// governs: ${bMain}\nexport function mainOnly() { return 1; }\n`);
  write(f.root, "src/main_unrelated.test.mjs", [
    "import test from \"node:test\";",
    "import assert from \"node:assert/strict\";",
    `// verifies: ${bMain}`,
    "test(\"main-only behavior\", () => { assert.ok(true); });",
    "",
  ].join("\n"));
  assert.equal(gdd(f.root, [
    "test", "configure",
    "--pattern", "src/*.test.mjs",
    "--command", `node --test --test-reporter=${reporter} --test-name-pattern={names} {files}`,
    "--results", "node",
    "--approved-by", "Rodney Willis",
  ]).ok, true);
  const baseWithMain = commit(f.root, "baseline with main_unrelated and test config");

  // Create a satisfied sibling from baseWithMain.
  const sibMid = createSatisfiedSiblingBranch(f.root, "goal/sib-mid", baseWithMain, f.d1, {
    title: "Mid-Branch Satisfied Sibling",
    onChange: () => write(f.root, "src/sib_mid.mjs", "// governs: none\nexport function sibMidFn() { return 7; }\n"),
    onRecord: (goalId) => {
      assert.equal(gdd(f.root, [
        "behavior", "capture", "--goal", goalId,
        "--statement", "sibMidFn returns 7.",
        "--applies-to", "src/sib_mid.mjs",
        "--file-grain", "src/sib_mid.mjs|no single declaration owns this fixture rule",
      ]).ok, true);
    },
  });

  // Goal starts on integration_branch release/rel-1 and makes its own commit first.
  git(f.root, "checkout", "--quiet", "-b", "goal/ours-mid", baseWithMain);
  const started = gdd(f.root, [
    "goal", "start",
    "--title", "Mid-Branch Merge Isolation",
    "--outcome", "Goal branch merges main mid-branch without pulling unrelated files into diff",
    "--success", "Only goal files appear in committed diff",
    ...FIXTURE_NONE,
    "--from-defect", f.dOurs,
  ]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  assert.equal(gdd(f.root, ["release", "create", "--name", "Rel 1", "--slug", "rel-1", "--goal", goalId]).ok, true);
  git(f.root, "branch", "-f", "release/rel-1", baseWithMain);
  const work = gdd(f.root, ["work", "add", "--goal", goalId, "--title", "Implement ours"]);
  assert.equal(work.ok, true, JSON.stringify(work));
  const workId = work.event.payload.node_id;
  assert.equal(gdd(f.root, ["work", "start", "--goal", goalId, "--node", workId]).ok, true);

  // Goal's own first-parent commit changes ours() and adds a goal-owned test.
  write(f.root, "src/app.mjs", f.renderApp({ ours: 42 }));
  write(f.root, "src/ours.test.mjs", [
    "import test from \"node:test\";",
    "import assert from \"node:assert/strict\";",
    `// verifies: ${f.bOurs}`,
    "test(\"ours behavior\", () => { assert.ok(true); });",
    "",
  ].join("\n"));
  commit(f.root, "goal modifies ours()");

  // Advance main (and origin/main) with multiple unrelated changes, then merge into goal/ours-mid mid-branch.
  git(f.root, "checkout", "--quiet", "main");
  write(f.root, "src/main_unrelated.mjs", `// governs: ${bMain}\nexport function mainOnly() { return 99; }\n`);
  write(f.root, "src/main_extra1.mjs", "// governs: none\nexport const e1 = 1;\n");
  write(f.root, "src/main_extra2.mjs", "// governs: none\nexport const e2 = 2;\n");
  const mainTip = commit(f.root, "main advances with unrelated changes");
  git(f.root, "update-ref", "refs/remotes/origin/main", mainTip);

  git(f.root, "checkout", "--quiet", "goal/ours-mid");
  git(f.root, "merge", "--no-ff", "--quiet", "-m", "mid-branch merge origin/main", "origin/main");
  git(f.root, "merge", "--no-ff", "--quiet", "-m", "mid-branch merge satisfied sibling", sibMid.branchName);

  // Targeted test selection must NOT select main_unrelated.test.mjs; it selects ours.test.mjs + app.test.mjs for B-ours.
  const { selection: selBeforeEdit, goal: goalSnapshot } = probeTargetedSelection(f.root, processRoot, goalId);
  assert.equal(selBeforeEdit.governing_behaviors.includes(bMain), false,
    `bMain must not be in targeted governing_behaviors: ${JSON.stringify(selBeforeEdit.governing_behaviors)}`);
  assert.equal(selBeforeEdit.tests.some((t) => t.path === "src/main_unrelated.test.mjs"), false,
    "cleanly merged main_unrelated must not select main_unrelated.test.mjs");

  // Uncommitted local modification on a cleanly merged file + untracked non-ignored test file MUST remain included.
  write(f.root, "src/main_unrelated.mjs", `// governs: ${bMain}\nexport function mainOnly() { return 100; }\n`);
  write(f.root, "src/local_untracked.test.mjs", [
    "import test from \"node:test\";",
    "import assert from \"node:assert/strict\";",
    "// verifies: none -- local untracked fixture test",
    "test(\"local untracked\", () => { assert.ok(true); });",
    "",
  ].join("\n"));
  const { changed: changedWithLocal, selection: selWithLocalEdit } = probeTargetedSelection(f.root, processRoot, goalId);
  assert.equal(changedWithLocal.includes("src/main_unrelated.mjs"), true,
    "local uncommitted edit to cleanly merged file must remain in goalChangedPaths");
  assert.equal(changedWithLocal.includes("src/local_untracked.test.mjs"), true,
    "untracked non-ignored file must remain in goalChangedPaths");
  assert.equal(selWithLocalEdit.governing_behaviors.includes(bMain), true,
    "local uncommitted edit to cleanly merged file must still trigger targeted selection");
  git(f.root, "add", "src/local_untracked.test.mjs");
  const { selection: selWithStagedTest } = probeTargetedSelection(f.root, processRoot, goalId);
  assert.equal(selWithStagedTest.tests.some((t) => t.path === "src/local_untracked.test.mjs"), true,
    "staged uncommitted test file must remain selected in selectTargetedTests");
  git(f.root, "reset", "HEAD", "--", "src/local_untracked.test.mjs");
  git(f.root, "checkout", "--", "src/main_unrelated.mjs");
  rmSync(join(f.root, "src/local_untracked.test.mjs"));

  // Update bOurs and resolve defect, run targeted tests, record work done without touching bMain.
  assert.equal(gdd(f.root, ["behavior", "amend", "--goal", goalId, "--behavior", f.bOurs, "--statement", "ours returns 42."]).ok, true);
  assert.equal(gdd(f.root, ["behavior", "amend", "--behavior", f.dOurs, "--resolves-defect"]).ok, true);
  commit(f.root, "chore(gdd): amend ours and resolve defect");

  const done = gdd(f.root, [
    "work", "done", "--goal", goalId, "--node", workId,
    "--satisfies", "SC-0001",
    "--claim", "Implemented ours and isolated mid-branch main merges cleanly",
  ]);
  assert.equal(done.ok, true, JSON.stringify(done));

  // Registry init & test run & audit & close-check must exclude main_unrelated and sib_mid.
  assert.equal(gdd(f.root, ["test", "registry", "init", "--goal", goalId, "--test", "src/ours.test.mjs::ours behavior"]).ok, true);
  commit(f.root, "chore(gdd): init test registry");
  const testRun = gdd(f.root, ["test", "run", "--goal", goalId]);
  assert.equal(testRun.ok, true, JSON.stringify(testRun));
  assert.equal(testRun.passed, true, JSON.stringify(testRun));
  assert.equal(testRun.groups.flatMap((g) => g.invocations).flatMap((i) => i.files).includes("src/main_unrelated.test.mjs"), false, JSON.stringify(testRun));

  assert.equal(gdd(f.root, [
    "evidence", "record", "--goal", goalId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "verified SC-0001", "--reference", "src/ours.test.mjs",
  ]).ok, true);
  assert.equal(gdd(f.root, [
    "evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification",
    "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual",
    "--approved-by", "Rodney Willis", "--basis", "verified", "--summary", "mid-branch merge fixture certified",
  ]).ok, true);

  const audited = gdd(f.root, ["audit", "--goal", goalId]);
  assert.equal(audited.ok, true, JSON.stringify(audited));

  // Pre-close close-check at committed HEAD permits closing without main_unrelated or sib_mid.
  const preCloseTip = commit(f.root, "chore(gdd): commit evidence before close-check");
  const preChecked = gdd(f.root, ["close-check", "--head", preCloseTip, "--branch", goalSnapshot.branch]);
  assert.equal(preChecked.ok, true, JSON.stringify(preChecked));
  assert.equal(preChecked.outcome, "permitted", JSON.stringify(preChecked));

  // Explicit --changed still includes a merged path if requested by caller.
  const dryExplicit = gdd(f.root, ["goal", "close", "--goal", goalId, "--changed", "src/main_unrelated.mjs", "--dry-run"]);
  assert.equal(dryExplicit.ok, false);
  assert.equal(dryExplicit.code, "behavior_overlap_unaddressed", JSON.stringify(dryExplicit));
  assert.deepEqual(dryExplicit.details.unaddressed.map((u) => u.behavior_id), [bMain]);

  // Normal close succeeds without waiving bMain and records only goal's own files in changed.
  const closed = gdd(f.root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const satisfiedChanged = closed.event.payload.changed;
  assert.equal(satisfiedChanged.includes("src/main_unrelated.mjs"), false, JSON.stringify(satisfiedChanged));
  assert.equal(satisfiedChanged.includes("src/sib_mid.mjs"), false, JSON.stringify(satisfiedChanged));
  assert.equal(satisfiedChanged.includes("src/app.mjs"), true, JSON.stringify(satisfiedChanged));
  const tip = commit(f.root, "close mid-branch goal");
  const checked = gdd(f.root, ["close-check", "--head", tip, "--branch", goalSnapshot.branch]);
  assert.equal(checked.ok, true, JSON.stringify(checked));
  assert.equal(checked.outcome, "permitted", JSON.stringify(checked));
});

// verifies: B-86942264, B-08bf4e79, B-889a1033
test("SC-0002: conflict-edited file stays in scope while clean sibling imports in the same merge are excluded, and unrecognized merges fail closed", () => {
  const f = setupSiblingFixture("gdd-mid-merge-sc2-", { sameDefectPerSibling: true });
  const processRoot = fileURLToPath(new URL("../", import.meta.url));
  const reporter = process.platform === "win32"
    ? new URL("../lib/node-test-reporter.mjs", import.meta.url).href
    : fileURLToPath(new URL("../lib/node-test-reporter.mjs", import.meta.url));

  write(f.root, "src/clean1.mjs", "// governs: none\nexport const c1 = 1;\n");
  write(f.root, "src/clean2.mjs", "// governs: none\nexport const c2 = 2;\n");
  write(f.root, "src/conflict.mjs", "// governs: none\nexport function conflictFn() { return 1; }\n");
  const bConflict = captureAnchoredBehavior(f.root, "conflictFn returns 1.", "src/conflict.mjs");
  write(f.root, "src/conflict.mjs", `// governs: ${bConflict}\nexport function conflictFn() { return 1; }\n`);
  write(f.root, "src/conflict.test.mjs", [
    "import test from \"node:test\";",
    "import assert from \"node:assert/strict\";",
    `// verifies: ${bConflict}`,
    "test(\"conflictFn behavior\", () => { assert.ok(true); });",
    "",
  ].join("\n"));
  assert.equal(gdd(f.root, [
    "test", "configure",
    "--pattern", "src/*.test.mjs",
    "--command", `node --test --test-reporter=${reporter} --test-name-pattern={names} {files}`,
    "--results", "node",
    "--approved-by", "Rodney Willis",
  ]).ok, true);
  const base = commit(f.root, "baseline sc2");

  git(f.root, "checkout", "--quiet", "-b", "goal/sc2", base);
  const started = gdd(f.root, [
    "goal", "start",
    "--title", "SC2 Fail Closed",
    "--outcome", "Conflict-edited and unrecognized merges stay in scope",
    "--success", "Conflict file stays in changed paths",
    ...FIXTURE_NONE,
    "--from-defect", f.dOurs,
  ]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  assert.equal(gdd(f.root, ["release", "create", "--name", "Rel 2", "--slug", "rel-2", "--goal", goalId]).ok, true);
  git(f.root, "branch", "-f", "release/rel-2", base);
  assert.equal(gdd(f.root, ["work", "add", "--goal", goalId, "--title", "Implement sc2"]).ok, true);
  assert.equal(gdd(f.root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]).ok, true);

  // Goal modifies app.mjs (ours) and conflict.mjs (creating a conflict with main).
  write(f.root, "src/app.mjs", f.renderApp({ ours: 77 }));
  commit(f.root, "goal edits app.mjs");

  git(f.root, "checkout", "--quiet", "main");
  write(f.root, "src/clean1.mjs", "// governs: none\nexport const c1 = 10;\n");
  write(f.root, "src/clean2.mjs", "// governs: none\nexport const c2 = 20;\n");
  write(f.root, "src/conflict.mjs", `// governs: ${bConflict}\nexport function conflictFn() { return 2; }\n`);
  commit(f.root, "main updates clean1, clean2, and conflict");

  // Goal merges main, leaving clean1 & clean2 untouched while manually editing conflict.mjs inside the merge commit.
  git(f.root, "checkout", "--quiet", "goal/sc2");
  git(f.root, "merge", "--no-commit", "--no-ff", "main");
  write(f.root, "src/conflict.mjs", `// governs: ${bConflict}\nexport function conflictFn() { return 99; }\n`);
  git(f.root, "add", "src/conflict.mjs");
  git(f.root, "commit", "--quiet", "--no-edit");

  // work done must exclude clean1 & clean2 while refusing behavior_overlap_unaddressed for conflict.mjs (bConflict) and app.mjs (bOurs)!
  const doneBlocked = gdd(f.root, [
    "work", "done", "--goal", goalId, "--node", "WORK-0001",
    "--satisfies", "SC-0001", "--claim", "Edited ours and resolved merge conflict",
  ]);
  assert.equal(doneBlocked.ok, false, JSON.stringify(doneBlocked));
  assert.equal(doneBlocked.code, "behavior_overlap_unaddressed", JSON.stringify(doneBlocked));
  assert.equal(doneBlocked.details.changed.includes("src/clean1.mjs"), false, JSON.stringify(doneBlocked.details.changed));
  assert.equal(doneBlocked.details.changed.includes("src/clean2.mjs"), false, JSON.stringify(doneBlocked.details.changed));
  assert.equal(doneBlocked.details.changed.includes("src/conflict.mjs"), true, JSON.stringify(doneBlocked.details.changed));
  assert.equal(doneBlocked.details.changed.includes("src/app.mjs"), true, JSON.stringify(doneBlocked.details.changed));

  // Targeted test selection must include conflict.test.mjs because conflict.mjs was manually edited in the merge.
  const { selection: sel } = probeTargetedSelection(f.root, processRoot, goalId);
  assert.equal(sel.tests.some((t) => t.path === "src/conflict.test.mjs"), true, JSON.stringify(sel.tests));
});

// verifies: B-86942264, B-08bf4e79, B-889a1033
test("SC-0002 (FIND-0001): two-sibling --ours conflict resolution on a previously merged shared file stays in committedChangedPaths and goalChangedPaths", () => {
  const f = setupSiblingFixture("gdd-mid-merge-sib-ours-", { sameDefectPerSibling: true });
  const processRoot = fileURLToPath(new URL("../", import.meta.url));
  const reporter = process.platform === "win32"
    ? new URL("../lib/node-test-reporter.mjs", import.meta.url).href
    : fileURLToPath(new URL("../lib/node-test-reporter.mjs", import.meta.url));

  write(f.root, "src/shared_sib.mjs", "// governs: none\nexport function sharedSib() { return 1; }\n");
  const bShared = captureAnchoredBehavior(f.root, "sharedSib returns 1.", "src/shared_sib.mjs");
  write(f.root, "src/shared_sib.mjs", `// governs: ${bShared}\nexport function sharedSib() { return 1; }\n`);
  write(f.root, "src/shared_sib.test.mjs", [
    "import test from \"node:test\";",
    "import assert from \"node:assert/strict\";",
    `// verifies: ${bShared}`,
    "test(\"sharedSib behavior\", () => { assert.ok(true); });",
    "",
  ].join("\n"));
  assert.equal(gdd(f.root, [
    "test", "configure",
    "--pattern", "src/*.test.mjs",
    "--command", `node --test --test-reporter=${reporter} --test-name-pattern={names} {files}`,
    "--results", "node",
    "--approved-by", "Rodney Willis",
  ]).ok, true);
  const base = commit(f.root, "baseline sibling ours");

  const sib1 = createSatisfiedSiblingBranch(f.root, "goal/sib-a", base, f.d1, {
    title: "Sibling A",
    onChange: () => {
      write(f.root, "src/shared_sib.mjs", `// governs: ${bShared}\nexport function sharedSib() { return 10; }\n`);
      write(f.root, "src/sib_a_only.mjs", "// governs: none\nexport const sibA = 1;\n");
    },
    onRecord: (goalId) => {
      assert.equal(gdd(f.root, ["behavior", "amend", "--goal", goalId, "--behavior", bShared, "--statement", "sharedSib returns 10."]).ok, true);
    },
  });

  const sib2 = createSatisfiedSiblingBranch(f.root, "goal/sib-b", base, f.d1, {
    title: "Sibling B",
    onChange: () => {
      write(f.root, "src/shared_sib.mjs", `// governs: ${bShared}\nexport function sharedSib() { return 20; }\n`);
    },
    onRecord: (goalId) => {
      assert.equal(gdd(f.root, ["behavior", "amend", "--goal", goalId, "--behavior", bShared, "--statement", "sharedSib returns 20."]).ok, true);
    },
  });

  git(f.root, "checkout", "--quiet", "-b", "goal/ours-sib-ours", base);
  const started = gdd(f.root, [
    "goal", "start",
    "--title", "Two Sibling Ours Conflict",
    "--outcome", "Resolving a second sibling conflict with --ours keeps the overridden file in scope",
    "--success", "shared_sib stays in changed paths",
    ...FIXTURE_NONE,
    "--from-defect", f.dOurs,
  ]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  assert.equal(gdd(f.root, ["release", "create", "--name", "Rel Sib Ours", "--slug", "rel-sib-ours", "--goal", goalId]).ok, true);
  git(f.root, "branch", "-f", "release/rel-sib-ours", base);
  assert.equal(gdd(f.root, ["work", "add", "--goal", goalId, "--title", "Implement ours"]).ok, true);
  assert.equal(gdd(f.root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]).ok, true);

  write(f.root, "src/app.mjs", f.renderApp({ ours: 88 }));
  commit(f.root, "goal edits app.mjs");

  // Merge sib1 cleanly first, then merge sib2 resolving the conflict on shared_sib.mjs with --ours.
  git(f.root, "merge", "--no-ff", "--quiet", "-m", "merge sib1", sib1.branchName);
  let conflicted = false;
  try {
    git(f.root, "merge", "--no-ff", "--quiet", sib2.branchName);
  } catch {
    conflicted = true;
  }
  assert.equal(conflicted, true);
  git(f.root, "checkout", "--theirs", "--", ".gdd/behaviors");
  git(f.root, "checkout", "--ours", "--", "src/shared_sib.mjs");
  git(f.root, "add", ".gdd/behaviors", "src/shared_sib.mjs");
  git(f.root, "commit", "--quiet", "--no-edit");

  const doneBlocked = gdd(f.root, [
    "work", "done", "--goal", goalId, "--node", "WORK-0001",
    "--satisfies", "SC-0001", "--claim", "Resolved sibling conflict using --ours",
  ]);
  assert.equal(doneBlocked.ok, false, JSON.stringify(doneBlocked));
  assert.equal(doneBlocked.code, "behavior_overlap_unaddressed", JSON.stringify(doneBlocked));
  assert.equal(doneBlocked.details.changed.includes("src/shared_sib.mjs"), true, JSON.stringify(doneBlocked.details.changed));
  assert.equal(doneBlocked.details.changed.includes("src/sib_a_only.mjs"), false, JSON.stringify(doneBlocked.details.changed));

  const { changed, selection } = probeTargetedSelection(f.root, processRoot, goalId);
  assert.equal(changed.includes("src/shared_sib.mjs"), true, JSON.stringify(changed));
  assert.equal(changed.includes("src/sib_a_only.mjs"), false, JSON.stringify(changed));
  assert.equal(selection.tests.some((t) => t.path === "src/shared_sib.test.mjs"), true, JSON.stringify(selection.tests));
});
