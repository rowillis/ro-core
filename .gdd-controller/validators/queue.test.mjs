// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|queue fixtures create goals only to order them"];

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function gdd(workspace, args, { now = null } = {}) {
  const argv = ["--workspace", workspace, "--actor", "tester", ...args];
  if (now) argv.push("--now", now);
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function workspace() {
  const root = fixtureDir("gdd-queue-");
  gdd(root, ["init"]);
  return root;
}

const IDEA_NOW = { now: "2026-08-11T09:00:00Z" };

function captureIdea(root) {
  const captured = gdd(root, [
    "idea", "capture",
    "--title", "Onboarding drop-off",
    "--need", "People abandon signup before they finish",
  ], IDEA_NOW);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.idea_id;
}

function draftPlan(root, ideaId) {
  const created = gdd(root, [
    "idea", "to-plan", "--idea", ideaId, "--name", "cut-the-funnel",
    "--concept", "Signup completes without a dead end",
  ], IDEA_NOW);
  assert.equal(created.ok, true, JSON.stringify(created));
  const plan = created.plan;
  const path = join(root, plan);
  let text = readFileSync(path, "utf8");
  text = text.replace("_Not drafted yet — the user journeys", "Operator signs up and finishes.");
  text = text.replace("_Not drafted yet — formulas", "Acceptance: the funnel completes.");
  writeFileSync(path, text);
  const specified = gdd(root, ["plan", "specify", "--plan", plan], IDEA_NOW);
  assert.equal(specified.ok, true, JSON.stringify(specified));
  return plan;
}

// verifies: B-aa2dcc0b
test("an idea with no band is ranked as next at read time and not written back", () => {
  const root = workspace();
  const ideaId = captureIdea(root);
  const listed = gdd(root, ["ideas", "--idea", ideaId]);
  assert.equal(listed.ok, true, JSON.stringify(listed));
  const row = listed.ideas[0];
  assert.equal(row.priority.band, "next");
  assert.equal(row.priority.rank, 2);
  assert.equal(row.priority.source, "read-time-default");
  const stored = JSON.parse(readFileSync(join(root, `.gdd/ideas/${ideaId}/idea.json`), "utf8"));
  assert.equal(stored.priority, undefined);
});

// verifies: B-aa2dcc0b
test("idea refine --priority now stores band now and rank 1", () => {
  const root = workspace();
  const ideaId = captureIdea(root);
  const refined = gdd(root, ["idea", "refine", "--idea", ideaId, "--priority", "now"], IDEA_NOW);
  assert.equal(refined.ok, true, JSON.stringify(refined));
  const idea = JSON.parse(readFileSync(join(root, `.gdd/ideas/${ideaId}/idea.json`), "utf8"));
  assert.equal(idea.priority.band, "now");
  assert.equal(idea.priority.rank, 1);
});

// verifies: B-aa2dcc0b
test("creating a plan from a prioritized idea copies Priority and Priority copied", () => {
  const root = workspace();
  const ideaId = captureIdea(root);
  gdd(root, ["idea", "refine", "--idea", ideaId, "--priority", "now"], IDEA_NOW);
  const plan = gdd(root, ["idea", "to-plan", "--idea", ideaId, "--name", "cut-the-funnel", "--concept", "Signup completes"], IDEA_NOW);
  const text = readFileSync(join(root, plan.plan), "utf8");
  assert.match(text, /> Priority: now/);
  assert.match(text, /> Priority-copied: now/);
});

// verifies: B-aa2dcc0b
test("changing the idea priority afterwards leaves the plan callouts unchanged", () => {
  const root = workspace();
  const ideaId = captureIdea(root);
  gdd(root, ["idea", "refine", "--idea", ideaId, "--priority", "now"], IDEA_NOW);
  const plan = gdd(root, ["idea", "to-plan", "--idea", ideaId, "--name", "cut-the-funnel", "--concept", "Signup completes"], IDEA_NOW);
  gdd(root, ["idea", "refine", "--idea", ideaId, "--priority", "later"], IDEA_NOW);
  const text = readFileSync(join(root, plan.plan), "utf8");
  assert.match(text, /> Priority: now/);
  assert.match(text, /> Priority-copied: now/);
});

// verifies: B-aa2dcc0b
test("clearing the plan override restores Priority copied", () => {
  const root = workspace();
  const ideaId = captureIdea(root);
  gdd(root, ["idea", "refine", "--idea", ideaId, "--priority", "now"], IDEA_NOW);
  const planPath = draftPlan(root, ideaId);
  const overridden = gdd(root, ["plan", "specify", "--plan", planPath, "--priority", "later"], IDEA_NOW);
  assert.equal(overridden.ok, true, JSON.stringify(overridden));
  assert.match(readFileSync(join(root, planPath), "utf8"), /> Priority: later/);
  const cleared = gdd(root, ["plan", "specify", "--plan", planPath, "--clear-priority"], IDEA_NOW);
  assert.equal(cleared.ok, true, JSON.stringify(cleared));
  assert.match(readFileSync(join(root, planPath), "utf8"), /> Priority: now/);
});

// verifies: B-aa2dcc0b
test("plan emit copies the plan effective band onto the created goal", () => {
  const root = workspace();
  const ideaId = captureIdea(root);
  gdd(root, ["idea", "refine", "--idea", ideaId, "--priority", "now"], IDEA_NOW);
  const planPath = draftPlan(root, ideaId);
  const emitted = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", planPath,
    "--outcome", "Signup completes without a dead end",
    "--success", "a new user finishes signup",
  ], IDEA_NOW);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${emitted.goal_id}/goal.json`), "utf8"));
  assert.equal(goal.priority.band, "now");
  assert.equal(goal.priority.source, "idea-copy");
});

// verifies: B-0bb1f2bb
test("plan ready then emit --outcome other refuses grant_mismatch and leaves the grant", () => {
  const root = workspace();
  const ideaId = captureIdea(root);
  const planPath = draftPlan(root, ideaId);
  const ready = gdd(root, [
    "plan", "ready", "--plan", planPath,
    "--outcome", "Signup completes without a dead end",
    "--success", "a new user finishes signup",
    "--approved-by", "Ada",
  ], IDEA_NOW);
  assert.equal(ready.ok, true, JSON.stringify(ready));
  assert.equal(existsSync(join(root, planPath.replace(/\.md$/, ".ready.json"))), true);
  const mismatch = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", planPath,
    "--outcome", "something else entirely happens",
    "--success", "a new user finishes signup",
  ], IDEA_NOW);
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, "grant_mismatch");
  assert.equal(existsSync(join(root, planPath.replace(/\.md$/, ".ready.json"))), true);
});

// verifies: B-0bb1f2bb
test("a repeated --outcome cannot smuggle a second outcome past a live grant: matching reads the same value the command executes (SC-0002, CON-0009)", () => {
  const root = workspace();
  const ideaId = captureIdea(root);
  const planPath = draftPlan(root, ideaId);
  const ready = gdd(root, [
    "plan", "ready", "--plan", planPath,
    "--outcome", "Signup completes without a dead end",
    "--success", "a new user finishes signup",
    "--approved-by", "Ada",
  ], IDEA_NOW);
  assert.equal(ready.ok, true, JSON.stringify(ready));
  // The granted outcome first, a different one second. `one()` hands the
  // command the LAST value, so this emits "something else entirely happens";
  // matching used to read `[0]` and see only the granted text, letting the
  // grant bind an outcome it never authorized.
  const mismatch = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", planPath,
    "--outcome", "Signup completes without a dead end",
    "--outcome", "something else entirely happens",
    "--success", "a new user finishes signup",
  ], IDEA_NOW);
  assert.equal(mismatch.ok, false, JSON.stringify(mismatch));
  assert.equal(mismatch.code, "grant_mismatch");
  // A refused emit never consumes the grant.
  assert.equal(existsSync(join(root, planPath.replace(/\.md$/, ".ready.json"))), true);
});

// verifies: B-0bb1f2bb
test("a byte-distinct but canonically equal --outcome does not leave the goal carrying a value the grant never authorized (CON-0009)", () => {
  const root = workspace();
  const ideaId = captureIdea(root);
  const planPath = draftPlan(root, ideaId);
  // Same text, different bytes: NFC composes e + U+0301 into U+00E9.
  const granted = "Signup completes without a dead end for Andr\u00e9";
  const decomposed = "Signup completes without a dead end for Andre\u0301";
  assert.notEqual(granted, decomposed);
  assert.equal(granted.normalize("NFC"), decomposed.normalize("NFC"));
  const ready = gdd(root, [
    "plan", "ready", "--plan", planPath,
    "--outcome", granted,
    "--success", "a new user finishes signup",
    "--approved-by", "Ada",
  ], IDEA_NOW);
  assert.equal(ready.ok, true, JSON.stringify(ready));
  const emitted = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", planPath,
    "--outcome", decomposed,
    "--success", "a new user finishes signup",
  ], IDEA_NOW);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  // The grant matches in NFC, so the goal must RECORD the canonical form the
  // grant authorized rather than the caller's raw bytes.
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${emitted.goal_id}/goal.json`), "utf8"));
  assert.equal(goal.outcome, granted);
});

