// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { FIXTURE_NONE, controller, processRoot, gdd, workspace, GOAL, fixtureDefectBehavior, startGoal, satisfyCertificationCloseChecks, draft, captureBehavior, goalsSnapshot } from "./gdd-fixture.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { EVIDENCE_KINDS } from "../lib/transitions.mjs";
import { INDEPENDENT_EVIDENCE_KINDS } from "../lib/survey.mjs";
import { fingerprint } from "../lib/core.mjs";
import { fileURLToPath } from "node:url";
import { isPackedFile, unpackRecord } from "../lib/run-pack.mjs";
import { declarationsDigest } from "../lib/anchors.mjs";
import { repoKind } from "../lib/bundle.mjs";
import { narrowBehaviorOverlap } from "../lib/narrowing.mjs";

/**
 * The fixture the behavior-evidence audit needs: a goal preserving two
 * behaviors, one proved by the implementing agent's own test and one proved by
 * an independent review, so the two sides of `meets_bar` are both present and
 * the row for each names the evidence that actually satisfied it.
 */
function preservingGoal(root) {
  const selfGraded = captureBehavior(root, "A rate-limited client receives 429 within three requests.",
    ["--applies-to", "src/api/limiter.ts"]);
  const reviewed = captureBehavior(root, "Session cookie rotates on privilege escalation.",
    ["--applies-to", "src/api/session.ts"], "2026-08-16T09:05:00Z");
  const goal = startGoal(root, ["--preserves", selfGraded.behavior_id, "--preserves", reviewed.behavior_id]);
  const constraints = JSON.parse(readFileSync(join(root, `.gdd/goals/${goal.goal_id}/goal.json`), "utf8")).constraints;
  const constraintFor = (behaviorId) => constraints.find((item) => item.behavior_id === behaviorId).id;
  return {
    goalId: goal.goal_id,
    selfGraded: { behavior_id: selfGraded.behavior_id, constraint_id: constraintFor(selfGraded.behavior_id) },
    reviewed: { behavior_id: reviewed.behavior_id, constraint_id: constraintFor(reviewed.behavior_id) },
  };
}

// verifies: B-06d43d7c
test("audit --behavior-evidence reports the kind of evidence that satisfied each preserved behavior, and whether it is independent", () => {
  const root = workspace();
  const fixture = preservingGoal(root);

  // Nothing is satisfied yet, so nothing is a row: the question "what kind of
  // evidence satisfied this" has no answer until something did.
  assert.deepEqual(gdd(root, ["audit", "--behavior-evidence"]).behavior_evidence, []);

  gdd(root, ["evidence", "record", "--subject", fixture.selfGraded.constraint_id, "--kind", "test", "--verdict", "pass",
    "--summary", "the third request returns 429", "--reference", "test/limiter"]);
  gdd(root, ["evidence", "record", "--subject", fixture.reviewed.constraint_id, "--kind", "independent_review",
    "--verdict", "pass", "--summary", "rotation confirmed by a reviewer who did not write it"]);

  const rows = gdd(root, ["audit", "--behavior-evidence"]).behavior_evidence;
  assert.equal(rows.length, 2, JSON.stringify(rows));

  const selfGraded = rows.find((row) => row.behavior_id === fixture.selfGraded.behavior_id);
  assert.equal(selfGraded.goal_id, fixture.goalId);
  assert.equal(selfGraded.constraint_id, fixture.selfGraded.constraint_id);
  assert.match(selfGraded.evidence_id, /^EVD-/);
  assert.equal(selfGraded.kind, "test");
  assert.equal(selfGraded.meets_bar, false, "a test the implementing agent wrote is not independent of the claim it checks");

  const reviewed = rows.find((row) => row.behavior_id === fixture.reviewed.behavior_id);
  assert.equal(reviewed.kind, "independent_review");
  assert.equal(reviewed.meets_bar, true);

  // The bar is the survey's list, not a second copy of it: every kind in
  // INDEPENDENT_EVIDENCE_KINDS reads true and nothing else does.
  for (const kind of EVIDENCE_KINDS) {
    const probeRoot = workspace();
    const probe = preservingGoal(probeRoot);
    const extra = kind === "certification"
      ? ["--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified"]
      : [];
    gdd(probeRoot, ["evidence", "record", "--subject", probe.selfGraded.constraint_id, "--kind", kind,
      "--verdict", "pass", "--summary", `observed under ${kind}`, "--reference", "test/probe", ...extra]);
    const row = gdd(probeRoot, ["audit", "--behavior-evidence"]).behavior_evidence
      .find((item) => item.constraint_id === probe.selfGraded.constraint_id);
    assert.ok(row, `--kind ${kind} produced no row`);
    assert.equal(row.meets_bar, INDEPENDENT_EVIDENCE_KINDS.includes(kind),
      `--kind ${kind} disagrees with INDEPENDENT_EVIDENCE_KINDS, which is the one list the bar is allowed to read`);
  }
});

// verifies: B-951317f9
test("evidence on a preservation constraint stores the digest of the declarations anchored to its behavior", () => {
  const root = workspace();
  const behavior = captureBehavior(root, "A rate-limited client receives 429 within three requests.",
    ["--applies-to", "src/api/limiter.ts"]);
  const id = behavior.behavior_id;
  const source = `// governs: ${id}\nexport function limit(): number {\n  return 3;\n}\n\n// governs: none\nexport function label(): string {\n  return "limiter";\n}\n`;
  mkdirSync(join(root, "src/api"), { recursive: true });
  const writeSource = (text) => writeFileSync(join(root, "src/api/limiter.ts"), text);
  writeSource(source);
  const goal = startGoal(root, ["--preserves", id]);
  const goalJson = JSON.parse(readFileSync(join(root, `.gdd/goals/${goal.goal_id}/goal.json`), "utf8"));
  const constraintId = goalJson.constraints.find((item) => item.behavior_id === id).id;
  // New evidence is stored under the normalized form, tagged `sha256+lf:`.
  const expected = () => declarationsDigest(id, ["src/api/limiter.ts"], () => readFileSync(join(root, "src/api/limiter.ts"), "utf8"), "normalized");
  // Each observation is worded apart: the same command twice in a row is a replay, not a second record.
  let observation = 0;
  const record = (subject, extra = []) => gdd(root, ["evidence", "record", "--subject", subject, "--kind", "test", "--verdict", "pass",
    "--summary", `the third request returns 429 (observation ${observation += 1})`, ...extra]);
  const latestOn = (subject) => JSON.parse(readFileSync(join(root, `.gdd/goals/${goal.goal_id}/graph.json`), "utf8")).nodes
    .filter((node) => node.type === "evidence" && node.attributes.subject_id === subject).at(-1);

  record(constraintId);
  const first = latestOn(constraintId).attributes.declarations_digest;
  assert.match(first, /^sha256\+lf:[0-9a-f]{64}$/);
  assert.equal(first, expected());

  // Editing a declaration that does not decide the behavior leaves the digest where it was.
  writeSource(source.replace("\"limiter\"", "\"rate limiter\""));
  record(constraintId);
  assert.equal(latestOn(constraintId).attributes.declarations_digest, first);

  // Editing the anchored declaration moves it.
  writeSource(source.replace("return 3;", "return 4;"));
  record(constraintId);
  const moved = latestOn(constraintId).attributes.declarations_digest;
  assert.notEqual(moved, first);
  assert.equal(moved, expected());

  // Only a constraint that binds a behavior is digested.
  const criterionId = goalJson.success[0].id;
  record(criterionId);
  assert.equal(latestOn(criterionId).attributes.declarations_digest, undefined);

  // The controller computes the digest; --attr cannot supply one.
  const forged = record(constraintId, ["--attr", "declarations_digest=sha256:forged"]);
  assert.equal(forged.code, "reserved_attribute", JSON.stringify(forged));
  assert.equal(latestOn(constraintId).attributes.declarations_digest, moved);

  // With no git repository there is no commit to bind to: the evidence is recorded without a digest.
  rmSync(join(root, ".git"), { recursive: true, force: true });
  const unbound = record(constraintId);
  assert.equal(unbound.ok, true, JSON.stringify(unbound));
  assert.equal(latestOn(constraintId).attributes.declarations_digest, undefined);
});

/**
 * Which evidence a row reports, not just what it says about it. Selecting the
 * subject's *current belief* rather than its last recorded observation is the
 * half of the audit that can be wrong silently: a row that reads an overturned
 * or ruled-out node still looks like a well-formed row, and the direction of
 * the error is the dangerous one — a superseded independent review reported as
 * the thing that preserved the behavior overstates independence in exactly the
 * way the worklist exists to detect.
 */
