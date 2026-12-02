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


// verifies: B-e7ec0f67
test("init fills the registry PENDING with provenance, and refuses a second fill and unknown tests", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  assert.equal(gdd(workspace, ["test", "registry", "show", "--goal", goal]).body.state, "missing");
  assert.equal(gdd(workspace, ["test", "registry", "add", "--goal", goal, "--test", "test/a.test.mjs::alpha"]).body.code, "registry_missing");
  assert.equal(gdd(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::nope"]).body.code, "no_such_test");
  assert.equal(gdd(workspace, ["test", "registry", "init", "--goal", goal, "--test", "other/b.test.mjs::x"]).body.code, "test_command_unconfigured");
  assert.equal(gdd(workspace, ["test", "registry", "init", "--goal", goal]).body.code, "missing_argument");
  assert.equal(gdd(workspace, ["test", "registry", "init", "--goal", goal, "--empty", "--reason", "too short"]).body.code, "invalid_value");

  const started = init(fixture, "alpha");
  assert.equal(started.command, "test registry init");
  const stored = registryOf(fixture);
  assert.equal(stored.revision, 1);
  assert.equal(stored.initial_selection.kind, "agent");
  assert.deepEqual(stored.entries[0].history.map((row) => [row.from, row.to, row.cause, row.by]), [[null, "PENDING", "selected", "agent"]]);
  assert.match(stored.entries[0].entry_id, /^T-[0-9a-f]{8}$/);
  assert.equal(gdd(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::beta"]).body.code, "registry_exists");

  const listed = ok(workspace, ["test", "registry", "show", "--goal", goal]);
  assert.equal(listed.entries, 1);
  assert.equal(listed.active[0].status, "PENDING");
  assert.equal(listed.active[0].last_cause, "selected");
  assert.equal(ok(workspace, ["status", "--goal", goal]).tests.pending, 1);
  assert.match(readFileSync(join(workspace, ".gdd/goals", goal, "goal.md"), "utf8"), /## Required tests[\s\S]*test\/a\.test\.mjs::alpha/);
});


// verifies: B-e7ec0f67
test("an empty selection records its reason, and additions, removals and pending moves keep their history", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--empty", "--reason", "documentation only: no test applies to this goal"]);
  assert.equal(registryOf(fixture).initial_selection.kind, "empty");
  assert.equal(registryOf(fixture).entries.length, 0);

  ok(workspace, ["test", "registry", "add", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  assert.equal(entry(fixture, "alpha").history[0].cause, "agent_added");
  assert.equal(gdd(workspace, ["test", "registry", "add", "--goal", goal, "--test", "test/a.test.mjs::alpha"]).body.code, "invalid_value");
  assert.equal(gdd(workspace, ["test", "registry", "pending", "--goal", goal, "--test", "test/a.test.mjs::alpha", "--reason", REASON]).body.code, "invalid_value");
  assert.equal(gdd(workspace, ["test", "registry", "remove", "--goal", goal, "--test", "test/a.test.mjs::alpha", "--reason", "short"]).body.code, "invalid_value");

  ok(workspace, ["test", "registry", "remove", "--goal", goal, "--test", "test/a.test.mjs::alpha", "--reason", REASON]);
  const removed = registryOf(fixture);
  assert.equal(removed.entries.length, 0);
  assert.equal(removed.removed[0].status, "REMOVED");
  assert.equal(removed.removed[0].history.at(-1).detail.reason, REASON);
  ok(workspace, ["test", "registry", "add", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  assert.deepEqual(entry(fixture, "alpha").history.map((row) => row.to), ["PENDING", "REMOVED", "PENDING"]);
  assert.equal(registryOf(fixture).removed.length, 0);
});


// verifies: B-f7b0ea14
test("a behavior's full read names each test that verifies it with the verdict and time of the run that last scored it", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal, behavior } = fixture;
  write(workspace, "test/a.test.mjs", TESTS.replace('test("alpha"', `// verifies: ${behavior}\ntest("alpha"`));
  const read = () => ok(workspace, ["behaviors", "--behavior", behavior, "--full", "--json"]).groups
    .flatMap(function walk(group) { return [...(group.behaviors || []), ...(group.children || []).flatMap(walk)]; })
    .find((entry) => entry.id === behavior);

  // Declared but never run: the test is named, and no run has scored it yet.
  assert.deepEqual(read().verified_by, [{ path: "test/a.test.mjs", line: 5, test: "alpha", last_run: null }]);

  init(fixture, "alpha");
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal], "2026-11-05T01:00:00Z");
  const scored = entry(fixture, "alpha").history.at(-1);
  assert.equal(scored.to, "PASS");
  assert.deepEqual(read().verified_by[0].last_run, { verdict: "PASS", at: scored.at, goal_id: goal });
});


// verifies: B-464107c4
test("a run credits reported tests even when their imports defeat the source proof, and still refuses an unproved startup", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  write(workspace, "src/a.mjs", "// governs: none\nclass Base {}\nexport class Failure extends Base {}\nexport const value = 1;\n");
  init(fixture, "alpha");
  commit(workspace, "selection");

  assert.equal(ok(workspace, ["test", "run", "--goal", goal]).passed, true);
  assert.equal(entry(fixture, "alpha").status, "PASS");

  ok(workspace, ["test", "registry", "pending", "--goal", goal, "--test", "test/a.test.mjs::alpha", "--reason", REASON]);
  write(workspace, "preload.mjs", "// governs: none\nexport {};\n");
  ok(workspace, ["test", "configure", "--pattern", "test/*.test.mjs", "--command", REPORTED.replace("node --test", "node --import=./preload.mjs --test"), "--results", "node", "--approved-by", "A Person"]);
  commit(workspace, "preload");
  const refused = gdd(workspace, ["test", "run", "--goal", goal]);
  assert.equal(refused.body.code, "test_selection_unavailable", JSON.stringify(refused.body).slice(0, 600));
  assert.equal(refused.body.details.diagnostics[0].reason, "unproved registration startup/native identity");
  assert.equal(entry(fixture, "alpha").status, "PENDING");
});


// verifies: B-464107c4, B-8d8eff85
test("a run selects PENDING and FAIL only, scores each from the report, and leaves unrelated passes alone", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  init(fixture, "alpha");
  commit(workspace, "selection");

  assert.equal(gdd(workspace, ["test", "run", "--goal", goal, "--mode", "coarse"]).body.code, "invalid_value");
  assert.equal(gdd(workspace, ["test", "run", "--goal", goal, "--mode", "targeted"]).body.code, "invalid_value");
  const first = ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(first.passed, true);
  assert.equal(entry(fixture, "alpha").status, "PASS");
  const pass = entry(fixture, "alpha").history.at(-1);
  assert.equal(pass.cause, "run_pass");
  assert.equal(pass.by, "controller");
  assert.equal(pass.detail.attribution, "case");
  assert.equal(pass.run.run_id, first.id);

  // Nothing pending: nothing executes and no run is recorded.
  const idle = ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(idle.executed, false);
  assert.equal(evidence(fixture).length, 1);
  assert.equal(entry(fixture, "alpha").history.at(-1).run.run_id, first.id);

  // A newly required test runs alone: the unrelated PASS is not run again.
  ok(workspace, ["test", "registry", "add", "--goal", goal, "--test", "test/a.test.mjs::beta"]);
  const second = ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(entry(fixture, "beta").status, "PASS");
  assert.equal(entry(fixture, "alpha").history.at(-1).run.run_id, first.id);
  assert.notEqual(entry(fixture, "beta").history.at(-1).run.run_id, first.id);

  const node = evidence(fixture).at(-1).attributes;
  assert.equal(node.run_id, second.id);
  assert.deepEqual([node.entries_pass, node.entries_pending, node.entries_fail, node.exit_only_entries], [2, 0, 0, 0]);
  assert.equal(node.registry_digest, registryOf(fixture).digest);
  const receipt = events(fixture).findLast((event) => event.type === "evidence.recorded").payload;
  assert.match(receipt.registry_fingerprint, /^[0-9a-f]{64}$/);
});


// verifies: B-464107c4, B-8d8eff85
test("a failing case is FAIL, a repaired one passes on the rerun, and the agent can return a PASS to PENDING", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  init(fixture, "alpha", "beta");
  write(workspace, "src/a.mjs", "// governs: none\nexport const value = 2;\n");
  commit(workspace, "break alpha");
  const failing = gdd(workspace, ["test", "run", "--goal", goal]);
  assert.equal(failing.status, 1);
  assert.deepEqual(statuses(fixture), { alpha: "FAIL", beta: "PASS" });

  write(workspace, "src/a.mjs", "// governs: none\nexport const value = 1;\n");
  commit(workspace, "repair alpha");
  const betaRun = entry(fixture, "beta").history.at(-1).run.run_id;
  ok(workspace, ["test", "run", "--goal", goal]);
  assert.deepEqual(statuses(fixture), { alpha: "PASS", beta: "PASS" });
  assert.equal(entry(fixture, "beta").history.at(-1).run.run_id, betaRun);

  ok(workspace, ["test", "registry", "pending", "--goal", goal, "--test", "test/a.test.mjs::beta", "--reason", REASON]);
  const moved = entry(fixture, "beta").history.at(-1);
  assert.deepEqual([moved.from, moved.to, moved.cause, moved.by, moved.detail.reason], ["PASS", "PENDING", "agent_affected", "agent", REASON]);
});