// verifies: B-0bb1f2bb
test("the grant snapshot is canonical in the other direction too: granting the decomposed form still yields a composed goal, and an omitted --outcome inherits it (SC-0003, CON-0009)", () => {
  const root = workspace();
  const ideaId = captureIdea(root);
  const planPath = draftPlan(root, ideaId);
  const composed = "Signup completes without a dead end for Andr\u00e9";
  const decomposed = "Signup completes without a dead end for Andre\u0301";
  // Grant the DECOMPOSED spelling this time -- the reverse of the case above.
  const ready = gdd(root, [
    "plan", "ready", "--plan", planPath,
    "--outcome", decomposed,
    "--success", "a new user finishes signup",
    "--approved-by", "Ada",
  ], IDEA_NOW);
  assert.equal(ready.ok, true, JSON.stringify(ready));
  // The snapshot on disk is canonical, not the caller's raw bytes.
  const grant = JSON.parse(readFileSync(join(root, planPath.replace(/\.md$/, ".ready.json")), "utf8"));
  assert.equal(grant.slice.outcome, composed, JSON.stringify(grant.slice));
  // Omitting --outcome inherits the snapshot, and the goal records the same
  // bytes the snapshot holds -- the divergence this pair of fixes closes.
  const emitted = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", planPath], IDEA_NOW);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${emitted.goal_id}/goal.json`), "utf8"));
  assert.equal(goal.outcome, grant.slice.outcome);
});

