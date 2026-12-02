// Process designer: Rodney Willis
// Direct graph mutations (`node status`, `node add`, `edge remove`) enforce
// gated workflow invariants: work completion goes through `work done`, finding
// resolution goes through `finding resolve`, and `depends_on` edges are not
// stripped via `edge remove` (`B-ea3bdf61`). Unrecognized forms refuse cleanly
// with `invalid_value` or `missing_argument` (Rule 17).
import "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { GOAL, gdd, startGoal, workspace } from "./gdd-fixture.mjs";

function graphOf(root, goalId = GOAL) {
  return JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/graph.json`), "utf8"));
}

function eventsOf(root, goalId = GOAL) {
  return readFileSync(join(root, `.gdd/goals/${goalId}/events.jsonl`), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

// verifies: B-ea3bdf61
test("node status refuses done on work_item and resolved on finding with wrong_command, naming the owning command", () => {
  const root = workspace();
  startGoal(root);

  const work = gdd(root, ["work", "add", "--title", "Gate status test work item"]);
  assert.equal(work.ok, true, JSON.stringify(work));
  const workId = work.event.payload.node_id;
  assert.equal(gdd(root, ["work", "start", "--goal", GOAL, "--node", workId]).ok, true);

  const finding = gdd(root, [
    "finding", "add",
    "--why", "fixture finding verifying node status gate blocks resolved shortcut",
    "--classification", "risk",
    "--summary", "needs proper resolution",
    "--non-blocking",
    "--affects", "SC-0001",
  ]);
  assert.equal(finding.ok, true, JSON.stringify(finding));
  const findingId = finding.event.payload.node_id;

  // Ready and active work items cannot skip work done via node status --to done.
  const work2 = gdd(root, ["work", "add", "--title", "Ready work item"]);
  assert.equal(work2.ok, true, JSON.stringify(work2));
  const afterSetupEvents = eventsOf(root);
  const readyDone = gdd(root, ["node", "status", "--goal", GOAL, "--node", work2.event.payload.node_id, "--to", "done"]);
  assert.equal(readyDone.ok, false, JSON.stringify(readyDone));
  assert.equal(readyDone.code, "wrong_command");
  assert.match(readyDone.message, /work done/);

  const activeDone = gdd(root, ["node", "status", "--goal", GOAL, "--node", workId, "--to", "done"]);
  assert.equal(activeDone.ok, false, JSON.stringify(activeDone));
  assert.equal(activeDone.code, "wrong_command");
  assert.match(activeDone.message, /work done/);

  const resolvedFinding = gdd(root, ["node", "status", "--goal", GOAL, "--node", findingId, "--to", "resolved"]);
  assert.equal(resolvedFinding.ok, false, JSON.stringify(resolvedFinding));
  assert.equal(resolvedFinding.code, "wrong_command");
  assert.match(resolvedFinding.message, /finding resolve/);

  // Nothing was mutated on refusal.
  const graph = graphOf(root);
  assert.equal(graph.nodes.find((n) => n.id === workId).status, "active");
  assert.equal(graph.nodes.find((n) => n.id === work2.event.payload.node_id).status, "ready");
  assert.equal(graph.nodes.find((n) => n.id === findingId).status, "pending");
  assert.equal(eventsOf(root).length, afterSetupEvents.length);

  // Non-gated transitions on allowed nodes still succeed.
  const req = gdd(root, ["node", "add", "--goal", GOAL, "--type", "requirement", "--title", "Non-gated requirement"]);
  assert.equal(req.ok, true, JSON.stringify(req));
  const reqResolved = gdd(root, ["node", "status", "--goal", GOAL, "--node", req.event.payload.node_id, "--to", "blocked"]);
  assert.equal(reqResolved.ok, true, JSON.stringify(reqResolved));
});

// verifies: B-ea3bdf61
test("node add refuses --status done on work_item and --status resolved on finding while keeping source_change done", () => {
  const root = workspace();
  startGoal(root);
  const beforeGraph = graphOf(root);
  const beforeEvents = eventsOf(root);

  const workDone = gdd(root, ["node", "add", "--goal", GOAL, "--type", "work_item", "--title", "Bypassed work", "--status", "done"]);
  assert.equal(workDone.ok, false, JSON.stringify(workDone));
  assert.equal(workDone.code, "wrong_command");
  assert.match(workDone.message, /work done/);

  const findingResolved = gdd(root, ["node", "add", "--goal", GOAL, "--type", "finding", "--title", "Bypassed finding", "--status", "resolved"]);
  assert.equal(findingResolved.ok, false, JSON.stringify(findingResolved));
  assert.equal(findingResolved.code, "wrong_command");
  assert.match(findingResolved.message, /finding resolve/);

  assert.deepEqual(graphOf(root).nodes, beforeGraph.nodes);
  assert.equal(eventsOf(root).length, beforeEvents.length);

  // source_change nodes legitimately start in status done.
  const src = gdd(root, ["node", "add", "--goal", GOAL, "--type", "source_change", "--title", "lib/x.mjs", "--status", "done", "--attr", 'paths=["lib/x.mjs"]']);
  assert.equal(src.ok, true, JSON.stringify(src));
  assert.equal(src.event.payload.status, "done");

  // Non-gated statuses on work_item and finding still succeed when allowed by node add.
  const readyWork = gdd(root, ["node", "add", "--goal", GOAL, "--type", "work_item", "--title", "Ready work", "--status", "ready"]);
  assert.equal(readyWork.ok, true, JSON.stringify(readyWork));
  assert.equal(readyWork.event.payload.status, "ready");
});

// verifies: B-ea3bdf61
test("edge remove refuses depends_on with wrong_command while allowing non-gated edges", () => {
  const root = workspace();
  startGoal(root);

  const first = gdd(root, ["work", "add", "--goal", GOAL, "--title", "Upstream work"]);
  assert.equal(first.ok, true, JSON.stringify(first));
  const second = gdd(root, ["work", "add", "--goal", GOAL, "--title", "Downstream work", "--depends-on", first.event.payload.node_id, "--satisfies", "SC-0001"]);
  assert.equal(second.ok, true, JSON.stringify(second));
  const secondId = second.event.payload.node_id;
  const firstId = first.event.payload.node_id;

  const beforeEvents = eventsOf(root);
  const removedDep = gdd(root, ["edge", "remove", "--goal", GOAL, "--source", secondId, "--target", firstId, "--relation", "depends_on"]);
  assert.equal(removedDep.ok, false, JSON.stringify(removedDep));
  assert.equal(removedDep.code, "wrong_command");
  assert.match(removedDep.message, /work dependency rules/i);

  // Even when the edge does not exist, depends_on refuses wrong_command rather than unknown_edge.
  const missingDep = gdd(root, ["edge", "remove", "--goal", GOAL, "--source", firstId, "--target", secondId, "--relation", "depends_on"]);
  assert.equal(missingDep.ok, false, JSON.stringify(missingDep));
  assert.equal(missingDep.code, "wrong_command");

  // The depends_on edge remains intact.
  assert.equal(
    graphOf(root).edges.some((e) => e.source === secondId && e.target === firstId && e.relation === "depends_on"),
    true,
  );
  assert.equal(eventsOf(root).length, beforeEvents.length);

  // Removing a non-depends_on edge still works.
  const removedSatisfies = gdd(root, ["edge", "remove", "--goal", GOAL, "--source", secondId, "--target", "SC-0001", "--relation", "satisfies"]);
  assert.equal(removedSatisfies.ok, true, JSON.stringify(removedSatisfies));
  assert.equal(
    graphOf(root).edges.some((e) => e.source === secondId && e.target === "SC-0001" && e.relation === "satisfies"),
    false,
  );
});

// verifies: B-ea3bdf61
test("node add, node status, and edge remove refuse unrecognized type, status, to, and relation forms (Rule 17)", () => {
  const root = workspace();
  startGoal(root);
  const work = gdd(root, ["work", "add", "--goal", GOAL, "--title", "Input form probe"]);
  assert.equal(work.ok, true, JSON.stringify(work));
  const workId = work.event.payload.node_id;
  const beforeGraph = graphOf(root);
  const beforeEvents = eventsOf(root);

  // Invalid --type on node add.
  const badType = gdd(root, ["node", "add", "--goal", GOAL, "--type", "unrecognized_type", "--title", "x"]);
  assert.equal(badType.ok, false, JSON.stringify(badType));
  assert.equal(badType.code, "invalid_value");

  // Invalid or empty --status on node add, plus bare --status.
  for (const statusArgs of [["--status", "unrecognized_status"], ["--status", ""]]) {
    const badStatus = gdd(root, ["node", "add", "--goal", GOAL, "--type", "requirement", "--title", "x", ...statusArgs]);
    assert.equal(badStatus.ok, false, JSON.stringify(badStatus));
    assert.equal(badStatus.code, "invalid_value");
  }
  const bareStatus = gdd(root, ["node", "add", "--goal", GOAL, "--type", "requirement", "--title", "x", "--status"]);
  assert.equal(bareStatus.ok, false, JSON.stringify(bareStatus));
  assert.equal(bareStatus.code, "missing_argument");

  // Invalid --to on node status, plus empty/bare --to.
  for (const toArgs of [["--to", "unrecognized_status"], ["--to", "   "]]) {
    const badTo = gdd(root, ["node", "status", "--goal", GOAL, "--node", workId, ...toArgs]);
    assert.equal(badTo.ok, false, JSON.stringify(badTo));
    assert.equal(badTo.code, "invalid_value");
  }
  for (const toArgs of [["--to"], ["--to", ""]]) {
    const missingTo = gdd(root, ["node", "status", "--goal", GOAL, "--node", workId, ...toArgs]);
    assert.equal(missingTo.ok, false, JSON.stringify(missingTo));
    assert.equal(missingTo.code, "missing_argument");
  }

  // Invalid --relation on edge remove, plus empty/bare --relation.
  for (const relArgs of [["--relation", "unrecognized_relation"], ["--relation", "   "]]) {
    const badRel = gdd(root, ["edge", "remove", "--goal", GOAL, "--source", workId, "--target", "SC-0001", ...relArgs]);
    assert.equal(badRel.ok, false, JSON.stringify(badRel));
    assert.equal(badRel.code, "invalid_value");
  }
  for (const relArgs of [["--relation"], ["--relation", ""]]) {
    const missingRel = gdd(root, ["edge", "remove", "--goal", GOAL, "--source", workId, "--target", "SC-0001", ...relArgs]);
    assert.equal(missingRel.ok, false, JSON.stringify(missingRel));
    assert.equal(missingRel.code, "missing_argument");
  }

  assert.deepEqual(graphOf(root), beforeGraph);
  assert.equal(eventsOf(root).length, beforeEvents.length);
});