// verifies: B-464107c4, B-8d8eff85
test("a runner that cannot filter by name reruns the whole file, and scores a PASS it ran as a side effect", (t) => {
  const fixture = registryGoal(t, { config: false });
  const { workspace, goal } = fixture;
  ok(workspace, ["test", "configure", "--pattern", "test/*.test.mjs", "--command", REPORTED.replace(" --test-name-pattern={names}", ""), "--results", "node", "--approved-by", "A Person"]);
  init(fixture, "alpha", "beta");
  commit(workspace, "selection");
  const first = ok(workspace, ["test", "run", "--goal", goal]);
  assert.deepEqual(statuses(fixture), { alpha: "PASS", beta: "PASS" });
  ok(workspace, ["test", "registry", "pending", "--goal", goal, "--test", "test/a.test.mjs::beta", "--reason", REASON]);
  const second = ok(workspace, ["test", "run", "--goal", goal]);
  assert.notEqual(second.id, first.id);
  assert.equal(entry(fixture, "alpha").history.at(-1).run.run_id, second.id);
  assert.deepEqual(statuses(fixture), { alpha: "PASS", beta: "PASS" });
});


const MIXED_TESTS = `import test from "node:test";
const label = "computed";
test("alpha", () => {});
test("beta", () => { throw new Error("beta is not selected"); });
test(\`\${label} sibling\`, () => { throw new Error("the computed sibling is not selected"); });
test("outer", async (t) => {
  await t.test(\`\${label} inner\`, () => {});
  await t.test("inner", () => {});
});
test("other outer", async (t) => {
  await t.test("other inner", () => { throw new Error("the other tree is not selected"); });
});
`;


/** The titles a run's report holds, across its invocations. */
function ranTitles(run) {
  return run.groups.flatMap((group) => group.invocations).flatMap((invocation) => invocation.instances).map((item) => item.title).sort();
}


// verifies: B-464107c4
test("a run executes only selected tests in a file that also holds nested and computed-title tests", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  write(workspace, "test/a.test.mjs", MIXED_TESTS);
  init(fixture, "alpha");
  commit(workspace, "mixed tests");

  const first = ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(first.passed, true, JSON.stringify(first.groups).slice(0, 800));
  assert.deepEqual(ranTitles(first), ["alpha"]);
  assert.match(first.groups[0].invocations[0].command, /\^\(\?:alpha\)\$/);
  assert.equal(entry(fixture, "alpha").status, "PASS");
});


// verifies: B-464107c4
test("a selected nested test runs with its top-level test and that test's other nested tests, and nothing else", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  write(workspace, "test/a.test.mjs", MIXED_TESTS);
  init(fixture, "alpha", "inner");
  commit(workspace, "mixed tests");

  const first = ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(first.passed, true, JSON.stringify(first.groups).slice(0, 800));
  assert.deepEqual(ranTitles(first), ["alpha", "computed inner", "inner", "outer"]);

  ok(workspace, ["test", "registry", "pending", "--goal", goal, "--test", "test/a.test.mjs::inner", "--reason", REASON]);
  const second = ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(second.passed, true, JSON.stringify(second.groups).slice(0, 800));
  assert.deepEqual(ranTitles(second), ["computed inner", "inner", "outer"]);
  assert.equal(entry(fixture, "alpha").history.at(-1).run.run_id, first.id);
  assert.equal(entry(fixture, "inner").history.at(-1).run.run_id, second.id);
});


// verifies: B-464107c4
test("a file runs whole when a name filter truly cannot separate the selected test's top-level test", (t) => {
  const shared = `test("gamma", () => {});\n`;
  for (const form of [
    (id) => `// verifies: ${id}\ntest("twin", async (t) => {\n  // verifies: ${id}\n  await t.test("leaf", () => {});\n});\ntest("twin", () => {});\n`,
    (id) => `const label = "computed";\n// verifies: ${id}\ntest(\`\${label} root\`, async (t) => {\n  // verifies: ${id}\n  await t.test("leaf", () => {});\n});\n`,
  ]) {
    const fixture = registryGoal(t);
    const { workspace, goal, behavior } = fixture;
    const body = form(behavior);
    write(workspace, "test/a.test.mjs", `import test from "node:test";\n${body}${shared}`);
    init(fixture, "leaf");
    commit(workspace, "unseparable tests");

    const run = ok(workspace, ["test", "run", "--goal", goal]);
    assert.equal(ranTitles(run).includes("gamma"), true, body);
    assert.match(run.groups[0].invocations[0].command, /--test-name-pattern='\.\*'/, body);
    assert.equal(entry(fixture, "leaf").status, "PASS");
  }
});


// verifies: B-1d059360
test("a changed test returns to PENDING before the next run; unchanged code leaves a PASS alone", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  init(fixture, "alpha", "beta");
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal]);

  // Restart: a fresh process reads the same PASS from the stored record.
  assert.equal(ok(workspace, ["test", "run", "--goal", goal]).executed, false);
  assert.equal(entry(fixture, "alpha").status, "PASS");

  write(workspace, "test/a.test.mjs", TESTS + "// a comment changes the test's bytes\n");
  commit(workspace, "edit tests");
  const rerun = ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(rerun.executed, true);
  const causes = entry(fixture, "alpha").history.map((row) => row.cause);
  assert.deepEqual(causes, ["selected", "run_pass", "test_changed", "run_pass"]);
  assert.equal(entry(fixture, "alpha").status, "PASS");
});


// verifies: B-1d059360
test("a PASS stands when only whole-line verifies: comments in its test file change, and goes PENDING for any other byte", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  const behavior = ok(workspace, ["behavior", "capture", "--statement", "The fixture value is one.", "--applies-to", "src/a.mjs"]).behavior_id;
  init(fixture, "alpha", "beta");
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal]);

  write(workspace, "test/a.test.mjs", TESTS.replace('test("alpha"', `// verifies: ${behavior}\ntest("alpha"`));
  commit(workspace, "anchor comment only");
  assert.equal(ok(workspace, ["test", "run", "--goal", goal]).executed, false);
  assert.deepEqual(entry(fixture, "alpha").history.map((row) => row.cause), ["selected", "run_pass"]);

  write(workspace, "test/a.test.mjs", TESTS.replace('test("alpha"', `// verifies: ${behavior}\ntest("alpha"`) + "// code\n");
  commit(workspace, "anchor comment plus another byte");
  assert.equal(ok(workspace, ["test", "run", "--goal", goal]).executed, true);
  assert.deepEqual(entry(fixture, "alpha").history.map((row) => row.cause), ["selected", "run_pass", "test_changed", "run_pass"]);
});


// verifies: B-1d059360
test("work done moves a reached PASS to PENDING and adds a test that verifies the reached behavior; an unknown reach claims nothing", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  const behavior = ok(workspace, ["behavior", "capture", "--statement", "The fixture value is one.", "--applies-to", "src/a.mjs"]).behavior_id;
  write(workspace, "src/a.mjs", `// governs: ${behavior}\nexport const value = 1;\n// governs: none\nexport const other = 1;\n`);
  write(workspace, "test/a.test.mjs", TESTS.replace('test("alpha"', `// verifies: ${behavior}\ntest("alpha"`).replace('test("beta"', `// verifies: ${behavior}\ntest("beta"`));
  commit(workspace, "anchors");
  ok(workspace, ["goal", "amend", "--goal", goal, "--preserves", behavior, "--approved-by", "A Person"]);
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(entry(fixture, "alpha").status, "PASS");
  assert.deepEqual(entry(fixture, "alpha").verifies, [behavior]);

  const work = ok(workspace, ["work", "add", "--goal", goal, "--title", "first", "--capability", "implement"]).event.payload.node_id;
  ok(workspace, ["work", "start", "--goal", goal, "--node", work]);

  // Nothing about the file changed since the run: a recorded path alone demotes nothing.
  ok(workspace, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goal, "--node", work, "--changed", "src/a.mjs", "--reused", "none|fixture edit with no reuse to name here"]);
  assert.equal(entry(fixture, "alpha").status, "PASS");

  // The governed declaration changes: its PASS is stale and the other verifying test is required.
  write(workspace, "src/a.mjs", `// governs: ${behavior}\nexport const value = 1 + 0;\n// governs: none\nexport const other = 1;\n`);
  const later = ok(workspace, ["work", "add", "--goal", goal, "--title", "second", "--capability", "implement"]).event.payload.node_id;
  ok(workspace, ["work", "start", "--goal", goal, "--node", later]);
  ok(workspace, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goal, "--node", later, "--changed", "src/a.mjs", "--reused", "none|fixture edit with no reuse to name here"]);
  const alpha = entry(fixture, "alpha");
  assert.deepEqual([alpha.status, alpha.history.at(-1).cause, alpha.history.at(-1).by], ["PENDING", "controller_affected", "controller"]);
  assert.deepEqual(alpha.history.at(-1).detail.behaviors, [behavior]);
  assert.deepEqual(alpha.history.at(-1).detail.paths, ["src/a.mjs"]);
  const beta = entry(fixture, "beta");
  assert.deepEqual([beta.status, beta.selection_source, beta.history[0].cause], ["PENDING", "controller", "controller_added"]);
  assert.deepEqual(beta.history[0].detail.behaviors, [behavior]);
  assert.ok(events(fixture).findLast((event) => event.type === "work.completed").payload.registry_fingerprint);
});


