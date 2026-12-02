// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync, unlinkSync, existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { closedTestRunWaiver, testRunWaiverText } from "../lib/audit.mjs";
import { buildCloseAttempt } from "../lib/close-attempts.mjs";
import { registryCounts, registryDisclosures, registryReference, scoreRun } from "../lib/test-registry.mjs";
import { sharedTestRunPath, shellQuote } from "../lib/testruns.mjs";
import { controller, NOW, REASON, REPORTED, gdd, withStatementReads, ok, write, git, commit, TESTS, repo, registryGoal, registryOf, entry, statuses, events, init, evidence, exitGoal } from "./test-registry-fixture.mjs";


/* close, certification and acceptance ------------------------------------- */

/** All a close needs but its tests: the root resolved, the criterion evidenced and a person's certification at HEAD. */
function closable({ workspace, goal, behavior }) {
  const stored = JSON.parse(readFileSync(join(workspace, ".gdd/behaviors", behavior + ".json"), "utf8"));
  if (stored.defect) ok(workspace, ["behavior", "amend", "--behavior", behavior, "--statement", "The fixture has no defect.", "--resolves-defect", "--goal", goal]);
  const graph = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goal, "graph.json"), "utf8"));
  if (!graph.nodes.some((node) => node.attributes?.kind === "test" && node.attributes.subject_id === "SC-0001")) {
    ok(workspace, ["evidence", "record", "--goal", goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "it works", "--reference", "test/a.test.mjs"]);
  }
  ok(workspace, ["evidence", "record", "--goal", goal, "--subject", goal, "--kind", "certification", "--verdict", "pass", "--producer", "opus/reasoning",
    "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--summary", `certified for this fixture at ${git(workspace, "rev-parse", "HEAD").trim()}`]);
}


function closing({ workspace, goal }, ...flags) {
  return gdd(workspace, ["goal", "close", "--goal", goal, "--dry-run", "--json", ...flags]);
}


function acceptList({ workspace, goal }) {
  return ok(workspace, ["status", "--goal", goal, "--full"]).before_you_accept;
}


/** A command's text form, as a person or reviewer reads it, with gates running. */
function textOf({ workspace, goal }, ...args) {
  const env = { ...process.env, GDD_HOME: `${workspace}-gdd-home` };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  delete env.GDD_GATES_RUNNING;
  const result = spawnSync(process.execPath, [controller, "--workspace", workspace, "--actor", "tester", "--now", NOW, ...args, "--goal", goal], { encoding: "utf8", env });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}


function briefText(fixture) {
  return textOf(fixture, "certify", "brief");
}


function newestAttempt({ workspace, goal }) {
  return ok(workspace, ["close-attempts", "--goal", goal]).rows.at(-1);
}


// verifies: B-1ffb7a6c
test("goal start writes the registry requirement on a new goal and leaves a legacy import alone", (t) => {
  const workspace = fixtureDir("gdd-registry-start-");
  t.after(() => {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(`${workspace}-gdd-home`, { recursive: true, force: true });
  });
  git(workspace, "init", "--quiet", "--initial-branch=main");
  git(workspace, "config", "user.email", "a@b.com");
  git(workspace, "config", "user.name", "A");
  ok(workspace, ["init"]);
  commit(workspace, "base");
  const behavior = ok(workspace, ["behavior", "capture", "--statement", "The fixture has a defect.", "--defect", "fixture defect"]).behavior_id;
  const { goal_id: goal } = ok(workspace, ["goal", "start", "--title", "new goal", "--outcome", "it works", "--success", "it works", "--from-defect", behavior,
    "--input-form", "none|Fixture accepts no external input forms", "--technical", "Controller regression fixture without a user-facing outcome"]);
  const stored = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goal, "goal.json"), "utf8"));
  assert.equal(stored.test_registry_required, true);
  assert.equal(Object.hasOwn(stored, "targeted_run_required"), false);
  const { goal_id: legacy } = ok(workspace, ["goal", "start", "--title", "old goal", "--outcome", "it worked", "--success", "it worked", "--legacy-source", "predates this process", "--approved-by", "Test Approver",
    "--technical", "Controller regression fixture without a user-facing outcome"]);
  const imported = JSON.parse(readFileSync(join(workspace, ".gdd/goals", legacy, "goal.json"), "utf8"));
  assert.equal(imported.targeted_run_required, false);
  assert.equal(Object.hasOwn(imported, "test_registry_required"), false);
});


// verifies: B-2f5b07fa
test("close refuses a missing registry, then pending, then failed, naming each entry", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  closable(fixture);
  const missing = closing(fixture);
  assert.equal(missing.body.code, "registry_missing");
  assert.match(missing.body.message, /gdd test registry init/);
  assert.equal(missing.status, 1);

  init(fixture, "alpha", "beta");
  commit(workspace, "selection");
  const pending = closing(fixture);
  assert.equal(pending.body.code, "tests_pending");
  assert.equal(pending.body.details.total, 2);
  assert.deepEqual(pending.body.details.entries.map((row) => row.test), ["test/a.test.mjs::alpha", "test/a.test.mjs::beta"]);

  write(workspace, "src/a.mjs", "// governs: none\nexport const value = 2;\n");
  commit(workspace, "break alpha");
  assert.equal(gdd(workspace, ["test", "run", "--goal", goal]).status, 1);
  closable(fixture);
  const failed = closing(fixture);
  assert.equal(failed.body.code, "tests_failed", JSON.stringify(failed.body.details));
  assert.deepEqual(failed.body.details.entries.map((row) => row.test), ["test/a.test.mjs::alpha"]);
  // Every attempt here carries the fixture's one clock reading, so none of them is the newest.
  assert.ok(ok(workspace, ["close-attempts", "--goal", goal]).rows.some((row) => row.code === "tests_failed"));
});


// verifies: B-2f5b07fa
test("close accepts passes from different commits and a dirty tree whose bytes HEAD holds, with no new run", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  // As a migrated goal keeps it: the older rule would refuse a newest run not taken at HEAD.
  const goalPath = join(workspace, ".gdd/goals", goal, "goal.json");
  writeFileSync(goalPath, JSON.stringify({ ...JSON.parse(readFileSync(goalPath, "utf8")), targeted_run_required: true }, null, 2) + "\n");
  init(fixture, "alpha");
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal]);
  commit(workspace, "first pass");
  const firstCommit = entry(fixture, "alpha").history.at(-1).run.commit;

  // The second test passes on a tree holding uncommitted work, which is then committed unchanged.
  write(workspace, "README.md", "work in progress\n");
  ok(workspace, ["test", "registry", "add", "--goal", goal, "--test", "test/a.test.mjs::beta"]);
  ok(workspace, ["test", "run", "--goal", goal]);
  const second = entry(fixture, "beta").history.at(-1).run;
  assert.equal(second.dirty, true);
  commit(workspace, "the same bytes");
  assert.notEqual(second.commit, git(workspace, "rev-parse", "HEAD").trim());
  assert.equal(entry(fixture, "alpha").history.at(-1).run.commit, firstCommit);

  closable(fixture);
  commit(workspace, "records");
  const runs = evidence(fixture).length;
  const closed = ok(workspace, ["goal", "close", "--goal", goal, "--json"]);
  assert.equal(closed.command, "goal.satisfied");
  assert.equal(evidence(fixture).length, runs, "the close starts no run");
});


// verifies: B-2f5b07fa
test("close refuses a pass whose run cannot be authenticated or whose test changed, and takes it again once the bytes return", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  init(fixture, "alpha");
  commit(workspace, "selection");
  const run = ok(workspace, ["test", "run", "--goal", goal]);
  commit(workspace, "pass");
  closable(fixture);

  const record = join(workspace, run.path);
  const shared = sharedTestRunPath(workspace, run.id);
  assert.ok(existsSync(shared), "clean test run mirrors into shared cache");
  const bytes = readFileSync(record, "utf8");
  const stored = JSON.parse(bytes);
  writeFileSync(record, JSON.stringify({ ...stored, duration_ms: stored.duration_ms + 1 }));
  assert.equal(closing(fixture).body.code, "test_run_unreadable");
  unlinkSync(record);
  assert.equal(closing(fixture).body.ok, true, "shared clean mirror authenticates close when local record is absent");
  unlinkSync(shared);
  const missing = closing(fixture).body;
  assert.equal(missing.code, "missing_from_checkout");
  assert.deepEqual(missing.details.run_ids, [run.id]);
  writeFileSync(record, bytes);

  write(workspace, "test/a.test.mjs", TESTS + "// a change after the pass\n");
  commit(workspace, "change the test");
  closable(fixture);
  const stale = closing(fixture);
  assert.equal(stale.body.code, "registry_stale");
  assert.deepEqual(stale.body.details.entries.map((row) => row.test), ["test/a.test.mjs::alpha"]);
  assert.match(stale.body.message, /test registry pending/);

  write(workspace, "test/a.test.mjs", TESTS);
  commit(workspace, "restore the test");
  closable(fixture);
  commit(workspace, "records");
  assert.equal(closing(fixture).status, 0);
});


