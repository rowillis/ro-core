// Process designer: Rodney Willis
//
// Certification is bound to the head it judged
// (GOAL-2026-10-certification-is-bound-to-the-head-it, plan slice 2, 2.10):
// goal close compares the commit the goal's own certification judged with the
// closing HEAD, refuses certification_head_mismatch when product code moved,
// lets a head moved only by controller state through with
// certification_head_advanced, and lets legacy manual evidence with no stamp
// through with certification_head_unbound.
import { reportInvocation, finishFixtureReview } from "./certification-fixture.mjs";
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import { committedChangesOutsideBookkeeping } from "../lib/testruns.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Every fixture here configures its own reviewer or none.
delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

/** The controller, without the fixture helper's commit of product paths: these tests choose every commit. */
function gdd(root, args, { now = "2026-10-31T12:00:00Z" } = {}) {
  preTargetedCloseFixture(root, args, false, { headBound: true });
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--actor", "agent", "--now", now, ...args]), { encoding: "utf8", env: { ...process.env, GDD_GATES_RUNNING: "1" } });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  const answer = JSON.parse(result.stdout);
  return args[0] === "certify" && args[1] === "run" ? finishFixtureReview(answer, (next) => gdd(root, next, { now }), args, root) : answer;
}

function git(root, ...args) {
  const result = spawnSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function write(root, path, text) {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

/** Commits the given pathspecs and returns the new HEAD. */
function commit(root, message, ...pathspecs) {
  git(root, "add", "-A", "--", ...pathspecs);
  git(root, "commit", "-q", "-m", message);
  return git(root, "rev-parse", "HEAD");
}

function workspace() {
  const root = fixtureDir("gdd-cert-head-");
  git(root, "init", "-q");
  write(root, "src/probe.mjs", "// governs: none\nexport function probe() { return 1; }\n");
  commit(root, "base", ".");
  assert.equal(gdd(root, ["init"]).ok, true);
  commit(root, "init", "gdd", "gdd.cmd");
  return root;
}

function goalJson(root, goalId) {
  return JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "goal.json"), "utf8"));
}

function graphOf(root, goalId) {
  return JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8"));
}

function satisfiedEvent(root, goalId) {
  return readFileSync(join(root, ".gdd/goals", goalId, "events.jsonl"), "utf8").trim().split("\n")
    .map((line) => JSON.parse(line)).findLast((event) => event.type === "goal.satisfied");
}

/** A goal with SC-0001 passing and its defect resolved: ready to close once certified. */
function readyGoal(root, slug, { delta = false } = {}) {
  const defect = gdd(root, ["behavior", "capture", "--statement", `The probe for ${slug} prints nothing.`,
    "--applies-to", "src/probe.mjs", "--defect", "it should print the time"]);
  assert.equal(defect.ok, true, JSON.stringify(defect));
  const started = gdd(root, ["goal", "start", "--title", "Probe run", "--outcome", "the probe prints the time",
    "--success", "the time is printed", "--slug", slug, "--from-defect", defect.behavior_id,
    "--input-form", "none|the fixture reads no input it does not control"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  gdd(root, ["work", "add", "--goal", goalId, "--title", "print it", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "the probe printed the time"]).ok, true);
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", defect.behavior_id, "--resolves-defect", "--statement", `The probe for ${slug} prints the time.`,
    ...(delta ? ["--goal", goalId] : [])]).ok, true);
  return goalId;
}

/** A passing receipt-backed goal certification at the current HEAD; returns the evidence id. */
function certifyByReceipt(root, goalId) {
  const reviewerRoot = fixtureDir("gdd-cert-head-reviewer-");
  const path = join(reviewerRoot, "reviewer.mjs");
  writeFileSync(path, `process.stdout.write(${JSON.stringify("SC-0001: MET\nVERDICT: PASS\n")});\n`);
  assert.equal(gdd(root, ["certify", "configure", "--reviewer", "fixture", "--invoke", reportInvocation(`node '${path.replaceAll("\\", "/")}' {brief}`), "--approved-by", "Rodney Willis"]).ok, true);
  const registry = gdd(root, ["test", "registry", "init", "--goal", goalId, "--empty", "--reason", "the fixture goal has no tests of its own to run"]);
  assert.equal(registry.ok, true, JSON.stringify(registry));
  const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  assert.equal(run.ok, true, JSON.stringify(run));
  const recorded = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
    "--basis", "verified", "--producer", "agent", "--certifier", "fixture", "--transcript-fingerprint", run.transcript_fingerprint,
    "--summary", "the reviewer passed it"]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  return recorded.event.payload.node_id;
}