/**
 * A registry goal over one file with one declaration a test protects and one that
 * governs nothing, its `value` change already recorded by an earlier `work done`.
 */
function reachedGoal(t) {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  const behavior = ok(workspace, ["behavior", "capture", "--statement", "The fixture value is one.", "--applies-to", "src/a.mjs"]).behavior_id;
  const source = (value, other) => `// governs: ${behavior}\nexport const value = ${value};\n// governs: none\nexport const other = ${other};\n`;
  write(workspace, "src/a.mjs", source("1", "1"));
  write(workspace, "test/a.test.mjs", TESTS.replace('test("alpha"', `// verifies: ${behavior}\ntest("alpha"`));
  commit(workspace, "anchors");
  ok(workspace, ["goal", "amend", "--goal", goal, "--preserves", behavior, "--approved-by", "A Person"]);
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  commit(workspace, "selection");
  const finish = (title, ...changed) => {
    const work = ok(workspace, ["work", "add", "--goal", goal, "--title", title, "--capability", "implement"]).event.payload.node_id;
    ok(workspace, ["work", "start", "--goal", goal, "--node", work]);
    ok(workspace, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goal, "--node", work, ...changed.flatMap((path) => ["--changed", path]), "--reused", "none|fixture edit with no reuse to name here"]);
  };
  // The goal's own change to the protected declaration, which the coming run covers.
  write(workspace, "src/a.mjs", source("1 + 0", "1"));
  finish("protected change", "src/a.mjs");
  commit(workspace, "protected change");
  return { ...fixture, behavior, source, finish };
}


// verifies: B-1d059360
test("work done keeps a PASS when only changes before its run reach the behavior and the file moved in a declaration that governs nothing else", (t) => {
  const fixture = reachedGoal(t);
  const { workspace, goal, source, finish } = fixture;
  ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(entry(fixture, "alpha").status, "PASS");
  const passed = entry(fixture, "alpha").history.at(-1).run;

  write(workspace, "src/a.mjs", source("1 + 0", "2"));
  write(workspace, "src/b.mjs", "// governs: none\nexport const unrelated = 1;\n");
  finish("later unrelated change", "src/b.mjs");

  const alpha = entry(fixture, "alpha");
  assert.deepEqual([alpha.status, alpha.history.at(-1).cause, alpha.history.at(-1).run.run_id], ["PASS", "run_pass", passed.run_id]);
});


// verifies: B-1d059360
test("work done still moves a PASS when the protected declaration changed after its run", (t) => {
  const fixture = reachedGoal(t);
  const { workspace, goal, behavior, source, finish } = fixture;
  ok(workspace, ["test", "run", "--goal", goal]);
  write(workspace, "src/a.mjs", source("1 + 0 + 0", "1"));
  write(workspace, "src/b.mjs", "// governs: none\nexport const unrelated = 1;\n");
  finish("later protected change", "src/b.mjs");
  const alpha = entry(fixture, "alpha");
  assert.deepEqual([alpha.status, alpha.history.at(-1).cause], ["PENDING", "controller_affected"]);
  assert.deepEqual(alpha.history.at(-1).detail.behaviors, [behavior]);
  assert.deepEqual(alpha.history.at(-1).detail.paths, ["src/a.mjs"]);
});


// verifies: B-1d059360
test("a dirty run whose protected code matches its commit keeps its PASS until a protected change after it, and one whose code does not keeps its PASS because the impact is unknown", (t) => {
  const fixture = reachedGoal(t);
  const { workspace, goal, source, finish } = fixture;
  // Unrelated dirt: the commit holds exactly what the run saw of its inputs.
  write(workspace, "src/b.mjs", "// governs: none\nexport const unrelated = 1;\n");
  ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(entry(fixture, "alpha").history.at(-1).run.dirty, true);
  write(workspace, "src/a.mjs", source("1 + 0", "2"));
  finish("after a dirty run", "src/b.mjs");
  assert.equal(entry(fixture, "alpha").status, "PASS");

  // The commit speaks for that run, so a protected change since it is a known change.
  write(workspace, "src/a.mjs", source("1 + 0 + 0", "2"));
  finish("protected change after a dirty run", "src/a.mjs");
  const known = entry(fixture, "alpha");
  assert.deepEqual([known.status, known.history.at(-1).cause], ["PENDING", "controller_affected"]);
  write(workspace, "src/a.mjs", source("1 + 0", "2"));
  commit(workspace, "unrelated");

  // Protected dirt: the commit cannot say what this run saw, so no change since it is known.
  write(workspace, "src/a.mjs", source("1 * 1", "2"));
  ok(workspace, ["test", "run", "--goal", goal]);
  const passed = entry(fixture, "alpha").history.at(-1);
  assert.deepEqual([passed.to, passed.cause, passed.run.dirty], ["PASS", "run_pass", true]);
  commit(workspace, "after the dirty protected run");
  write(workspace, "src/a.mjs", source("1 * 1 * 1", "2"));
  // The run's commit predates the edit it saw, so its record is not authenticated.
  git(workspace, "commit", "--quiet", "--allow-empty", "-m", "later");
  finish("after a dirty protected run", "src/a.mjs");
  const alpha = entry(fixture, "alpha");
  assert.deepEqual([alpha.status, alpha.history.at(-1).cause, alpha.history.at(-1).run.run_id], ["PASS", "run_pass", passed.run.run_id]);
  assert.ok(!ok(workspace, ["test", "run", "--goal", goal, "--dry-run"]).selected_entries.includes(alpha.entry_id), "an unknown impact selects nothing");

  // The agent still decides what a change affects.
  ok(workspace, ["test", "registry", "pending", "--goal", goal, "--test", "test/a.test.mjs::alpha", "--reason", REASON]);
  assert.deepEqual([entry(fixture, "alpha").status, entry(fixture, "alpha").history.at(-1).cause], ["PENDING", "agent_affected"]);
});


// verifies: B-1d059360
test("a PASS whose run commit no longer exists stays PASS at work done, and a known change's demotion is not recovered once that commit is gone", (t) => {
  const fixture = reachedGoal(t);
  const { workspace, goal, source, finish } = fixture;
  ok(workspace, ["test", "run", "--goal", goal]);
  const { commit: ran } = entry(fixture, "alpha").history.at(-1).run;
  git(workspace, "add", "-A");
  git(workspace, "commit", "--quiet", "--amend", "-m", "history rewritten after the run");
  git(workspace, "reflog", "expire", "--expire=now", "--all");
  git(workspace, "gc", "--quiet", "--prune=now");
  assert.notEqual(spawnSync("git", ["-C", workspace, "cat-file", "-e", ran]).status, 0, "the fixture removed the run's commit");

  write(workspace, "src/a.mjs", source("1 + 0 + 0", "1"));
  finish("after history moved", "src/a.mjs");
  const kept = entry(fixture, "alpha");
  assert.deepEqual([kept.status, kept.history.at(-1).cause, kept.history.at(-1).run.commit], ["PASS", "run_pass", ran]);

  // A change the commit did authenticate, demoted before that commit went, keeps its demotion.
  write(workspace, "src/a.mjs", source("1 + 0", "1"));
  commit(workspace, "after history moved");
  ok(workspace, ["test", "registry", "pending", "--goal", goal, "--test", "test/a.test.mjs::alpha", "--reason", REASON]);
  ok(workspace, ["test", "run", "--goal", goal]);
  const { commit: second } = entry(fixture, "alpha").history.at(-1).run;
  write(workspace, "src/a.mjs", source("1 + 0 + 0", "1"));
  finish("protected change while the commit exists", "src/a.mjs");
  const demoted = entry(fixture, "alpha");
  assert.deepEqual([demoted.status, demoted.history.at(-1).cause], ["PENDING", "controller_affected"]);
  git(workspace, "add", "-A");
  git(workspace, "commit", "--quiet", "--amend", "-m", "history rewritten again");
  git(workspace, "reflog", "expire", "--expire=now", "--all");
  git(workspace, "gc", "--quiet", "--prune=now");
  assert.notEqual(spawnSync("git", ["-C", workspace, "cat-file", "-e", second]).status, 0, "the fixture removed the second run's commit");
  assert.ok(ok(workspace, ["test", "run", "--goal", goal, "--dry-run"]).selected_entries.includes(demoted.entry_id), "a result with no commit to read is not recovered");
});


