// Process designer: Rodney Willis
//
// A failed work item goes back into the work only through `work retry`, which
// counts the attempt against its retry_limit. `work start` straight from
// failed, `work unblock`, `work block` then `work unblock`, and a bare
// `node status` move each restarted a failed item without counting, so the
// retry_exhausted limit never tripped and an agent could loop on a failing
// item without end.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { WORK_RETRY_EDGE, WORK_TRANSITIONS } from "../lib/transitions.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function gdd(root, args) {
  const argv = ["--workspace", root, "--actor", "tester", "--now", "2026-11-15T12:00:00Z", ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

function ok(root, args) {
  const result = gdd(root, args);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

/** A goal holding one work item with a retry limit of one. */
function flakyItem() {
  const root = fixtureDir("gdd-work-retry-");
  spawnSync("git", ["-C", root, "init", "--quiet", "--initial-branch=main"]);
  ok(root, ["init"]);
  const goal = ok(root, ["goal", "start", "--title", "Retry loop",
    "--outcome", "Flaky work stops after its retry limit",
    "--success", "the item is refused past its limit",
    "--legacy-source", "project/releases/retry-loop", "--approved-by", "Test Approver",
    "--input-form", "none|retry route fixtures read no external input"]).goal_id;
  ok(root, ["work", "add", "--goal", goal, "--title", "Flaky integration", "--retry-limit", "1"]);
  return { root, goal };
}

function workItem(root, goal) {
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${goal}/graph.json`), "utf8"));
  return graph.nodes.find((node) => node.id === "WORK-0001");
}

// verifies: B-5fb3b122
test("the only work-item edge out of failed back into the work is the retry", () => {
  assert.deepEqual(WORK_RETRY_EDGE, { from: "failed", to: "ready", command: "work retry" });
  const back = WORK_TRANSITIONS.failed.filter((to) => ["ready", "active", "blocked"].includes(to));
  assert.deepEqual(back, [WORK_RETRY_EDGE.to]);
});

// verifies: B-5fb3b122
test("a failed work item is not restarted by work start, work unblock, work block or node status", () => {
  const { root, goal } = flakyItem();
  ok(root, ["work", "start", "--goal", goal, "--node", "WORK-0001"]);
  ok(root, ["work", "fail", "--goal", goal, "--node", "WORK-0001"]);
  const routes = [
    ["work", "start"], ["work", "unblock"], ["work", "block"],
    ["node", "status", "--to", "ready"], ["node", "status", "--to", "active"],
  ];
  for (const route of routes) {
    const refused = gdd(root, [...route, "--goal", goal, "--node", "WORK-0001"]);
    assert.equal(refused.code, "retry_required", `${route.join(" ")} restarted a failed item: ${JSON.stringify(refused)}`);
    assert.match(refused.message, /gdd work retry/);
    assert.equal(refused.details.retry_count, 0);
    assert.equal(refused.details.retry_limit, 1);
  }
  // Refusals write nothing: the item is still failed and nothing was counted.
  const node = workItem(root, goal);
  assert.equal(node.status, "failed");
  assert.equal(node.attributes.retry_count, 0);
});

// verifies: B-5fb3b122
test("a failing item loops only until its retry limit, whatever route the agent tries", () => {
  const { root, goal } = flakyItem();
  ok(root, ["work", "start", "--goal", goal, "--node", "WORK-0001"]);
  ok(root, ["work", "fail", "--goal", goal, "--node", "WORK-0001"]);
  const retried = ok(root, ["work", "retry", "--goal", goal, "--node", "WORK-0001"]);
  assert.equal(retried.event.payload.retry_count, 1);
  ok(root, ["work", "start", "--goal", goal, "--node", "WORK-0001"]);
  ok(root, ["work", "fail", "--goal", goal, "--node", "WORK-0001"]);

  // The limit is spent: work retry refuses, and no other route is a way round it.
  assert.equal(gdd(root, ["work", "retry", "--goal", goal, "--node", "WORK-0001"]).code, "retry_exhausted");
  assert.equal(gdd(root, ["work", "start", "--goal", goal, "--node", "WORK-0001"]).code, "retry_required");
  assert.equal(gdd(root, ["work", "unblock", "--goal", goal, "--node", "WORK-0001"]).code, "retry_required");
  const node = workItem(root, goal);
  assert.equal(node.status, "failed");
  assert.equal(node.attributes.retry_count, 1);
});