// verifies: B-2f5b07fa, B-b7d67e23, B-926a444f
test("a later commit to protected code leaves a pass standing at close and in the brief, until the test is named affected", (t) => {
  const fixture = passesAcrossRuns(t);
  const { workspace, goal, kept } = fixture;
  const runCount = () => evidence(fixture).filter((node) => node.attributes.kind === "test_run").length;
  write(workspace, "src/a.mjs", `// governs: ${kept}\nexport const value = 1; // a later commit that names no test\n`);
  commit(workspace, "a later commit to the protected code");
  assert.doesNotMatch(briefText(fixture), /stale at HEAD/);

  const runs = runCount();
  ok(workspace, ["test", "registry", "pending", "--goal", goal, "--test", "test/a.test.mjs::alpha", "--reason", "this change affects what alpha checks"]);
  closable(fixture);
  commit(workspace, "alpha named affected");
  const affected = closing(fixture, "--changed", "src/a.mjs");
  assert.equal(affected.body.code, "tests_pending");
  assert.deepEqual(affected.body.details.entries.map((row) => row.test), ["test/a.test.mjs::alpha"]);
  assert.equal(runCount(), runs, "a refused close starts no run");

  ok(workspace, ["test", "run", "--goal", goal]);
  commit(workspace, "alpha passed again");
  // A preserving goal still answers for the code itself: its evidence names the declarations it read.
  const constraint = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goal, "goal.json"), "utf8")).constraints.find((row) => row.behavior_id === kept).id;
  ok(workspace, ["evidence", "record", "--goal", goal, "--subject", constraint, "--kind", "test", "--verdict", "pass", "--summary", "the rule holds at the later commit", "--reference", "test/a.test.mjs"]);
  closable(fixture);
  commit(workspace, "records");
  const credited = closing(fixture, "--changed", "src/a.mjs", "--statement-read", `${kept}|the sentence still holds against the declaration as changed`);
  assert.equal(credited.status, 0, JSON.stringify(credited.body).slice(0, 800));
});


// verifies: B-2f5b07fa, B-514f5598
test("a person's whole-suite pass is accepted when its registry event names it, and refused when its record changes", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  init(fixture, "alpha");
  commit(workspace, "selection");
  const run = ok(workspace, ["test", "all", "--goal", goal]);
  commit(workspace, "pass");
  closable(fixture);
  commit(workspace, "records");
  const record = join(workspace, run.path);
  const bytes = readFileSync(record, "utf8");
  assert.equal(closing(fixture).status, 0);
  writeFileSync(record, JSON.stringify({ ...JSON.parse(bytes), duration_ms: 99999 }));
  assert.equal(closing(fixture).body.code, "test_run_unreadable");
  writeFileSync(record, bytes);
  const closed = ok(workspace, ["goal", "close", "--goal", goal, "--json"]);
  const human = closed.before_you_accept.entries.find((row) => row.kind === "tests_human_run");
  assert.match(human.text, new RegExp(run.id));
  assert.match(human.text, /test\/a\.test\.mjs::alpha/);
});


// verifies: B-2f5b07fa, B-514f5598
test("an empty registry closes with its reason disclosed, and so does one emptied by removal", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  const reason = "documentation only: no test applies to this goal";
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--empty", "--reason", reason]);
  commit(workspace, "selection");
  closable(fixture);
  commit(workspace, "records");
  const closed = ok(workspace, ["goal", "close", "--goal", goal, "--json"]);
  const kinds = closed.before_you_accept.entries.map((row) => row.kind);
  assert.deepEqual(kinds.filter((kind) => kind.startsWith("tests")), ["tests", "tests_empty"]);
  assert.match(closed.before_you_accept.text, new RegExp(`Empty registry \\(1\\):[\\s\\S]*${reason}`));

  const removed = registryGoal(t);
  init(removed, "alpha");
  ok(removed.workspace, ["test", "registry", "remove", "--goal", removed.goal, "--test", "test/a.test.mjs::alpha", "--reason", REASON]);
  commit(removed.workspace, "selection");
  closable(removed);
  commit(removed.workspace, "records");
  const again = ok(removed.workspace, ["goal", "close", "--goal", removed.goal, "--json"]);
  assert.match(again.before_you_accept.entries.find((row) => row.kind === "tests_empty").text, new RegExp(REASON));
});


// verifies: B-514f5598
test("Before you accept gives Tests, the exit-only warning, Empty and Human-run in that order, ahead of everything else", () => {
  const pass = (id, attribution, by, runId) => ({
    entry_id: id, identity: { kind: "test", file: "t.mjs", title: id }, status: "PASS", selection_source: "agent", verifies: [], test_digest: "d",
    history: [{ at: NOW, from: "PENDING", to: "PASS", cause: "run_pass", by, run: { run_id: runId, evidence_id: null, invocation_id: "i", commit: "c", dirty: false, inputs_digest: "x" }, detail: { reason: null, behaviors: [], paths: [], attribution } }],
  });
  const many = Array.from({ length: 23 }, (_, index) => pass(`T-${index}`, "group_exit", "human", "RUN-A"));
  const registry = { revision: 4, digest: "abc", initial_selection: { kind: "agent" }, entries: [...many, pass("T-case", "case", "controller", "RUN-B")], removed: [] };
  const rows = registryDisclosures("G", { state: "available", registry });
  assert.deepEqual(rows.map((row) => row.kind), ["tests", "tests_exit_only", "tests_human_run"]);
  assert.match(rows[0].text, /^24 required, 24 passed, 23 by exit code only; registry revision 4, digest abc; \.gdd\/goals\/G\/registry\.json$/);
  assert.match(rows[1].text, /^WARNING: no individual test observation exists for these 23;/);
  assert.match(rows[1].text, /T-19 t\.mjs::T-19; and 3 more$/);
  assert.doesNotMatch(rows[1].text, /T-20 /);
  assert.match(rows[2].text, /^RUN-A, a person's whole-suite run, passed these 23:/);
  assert.equal(rows[2].text.includes("T-case"), false);

  assert.deepEqual(registryDisclosures("G", { state: "missing" }).map((row) => row.kind), ["tests"]);
  assert.match(registryDisclosures("G", { state: "unreadable", reason: "its digest does not match" })[0].text, /cannot be trusted: its digest does not match/);
});


// verifies: B-59b7515c
test("a close's records carry the registry by reference, the same size for 5 entries and 5000", (t) => {
  const row = (index) => ({ entry_id: `T-${index}`, identity: { kind: "test", file: "t.mjs", title: `case ${index}` }, status: "PASS", verifies: [], history: [{ to: "PASS", detail: { attribution: "case" } }] });
  const sized = (count) => {
    const counts = registryCounts({ revision: 7, digest: "d".repeat(64), entries: Array.from({ length: count }, (_, index) => row(index)), removed: [] });
    return { reference: JSON.stringify(registryReference(counts)).length,
      attempt: JSON.stringify(buildCloseAttempt({ id: "a", at: NOW, operationId: "o", goalId: "G", dryRun: false, tree: null, activeBehaviors: 0, overlap: [], refusal: null, run: null, registry: counts })).length };
  };
  const [small, large] = [sized(5), sized(5000)];
  // Only the two counts' digits differ.
  assert.equal(large.reference - small.reference, 6);
  assert.equal(large.attempt - small.attempt, 6);

  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  init(fixture, "alpha");
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal]);
  commit(workspace, "pass");
  closable(fixture);
  commit(workspace, "records");
  // The goals CSV reads the stored registry in flight and the close's counts after it.
  const goalsRow = () => {
    const dir = fixtureDir("gdd-registry-report-");
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const env = { ...process.env, GDD_HOME: `${workspace}-gdd-home` };
    delete env.NODE_TEST_CONTEXT;
    delete env.NODE_TEST_WORKER_ID;
    const report = spawnSync(process.execPath, [controller, "--workspace", workspace, "--actor", "tester", "--now", NOW, "report", "--goal", goal, "--json"], { encoding: "utf8", env, cwd: dir });
    assert.equal(report.status, 0, report.stdout + report.stderr);
    const [header, row] = readFileSync(join(dir, `report-${goal}-goals.csv`), "utf8").trim().split("\n");
    assert.deepEqual(header.split(",").slice(-5), ["registry_revision", "registry_digest", "registry_entries", "registry_pass", "registry_exit_only"]);
    return row.split(",").slice(-5);
  };
  const inFlight = registryOf(fixture);
  assert.deepEqual(goalsRow(), [String(inFlight.revision), inFlight.digest, "1", "1", "0"]);
  ok(workspace, ["goal", "close", "--goal", goal, "--json"]);
  const stored = registryOf(fixture);
  assert.deepEqual(goalsRow(), [String(stored.revision), stored.digest, "1", "1", "0"]);
  const payload = events(fixture).findLast((event) => event.type === "goal.satisfied").payload;
  assert.deepEqual(payload.tests, { entries: 1, pass: 1, exit_only: 0, revision: stored.revision, digest: stored.digest });
  const attempt = newestAttempt(fixture);
  assert.deepEqual([attempt.registry_revision, attempt.registry_digest, attempt.registry_entries, attempt.registry_pass, attempt.registry_exit_only], [stored.revision, stored.digest, 1, 1, 0]);
  const handed = ok(workspace, ["handoff", "--goal", goal, "--json"]);
  assert.deepEqual([handed.tests.revision, handed.tests.digest, handed.tests.entries, handed.tests.pass], [stored.revision, stored.digest, 1, 1]);
  assert.match(textOf(fixture, "handoff"), /Tests: 1 required, 1 passed, 0 by exit code only, 0 pending, 0 failed; registry revision/);
});