// verifies: B-06d43d7c
test("audit --behavior-evidence names the evidence that currently satisfies the constraint, not the last one recorded", () => {
  const root = workspace();
  const fixture = preservingGoal(root);

  // A pass a later fail has overturned is not a satisfied constraint. Reading
  // the latest node without checking its verdict would report the fail's own
  // kind as what preserved the behavior.
  gdd(root, ["evidence", "record", "--subject", fixture.selfGraded.constraint_id, "--kind", "test", "--verdict", "pass",
    "--summary", "the third request returns 429", "--reference", "test/limiter"], { now: "2026-08-17T09:00:00Z" });
  gdd(root, ["evidence", "record", "--subject", fixture.selfGraded.constraint_id, "--kind", "independent_review",
    "--verdict", "fail", "--summary", "a reviewer found the fourth request still succeeds"], { now: "2026-08-17T10:00:00Z" });

  assert.deepEqual(
    gdd(root, ["audit", "--behavior-evidence"]).behavior_evidence, [],
    "a constraint whose current belief is a fail has not been satisfied, so it is not a row",
  );

  // An inadmissible later observation is not the current belief either, and a
  // ruled-out independent review must not be read as independence the claim
  // does not have.
  const admissible = gdd(root, ["evidence", "record", "--subject", fixture.reviewed.constraint_id, "--kind", "test",
    "--verdict", "pass", "--summary", "rotation asserted by the test the implementer wrote", "--reference", "test/session"],
  { now: "2026-08-17T09:05:00Z" });
  const ruledOut = gdd(root, ["evidence", "record", "--subject", fixture.reviewed.constraint_id,
    "--kind", "independent_review", "--verdict", "pass", "--summary", "rotation confirmed against the branch under review"],
  { now: "2026-08-17T10:05:00Z" });
  gdd(root, ["evidence", "inadmissible", "--goal", fixture.goalId, "--node", ruledOut.event.payload.node_id,
    "--reason", "the reviewer read a branch that never contained the change"]);

  const rows = gdd(root, ["audit", "--behavior-evidence"]).behavior_evidence;
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0].constraint_id, fixture.reviewed.constraint_id);
  assert.equal(rows[0].evidence_id, admissible.event.payload.node_id,
    "the row must name the admissible observation, not the later one ruled out");
  assert.equal(rows[0].kind, "test");
  assert.equal(rows[0].meets_bar, false);
});

// verifies: B-06d43d7c, B-27287810
test("audit --behavior-evidence tells a null digest (no subject) from a missing digest field", () => {
  const root = workspace();
  const fixture = preservingGoal(root);
  // The reviewed behavior's path holds a file; the self-graded one's matches none.
  mkdirSync(join(root, "src/api"), { recursive: true });
  writeFileSync(join(root, "src/api/session.ts"), "export const rotate = true;\n");
  const noSubject = gdd(root, ["evidence", "record", "--subject", fixture.selfGraded.constraint_id, "--kind", "test",
    "--verdict", "pass", "--summary", "the third request returns 429", "--reference", "test/limiter"]);
  gdd(root, ["evidence", "record", "--subject", fixture.reviewed.constraint_id, "--kind", "test",
    "--verdict", "pass", "--summary", "rotation asserted", "--reference", "test/session"]);
  const digestOf = (rows, constraintId) => rows.find((row) => row.constraint_id === constraintId).digest;
  let rows = gdd(root, ["audit", "--behavior-evidence"]).behavior_evidence;
  assert.equal(digestOf(rows, fixture.selfGraded.constraint_id), "no_subject", JSON.stringify(rows));
  assert.equal(digestOf(rows, fixture.reviewed.constraint_id), "recorded", JSON.stringify(rows));

  // Evidence from before the field existed carries no declarations_digest at
  // all, and a stored value of no recognized form is named as such, not guessed.
  const graphFile = join(root, `.gdd/goals/${fixture.goalId}/graph.json`);
  const graph = JSON.parse(readFileSync(graphFile, "utf8"));
  for (const node of graph.nodes) {
    if (node.attributes?.subject_id === fixture.selfGraded.constraint_id) {
      assert.equal(node.id, noSubject.event.payload.node_id);
      assert.equal(node.attributes.declarations_digest, null);
      delete node.attributes.declarations_digest;
      delete node.attributes.digest_subject;
    }
    if (node.attributes?.subject_id === fixture.reviewed.constraint_id) node.attributes.declarations_digest = 7;
  }
  writeFileSync(graphFile, `${JSON.stringify(graph, null, 2)}\n`);
  rows = gdd(root, ["audit", "--behavior-evidence"]).behavior_evidence;
  assert.equal(digestOf(rows, fixture.selfGraded.constraint_id), "missing", JSON.stringify(rows));
  assert.equal(digestOf(rows, fixture.reviewed.constraint_id), "unrecognized", JSON.stringify(rows));
});

// verifies: B-eeff2123, B-06d43d7c
test("audit --behavior-evidence writes nothing, refuses nothing, and reports only behavior-bound constraints", () => {
  const root = workspace();
  const fixture = preservingGoal(root);
  gdd(root, ["evidence", "record", "--subject", fixture.selfGraded.constraint_id, "--kind", "test", "--verdict", "pass",
    "--summary", "the third request returns 429", "--reference", "test/limiter"]);
  // CON-0001 is the goal's own written constraint, carrying no behavior_id.
  gdd(root, ["evidence", "record", "--subject", "CON-0001", "--kind", "test", "--verdict", "pass",
    "--summary", "the dependency manifest is unchanged", "--reference", "test/deps"]);

  const before = goalsSnapshot(root);
  const behaviorsBefore = readdirSync(join(root, ".gdd/behaviors")).sort()
    .map((name) => readFileSync(join(root, ".gdd/behaviors", name), "utf8"));

  const result = gdd(root, ["audit", "--behavior-evidence"]);
  assert.equal(result.ok, true, "a worklist of self-graded preservations is the finding, not a failure");
  assert.equal(result.status, 0, "a read that refuses nothing must exit 0 whatever it found");

  const constraintIds = result.behavior_evidence.map((row) => row.constraint_id);
  assert.ok(constraintIds.includes(fixture.selfGraded.constraint_id));
  assert.ok(!constraintIds.includes("CON-0001"), "a constraint carrying no behavior_id preserves no behavior and is not a row");

  assert.deepEqual(goalsSnapshot(root), before, "the audit must not touch a single byte of goal state");
  assert.deepEqual(
    readdirSync(join(root, ".gdd/behaviors")).sort().map((name) => readFileSync(join(root, ".gdd/behaviors", name), "utf8")),
    behaviorsBefore,
    "the audit must not touch the catalog it reads",
  );

  // The completion audit is the other question and still answers it: asking
  // for the worklist must not turn a failing goal into a passing one.
  const completion = gdd(root, ["audit"]);
  assert.equal(completion.ok, false);
  assert.equal(completion.behavior_evidence, undefined);
  assert.ok(Array.isArray(completion.goals));
});

// verifies: B-06d43d7c
test("audit --behavior-evidence surveys every goal by default and narrows with --goal, including finished ones", () => {
  const root = workspace();
  const fixture = preservingGoal(root);
  gdd(root, ["evidence", "record", "--subject", fixture.selfGraded.constraint_id, "--kind", "test", "--verdict", "pass",
    "--summary", "the third request returns 429", "--reference", "test/limiter"]);
  gdd(root, ["evidence", "record", "--subject", fixture.reviewed.constraint_id, "--kind", "independent_review",
    "--verdict", "pass", "--summary", "rotation confirmed by a reviewer who did not write it"]);
  gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--verdict", "pass",
    "--summary", "abusive clients receive 429 within three requests, observed", "--reference", "test/limiter"]);
  gdd(root, ["evidence", "record", "--subject", "CON-0001", "--kind", "test", "--verdict", "pass",
    "--summary", "the dependency manifest is unchanged", "--reference", "test/deps"]);
  satisfyCertificationCloseChecks(root, fixture.goalId);
  assert.equal(gdd(root, ["goal", "close", "--goal", fixture.goalId]).ok, true);

  // A frozen graph is the interesting case, not an excluded one: what a
  // finished goal proved, and with what kind of evidence, is exactly the
  // accumulated history this worklist exists to survey.
  const afterClose = gdd(root, ["audit", "--behavior-evidence"]).behavior_evidence;
  assert.equal(afterClose.length, 2, JSON.stringify(afterClose));

  // A fresh defect root: closing the goal above cleared the shared fixture
  // defect, and --from-defect refuses a behavior that is no longer false.
  const openDefect = captureBehavior(root, "A rotated cookie is still accepted.",
    ["--defect", "it should be rejected"], "2026-08-19T09:00:00Z");
  const second = gdd(root, ["goal", "start", "--title", "Rotate the session cookie",
    "--outcome", "Sessions are not reusable after privilege escalation",
    "--success", "a rotated cookie is rejected", ...FIXTURE_NONE, "--from-defect", openDefect.behavior_id],
  { now: "2026-08-20T09:00:00Z" });
  assert.equal(second.ok, true, JSON.stringify(second));

  assert.deepEqual(
    gdd(root, ["audit", "--behavior-evidence", "--goal", second.goal_id]).behavior_evidence,
    [],
    "a goal preserving nothing contributes no rows",
  );
  assert.equal(gdd(root, ["audit", "--behavior-evidence", "--goal", fixture.goalId]).behavior_evidence.length, 2);
  assert.equal(gdd(root, ["audit", "--behavior-evidence"]).behavior_evidence.length, 2,
    "the default is every goal, not the selected one");
});