// verifies: B-1d059360
test("test run returns a controller_affected entry to PASS from its cited run, without running it, once nothing protected differs since that run", (t) => {
  const fixture = reachedGoal(t);
  const { workspace, goal, source, finish } = fixture;
  ok(workspace, ["test", "run", "--goal", goal]);
  const passed = entry(fixture, "alpha").history.at(-1).run;
  write(workspace, "src/a.mjs", source("1 + 0 + 0", "1"));
  finish("protected change after the run", "src/a.mjs");
  assert.equal(entry(fixture, "alpha").status, "PENDING");

  // Nothing protected differs from the run once this is reverted; `other` moved, which it does not protect.
  write(workspace, "src/a.mjs", source("1 + 0", "2"));
  const preview = ok(workspace, ["test", "run", "--goal", goal, "--dry-run"]);
  assert.deepEqual(preview.selected_entries, []);
  assert.equal(entry(fixture, "alpha").status, "PENDING", "a dry run writes nothing");

  const result = ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(result.executed, false);
  const alpha = entry(fixture, "alpha");
  assert.deepEqual([alpha.status, alpha.history.at(-1).cause, alpha.history.at(-1).by], ["PASS", "reach_recovered", "controller"]);
  assert.deepEqual(alpha.history.at(-1).run, passed);
  assert.equal(alpha.history.at(-1).detail.attribution, "case");
});


// verifies: B-1d059360
test("test run recovers nothing an agent returned, a test whose bytes changed, or a protected change still in place", (t) => {
  const fixture = reachedGoal(t);
  const { workspace, goal, source, finish } = fixture;
  ok(workspace, ["test", "run", "--goal", goal]);
  const pendingAfter = () => ok(workspace, ["test", "run", "--goal", goal, "--dry-run"]).selected_entries;
  const { entry_id: id } = entry(fixture, "alpha");

  ok(workspace, ["test", "registry", "pending", "--goal", goal, "--test", "test/a.test.mjs::alpha", "--reason", REASON]);
  assert.deepEqual(pendingAfter(), [id], "an agent's own judgement stands");
  ok(workspace, ["test", "run", "--goal", goal]);

  write(workspace, "src/a.mjs", source("1 + 0 + 0", "1"));
  finish("protected change after the run", "src/a.mjs");
  assert.deepEqual(pendingAfter(), [id], "the change it protects is still there");

  write(workspace, "src/a.mjs", source("1 + 0", "1"));
  write(workspace, "test/a.test.mjs", `${readFileSync(join(workspace, "test/a.test.mjs"), "utf8")}// changed\n`);
  assert.deepEqual(pendingAfter(), [id], "a changed test has no earlier result to return to");
});


// verifies: B-1d059360
test("work done adds no test for a behavior the agent waived, on that call or an earlier one, and still adds one for a reached behavior it did not", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  const waived = ok(workspace, ["behavior", "capture", "--statement", "The fixture value is one.", "--applies-to", "src/a.mjs"]).behavior_id;
  const kept = ok(workspace, ["behavior", "capture", "--statement", "The fixture other is one.", "--applies-to", "src/a.mjs"]).behavior_id;
  const source = (value, other) => `// governs: ${waived}\nexport const value = ${value};\n// governs: ${kept}\nexport const other = ${other};\n`;
  write(workspace, "src/a.mjs", source("1", "1"));
  write(workspace, "test/a.test.mjs", TESTS.replace('test("alpha"', `// verifies: ${waived}\ntest("alpha"`).replace('test("beta"', `// verifies: ${kept}\ntest("beta"`));
  commit(workspace, "anchors");
  ok(workspace, ["goal", "amend", "--goal", goal, "--preserves", kept, "--approved-by", "A Person"]);
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--empty", "--reason", REASON]);
  const finish = (title, ...flags) => {
    const work = ok(workspace, ["work", "add", "--goal", goal, "--title", title, "--capability", "implement"]).event.payload.node_id;
    ok(workspace, ["work", "start", "--goal", goal, "--node", work]);
    ok(workspace, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goal, "--node", work, "--changed", "src/a.mjs", "--reused", "none|fixture edit with no reuse to name here", ...flags]);
  };

  // Both governed declarations change; only the behavior the agent did not call unaffected adds its test.
  write(workspace, "src/a.mjs", source("1 + 0", "1 + 0"));
  finish("first", "--unaffected", `${waived}|the edit keeps the value this rule states`);
  assert.deepEqual(Object.keys(statuses(fixture)), ["beta"]);
  assert.deepEqual(entry(fixture, "beta").history[0].detail.behaviors, [kept]);

  // The waiver stands on the later call that does not repeat it.
  write(workspace, "src/a.mjs", source("2 - 1", "2 - 1"));
  finish("second");
  assert.deepEqual(Object.keys(statuses(fixture)), ["beta"]);
});


// verifies: B-1d059360
test("work done and test run ignore a directory path recorded in prior --changed instead of throwing EISDIR", (t) => {
  const fixture = reachedGoal(t);
  const { workspace, goal, source } = fixture;
  ok(workspace, ["test", "run", "--goal", goal]);
  write(workspace, "generated/skills/demo/SKILL.md", "# demo\n");
  commit(workspace, "generated directory");
  const w1 = ok(workspace, ["work", "add", "--goal", goal, "--title", "add generated dir", "--capability", "implement"]).event.payload.node_id;
  ok(workspace, ["work", "start", "--goal", goal, "--node", w1]);
  ok(workspace, ["work", "done", "--goal", goal, "--node", w1, "--changed", "generated/skills", "--satisfies", "SC-0001", "--claim", "fixture work recording a directory path in --changed", "--reused", "none|fixture directory path has no declarations to reuse"]);
  // Change a protected input so applyControllerReach actually calls reachSince -> differs() across prior --changed paths including generated/skills.
  write(workspace, "src/a.mjs", source("1 + 0 + 0", "1"));
  const w2 = ok(workspace, ["work", "add", "--goal", goal, "--title", "touch protected input after directory path", "--capability", "implement"]).event.payload.node_id;
  ok(workspace, ["work", "start", "--goal", goal, "--node", w2]);
  ok(workspace, ["work", "done", "--goal", goal, "--node", w2, "--changed", "src/a.mjs", "--satisfies", "SC-0001", "--claim", "fixture work modifying protected input after directory path", "--reused", "none|fixture edit with no new declarations to reuse"]);
  assert.equal(statuses(fixture).alpha, "PENDING");
  // Restore the protected input so test run's recovery path also calls reachSince -> differs() across generated/skills.
  write(workspace, "src/a.mjs", source("1 + 0", "1"));
  const dry = ok(workspace, ["test", "run", "--goal", goal, "--dry-run"]);
  assert.deepEqual(dry.selected_entries, []);
  const recovered = ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(recovered.executed, false);
  assert.equal(statuses(fixture).alpha, "PASS");
});