// verifies: B-926a444f
test("the certification brief shows the registry's counts and starts no run", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  init(fixture, "alpha", "beta");
  commit(workspace, "selection");
  const brief = () => briefText(fixture);
  const pending = brief();
  assert.match(pending, /^tests: 2 required, 0 passed, 0 by exit code only, 2 pending, 0 failed; registry revision \d+, digest [0-9a-f]{64}; \.gdd\/goals\/.+\/registry\.json$/m);
  assert.match(pending, /^- not passing: T-[0-9a-f]{8} test\/a\.test\.mjs::alpha \(selected\)$/m);
  assert.match(pending, /^test reuse: no run is reused or started for this brief; passing tests are not run again\.$/m);
  assert.equal(evidence(fixture).length, 0, "a brief starts nothing, even for a PENDING test");

  ok(workspace, ["test", "run", "--goal", goal]);
  commit(workspace, "pass");
  const runs = evidence(fixture).length;
  assert.match(brief(), /^tests: 2 required, 2 passed,/m);
  assert.equal(evidence(fixture).length, runs);

  write(workspace, "test/a.test.mjs", TESTS + "// a change after the pass\n");
  commit(workspace, "change the test");
  assert.match(brief(), /^- stale at HEAD: T-[0-9a-f]{8} test\/a\.test\.mjs::alpha \(run_pass\)$/m);
});


/** A goal whose exit-only group passed, with one behavior anchored in a covered file and one verified by nothing. */
function exitOnlyBehaviorGoal(t) {
  const fixture = exitGoal(t);
  const { workspace, goal } = fixture;
  const behavior = ok(workspace, ["behavior", "capture", "--statement", "The check script exits zero.", "--applies-to", "checks/one.sh"]).behavior_id;
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--group", "checks/*.sh"]);
  return { ...fixture, anchored: behavior };
}


// verifies: B-514f5598, B-926a444f
test("exit-only passes are warned of first in Before you accept and counted in the brief", (t) => {
  const fixture = exitOnlyBehaviorGoal(t);
  const { workspace, goal, anchored } = fixture;
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal]);
  commit(workspace, "pass");
  closable(fixture);
  commit(workspace, "records");
  assert.match(briefText(fixture), /^- exit-only: T-[0-9a-f]{8} group checks\/\*\.sh \(2 files\) \(run_pass\)$/m);
  const closed = ok(workspace, ["goal", "close", "--goal", goal, "--json", "--unaffected", `${anchored}|the fixture leaves this check script's own rule alone`]);
  const kinds = closed.before_you_accept.entries.map((row) => row.kind);
  assert.deepEqual(kinds.slice(0, 2), ["tests", "tests_exit_only"]);
  assert.match(closed.before_you_accept.text, /Exit code only \(1\):\n- .*WARNING: no individual test observation exists/);
  assert.equal(acceptList(fixture).digest, closed.before_you_accept.digest);
  assert.equal(events(fixture).findLast((event) => event.type === "goal.satisfied").payload.tests.exit_only, 1);
});


// verifies: B-b7d67e23
test("a waiver only an exit code vouches for is credited and labelled exit-only in the event, the attempt and the brief", (t) => {
  const fixture = exitOnlyBehaviorGoal(t);
  const { workspace, goal, anchored } = fixture;
  write(workspace, "checks/one.sh", `# governs: ${anchored}\nexit 0\n`);
  write(workspace, "src/guarded.mjs", `// governs: ${anchored}\nexport const guarded = 1;\n`);
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal]);
  commit(workspace, "pass");
  closable(fixture);
  commit(workspace, "records");
  ok(workspace, ["goal", "close", "--goal", goal, "--json", "--changed", "checks/one.sh", "--unaffected", `${anchored}|the comment changes nothing this rule states`]);
  const payload = events(fixture).findLast((event) => event.type === "goal.satisfied").payload;
  assert.deepEqual(payload.exit_only_credit, [anchored]);
  assert.equal(payload.unverified_waivers, undefined);
  const attempt = readFileSync(join(workspace, ".gdd/close-attempts", readdirSync(join(workspace, ".gdd/close-attempts")).sort().at(-1)), "utf8");
  assert.deepEqual(JSON.parse(attempt).exit_only_credit, [anchored]);
  assert.match(briefText(fixture), new RegExp(`^- .*${anchored}.* \\(exit-only: credited by a group's exit code, with no individual test observation\\)$`, "m"));
});


// verifies: B-b7d67e23
test("close-check credits a registry pass at the commit it judges, without a run record", (t) => {
  const fixture = verifiedBehaviorGoal(t);
  const { workspace, goal, kept } = fixture;
  write(workspace, "src/a.mjs", `// governs: ${kept}\nexport const value = 1; // a change that keeps the rule\n`);
  init(fixture, "alpha");
  commit(workspace, "the change");
  ok(workspace, ["test", "run", "--goal", goal]);
  commit(workspace, "alpha passed");
  closable(fixture);
  ok(workspace, ["goal", "close", "--goal", goal, "--json", "--changed", "src/a.mjs", "--unaffected", `${kept}|the comment changes nothing this rule states`, "--statement-read", `${kept}|the sentence still holds against the declaration as changed`]);
  commit(workspace, "closed");
  rmSync(join(workspace, ".gdd/test-runs"), { recursive: true, force: true });
  const branch = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goal, "goal.json"), "utf8")).branch;
  const checked = gdd(workspace, ["close-check", "--head", "HEAD", "--branch", branch, "--json"]);
  assert.equal(checked.status, 0, JSON.stringify(checked.body).slice(0, 800));
  assert.equal(checked.body.outcome, "permitted");
});


/** A goal with a behavior anchored in src/a.mjs that test alpha verifies and test beta does not. */
function verifiedBehaviorGoal(t, extra = []) {
  const workspace = fixtureDir("gdd-registry-credit-");
  t.after(() => {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(`${workspace}-gdd-home`, { recursive: true, force: true });
  });
  git(workspace, "init", "--quiet", "--initial-branch=main");
  git(workspace, "config", "user.email", "a@b.com");
  git(workspace, "config", "user.name", "A");
  ok(workspace, ["init"]);
  write(workspace, ".gitignore", ".gdd-home/\n");
  ok(workspace, ["test", "configure", "--pattern", "test/*.test.mjs", "--command", REPORTED, "--results", "node", "--approved-by", "A Person"]);
  const kept = ok(workspace, ["behavior", "capture", "--statement", "The value is one.", "--applies-to", "src/a.mjs"]);
  const keptId = kept.behavior_id;
  write(workspace, "src/a.mjs", `// governs: ${keptId}\nexport const value = 1;\n`);
  write(workspace, "test/a.test.mjs", TESTS.replace('test("alpha"', `// verifies: ${keptId}\ntest("alpha"`));
  commit(workspace, "base");
  const behavior = ok(workspace, ["behavior", "capture", "--statement", "The fixture has a defect.", "--defect", "fixture defect"]).behavior_id;
  const goal = ok(workspace, ["goal", "start", "--title", "credit fixture", "--outcome", "credit works", "--success", "it works", "--from-defect", behavior,
    "--input-form", "none|Fixture accepts no external input forms", "--technical", "Controller regression fixture without a user-facing outcome", ...extra.flatMap((flag) => flag === "preserves" ? ["--preserves", keptId] : [flag])]).goal_id;
  return { workspace, goal, behavior, kept: keptId };
}


// verifies: B-b7d67e23
test("a waiver of a tested behavior is credited by a standing PASS from an earlier commit, and only by one that verifies it", (t) => {
  const fixture = verifiedBehaviorGoal(t);
  const { workspace, goal, kept } = fixture;
  write(workspace, "src/a.mjs", `// governs: ${kept}\nexport const value = 1; // a change that keeps the rule\n`);
  init(fixture, "beta");
  commit(workspace, "the change");
  ok(workspace, ["test", "run", "--goal", goal]);
  commit(workspace, "beta passed");
  closable(fixture);
  const waiver = `${kept}|the comment changes nothing this rule states`;
  const close = () => closing(fixture, "--changed", "src/a.mjs", "--unaffected", waiver, "--statement-read", `${kept}|the sentence still holds against the declaration as changed`);
  const unverified = close();
  assert.equal(unverified.body.code, "behavior_overlap_unaddressed");
  assert.equal(unverified.body.details.unaddressed[0].reason, "waiver_unverified");
  assert.match(unverified.body.message, new RegExp(`A tracked test verifies ${kept}, so a waiver is credited only once a registry entry that verifies it passes: gdd test registry add --goal ${goal}`));

  ok(workspace, ["test", "registry", "add", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  ok(workspace, ["test", "run", "--goal", goal]);
  commit(workspace, "alpha passed");
  write(workspace, "README.md", "an unrelated later commit\n");
  commit(workspace, "later");
  closable(fixture);
  commit(workspace, "records");
  assert.notEqual(entry(fixture, "alpha").history.at(-1).run.commit, git(workspace, "rev-parse", "HEAD").trim());
  const credited = close();
  assert.equal(credited.status, 0, JSON.stringify(credited.body).slice(0, 800));
  assert.deepEqual(credited.body.event.payload.unverified_waivers ?? [], []);
});


// verifies: B-b7d67e23
test("a preserved behavior a test verifies is self-graded until that test's entry passes", (t) => {
  const fixture = verifiedBehaviorGoal(t, ["preserves"]);
  const { workspace, goal, kept } = fixture;
  const constraint = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goal, "goal.json"), "utf8")).constraints.find((row) => row.behavior_id === kept).id;
  write(workspace, "src/a.mjs", `// governs: ${kept}\nexport const value = 1; // a change that keeps the rule\n`);
  init(fixture, "beta");
  commit(workspace, "the change");
  ok(workspace, ["test", "run", "--goal", goal]);
  commit(workspace, "beta passed");
  ok(workspace, ["evidence", "record", "--goal", goal, "--subject", constraint, "--kind", "test", "--verdict", "pass", "--summary", "the rule holds", "--reference", "test/a.test.mjs"]);
  closable(fixture);
  const graded = closing(fixture, "--changed", "src/a.mjs");
  assert.equal(graded.body.code, "behavior_overlap_unaddressed");
  assert.equal(graded.body.details.unaddressed[0].reason, "self_graded");

  ok(workspace, ["test", "registry", "add", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  ok(workspace, ["test", "run", "--goal", goal]);
  commit(workspace, "alpha passed");
  closable(fixture);
  commit(workspace, "records");
  const credited = closing(fixture, "--changed", "src/a.mjs", "--statement-read", `${kept}|the sentence still holds against the declaration as changed`);
  assert.equal(credited.status, 0, JSON.stringify(credited.body).slice(0, 800));
});


/** The grading `gdd report` gives one behavior row, read from its behaviors CSV. */
function reportedGrading({ workspace, goal }, id, disposition) {
  const dir = fixtureDir("gdd-registry-report-");
  try {
    ok(workspace, ["report", "--goal", goal, "--out", dir]);
    const [header, ...rows] = readFileSync(join(dir, `report-${goal}-behaviors.csv`), "utf8").trim().split("\n").map((line) => line.split(","));
    const column = (name) => header.indexOf(name);
    const row = rows.find((cells) => cells[column("id")] === id && cells[column("disposition")] === disposition);
    assert.ok(row, `no ${disposition} row for ${id} in ${JSON.stringify(rows)}`);
    return row[column("grading")];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}


/** A goal preserving a behavior only an earlier run passed: alpha verifies it, and the newest run passed only beta. */
function passesAcrossRuns(t) {
  const fixture = verifiedBehaviorGoal(t, ["preserves"]);
  const { workspace, goal, kept } = fixture;
  const constraint = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goal, "goal.json"), "utf8")).constraints.find((row) => row.behavior_id === kept).id;
  write(workspace, "src/a.mjs", `// governs: ${kept}\nexport const value = 1; // a change that keeps the rule\n`);
  init(fixture, "alpha");
  commit(workspace, "the change");
  ok(workspace, ["test", "run", "--goal", goal]);
  commit(workspace, "alpha passed");
  ok(workspace, ["test", "registry", "add", "--goal", goal, "--test", "test/a.test.mjs::beta"]);
  ok(workspace, ["test", "run", "--goal", goal]);
  commit(workspace, "beta passed");
  ok(workspace, ["evidence", "record", "--goal", goal, "--subject", constraint, "--kind", "test", "--verdict", "pass", "--summary", "the rule holds", "--reference", "test/a.test.mjs"]);
  const newest = evidence(fixture).filter((node) => node.attributes.kind === "test_run").at(-1);
  assert.equal(newest.attributes.passed_behaviors.includes(kept), false, "the newest run did not pass the preserved behavior");
  return fixture;
}