// verifies: B-8d4fc5be, B-0136909c, B-9d84f494
test("release verify executes the integration suite and refuses producer verdicts", () => {
  const root = workspace();
  const started = startGoal(root);
  assert.equal(started.ok, true, JSON.stringify(started));
  gdd(root, ["evidence", "record", "--goal", GOAL, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Fixture passed"]);
  gdd(root, ["evidence", "record", "--goal", GOAL, "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "Fixture passed"]);
  satisfyCertificationCloseChecks(root, GOAL);
  assert.equal(gdd(root, ["goal", "close", "--goal", GOAL]).ok, true);
  const release = gdd(root, ["release", "create", "--name", "Integration execution", "--goal", GOAL]).release_id;
  mkdirSync(join(root, "test"), { recursive: true });
  writeFileSync(join(root, "test/integration.test.mjs"), "import test from 'node:test';\n// verifies: none -- Integration execution fixture without a behavior claim\ntest('integration works', () => {});\n");
  const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
  assert.equal(gdd(root, ["test", "configure", "--pattern", "test/**", "--command", `node --test --test-reporter='${reporter}' {files}`, "--results", "node", "--approved-by", "tester"]).ok, true);
  const git = (...args) => {
    const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "merged fixture");
  const invoke = (flags = []) => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "release", "verify", "--release", release, "--summary", "Integration suite", ...flags]), { encoding: "utf8", env });
    assert.ok(result.stdout, result.stderr);
    return JSON.parse(result.stdout);
  };
  for (const verdict of ["pass", "fail", "unknown"]) assert.equal(invoke(["--verdict", verdict]).code, "invalid_value");
  // An unlanded member refuses before the suite: no test-run record is written.
  for (const flags of [["--dry-run"], []]) {
    const unlanded = invoke(flags);
    assert.equal(unlanded.code, "member_not_landed", JSON.stringify(unlanded));
    assert.deepEqual(unlanded.details.goal_ids, [GOAL]);
    assert.equal(existsSync(join(root, ".gdd/test-runs")), false, "no whole-suite run starts for an unlanded member");
  }
  git("checkout", "-qb", JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8")).integration_branch);
  const landed = gdd(root, ["goal", "land", "--goal", GOAL]);
  assert.equal(landed.ok, true, JSON.stringify(landed));
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "landed fixture");
  const head = git("rev-parse", "HEAD");
  const graphPath = join(root, `.gdd/goals/${GOAL}/graph.json`);
  const graph = readFileSync(graphPath, "utf8");
  const preview = invoke(["--dry-run"]);
  assert.equal(preview.dry_run, true, JSON.stringify(preview));
  const before = existsSync(join(root, ".gdd/test-runs")) ? readdirSync(join(root, ".gdd/test-runs")) : [];
  const result = invoke();
  assert.equal(result.ok, true, JSON.stringify(result));
  const entry = result.release.composition_evidence.at(-1);
  assert.equal(entry.full_run.source, "gdd");
  assert.equal(entry.full_run.commit, head);
  assert.equal(entry.verdict, "pass");
  assert.equal(entry.counts.pass, 1);
  assert.equal(entry.counts.fail, 0);
  const record = [JSON.parse(readFileSync(join(root, `.gdd/test-runs/${entry.full_run.id_or_url}.json`), "utf8"))].map(stored => isPackedFile(stored) ? unpackRecord(stored) : stored)[0];
  assert.equal(record.groups[0].invocations[0].instances[0].title, "integration works");
  assert.equal(readFileSync(graphPath, "utf8"), graph, "verification does not recertify members");
  const after = readdirSync(join(root, ".gdd/test-runs"));
  assert.ok(after.length > before.length);
  assert.equal(invoke().replayed, true);
  assert.deepEqual(readdirSync(join(root, ".gdd/test-runs")), after, "replay runs no tests");
  writeFileSync(join(root, "test/integration.test.mjs"), "import test from 'node:test';\n// verifies: none -- Integration execution fixture without a behavior claim\ntest('unrouted integration failure', () => { throw new Error('broken'); });\n");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "integration failure");
  const failed = invoke(["--operation-id", "new-integration-failure"]);
  assert.equal(failed.ok, true, JSON.stringify(failed));
  assert.equal(failed.release.composition_evidence.at(-1).counts.fail, 1);
  assert.deepEqual(failed.release.composition_evidence.at(-1).failing_names, ["unrouted integration failure"]);
  assert.ok(Array.isArray(failed.release.findings), "unrouted failures have release findings");
  assert.equal(failed.release.findings.at(-1).owner, "person");
  assert.equal(failed.release.findings.at(-1).blocking, true);
});