// verifies: B-0bb1f2bb
test("plan emit with no extra flags after plan ready matches the snapshot and consumes the grant", () => {
  const root = workspace();
  const ideaId = captureIdea(root);
  const planPath = draftPlan(root, ideaId);
  gdd(root, [
    "plan", "ready", "--plan", planPath,
    "--outcome", "Signup completes without a dead end",
    "--success", "a new user finishes signup",
    "--approved-by", "Ada",
  ], IDEA_NOW);
  const emitted = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", planPath], IDEA_NOW);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${emitted.goal_id}/goal.json`), "utf8"));
  assert.equal(goal.outcome, "Signup completes without a dead end");
  assert.equal(existsSync(join(root, planPath.replace(/\.md$/, ".ready.json"))), false);
});

// verifies: B-0bb1f2bb
test("plan unready deletes the grant and leaves the markdown unchanged", () => {
  const root = workspace();
  const ideaId = captureIdea(root);
  const planPath = draftPlan(root, ideaId);
  const before = readFileSync(join(root, planPath), "utf8");
  gdd(root, [
    "plan", "ready", "--plan", planPath,
    "--outcome", "Signup completes without a dead end",
    "--success", "a new user finishes signup",
    "--approved-by", "Ada",
  ], IDEA_NOW);
  const unready = gdd(root, ["plan", "unready", "--plan", planPath], IDEA_NOW);
  assert.equal(unready.ok, true, JSON.stringify(unready));
  assert.equal(existsSync(join(root, planPath.replace(/\.md$/, ".ready.json"))), false);
  assert.equal(readFileSync(join(root, planPath), "utf8"), before);
});

