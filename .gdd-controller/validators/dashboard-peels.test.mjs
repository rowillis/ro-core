// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|dashboard fixtures create goals only to show the peel tree"];

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

const ROOT_FLAGS = ["--from-plan", "--from-defect", "--legacy-source"];

/**
 * None of these goals close, so one fixture defect per workspace is safe to
 * reuse. A plan-funneled "plan emit"/"plan to-goal" already carries its own
 * root and is left untouched.
 */
const fixtureDefects = new Map();
function fixtureDefectBehavior(root) {
  if (!fixtureDefects.has(root)) {
    const captured = gdd(root, ["behavior", "capture",
      "--statement", "Fixture behaviour for tests that need a --from-defect root.",
      "--applies-to", "test/fixture.ts",
      "--defect", "fixture defect; not meant to be resolved"]);
    assert.equal(captured.ok, true, JSON.stringify(captured));
    fixtureDefects.set(root, captured.behavior_id);
  }
  return fixtureDefects.get(root);
}

function gdd(workspace, args, { now = "2026-08-20T12:00:00Z" } = {}) {
  let finalArgs = args;
  if ((args[0] === "goal" && args[1] === "start") || (args[0] === "idea" && args[1] === "to-goal")) {
    if (!args.some((flag) => ROOT_FLAGS.includes(flag))) {
      finalArgs = [...args, ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(workspace)];
    }
  }
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", now, ...finalArgs];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${finalArgs.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function workspace() {
  const root = fixtureDir("gdd-peels-");
  gdd(root, ["init"]);
  return root;
}

function draft(path, heading, body) {
  const text = readFileSync(path, "utf8");
  const next = text.replace(
    new RegExp(`## ${heading}\\n\\n_Not drafted yet[\\s\\S]*?(?=\\n## |$)`),
    `## ${heading}\n\n${body}\n`,
  );
  writeFileSync(path, next);
}

// verifies: B-5155e31c
test("a goal with no idea is an unlinked dashboard root with work-item tasks", () => {
  const root = workspace();
  const created = gdd(root, [
    "goal", "start",
    "--title", "Ship the rate limiter",
    "--outcome", "Abusive traffic is rejected",
    "--success", "abusive clients receive 429",
  ], { now: "2026-08-04T09:00:00Z" });

  const result = gdd(root, ["dashboard"]);
  assert.equal(result.ok, true);
  assert.equal(result.goals, undefined);
  assert.equal(result.peels.length, 1);
  assert.equal(result.peels[0].kind, "goal");
  assert.equal(result.peels[0].id, created.goal_id);
  assert.equal(result.peels[0].status, "active");
  assert.ok(Array.isArray(result.peels[0].tasks));
  assert.ok(result.peels[0].tasks.some((task) => task.id === "SC-0001"));
});

// verifies: B-5155e31c
test("an open idea peels into plans and goals with sibling alignment", () => {
  const root = workspace();
  gdd(root, [
    "idea", "capture", "--title", "replace confluence",
    "--need", "The wiki is unsearchable",
  ]);
  const created = gdd(root, ["idea", "to-plan", "--idea", "replace-confluence", "--name", "page authoring"]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author creates a page.");
  gdd(root, ["plan", "specify", "--plan", created.plan]);
  draft(path, "Specifications", "Keep existing login.");
  const first = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", created.plan,
    "--title", "Create and edit a page",
    "--outcome", "An author publishes a page",
    "--success", "a signed-in user can create a page",
  ]);
  const second = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", created.plan,
    "--title", "Version history",
    "--outcome", "Prior revisions remain readable",
    "--success", "an author can open a prior revision",
  ]);
  const direct = gdd(root, [
    "idea", "to-goal", "--idea", "replace-confluence",
    "--title", "SSO login",
    "--outcome", "Staff sign in with SAML",
    "--success", "unauthenticated requests redirect",
  ]);

  const result = gdd(root, ["dashboard"]);
  assert.equal(result.peels.length, 1);
  const peel = result.peels[0];
  assert.equal(peel.kind, "idea");
  assert.equal(peel.id, "IDEA-2026-08-replace-confluence");
  assert.equal(peel.plans.length, 1);
  assert.equal(peel.plans[0].id, created.plan);
  assert.deepEqual(peel.plans[0].goals.map((row) => row.id).sort(), [first.goal_id, second.goal_id].sort());
  assert.deepEqual(peel.goals.map((row) => row.id), [direct.goal.goal_id]);
  assert.ok(peel.plans[0].goals[0].tasks);
  assert.ok(peel.goals[0].rollup);
});