/** A passing manual certification of `subject` at the current HEAD, with no reviewer configured; returns the evidence id. */
function certifyManually(root, goalId, subject = goalId) {
  const recorded = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", subject, "--kind", "certification",
    "--verdict", "pass", "--producer", "agent", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
    "--summary", "a person certified it"]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  return recorded.event.payload.node_id;
}

/** Rewrites one evidence attribute in place, standing in for a record written by an older or damaged controller. */
function rewriteEvidence(root, goalId, evidenceId, edit) {
  const path = join(root, ".gdd/goals", goalId, "graph.json");
  const graph = JSON.parse(readFileSync(path, "utf8"));
  edit(graph.nodes.find((node) => node.id === evidenceId).attributes);
  writeFileSync(path, `${JSON.stringify(graph, null, 2)}\n`);
}

function productCommit(root) {
  write(root, "src/probe.mjs", "// governs: none\nexport function probe() { return new Date().toISOString(); }\n");
  return commit(root, "change the probe", "src");
}

// verifies: B-a744a67d
test("goal close: a receipt-backed certification at A, then a product commit B, refuses certification_head_mismatch naming A, B and the evidence", () => {
  const root = workspace();
  const goalId = readyGoal(root, "receipt-moved");
  const certifiedAt = git(root, "rev-parse", "HEAD");
  const evidenceId = certifyByReceipt(root, goalId);
  const closingAt = productCommit(root);

  const refused = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "certification_head_mismatch");
  assert.equal(refused.details.certified_head, certifiedAt);
  assert.equal(refused.details.closing_head, closingAt);
  assert.equal(refused.details.evidence_id, evidenceId);
  assert.equal(goalJson(root, goalId).status, "active");
});

// verifies: B-a744a67d
test("goal close: a certification at A followed only by controller-state commits closes and records certification_head_advanced with those paths", () => {
  const root = workspace();
  const goalId = readyGoal(root, "state-moved");
  certifyByReceipt(root, goalId);
  write(root, ".gdd/test-runs/RUN-fixture.json", "{}\n");
  commit(root, "controller state only", ".gdd");

  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const advanced = satisfiedEvent(root, goalId).payload.certification_head_advanced;
  assert.ok(Array.isArray(advanced) && advanced.length > 0, JSON.stringify(advanced));
  assert.ok(advanced.includes(`.gdd/goals/${goalId}/events.jsonl`), JSON.stringify(advanced));
  assert.ok(advanced.includes(".gdd/test-runs/RUN-fixture.json"), JSON.stringify(advanced));
  assert.ok(advanced.every((path) => path.startsWith(".gdd/")), JSON.stringify(advanced));
  assert.equal(satisfiedEvent(root, goalId).payload.certification_head_unbound, undefined);
});

// verifies: B-a744a67d
test("goal close: a certification at the closing head closes with no head note", () => {
  const root = workspace();
  const goalId = readyGoal(root, "same-head");
  certifyManually(root, goalId);
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const payload = satisfiedEvent(root, goalId).payload;
  assert.equal(payload.certification_head_advanced, undefined);
  assert.equal(payload.certification_head_unbound, undefined);
});

// verifies: B-a744a67d
test("goal close: a work-item certification at B does not stand in for the goal certification at A", () => {
  const root = workspace();
  const goalId = readyGoal(root, "work-newer");
  const certifiedAt = git(root, "rev-parse", "HEAD");
  const goalEvidence = certifyManually(root, goalId);
  const closingAt = productCommit(root);
  certifyManually(root, goalId, "WORK-0001");

  const refused = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(refused.code, "certification_head_mismatch", JSON.stringify(refused));
  assert.equal(refused.details.certified_head, certifiedAt);
  assert.equal(refused.details.closing_head, closingAt);
  assert.equal(refused.details.evidence_id, goalEvidence);
});