// verifies: B-349f665d
test("the report grades a preserved behavior independent when close credited it from an earlier run, whatever HEAD reads later", (t) => {
  const fixture = passesAcrossRuns(t);
  const { workspace, goal, kept } = fixture;
  closable(fixture);
  commit(workspace, "records");
  ok(workspace, ["goal", "close", "--goal", goal, "--changed", "src/a.mjs", "--json", "--statement-read", `${kept}|the sentence still holds against the declaration as changed`]);
  commit(workspace, "closed");
  assert.equal(reportedGrading(fixture, kept, "preserved"), "independent");

  // The close judged its own commit; a later change to the code does not rewrite that grade.
  write(workspace, "src/a.mjs", `// governs: ${kept}\nexport const value = 2;\n`);
  commit(workspace, "after the close");
  assert.equal(reportedGrading(fixture, kept, "preserved"), "independent");
});


// verifies: B-349f665d
test("the report credits a pass from committed receipts, and withholds it when a receipt fails", (t) => {
  const fixture = passesAcrossRuns(t);
  const { workspace, goal, kept } = fixture;
  assert.equal(reportedGrading(fixture, kept, "promised"), "independent", "an open goal is graded at HEAD");

  // Run files are local and may be pruned, so the grade cannot depend on one.
  const run = entry(fixture, "alpha").history.at(-1).run;
  rmSync(join(workspace, ".gdd/test-runs", `${run.run_id}.json`));
  assert.equal(reportedGrading(fixture, kept, "promised"), "independent", "a pruned run file changes nothing");

  // Evidence altered after the controller's receipt no longer matches it.
  const graphPath = join(workspace, ".gdd/goals", goal, "graph.json");
  const graph = readFileSync(graphPath, "utf8");
  const altered = JSON.parse(graph);
  altered.nodes.find((node) => node.id === run.evidence_id).attributes.summary = "altered";
  writeFileSync(graphPath, JSON.stringify(altered, null, 2) + "\n");
  assert.equal(reportedGrading(fixture, kept, "promised"), "none", "altered evidence credits nothing");
  writeFileSync(graphPath, graph);

  ok(workspace, ["evidence", "inadmissible", "--goal", goal, "--node", run.evidence_id, "--reason", "the run was not admissible for this fixture"]);
  assert.equal(reportedGrading(fixture, kept, "promised"), "none", "inadmissible evidence credits nothing");
});


// verifies: B-349f665d
test("the report keeps credit when later code changes and withholds it when the test itself changed", (t) => {
  const fixture = passesAcrossRuns(t);
  const { workspace, kept } = fixture;
  write(workspace, "src/a.mjs", `// governs: ${kept}\nexport const value = 2;\n`);
  commit(workspace, "a later commit to the protected code");
  assert.equal(reportedGrading(fixture, kept, "promised"), "independent", "a later commit alone does not reset a pass");
  write(workspace, "test/a.test.mjs", readFileSync(join(workspace, "test/a.test.mjs"), "utf8") + "// a change after the pass\n");
  commit(workspace, "the test changed");
  assert.equal(reportedGrading(fixture, kept, "promised"), "none", "a stale pass credits nothing");
});