// verifies: B-a8eeb99f, B-df3289b9, B-8d4fc5be
test("release verify restates wording a release member amended and refuses any other stale quote before the suite", () => {
  const root = workspace();
  const started = startGoal(root);
  assert.equal(started.ok, true, JSON.stringify(started));
  gdd(root, ["evidence", "record", "--goal", GOAL, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Fixture passed"]);
  gdd(root, ["evidence", "record", "--goal", GOAL, "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "Fixture passed"]);
  satisfyCertificationCloseChecks(root, GOAL);
  assert.equal(gdd(root, ["goal", "close", "--goal", GOAL]).ok, true);
  const release = gdd(root, ["release", "create", "--name", "Wording reconcile", "--goal", GOAL]).release_id;
  mkdirSync(join(root, "test"), { recursive: true });
  writeFileSync(join(root, "test/integration.test.mjs"), "import test from 'node:test';\n// verifies: none -- Wording reconcile fixture without a behavior claim\ntest('integration works', () => {});\n");
  const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
  assert.equal(gdd(root, ["test", "configure", "--pattern", "test/**", "--command", `node --test --test-reporter='${reporter}' {files}`, "--results", "node", "--approved-by", "tester"]).ok, true);
  // An in-flight goal arriving by merge quotes the old sentences of two
  // behaviors the release member amended on the other side of that merge.
  // Two on one goal: each restatement on that goal has to be written, not
  // taken for a replay of the one before it.
  const kept = gdd(root, ["behavior", "capture", "--statement", "Old wording of the kept rule.", "--applies-to", "test/kept.ts"]);
  assert.equal(kept.ok, true, JSON.stringify(kept));
  const second = gdd(root, ["behavior", "capture", "--statement", "Old wording of the second rule.", "--applies-to", "test/second.ts"]);
  assert.equal(second.ok, true, JSON.stringify(second));
  const other = gdd(root, ["goal", "start", "--title", "Merged in flight", "--outcome", "it moves", "--success", "criterion holds",
    ...FIXTURE_NONE, "--legacy-source", "fixture", "--approved-by", "Test Approver", "--preserves", kept.behavior_id, "--preserves", second.behavior_id]);
  assert.equal(other.ok, true, JSON.stringify(other));
  const amend = (amendedBy) => {
    for (const [id, statement] of [[kept.behavior_id, "New wording of the kept rule."], [second.behavior_id, "New wording of the second rule."]]) {
      const behaviorPath = join(root, `.gdd/behaviors/${id}.json`);
      const record = JSON.parse(readFileSync(behaviorPath, "utf8"));
      writeFileSync(behaviorPath, JSON.stringify({ ...record, statement, amended_by: amendedBy }, null, 2) + "\n");
    }
  };
  const git = (...args) => {
    const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const commitAll = (message) => {
    git("add", ".");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", message);
  };
  // A process_source workspace runs validate.mjs --ci as a release gate, which
  // compares the same wording; the restatement has to precede that gate.
  writeFileSync(join(root, ".gdd-source.json"), JSON.stringify({ process_source: "fixture" }));
  assert.equal(gdd(root, ["surfaces", "build"]).ok, true);
  commitAll("merged fixture");
  git("checkout", "-qb", JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8")).integration_branch);
  assert.equal(gdd(root, ["goal", "land", "--goal", GOAL]).ok, true);
  const invoke = (flags = []) => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "release", "verify", "--release", release, "--summary", "Wording reconcile", ...flags]), { encoding: "utf8", env });
    assert.ok(result.stdout, result.stderr);
    return JSON.parse(result.stdout);
  };
  const otherGoal = join(root, `.gdd/goals/${other.goal_id}/goal.json`);
  const quoted = (behaviorId = kept.behavior_id) => JSON.parse(readFileSync(otherGoal, "utf8")).constraints.find(item => item.behavior_id === behaviorId).statement;

  // Amended by a goal outside the release: refuse before any run, write nothing.
  amend(["GOAL-2026-08-somebody-else"]);
  commitAll("unrelated amendment");
  for (const flags of [["--dry-run"], []]) {
    const refused = invoke(flags);
    assert.equal(refused.code, "constraint_wording_stale", JSON.stringify(refused));
    assert.deepEqual(refused.details.mismatches.map(item => [item.goal_id, item.behavior_id, item.kind]).sort(),
      [[other.goal_id, kept.behavior_id, "differs"], [other.goal_id, second.behavior_id, "differs"]].sort());
    assert.equal(existsSync(join(root, ".gdd/test-runs")), false, "no whole-suite run starts for a stale quote");
    assert.equal(quoted(), "Old wording of the kept rule.");
  }

  // Amended by the release member: restated without --approved-by, then verified.
  amend([GOAL]);
  commitAll("member amendment");
  const preview = invoke(["--dry-run"]);
  assert.equal(preview.dry_run, true, JSON.stringify(preview));
  assert.deepEqual(preview.restated.map(item => [item.goal_id, item.behavior_id, item.amended_by]).sort(),
    [[other.goal_id, kept.behavior_id, GOAL], [other.goal_id, second.behavior_id, GOAL]].sort());
  assert.equal(quoted(), "Old wording of the kept rule.", "a dry run restates nothing");
  const verified = invoke();
  assert.equal(verified.ok, true, JSON.stringify(verified));
  assert.equal(quoted(), "New wording of the kept rule.");
  assert.equal(quoted(second.behavior_id), "New wording of the second rule.");
  const recorded = JSON.parse(readFileSync(join(root, `.gdd/releases/${release}.json`), "utf8")).composition_evidence.at(-1);
  const gate = recorded.gates.find(item => item.name === "validate.mjs --ci");
  assert.ok(gate, JSON.stringify(recorded.gates));
  assert.doesNotMatch(gate.detail, /differently from the catalog/);
  assert.equal(gate.verdict, "pass", gate.detail);
  const events = readFileSync(join(root, `.gdd/goals/${other.goal_id}/events.jsonl`), "utf8").trim().split("\n").map(line => JSON.parse(line));
  const restated = events.filter(event => event.type === "constraint.restated");
  assert.equal(restated.length, 1, "one restatement event per goal");
  assert.deepEqual(restated[0].payload.restated.map(item => [item.behavior_id, item.amended_by]).sort(),
    [[kept.behavior_id, GOAL], [second.behavior_id, GOAL]].sort());
  assert.equal(JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8")).status, "satisfied", "a closed member keeps its own wording");
  const consistency = spawnSync(process.execPath, [join(processRoot, "validators/validate.mjs"), "--process-root", processRoot.replace(/\/$/, ""), "--workspace", root, "--all", "--allow-empty"], { encoding: "utf8" });
  assert.doesNotMatch(consistency.stdout + consistency.stderr, /differently from the catalog/);
});

// verifies: B-8d4fc5be, B-0136909c
test("a release re-checks its goals before deploying and proves the composition before it is ready", () => {
  const root = workspace();
  // Every step is pinned: the composition claim is compared against the last
  // change to each grouped goal, so an unpinned close would date the goal
  // after the claim and the staleness check would fire on the wrong thing.
  const satisfied = (title, now) => {
    // A fresh defect per goal, not the shared workspace fixture: this helper
    // closes every goal it creates, and a shared defect resolved by the first
    // close would refuse --from-defect on the second with no_defect.
    const slug = title.replace(/\s+/g, "-").toLowerCase();
    const defect = gdd(root, ["behavior", "capture", "--statement", `${title} fixture behaviour.`,
      "--applies-to", `test/${slug}.ts`, "--defect", "fixture defect for this goal only"], { now });
    const id = gdd(root, ["goal", "start", "--title", title, "--outcome", `${title} is observable`,
      "--success", "the criterion holds", ...FIXTURE_NONE, "--from-defect", defect.behavior_id], { now }).goal_id;
    gdd(root, ["evidence", "record", "--goal", id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "observed"], { now });
    satisfyCertificationCloseChecks(root, id, { now });
    gdd(root, ["goal", "close", "--goal", id], { now });
    return id;
  };
  const first = satisfied("First thing", "2026-08-16T09:00:00Z");
  const second = satisfied("Second thing", "2026-08-16T09:05:00Z");
  const release = gdd(root, ["release", "create", "--name", "August hardening", "--goal", first, "--goal", second], { now: "2026-08-16T09:10:00Z" });

  // Two goals proved their criteria on their own branches; nothing has yet
  // asserted they hold side by side.
  const unproven = gdd(root, ["release", "ready", "--release", release.release_id]);
  assert.equal(unproven.ok, false);
  assert.equal(unproven.code, "composition_unverified");

  // A recorded observation is not automatically a passing one.
  gdd(root, ["release", "verify", "--release", release.release_id,
    "--summary", "the two goals conflict on startup", "--verdict", "fail"], { now: "2026-08-16T09:30:00Z" });
  assert.equal(gdd(root, ["release", "ready", "--release", release.release_id]).code, "composition_unverified");

  const verified = gdd(root, ["release", "verify", "--release", release.release_id,
    "--summary", "both goals built and exercised together on the merged baseline",
    "--verdict", "pass", "--reference", "ci-run-4821"], { now: "2026-08-16T09:40:00Z" });
  assert.equal(verified.ok, true);
  const recorded = JSON.parse(readFileSync(join(root, ".gdd/releases", `${release.release_id}.json`), "utf8")).composition_evidence;
  assert.equal(recorded.length, 2);
  assert.deepEqual(recorded[1].references, ["ci-run-4821"]);
  assert.equal(recorded[1].recorded_by, "tester");
  assert.equal(gdd(root, ["release", "ready", "--release", release.release_id], { now: "2026-08-16T09:50:00Z" }).ok, true);

  // The grouping was assembled while both goals passed. One regresses after.
  gdd(root, ["invalidate", "--goal", first, "--node", "SC-0001", "--reason", "the criterion was restated upstream"], { now: "2026-08-16T10:00:00Z" });
  const stale = gdd(root, ["release", "deploy", "--release", release.release_id, "--approved-by", "Rodney"]);
  assert.equal(stale.ok, false);
  assert.equal(stale.code, "release_no_longer_satisfied");
  assert.deepEqual(stale.details.stale.map((item) => item.goal_id), [first]);

  // Repairing the regression clears the audit, but the composition claim now
  // describes a baseline that no longer exists — deploy is the irreversible
  // edge, so it re-checks the claim as well as the goals.
  gdd(root, ["revalidate", "--goal", first, "--justification", "the criterion was re-derived", "--node", "SC-0001"], { now: "2026-08-16T10:10:00Z" });
  gdd(root, ["evidence", "record", "--goal", first, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "re-observed"], { now: "2026-08-16T10:20:00Z" });
  const staleClaim = gdd(root, ["release", "deploy", "--release", release.release_id, "--approved-by", "Rodney"]);
  assert.equal(staleClaim.code, "composition_stale");
  assert.deepEqual(staleClaim.details.changed_since.map((item) => item.goal_id), [first]);

  gdd(root, ["release", "verify", "--release", release.release_id,
    "--summary", "re-exercised together on the repaired baseline", "--verdict", "pass"], { now: "2026-08-16T10:30:00Z" });
  const missing = gdd(root, ["release", "deploy", "--release", release.release_id, "--approved-by", "Rodney"]);
  assert.equal(missing.code, "deployment_evidence_missing");
  assert.deepEqual(missing.details.goal_ids, [first, second]);
  assert.equal(gdd(root, ["release", "deploy", "--release", release.release_id, "--approved-by", "Rodney",
    "--record-deployment", "--reference", "deploy-4821"], { now: "2026-08-16T10:40:00Z" }).ok, true);
  for (const goalId of [first, second]) {
    const graph = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8"));
    assert.ok(graph.nodes.some((node) => node.attributes?.kind === "deployment" && node.attributes.references.includes("deploy-4821")));
    assert.equal(gdd(root, ["audit", "--goal", goalId]).goals.find((goal) => goal.goal_id === goalId).passed, true);
  }

  // A claim about a shipped release can no longer change anything.
  assert.equal(gdd(root, ["release", "verify", "--release", release.release_id, "--summary", "a late claim"]).code, "illegal_transition");

  // A single-goal release is already covered by that goal's own audit.
  const alone = gdd(root, ["release", "create", "--name", "Single goal ship", "--goal", second]);
  assert.equal(gdd(root, ["release", "ready", "--release", alone.release_id]).ok, true);
});

// verifies: B-8f479642
test("release deploy agrees with audit after stale deployment passes", () => {
  for (const failedSubject of [false, true]) {
    for (const record of [false, true]) {
      const root = workspace();
      const goalId = startGoal(root).goal_id;
      for (const subject of ["SC-0001", "CON-0001"]) {
        assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", subject,
          "--kind", "test", "--verdict", "pass", "--summary", "observed"]).ok, true);
      }
      assert.equal(gdd(root, ["node", "add", "--goal", goalId, "--type", "review", "--title", "Deployment check"]).ok, true);
      for (const verdict of failedSubject ? ["pass"] : ["pass", "fail"]) {
        assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "REV-0001",
          "--kind", "deployment", "--verdict", verdict, "--summary", `Deployment ${verdict}`]).ok, true);
      }
      if (failedSubject) {
        assert.equal(gdd(root, ["node", "status", "--goal", goalId, "--node", "REV-0001", "--to", "failed"]).ok, true);
      } else {
        assert.equal(gdd(root, ["finding", "resolve", "--goal", goalId, "--node", "FIND-0001",
          "--resolution", "Failure investigated and accepted for fixture"]).ok, true);
      }
      satisfyCertificationCloseChecks(root, goalId);
      assert.equal(gdd(root, ["goal", "close", "--goal", goalId]).ok, true);
      const releaseId = gdd(root, ["release", "create", "--name", "Deployment evidence probe", "--goal", goalId]).release_id;
      assert.equal(gdd(root, ["release", "ready", "--release", releaseId]).ok, true);
      const before = readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8");
      const deployed = gdd(root, ["release", "deploy", "--release", releaseId, "--approved-by", "tester",
        ...(record ? ["--record-deployment", "--reference", "deploy-new"] : [])]);
      if (!record) {
        assert.equal(deployed.code, "deployment_evidence_missing");
        assert.deepEqual(deployed.details.goal_ids, [goalId]);
        assert.equal(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8"), before);
      } else {
        assert.equal(deployed.ok, true, JSON.stringify(deployed));
        const graph = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8"));
        assert.ok(graph.nodes.some((node) => node.attributes?.kind === "deployment"
          && node.attributes?.references?.includes("deploy-new")));
        const audit = gdd(root, ["audit", "--goal", goalId]);
        assert.equal(audit.goals[0].checks.find((check) => check.id === "deployment").passed, true);
      }
    }
  }
});