// verifies: B-306e825c
test("gdd queue selects a later runnable goal over a granted now plan", () => {
  const root = workspace();
  const ideaId = captureIdea(root);
  gdd(root, ["idea", "refine", "--idea", ideaId, "--priority", "now"], IDEA_NOW);
  const planPath = draftPlan(root, ideaId);
  gdd(root, [
    "plan", "ready", "--plan", planPath,
    "--outcome", "Signup completes without a dead end",
    "--success", "a new user finishes signup",
    "--approved-by", "Ada",
  ], IDEA_NOW);
  const captured = gdd(root, [
    "behavior", "capture",
    "--statement", "Fixture behaviour for tests that need a --from-defect root.",
    "--applies-to", "test/fixture.ts",
    "--defect", "fixture defect; not meant to be resolved",
  ]);
  const started = gdd(root, [
    "goal", "start",
    "--title", "Ship the rate limiter",
    "--outcome", "Abusive traffic is rejected without harming legitimate clients",
    "--success", "abusive clients receive 429 within three requests",
    ...FIXTURE_NONE, "--from-defect", captured.behavior_id,
  ], { now: "2026-08-04T09:00:00Z" });
  assert.equal(started.ok, true, JSON.stringify(started));
  const queued = gdd(root, ["queue"]);
  assert.equal(queued.ok, true, JSON.stringify(queued));
  assert.equal(queued.selected.kind, "goal");
  assert.equal(queued.selected.id, started.goal_id);
  assert.equal(queued.writes, false);
});

// verifies: B-3654a219
test("READ_COMMANDS includes queue", async () => {
  const { READ_COMMANDS } = await import("../../.gdd-app/lib/commands.mjs");
  assert.ok(Object.hasOwn(READ_COMMANDS, "queue"));
});

// verifies: B-306e825c
test("a pending decision makes the goal waiting", () => {
  const root = workspace();
  const captured = gdd(root, [
    "behavior", "capture",
    "--statement", "Fixture behaviour for tests that need a --from-defect root.",
    "--applies-to", "test/fixture.ts",
    "--defect", "fixture defect; not meant to be resolved",
  ]);
  const started = gdd(root, [
    "goal", "start",
    "--title", "Ship the rate limiter",
    "--outcome", "Abusive traffic is rejected without harming legitimate clients",
    "--success", "abusive clients receive 429 within three requests",
    ...FIXTURE_NONE, "--from-defect", captured.behavior_id,
  ], { now: "2026-08-04T09:00:00Z" });
  const requested = gdd(root, [
    "decide", "request", "--goal", started.goal_id,
    "--question", "May we expand authority for this fixture?",
    "--trigger", "authority_expansion_or_external_commitment",
    "--option", "yes", "--option", "no",
  ]);
  assert.equal(requested.ok, true, JSON.stringify(requested));
  const queued = gdd(root, ["queue"]);
  assert.equal(queued.ok, true, JSON.stringify(queued));
  assert.equal(queued.selected, null);
  assert.ok(queued.exclusions.some((row) => row.id === started.goal_id && row.reason === "waiting"), JSON.stringify(queued));
});

// verifies: B-9530f83c
test("goal start without --from-plan or --from-defect still refuses missing_root", () => {
  const root = workspace();
  const started = gdd(root, [
    "goal", "start",
    "--title", "Ship the rate limiter",
    "--outcome", "Abusive traffic is rejected without harming legitimate clients",
    "--success", "abusive clients receive 429 within three requests",
  ]);
  assert.equal(started.ok, false);
  assert.equal(started.code, "missing_root");
});