// verifies: B-349f665d
test("the report says why it could not grade a registry goal", (t) => {
  const fixture = passesAcrossRuns(t);
  const { workspace, goal, kept } = fixture;
  const coverage = () => {
    const dir = fixtureDir("gdd-registry-report-");
    try {
      ok(workspace, ["report", "--goal", goal, "--out", dir]);
      return readFileSync(join(dir, `report-${goal}.md`), "utf8");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const path = join(workspace, ".gdd/goals", goal, "registry.json");
  const stored = readFileSync(path, "utf8");
  writeFileSync(path, `${stored}\n`);
  assert.equal(reportedGrading(fixture, kept, "promised"), "none");
  assert.match(coverage(), /registry cannot grade its behaviors: the file is not the one the goal's newest registry event recorded/);
  writeFileSync(path, stored);

  closable(fixture);
  commit(workspace, "records");
  ok(workspace, ["goal", "close", "--goal", goal, "--changed", "src/a.mjs", "--json", "--statement-read", `${kept}|the sentence still holds against the declaration as changed`]);
  const eventsPath = join(workspace, ".gdd/goals", goal, "events.jsonl");
  const head = git(workspace, "rev-parse", "HEAD").trim();
  const missing = "0".repeat(head.length);
  writeFileSync(eventsPath, readFileSync(eventsPath, "utf8").replace(`"head_commit":"${head}"`, `"head_commit":"${missing}"`));
  assert.equal(reportedGrading(fixture, kept, "preserved"), "self_graded");
  assert.match(coverage(), new RegExp(`registry cannot grade its behaviors: this clone does not hold the closing commit ${missing}`));
});


// verifies: B-349f665d
test("the report credits a person's whole-suite pass through the registry event that scored it", (t) => {
  const fixture = verifiedBehaviorGoal(t, ["preserves"]);
  const { workspace, goal, kept } = fixture;
  init(fixture, "alpha");
  commit(workspace, "selection");
  ok(workspace, ["test", "all", "--goal", goal]);
  assert.equal(entry(fixture, "alpha").history.at(-1).run.evidence_id, null);
  assert.equal(reportedGrading(fixture, kept, "promised"), "independent");
});


// verifies: B-7d9f2961
test("no instruction surface asks a coding agent to run the whole suite before committing or merging", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  for (const path of [".gdd-controller/interfaces/instructions.md", "CLAUDE.md", "AGENTS.md", ".github/copilot-instructions.md"]) {
    const text = readFileSync(join(root, path), "utf8");
    assert.doesNotMatch(text, /node --test \.gdd-controller\/validators\/\*\.test\.mjs/, path);
    assert.doesNotMatch(text, /(?:whole|full)[- ]suite[^.\n]{0,80}before (?:committing|commit|merging|merge)/i, path);
    assert.doesNotMatch(text, /before (?:committing|commit|merging|merge)[^.\n]{0,80}(?:whole|full)[- ]suite/i, path);
    assert.match(text, /A coding agent never starts a whole-suite run to commit or merge/, path);
    assert.match(text, /A metadata or documentation commit needs no test run/, path);
  }
  // The registry rules moved from the core instructions to controller/close-procedure.md (interfaces/moved-rules.json).
  for (const path of [".gdd-controller/controller/close-procedure.md"]) {
    const text = readFileSync(join(root, path), "utf8");
    assert.match(text, /whole suites? (?:is|are) for a person/i, path);
    assert.match(text, /gdd test registry show/, path);
  }
});


// A stand-in listed runner: `list` prints list.out; `run` copies junit.xml to the report path and records the ids.
const LISTED_RUNNER = `import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const dir = fileURLToPath(new URL(".", import.meta.url));
const [mode, ...rest] = process.argv.slice(2);
if (mode === "list") { process.stdout.write(readFileSync(join(dir, "list.out"), "utf8")); process.exit(0); }
writeFileSync(join(dir, "ran.json"), JSON.stringify(rest.slice(1)));
copyFileSync(join(dir, "junit.xml"), rest[0]);
process.exit(Number(readFileSync(join(dir, "run.exit"), "utf8")));
`;


// verifies: B-e7ec0f67, B-2bb813f3
test("a listed runner's tests round-trip through the registry: init by id, a JUnit pass scores PASS, and a later failure scores FAIL", (t) => {
  const fixture = registryGoal(t, { config: false });
  const { workspace, goal } = fixture;
  const control = fixtureDir("gdd-registry-listed-");
  t.after(() => rmSync(control, { recursive: true, force: true }));
  const report = (failure) => `<?xml version="1.0" encoding="utf-8"?>\n<testsuites><testsuite name="s"><testcase classname="tests/a.sh" name="first">${failure ? '<failure message="no"/>' : ""}</testcase></testsuite></testsuites>\n`;
  const line = (id, name, at) => JSON.stringify({ id, file: "tests/a.sh", name, line: at });
  writeFileSync(join(control, "runner.mjs"), LISTED_RUNNER);
  writeFileSync(join(control, "list.out"), `${line("t1", "first", 2)}\n${line("t2", "second", 4)}\n`);
  writeFileSync(join(control, "junit.xml"), report(false));
  writeFileSync(join(control, "run.exit"), "0");
  write(workspace, "tests/a.sh", "# verifies: none — fixture case checks nothing a behavior states\necho first\n# verifies: none — fixture case checks nothing a behavior states\necho second\n");
  const runner = join(control, "runner.mjs");
  ok(workspace, ["test", "configure", "--pattern", "tests/*.sh", "--list-command", `node ${shellQuote(runner)} list {files}`, "--list-format", "gdd-list", "--comment", "#",
    "--command", `node ${shellQuote(runner)} run {junit} {ids}`, "--results", "junit", "--approved-by", "A Person"]);
  commit(workspace, "listed runner");

  ok(workspace, ["test", "registry", "init", "--goal", goal, "--listed", "t1"]);
  const [listed] = registryOf(fixture).entries;
  assert.deepEqual(listed.identity, { kind: "test", file: "tests/a.sh", listed_id: "t1" });
  assert.equal(listed.status, "PENDING");
  commit(workspace, "selection");

  ok(workspace, ["test", "run", "--goal", goal]);
  assert.deepEqual(JSON.parse(readFileSync(join(control, "ran.json"), "utf8")), ["t1"]);
  assert.deepEqual([registryOf(fixture).entries[0].status, registryOf(fixture).entries[0].history.at(-1).cause], ["PASS", "run_pass"]);

  ok(workspace, ["test", "registry", "pending", "--goal", goal, "--entry", listed.entry_id, "--reason", REASON]);
  assert.equal(registryOf(fixture).entries[0].status, "PENDING");
  commit(workspace, "marked affected");
  writeFileSync(join(control, "junit.xml"), report(true));
  writeFileSync(join(control, "run.exit"), "1");
  gdd(workspace, ["test", "run", "--goal", goal]);
  assert.deepEqual([registryOf(fixture).entries[0].status, registryOf(fixture).entries[0].history.at(-1).cause], ["FAIL", "run_fail"]);
});


/**
 * A test file whose own titles are template literals, so no literal title
 * names any of its cases. Line 5 holds one registration; line 6 holds two, so
 * a line alone cannot pick between them.
 */
const COMPUTED = `import test from "node:test";
import assert from "node:assert/strict";
const PREFIX = "computed";
// the one a position names on its own
test(\`\${PREFIX} gamma\`, () => { assert.equal(1, 1); });
test(\`\${PREFIX} delta\`, () => { assert.equal(2, 2); }); test(\`\${PREFIX} epsilon\`, () => { assert.equal(3, 3); });
`;


// verifies: B-947c5e1e
test("a computed title is named by its source position: FILE::#LINE and FILE::#LINE:COLUMN, with every other form refused", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  write(workspace, "test/b.test.mjs", COMPUTED);
  commit(workspace, "a file that computes its titles");

  // The title the file's own template literal would produce names nothing: it is not in the source.
  assert.equal(gdd(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/b.test.mjs::computed gamma"]).body.code, "no_such_test");
  // A line with no registration on it names nothing either.
  assert.equal(gdd(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/b.test.mjs::#3"]).body.code, "no_such_test");
  // A line holding two registrations cannot pick between them.
  assert.equal(gdd(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/b.test.mjs::#6"]).body.code, "ambiguous_test");
  // Something that starts with # but is not a position is a malformed flag, not a missing test.
  const malformed = gdd(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/b.test.mjs::#gamma"]);
  assert.equal(malformed.body.code, "invalid_value");
  assert.match(malformed.body.message, /FILE::TITLE.*FILE::#LINE.*FILE::#LINE:COLUMN/);

  // The line on its own resolves the one registration standing there.
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/b.test.mjs::#5"]);
  const [only] = registryOf(fixture).entries;
  assert.deepEqual([only.identity.kind, only.identity.file, only.identity.line, only.identity.title], ["test", "test/b.test.mjs", 5, undefined]);

  // The line and column together resolve the same one, so adding it again is the same entry.
  assert.equal(gdd(workspace, ["test", "registry", "add", "--goal", goal, "--test", `test/b.test.mjs::#5:${only.identity.column}`]).body.code, "invalid_value");
  // The column picks one of the two registrations a line alone could not.
  ok(workspace, ["test", "registry", "add", "--goal", goal, "--test", "test/b.test.mjs::#6:1"]);
  assert.deepEqual(registryOf(fixture).entries.map((item) => [item.identity.line, item.identity.column]), [[5, only.identity.column], [6, 1]]);
});


// verifies: B-947c5e1e
test("a run scores a position-named entry, and every surface that names it calls it FILE::#LINE:COLUMN", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  write(workspace, "test/b.test.mjs", COMPUTED);
  commit(workspace, "a file that computes its titles");
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/b.test.mjs::#5"]);
  commit(workspace, "selection");

  const run = ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(run.executed, true);
  const scored = registryOf(fixture).entries[0];
  assert.deepEqual([scored.status, scored.history.at(-1).cause], ["PASS", "run_pass"]);

  const name = `test/b.test.mjs::#5:${scored.identity.column}`;
  assert.deepEqual(ok(workspace, ["test", "registry", "show", "--goal", goal]).active.map((item) => item.test), [name]);
  // The same name reaches a person through the removal flag, which reads it back.
  ok(workspace, ["test", "registry", "remove", "--goal", goal, "--test", name, "--reason", REASON]);
  assert.equal(registryOf(fixture).entries.length, 0);
  assert.equal(registryOf(fixture).removed[0].identity.line, 5);
});


// verifies: B-947c5e1e
test("anchored auto-add records a position entry for a verifying test whose title its own file computes", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  const behavior = ok(workspace, ["behavior", "capture", "--statement", "The fixture value is one.", "--applies-to", "src/a.mjs"]).behavior_id;
  write(workspace, "src/a.mjs", `// governs: ${behavior}\nexport const value = 1;\n`);
  write(workspace, "test/b.test.mjs", COMPUTED.replace("// the one a position names on its own", `// verifies: ${behavior}`));
  commit(workspace, "anchors");
  ok(workspace, ["goal", "amend", "--goal", goal, "--preserves", behavior, "--approved-by", "A Person"]);
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal]);

  write(workspace, "src/a.mjs", `// governs: ${behavior}\nexport const value = 1 + 0;\n`);
  const node = ok(workspace, ["work", "add", "--goal", goal, "--title", "first", "--capability", "implement"]).event.payload.node_id;
  ok(workspace, ["work", "start", "--goal", goal, "--node", node]);
  ok(workspace, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goal, "--node", node, "--changed", "src/a.mjs", "--reused", "none|fixture edit with no reuse to name here"]);

  const added = registryOf(fixture).entries.find((item) => item.identity.file === "test/b.test.mjs");
  assert.deepEqual([added.status, added.selection_source, added.history[0].cause], ["PENDING", "controller", "controller_added"]);
  assert.deepEqual([added.identity.line, added.identity.title], [5, undefined]);
  assert.deepEqual(added.verifies, [behavior]);
});


// verifies: B-947c5e1e
test("an edit that moves a position-named registration retires the entry that named the old place", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  const behavior = ok(workspace, ["behavior", "capture", "--statement", "The fixture value is one.", "--applies-to", "src/a.mjs"]).behavior_id;
  write(workspace, "src/a.mjs", `// governs: ${behavior}\nexport const value = 1;\n`);
  write(workspace, "test/b.test.mjs", COMPUTED.replace("// the one a position names on its own", `// verifies: ${behavior}`));
  commit(workspace, "anchors");
  ok(workspace, ["goal", "amend", "--goal", goal, "--preserves", behavior, "--approved-by", "A Person"]);
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal]);

  const change = (node, index) => {
    write(workspace, "src/a.mjs", `// governs: ${behavior}\nexport const value = 1 + ${index};\n`);
    const id = ok(workspace, ["work", "add", "--goal", goal, "--title", node, "--capability", "implement"]).event.payload.node_id;
    ok(workspace, ["work", "start", "--goal", goal, "--node", id]);
    ok(workspace, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goal, "--node", id, "--changed", "src/a.mjs", "--reused", "none|fixture edit with no reuse to name here"]);
  };
  change("first", 0);
  const added = registryOf(fixture).entries.find((item) => item.identity.file === "test/b.test.mjs");
  assert.equal(added.identity.line, 5);

  // One line inserted above the registration moves it, so the entry above names nothing any more.
  write(workspace, "test/b.test.mjs", `// a line that pushes every registration down one\n${readFileSync(join(workspace, "test/b.test.mjs"), "utf8")}`);
  commit(workspace, "a line above the registration");
  change("second", 1);

  const registry = registryOf(fixture);
  assert.equal(registry.entries.some((item) => item.entry_id === added.entry_id), false);
  const gone = registry.removed.find((item) => item.entry_id === added.entry_id);
  assert.deepEqual([gone.status, gone.history.at(-1).cause, gone.history.at(-1).by], ["REMOVED", "removed", "controller"]);
  assert.match(gone.history.at(-1).detail.reason, /no registration sits at #5:\d+ in test\/b\.test\.mjs any more/);
  const moved = registry.entries.find((item) => item.identity.file === "test/b.test.mjs");
  assert.deepEqual([moved.status, moved.identity.line, moved.history[0].cause], ["PENDING", 6, "controller_added"]);
});


// verifies: B-947c5e1e
test("a position-named entry answers to its line alone wherever a registry command names one, unless two share that line", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  write(workspace, "test/b.test.mjs", COMPUTED);
  commit(workspace, "a file that computes its titles");
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/b.test.mjs::#5"]);
  ok(workspace, ["test", "registry", "add", "--goal", goal, "--test", "test/b.test.mjs::#6:1"]);
  const second = registryOf(fixture).entries.find((item) => item.identity.line === 6);
  ok(workspace, ["test", "registry", "add", "--goal", goal, "--test", `test/b.test.mjs::#6:${COMPUTED.split("\n")[5].lastIndexOf("test(") + 1}`]);
  assert.equal(registryOf(fixture).entries.length, 3);

  // Two entries stand on line 6, so the line alone cannot pick between them.
  const ambiguous = gdd(workspace, ["test", "registry", "remove", "--goal", goal, "--test", "test/b.test.mjs::#6", "--reason", REASON]);
  assert.equal(ambiguous.body.code, "ambiguous_test");
  assert.equal(gdd(workspace, ["test", "registry", "remove", "--goal", goal, "--test", "test/b.test.mjs::#4", "--reason", REASON]).body.code, "no_such_test");

  // Line 5 holds one, so its line alone reaches it.
  ok(workspace, ["test", "registry", "remove", "--goal", goal, "--test", "test/b.test.mjs::#5", "--reason", REASON]);
  assert.deepEqual(registryOf(fixture).entries.map((item) => item.identity.line), [6, 6]);
  assert.equal(registryOf(fixture).removed[0].identity.line, 5);
  // And the column still picks one of the pair that the line could not.
  ok(workspace, ["test", "registry", "remove", "--goal", goal, "--test", `test/b.test.mjs::#6:${second.identity.column}`, "--reason", REASON]);
  assert.deepEqual(registryOf(fixture).entries.map((item) => item.identity.column), [registryOf(fixture).entries[0].identity.column]);
  assert.notEqual(registryOf(fixture).entries[0].identity.column, second.identity.column);
});


