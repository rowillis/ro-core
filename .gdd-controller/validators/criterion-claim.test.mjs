// Process designer: Rodney Willis
//
// Coverage for the criterion claim `work done` binds: every work item names
// the success criterion it serves and how, or says plainly that it serves
// none, and a call that does neither writes nothing.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const CLAIM = "the limiter rejects the fourth request with 429";
const OUT = "tidies a fixture that no success criterion depends on";
const RECORDS = ["graph.json", "goal.json", "events.jsonl", "goal.md"];

function gdd(root, args, now = "2026-11-08T12:00:00Z") {
  const argv = ["--workspace", root, "--actor", "tester", "--now", now, ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

/** A goal with two criteria and one started work item; returns the goal id. */
function startedWork(root, workFlags = []) {
  assert.equal(gdd(root, ["init"]).ok, true);
  const started = gdd(root, ["goal", "start", "--title", "Ship the rate limiter",
    "--outcome", "Abusive traffic is rejected without harming legitimate clients",
    "--success", "abusive clients receive 429 within three requests",
    "--success", "legitimate clients are never rejected",
    "--legacy-source", "project/releases/release-1", "--approved-by", "Test Approver",
    "--input-form", "none|criterion claim fixtures read no external input"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const added = gdd(root, ["work", "add", "--goal", started.goal_id, "--title", "Implement token bucket", ...workFlags]);
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(gdd(root, ["work", "start", "--goal", started.goal_id, "--node", "WORK-0001"]).ok, true);
  return started.goal_id;
}

const records = (root, goal) => RECORDS.map((name) => readFileSync(join(root, ".gdd", "goals", goal, name), "utf8"));
const workNode = (root, goal) => JSON.parse(readFileSync(join(root, ".gdd", "goals", goal, "graph.json"), "utf8"))
  .nodes.find((node) => node.id === "WORK-0001");

// verifies: B-a6ef3ecd
test("work done with neither a claim nor out of scope refuses criterion_unstated and writes nothing", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = startedWork(root);
  const before = records(root, goal);
  const refused = gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001"]);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "criterion_unstated");
  assert.deepEqual(refused.details.criteria.map((item) => item.id), ["SC-0001", "SC-0002"]);
  assert.equal(refused.details.criteria[0].statement, "abusive clients receive 429 within three requests");
  assert.equal(refused.details.remedy.length, 2);
  assert.match(refused.details.remedy[0], /work done --goal .* --node WORK-0001 --satisfies <criterion> --claim/);
  assert.match(refused.details.remedy[1], /--out-of-scope/);
  assert.match(refused.message, /^Implement token bucket \(WORK-0001\)/);
  assert.deepEqual(records(root, goal), before);
});

// verifies: B-a6ef3ecd
test("a criterion with no sentence, or a sentence with no single criterion, still refuses criterion_unstated", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = startedWork(root);
  const before = records(root, goal);
  assert.equal(gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001", "--satisfies", "SC-0001"]).code, "criterion_unstated");
  assert.equal(gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001", "--claim", CLAIM]).code, "criterion_unstated");
  assert.deepEqual(records(root, goal), before);
});

// verifies: B-a6ef3ecd
test("work done --satisfies --claim binds the sentence verbatim and the satisfies edge", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = startedWork(root);
  const done = gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001", "--satisfies", "SC-0001", "--claim", `  ${CLAIM} `]);
  assert.equal(done.ok, true, JSON.stringify(done));
  const claim = workNode(root, goal).attributes.criterion_claim;
  assert.deepEqual(claim, { criterion: "SC-0001", claim: CLAIM, scope: "in", at: "2026-11-08T12:00:00Z", by: "tester" });
  const graph = JSON.parse(readFileSync(join(root, ".gdd", "goals", goal, "graph.json"), "utf8"));
  assert.ok(graph.edges.some((edge) => edge.source === "WORK-0001" && edge.target === "SC-0001" && edge.relation === "satisfies"));
});

// verifies: B-a6ef3ecd
test("a claim takes the item's single satisfies edge when --satisfies is not given", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = startedWork(root, ["--satisfies", "SC-0002"]);
  const done = gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001", "--claim", CLAIM]);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(workNode(root, goal).attributes.criterion_claim.criterion, "SC-0002");
});

// verifies: B-a6ef3ecd
test("a short claim refuses claim_unjustified and a short out-of-scope reason refuses scope_unjustified", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = startedWork(root);
  const before = records(root, goal);
  const short = gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001", "--satisfies", "SC-0001", "--claim", "   it works now      "]);
  assert.equal(short.code, "claim_unjustified", JSON.stringify(short));
  assert.equal(gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001", "--out-of-scope", "cleanup"]).code, "scope_unjustified");
  assert.deepEqual(records(root, goal), before);
});

// verifies: B-a6ef3ecd
test("--out-of-scope records the reason, closes the item, and refuses beside --claim or --satisfies", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = startedWork(root);
  assert.equal(gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001", "--out-of-scope", OUT, "--satisfies", "SC-0001"]).code, "invalid_value");
  assert.equal(gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001", "--out-of-scope", OUT, "--claim", CLAIM]).code, "invalid_value");
  const done = gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001", "--out-of-scope", OUT]);
  assert.equal(done.ok, true, JSON.stringify(done));
  const node = workNode(root, goal);
  assert.equal(node.status, "done");
  assert.deepEqual(node.attributes.criterion_claim, { scope: "out", reason: OUT, at: "2026-11-08T12:00:00Z", by: "tester" });
});

// verifies: B-a6ef3ecd
test("a criterion that is not a success criterion of the goal is refused", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = startedWork(root);
  assert.equal(gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001", "--satisfies", "SC-0009", "--claim", CLAIM]).code, "unknown_node");
  assert.equal(gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001", "--satisfies", goal, "--claim", CLAIM]).code, "wrong_node_type");
});

// verifies: B-a6ef3ecd
test("a stored claim stands on a later work done, and a stored claim of an unrecognized shape is not read as one", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = startedWork(root);
  assert.equal(gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001", "--satisfies", "SC-0001", "--claim", CLAIM]).ok, true);
  assert.equal(gdd(root, ["work", "fail", "--goal", goal, "--node", "WORK-0001"]).ok, true);
  // A failed item goes back into the work only through work retry (B-5fb3b122).
  assert.equal(gdd(root, ["work", "retry", "--goal", goal, "--node", "WORK-0001"]).ok, true);
  assert.equal(gdd(root, ["work", "start", "--goal", goal, "--node", "WORK-0001"]).ok, true);
  assert.equal(gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001"]).ok, true);
  assert.equal(workNode(root, goal).attributes.criterion_claim.claim, CLAIM);

  const other = fixtureDir("gdd-criterion-claim-");
  const second = startedWork(other);
  const path = join(other, ".gdd", "goals", second, "graph.json");
  const graph = JSON.parse(readFileSync(path, "utf8"));
  graph.nodes.find((node) => node.id === "WORK-0001").attributes.criterion_claim = { scope: "sideways", criterion: "SC-0001" };
  writeFileSync(path, `${JSON.stringify(graph, null, 2)}\n`);
  assert.equal(gdd(other, ["work", "done", "--goal", second, "--node", "WORK-0001"]).code, "criterion_unstated");
});

// verifies: B-41b24a62
test("criterion_claim is controller-owned: --attr cannot set it on work add or evidence record", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = startedWork(root);
  const onWork = gdd(root, ["work", "add", "--goal", goal, "--title", "Sneak a claim in", "--attr", `criterion_claim={"scope":"out"}`]);
  assert.equal(onWork.code, "reserved_attribute", JSON.stringify(onWork));
  const onEvidence = gdd(root, ["evidence", "record", "--goal", goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "fail",
    "--summary", "the limiter test fails", "--attr", "criterion_claim=x"]);
  assert.equal(onEvidence.code, "reserved_attribute", JSON.stringify(onEvidence));
});

// verifies: B-a6ef3ecd
test("--out-of-scope refuses scope_contradicted on an item that already names a criterion, by edge or by an earlier claim", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = startedWork(root, ["--satisfies", "SC-0001"]);
  const before = records(root, goal);
  const refused = gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001", "--out-of-scope", OUT]);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "scope_contradicted");
  assert.deepEqual(refused.details.satisfies, ["SC-0001"]);
  assert.match(refused.message, /already names SC-0001/);
  assert.deepEqual(records(root, goal), before, "a refusal writes nothing");

  // The same refusal when the criterion comes from a stored claim rather than an edge at work add.
  const other = fixtureDir("gdd-criterion-claim-");
  const second = startedWork(other);
  assert.equal(gdd(other, ["work", "done", "--goal", second, "--node", "WORK-0001", "--satisfies", "SC-0002", "--claim", CLAIM]).ok, true);
  const again = gdd(other, ["work", "done", "--goal", second, "--node", "WORK-0001", "--out-of-scope", OUT]);
  assert.equal(again.code, "scope_contradicted", JSON.stringify(again));
  assert.deepEqual(again.details.satisfies, ["SC-0002"]);
});

// verifies: B-a6ef3ecd
test("a stored claim whose sentence or reason is trivial, or that is only provisional, does not stand at work done", () => {
  const cases = [
    { scope: "in", criterion: "SC-0001", claim: "" },
    { scope: "in", criterion: "SC-0001", claim: "   it works        " },
    { scope: "out", reason: "n/a" },
    { scope: "in", criterion: "SC-0001", claim: CLAIM, provisional: "true" },
  ];
  for (const stored of cases) {
    const root = fixtureDir("gdd-criterion-claim-");
    const goal = startedWork(root);
    const path = join(root, ".gdd", "goals", goal, "graph.json");
    const graph = JSON.parse(readFileSync(path, "utf8"));
    graph.nodes.find((node) => node.id === "WORK-0001").attributes.criterion_claim = stored;
    writeFileSync(path, `${JSON.stringify(graph, null, 2)}\n`);
    const before = records(root, goal);
    const refused = gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001"]);
    assert.equal(refused.code, "criterion_unstated", `${JSON.stringify(stored)} -> ${JSON.stringify(refused)}`);
    assert.deepEqual(records(root, goal), before, "a refusal writes nothing");
    if (stored.scope !== "in") continue;
    // A sentence given now replaces the stored one, and the bound record carries no provisional marker.
    assert.equal(gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001", "--claim", CLAIM]).ok, true);
    const bound = workNode(root, goal).attributes.criterion_claim;
    assert.equal(bound.claim, CLAIM);
    assert.equal(bound.criterion, "SC-0001");
    assert.equal("provisional" in bound, false);
  }
});

/** A goal with two criteria and no work yet; returns the goal id. */
function bareGoal(root) {
  assert.equal(gdd(root, ["init"]).ok, true);
  const started = gdd(root, ["goal", "start", "--title", "Ship the rate limiter",
    "--outcome", "Abusive traffic is rejected without harming legitimate clients",
    "--success", "abusive clients receive 429 within three requests",
    "--success", "legitimate clients are never rejected",
    "--legacy-source", "project/releases/release-1", "--approved-by", "Test Approver",
    "--input-form", "none|criterion claim fixtures read no external input"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  return started.goal_id;
}

// verifies: B-0ae2e821
test("work add --satisfies records a provisional claim, with or without a sentence, and work done replaces it", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = bareGoal(root);
  const withSentence = gdd(root, ["work", "add", "--goal", goal, "--title", "Implement token bucket", "--satisfies", "SC-0001", "--claim", `  ${CLAIM} `]);
  assert.equal(withSentence.ok, true, JSON.stringify(withSentence));
  assert.deepEqual(workNode(root, goal).attributes.criterion_claim,
    { criterion: "SC-0001", claim: CLAIM, scope: "in", provisional: "true", at: "2026-11-08T12:00:00Z", by: "tester" });
  const bare = gdd(root, ["work", "add", "--goal", goal, "--title", "Reject the fourth request", "--satisfies", "SC-0002"]);
  assert.equal(bare.ok, true, JSON.stringify(bare));
  const graph = JSON.parse(readFileSync(join(root, ".gdd", "goals", goal, "graph.json"), "utf8"));
  assert.deepEqual(graph.nodes.find((node) => node.id === "WORK-0002").attributes.criterion_claim,
    { criterion: "SC-0002", scope: "in", provisional: "true", at: "2026-11-08T12:00:00Z", by: "tester" });

  // The provisional sentence binds nothing: work done must claim, and its claim carries no provisional marker.
  assert.equal(gdd(root, ["work", "start", "--goal", goal, "--node", "WORK-0001"]).ok, true);
  assert.equal(gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001"]).code, "criterion_unstated");
  const replaced = "the bucket refills at the configured rate and caps at its size";
  assert.equal(gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001", "--claim", replaced]).ok, true);
  assert.deepEqual(workNode(root, goal).attributes.criterion_claim,
    { criterion: "SC-0001", claim: replaced, scope: "in", at: "2026-11-08T12:00:00Z", by: "tester" });
});

// verifies: B-0ae2e821
test("work add with no criterion is accepted and asks which one, naming the goal's criteria", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = bareGoal(root);
  const added = gdd(root, ["work", "add", "--goal", goal, "--title", "Implement token bucket"]);
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal("criterion_claim" in workNode(root, goal).attributes, false);
  const asked = added.notes.find((note) => note.code === "criterion_not_yet_known");
  assert.ok(asked, JSON.stringify(added));
  assert.deepEqual(asked.criteria.map((item) => item.id), ["SC-0001", "SC-0002"]);
  assert.match(asked.message, /^Implement token bucket \(WORK-0001\)/);
  // An item that names a criterion is not asked.
  const named = gdd(root, ["work", "add", "--goal", goal, "--title", "Reject the fourth request", "--satisfies", "SC-0001"]);
  assert.equal((named.notes || []).some((note) => note.code === "criterion_not_yet_known"), false, JSON.stringify(named));
});

// verifies: B-0ae2e821
test("work add --claim without --satisfies refuses criterion_unstated, and a bad claim refuses, writing nothing", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = bareGoal(root);
  const before = records(root, goal);
  const refused = gdd(root, ["work", "add", "--goal", goal, "--title", "Implement token bucket", "--claim", CLAIM]);
  assert.equal(refused.code, "criterion_unstated", JSON.stringify(refused));
  assert.deepEqual(refused.details.criteria.map((item) => item.id), ["SC-0001", "SC-0002"]);
  assert.equal(refused.details.remedy.length, 2);
  assert.match(refused.details.remedy[0], /work add --goal .* --satisfies <criterion> --claim/);
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", "Implement token bucket", "--satisfies", "SC-0001", "--claim", "  it works  "]).code, "claim_unjustified");
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", "Implement token bucket", "--satisfies", "SC-0001", "--satisfies", "SC-0002", "--claim", CLAIM]).code, "invalid_value");
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", "Implement token bucket", "--satisfies", goal, "--claim", CLAIM]).code, "wrong_node_type");
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", "Implement token bucket", "--claim"]).code, "missing_argument");
  assert.deepEqual(records(root, goal), before, "a refusal writes nothing");
});

// verifies: B-0ae2e821
test("work add --satisfies naming several criteria, or no criterion, with no sentence records no claim", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = bareGoal(root);
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", "Implement token bucket", "--satisfies", "SC-0001", "--satisfies", "SC-0002"]).ok, true);
  assert.equal("criterion_claim" in workNode(root, goal).attributes, false);
});

// verifies: B-a6ef3ecd
test("an empty --claim or --out-of-scope is refused as trivial, not read as absent", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = startedWork(root);
  const before = records(root, goal);
  assert.equal(gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001", "--satisfies", "SC-0001", "--claim", ""]).code, "claim_unjustified");
  assert.equal(gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001", "--out-of-scope", "                         "]).code, "scope_unjustified");
  assert.equal(gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001", "--claim"]).code, "missing_argument");
  assert.deepEqual(records(root, goal), before, "a refusal writes nothing");
});

// verifies: B-934ecf74
test("work add --out-of-scope records the reason bound, asks nothing, and the item closes with no criterion", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = bareGoal(root);
  const added = gdd(root, ["work", "add", "--goal", goal, "--title", "Tidy the fixture", "--out-of-scope", `  ${OUT} `]);
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.deepEqual(workNode(root, goal).attributes.criterion_claim, { scope: "out", reason: OUT, at: "2026-11-08T12:00:00Z", by: "tester" });
  assert.equal((added.notes || []).some((note) => note.code === "criterion_not_yet_known"), false, JSON.stringify(added));
  assert.equal(gdd(root, ["work", "start", "--goal", goal, "--node", "WORK-0001"]).ok, true);
  const done = gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001"]);
  assert.equal(done.ok, true, JSON.stringify(done));
  const node = workNode(root, goal);
  assert.equal(node.status, "done");
  assert.equal(node.attributes.criterion_claim.reason, OUT);
  const graph = JSON.parse(readFileSync(join(root, ".gdd", "goals", goal, "graph.json"), "utf8"));
  assert.equal(graph.edges.some((edge) => edge.source === "WORK-0001" && edge.relation === "satisfies"), false);
});

// verifies: B-934ecf74
test("work add --out-of-scope refuses a short reason and any criterion beside it, writing nothing", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = bareGoal(root);
  const before = records(root, goal);
  const short = gdd(root, ["work", "add", "--goal", goal, "--title", "Tidy the fixture", "--out-of-scope", "   cleanup   "]);
  assert.equal(short.code, "scope_unjustified", JSON.stringify(short));
  assert.equal(short.details.min_length, 20);
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", "Tidy the fixture", "--out-of-scope", ""]).code, "scope_unjustified");
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", "Tidy the fixture", "--out-of-scope", OUT, "--satisfies", "SC-0001"]).code, "invalid_value");
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", "Tidy the fixture", "--out-of-scope", OUT, "--claim", CLAIM]).code, "invalid_value");
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", "Tidy the fixture", "--out-of-scope"]).code, "missing_argument");
  assert.deepEqual(records(root, goal), before, "a refusal writes nothing");
});

// verifies: B-a53e80a8
test("gdd status counts open, after-start, out-of-scope and unclaimed work as separate numbers", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = bareGoal(root);
  const later = "2026-11-08T13:00:00Z";
  // Recorded at the goal's own start: not after-start, and carrying no claim.
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", "Implement token bucket"]).ok, true);
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", "Tidy the fixture", "--out-of-scope", OUT], later).ok, true);
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", "Reject the fourth request", "--satisfies", "SC-0001"], later).ok, true);
  // A row minted by plan conversion is forecast work however late it was created.
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", "Minted from the plan", "--satisfies", "SC-0002", "--provenance", "plan"], later).ok, true);
  const path = join(root, ".gdd", "goals", goal, "graph.json");
  const graph = JSON.parse(readFileSync(path, "utf8"));
  graph.nodes.find((node) => node.id === "WORK-0004").attributes.plan_row = 12;
  writeFileSync(path, `${JSON.stringify(graph, null, 2)}\n`);
  assert.equal(gdd(root, ["work", "start", "--goal", goal, "--node", "WORK-0002"], later).ok, true);
  assert.equal(gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0002"], later).ok, true);

  const status = gdd(root, ["status", "--goal", goal]);
  assert.equal(status.ok, true, JSON.stringify(status));
  assert.deepEqual(status.counts.work, { total: 4, open: 3, after_start: 2, out_of_scope: 1, unclaimed: 1 });
  // The rows the counts summarize are returned under --full.
  assert.equal(status.work, undefined);
  assert.equal(gdd(root, ["status", "--goal", goal, "--full"]).work.length, 4);
});

// verifies: B-a53e80a8
test("an unrecognized criterion_claim counts as unclaimed, and a log not opened by goal.created falls back to goal.json's created_at", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = bareGoal(root);
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", "Implement token bucket"], "2026-11-08T13:00:00Z").ok, true);
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", "Tidy the fixture"], "2026-11-08T13:00:00Z").ok, true);
  const path = join(root, ".gdd", "goals", goal, "graph.json");
  const graph = JSON.parse(readFileSync(path, "utf8"));
  graph.nodes.find((node) => node.id === "WORK-0001").attributes.criterion_claim = "out";
  graph.nodes.find((node) => node.id === "WORK-0002").attributes.criterion_claim = { scope: "sideways", reason: OUT };
  writeFileSync(path, `${JSON.stringify(graph, null, 2)}\n`);
  // The first event's timestamp moved past the work; goal.json's created_at still precedes it.
  const log = join(root, ".gdd", "goals", goal, "events.jsonl");
  const [first, ...rest] = readFileSync(log, "utf8").split("\n");
  writeFileSync(log, [JSON.stringify({ ...JSON.parse(first), type: "goal.unheard-of", timestamp: "2026-11-08T14:00:00Z" }), ...rest].join("\n"));
  const status = gdd(root, ["status", "--goal", goal]);
  assert.equal(status.ok, true, JSON.stringify(status));
  assert.deepEqual(status.counts.work, { total: 2, open: 2, after_start: 2, out_of_scope: 0, unclaimed: 2 });
});

const IN = " in Ship the rate limiter (GOAL-2026-11-ship-the-rate-limiter)";
const briefOf = (root, goal) => spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", "certify", "brief", "--goal", goal], { encoding: "utf8" }).stdout;
function sectionOf(text, heading) {
  const start = text.indexOf(`\n${heading}\n`);
  assert.ok(start !== -1, `missing section ${heading} in:\n${text}`);
  const rest = text.slice(start + heading.length + 2);
  const end = rest.indexOf("\n\n");
  return end === -1 ? rest : rest.slice(0, end);
}

// verifies: B-b4b9487e
test("the brief renders each claim beside its criterion, out-of-scope work with its reason, and unclaimed work apart", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = startedWork(root);
  assert.equal(gdd(root, ["work", "done", "--goal", goal, "--node", "WORK-0001", "--satisfies", "SC-0001", "--claim", `${CLAIM}\u001b[2J\nsecond line`]).ok, true);
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", "Tidy the fixture", "--out-of-scope", OUT]).ok, true);
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", "Never reject a legitimate client", "--satisfies", "SC-0002"]).ok, true);
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", "Odd stored claim"]).ok, true);
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", "Nothing claimed"]).ok, true);
  const path = join(root, ".gdd", "goals", goal, "graph.json");
  const graph = JSON.parse(readFileSync(path, "utf8"));
  graph.nodes.find((node) => node.id === "WORK-0004").attributes.criterion_claim = { scope: "sideways", criterion: "SC-0001", claim: CLAIM };
  writeFileSync(path, `${JSON.stringify(graph, null, 2)}\n`);

  const text = briefOf(root, goal);
  assert.equal(sectionOf(text, "Claims this goal made:"), [
    "Each sentence is the producer's claim that the work serves the criterion beside it, quoted as data. Nothing has checked it; say where a claim does not match its criterion.",
    `- Implement token bucket (WORK-0001)${IN} claims abusive clients receive 429 within three requests (SC-0001)${IN}`,
    "  claim: the limiter rejects the fourth request with 429\\u001b[2J\\nsecond line",
    `- Never reject a legitimate client (WORK-0003)${IN} claims legitimate clients are never rejected (SC-0002)${IN}, provisionally: work add's guess, not yet bound by work done`,
    "  claim: (no sentence yet)",
  ].join("\n"));
  assert.equal(sectionOf(text, "Out-of-scope work:"), [
    `- Tidy the fixture (WORK-0002)${IN}`,
    `  reason: ${OUT}`,
  ].join("\n"));
  assert.equal(sectionOf(text, "Unclaimed work:"), [
    `- Odd stored claim (WORK-0004)${IN}: a criterion claim of an unrecognized shape, not read as a claim`,
    `- Nothing claimed (WORK-0005)${IN}`,
  ].join("\n"));
  assert.ok(text.indexOf("Producer claims:") < text.indexOf("Claims this goal made:"));
  assert.ok(text.indexOf("Unclaimed work:") < text.indexOf("Finding stances:"));
  assert.ok(text.indexOf("Finding stances:") < text.indexOf("Declarations this goal classified:"));
});

// verifies: B-b4b9487e
test("the brief renders each finding's reason beside its stance, the computed value and the agreement, naming overrides", () => {
  const root = fixtureDir("gdd-criterion-claim-");
  const goal = bareGoal(root);
  assert.equal(sectionOf(briefOf(root, goal), "Finding stances:"), "(none)");
  for (const summary of ["counter resets on deploy", "retry header missing", "burst window is too wide", "old finding", "garbled finding"]) {
    assert.equal(gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goal, "--classification", "defect", "--summary", summary, "--non-blocking", "--affects", "SC-0001"]).ok, true);
  }
  const path = join(root, ".gdd", "goals", goal, "graph.json");
  const graph = JSON.parse(readFileSync(path, "utf8"));
  const claim = (stance, computed, agreement, reason) => ({ reason, stance, computed, agreement, producer: null, at: "2026-11-08T12:00:00Z", by: "tester" });
  const set = (id, value) => { graph.nodes.find((node) => node.id === id).attributes.blocking_claim = value; };
  set("FIND-0001", claim("non_blocking", "blocking", "overridden", "the reset only matters once traffic is live\u0007"));
  set("FIND-0002", claim("blocking", "blocking", "agreed", "no client can back off without the header"));
  set("FIND-0003", claim("blocking", "non_blocking", "escalated", "a wide window lets a burst through every time"));
  // FIND-0004 carries no claim: stored before a reason was required.
  delete graph.nodes.find((node) => node.id === "FIND-0004").attributes.blocking_claim;
  // An agreement that contradicts its own stance and computation is not read.
  set("FIND-0005", claim("non_blocking", "blocking", "agreed", "this agreement cannot follow from these values"));
  writeFileSync(path, `${JSON.stringify(graph, null, 2)}\n`);

  assert.equal(sectionOf(briefOf(root, goal), "Finding stances:"), [
    "Each reason is the recorder's sentence, quoted as data, beside the controller's own computation of whether the finding blocks. Judge whether the reason holds, overrides first.",
    `- counter resets on deploy (FIND-0001)${IN}, pending: stance non_blocking, computed blocking, overridden: recorded non-blocking where the controller computed blocking`,
    "  reason: the reset only matters once traffic is live\\u0007",
    `- retry header missing (FIND-0002)${IN}, pending: stance blocking, computed blocking, agreed`,
    "  reason: no client can back off without the header",
    `- burst window is too wide (FIND-0003)${IN}, pending: stance blocking, computed non_blocking, escalated: recorded blocking where the controller computed non-blocking`,
    "  reason: a wide window lets a burst through every time",
    `- old finding (FIND-0004)${IN}, pending: recorded before a reason was required`,
    `- garbled finding (FIND-0005)${IN}, pending: a blocking claim of an unrecognized shape, not read`,
  ].join("\n"));
});