// verifies: B-306e825c
test("an unreadable goal.json beside a valid goal returns incomplete and still selects", () => {
  const root = workspace();
  const captured = gdd(root, [
    "behavior", "capture",
    "--statement", "Fixture behaviour for tests that need a --from-defect root.",
    "--applies-to", "test/fixture.ts",
    "--defect", "fixture defect; not meant to be resolved",
  ]);
  const started = gdd(root, [
    "goal", "start",
    "--title", "Ship the rate limiter",
    "--outcome", "Abusive traffic is rejected without harming legitimate clients",
    "--success", "abusive clients receive 429 within three requests",
    ...FIXTURE_NONE, "--from-defect", captured.behavior_id,
  ], { now: "2026-08-04T09:00:00Z" });
  mkdirSync(join(root, ".gdd/goals/GOAL-2026-08-broken-snapshot"), { recursive: true });
  writeFileSync(join(root, ".gdd/goals/GOAL-2026-08-broken-snapshot/goal.json"), "{not json");
  const queued = gdd(root, ["queue"]);
  assert.equal(queued.ok, true, JSON.stringify(queued));
  assert.equal(queued.incomplete, true);
  assert.equal(queued.selected.id, started.goal_id);
  assert.ok(queued.exclusions.some((row) => row.id === "GOAL-2026-08-broken-snapshot" && row.reason === "unreadable"));
});