// verifies: B-8d8eff85
test("an exit-only group passes and fails together, attributed to the group", (t) => {
  const fixture = exitGoal(t);
  const { workspace, goal } = fixture;
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--group", "checks/*.sh"]);
  const [group] = registryOf(fixture).entries;
  assert.deepEqual(group.identity, { kind: "group", files: ["checks/one.sh", "checks/two.sh"], entry_pattern: "checks/*.sh" });
  commit(workspace, "selection");
  assert.equal(ok(workspace, ["test", "run", "--goal", goal]).passed, true);
  assert.equal(registryOf(fixture).entries[0].status, "PASS");
  assert.equal(registryOf(fixture).entries[0].history.at(-1).detail.attribution, "group_exit");
  assert.equal(ok(workspace, ["status", "--goal", goal]).tests.exit_only, 1);

  write(workspace, "checks/one.sh", "exit 3\n");
  commit(workspace, "break");
  const failing = gdd(workspace, ["test", "run", "--goal", goal]);
  assert.equal(failing.status, 1);
  assert.equal(registryOf(fixture).entries[0].status, "FAIL");
  assert.equal(registryOf(fixture).entries[0].history.at(-1).detail.attribution, "group_exit");
});


// verifies: B-8d8eff85
test("a run that dies by signal is a failed group and never a pass", (t) => {
  const fixture = exitGoal(t, "kill -9 $$\n");
  const { workspace, goal } = fixture;
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--group", "checks/*.sh"]);
  commit(workspace, "selection");
  assert.equal(gdd(workspace, ["test", "run", "--goal", goal]).status, 1);
  assert.equal(registryOf(fixture).entries[0].status, "FAIL");
});


// verifies: B-8d8eff85
test("a structured report that cannot be read keeps no pass", (t) => {
  const fixture = registryGoal(t, { config: false });
  const { workspace, goal } = fixture;
  write(workspace, "test/a.test.mjs", TESTS);
  // The test passes and its runner reports, but not in the configured form.
  ok(workspace, ["test", "configure", "--pattern", "test/*.test.mjs", "--command", "node --test --test-reporter=spec --test-name-pattern={names} {files}", "--results", "node", "--approved-by", "A Person"]);
  init(fixture, "alpha");
  commit(workspace, "selection");
  const run = gdd(workspace, ["test", "run", "--goal", goal]);
  assert.equal(run.status, 1);
  const alpha = entry(fixture, "alpha");
  assert.deepEqual([alpha.status, alpha.history.at(-1).cause], ["PENDING", "run_incomplete"]);
  assert.equal(run.body.incomplete[0].entry_id, alpha.entry_id);
});


// verifies: B-8d8eff85
test("a skipped result stays PENDING with its reason, and a test no longer in the file is reported missing", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  write(workspace, "test/a.test.mjs", TESTS.replace('test("beta", () =>', 'test("beta", { skip: true }, () =>'));
  commit(workspace, "skip");
  init(fixture, "alpha", "beta");
  commit(workspace, "selection");
  const run = gdd(workspace, ["test", "run", "--goal", goal]);
  assert.equal(run.status, 1);
  assert.deepEqual(statuses(fixture), { alpha: "PASS", beta: "PENDING" });
  assert.equal(entry(fixture, "beta").history.at(-1).cause, "run_skipped");
  assert.equal(run.body.skipped[0].entry_id, entry(fixture, "beta").entry_id);

  write(workspace, "test/a.test.mjs", TESTS.replace('test("beta"', 'test("renamed"'));
  commit(workspace, "rename");
  const missing = gdd(workspace, ["test", "run", "--goal", goal]);
  assert.equal(missing.status, 1);
  assert.equal(entry(fixture, "beta").history.at(-1).cause, "run_not_reported");
  assert.equal(entry(fixture, "beta").status, "PENDING");
});


// verifies: B-e7ec0f67, B-8d8eff85
test("a title two registrations carry is refused at selection, and one that becomes ambiguous stays PENDING with its reason", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  const duplicated = `${TESTS}test("beta", () => { assert.equal(2, 2); });\n`;
  write(workspace, "test/a.test.mjs", duplicated);
  commit(workspace, "two tests share a title");
  const refused = gdd(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::beta"]);
  assert.equal(refused.body.code, "ambiguous_test");
  assert.equal(refused.body.details.candidates.length, 2);
  assert.equal(gdd(workspace, ["test", "registry", "show", "--goal", goal]).body.state, "missing");

  write(workspace, "test/a.test.mjs", TESTS);
  commit(workspace, "titles differ again");
  init(fixture, "alpha", "beta");
  commit(workspace, "selection");
  write(workspace, "test/a.test.mjs", duplicated);
  commit(workspace, "the title is shared after selection");

  const run = gdd(workspace, ["test", "run", "--goal", goal]);
  assert.equal(run.status, 1);
  assert.deepEqual(statuses(fixture), { alpha: "PASS", beta: "PENDING" });
  const beta = entry(fixture, "beta");
  assert.deepEqual([beta.history.at(-1).cause, beta.history.at(-1).detail.reason], ["run_ambiguous", "several registrations in the file carry this title"]);
  assert.deepEqual(run.body.ambiguous, [{ entry_id: beta.entry_id, reason: "run_ambiguous" }]);
  const shown = ok(workspace, ["test", "registry", "show", "--goal", goal]).active.find((row) => row.entry_id === beta.entry_id);
  assert.deepEqual([shown.status, shown.last_cause, shown.reason], ["PENDING", "run_ambiguous", "several registrations in the file carry this title"]);

  commit(workspace, "scored");
  const again = gdd(workspace, ["test", "run", "--goal", goal]);
  assert.equal(again.status, 1);
  assert.equal(again.body.executed, false);
  assert.deepEqual(again.body.not_reported, [{ entry_id: beta.entry_id, cause: "run_ambiguous" }]);
  assert.equal(entry(fixture, "beta").history.length, beta.history.length, "the same cause is recorded once");
});


// verifies: B-8d8eff85, B-9c432645
test("in an associated test all, a title that became shared stays PENDING as ambiguous, not as unreported", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  init(fixture, "alpha", "beta");
  commit(workspace, "selection");
  write(workspace, "test/a.test.mjs", `${TESTS}test("beta", () => { assert.equal(2, 2); });\n`);
  commit(workspace, "the title is shared after selection");

  const run = ok(workspace, ["test", "all", "--goal", goal]);

  assert.deepEqual(statuses(fixture), { alpha: "PASS", beta: "PENDING" });
  const beta = entry(fixture, "beta");
  assert.deepEqual([beta.history.at(-1).cause, beta.history.at(-1).detail.reason], ["run_ambiguous", "several registrations in the file carry this title"]);
  assert.deepEqual(run.ambiguous.map((item) => [item.entry_id, item.reason]), [[beta.entry_id, "several registrations in the file carry this title"]]);
  assert.deepEqual(run.not_reported, []);
  const shown = ok(workspace, ["test", "registry", "show", "--goal", goal]).active.find((row) => row.entry_id === beta.entry_id);
  assert.deepEqual([shown.status, shown.last_cause, shown.reason], ["PENDING", "run_ambiguous", "several registrations in the file carry this title"]);
});


// verifies: B-8d8eff85, B-9c432645
test("in an associated test all on an exit-only runner, a title now shared or gone stays PENDING, as a goal run leaves it", (t) => {
  for (const [source, cause, reason] of [
    [`${TESTS}test("beta", () => { assert.equal(2, 2); });\n`, "run_ambiguous", "several registrations in the file carry this title"],
    [TESTS.replace('test("beta"', 'test("renamed"'), "run_not_reported", "the file has no test by this name"],
  ]) {
    const fixture = registryGoal(t, { config: false });
    const { workspace, goal } = fixture;
    ok(workspace, ["test", "configure", "--pattern", "test/*.test.mjs", "--command", "node {files}", "--approved-by", "A Person"]);
    commit(workspace, "exit-only runner");
    init(fixture, "alpha", "beta");
    commit(workspace, "selection");
    write(workspace, "test/a.test.mjs", source);
    commit(workspace, "the title no longer names one test");

    const run = ok(workspace, ["test", "all", "--goal", goal]);

    assert.deepEqual(statuses(fixture), { alpha: "PASS", beta: "PENDING" });
    const beta = entry(fixture, "beta");
    assert.deepEqual([beta.history.at(-1).cause, beta.history.at(-1).detail.reason], [cause, reason]);
    const listed = cause === "run_ambiguous" ? run.ambiguous : run.not_reported;
    assert.deepEqual(listed.map((item) => [item.entry_id, item.reason]), [[beta.entry_id, reason]]);
  }
});


// verifies: B-8d8eff85
test("a report that cannot say which result is this test supplies no pass, and names the entry as ambiguous", () => {
  const source = { path: "a.mjs", line: 1, column: 1, verifies: [] };
  const passing = (binding) => ({ kind: "test", title: "t", outcome: "pass", binding });
  const bound = { status: "bound", candidates: [], source };
  const forms = [
    { identity: { kind: "test", file: "a.mjs", title: "t" }, instances: [passing(bound), passing(bound)], reason: "2 results could be this test" },
    { identity: { kind: "test", file: "a.mjs", title: "t" }, instances: [passing({ status: "ambiguous", candidates: ["a.mjs:1:1", "a.mjs:9:1"] })], reason: "0 results could be this test" },
    { identity: { kind: "test", file: "a.mjs", listed_id: "t1" }, instances: [passing({ status: "ambiguous", candidates: ["t1", "t2"] })], reason: "0 results could be this test" },
  ];
  for (const { identity, instances, reason } of forms) {
    const row = { entry_id: "T-00000001", identity, status: "PENDING", selection_source: "agent", verifies: [], test_digest: null,
      history: [{ at: NOW, from: null, to: "PENDING", cause: "selected", by: "agent", run: null, detail: {} }] };
    const record = { id: "RUN-20261105T000000Z-aaaaaaaa", commit: "a".repeat(40), dirty: false, groups: [{ results: "tap", invocations: [{
      invocation_id: "i", files: ["a.mjs"], completion: "complete", report_validity: "valid", exit_code: 0, signal: null, instances,
    }] }] };
    const digests = new Map([["T-00000001", { test_digest: null, inputs_digest: "b".repeat(64) }]]);
    const summary = scoreRun({ entries: [row] }, { record, evidenceId: "EVD-0001", by: "controller", now: NOW,
      covered: new Map([["T-00000001", source]]), started: new Map([["T-00000001", 1]]), before: digests, after: digests });
    assert.equal(row.status, "PENDING");
    assert.deepEqual([row.history.at(-1).cause, row.history.at(-1).detail.reason], ["run_ambiguous", reason]);
    assert.deepEqual(summary.ambiguous.map((item) => [item.entry_id, item.reason]), [["T-00000001", reason]]);
  }
});


// verifies: B-8d8eff85
test("a test that changes while it runs stays PENDING", (t) => {
  const fixture = registryGoal(t, { config: false });
  const { workspace, goal } = fixture;
  write(workspace, "checks/self.sh", 'printf "\\n# edited\\n" >> "$0"\nexit 0\n');
  ok(workspace, ["test", "configure", "--pattern", "checks/*.sh", "--command", "sh {files}", "--approved-by", "A Person"]);
  commit(workspace, "self-editing check");
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--group", "checks/*.sh"]);
  commit(workspace, "selection");
  const run = gdd(workspace, ["test", "run", "--goal", goal]);
  assert.equal(run.status, 1);
  const [group] = registryOf(fixture).entries;
  assert.deepEqual([group.status, group.history.at(-1).cause], ["PENDING", "changed_during_run"]);
  assert.equal(run.body.changed_during_run[0].entry_id, group.entry_id);
});


/** A test file whose first run leaves a new file in the checkout, so that run's inputs differ and the next run's do not. */
const LEAVES_A_FILE = `import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import test from "node:test";
test("alpha", () => { mkdirSync("generated", { recursive: true }); if (!existsSync("generated/once.txt")) writeFileSync("generated/once.txt", "x"); });
test("beta", () => {});
`;


// verifies: B-8d8eff85, B-23f6b36f
test("a run whose inputs changed supplies no pass: its passes stay PENDING by name, and a stable run earns them", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  write(workspace, "test/a.test.mjs", LEAVES_A_FILE);
  commit(workspace, "a test that leaves a file");
  init(fixture, "alpha", "beta");
  commit(workspace, "selection");

  const unstable = gdd(workspace, ["test", "run", "--goal", goal]);
  assert.equal(unstable.status, 1);
  const stored = JSON.parse(readFileSync(join(workspace, unstable.body.path), "utf8"));
  assert.strictEqual((stored.body ?? stored).inputs, null);
  assert.deepEqual(unstable.body.unstable_inputs, { total: 1, paths: ["generated/once.txt"] });
  assert.deepEqual(statuses(fixture), { alpha: "PENDING", beta: "PENDING" });
  assert.equal(entry(fixture, "alpha").history.at(-1).cause, "run_inputs_unstable");
  assert.equal(entry(fixture, "alpha").history.at(-1).run.run_id, unstable.body.id);
  assert.deepEqual(unstable.body.inputs_unstable.map((row) => row.test).sort(), ["test/a.test.mjs::alpha", "test/a.test.mjs::beta"]);
  assert.match(unstable.body.inputs_unstable[0].reason, /inputs changed while it ran/);

  const stable = ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(stable.passed, true);
  assert.equal(stable.unstable_inputs, undefined);
  assert.deepEqual(statuses(fixture), { alpha: "PASS", beta: "PASS" });
});


// verifies: B-8d8eff85, B-23f6b36f
test("an unstable run keeps a failure it saw, and a whole-suite record with no snapshot is scored as before", () => {
  const score = (outcome, inputs) => {
    const row = { entry_id: "T-00000001", identity: { kind: "test", file: "a.mjs", title: "t" }, status: "PENDING", selection_source: "agent", verifies: [], test_digest: null,
      history: [{ at: NOW, from: null, to: "PENDING", cause: "selected", by: "agent", run: null, detail: {} }] };
    const record = { id: "RUN-20261105T000000Z-aaaaaaaa", commit: "a".repeat(40), dirty: false, ...inputs, groups: [{ results: "tap", invocations: [{
      invocation_id: "i", files: ["a.mjs"], completion: "complete", report_validity: "valid", exit_code: outcome === "pass" ? 0 : 1, signal: null,
      instances: [{ kind: "test", title: "t", outcome, binding: { status: "bound", candidates: [], source: { path: "a.mjs", line: 1, column: 1, verifies: [] } } }],
    }] }] };
    const digests = new Map([["T-00000001", { test_digest: null, inputs_digest: "b".repeat(64) }]]);
    scoreRun({ entries: [row] }, { record, evidenceId: "EVD-0001", by: "controller", now: NOW,
      covered: new Map([["T-00000001", { path: "a.mjs", line: 1, column: 1, verifies: [] }]]), started: new Map([["T-00000001", 1]]), before: digests, after: digests });
    return [row.status, row.history.at(-1).cause];
  };
  assert.deepEqual(score("pass", { inputs: null }), ["PENDING", "run_inputs_unstable"]);
  assert.deepEqual(score("fail", { inputs: null }), ["FAIL", "run_fail"]);
  assert.deepEqual(score("pass", { inputs: { files: {} } }), ["PASS", "run_pass"]);
  assert.deepEqual(score("pass", {}), ["PASS", "run_pass"], "a person's test all takes no snapshot, which is not an unstable one");
});


// verifies: B-2bb813f3, B-23f6b36f
test("migration imports nothing from a run whose inputs changed, and says so", (t) => {
  const fixture = repo(t);
  const { workspace, goal } = fixture;
  write(workspace, "test/a.test.mjs", LEAVES_A_FILE);
  commit(workspace, "a test that leaves a file");
  const earlier = ok(workspace, ["test", "run", "--goal", goal]);
  assert.deepEqual(earlier.unstable_inputs, { total: 1, paths: ["generated/once.txt"] });
  init(fixture, "alpha");
  const stored = registryOf(fixture);
  assert.equal(stored.initial_selection.kind, "migrated_pending");
  assert.match(stored.initial_selection.reason, new RegExp(`${earlier.id}.*inputs changed while it ran`));
  assert.deepEqual(statuses(fixture), { alpha: "PENDING" });
});


// verifies: B-9c432645, B-464107c4
test("a whole-suite-only runner asks for a person and starts nothing", (t) => {
  const fixture = registryGoal(t, { config: false });
  const { workspace, goal } = fixture;
  write(workspace, "checks/one.sh", "exit 0\n");
  ok(workspace, ["test", "configure", "--pattern", "checks/*.sh", "--coarse-command", "true", "--approved-by", "A Person"]);
  commit(workspace, "suite only");
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--group", "checks/*.sh"]);
  commit(workspace, "selection");
  const refused = gdd(workspace, ["test", "run", "--goal", goal]);
  assert.equal(refused.body.code, "registry_run_requires_human");
  assert.equal(refused.body.details.command, `gdd test all --goal ${goal}`);
  assert.deepEqual(refused.body.details.entries, [registryOf(fixture).entries[0].entry_id]);
  assert.equal(evidence(fixture).length, 0);
});


// verifies: B-9c432645, B-464107c4
test("test all updates the named goal's covered entries by human and stays standalone otherwise", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  init(fixture, "alpha");
  commit(workspace, "selection");
  const run = ok(workspace, ["test", "all", "--goal", goal]);
  assert.equal(run.associated_goal, goal);
  const pass = entry(fixture, "alpha").history.at(-1);
  assert.deepEqual([pass.to, pass.by, pass.run.evidence_id, pass.run.run_id], ["PASS", "human", null, run.id]);
  const event = events(fixture).findLast((row) => row.type === "registry.updated").payload;
  assert.equal(event.run_id, run.id);
  assert.match(event.run_fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(evidence(fixture).length, 0);

  // The active goal on another branch: the run stays standalone and writes nothing.
  const revision = registryOf(fixture).revision;
  git(workspace, "checkout", "--quiet", "-b", "elsewhere");
  const standalone = ok(workspace, ["test", "all"]);
  assert.deepEqual([standalone.associated_goal, standalone.association_reason], [null, "branch_mismatch"]);
  assert.equal(registryOf(fixture).revision, revision);
});


// verifies: B-9c432645, B-464107c4
test("test all without a goal scores the goal that is both active and checked out, and reports why not otherwise", (t) => {
  const { workspace, goal } = repo(t);
  const fixture = { workspace, goal };
  const branch = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goal, "goal.json"), "utf8")).branch;
  git(workspace, "checkout", "--quiet", "-B", "elsewhere");
  const away = ok(workspace, ["test", "all"]);
  assert.deepEqual([away.associated_goal, away.association_reason], [null, "branch_mismatch"]);
  git(workspace, "checkout", "--quiet", "-B", branch);
  const unmigrated = ok(workspace, ["test", "all"]);
  assert.deepEqual([unmigrated.associated_goal, unmigrated.association_reason], [null, "registry_missing"]);
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  commit(workspace, "selection");
  const associated = ok(workspace, ["test", "all"]);
  assert.equal(associated.associated_goal, goal);
  assert.equal(entry(fixture, "alpha").status, "PASS");
});


// verifies: B-9c432645
test("a run a registry cites survives retention and test prune", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  init(fixture, "alpha");
  commit(workspace, "selection");
  const cited = ok(workspace, ["test", "all", "--goal", goal]);
  const later = ok(workspace, ["test", "all", "--goal", goal], "2027-02-01T00:00:00Z");
  assert.deepEqual(later.purged, []);
  assert.equal(existsSync(join(workspace, ".gdd/test-runs", cited.id + ".json")), true);

  ok(workspace, ["test", "registry", "pending", "--goal", goal, "--test", "test/a.test.mjs::alpha", "--reason", REASON]);
  const goalRun = ok(workspace, ["test", "run", "--goal", goal]);
  ok(workspace, ["test", "registry", "pending", "--goal", goal, "--test", "test/a.test.mjs::alpha", "--reason", REASON]);
  ok(workspace, ["test", "run", "--goal", goal]);
  const pruned = ok(workspace, ["test", "prune", "--goal", goal]);
  assert.equal(pruned.goals[0].deleted.length, 0);
  assert.ok(pruned.goals[0].kept.some((row) => row.run_id === goalRun.id && row.reason === "registry"));
});


// verifies: B-286bcaf4
test("a hand-edited or deleted registry is unreadable, and no read turns it into a pass", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  init(fixture, "alpha");
  const path = join(workspace, ".gdd/goals", goal, "registry.json");
  const stored = JSON.parse(readFileSync(path, "utf8"));
  const original = readFileSync(path, "utf8");

  // Passing by hand: the event's fingerprint no longer names the file.
  stored.entries[0].status = "PASS";
  writeFileSync(path, JSON.stringify(stored, null, 2) + "\n");
  for (const args of [["test", "run", "--goal", goal], ["test", "registry", "show", "--goal", goal], ["test", "registry", "add", "--goal", goal, "--test", "test/a.test.mjs::beta"]]) {
    assert.equal(gdd(workspace, args).body.code, "registry_unreadable", args.join(" "));
  }
  assert.equal(ok(workspace, ["status", "--goal", goal]).tests.state, "unreadable");
  const standalone = ok(workspace, ["test", "all", "--goal", goal]);
  assert.deepEqual([standalone.associated_goal, standalone.association_reason], [null, "registry_unreadable"]);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).entries[0].history.length, 1);

  // A well-formed file that is not the recorded one is just as unreadable.
  writeFileSync(path, original + " ");
  assert.equal(gdd(workspace, ["test", "registry", "show", "--goal", goal]).body.code, "registry_unreadable");

  unlinkSync(path);
  assert.equal(gdd(workspace, ["test", "registry", "show", "--goal", goal]).body.code, "registry_unreadable");
  assert.equal(existsSync(path), false);
});


// verifies: B-286bcaf4, B-1d059360
test("a CRLF-only checkout of the registry, a test and its protected code reads as unchanged, and any other byte still counts", (t) => {
  const fixture = registryGoal(t);
  const { workspace, goal } = fixture;
  const crlf = (text) => text.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n");
  const toCrlf = (path) => writeFileSync(join(workspace, path), crlf(readFileSync(join(workspace, path), "utf8")));
  const behavior = ok(workspace, ["behavior", "capture", "--statement", "The fixture value is one.", "--applies-to", "src/a.mjs"]).behavior_id;
  write(workspace, "src/a.mjs", `// governs: ${behavior}\nexport const value = 1;\n`);
  write(workspace, "test/a.test.mjs", TESTS.replace('test("alpha"', `// verifies: ${behavior}\ntest("alpha"`));
  commit(workspace, "anchors");
  ok(workspace, ["goal", "amend", "--goal", goal, "--preserves", behavior, "--approved-by", "A Person"]);
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(entry(fixture, "alpha").status, "PASS");
  const registryPath = `.gdd/goals/${goal}/registry.json`;

  // Line endings alone: every read accepts the registry, and the PASS stands.
  for (const path of [registryPath, "test/a.test.mjs", "src/a.mjs"]) toCrlf(path);
  assert.equal(ok(workspace, ["test", "registry", "show", "--goal", goal]).state, "available");
  assert.equal(ok(workspace, ["test", "run", "--goal", goal]).executed, false);
  const work = ok(workspace, ["work", "add", "--goal", goal, "--title", "first", "--capability", "implement"]).event.payload.node_id;
  ok(workspace, ["work", "start", "--goal", goal, "--node", work]);
  toCrlf(registryPath);
  ok(workspace, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goal, "--node", work, "--changed", "src/a.mjs", "--reused", "none|fixture edit with no reuse to name here"]);
  assert.deepEqual(entry(fixture, "alpha").history.map((row) => row.cause), ["selected", "run_pass"]);

  // Any other byte in a CRLF registry is still unreadable.
  const stored = readFileSync(join(workspace, registryPath), "utf8");
  writeFileSync(join(workspace, registryPath), crlf(stored) + " ");
  for (const args of [["test", "registry", "show", "--goal", goal], ["test", "run", "--goal", goal]]) {
    assert.equal(gdd(workspace, args).body.code, "registry_unreadable", args.join(" "));
  }
  writeFileSync(join(workspace, registryPath), crlf(stored));

  // A CRLF test with a changed byte is changed, and reruns.
  writeFileSync(join(workspace, "test/a.test.mjs"), readFileSync(join(workspace, "test/a.test.mjs"), "utf8") + "// edited\r\n");
  commit(workspace, "crlf checkout and an edited test");
  assert.equal(ok(workspace, ["test", "run", "--goal", goal]).executed, true);
  assert.deepEqual(entry(fixture, "alpha").history.map((row) => row.cause), ["selected", "run_pass", "test_changed", "run_pass"]);

  // A CRLF protected declaration with a changed byte is reached at work done.
  writeFileSync(join(workspace, "src/a.mjs"), crlf(`// governs: ${behavior}\nexport const value = 1 + 0;\n`));
  const later = ok(workspace, ["work", "add", "--goal", goal, "--title", "second", "--capability", "implement"]).event.payload.node_id;
  ok(workspace, ["work", "start", "--goal", goal, "--node", later]);
  ok(workspace, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goal, "--node", later, "--changed", "src/a.mjs", "--reused", "none|fixture edit with no reuse to name here"]);
  assert.deepEqual([entry(fixture, "alpha").status, entry(fixture, "alpha").history.at(-1).cause], ["PENDING", "controller_affected"]);
});


// verifies: B-2bb813f3
test("migration imports a passing targeted run's tests with their run and new tests start PENDING", (t) => {
  const fixture = repo(t);
  const { workspace, goal } = fixture;
  write(workspace, "test/a.test.mjs", TESTS.replaceAll("() => {", "() => { /* the goal's own change */"));
  commit(workspace, "goal test change");
  const earlier = ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(earlier.passed, true);
  const before = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goal, "goal.json"), "utf8"));
  assert.notEqual(before.test_registry_required, true);

  ok(workspace, ["test", "registry", "init", "--goal", goal]);
  const stored = registryOf(fixture);
  assert.equal(stored.initial_selection.kind, "migrated");
  assert.equal(stored.initial_selection.imported_run_id, earlier.id);
  assert.equal(JSON.parse(readFileSync(join(workspace, ".gdd/goals", goal, "goal.json"), "utf8")).test_registry_required, true);
  assert.deepEqual(statuses(fixture), { alpha: "PASS", beta: "PASS" });
  const row = entry(fixture, "alpha");
  assert.deepEqual([row.selection_source, row.history[0].cause, row.history[0].by, row.history[0].run.run_id, row.history[0].detail.attribution], ["migration", "migrated", "controller", earlier.id, "case"]);

  // The imported digest is the file as it reads, so nothing is rerun for it.
  assert.equal(ok(workspace, ["test", "run", "--goal", goal]).executed, false);
});