// verifies: B-8d4fc5be
test("release create groups a goal in any non-terminal status, and refuses cancelled and migrated goals together with goal_abandoned", () => {
  const root = workspace();

  const active = gdd(root, ["goal", "start", "--title", "Still working", "--outcome", "it moves",
    "--success", "criterion holds", ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root)], { now: "2026-08-16T09:00:00Z" }).goal_id;

  const pausedId = gdd(root, ["goal", "start", "--title", "Paused work", "--outcome", "it moves",
    "--success", "criterion holds", ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root)], { now: "2026-08-16T09:01:00Z" }).goal_id;
  gdd(root, ["goal", "pause", "--goal", pausedId, "--reason", "waiting on a dependency"], { now: "2026-08-16T09:02:00Z" });

  const cancelledId = gdd(root, ["goal", "start", "--title", "Abandoned work", "--outcome", "it moves",
    "--success", "criterion holds", ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root)], { now: "2026-08-16T09:03:00Z" }).goal_id;
  gdd(root, ["goal", "cancel", "--goal", cancelledId, "--approved-by", "rodney", "--reason", "no longer needed"], { now: "2026-08-16T09:04:00Z" });

  const migratedId = gdd(root, [
    "goal", "start", "--title", "Legacy work", "--outcome", "it moved once",
    "--success", "orders complete end to end",
    "--legacy-source", "project/releases/legacy-bulk", "--approved-by", "Test Approver", "--legacy-status", "migrated",
  ], { now: "2026-08-16T09:05:00Z" }).goal_id;

  // draft is schema-legal (GOAL_TRANSITIONS.draft: ["active","cancelled"]) but no
  // command produces it -- the fixture writes the snapshot directly, the only
  // way to reach a state release create must still handle correctly.
  const draftId = gdd(root, ["goal", "start", "--title", "Draft work", "--outcome", "it moves",
    "--success", "criterion holds", ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root)], { now: "2026-08-16T09:06:00Z" }).goal_id;
  const draftPath = join(root, ".gdd/goals", draftId, "goal.json");
  const draftGoal = JSON.parse(readFileSync(draftPath, "utf8"));
  draftGoal.status = "draft";
  writeFileSync(draftPath, JSON.stringify(draftGoal, null, 2));

  const grouped = gdd(root, ["release", "create", "--name", "Continuous batch",
    "--goal", active, "--goal", pausedId, "--goal", draftId], { now: "2026-08-16T09:10:00Z" });
  assert.equal(grouped.ok, true, JSON.stringify(grouped));
  assert.deepEqual(grouped.release.goal_ids.slice().sort(), [active, draftId, pausedId].sort());

  const refused = gdd(root, ["release", "create", "--name", "Doomed batch",
    "--goal", active, "--goal", cancelledId, "--goal", migratedId], { now: "2026-08-16T09:15:00Z" });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "goal_abandoned");
  const byId = (a, b) => a.goal_id.localeCompare(b.goal_id);
  assert.deepEqual(
    refused.details.abandoned.slice().sort(byId),
    [{ goal_id: cancelledId, status: "cancelled" }, { goal_id: migratedId, status: "migrated" }].sort(byId),
  );
  assert.equal(existsSync(join(root, ".gdd/releases", "REL-2026-08-doomed-batch.json")), false);

  assert.doesNotMatch(readFileSync(new URL("../gdd.mjs", import.meta.url), "utf8"), /goal_not_satisfied/);
  assert.doesNotMatch(readFileSync(new URL("../commands/releases.mjs", import.meta.url), "utf8"), /goal_not_satisfied/);
});

// verifies: B-8d4fc5be
test("release verify and release ready refuse release_no_longer_satisfied while a grouped goal is not satisfied or accepted", () => {
  const root = workspace();
  const begin = (title, now) => {
    // A fresh defect per goal: closing one resolves its defect, and a shared one
    // would leave the other goal's close nothing to resolve.
    const slug = title.replace(/\s+/g, "-").toLowerCase();
    const defect = gdd(root, ["behavior", "capture", "--statement", `${title} fixture behaviour.`,
      "--applies-to", `test/${slug}.ts`, "--defect", "fixture defect for this goal only"], { now });
    return gdd(root, ["goal", "start", "--title", title, "--outcome", `${title} is observable`,
      "--success", "the criterion holds", ...FIXTURE_NONE, "--from-defect", defect.behavior_id], { now }).goal_id;
  };
  const finish = (id, now) => {
    gdd(root, ["evidence", "record", "--goal", id, "--subject", "SC-0001", "--kind", "test", "--summary", "observed"], { now });
    satisfyCertificationCloseChecks(root, id, { now });
    const closed = gdd(root, ["goal", "close", "--goal", id], { now });
    assert.equal(closed.ok, true, JSON.stringify(closed));
  };
  const done = begin("Gate done member", "2026-08-16T09:00:00Z");
  finish(done, "2026-08-16T09:01:00Z");
  const inFlight = begin("Gate in flight member", "2026-08-16T09:02:00Z");
  const release = gdd(root, ["release", "create", "--name", "Member gates", "--goal", done, "--goal", inFlight], { now: "2026-08-16T09:05:00Z" });
  assert.equal(release.ok, true, JSON.stringify(release));
  const releasePath = join(root, ".gdd/releases", `${release.release_id}.json`);
  const before = readFileSync(releasePath, "utf8");

  // A composition claim over a member still in flight is refused, and nothing is written.
  const verify = gdd(root, ["release", "verify", "--release", release.release_id,
    "--summary", "exercised together"], { now: "2026-08-16T09:10:00Z" });
  assert.equal(verify.ok, false);
  assert.equal(verify.code, "release_no_longer_satisfied");
  assert.equal(verify.details.command, "release verify");
  assert.deepEqual(verify.details.stale, [{ goal_id: inFlight, reason: "is active" }]);
  assert.equal(readFileSync(releasePath, "utf8"), before);

  // ready refuses on member status before it looks at composition evidence.
  const ready = gdd(root, ["release", "ready", "--release", release.release_id], { now: "2026-08-16T09:11:00Z" });
  assert.equal(ready.ok, false);
  assert.equal(ready.code, "release_no_longer_satisfied");
  assert.equal(ready.details.command, "release ready");
  assert.deepEqual(ready.details.stale, [{ goal_id: inFlight, reason: "is active" }]);
  assert.equal(JSON.parse(readFileSync(releasePath, "utf8")).status, "planned");

  // A paused member is no more done than an active one.
  gdd(root, ["goal", "pause", "--goal", inFlight, "--reason", "waiting on a dependency"], { now: "2026-08-16T09:12:00Z" });
  assert.deepEqual(gdd(root, ["release", "ready", "--release", release.release_id], { now: "2026-08-16T09:13:00Z" }).details.stale,
    [{ goal_id: inFlight, reason: "is paused" }]);
  assert.equal(gdd(root, ["goal", "resume", "--goal", inFlight, "--reason", "the dependency landed"], { now: "2026-08-16T09:14:00Z" }).ok, true);

  // Once every member is satisfied, verify records the claim and ready moves the release.
  finish(inFlight, "2026-08-16T09:20:00Z");
  const verified = gdd(root, ["release", "verify", "--release", release.release_id,
    "--summary", "exercised together on one baseline"], { now: "2026-08-16T09:30:00Z" });
  assert.equal(verified.ok, true, JSON.stringify(verified));
  const readied = gdd(root, ["release", "ready", "--release", release.release_id], { now: "2026-08-16T09:35:00Z" });
  assert.equal(readied.ok, true, JSON.stringify(readied));
  assert.equal(JSON.parse(readFileSync(releasePath, "utf8")).status, "ready");
});