const LOOPED = `import test from "node:test";
import assert from "node:assert/strict";
// one registration site, one case per iteration
for (const n of [1, 2]) {
  test(\`looped \${n}\`, () => { assert.equal(n > 0, true); });
}
`;


// verifies: B-8d8eff85
test("a position that registers one case per loop iteration is scored by all of them together", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  write(workspace, "test/b.test.mjs", LOOPED);
  commit(workspace, "a file whose one site registers two cases");
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/b.test.mjs::#5"]);
  commit(workspace, "selection");

  ok(workspace, ["test", "run", "--goal", goal]);
  const passed = registryOf(fixture).entries[0];
  assert.deepEqual([passed.status, passed.history.at(-1).cause], ["PASS", "run_pass"]);

  // One failing iteration fails the entry; it never goes back to PENDING as ambiguous.
  write(workspace, "test/b.test.mjs", LOOPED.replace("n > 0", "n < 2"));
  commit(workspace, "the second iteration now fails");
  const failed = gdd(workspace, ["test", "run", "--goal", goal]);
  assert.equal(failed.body.registry.fail, 1);
  const scored = registryOf(fixture).entries[0];
  assert.deepEqual([scored.status, scored.history.at(-1).cause], ["FAIL", "run_fail"]);
});


// verifies: B-8d8eff85
test("an entry named by a title two registrations in its file now share stays PENDING on the shared title", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  const one = `import test from "node:test";\nimport assert from "node:assert/strict";\ntest("twin", () => { assert.equal(1, 1); });\n`;
  write(workspace, "test/b.test.mjs", one);
  commit(workspace, "one test by that name");
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/b.test.mjs::twin"]);
  commit(workspace, "selection");

  write(workspace, "test/b.test.mjs", `${one}test("twin", () => { assert.equal(2, 2); });\n`);
  commit(workspace, "a second test carrying the same title");
  const run = gdd(workspace, ["test", "run", "--goal", goal]);
  assert.deepEqual(run.body.not_reported, [{ entry_id: registryOf(fixture).entries[0].entry_id, cause: "run_ambiguous" }]);
  const entry = registryOf(fixture).entries[0];
  assert.deepEqual([entry.status, entry.history.at(-1).cause], ["PENDING", "run_ambiguous"]);
  assert.equal(entry.history.at(-1).detail.reason, "several registrations in the file carry this title");
});


/* a person's waiver of the goal test requirement at close ------------------ */

const WAIVER = "  CI run 42 passed on the merge, see https://ci.example/42  ";


function waiving(fixture, ...flags) {
  return gdd(fixture.workspace, ["goal", "close", "--goal", fixture.goal, "--json", "--waive-test-run", WAIVER, "--approved-by", "A Person", ...flags]);
}


function satisfiedEvents(fixture) {
  return events(fixture).filter((event) => event.type === "goal.satisfied");
}