// verifies: B-2bb813f3
test("migration imports a failing run's passes and failures, and an exit-only failure as a failed group", (t) => {
  const fixture = repo(t);
  const { workspace, goal } = fixture;
  write(workspace, "src/a.mjs", "// governs: none\nexport const value = 2;\n");
  write(workspace, "test/a.test.mjs", TESTS.replaceAll("() => {", "() => { /* the goal's own change */"));
  commit(workspace, "break alpha");
  assert.equal(gdd(workspace, ["test", "run", "--goal", goal]).status, 1);
  ok(workspace, ["test", "registry", "init", "--goal", goal]);
  assert.deepEqual(statuses(fixture), { alpha: "FAIL", beta: "PASS" });

  const exits = repo(t, { config: false });
  write(exits.workspace, "checks/one.sh", "exit 2\n");
  ok(exits.workspace, ["test", "configure", "--pattern", "checks/*.sh", "--coarse-command", "sh checks/one.sh", "--approved-by", "A Person"]);
  // This fixture keeps the suite lock inside the checkout, so a coarse run would otherwise see it appear.
  ok(exits.workspace, ["test-inputs", "set", "--add", ".gdd-home/**", "--approved-by", "A Person"]);
  commit(exits.workspace, "suite only");
  assert.equal(gdd(exits.workspace, ["test", "run", "--goal", exits.goal, "--mode", "coarse"]).status, 1);
  ok(exits.workspace, ["test", "registry", "init", "--goal", exits.goal]);
  const [group] = registryOf(exits).entries;
  assert.deepEqual([group.identity.kind, group.status, group.history[0].detail.attribution], ["group", "FAIL", "group_exit"]);
});