// verifies: B-327fe2e7, B-0b265e8b
test("release add-goal appends to a planned release, writes its event only to the newly added goal's own stream, and refuses a repeat", () => {
  const root = workspace();
  const founder = gdd(root, ["goal", "start", "--title", "Founding member", "--outcome", "it moves",
    "--success", "criterion holds", ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root)], { now: "2026-08-16T09:00:00Z" }).goal_id;
  const joiner = gdd(root, ["goal", "start", "--title", "Joining later", "--outcome", "it moves",
    "--success", "criterion holds", ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root)], { now: "2026-08-16T09:01:00Z" }).goal_id;

  const release = gdd(root, ["release", "create", "--name", "Growing batch", "--goal", founder], { now: "2026-08-16T09:05:00Z" });
  assert.equal(release.ok, true, JSON.stringify(release));

  const founderEventsBefore = readFileSync(join(root, ".gdd/goals", founder, "events.jsonl"), "utf8");

  const added = gdd(root, ["release", "add-goal", "--release", release.release_id, "--goal", joiner], { now: "2026-08-16T09:10:00Z" });
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.deepEqual(added.release.goal_ids.slice().sort(), [founder, joiner].sort());
  assert.equal(added.changes[0], `~release ${release.release_id} goal_ids += ${joiner}`);

  // The founding member's own stream is byte-identical: joining tells it nothing.
  assert.equal(readFileSync(join(root, ".gdd/goals", founder, "events.jsonl"), "utf8"), founderEventsBefore);
  const joinerEvents = readFileSync(join(root, ".gdd/goals", joiner, "events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const goalAdded = joinerEvents.at(-1);
  assert.equal(goalAdded.type, "release.goal_added");
  assert.equal(goalAdded.payload.release_id, release.release_id);
  assert.deepEqual(goalAdded.payload.added, [joiner]);
  assert.deepEqual(goalAdded.payload.goal_ids.slice().sort(), [founder, joiner].sort());

  // already_grouped fires before any write, so a repeat refuses rather than
  // replaying -- there is no interrupted-write case here to make safe to repeat.
  const repeat = gdd(root, ["release", "add-goal", "--release", release.release_id, "--goal", joiner], { now: "2026-08-16T09:15:00Z" });
  assert.equal(repeat.ok, false);
  assert.equal(repeat.code, "already_grouped");
  assert.equal(repeat.details.already_grouped[0], joiner);
});

// verifies: B-8d4fc5be, B-0b265e8b
test("release add-goal refuses a cancelled or migrated goal, an unplanned release, an unknown goal, and a missing --goal", () => {
  const root = workspace();
  // Its own defect, not the shared fixture: this goal is closed below, and the
  // shared one is also the root of goals this test never closes.
  const anchorDefect = gdd(root, ["behavior", "capture", "--statement", "Anchor fixture behaviour.",
    "--applies-to", "test/anchor.ts", "--defect", "fixture defect for this goal only"], { now: "2026-08-16T09:00:00Z" });
  const anchor = gdd(root, ["goal", "start", "--title", "Anchor", "--outcome", "it moves",
    "--success", "criterion holds", ...FIXTURE_NONE, "--from-defect", anchorDefect.behavior_id], { now: "2026-08-16T09:00:00Z" }).goal_id;
  const release = gdd(root, ["release", "create", "--name", "Gate checks", "--goal", anchor], { now: "2026-08-16T09:01:00Z" });
  // release ready, below, needs its one member satisfied before the release
  // leaves planned. Closed here, before the ghost goal below leaves an
  // unreadable snapshot that behavior amend refuses on.
  gdd(root, ["evidence", "record", "--goal", anchor, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "observed"], { now: "2026-08-16T09:01:10Z" });
  satisfyCertificationCloseChecks(root, anchor, { now: "2026-08-16T09:01:20Z" });
  const anchorClosed = gdd(root, ["goal", "close", "--goal", anchor], { now: "2026-08-16T09:01:30Z" });
  assert.equal(anchorClosed.ok, true, JSON.stringify(anchorClosed));

  const noGoal = gdd(root, ["release", "add-goal", "--release", release.release_id]);
  assert.equal(noGoal.code, "missing_argument");

  const cancelledId = gdd(root, ["goal", "start", "--title", "Abandoned joiner", "--outcome", "it moves",
    "--success", "criterion holds", ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root)], { now: "2026-08-16T09:02:00Z" }).goal_id;
  gdd(root, ["goal", "cancel", "--goal", cancelledId, "--approved-by", "rodney", "--reason", "no longer needed"], { now: "2026-08-16T09:03:00Z" });
  const abandonedRefusal = gdd(root, ["release", "add-goal", "--release", release.release_id, "--goal", cancelledId]);
  assert.equal(abandonedRefusal.code, "goal_abandoned");
  assert.deepEqual(abandonedRefusal.details.abandoned, [{ goal_id: cancelledId, status: "cancelled" }]);

  // unknown_goal is reachable here even though the fragment resolves: listGoals
  // enumerates the directory, and the snapshot inside it is gone.
  const ghost = gdd(root, ["goal", "start", "--title", "Ghost joiner", "--outcome", "it moves",
    "--success", "criterion holds", ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root)], { now: "2026-08-16T09:04:00Z" }).goal_id;
  rmSync(join(root, ".gdd/goals", ghost, "goal.json"));
  const ghostRefusal = gdd(root, ["release", "add-goal", "--release", release.release_id, "--goal", ghost]);
  assert.equal(ghostRefusal.code, "unknown_goal");

  const readyGoal = gdd(root, ["goal", "start", "--title", "Second anchor", "--outcome", "it moves",
    "--success", "criterion holds", ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root)], { now: "2026-08-16T09:05:00Z" }).goal_id;
  gdd(root, ["evidence", "record", "--goal", readyGoal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "observed"], { now: "2026-08-16T09:06:00Z" });
  satisfyCertificationCloseChecks(root, readyGoal, { now: "2026-08-16T09:07:00Z" });
  gdd(root, ["goal", "close", "--goal", readyGoal], { now: "2026-08-16T09:08:00Z" });
  const readied = gdd(root, ["release", "ready", "--release", release.release_id], { now: "2026-08-16T09:09:00Z" });
  assert.equal(readied.ok, true, JSON.stringify(readied));
  const closedGate = gdd(root, ["release", "add-goal", "--release", release.release_id, "--goal", readyGoal], { now: "2026-08-16T09:10:00Z" });
  assert.equal(closedGate.code, "release_not_planned");
  assert.equal(closedGate.details.status, "ready");
});

// verifies: B-8d4fc5be, B-0b265e8b
test("release add-goal reports goal_abandoned and already_grouped together in one call, in either argument order, and refuses missing or ambiguous identifiers", () => {
  const root = workspace();
  const founder = gdd(root, ["goal", "start", "--title", "Combined founder", "--outcome", "it moves",
    "--success", "criterion holds", ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root)], { now: "2026-08-16T09:00:00Z" }).goal_id;
  const release = gdd(root, ["release", "create", "--name", "Combined checks", "--goal", founder], { now: "2026-08-16T09:01:00Z" });

  const joiner = gdd(root, ["goal", "start", "--title", "Combined joiner", "--outcome", "it moves",
    "--success", "criterion holds", ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root)], { now: "2026-08-16T09:02:00Z" }).goal_id;
  gdd(root, ["release", "add-goal", "--release", release.release_id, "--goal", joiner], { now: "2026-08-16T09:03:00Z" });

  const cancelledId = gdd(root, ["goal", "start", "--title", "Combined cancelled", "--outcome", "it moves",
    "--success", "criterion holds", ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root)], { now: "2026-08-16T09:04:00Z" }).goal_id;
  gdd(root, ["goal", "cancel", "--goal", cancelledId, "--approved-by", "rodney", "--reason", "no longer needed"], { now: "2026-08-16T09:05:00Z" });

  // Both problems are collected across every named goal before either is
  // reported, so a caller learns about all of them in one refusal rather than
  // fixing one and being told about the next -- in either argument order.
  const forward = gdd(root, ["release", "add-goal", "--release", release.release_id, "--goal", cancelledId, "--goal", joiner], { now: "2026-08-16T09:06:00Z" });
  assert.equal(forward.code, "goal_abandoned");
  assert.deepEqual(forward.details.abandoned, [{ goal_id: cancelledId, status: "cancelled" }]);
  assert.deepEqual(forward.details.already_grouped, [joiner]);

  const reverse = gdd(root, ["release", "add-goal", "--release", release.release_id, "--goal", joiner, "--goal", cancelledId], { now: "2026-08-16T09:07:00Z" });
  assert.equal(reverse.code, "goal_abandoned");
  assert.deepEqual(reverse.details.abandoned, [{ goal_id: cancelledId, status: "cancelled" }]);
  assert.deepEqual(reverse.details.already_grouped, [joiner]);

  assert.equal(gdd(root, ["release", "add-goal", "--goal", founder]).code, "missing_argument");
  assert.equal(gdd(root, ["release", "add-goal", "--release", "REL-9999-nope", "--goal", founder]).code, "no_such_release");

  gdd(root, ["release", "create", "--name", "Combined checks too", "--goal", founder], { now: "2026-08-16T09:08:00Z" });
  assert.equal(gdd(root, ["release", "add-goal", "--release", "combined-checks", "--goal", founder]).code, "ambiguous_id");

  assert.equal(gdd(root, ["release", "add-goal", "--release", release.release_id, "--goal", "GOAL-9999-nope"]).code, "no_such_goal");
});