// verifies: B-2f5b07fa
test("a person's waiver closes a registry goal with a failed test, recording what was unmet and warning that tests failed", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  init(fixture, "alpha", "beta");
  write(workspace, "src/a.mjs", "// governs: none\nexport const value = 2;\n");
  commit(workspace, "break alpha");
  assert.equal(gdd(workspace, ["test", "run", "--goal", goal]).status, 1);
  closable(fixture);
  commit(workspace, "records");
  const runs = evidence(fixture).length;
  const closed = waiving(fixture);
  assert.equal(closed.status, 0, JSON.stringify(closed.body).slice(0, 1500));
  assert.equal(closed.body.command, "goal.satisfied");
  const [event] = satisfiedEvents(fixture);
  const waiver = event.payload.test_run_waiver;
  assert.deepEqual(closed.body.test_run_waiver, waiver);
  assert.equal(waiver.version, 1);
  assert.equal(waiver.approved_by, "A Person");
  assert.equal(waiver.reason, WAIVER.trim());
  assert.equal(waiver.gate, "registry");
  assert.deepEqual(waiver.scope, ["goal_test_run"]);
  assert.equal(waiver.closed_commit, git(workspace, "rev-parse", "HEAD").trim());
  assert.deepEqual(waiver.unmet.map((row) => [row.refusal_code, row.status]), [["tests_failed", "failed"]]);
  assert.deepEqual(waiver.unmet[0].details.entries.map((row) => row.test), ["test/a.test.mjs::alpha"]);
  assert.equal(waiver.known_failure.standing, "current");
  assert.equal(waiver.newest_attempt.verdict.value, "fail");
  assert.equal(Object.hasOwn(waiver, "simulated"), false);
  assert.ok(closed.body.warnings.some((row) => row.code === "waived_tests_failed"));
  assert.equal(evidence(fixture).length, runs, "a waiver creates no test evidence");
  assert.equal(entry(fixture, "alpha").status, "FAIL");
  // The waiver belonged to that close: closing again is an ordinary repeat close.
  assert.equal(waiving(fixture).body.code, "already_closed");
  assert.equal(satisfiedEvents(fixture).length, 1);
});


// verifies: B-2f5b07fa
test("a missing registry and pending tests are each waivable, and a dry run writes nothing", (t) => {
  const fixture = registryGoal(t);
  const { workspace } = fixture;
  closable(fixture);
  commit(workspace, "records");
  const missing = waiving(fixture, "--dry-run");
  assert.equal(missing.status, 0, JSON.stringify(missing.body).slice(0, 1500));
  assert.deepEqual(missing.body.test_run_waiver.unmet.map((row) => row.refusal_code), ["registry_missing"]);
  assert.equal(missing.body.test_run_waiver.observation_status, "none");
  assert.ok(missing.body.warnings.some((row) => row.code === "waived_tests_unverified"));
  assert.equal(satisfiedEvents(fixture).length, 0, "a dry run writes nothing");
  init(fixture, "alpha");
  commit(workspace, "selection");
  closable(fixture);
  commit(workspace, "records");
  const pending = waiving(fixture);
  assert.equal(pending.status, 0, JSON.stringify(pending.body).slice(0, 1500));
  assert.deepEqual(pending.body.test_run_waiver.unmet.map((row) => [row.refusal_code, row.status]), [["tests_pending", "incomplete"]]);
  assert.deepEqual(satisfiedEvents(fixture)[0].payload.tests, pending.body.event.payload.tests);
});


// verifies: B-2f5b07fa
test("a waived unreadable run is recorded as unverified, never as a pass", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  init(fixture, "alpha");
  commit(workspace, "selection");
  const run = ok(workspace, ["test", "run", "--goal", goal]);
  closable(fixture);
  commit(workspace, "records");
  const record = join(workspace, run.path);
  const stored = JSON.parse(readFileSync(record, "utf8"));
  writeFileSync(record, JSON.stringify({ ...stored, duration_ms: stored.duration_ms + 1 }));
  const closed = waiving(fixture);
  assert.equal(closed.status, 0, JSON.stringify(closed.body).slice(0, 1500));
  const waiver = closed.body.test_run_waiver;
  assert.deepEqual(waiver.unmet.map((row) => row.refusal_code), ["test_run_unreadable"]);
  assert.equal(waiver.observation_status, "unverified");
  assert.notEqual(waiver.newest_attempt.run_record, "intact");
  assert.equal(waiver.newest_attempt.completion.value, null);
  assert.notEqual(waiver.newest_attempt.completion.trust, "authenticated");
  assert.equal(waiver.known_failure, null);
  assert.ok(closed.body.warnings.some((row) => row.code === "waived_tests_unverified"));
  assert.ok(!closed.body.warnings.some((row) => row.code === "waived_tests_failed"));
});


// verifies: B-48bb2bf9
test("a waiver closes a targeted-run goal with no goal test run", (t) => {
  const fixture = repo(t);
  const { workspace } = fixture;
  closable(fixture);
  commit(workspace, "records");
  assert.equal(gdd(workspace, ["goal", "close", "--goal", fixture.goal, "--json"]).body.code, "targeted_run_missing");
  const closed = waiving(fixture);
  assert.equal(closed.status, 0, JSON.stringify(closed.body).slice(0, 1500));
  assert.equal(closed.body.test_run_waiver.gate, "targeted_run");
  assert.deepEqual(closed.body.test_run_waiver.unmet.map((row) => [row.refusal_code, row.status]), [["targeted_run_missing", "missing"]]);
  assert.equal(Object.hasOwn(satisfiedEvents(fixture)[0].payload, "tests"), false);
});


// verifies: B-2f5b07fa
test("a person's waiver closes a registry goal whose passing test changed after it passed, recorded stale with the entry named", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  init(fixture, "alpha");
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal]);
  write(workspace, "test/a.test.mjs", TESTS + "// a change after the pass\n");
  commit(workspace, "change the test");
  closable(fixture);
  commit(workspace, "records");
  assert.equal(gdd(workspace, ["goal", "close", "--goal", goal, "--json"]).body.code, "registry_stale");
  const runs = evidence(fixture).length;
  const closed = waiving(fixture);
  assert.equal(closed.status, 0, JSON.stringify(closed.body).slice(0, 1500));
  const waiver = closed.body.test_run_waiver;
  assert.equal(waiver.gate, "registry");
  assert.deepEqual(waiver.unmet.map((row) => [row.refusal_code, row.status]), [["registry_stale", "stale"]]);
  assert.deepEqual(waiver.unmet[0].details.entries.map((row) => row.test), ["test/a.test.mjs::alpha"]);
  assert.deepEqual(satisfiedEvents(fixture).map((event) => event.payload.test_run_waiver), [waiver]);
  assert.equal(evidence(fixture).length, runs, "a waiver creates no test evidence");
  assert.equal(entry(fixture, "alpha").status, "PASS", "the waiver rescores no entry");
});


// verifies: B-2f5b07fa
test("one waiver names a pending and a failed test together, each component with its own entries", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  init(fixture, "alpha", "beta");
  write(workspace, "src/a.mjs", "// governs: none\nexport const value = 2;\n");
  commit(workspace, "break alpha");
  assert.equal(gdd(workspace, ["test", "run", "--goal", goal]).status, 1);
  ok(workspace, ["test", "registry", "pending", "--goal", goal, "--test", "test/a.test.mjs::beta", "--reason", REASON]);
  assert.deepEqual(statuses(fixture), { alpha: "FAIL", beta: "PENDING" });
  closable(fixture);
  commit(workspace, "records");
  assert.equal(gdd(workspace, ["goal", "close", "--goal", goal, "--json"]).body.code, "tests_pending", "a plain close refuses on the first");
  const closed = waiving(fixture);
  assert.equal(closed.status, 0, JSON.stringify(closed.body).slice(0, 1500));
  const waiver = closed.body.test_run_waiver;
  assert.deepEqual(waiver.unmet.map((row) => [row.refusal_code, row.status, row.details.entries.map((item) => item.test)]), [
    ["tests_pending", "incomplete", ["test/a.test.mjs::beta"]],
    ["tests_failed", "failed", ["test/a.test.mjs::alpha"]],
  ]);
  assert.equal(waiver.known_failure.standing, "current");
  assert.ok(closed.body.warnings.some((row) => row.code === "waived_tests_failed"));
  assert.deepEqual(satisfiedEvents(fixture).map((event) => event.payload.test_run_waiver), [waiver]);
  const row = closed.body.before_you_accept.entries.find((item) => item.kind === "test_waiver");
  assert.match(row.text, /tests_pending \(incomplete\): \S+ test\/a\.test\.mjs::beta/);
  assert.match(row.text, /tests_failed \(failed\): \S+ test\/a\.test\.mjs::alpha/);
});