// verifies: B-2bb813f3
test("migration scores an exit-only invocation by its own exit code, not by the run's verdict", (t) => {
  const fixture = repo(t);
  const { workspace, goal } = fixture;
  write(workspace, "checks/ok.sh", "exit 0\n");
  write(workspace, "checks-broken/no.sh", "exit 2\n");
  ok(workspace, ["test", "configure", "--pattern", "checks/*.sh", "--coarse-command", "sh checks/ok.sh", "--approved-by", "A Person"]);
  ok(workspace, ["test", "configure", "--pattern", "checks-broken/*.sh", "--coarse-command", "sh checks-broken/no.sh", "--approved-by", "A Person"]);
  // This fixture keeps the suite lock inside the checkout, so a coarse run would otherwise see it appear.
  ok(workspace, ["test-inputs", "set", "--add", ".gdd-home/**", "--approved-by", "A Person"]);
  write(workspace, "src/a.mjs", "// governs: none\nexport const value = 2;\n");
  commit(workspace, "one passing exit-only group, one failing, and a structured failure");
  assert.equal(gdd(workspace, ["test", "run", "--goal", goal, "--mode", "coarse"]).status, 1);
  ok(workspace, ["test", "registry", "init", "--goal", goal]);

  assert.deepEqual(statuses(fixture), { "checks/*.sh": "PASS", "checks-broken/*.sh": "FAIL", alpha: "FAIL", beta: "PASS" });
  const passing = registryOf(fixture).entries.find((item) => item.identity.entry_pattern === "checks/*.sh");
  assert.deepEqual([passing.identity.kind, passing.history[0].cause, passing.history[0].detail.attribution], ["group", "migrated", "group_exit"]);
});