// verifies: B-5155e31c
test("a parked idea is omitted and its goal becomes an unlinked root", () => {
  const root = workspace();
  gdd(root, [
    "idea", "capture", "--title", "replace confluence",
    "--need", "The wiki is unsearchable",
  ]);
  const emitted = gdd(root, [
    "idea", "to-goal", "--idea", "replace-confluence",
    "--title", "SSO login",
    "--outcome", "Staff sign in with SAML",
    "--success", "unauthenticated requests redirect",
  ]);
  gdd(root, ["idea", "park", "--idea", "replace-confluence", "--reason", "later"]);

  const result = gdd(root, ["dashboard"]);
  assert.equal(result.peels.some((peel) => peel.kind === "idea"), false);
  assert.equal(result.peels.length, 1);
  assert.equal(result.peels[0].kind, "goal");
  assert.equal(result.peels[0].id, emitted.goal.goal_id);
});

// verifies: B-5155e31c
test("a parked idea's plan becomes an unlinked root with nested goals", () => {
  const root = workspace();
  gdd(root, [
    "idea", "capture", "--title", "replace confluence",
    "--need", "The wiki is unsearchable",
  ]);
  const created = gdd(root, ["idea", "to-plan", "--idea", "replace-confluence", "--name", "page authoring"]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An author creates a page.");
  gdd(root, ["plan", "specify", "--plan", created.plan]);
  draft(path, "Specifications", "Keep existing login.");
  const emitted = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", created.plan,
    "--title", "Create and edit a page",
    "--outcome", "An author publishes a page",
    "--success", "a signed-in user can create a page",
  ]);
  gdd(root, ["idea", "park", "--idea", "replace-confluence", "--reason", "later"]);

  const result = gdd(root, ["dashboard"]);
  assert.equal(result.peels.some((peel) => peel.kind === "idea"), false);
  assert.equal(result.peels.length, 1);
  assert.equal(result.peels[0].kind, "plan");
  assert.equal(result.peels[0].id, created.plan);
  assert.deepEqual(result.peels[0].goals.map((row) => row.id), [emitted.goal_id]);
});