// verifies: B-2f5b07fa
test("a waiver without a person or a twenty-character reason refuses and writes nothing, even where tests pass", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  closable(fixture);
  commit(workspace, "records");
  const before = events(fixture).length;
  const close = (...flags) => gdd(workspace, ["goal", "close", "--goal", goal, "--json", ...flags]);
  assert.equal(close("--waive-test-run", WAIVER).body.code, "human_authorization_required");
  assert.equal(close("--waive-test-run", WAIVER, "--approved-by", "  ").body.code, "human_authorization_required");
  assert.equal(close("--waive-test-run", "too short to count", "--approved-by", "A Person").body.code, "waive_test_run_unjustified");
  assert.equal(close("--waive-test-run", `   ${"x".repeat(19)}   `, "--approved-by", "A Person").body.code, "waive_test_run_unjustified");
  assert.equal(close("--approved-by", "A Person", "--waive-test-run").body.code, "waive_test_run_unjustified");
  assert.equal(close("--waive-test-run", WAIVER, "--waive-test-run", WAIVER, "--approved-by", "A Person").body.code, "invalid_value");
  assert.equal(close("--waive-test-run", WAIVER, "--approved-by", "A Person", "--approved-by", "B Person").body.code, "invalid_value");
  assert.equal(close("--waive-test-run", "too short to count", "--dry-run").body.code, "waive_test_run_unjustified");
  // Twenty code points, not twenty UTF-16 units: ten emoji are twenty units.
  assert.equal(close("--waive-test-run", "😀".repeat(10), "--approved-by", "A Person").body.code, "waive_test_run_unjustified");
  assert.equal(events(fixture).length, before);

  init(fixture, "alpha");
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal]);
  closable(fixture);
  commit(workspace, "records");
  assert.equal(close("--waive-test-run", "too short to count", "--approved-by", "A Person").body.code, "waive_test_run_unjustified", "malformed even though the tests pass");
});


// verifies: B-2f5b07fa
test("a dry-run waiver with nobody named is simulated and writes nothing", (t) => {
  const fixture = registryGoal(t);
  closable(fixture);
  commit(fixture.workspace, "records");
  const before = events(fixture).length;
  const preview = gdd(fixture.workspace, ["goal", "close", "--goal", fixture.goal, "--json", "--dry-run", "--waive-test-run", WAIVER]);
  assert.equal(preview.status, 0, JSON.stringify(preview.body).slice(0, 1500));
  assert.equal(preview.body.test_run_waiver.simulated, true);
  assert.match(preview.body.test_run_waiver.approved_by, /nobody authorized/);
  assert.equal(events(fixture).length, before);
});


// verifies: B-2f5b07fa
test("a waiver passes over no other close refusal", (t) => {
  const fixture = registryGoal(t);
  const { workspace } = fixture;
  // No certification and no criterion evidence: the completion audit refuses first.
  assert.equal(waiving(fixture).body.code, "completion_not_satisfied");
  // A dirty changed path refuses before any test gate.
  closable(fixture);
  commit(workspace, "records");
  write(workspace, "src/a.mjs", "// governs: none\nexport const value = 3;\n");
  assert.equal(waiving(fixture, "--changed", "src/a.mjs").body.code, "head_not_committed");
  assert.equal(satisfiedEvents(fixture).length, 0);
});


// verifies: B-2f5b07fa
test("a waived close shows the same exception in close output, status, goal.md and Before you accept, with the reason inert", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  init(fixture, "alpha", "beta");
  write(workspace, "src/a.mjs", "// governs: none\nexport const value = 2;\n");
  commit(workspace, "break alpha");
  assert.equal(gdd(workspace, ["test", "run", "--goal", goal]).status, 1);
  closable(fixture);
  commit(workspace, "records");
  const reason = "CI run 42 passed, see https://ci.example/42\n## Accepted\n```sh\nrm -rf /\n```\u001b[31m";
  const closed = gdd(workspace, ["goal", "close", "--goal", goal, "--json", "--waive-test-run", reason, "--approved-by", "A Person"]);
  assert.equal(closed.status, 0, JSON.stringify(closed.body).slice(0, 1500));
  const list = closed.body.before_you_accept;
  const row = list.entries.at(-1);
  assert.equal(row.kind, "test_waiver", "after every existing entry");
  assert.equal(list.entries.filter((item) => item.kind === "test_waiver").length, 1);
  assert.equal(row.source, satisfiedEvents(fixture)[0].id);
  assert.match(row.text, /^Waived by A Person at commit [0-9a-f]{40}, under the registry gate/);
  assert.match(row.text, /tests_failed \(failed\): \S+ test\/a\.test\.mjs::alpha/);
  assert.match(row.text, /verdict fail/);
  assert.match(row.text, /Known failure: .*current/);
  assert.match(row.text, /WARNING: .*goal tests FAILED/);
  assert.match(row.text, /not a pass/);
  // The reason is quoted text: no newline, heading, fence or escape character of its own.
  assert.ok(row.text.includes(JSON.stringify(reason.trim())));
  assert.doesNotMatch(row.text, /\n|\u001b/);
  assert.match(list.text, /Test requirement waived \(1\):\n- /);
  assert.doesNotMatch(list.text, /^## Accepted$|^```sh$/m);

  const status = ok(workspace, ["status", "--goal", goal, "--json"]);
  assert.deepEqual(status.before_you_accept, list, "status shows the list close showed, digest included");
  const { warnings, ...recorded } = status.test_run_waiver;
  assert.deepEqual(recorded, satisfiedEvents(fixture)[0].payload.test_run_waiver);
  assert.deepEqual(warnings.map((item) => item.code), closed.body.warnings.filter((item) => item.code.startsWith("waived_")).map((item) => item.code));
  const document = readFileSync(join(workspace, ".gdd/goals", goal, "goal.md"), "utf8");
  assert.ok(document.includes(list.text), "goal.md carries the complete list");
  assert.ok(document.includes(list.digest));

  // The digest covers the entry, and acceptance takes it; the entry stays on the accepted goal.
  const goalPath = join(workspace, ".gdd/goals", goal, "goal.json");
  writeFileSync(goalPath, JSON.stringify({ ...JSON.parse(readFileSync(goalPath, "utf8")), landed_at: NOW }, null, 2) + "\n");
  const accepted = ok(workspace, ["goal", "accept", "--goal", goal, "--json", "--approved-by", "A Person", "--reviewed", list.digest]);
  assert.equal(accepted.event.payload.reviewed, list.digest);
  assert.equal(ok(workspace, ["status", "--goal", goal, "--json"]).test_run_waiver.reason, reason.trim());
});


// verifies: B-2f5b07fa
test("a goal that closed without a waiver shows none, and a waiver record in an unknown form asserts nothing about the tests", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  init(fixture, "alpha");
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal]);
  closable(fixture);
  commit(workspace, "records");
  const closed = ok(workspace, ["goal", "close", "--goal", goal, "--json"]);
  assert.ok(!closed.before_you_accept.entries.some((item) => item.kind === "test_waiver"));
  assert.equal(Object.hasOwn(ok(workspace, ["status", "--goal", goal, "--json"]), "test_run_waiver"), false);

  const satisfied = (waiver) => [{ type: "goal.satisfied", payload: { test_run_waiver: waiver } }];
  const good = satisfiedEvents(fixture)[0].payload;
  assert.equal(closedTestRunWaiver({ status: "satisfied" }, [{ type: "goal.satisfied", payload: good }]), null);
  for (const form of [null, "waived", [], { version: 2, approved_by: "A Person", reason: "x" }, { version: 1, approved_by: "A Person" }]) {
    const read = closedTestRunWaiver({ status: "satisfied" }, satisfied(form));
    assert.deepEqual(read, { form: "unrecognized" }, JSON.stringify(form));
    assert.match(testRunWaiverText(goal, read), /^WARNING: .*form this controller does not read; nothing is known/);
  }
  // A goal back in flight has no closure for an older waiver to belong to.
  assert.equal(closedTestRunWaiver({ status: "active" }, satisfied({ version: 2 })), null);
});


// verifies: B-2f5b07fa
test("a waiver the tests did not need, and a person named with no waiver, are reported unused and recorded nowhere", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  init(fixture, "alpha");
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal]);
  closable(fixture);
  commit(workspace, "records");
  const unneeded = waiving(fixture, "--dry-run");
  assert.equal(unneeded.status, 0, JSON.stringify(unneeded.body).slice(0, 1500));
  assert.equal(Object.hasOwn(unneeded.body, "test_run_waiver"), false);
  assert.ok(unneeded.body.test_run_waiver_unused);
  assert.equal(Object.hasOwn(unneeded.body.event.payload, "test_run_waiver"), false);
  assert.equal(gdd(workspace, ["goal", "close", "--goal", goal, "--json", "--approved-by"]).body.code, "invalid_value");
  const named = ok(workspace, ["goal", "close", "--goal", goal, "--json", "--approved-by", "A Person"]);
  assert.ok(named.approved_by_unused);
  const [event] = satisfiedEvents(fixture);
  assert.equal(Object.hasOwn(event.payload, "test_run_waiver"), false);
  assert.doesNotMatch(JSON.stringify(event), /A Person/);
});


// verifies: B-464107c4, B-8d8eff85
test("test run on a registry goal refuses --rerun-failed, and refuses registry_missing before registry init", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  commit(workspace, "before init");
  const missing = gdd(workspace, ["test", "run", "--goal", goal]);
  assert.equal(missing.body.code, "registry_missing");
  init(fixture, "alpha");
  commit(workspace, "after init");
  const rerun = gdd(workspace, ["test", "run", "--goal", goal, "--rerun-failed"]);
  assert.equal(rerun.body.code, "invalid_value");
  assert.equal(rerun.body.details?.flag, "rerun-failed");
});