// verifies: B-06085e4a
test("evidence record --manual stamps manual_head_commit with HEAD", () => {
  const root = workspace();
  const goalId = readyGoal(root, "stamped");
  const evidenceId = certifyManually(root, goalId);
  const evidence = graphOf(root, goalId).nodes.find((node) => node.id === evidenceId);
  assert.equal(evidence.attributes.manual, true);
  assert.equal(evidence.attributes.manual_head_commit, git(root, "rev-parse", "HEAD"));
  assert.equal(evidence.attributes.certification_provenance, undefined);
  const attr = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass",
    "--summary", "x", "--attr", `manual_head_commit=${"a".repeat(40)}`]);
  assert.equal(attr.code, "reserved_attribute", "only evidence record stamps the head");
});

// verifies: B-a744a67d
test("goal close: manual certification at A, then a product commit B, refuses certification_head_mismatch", () => {
  const root = workspace();
  const goalId = readyGoal(root, "manual-moved");
  const certifiedAt = git(root, "rev-parse", "HEAD");
  const evidenceId = certifyManually(root, goalId);
  const closingAt = productCommit(root);
  const refused = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(refused.code, "certification_head_mismatch", JSON.stringify(refused));
  assert.deepEqual([refused.details.certified_head, refused.details.closing_head, refused.details.evidence_id], [certifiedAt, closingAt, evidenceId]);
});

// verifies: B-a744a67d
test("goal close: manual certification recorded before the stamp existed closes and records certification_head_unbound", () => {
  const root = workspace();
  const goalId = readyGoal(root, "manual-legacy", { delta: true });
  const evidenceId = certifyManually(root, goalId);
  rewriteEvidence(root, goalId, evidenceId, (attributes) => { delete attributes.manual_head_commit; });
  // The product commit anchors the goal's amended behavior, so close has nothing but the unbound head to report.
  const [behavior] = readdirSync(join(root, ".gdd/behaviors")).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5));
  write(root, "src/probe.mjs", `// governs: ${behavior}\nexport function probe() { return new Date().toISOString(); }\n`);
  write(root, "test/probe.test.mjs", `import test from "node:test";\n\n// verifies: ${behavior}\ntest("the probe prints the time", () => {});\n`);
  commit(root, "change the probe", "src", "test");
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const payload = satisfiedEvent(root, goalId).payload;
  assert.equal(payload.certification_head_unbound, evidenceId);
  assert.equal(payload.certification_head_advanced, undefined);
});

// verifies: B-a744a67d
test("goal close: a certified head that is not a git object id, or names a commit git does not have, refuses with the raw value", () => {
  for (const [slug, head] of [["head-null", null], ["head-garbage", "not-a-commit"], ["head-short", "abc123"], ["head-unknown", "f".repeat(40)]]) {
    const root = workspace();
    const goalId = readyGoal(root, slug);
    const evidenceId = certifyManually(root, goalId);
    rewriteEvidence(root, goalId, evidenceId, (attributes) => { attributes.manual_head_commit = head; });
    const refused = gdd(root, ["goal", "close", "--goal", goalId]);
    assert.equal(refused.code, "certification_head_mismatch", `${slug}: ${JSON.stringify(refused)}`);
    assert.equal(refused.details.certified_head, head, slug);
    assert.equal(refused.details.evidence_id, evidenceId, slug);
  }
});