// verifies: B-13171f05
test("an invalidated work item reports raw_status distinct from its dashboard bucket, through both status and dashboard", () => {
  const root = workspace();
  const created = gdd(root, [
    "goal", "start",
    "--title", "Ship the rate limiter",
    "--outcome", "Abusive traffic is rejected",
    "--success", "abusive clients receive 429",
  ], { now: "2026-08-04T09:00:00Z" });
  const work = gdd(root, [
    "work", "add", "--goal", created.goal_id,
    "--title", "Reject requests over the configured rate",
    "--kind", "engineering", "--satisfies", "SC-0001",
  ]);
  const workId = work.event.payload.node_id;
  gdd(root, ["invalidate", "--goal", created.goal_id, "--node", workId, "--reason", "the rate-limit design changed"]);
  // A second, untouched work item pins raw_status to the node's own status
  // rather than a value that merely happens to equal "invalidated" for the
  // one item this test otherwise exercises.
  const otherWork = gdd(root, [
    "work", "add", "--goal", created.goal_id,
    "--title", "Wire the limiter into the gateway",
    "--kind", "engineering", "--satisfies", "SC-0001",
  ]);
  const otherWorkId = otherWork.event.payload.node_id;

  const status = gdd(root, ["status", "--goal", created.goal_id, "--full"]);
  const statusTask = status.work.find((task) => task.id === workId);
  assert.ok(statusTask, JSON.stringify(status.work));
  assert.equal(statusTask.raw_status, "invalidated");
  assert.equal(statusTask.status, "Blocked");
  const otherStatusTask = status.work.find((task) => task.id === otherWorkId);
  assert.ok(otherStatusTask, JSON.stringify(status.work));
  assert.equal(otherStatusTask.raw_status, "ready");

  const dashboard = gdd(root, ["dashboard", "--goal", created.goal_id]);
  const dashboardTask = dashboard.peels[0].tasks.find((task) => task.id === workId);
  assert.ok(dashboardTask, JSON.stringify(dashboard.peels[0].tasks));
  assert.equal(dashboardTask.raw_status, "invalidated");
  assert.equal(dashboardTask.status, "Blocked");
  const otherDashboardTask = dashboard.peels[0].tasks.find((task) => task.id === otherWorkId);
  assert.ok(otherDashboardTask, JSON.stringify(dashboard.peels[0].tasks));
  assert.equal(otherDashboardTask.raw_status, "ready");

  // An ordinary blocked (never invalidated) work item must report its own
  // raw status, not "invalidated" — pins isBlocked's own-status check
  // (lib/audit.mjs:320) against a mutant that reports raw_status by asking
  // isBlocked() instead of reading node.status.
  const blockedWork = gdd(root, [
    "work", "add", "--goal", created.goal_id,
    "--title", "Rate-limit the admin API separately",
    "--kind", "engineering", "--satisfies", "SC-0001",
  ]);
  const blockedWorkId = blockedWork.event.payload.node_id;
  gdd(root, ["work", "block", "--goal", created.goal_id, "--node", blockedWorkId]);

  // An item moved straight to invalidated with `node status --to invalidated`
  // carries no blocking finding and no blocked_by edge — unlike the `gdd
  // invalidate` item above. It must still fold to Blocked through isBlocked's
  // own-status branch (lib/audit.mjs:320) alone, pinning that branch against
  // a mutant that drops "invalidated" from its own-status list.
  const bareInvalidatedWork = gdd(root, [
    "work", "add", "--goal", created.goal_id,
    "--title", "Rate-limit the internal batch jobs",
    "--kind", "engineering", "--satisfies", "SC-0001",
  ]);
  const bareInvalidatedWorkId = bareInvalidatedWork.event.payload.node_id;
  gdd(root, ["node", "status", "--goal", created.goal_id, "--node", bareInvalidatedWorkId, "--to", "invalidated"]);

  const status2 = gdd(root, ["status", "--goal", created.goal_id, "--full"]);
  const blockedStatusTask = status2.work.find((task) => task.id === blockedWorkId);
  assert.ok(blockedStatusTask, JSON.stringify(status2.work));
  assert.equal(blockedStatusTask.raw_status, "blocked");
  assert.equal(blockedStatusTask.status, "Blocked");
  const bareInvalidatedStatusTask = status2.work.find((task) => task.id === bareInvalidatedWorkId);
  assert.ok(bareInvalidatedStatusTask, JSON.stringify(status2.work));
  assert.equal(bareInvalidatedStatusTask.raw_status, "invalidated");
  assert.equal(bareInvalidatedStatusTask.status, "Blocked");

  const dashboard2 = gdd(root, ["dashboard", "--goal", created.goal_id]);
  const blockedDashboardTask = dashboard2.peels[0].tasks.find((task) => task.id === blockedWorkId);
  assert.ok(blockedDashboardTask, JSON.stringify(dashboard2.peels[0].tasks));
  assert.equal(blockedDashboardTask.raw_status, "blocked");
  assert.equal(blockedDashboardTask.status, "Blocked");
  const bareInvalidatedDashboardTask = dashboard2.peels[0].tasks.find((task) => task.id === bareInvalidatedWorkId);
  assert.ok(bareInvalidatedDashboardTask, JSON.stringify(dashboard2.peels[0].tasks));
  assert.equal(bareInvalidatedDashboardTask.raw_status, "invalidated");
  assert.equal(bareInvalidatedDashboardTask.status, "Blocked");
});

// verifies: B-5155e31c
test("dashboard --goal keeps only the peel that contains that goal", () => {
  const root = workspace();
  const one = gdd(root, [
    "goal", "start",
    "--title", "Ship the rate limiter",
    "--outcome", "Abusive traffic is rejected",
    "--success", "abusive clients receive 429",
  ], { now: "2026-08-04T09:00:00Z" });
  const two = gdd(root, [
    "goal", "start",
    "--title", "Rewrite billing",
    "--outcome", "Invoices reconcile",
    "--success", "zero unmatched invoices",
  ], { now: "2026-08-04T10:00:00Z" });

  const result = gdd(root, ["dashboard", "--goal", two.goal_id]);
  assert.equal(result.peels.length, 1);
  assert.equal(result.peels[0].id, two.goal_id);
  assert.equal(result.peels.some((peel) => peel.id === one.goal_id), false);
});