// verifies: B-2bb813f3
test("with no usable run nothing is imported: the agent's list starts PENDING, or it must say none apply", (t) => {
  const fixture = repo(t);
  const { workspace, goal } = fixture;
  assert.equal(gdd(workspace, ["test", "registry", "init", "--goal", goal]).body.code, "missing_argument");
  init(fixture, "alpha");
  const stored = registryOf(fixture);
  assert.equal(stored.initial_selection.kind, "migrated_pending");
  assert.match(stored.initial_selection.reason, /no test run is recorded/);
  assert.deepEqual(statuses(fixture), { alpha: "PENDING" });

  const other = repo(t);
  ok(other.workspace, ["test", "registry", "init", "--goal", other.goal, "--empty", "--reason", "documentation only: no test applies to this goal"]);
  assert.equal(registryOf(other).initial_selection.kind, "empty");
});


/** A goal started before either testing rule existed: it carries neither flag. */
function unflaggedGoal(t, options) {
  const fixture = repo(t, options);
  const path = join(fixture.workspace, ".gdd/goals", fixture.goal, "goal.json");
  const record = JSON.parse(readFileSync(path, "utf8"));
  delete record.test_registry_required;
  delete record.targeted_run_required;
  writeFileSync(path, JSON.stringify(record, null, 2) + "\n");
  return fixture;
}


// verifies: B-2bb813f3
test("a goal from before either testing rule is filled like any other goal in flight", (t) => {
  const fixture = unflaggedGoal(t);
  init(fixture, "alpha");
  const stored = registryOf(fixture);
  assert.equal(stored.initial_selection.kind, "migrated_pending");
  assert.match(stored.initial_selection.reason, /no test run is recorded/);
  assert.deepEqual(statuses(fixture), { alpha: "PENDING" });
  const record = JSON.parse(readFileSync(join(fixture.workspace, ".gdd/goals", fixture.goal, "goal.json"), "utf8"));
  assert.equal(record.test_registry_required, true);
});


// verifies: B-2bb813f3
test("a legacy-source goal, whose targeted_run_required is false, is filled the same way", (t) => {
  const fixture = repo(t);
  const path = join(fixture.workspace, ".gdd/goals", fixture.goal, "goal.json");
  const record = JSON.parse(readFileSync(path, "utf8"));
  record.targeted_run_required = false;
  writeFileSync(path, JSON.stringify(record, null, 2) + "\n");
  init(fixture, "alpha");
  assert.deepEqual(statuses(fixture), { alpha: "PENDING" });
  assert.equal(JSON.parse(readFileSync(path, "utf8")).test_registry_required, true);
});


// verifies: B-2bb813f3
test("a test_registry_required that is not the boolean true takes the migrating path", (t) => {
  const fixture = repo(t);
  const path = join(fixture.workspace, ".gdd/goals", fixture.goal, "goal.json");
  const record = JSON.parse(readFileSync(path, "utf8"));
  record.test_registry_required = "true";
  delete record.targeted_run_required;
  writeFileSync(path, JSON.stringify(record, null, 2) + "\n");
  init(fixture, "alpha");
  assert.equal(registryOf(fixture).initial_selection.kind, "migrated_pending");
  assert.equal(JSON.parse(readFileSync(path, "utf8")).test_registry_required, true);
});


// verifies: B-2bb813f3
test("a cancelled goal from before either rule keeps its records", (t) => {
  const fixture = unflaggedGoal(t);
  const path = join(fixture.workspace, ".gdd/goals", fixture.goal, "goal.json");
  const record = JSON.parse(readFileSync(path, "utf8"));
  record.status = "cancelled";
  writeFileSync(path, JSON.stringify(record, null, 2) + "\n");
  const refused = gdd(fixture.workspace, ["test", "registry", "init", "--goal", fixture.goal, "--test", "test/a.test.mjs::alpha"]);
  assert.equal(refused.body.code, "registry_not_applicable");
  assert.equal(refused.body.details.status, "cancelled");
  assert.equal(existsSync(join(fixture.workspace, ".gdd/goals", fixture.goal, "registry.json")), false);
});


// verifies: B-2bb813f3
test("a goal that already finished keeps its records", (t) => {
  const { workspace, goal } = repo(t);
  const path = join(workspace, ".gdd/goals", goal, "goal.json");
  const record = JSON.parse(readFileSync(path, "utf8"));
  record.status = "satisfied";
  writeFileSync(path, JSON.stringify(record, null, 2) + "\n");
  const refused = gdd(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  assert.equal(refused.body.code, "registry_not_applicable");
  assert.equal(existsSync(join(workspace, ".gdd/goals", goal, "registry.json")), false);
});


// verifies: B-464107c4, B-8d8eff85
test("an entry that changed after the run started keeps its newer status", () => {
  const history = [{ at: NOW, from: null, to: "PENDING", cause: "selected", by: "agent", run: null, detail: {} }];
  const newer = { at: NOW, from: "PENDING", to: "PENDING", cause: "agent_affected", by: "agent", run: null, detail: { reason: REASON } };
  const entryRow = { entry_id: "T-00000001", identity: { kind: "test", file: "a.mjs", title: "t" }, status: "PENDING", selection_source: "agent", verifies: [], test_digest: null, history: [...history, newer] };
  const record = { id: "RUN-20261105T000000Z-aaaaaaaa", commit: "a".repeat(40), dirty: false, groups: [{ results: "tap", invocations: [{
    invocation_id: "i", files: ["a.mjs"], completion: "complete", report_validity: "valid", exit_code: 0, signal: null,
    instances: [{ kind: "test", title: "t", outcome: "pass", binding: { status: "bound", candidates: [], source: { path: "a.mjs", line: 1, column: 1, verifies: [] } } }],
  }] }] };
  const digests = new Map([["T-00000001", { test_digest: null, inputs_digest: "b".repeat(64) }]]);
  const summary = scoreRun({ entries: [entryRow] }, { record, evidenceId: "EVD-0001", by: "controller", now: NOW,
    covered: new Map([["T-00000001", { path: "a.mjs", line: 1, column: 1, verifies: [] }]]), started: new Map([["T-00000001", 1]]), before: digests, after: digests });
  assert.deepEqual(summary.superseded_results, [{ entry_id: "T-00000001", observed: "PASS", kept: "PENDING" }]);
  assert.equal(entryRow.status, "PENDING");
  assert.equal(entryRow.history.length, 2);
});