// verifies: B-a744a67d
test("goal close: receipt-backed evidence whose answered round names no head refuses with certified_head null", () => {
  const root = workspace();
  const goalId = readyGoal(root, "receipt-headless");
  const evidenceId = certifyByReceipt(root, goalId);
  // A round answered outside git carries head_commit null.
  const path = join(root, ".gdd/goals", goalId, "events.jsonl");
  const events = readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  for (const event of events) if (event.type === "certification.answered") event.payload.head_commit = null;
  writeFileSync(path, `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
  const refused = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(refused.code, "certification_head_mismatch", JSON.stringify(refused));
  assert.equal(refused.details.certified_head, null);
  assert.equal(refused.details.evidence_id, evidenceId);
});

/** A repository with the workspace at `sub/`: returns the repository root and the workspace. */
function workspaceBelowRoot() {
  const outer = fixtureDir("gdd-cert-head-below-");
  git(outer, "init", "-q");
  write(outer, "outside/note.txt", "before\n");
  const root = join(outer, "sub");
  write(root, "src/probe.mjs", "// governs: none\nexport function probe() { return 1; }\n");
  commit(outer, "base", ".");
  assert.equal(gdd(root, ["init"]).ok, true);
  return { outer, root };
}

// verifies: B-a744a67d
test("goal close: below the repository root, a head moved only by the workspace's .gdd/ closes and records workspace paths", () => {
  const { root } = workspaceBelowRoot();
  const goalId = readyGoal(root, "below-state");
  certifyManually(root, goalId);
  commit(root, "controller state only", ".gdd");

  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const advanced = satisfiedEvent(root, goalId).payload.certification_head_advanced;
  assert.ok(advanced.includes(`.gdd/goals/${goalId}/events.jsonl`), JSON.stringify(advanced));
  assert.ok(advanced.every((path) => path.startsWith(".gdd/")), JSON.stringify(advanced));
});

// verifies: B-a744a67d
test("goal close: below the repository root, a product commit inside the workspace still refuses certification_head_mismatch", () => {
  const { root } = workspaceBelowRoot();
  const goalId = readyGoal(root, "below-product");
  certifyManually(root, goalId);
  commit(root, "controller state", ".gdd");
  productCommit(root);

  const refused = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(refused.code, "certification_head_mismatch", JSON.stringify(refused));
});

// verifies: B-a744a67d
test("goal close: below the repository root, a commit touching only files outside the workspace closes and names none of them", () => {
  const { outer, root } = workspaceBelowRoot();
  const goalId = readyGoal(root, "below-outside");
  certifyManually(root, goalId);
  write(outer, "outside/note.txt", "after\n");
  write(outer, ".gdd/outer.json", "{}\n");
  commit(outer, "outside the workspace", "outside", ".gdd");

  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(satisfiedEvent(root, goalId).payload.certification_head_advanced, []);
});

// verifies: B-9ab1b387
test("committedChangesOutsideBookkeeping: below the repository root, the workspace's bookkeeping and files outside it are not changes", () => {
  const { outer, root } = workspaceBelowRoot();
  const goalId = readyGoal(root, "below-run");
  const from = git(root, "rev-parse", "HEAD");
  write(outer, "outside/note.txt", "after\n");
  commit(outer, "outside the workspace", "outside");
  const to = commit(root, "bookkeeping", `.gdd/goals/${goalId}/events.jsonl`);
  assert.deepEqual(committedChangesOutsideBookkeeping(root, from, to), []);
  assert.deepEqual(committedChangesOutsideBookkeeping(root, from, productCommit(root)), ["src/probe.mjs"]);
});

// verifies: B-17a0d262
test("certify brief: below the repository root, changed paths are workspace paths, leave out .gdd/ and outside files, and carry their diff", () => {
  const { outer, root } = workspaceBelowRoot();
  const goalId = readyGoal(root, "below-brief");
  commit(root, "controller state", ".gdd");
  write(root, "src/probe.mjs", "// governs: none\nexport function probe() { return 'changed-below-root'; }\n");
  write(outer, "outside/note.txt", "after\n");
  commit(outer, "product and outside", ".");

  const text = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "certify", "brief", "--goal", goalId]), { encoding: "utf8" }).stdout;
  assert.ok(text.includes("- src/probe.mjs"), text.slice(0, 2000));
  assert.ok(text.includes("changed-below-root"), text.slice(0, 2000));
  assert.ok(!text.includes("sub/.gdd/"), "bookkeeping listed as a source change");
  assert.ok(!text.includes("outside/note.txt"), "a file outside the workspace listed");
});

// verifies: B-fe00ae05
test("next: a live PASS receipt at B over goal certification recorded at A names record_certification, and recording it lets close through", () => {
  const root = workspace();
  const goalId = readyGoal(root, "receipt-after-move", { delta: true });
  // The goal's amended behavior is anchored and verified before the first certification, so close has nothing but the head to refuse.
  const [behavior] = readdirSync(join(root, ".gdd/behaviors")).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5));
  write(root, "src/probe.mjs", `// governs: ${behavior}\nexport function probe() { return 1; }\n`);
  write(root, "test/probe.test.mjs", `import test from "node:test";\n\n// verifies: ${behavior}\ntest("the probe prints the time", () => {});\n`);
  commit(root, "anchor the probe", "src", "test");
  certifyByReceipt(root, goalId);
  write(root, "src/probe.mjs", `// governs: ${behavior}\nexport function probe() { return new Date().toISOString(); }\n`);
  commit(root, "change the probe", "src");
  const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.equal(gdd(root, ["goal", "close", "--goal", goalId]).code, "certification_head_mismatch");

  const next = gdd(root, ["next", "--goal", goalId]);
  assert.equal(next.action, "record_certification", JSON.stringify(next));
  assert.equal(next.transcript_fingerprint, run.transcript_fingerprint);
  assert.equal(next.verdict, "PASS");
  assert.ok(next.record.includes(`--transcript-fingerprint ${run.transcript_fingerprint}`), next.record);

  const recorded = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
    "--basis", "verified", "--producer", "agent", "--certifier", "fixture", "--transcript-fingerprint", run.transcript_fingerprint,
    "--summary", "the reviewer passed it again"]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  assert.equal(gdd(root, ["next", "--goal", goalId]).action, "close_goal");
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-fe00ae05
test("next: goal certification recorded at A, then a product commit B with no receipt, names certify_goal instead of close_goal", () => {
  const root = workspace();
  const goalId = readyGoal(root, "moved-no-receipt", { delta: true });
  certifyManually(root, goalId);
  productCommit(root);
  assert.equal(gdd(root, ["goal", "close", "--goal", goalId]).code, "certification_head_mismatch");
  const next = gdd(root, ["next", "--goal", goalId]);
  assert.equal(next.action, "certify_goal", JSON.stringify(next));
});

// SC-0003, SC-0004 and SC-0006 of GOAL-2026-11-efficiency-and-autonomy-certification, through the commands.
const FN = "export function f() {\n  return 1;\n}\n";

/** A certified goal over extra tracked files; returns the goal and the certified head. */
function certifiedOver(slug, files) {
  const root = workspace();
  for (const [path, text] of Object.entries(files)) write(root, path, text);
  if (Object.keys(files).length) commit(root, "extra files", "src");
  const goalId = readyGoal(root, slug, { delta: true });
  // The amended behavior is anchored and verified before certification, so close asks nothing more of src/probe.mjs.
  const listed = gdd(root, ["behaviors", "--applies-to", "src/probe.mjs"]);
  const behaviorId = listed.reaching.concat(listed.anchored)[0].id;
  write(root, "src/probe.mjs", `// governs: ${behaviorId}\nexport function probe() { return 1; }\n`);
  write(root, "src/probe.test.mjs", `import test from "node:test";\n// verifies: ${behaviorId}\ntest("probe", () => {});\n`);
  commit(root, "anchor the behavior", "src");
  const certifiedAt = git(root, "rev-parse", "HEAD");
  certifyManually(root, goalId);
  assert.equal(gdd(root, ["test", "registry", "init", "--goal", goalId, "--empty", "--reason", "fixture tests certification head keeping, not test runs"]).ok, true);
  commit(root, "goal records", ".gdd");
  return { root, goalId, certifiedAt };
}

// verifies: B-a744a67d
test("goal close: commits that only add, edit and remove anchor comments in .mjs and .ts files, plus .gdd records, keep the certification", () => {
  // A runtime that cannot strip types cannot read a .ts file, so the .ts file is held to .js here.
  const { root, goalId } = certifiedOver("anchor-only", { "src/a.mjs": FN, "src/b.js": FN });
  write(root, "src/a.mjs", `// governs: none\n${FN}`);
  write(root, "src/b.js", `// governs: none\n${FN}`);
  write(root, ".gdd/test-runs/RUN-x.json", "{}\n");
  commit(root, "add anchors", "src", ".gdd");
  write(root, "src/a.mjs", `// governs: none\n// governs: none\n${FN}`);
  commit(root, "edit an anchor", "src");
  write(root, "src/b.js", FN);
  commit(root, "remove an anchor", "src");

  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const advanced = satisfiedEvent(root, goalId).payload.certification_head_advanced;
  assert.ok(advanced.includes("src/a.mjs"), JSON.stringify(advanced));
  assert.ok(advanced.every((path) => path === "src/a.mjs" || path.startsWith(".gdd/")), JSON.stringify(advanced));
});

const NOT_ANCHOR_ONLY = {
  "a change on the anchor's own line": [{ "src/a.mjs": `const x = 1; // governs: none\n${FN}` }, { "src/a.mjs": `const x = 2; // governs: none\n${FN}` }],
  "an anchor comment at the end of a line of code": [{ "src/a.mjs": FN }, { "src/a.mjs": FN.replace("return 1;", "return 1; // governs: none") }],
  "a change that only moves a line break": [{ "src/a.mjs": FN }, { "src/a.mjs": "export function f() { return 1;\n}\n" }],
  "an anchor comment in a .tsx file": [{ "src/a.tsx": FN }, { "src/a.tsx": `// governs: none\n${FN}` }],
  "an anchor comment in a file of another type": [{ "src/a.py": FN }, { "src/a.py": `// governs: none\n${FN}` }],
  "a file the lexer cannot read": [{ "src/a.mjs": "const a = `\n" }, { "src/a.mjs": "// governs: none\nconst a = `\n" }],
  "an added file": [{}, { "src/new.mjs": FN }],
  "a deleted file": [{ "src/a.mjs": FN }, { "src/a.mjs": null }],
};

for (const [name, [before, after]] of Object.entries(NOT_ANCHOR_ONLY)) {
  // verifies: B-a744a67d
  test(`goal close: ${name} since the certified head refuses certification_head_mismatch; status and close-check name the path`, () => {
    const { root, goalId, certifiedAt } = certifiedOver(`stale-${name.replace(/\W+/g, "-").slice(0, 30)}`, before);
    const [path] = Object.keys(after);
    for (const [file, text] of Object.entries(after)) {
      if (text === null) git(root, "rm", "-q", file);
      else write(root, file, text);
    }
    const closingAt = commit(root, "not only anchors", "src");

    const refused = gdd(root, ["goal", "close", "--goal", goalId]);
    assert.equal(refused.code, "certification_head_mismatch", JSON.stringify(refused));
    assert.equal(refused.details.certified_head, certifiedAt);
    assert.equal(refused.details.closing_head, closingAt);

    const status = gdd(root, ["status", "--goal", goalId]);
    assert.equal(status.certification.standing, "stale", JSON.stringify(status.certification));
    assert.deepEqual(status.certification.changed_paths, [path]);
    const checked = gdd(root, ["close-check", "--head", closingAt, "--branch", goalJson(root, goalId).branch]);
    const certification = (checked.goals?.[0] ?? checked.details)?.certification;
    assert.ok(certification, JSON.stringify(checked));
    assert.equal(certification.standing, "stale", JSON.stringify(checked));
    assert.match(certification.keeps, /any other change to the code needs certifying again/);
    assert.deepEqual(certification.changed_paths, [path]);
  });
}

// verifies: B-a744a67d
test("status, next and close-check --head state the certified commit and that anchor-only commits keep it", () => {
  const { root, goalId, certifiedAt } = certifiedOver("states-commit", { "src/a.mjs": FN });
  write(root, "src/a.mjs", `// governs: none\n${FN}`);
  const anchored = commit(root, "anchor only", "src");
  for (const args of [["status", "--goal", goalId], ["next", "--goal", goalId]]) {
    const answer = gdd(root, args);
    assert.equal(answer.certification.certified_head, certifiedAt, args[0]);
    assert.equal(answer.certification.standing, "holds", args[0]);
    assert.match(answer.certification.keeps, /any other change to the code needs certifying again/, args[0]);
  }
  const checked = gdd(root, ["close-check", "--head", anchored, "--branch", goalJson(root, goalId).branch]);
  assert.equal(checked.goals[0].certification.standing, "holds", JSON.stringify(checked));
  assert.equal(checked.goals[0].certification.certified_head, certifiedAt);
});

// verifies: B-a744a67d
test("the stated keeping rule names every file type the code keeps a certification for", async () => {
  const { CERTIFICATION_KEEPING_RULE } = await import("../lib/audit.mjs");
  for (const ext of [".js", ".mjs", ".cjs", ".ts", ".mts", ".cts"]) {
    assert.match(CERTIFICATION_KEEPING_RULE, new RegExp(`${ext.replace(".", "\\.")}\\b`), `rule names ${ext}`);
  }
});