// verifies: B-0136909c
test("growing a verified release stales its composition claim, and re-verifying clears it", () => {
  const root = workspace();
  const satisfied = (title, now) => {
    // A fresh defect per goal, not the shared workspace fixture: this helper
    // closes every goal it creates, and a shared defect resolved by the first
    // close would refuse --from-defect on the second with no_defect.
    const slug = title.replace(/\s+/g, "-").toLowerCase();
    const defect = gdd(root, ["behavior", "capture", "--statement", `${title} fixture behaviour.`,
      "--applies-to", `test/${slug}.ts`, "--defect", "fixture defect for this goal only"], { now });
    const id = gdd(root, ["goal", "start", "--title", title, "--outcome", `${title} is observable`,
      "--success", "the criterion holds", ...FIXTURE_NONE, "--from-defect", defect.behavior_id], { now }).goal_id;
    gdd(root, ["evidence", "record", "--goal", id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "observed"], { now });
    satisfyCertificationCloseChecks(root, id, { now });
    gdd(root, ["goal", "close", "--goal", id], { now });
    return id;
  };
  const first = satisfied("Growing first", "2026-08-16T09:00:00Z");
  const second = satisfied("Growing second", "2026-08-16T09:05:00Z");
  const release = gdd(root, ["release", "create", "--name", "Growing release", "--goal", first], { now: "2026-08-16T09:10:00Z" });

  const firstVerify = gdd(root, ["release", "verify", "--release", release.release_id,
    "--summary", "the one grouped goal proved its criteria alone", "--verdict", "pass"], { now: "2026-08-16T09:15:00Z" });
  assert.equal(firstVerify.ok, true, JSON.stringify(firstVerify));

  const grown = gdd(root, ["release", "add-goal", "--release", release.release_id, "--goal", second], { now: "2026-08-16T09:20:00Z" });
  assert.equal(grown.ok, true, JSON.stringify(grown));

  // compositionFingerprint keys its baseline on goal_ids, sorted -- adding a
  // member adds a key, so the claim recorded over {first} no longer describes
  // {first, second}. release verify is legal in planned, so this sequence is
  // reachable by hand even though the skill's own ordering runs every
  // add-goal before every verify.
  const stale = gdd(root, ["release", "ready", "--release", release.release_id], { now: "2026-08-16T09:25:00Z" });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, "composition_stale");

  const reVerified = gdd(root, ["release", "verify", "--release", release.release_id,
    "--summary", "both goals now proved side by side", "--verdict", "pass"], { now: "2026-08-16T09:30:00Z" });
  assert.equal(reVerified.ok, true, JSON.stringify(reVerified));
  assert.equal(gdd(root, ["release", "ready", "--release", release.release_id], { now: "2026-08-16T09:35:00Z" }).ok, true);
});

// verifies: B-0136909c
test("a composition claim is fingerprinted against its baseline and can be retracted by a later one", () => {
  const root = workspace();
  const satisfied = (title, now) => {
    // A fresh defect per goal, not the shared workspace fixture: this helper
    // closes every goal it creates, and a shared defect resolved by the first
    // close would refuse --from-defect on the second with no_defect.
    const slug = title.replace(/\s+/g, "-").toLowerCase();
    const defect = gdd(root, ["behavior", "capture", "--statement", `${title} fixture behaviour.`,
      "--applies-to", `test/${slug}.ts`, "--defect", "fixture defect for this goal only"], { now });
    const id = gdd(root, ["goal", "start", "--title", title, "--outcome", `${title} is observable`,
      "--success", "the criterion holds", ...FIXTURE_NONE, "--from-defect", defect.behavior_id], { now }).goal_id;
    gdd(root, ["evidence", "record", "--goal", id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "observed"], { now });
    satisfyCertificationCloseChecks(root, id, { now });
    gdd(root, ["goal", "close", "--goal", id], { now });
    return id;
  };
  const first = satisfied("First thing", "2026-08-16T09:00:00Z");
  const second = satisfied("Second thing", "2026-08-16T09:05:00Z");
  const release = gdd(root, ["release", "create", "--name", "August hardening", "--goal", first, "--goal", second], { now: "2026-08-16T09:10:00Z" });

  gdd(root, ["release", "verify", "--release", release.release_id,
    "--summary", "exercised together", "--verdict", "pass"], { now: "2026-08-16T09:20:00Z" });
  assert.equal(gdd(root, ["release", "ready", "--release", release.release_id], { now: "2026-08-16T09:25:00Z" }).ok, true);

  // The claim carries the baseline it was made against and a digest of it,
  // the same shape `evidence record` uses on a node's attributes.
  const entry = JSON.parse(readFileSync(join(root, ".gdd/releases", `${release.release_id}.json`), "utf8")).composition_evidence.at(-1);
  assert.deepEqual(Object.keys(entry.baseline).sort(), [first, second].sort());
  assert.equal(entry.fingerprint.length, 64);

  // A later observation supersedes the earlier one, so a claim can be withdrawn
  // — taking "any passing entry" would let the retracted pass keep counting.
  gdd(root, ["release", "verify", "--release", release.release_id,
    "--summary", "a conflict turned up after all", "--verdict", "fail"], { now: "2026-08-16T09:30:00Z" });
  assert.equal(gdd(root, ["release", "deploy", "--release", release.release_id, "--approved-by", "Rodney"], { now: "2026-08-16T09:35:00Z" }).code,
    "composition_unverified");

  gdd(root, ["release", "verify", "--release", release.release_id,
    "--summary", "resolved and re-exercised", "--verdict", "pass"], { now: "2026-08-16T09:40:00Z" });
  assert.equal(gdd(root, ["release", "deploy", "--release", release.release_id, "--approved-by", "Rodney",
    "--record-deployment", "--reference", "deploy-claim-test"], { now: "2026-08-16T09:45:00Z" }).ok, true);
});

// verifies: B-4b7ca233
test("a corrupted behavior record fails the audit instead of shipping silently", () => {
  const root = workspace();
  const captured = captureBehavior(root, "Submit disables until hand-off completes.", []);
  const clean = spawnSync(process.execPath, fixtureControllerArgs([
    fileURLToPath(new URL("./validate.mjs", import.meta.url)),
    "--process-root", processRoot, "--workspace", root, "--ci", "--all", "--allow-empty",
  ]), { encoding: "utf8" });
  assert.equal(JSON.parse(clean.stdout).behaviors.passed, true);

  // The exact damage a bad merge leaves behind: a record whose id no longer
  // matches its file, and a dangling successor.
  const path = join(root, ".gdd/behaviors", `${captured.behavior_id}.json`);
  const record = JSON.parse(readFileSync(path, "utf8"));
  record.superseded_by = "B-deadbeef";
  writeFileSync(path, JSON.stringify(record, null, 2));
  const dirty = spawnSync(process.execPath, fixtureControllerArgs([
    fileURLToPath(new URL("./validate.mjs", import.meta.url)),
    "--process-root", processRoot, "--workspace", root, "--ci", "--all", "--allow-empty",
  ]), { encoding: "utf8" });
  const result = JSON.parse(dirty.stdout);
  assert.equal(result.behaviors.passed, false);
  assert.equal(result.passed, false);
  assert.ok(result.behaviors.errors.some((error) => error.includes("superseded_by")), result.behaviors.errors.join("; "));
});

// verifies: B-2e7ab8a8
test("repo reports adopter unless a root marker names a process source", () => {
  const root = workspace();

  // An install declares nothing, so absence is the answer. This direction is
  // what earns an install the warning that editing it cannot survive an
  // upgrade, and it has to hold in a workspace that has never heard of the
  // marker.
  const install = gdd(root, ["repo"]);
  assert.equal(install.kind, "adopter");
  assert.equal(install.marker, null);
  assert.equal(install.process_source, null);

  writeFileSync(join(root, ".gdd-source.json"), JSON.stringify({ process_source: "goal-driven-development" }));
  const source = gdd(root, ["repo"]);
  assert.equal(source.kind, "process_source");
  assert.equal(source.process_source, "goal-driven-development");
  assert.equal(source.marker, ".gdd-source.json");
});