// verifies: B-aa2dcc0b
test("emit from an unbanded plan copies next onto the goal as read-time-default", () => {
  const root = workspace();
  const ideaId = captureIdea(root);
  const planPath = draftPlan(root, ideaId);
  const listed = gdd(root, ["plans", "--plan", planPath]);
  assert.equal(listed.priority.band, "next");
  assert.equal(listed.priority.rank, 2);
  assert.equal(listed.priority.source, "read-time-default");
  const emitted = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", planPath,
    "--outcome", "Signup completes without a dead end",
    "--success", "a new user finishes signup",
  ], IDEA_NOW);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${emitted.goal_id}/goal.json`), "utf8"));
  assert.equal(goal.priority.band, "next");
  assert.equal(goal.priority.rank, 2);
  assert.equal(goal.priority.source, "read-time-default");
});

// verifies: B-0bb1f2bb
test("plan ready --preserves that are not the current callout refuses grant_mismatch", () => {
  const root = workspace();
  const ideaId = captureIdea(root);
  const planPath = draftPlan(root, ideaId);
  const captured = gdd(root, [
    "behavior", "capture",
    "--statement", "A captured rule used only to mismatch a grant.",
    "--applies-to", "src/grant.ts",
  ]);
  const ready = gdd(root, [
    "plan", "ready", "--plan", planPath,
    "--outcome", "Signup completes without a dead end",
    "--success", "a new user finishes signup",
    "--preserves", captured.behavior_id,
    "--approved-by", "Ada",
  ], IDEA_NOW);
  assert.equal(ready.ok, false, JSON.stringify(ready));
  assert.equal(ready.code, "grant_mismatch");
});

// verifies: B-8423aa75
test("a granted Preserves promise that goes inactive before emit refuses instead of quietly narrowing the goal (SC-0003, CON-0009)", () => {
  const root = workspace();
  const ideaId = captureIdea(root);
  const planPath = draftPlan(root, ideaId);
  const captured = gdd(root, [
    "behavior", "capture",
    "--statement", "A rule the plan promises to keep, retired out from under the grant.",
    "--applies-to", "src/grant.ts",
  ]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const bound = gdd(root, ["plan", "specify", "--plan", planPath, "--preserves", captured.behavior_id], IDEA_NOW);
  assert.equal(bound.ok, true, JSON.stringify(bound));
  const ready = gdd(root, [
    "plan", "ready", "--plan", planPath,
    "--outcome", "Signup completes without a dead end",
    "--success", "a new user finishes signup",
    "--approved-by", "Ada",
  ], IDEA_NOW);
  assert.equal(ready.ok, true, JSON.stringify(ready));
  const grantPath = join(root, planPath.replace(/\.md$/, ".ready.json"));
  assert.deepEqual(JSON.parse(readFileSync(grantPath, "utf8")).slice.preserves, [captured.behavior_id]);

  // Retire the promised behavior AFTER the grant was written.
  const removed = gdd(root, [
    "behavior", "remove", "--behavior", captured.behavior_id,
    "--reason", "retired out from under a live grant, on purpose",
    "--approved-by", "Ada",
  ]);
  assert.equal(removed.ok, true, JSON.stringify(removed));

  // Binding drops an inactive callout entry silently, which is right for an
  // ungranted slice. Under a grant it would emit a goal carrying a weaker
  // promise than the one authorized, and consume the grant recording it as
  // authorized. It must refuse instead.
  const emitted = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", planPath], IDEA_NOW);
  assert.equal(emitted.ok, false, JSON.stringify(emitted));
  assert.equal(emitted.code, "grant_mismatch");
  // A refused emit never consumes the grant.
  assert.equal(existsSync(grantPath), true);
});

// verifies: B-8423aa75, B-306e825c
test("goal start --from-plan refuses a stale granted promise too, and gdd queue stops naming the plan runnable (CON-0007, CON-0009)", () => {
  const root = workspace();
  const ideaId = captureIdea(root);
  const planPath = draftPlan(root, ideaId);
  const captured = gdd(root, [
    "behavior", "capture",
    "--statement", "A rule promised by a grant, retired before the other emit door is used.",
    "--applies-to", "src/grant.ts",
  ]);
  gdd(root, ["plan", "specify", "--plan", planPath, "--preserves", captured.behavior_id], IDEA_NOW);
  const ready = gdd(root, [
    "plan", "ready", "--plan", planPath,
    "--outcome", "Signup completes without a dead end",
    "--success", "a new user finishes signup",
    "--approved-by", "Ada",
  ], IDEA_NOW);
  assert.equal(ready.ok, true, JSON.stringify(ready));
  // While the promise is live the queue names this plan as runnable.
  assert.equal(gdd(root, ["queue"]).selected.id, planPath);

  gdd(root, [
    "behavior", "remove", "--behavior", captured.behavior_id,
    "--reason", "retired out from under a live grant, on purpose",
    "--approved-by", "Ada",
  ]);

  // The other emit door must refuse identically to plan emit.
  const started = gdd(root, [
    "goal", "start", ...FIXTURE_NONE, "--from-plan", planPath,
    "--title", "Cut the funnel",
    "--outcome", "Signup completes without a dead end",
    "--success", "a new user finishes signup",
  ], IDEA_NOW);
  assert.equal(started.ok, false, JSON.stringify(started));
  assert.equal(started.code, "grant_mismatch");
  assert.equal(existsSync(join(root, planPath.replace(/\.md$/, ".ready.json"))), true);

  // And the queue must stop offering a step that cannot run.
  const queued = gdd(root, ["queue"]);
  assert.notEqual(queued.selected?.id, planPath, JSON.stringify(queued));
  assert.ok(queued.exclusions.some((row) => row.id === planPath), JSON.stringify(queued));
});

// verifies: B-8423aa75, B-306e825c
test("a granted Resolves promise that gets resolved before emit stops both the queue and the emit, exactly as a stale Preserves does (CON-0007, CON-0009)", () => {
  const root = workspace();
  const captured = gdd(root, [
    "behavior", "capture",
    "--statement", "A rule with a defect a plan promises to fix.",
    "--applies-to", "src/grant.ts",
    "--defect", "the defect this plan is rooted in, resolved out from under the grant",
  ]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const created = gdd(root, [
    "plan", "new", "--name", "fix-the-defect", "--defect", captured.behavior_id,
  ], IDEA_NOW);
  assert.equal(created.ok, true, JSON.stringify(created));
  const planPath = created.plan;
  const file = join(root, planPath);
  let text = readFileSync(file, "utf8");
  text = text.replace(/_Not drafted yet[^_]*_/g, "Drafted for the fixture.");
  writeFileSync(file, text);
  gdd(root, ["plan", "specify", "--plan", planPath], IDEA_NOW);
  const ready = gdd(root, [
    "plan", "ready", "--plan", planPath,
    "--outcome", "the defect stops happening",
    "--success", "it no longer reproduces",
    "--approved-by", "Ada",
  ], IDEA_NOW);
  assert.equal(ready.ok, true, JSON.stringify(ready));
  assert.deepEqual(JSON.parse(readFileSync(join(root, planPath.replace(/\.md$/, ".ready.json")), "utf8")).slice.resolves,
    [captured.behavior_id]);
  assert.equal(gdd(root, ["queue"]).selected.id, planPath);

  // Resolve the promised defect AFTER the grant was written. liveResolves
  // drops a behavior that no longer carries one, exactly as an inactive
  // behavior is dropped from Preserves.
  const amended = gdd(root, [
    "behavior", "amend", "--behavior", captured.behavior_id,
    "--statement", "A rule with a defect a plan promises to fix, now corrected.",
    "--resolves-defect",
  ]);
  assert.equal(amended.ok, true, JSON.stringify(amended));

  const emitted = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", planPath], IDEA_NOW);
  assert.equal(emitted.ok, false, JSON.stringify(emitted));
  assert.equal(emitted.code, "grant_mismatch");
  const queued = gdd(root, ["queue"]);
  assert.notEqual(queued.selected?.id, planPath, JSON.stringify(queued));
  assert.ok(queued.exclusions.some((row) => row.id === planPath), JSON.stringify(queued));
});

// verifies: B-0bb1f2bb
test("goal start --from-plan under a grant refuses a different outcome and leaves the grant", () => {
  const root = workspace();
  const ideaId = captureIdea(root);
  const planPath = draftPlan(root, ideaId);
  gdd(root, [
    "plan", "ready", "--plan", planPath,
    "--outcome", "Signup completes without a dead end",
    "--success", "a new user finishes signup",
    "--approved-by", "Ada",
  ], IDEA_NOW);
  const started = gdd(root, [
    "goal", "start",
    "--title", "Bypass",
    "--outcome", "UNAUTHORIZED OUTCOME",
    "--success", "Different criterion",
    ...FIXTURE_NONE, "--from-plan", planPath,
  ], IDEA_NOW);
  assert.equal(started.ok, false, JSON.stringify(started));
  assert.equal(started.code, "grant_mismatch");
  assert.equal(existsSync(join(root, planPath.replace(/\.md$/, ".ready.json"))), true);
});

// verifies: B-0bb1f2bb
test("goal start --from-plan under a grant inherits the slice and consumes the grant", () => {
  const root = workspace();
  const ideaId = captureIdea(root);
  const planPath = draftPlan(root, ideaId);
  gdd(root, [
    "plan", "ready", "--plan", planPath,
    "--outcome", "Signup completes without a dead end",
    "--success", "a new user finishes signup",
    "--approved-by", "Ada",
  ], IDEA_NOW);
  const started = gdd(root, [
    "goal", "start",
    "--title", "Authorized slice",
    ...FIXTURE_NONE, "--from-plan", planPath,
  ], IDEA_NOW);
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.equal(started.goal.outcome, "Signup completes without a dead end");
  assert.equal(existsSync(join(root, planPath.replace(/\.md$/, ".ready.json"))), false);
});

// verifies: B-0bb1f2bb
test("emit with no flags inherits granted --in", () => {
  const root = workspace();
  const ideaId = captureIdea(root);
  const planPath = draftPlan(root, ideaId);
  gdd(root, [
    "plan", "ready", "--plan", planPath,
    "--outcome", "Signup completes without a dead end",
    "--success", "a new user finishes signup",
    "--in", "src/signup.ts",
    "--approved-by", "Ada",
  ], IDEA_NOW);
  const emitted = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", planPath], IDEA_NOW);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${emitted.goal_id}/goal.json`), "utf8"));
  assert.deepEqual(goal.scope.in, ["src/signup.ts"]);
});