// verifies: B-7d4981eb
test("a damaged marker reports adopter with a warning rather than throwing", () => {
  const root = workspace();
  const marker = join(root, ".gdd-source.json");

  // Guessing process_source from a file that cannot be read would remove the
  // protection an install depends on, so a typo has to fail towards adopter.
  for (const content of ["{ not json", "{}", JSON.stringify({ process_source: "   " })]) {
    writeFileSync(marker, content);
    const result = gdd(root, ["repo"]);
    assert.equal(result.kind, "adopter", content);
    assert.equal(result.ok, true, content);
    assert.equal(result.status, 0, content);
    assert.ok(result.warning, `no warning for: ${content}`);
  }
});

// verifies: B-68a11cfa
test("repo writes nothing and appends no event", () => {
  const root = workspace();
  const before = readdirSync(join(root, ".gdd")).sort();
  const context = readFileSync(join(root, ".gdd/context.json"), "utf8");

  gdd(root, ["repo"]);
  writeFileSync(join(root, ".gdd-source.json"), JSON.stringify({ process_source: "src" }));
  gdd(root, ["repo"]);

  assert.deepEqual(readdirSync(join(root, ".gdd")).sort(), before);
  assert.equal(readFileSync(join(root, ".gdd/context.json"), "utf8"), context);
});

// verifies: B-4593c851
test("release deploy ready and cancel refuse when already in that status", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "observed"]);
  gdd(root, ["evidence", "record", "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "observed"]);
  satisfyCertificationCloseChecks(root, GOAL);
  assert.equal(gdd(root, ["goal", "close"]).ok, true);
  const release = gdd(root, ["release", "create", "--name", "August ship", "--goal", GOAL]);
  assert.equal(gdd(root, ["release", "ready", "--release", release.release_id]).ok, true);
  assert.equal(gdd(root, ["release", "ready", "--release", release.release_id]).code, "already_in_status");
  assert.equal(gdd(root, ["release", "deploy", "--release", release.release_id, "--approved-by", "Rodney",
    "--record-deployment", "--reference", "deploy-status-test"]).ok, true);
  const redeploy = gdd(root, ["release", "deploy", "--release", release.release_id, "--approved-by", "Alice"]);
  assert.equal(redeploy.ok, false);
  assert.equal(redeploy.code, "already_in_status");
  const deployedAt = JSON.parse(readFileSync(join(root, ".gdd/releases", `${release.release_id}.json`), "utf8")).deployed_at;
  assert.ok(deployedAt);
});

// verifies: B-c4c745a2, B-8ce8241d, B-7b5636b7, B-1244bc09, B-a32f2439, B-4593c851
test("confined work/decision/finding and release edits isolate to their own domain behaviors with zero unrelated command overlap", () => {
  const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
  if (repoKind(repoRoot).kind !== "process_source") return;

  const behaviors = new Map();
  for (const name of readdirSync(join(repoRoot, ".gdd", "behaviors"))) {
    if (!name.endsWith(".json")) continue;
    const record = JSON.parse(readFileSync(join(repoRoot, ".gdd", "behaviors", name), "utf8"));
    if (record.status === "active" && !record.defect) behaviors.set(record.id, record);
  }
  const perFile = (path) => [...behaviors.values()].filter((record) => (record.applies_to || []).some((entry) => entry === path || entry.startsWith(`${path}:`)));
  const lookup = (id) => behaviors.get(id) || null;
  const nonSlice5CommandIds = new Set(
    [...behaviors.values()]
      .filter((record) => !record.applies_to.some((entry) => entry === ".gdd-controller/commands/work-findings-decisions.mjs"
        || entry.startsWith(".gdd-controller/commands/work-findings-decisions.mjs:")
        || entry === ".gdd-controller/commands/releases.mjs"
        || entry.startsWith(".gdd-controller/commands/releases.mjs:"))
        && record.applies_to.some((entry) => /^\.gdd-controller\/commands\/(?!_runtime\.mjs)/.test(entry)))
      .map((record) => record.id),
  );
  assert.ok(nonSlice5CommandIds.size > 0);

  const fixture = fixtureDir("gdd-work-releases-isolation-");
  const git = (...args) => {
    const res = spawnSync("git", ["-C", fixture, ...args], { encoding: "utf8" });
    assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
    return res.stdout.trim();
  };
  git("init", "--quiet");
  git("config", "user.email", "tester@example.com");
  git("config", "user.name", "Tester");
  mkdirSync(join(fixture, ".gdd-controller", "commands"), { recursive: true });
  mkdirSync(join(fixture, ".gdd-controller", "lib"), { recursive: true });

  const workDecOrig = readFileSync(join(processRoot, "commands", "work-findings-decisions.mjs"), "utf8");
  const releasesOrig = readFileSync(join(processRoot, "commands", "releases.mjs"), "utf8");
  writeFileSync(join(fixture, ".gdd-controller", "commands", "work-findings-decisions.mjs"), workDecOrig);
  writeFileSync(join(fixture, ".gdd-controller", "commands", "releases.mjs"), releasesOrig);
  writeFileSync(join(fixture, ".gdd-controller", "commands", "_runtime.mjs"), readFileSync(join(processRoot, "commands", "_runtime.mjs"), "utf8"));
  writeFileSync(join(fixture, ".gdd-controller", "lib", "releases.mjs"), readFileSync(join(processRoot, "lib", "releases.mjs"), "utf8"));
  writeFileSync(join(fixture, ".gdd-controller", "lib", "behavior-gates.mjs"), readFileSync(join(processRoot, "lib", "behavior-gates.mjs"), "utf8"));
  git("add", "-A");
  git("commit", "--quiet", "-m", "base");
  const baseCommit = git("rev-parse", "HEAD");

  const checkIsolated = (filePath, orig, needle, replacement, expectedIds, unexpectedIds = []) => {
    const edited = orig.replace(needle, replacement);
    assert.notEqual(edited, orig, `expected needle in ${filePath}`);
    writeFileSync(join(fixture, filePath), edited);
    const overlap = narrowBehaviorOverlap(fixture, baseCommit, [filePath], perFile, lookup, undefined, "worktree");
    const ids = new Set(overlap.behaviors.map((record) => record.id));
    for (const expectedId of expectedIds) assert.ok(ids.has(expectedId), `expected ${expectedId} on confined ${filePath} edit`);
    for (const unexpectedId of unexpectedIds) assert.equal(ids.has(unexpectedId), false, `unexpected overlap ${unexpectedId}`);
    assert.deepEqual([...ids].filter((id) => !behaviors.get(id).applies_to.some((entry) => entry === filePath || entry.startsWith(`${filePath}:`))), []);
    assert.deepEqual([...ids].filter((id) => nonSlice5CommandIds.has(id)), []);
    writeFileSync(join(fixture, filePath), orig);
  };

  checkIsolated(
    ".gdd-controller/commands/work-findings-decisions.mjs",
    workDecOrig,
    "--retry-limit must be a non-negative integer",
    "--retry-limit must be a non-negative integer isolation probe",
    ["B-c4c745a2"],
    ["B-8ce8241d", "B-7b5636b7", "B-1244bc09", "B-4593c851"],
  );
  checkIsolated(
    ".gdd-controller/commands/work-findings-decisions.mjs",
    workDecOrig,
    "Unrecognized original decision request",
    "Unrecognized original decision request isolation probe",
    ["B-8ce8241d"],
    ["B-c4c745a2", "B-7b5636b7", "B-1244bc09", "B-4593c851"],
  );
  checkIsolated(
    ".gdd-controller/commands/work-findings-decisions.mjs",
    workDecOrig,
    "An ignore requires non-empty --rationale and --evidence",
    "An ignore requires non-empty --rationale and --evidence isolation probe",
    ["B-7b5636b7"],
    ["B-c4c745a2", "B-8ce8241d", "B-1244bc09", "B-a32f2439", "B-4593c851"],
  );
  checkIsolated(
    ".gdd-controller/commands/releases.mjs",
    releasesOrig,
    'command: "releases"',
    'command: "releases", probe: true',
    ["B-1244bc09"],
    ["B-c4c745a2", "B-8ce8241d", "B-7b5636b7", "B-a32f2439", "B-4593c851"],
  );
  checkIsolated(
    ".gdd-controller/commands/releases.mjs",
    releasesOrig,
    "s goal record on ",
    "s goal record on (probe) ",
    ["B-a32f2439"],
    ["B-c4c745a2", "B-8ce8241d", "B-7b5636b7", "B-1244bc09", "B-4593c851"],
  );
  checkIsolated(
    ".gdd-controller/commands/releases.mjs",
    releasesOrig,
    "cannot move from ",
    "cannot move from (probe) ",
    ["B-4593c851"],
    ["B-c4c745a2", "B-8ce8241d", "B-7b5636b7", "B-1244bc09", "B-a32f2439"],
  );
  rmSync(fixture, { recursive: true, force: true });
});
