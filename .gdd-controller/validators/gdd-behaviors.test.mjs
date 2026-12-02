// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { FIXTURE_NONE, controller, processRoot, gdd, workspace, GOAL, fixtureDefectBehavior, startGoal, satisfyCertificationCloseChecks, captureBehavior, goalsSnapshot } from "./gdd-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { pathMatches } from "../lib/audit.mjs";
import { repoKind } from "../lib/bundle.mjs";
import { narrowBehaviorOverlap } from "../lib/narrowing.mjs";
import { FINDING_CLASSIFICATIONS } from "../lib/transitions.mjs";
import { fingerprint } from "../lib/core.mjs";

// verifies: B-8c16086b
test("a behavior identifier is hashed from the behavior, so two branches never collide", () => {
  const root = workspace();
  const first = captureBehavior(root, "Submit disables until hand-off completes.", []);
  assert.match(first.behavior_id, /^B-[0-9a-f]{8}$/);

  // The same sentence, moment and actor is the same behavior: capturing it
  // twice is refused rather than silently written twice under two identifiers.
  const repeat = captureBehavior(root, "Submit disables until hand-off completes.", []);
  assert.equal(repeat.code, "duplicate_behavior");

  // A different sentence is a different identifier, decided without reading
  // anything — which is what lets two branches capture at once and still merge.
  const second = captureBehavior(root, "Session cookie rotates on privilege escalation.", []);
  assert.notEqual(second.behavior_id, first.behavior_id);

  // One file per behavior, and nothing else: no directory, no event log, no projection.
  assert.deepEqual(
    readdirSync(join(root, ".gdd/behaviors")).sort(),
    [`${first.behavior_id}.json`, `${second.behavior_id}.json`].sort(),
  );
});

// verifies: B-22b90412, B-b36ebd5b
test("the catalog answers what governs a path, not just what exists", () => {
  const root = workspace();
  const frontend = captureBehavior(root, "Submit disables until hand-off completes.",
    ["--applies-to", "src/components/**"]);
  captureBehavior(root, "A rate-limited client receives 429 within three requests.",
    ["--applies-to", "src/api/limiter.ts"], "2026-08-16T09:05:00Z");

  assert.equal(gdd(root, ["behaviors"]).count, 2);
  assert.equal(gdd(root, ["behaviors", "--group", "Frontend"]).code, "group_deprecated");

  // The question the catalog exists to answer, asked the way an implementer asks it.
  const governing = gdd(root, ["behaviors", "--applies-to", "src/components/SubmitButton.tsx"]);
  assert.equal(governing.count, 1);
  // Nothing anchors it in a file that does not exist, so it reaches by glob.
  assert.deepEqual(governing.anchored, []);
  assert.deepEqual(governing.reaching, [{ id: frontend.behavior_id, first_line: "Submit disables until hand-off completes." }]);
  const full = gdd(root, ["behaviors", "--applies-to", "src/components/SubmitButton.tsx", "--full"]);
  assert.equal(full.groups[0].name, "Unlinked");
  assert.equal(full.groups[0].behaviors[0].id, frontend.behavior_id);
  assert.equal(gdd(root, ["behaviors", "--applies-to", "src/api/limiter.ts"]).count, 1);
  assert.equal(gdd(root, ["behaviors", "--applies-to", "src/unrelated/thing.ts"]).count, 0);
});

// verifies: B-b28141a2
test("gdd behaviors --behavior reports every in-flight goal preserving it; the plain list does not", () => {
  const root = workspace();
  const behavior = captureBehavior(root, "A rate-limited client receives 429 within three requests.",
    ["--applies-to", "src/api/limiter.ts"]);
  const goal = startGoal(root, ["--preserves", behavior.behavior_id]);

  const detail = gdd(root, ["behaviors", "--behavior", behavior.behavior_id]);
  const entry = detail.groups[0].behaviors[0];
  assert.equal(entry.preserving_goals.length, 1);
  assert.equal(entry.preserving_goals[0].goal_id, goal.goal_id);
  assert.match(entry.preserving_goals[0].constraint_id, /^CON-/);
  assert.equal(entry.preserving_goals[0].statement, "A rate-limited client receives 429 within three requests.");

  // Additive only on a single-behavior lookup — the plain list never carries
  // the reverse index, since scanning every goal for every listed behavior
  // is a cost only a detail screen's one-behavior lookup should pay.
  const listed = gdd(root, ["behaviors", "--full"]);
  const listedEntry = listed.groups.flatMap((g) => g.behaviors).find((b) => b.id === behavior.behavior_id);
  assert.equal(listedEntry.preserving_goals, undefined);

  // Omitted, not an empty array: the key means "goals are holding this rule",
  // and a present-but-empty one reads as an answer where there is none. Same
  // rule regression_findings follows, and what the behaviors surface promises.
  const unpreserved = captureBehavior(root, "An unauthenticated request receives 401.",
    ["--applies-to", "src/api/auth.ts"]);
  const lonely = gdd(root, ["behaviors", "--behavior", unpreserved.behavior_id]);
  assert.equal(lonely.count, 1);
  assert.equal(lonely.groups[0].behaviors[0].id, unpreserved.behavior_id);
  assert.equal(lonely.groups[0].behaviors[0].preserving_goals, undefined);
});

// verifies: B-f2c0ffa8, B-576c70ca
test("amending corrects the record in place; retiring keeps it and needs a person", () => {
  const root = workspace();
  const captured = captureBehavior(root, "Submit disables until hand-off completes.", []);
  const id = captured.behavior_id;
  const path = join(root, ".gdd/behaviors", `${id}.json`);

  const amended = gdd(root, ["behavior", "amend", "--behavior", id,
    "--statement", "Submit disables and shows a spinner until hand-off completes.",
    "--applies-to", "src/components/Submit.tsx"]);
  assert.equal(amended.ok, true);
  const afterAmend = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(afterAmend.statement, "Submit disables and shows a spinner until hand-off completes.");
  assert.equal(afterAmend.group, undefined, "no command writes a group");
  assert.deepEqual(afterAmend.applies_to, ["src/components/Submit.tsx"]);
  assert.equal(afterAmend.id, id, "correcting the record never moves the identifier");
  assert.equal(afterAmend.status, "active");
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", id]).code, "no_change");

  // Retiring asserts the application changed, so it is gated like release deploy.
  assert.equal(gdd(root, ["behavior", "remove", "--behavior", id, "--reason", "control was removed"]).code,
    "human_authorization_required");

  const successor = captureBehavior(root, "Submit is replaced by an optimistic queue.", [], "2026-08-16T10:00:00Z");
  const removed = gdd(root, ["behavior", "remove", "--behavior", id, "--reason", "replaced by the optimistic queue",
    "--superseded-by", successor.behavior_id, "--approved-by", "Rodney"]);
  assert.equal(removed.ok, true);
  const afterRemove = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(afterRemove.status, "retired");
  assert.equal(afterRemove.superseded_by, successor.behavior_id);
  assert.equal(afterRemove.retired.approved_by, "Rodney");
  assert.equal(existsSync(path), true, "retiring keeps the record and never frees the identifier");
  assert.equal(gdd(root, ["behaviors", "--status", "retired"]).count, 1);
});

// verifies: B-78a4ecc5
test("behavior remove drops the defect field along with the status change, so gdd bugs stops listing it", () => {
  const root = workspace();
  const defective = captureBehavior(root, "The export writes the header row twice.",
    ["--applies-to", "src/export-defect.ts", "--defect", "every export has a duplicated header"]);
  assert.ok(
    gdd(root, ["bugs"]).defects.some((entry) => entry.behavior_id === defective.behavior_id),
    "the fixture actually carries a defect before retirement",
  );

  const removed = gdd(root, ["behavior", "remove", "--behavior", defective.behavior_id,
    "--reason", "removed entirely", "--approved-by", "rodney"]);
  assert.equal(removed.ok, true, JSON.stringify(removed));
  assert.equal(removed.behavior.defect, undefined, "the command's own returned record already omits .defect");

  const path = join(root, ".gdd/behaviors", `${defective.behavior_id}.json`);
  const retiredRecord = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(retiredRecord.status, "retired");
  assert.equal(retiredRecord.defect, undefined, "the persisted retired record omits .defect");

  assert.ok(
    !gdd(root, ["bugs"]).defects.some((entry) => entry.behavior_id === defective.behavior_id),
    "gdd bugs no longer lists a behavior retired by behavior remove",
  );
});

// verifies: B-bfc7685c
test("a preserved behavior becomes a constraint the completion audit will not skip", () => {
  const root = workspace();
  const behavior = captureBehavior(root, "Submit disables until hand-off completes.",
    ["--applies-to", "src/components/**"]);

  const started = gdd(root, [
    "goal", "start", "--title", "Rework the submit flow",
    "--outcome", "submitting is faster without losing the disable guarantee",
    "--success", "median submit latency drops below 200ms",
    "--constraint", "no new external dependency",
    "--preserves", behavior.behavior_id,
    ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
  ], { now: "2026-08-16T11:00:00Z" });
  assert.equal(started.ok, true);

  // The behavior is now one of this goal's constraints, carrying its sentence.
  const goal = JSON.parse(readFileSync(join(root, ".gdd/goals", started.goal_id, "goal.json"), "utf8"));
  const preserved = goal.constraints.find((item) => item.behavior_id === behavior.behavior_id);
  assert.ok(preserved, "the preserved behavior appears among the goal's constraints");
  assert.equal(preserved.statement, "Submit disables until hand-off completes.");

  // And therefore it is a completion predicate: constraint_evidence already
  // refuses to close a goal whose constraints lack current passing evidence.
  const closed = gdd(root, ["goal", "close", "--goal", started.goal_id]);
  assert.equal(closed.ok, false);
  assert.equal(closed.code, "completion_not_satisfied");
  const failing = closed.details.failing.map((check) => check.id);
  assert.ok(failing.includes("constraint_evidence"), `expected constraint_evidence to fail, got ${failing.join(", ")}`);

  // A retired behavior cannot be preserved: there is nothing left to protect.
  // Retire one no open goal is holding, since a preserved behavior is refused.
  const spare = captureBehavior(root, "Sessions expire after thirty days of inactivity.", [], "2026-08-16T09:30:00Z");
  gdd(root, ["behavior", "remove", "--behavior", spare.behavior_id, "--reason", "sessions no longer expire", "--approved-by", "Rodney"]);
  const refused = gdd(root, [
    "goal", "start", "--title", "Another goal", "--outcome", "something observable happens",
    "--success", "it is observed", "--preserves", spare.behavior_id,
    ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
  ], { now: "2026-08-16T12:00:00Z" });
  assert.equal(refused.code, "behavior_not_active");
});

// verifies: B-1ede1e12
test("correcting a behavior restates every goal preserving it, so none closes on a retracted sentence", () => {
  const root = workspace();
  const behavior = captureBehavior(root, "Checkout retries a failed payment exactly twice.", ["--applies-to", "src/checkout/**"]);
  const goal = gdd(root, [
    "goal", "start", "--title", "Rework checkout", "--outcome", "checkout is faster",
    "--success", "p95 under one second", "--preserves", behavior.behavior_id,
    ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
  ], { now: "2026-08-16T11:00:00Z" });

  const amended = gdd(root, ["behavior", "amend", "--behavior", behavior.behavior_id,
    "--statement", "Checkout retries a failed payment exactly three times."]);
  assert.deepEqual(amended.reconciled, [{ goal_id: goal.goal_id, constraint_id: "CON-0001" }]);

  // The goal's own copy tracks the correction, so it cannot be satisfied
  // against wording the catalog has retracted.
  const goalPath = join(root, ".gdd/goals", goal.goal_id, "goal.json");
  const constraint = JSON.parse(readFileSync(goalPath, "utf8")).constraints[0];
  assert.equal(constraint.statement, "Checkout retries a failed payment exactly three times.");
  assert.equal(constraint.behavior_id, behavior.behavior_id);

  // Evidence recorded before the correction no longer counts: the constraint
  // node's attributes changed, so its fingerprint stopped matching.
  const graph = JSON.parse(readFileSync(join(root, ".gdd/goals", goal.goal_id, "graph.json"), "utf8"));
  assert.equal(graph.nodes.find((node) => node.id === "CON-0001").attributes.statement,
    "Checkout retries a failed payment exactly three times.");

  // And the behavior cannot be retired out from under a goal still protecting it.
  const refused = gdd(root, ["behavior", "remove", "--behavior", behavior.behavior_id,
    "--reason", "no longer applies", "--approved-by", "Rodney"]);
  assert.equal(refused.code, "preserved_by_open_goal");
  assert.deepEqual(refused.details.preserved_by.map((item) => item.goal_id), [goal.goal_id]);

  // A retired behavior's statement is history, not something to correct in place.
  gdd(root, ["goal", "amend", "--goal", goal.goal_id, "--retire-constraint", "CON-0001", "--approved-by", "Rodney"]);
  gdd(root, ["behavior", "remove", "--behavior", behavior.behavior_id, "--reason", "replaced", "--approved-by", "Rodney"]);
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", behavior.behavior_id, "--statement", "Something else."]).code,
    "behavior_retired");
});

// verifies: B-178af942
test("a path names the same behavior however it is spelled, and a bad pattern cannot break the catalog", () => {
  const root = workspace();
  captureBehavior(root, "Checkout holds inventory for fifteen minutes.", ["--applies-to", "src/checkout/**"]);
  captureBehavior(root, "The limiter returns 429 within three requests.", ["--applies-to", "src/api/limiter.ts"], "2026-08-16T09:05:00Z");

  for (const spelling of ["src/checkout/cart.ts", "./src/checkout/cart.ts", "/src/checkout/cart.ts", "src/checkout"]) {
    assert.equal(gdd(root, ["behaviors", "--applies-to", spelling]).count, 1, `expected a match for ${spelling}`);
  }
  // A single-segment glob must not span a directory separator.
  assert.equal(gdd(root, ["behaviors", "--applies-to", "src/other/cart.ts"]).count, 0);
  // A prefix that is not a path boundary is not a match.
  assert.equal(gdd(root, ["behaviors", "--applies-to", "src/check"]).count, 0);

  // `?` is a single character here, not a regex quantifier.
  captureBehavior(root, "Versioned handlers accept both API versions.", ["--applies-to", "src/api/v?/handlers.ts"], "2026-08-16T09:10:00Z");
  assert.equal(gdd(root, ["behaviors", "--applies-to", "src/api/v1/handlers.ts"]).count, 1);
  assert.equal(gdd(root, ["behaviors", "--applies-to", "src/api/v/handlers.ts"]).count, 0);

  // A pattern that begins with a metacharacter once produced an invalid regular
  // expression, which escaped as a raw SyntaxError and disabled `--applies-to`
  // for every behavior in the catalog. It is now just an unusual pattern.
  captureBehavior(root, "A pattern beginning with a metacharacter.", ["--applies-to", "?utm*"], "2026-08-16T09:15:00Z");
  const stillWorks = gdd(root, ["behaviors", "--applies-to", "src/api/limiter.ts"]);
  assert.equal(stillWorks.ok, true, "one odd pattern must not take down path lookup for the catalog");
  assert.equal(stillWorks.count, 1);
  assert.equal(gdd(root, ["behaviors", "--applies-to", "xutm123"]).count, 1, "`?` matches exactly one character");
  assert.equal(gdd(root, ["behaviors", "--applies-to", "utm123"]).count, 0);
});

// verifies: B-178af942
test("double-star matches whole path segments", () => {
  for (const [pattern, candidate, expected] of [
    ["lib/**/a.mjs", "lib/a.mjs", true],
    ["lib/**/a.mjs", "lib/x/a.mjs", true],
    ["lib/**/a.mjs", "lib/x/y/a.mjs", true],
    ["lib/**/a.mjs", "lib/ba.mjs", false],
    ["lib/**/a.mjs", "lib/xba.mjs", false],
    ["lib/**", "lib/a.mjs", true],
    ["lib/**", "library/a.mjs", false],
  ]) assert.equal(pathMatches(pattern, candidate), expected, `${pattern} versus ${candidate}`);
});

// verifies: B-41c35603
test("an applies_to value containing ] is stored as readable JSON on one line", () => {
  const root = workspace();
  const captured = gdd(root, [
    "behavior", "capture",
    "--statement", "The slug page renders the post body.",
    "--applies-to", "app/[slug]/page.tsx",
  ]);
  assert.equal(captured.ok, true, captured.message);
  const path = join(root, ".gdd/behaviors", `${captured.behavior_id}.json`);
  const raw = readFileSync(path, "utf8");
  const record = JSON.parse(raw);
  assert.deepEqual(record.applies_to, ["app/[slug]/page.tsx"]);
  assert.match(raw, /"applies_to": \["app\/\[slug\]\/page\.tsx"\]/);
  const listed = gdd(root, ["behaviors", "--applies-to", "app/[slug]/page.tsx"]);
  assert.equal(listed.ok, true, listed.message);
  assert.equal(listed.count, 1);
});

// verifies: B-87f5274c
test("closing a goal records that the behaviors it preserved were verified, and next asks for what it established", () => {
  const root = workspace();
  const behavior = captureBehavior(root, "Checkout holds inventory for fifteen minutes.", ["--applies-to", "src/checkout/**"]);
  const goal = gdd(root, [
    "goal", "start", "--title", "Speed up checkout", "--outcome", "checkout completes faster",
    "--success", "p95 under one second", "--preserves", behavior.behavior_id,
    ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
  ], { now: "2026-08-16T11:00:00Z" });

  gdd(root, ["work", "add", "--goal", goal.goal_id, "--title", "Cache the cart", "--satisfies", "SC-0001", "--kind", "engineering"]);
  gdd(root, ["work", "start", "--goal", goal.goal_id, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goal.goal_id, "--node", "WORK-0001"]);
  gdd(root, ["evidence", "record", "--goal", goal.goal_id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "p95 measured at 780ms"]);
  gdd(root, ["evidence", "record", "--goal", goal.goal_id, "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "the hold is still fifteen minutes"]);
  satisfyCertificationCloseChecks(root, goal.goal_id, { now: "2026-08-16T11:30:00Z" });

  // Implementation landed and nothing recorded what rule it established.
  const before = gdd(root, ["next", "--goal", goal.goal_id]);
  assert.equal(before.action, "capture_behavior");
  assert.equal(before.capability, "document");

  gdd(root, ["behavior", "capture", "--statement", "The cart is cached for the duration of a session.",
    "--applies-to", "src/checkout/cache.ts", "--goal", goal.goal_id], { now: "2026-08-16T12:00:00Z" });
  assert.equal(gdd(root, ["next", "--goal", goal.goal_id]).action, "close_goal", "advisory only: capture satisfies it, and close was never gated");

  const closed = gdd(root, ["goal", "close", "--goal", goal.goal_id]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.verified_behaviors.map((item) => item.behavior_id), [behavior.behavior_id]);

  // B-*.json stays untouched; verification lives in append-only verifications.jsonl
  // and surfaces via `behaviors --behavior <id> --full` (`verified` and `history`).
  const record = JSON.parse(readFileSync(join(root, ".gdd/behaviors", `${behavior.behavior_id}.json`), "utf8"));
  assert.equal(record.verified, undefined);
  const verLines = readFileSync(join(root, ".gdd/behaviors/verifications.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(verLines.length, 1);
  assert.match(verLines[0].id, /^VER-[0-9a-f]{16}$/);
  assert.equal(verLines[0].behavior_id, behavior.behavior_id);
  assert.equal(verLines[0].goal_id, goal.goal_id);
  assert.match(verLines[0].evidence_id, /^EVD-[0-9]{4}$/);
  assert.equal(verLines[0].fingerprint.length, 64);
  assert.equal(verLines[0].statement_fingerprint.length, 64);
  assert.match(verLines[0].commit, /^[0-9a-f]{40}$/);

  const shown = gdd(root, ["behaviors", "--behavior", behavior.behavior_id, "--full"]);
  const shownEntry = shown.groups[0].behaviors[0];
  assert.equal(shownEntry.verified.goal_id, goal.goal_id);
  assert.equal(shownEntry.verified.evidence_id, verLines[0].evidence_id);
  assert.equal(shownEntry.verified.commit, verLines[0].commit);
  assert.ok(shownEntry.history.some((h) => h.event === "verified" && h.goal_id === goal.goal_id && h.commit === verLines[0].commit));
});

// verifies: B-f885ac6a
test("capturing over a path already governed reports the behaviors that share it", () => {
  const root = workspace();
  const first = captureBehavior(root, "Checkout holds inventory for fifteen minutes.", ["--applies-to", "src/checkout/**"]);
  const second = captureBehavior(root, "Checkout releases inventory when the cart is abandoned.",
    ["--applies-to", "src/checkout/cart.ts"], "2026-08-16T10:00:00Z");
  assert.deepEqual(second.also_governing.map((item) => item.id), [first.behavior_id]);

  // Unrelated scope, nothing to report.
  const elsewhere = captureBehavior(root, "The limiter returns 429 within three requests.",
    ["--applies-to", "src/api/limiter.ts"], "2026-08-16T10:05:00Z");
  assert.deepEqual(elsewhere.also_governing, []);
});

// verifies: B-fa94bf3e, B-1462566c
test("tightening a goal needs no approver; everything else about an amendment still does", () => {
  const root = workspace();
  startGoal(root);

  // Adding a trigger and raising the level only switch predicates on, so both
  // narrow what may happen without asking and neither needs authorization.
  assert.equal(gdd(root, ["goal", "amend", "--trigger", "trust_boundary_or_regulated_data_change"]).ok, true);
  assert.equal(gdd(root, ["goal", "amend", "--risk", "high"]).ok, true);
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  assert.equal(goal.risk.level, "high");
  assert.ok(goal.risk.triggers.includes("trust_boundary_or_regulated_data_change"));

  // Lowering the level switches predicates off, so it is not tightening.
  assert.equal(gdd(root, ["goal", "amend", "--risk", "lightweight"]).code, "human_authorization_required");
  assert.equal(gdd(root, ["goal", "amend", "--outcome", "a completely different outcome"]).code, "human_authorization_required");
  assert.equal(gdd(root, ["goal", "amend", "--retire-success", "SC-0001"]).code, "human_authorization_required");
  // A tightening flag does not carry an unrelated change through with it.
  assert.equal(gdd(root, ["goal", "amend", "--trigger", "destructive_or_irreversible_effect", "--outcome", "something else"]).code,
    "human_authorization_required");
  assert.equal(gdd(root, ["goal", "amend", "--outcome", "a completely different outcome", "--approved-by", "Rodney"]).ok, true);

  // Re-stating the level it already has changes nothing, so it is refused
  // rather than written as an unapproved amendment that asserts a change.
  assert.equal(gdd(root, ["goal", "amend", "--risk", "high"]).code, "no_change");

  // Withdrawing the completion of a goal a person accepted is a decision about
  // that acceptance, so the carve-out stops at the terminal statuses.
  const terminal = gdd(root, [
    "goal", "start", "--title", "Already finished", "--outcome", "it is observably finished",
    "--success", "the criterion holds", ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
  ], { now: "2026-08-16T13:00:00Z" });
  gdd(root, ["evidence", "record", "--goal", terminal.goal_id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "observed"]);
  satisfyCertificationCloseChecks(root, terminal.goal_id, { now: "2026-08-16T13:05:00Z" });
  const terminalClosed = gdd(root, ["goal", "close", "--goal", terminal.goal_id]);
  assert.equal(terminalClosed.ok, true, JSON.stringify(terminalClosed));
  assert.equal(gdd(root, ["goal", "amend", "--goal", terminal.goal_id, "--risk", "high"]).code, "human_authorization_required");
});

// verifies: B-1ede1e12
test("filing a defect against a behavior from an accepted goal leaves every goal file untouched", () => {
  const root = workspace();
  startGoal(root);
  const captured = gdd(root, [
    "behavior", "capture", "--goal", GOAL,
    "--statement", "Abusive clients receive 429 within three requests.",
    "--applies-to", "src/limiter.ts",
  ]);
  assert.equal(captured.behavior.source.goal_id, GOAL);

  gdd(root, ["evidence", "record", "--goal", GOAL, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "the third request returns 429", "--reference", "test/limiter"]);
  gdd(root, ["evidence", "record", "--goal", GOAL, "--subject", "CON-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "the dependency manifest is unchanged", "--reference", "test/deps"]);
  satisfyCertificationCloseChecks(root, GOAL);
  const closed = gdd(root, ["goal", "close", "--goal", GOAL]);
  assert.equal(closed.ok, true, JSON.stringify(closed.details ?? closed));
  assert.equal(gdd(root, ["goal", "accept", "--goal", GOAL, "--approved-by", "rodney"]).goal?.status ?? "accepted", "accepted");

  // The point of filing against the behavior rather than the goal: a defect
  // found after a goal shipped must not reopen it, block it, or edit it.
  const before = goalsSnapshot(root);
  const reported = gdd(root, ["behavior", "report-defect", "--behavior", captured.behavior_id,
    "--report", "a burst of two requests is never limited"]);
  assert.equal(reported.ok, true);
  assert.deepEqual(goalsSnapshot(root), before);
});

// verifies: B-75a12817, B-b36ebd5b
test("the defect lifecycle runs from capture through bugs to a cleared mark", () => {
  const root = workspace();

  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The export writes the header row twice.",
    "--applies-to", "src/export.ts", "--defect", "every export has a duplicated header"]);
  assert.equal(captured.behavior.status, "active");
  assert.equal(captured.behavior.source.captured_by, "manual");
  assert.equal(captured.behavior.defect.report, "every export has a duplicated header");

  // Visible where an agent actually looks: the applies-to query it runs before
  // editing that path, not only in the record.
  const governing = gdd(root, ["behaviors", "--applies-to", "src/export.ts", "--full"]);
  assert.equal(governing.groups[0].behaviors[0].defect.report, "every export has a duplicated header");
  // The default listing still marks it, so an agent reading ids sees the defect.
  assert.equal(gdd(root, ["behaviors"]).behaviors.find((row) => row.id === captured.behavior_id).defect, true);

  const open = gdd(root, ["bugs"]);
  assert.equal(open.defects.length, 1);
  assert.equal(open.defects[0].behavior_id, captured.behavior_id);
  assert.equal(open.defects[0].established_by, null);

  const reworded = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--statement", "The export writes the header row twice on Windows."]);
  assert.ok(reworded.behavior.defect, "an amend without --resolves-defect closed the bug");

  const fixed = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--statement", "The export writes the header row once.", "--resolves-defect"]);
  assert.equal(fixed.behavior.defect, undefined);
  assert.equal(gdd(root, ["bugs"]).defects.length, 0);
});

// verifies: B-c45eaee4
test("behavior amend --goal records amended_by, idempotent per goal, and refuses --goal alone as no_change", () => {
  const root = workspace();
  const goalId = startGoal(root).goal_id;
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The rate limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);

  // --goal names who is doing the amending; it is not itself a correction.
  const bare = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id, "--goal", goalId]);
  assert.equal(bare.code, "no_change");

  const amended = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--statement", "The rate limiter counts requests per client IP, using X-Forwarded-For when present.",
    "--goal", goalId]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  assert.deepEqual(amended.behavior.amended_by, [goalId]);

  // A second amendment naming the same goal does not grow the array.
  const again = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--applies-to", "src/limiter.ts", "--goal", goalId]);
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.deepEqual(again.behavior.amended_by, [goalId]);

  assert.equal(gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--applies-to", "src/limiter.ts", "--goal", "GOAL-9999-nope"]).code, "no_such_goal");
});

// verifies: B-c45eaee4
test("behavior amend --goal records amended_by on a --resolves-defect-only correction", () => {
  const root = workspace();
  const goalId = startGoal(root).goal_id;
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The rate limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts", "--defect", "the counter double-counts retried requests"]);

  // --resolves-defect alone, with no --statement/--group/--applies-to/
  // --defect-report riding along, is still a real correction of the record --
  // amended_by must stamp on this path too, not only on the statement and
  // applies-to paths the sibling tests above exercise.
  const resolved = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--resolves-defect", "--goal", goalId]);
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  assert.equal(resolved.behavior.defect, undefined);
  assert.deepEqual(resolved.behavior.amended_by, [goalId]);
});

// verifies: B-c45eaee4
test("behavior amend --goal records amended_by on a --supports-only correction", () => {
  const root = workspace();
  const goalId = startGoal(root).goal_id;
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The rate limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);

  // Re-filing the record under a different group, with no --statement/
  // --applies-to/--resolves-defect/--defect-report riding along, is a real
  // correction of the record: the stamp is conditioned on --goal alone, not
  // on which correction branch ran, and this is one of the two paths the
  // shipped prose promises (behaviorsAmendedBy's JSDoc; behavior-policy.md)
  // that no other test pins.
  gdd(root, ["area", "propose", "--name", "Limiter", "--slug", "limiter"]);
  gdd(root, ["area", "confirm", "--area", "limiter", "--approved-by", "Pat"]);
  const outcome = gdd(root, ["outcome", "propose", "--statement", "Clients are limited fairly.", "--area", "limiter"]).outcome_id;
  const regrouped = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--supports", outcome, "--goal", goalId]);
  assert.equal(regrouped.ok, true, JSON.stringify(regrouped));
  assert.deepEqual(regrouped.behavior.supports, [outcome]);
  assert.deepEqual(regrouped.behavior.amended_by, [goalId]);
});

// verifies: B-c45eaee4
test("behavior amend --goal records amended_by on a --defect-report-only correction", () => {
  const root = workspace();
  const goalId = startGoal(root).goal_id;
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The rate limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts", "--defect", "the counter double-counts retried requests"]);

  // Correcting the account of the filed bug, with nothing else riding along,
  // is the fifth path the prose promises and the second one left unpinned.
  // The defect itself stays open -- only --resolves-defect closes it -- so
  // this asserts the stamp lands on a correction that is not a fix.
  const corrected = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--defect-report", "the counter double-counts only requests retried after a 429",
    "--goal", goalId]);
  assert.equal(corrected.ok, true, JSON.stringify(corrected));
  assert.equal(corrected.behavior.defect.report,
    "the counter double-counts only requests retried after a 429");
  assert.deepEqual(corrected.behavior.amended_by, [goalId]);
});

// verifies: B-c45eaee4
test("behavior amend --goal appends to amended_by rather than overwriting it", () => {
  const root = workspace();
  const goalA = startGoal(root).goal_id;
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The rate limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);

  const amendedByA = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--statement", "The rate limiter counts requests per client IP, using X-Forwarded-For when present.",
    "--goal", goalA]);
  assert.deepEqual(amendedByA.behavior.amended_by, [goalA]);

  // A second, distinct goal amends the same behavior later. Two goals in two
  // worktrees can each genuinely touch the same behavior, so each must still
  // be able to cite its own amendment at its own close -- the array must grow
  // rather than being overwritten by the later goal's id alone.
  const goalB = gdd(root, [
    "goal", "start", "--title", "Add a second limiter backend", "--outcome", "the limiter can run against Redis",
    "--success", "requests are still counted per client IP", ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
  ], { now: "2026-08-16T09:00:00Z" }).goal_id;

  const amendedByB = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--applies-to", "src/limiter.ts", "--goal", goalB]);
  assert.equal(amendedByB.ok, true, JSON.stringify(amendedByB));
  assert.deepEqual(amendedByB.behavior.amended_by, [goalA, goalB]);
});

// verifies: B-32f943f0
test("a goal closes over a behavior it amended with --goal, without waiving it", () => {
  const root = workspace();
  const goalId = startGoal(root).goal_id;
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The rate limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);

  gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--statement", "The rate limiter counts requests per client IP, using X-Forwarded-For when present.",
    "--goal", goalId]);

  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "abusive clients are limited", "--reference", "test/limiter"]);
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "CON-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "no dependency added", "--reference", "test/deps"]);
  satisfyCertificationCloseChecks(root, goalId);

  const closed = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.ts"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-32f943f0
test("a behavior amended without --goal still refuses behavior_overlap_unaddressed at close, and --unaffected still waives it", () => {
  const root = workspace();
  const goalId = startGoal(root).goal_id;
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The rate limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);

  // Corrected by the same goal's own work, but with no --goal to say so --
  // this is the exact gap B-32f943f0 named: the goal plainly touched the
  // behavior it just rewrote, yet has no honest disposition without --unaffected.
  const amended = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--statement", "The rate limiter counts requests per client IP, using X-Forwarded-For when present."]);
  assert.equal(amended.behavior.amended_by, undefined);

  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "abusive clients are limited", "--reference", "test/limiter"]);
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "CON-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "no dependency added", "--reference", "test/deps"]);
  satisfyCertificationCloseChecks(root, goalId);

  const blocked = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.ts"]);
  assert.equal(blocked.code, "behavior_overlap_unaddressed");
  assert.equal(blocked.details.unaddressed[0].behavior_id, captured.behavior_id);

  // The waiver disposes of the overlap and is not itself a delta: the goal
  // changed code and still says nothing about what changed.
  const waivedOnly = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.ts",
    "--unaffected", `${captured.behavior_id}|the amendment was pure wording; the limiter code this goal touched is elsewhere`]);
  assert.equal(waivedOnly.code, "no_behavior_delta", JSON.stringify(waivedOnly));

  gdd(root, ["behavior", "capture", "--goal", goalId,
    "--statement", "The rate limiter reads X-Forwarded-For when the header is present.",
    "--applies-to", "src/limiter.ts"]);
  const waived = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.ts",
    "--unaffected", `${captured.behavior_id}|the amendment was pure wording; the limiter code this goal touched is elsewhere`]);
  assert.equal(waived.ok, true, JSON.stringify(waived));
});

// verifies: B-32f943f0
test("a goal cannot close over a behavior only a different goal amended, without --unaffected", () => {
  const root = workspace();
  const goalA = startGoal(root).goal_id;
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The rate limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);

  gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--statement", "The rate limiter counts requests per client IP, using X-Forwarded-For when present.",
    "--goal", goalA]);

  // A second, unrelated goal that never amended this behavior, only goal A
  // did. Membership in amended_by must be checked per goal, not merely
  // whether the array is non-empty -- otherwise any goal could free-ride on
  // an amendment some other goal made.
  const goalB = gdd(root, [
    "goal", "start", "--title", "Add a second limiter backend", "--outcome", "the limiter can run against Redis",
    "--success", "requests are still counted per client IP", ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
  ], { now: "2026-08-16T09:00:00Z" }).goal_id;

  gdd(root, ["evidence", "record", "--goal", goalB, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "still counted per client IP", "--reference", "test/limiter-redis"]);
  satisfyCertificationCloseChecks(root, goalB);

  const blocked = gdd(root, ["goal", "close", "--goal", goalB, "--changed", "src/limiter.ts"]);
  assert.equal(blocked.code, "behavior_overlap_unaddressed");
  assert.equal(blocked.details.unaddressed[0].behavior_id, captured.behavior_id);
});

// verifies: B-32f943f0
test("a goal that amended one behavior still refuses over a second, unamended, overlapping behavior", () => {
  const root = workspace();
  const goalId = startGoal(root).goal_id;
  const amendedBehavior = gdd(root, ["behavior", "capture",
    "--statement", "The rate limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  const untouchedBehavior = gdd(root, ["behavior", "capture",
    "--statement", "The audit log rotates daily.",
    "--applies-to", "src/audit-log.ts"]);

  // Only the limiter behavior is amended --goal goalId. The exit at
  // gdd.mjs:2070 is `amendedByGoal.has(behavior.id)`, a per-behavior
  // membership test on the id -- not `amendedByGoal.size`, which would be
  // non-empty as soon as this goal amended anything and would then skip
  // every overlapping behavior, including one this goal never touched.
  gdd(root, ["behavior", "amend", "--behavior", amendedBehavior.behavior_id,
    "--statement", "The rate limiter counts requests per client IP, using X-Forwarded-For when present.",
    "--goal", goalId]);

  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "abusive clients are limited", "--reference", "test/limiter"]);
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "CON-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "no dependency added", "--reference", "test/deps"]);
  satisfyCertificationCloseChecks(root, goalId);

  const blocked = gdd(root, ["goal", "close", "--goal", goalId,
    "--changed", "src/limiter.ts", "--changed", "src/audit-log.ts"]);
  assert.equal(blocked.code, "behavior_overlap_unaddressed");
  assert.equal(blocked.details.unaddressed.length, 1);
  assert.equal(blocked.details.unaddressed[0].behavior_id, untouchedBehavior.behavior_id);

  const closed = gdd(root, ["goal", "close", "--goal", goalId,
    "--changed", "src/limiter.ts", "--changed", "src/audit-log.ts",
    "--unaffected", `${untouchedBehavior.behavior_id}|the audit-log edit was a comment; this behavior's code path is untouched`]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

/**
 * The waiver fixture: a goal that changed one path, and one active behavior
 * governing that path which it did not establish, amend, retire, or preserve.
 * That is exactly the state --unaffected exists to dispose of, and the state
 * every test below starts from.
 */
function goalNeedingAWaiver(root) {
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The audit log records the client IP of every rejected request.",
    "--applies-to", "src/audit-log.ts"]);
  const goalId = startGoal(root).goal_id;
  // The delta the goal owes for having changed code at all. A waiver disposes
  // of the overlap and is deliberately not a delta, so without this every close
  // below would refuse `no_behavior_delta` before the waiver was under test.
  gdd(root, ["behavior", "capture", "--goal", goalId,
    "--statement", "The audit log writes one line for every rejected request.",
    "--applies-to", "src/audit-log.ts"]);
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "abusive clients are limited", "--reference", "test/limiter"]);
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "CON-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "no dependency added", "--reference", "test/deps"]);
  satisfyCertificationCloseChecks(root, goalId);
  return { goalId, behaviorId: captured.behavior_id };
}

// verifies: B-2610745a
test("goal close refuses a bare --unaffected behavior id: waiving a behavior states why in writing (SC-0001)", () => {
  const root = workspace();
  const { goalId, behaviorId } = goalNeedingAWaiver(root);

  const bare = gdd(root, ["goal", "close", "--goal", goalId,
    "--changed", "src/audit-log.ts", "--unaffected", behaviorId]);
  assert.equal(bare.ok, false, JSON.stringify(bare));
  assert.equal(bare.code, "unaffected_unjustified");
  assert.equal(bare.details.given, behaviorId);
  assert.equal(bare.details.minimum, 20);

  // The refusal is a refusal, not a warning: the goal is still active and the
  // log carries no goal.satisfied event.
  const goal = JSON.parse(readFileSync(join(root, ".gdd/goals/" + goalId + "/goal.json"), "utf8"));
  assert.equal(goal.status, "active");
  const events = readFileSync(join(root, ".gdd/goals/" + goalId + "/events.jsonl"), "utf8");
  assert.equal(events.includes("goal.satisfied"), false);
});

// verifies: B-f7406d38
test("goal close --unaffected 'B|why' closes, and the goal.satisfied event records the behavior and the reason together (SC-0002)", () => {
  const root = workspace();
  const { goalId, behaviorId } = goalNeedingAWaiver(root);
  const why = "the audit log's IP field was never read on this path";

  const closed = gdd(root, ["goal", "close", "--goal", goalId,
    "--changed", "src/audit-log.ts", "--unaffected", behaviorId + "|" + why]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.event.payload.unaffected, [{ behavior_id: behaviorId, why }]);

  // Recorded on the durable log, not only in the command's own reply.
  const satisfied = readFileSync(join(root, ".gdd/goals/" + goalId + "/events.jsonl"), "utf8")
    .trim().split("\n").map((line) => JSON.parse(line))
    .filter((event) => event.type === "goal.satisfied");
  assert.equal(satisfied.length, 1);
  assert.deepEqual(satisfied[0].payload.unaffected, [{ behavior_id: behaviorId, why }]);
});

// verifies: B-2610745a
test("a --unaffected reason shorter than twenty characters after trimming refuses, and surrounding whitespace does not pad it (SC-0003)", () => {
  const root = workspace();
  const { goalId, behaviorId } = goalNeedingAWaiver(root);

  // The behavior is in the overlap, so the short reason is not credited and
  // the refusal names it `waiver_too_short` beside whatever else is undisposed.
  const reasonOf = (refused) => refused.details.unaddressed.find((row) => row.behavior_id === behaviorId)?.reason;
  const short = gdd(root, ["goal", "close", "--goal", goalId,
    "--changed", "src/audit-log.ts", "--unaffected", behaviorId + "|not touched"]);
  assert.equal(short.code, "behavior_overlap_unaddressed");
  assert.equal(reasonOf(short), "waiver_too_short");

  // Nineteen characters of reason padded to well over twenty with spaces is
  // still nineteen characters of reason.
  const padded = gdd(root, ["goal", "close", "--goal", goalId,
    "--changed", "src/audit-log.ts", "--unaffected", behaviorId + "|          not read at all          "]);
  assert.equal(padded.code, "behavior_overlap_unaddressed");
  assert.equal(reasonOf(padded), "waiver_too_short");

  const empty = gdd(root, ["goal", "close", "--goal", goalId,
    "--changed", "src/audit-log.ts", "--unaffected", behaviorId + "|"]);
  assert.equal(empty.code, "behavior_overlap_unaddressed");
  assert.equal(reasonOf(empty), "waiver_too_short");
});

// verifies: B-2610745a
test("the behavior half of --unaffected keeps resolveBehavior's fragment matching (SC-0003)", () => {
  const root = workspace();
  const { goalId, behaviorId } = goalNeedingAWaiver(root);

  const closed = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/audit-log.ts",
    "--unaffected", behaviorId.slice(2, 8) + "|the audit log's IP field was never read on this path"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.event.payload.unaffected.map((item) => item.behavior_id), [behaviorId]);
});

// verifies: B-2610745a
test("an unknown --unaffected behavior reference refuses no_such_behavior, not unaffected_unjustified, however short its reason", () => {
  const root = workspace();
  const { goalId } = goalNeedingAWaiver(root);

  const unknown = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/audit-log.ts",
    "--unaffected", "B-00000000|no"]);
  assert.equal(unknown.code, "no_such_behavior");
  assert.equal(unknown.details.given, "B-00000000");

  // Nothing before the separator names no behavior at all, and saying so is
  // more useful than letting matchId treat "" as a fragment matching every id.
  const nameless = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/audit-log.ts",
    "--unaffected", "|the audit log's IP field was never read on this path"]);
  assert.equal(nameless.code, "missing_argument");
  assert.equal(nameless.details.flag, "--unaffected");
});

// verifies: B-f7406d38
test("a goal.satisfied event written before the reason was required keeps its string-shaped unaffected entry; nothing rewrites history", () => {
  const root = workspace();
  const { goalId, behaviorId } = goalNeedingAWaiver(root);
  const eventsPath = join(root, ".gdd/goals/" + goalId + "/events.jsonl");

  // A close from before this change: the array holds bare ids.
  const historical = {
    schema_version: "1.0", id: "EVT-999999", goal_id: goalId, type: "goal.satisfied",
    timestamp: "2026-08-20T09:00:00Z", actor: "tester", operation_id: "op-historical-unaffected",
    payload: { checks: ["criterion_evidence"], changed: ["src/audit-log.ts"], unaffected: [behaviorId] },
  };
  const before = readFileSync(eventsPath, "utf8") + JSON.stringify(historical) + "\n";
  writeFileSync(eventsPath, before);

  // Reading the log for any purpose leaves it byte-identical -- the string
  // shape is tolerated where it stands rather than migrated in place.
  const status = gdd(root, ["status", "--goal", goalId]);
  assert.equal(status.ok, true, JSON.stringify(status));
  gdd(root, ["bugs"]);
  gdd(root, ["render"]);
  assert.equal(readFileSync(eventsPath, "utf8"), before);
});

// verifies: B-75a12817, B-693bdb19, B-7c86483b, B-bfd25dc3, B-c743b374
test("behavior amend --defect-report corrects a filed report without asserting the defect is fixed", () => {
  const root = workspace();

  // A goal to attach the initial report to, so defect.goal_id -- untouched by
  // any correction below -- has something real to survive against.
  // --legacy-source keeps this out of the --from-defect fixture machinery
  // startGoal() would otherwise pull in, which would add a second open
  // defect and break the bugs-count assertions further down.
  const goalForReport = gdd(root, ["goal", "start", "--title", "Track a defect report's originating goal",
    "--outcome", "the goal a defect was reported against is recorded on it",
    "--success", "goal_id survives a later correction to the report",
    "--legacy-source", "test/fixture-goal-for-defect-report", "--approved-by", "Test Approver"]);

  const captured = gdd(root, ["behavior", "capture",
    "--statement", "certify run fails outright when a reviewer's own tooling errors.",
    "--applies-to", "gdd.mjs"]);

  // No defect yet, with a report given: --defect-report refuses no_defect,
  // the same code --resolves-defect returns. (A bare --defect-report with
  // nothing else is no_change instead, asserted below -- the two flags only
  // agree on no_defect once a value is actually supplied.)
  const noDefect = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--defect-report", "certify run always times out"]);
  assert.equal(noDefect.ok, false);
  assert.equal(noDefect.code, "no_defect");
  assert.equal(noDefect.message, `${captured.behavior_id} carries no defect to correct`);

  const reported = gdd(root, ["behavior", "report-defect", "--behavior", captured.behavior_id,
    "--report", "certify run always times out", "--actor", "first-reporter",
    "--goal", goalForReport.goal_id],
    { now: "2026-09-01T00:00:00Z" });
  assert.equal(reported.behavior.defect.report, "certify run always times out");
  assert.equal(reported.behavior.defect.reported_by, "first-reporter");
  assert.equal(reported.behavior.defect.at, "2026-09-01T00:00:00Z");
  assert.equal(reported.behavior.defect.goal_id, goalForReport.goal_id);

  // A bare flag with no text is a no-op, the same convention --statement uses
  // (confirmed directly: `behavior amend --statement ""` alone is also
  // no_change, never a cleared statement).
  const bareDefectReport = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--defect-report"]);
  assert.equal(bareDefectReport.code, "no_change");
  assert.equal(bareDefectReport.message,
    "behavior amend requires --statement, --supports, --plumbing-protects with --plumbing-reason, --applies-to, --resolves-defect, --defect-report, --file-grain, or --clear-file-grain");

  const corrected = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--defect-report", "the timeout was a bug in the reporter's own wrapper script, not the controller",
    "--actor", "second-editor"], { now: "2026-09-02T00:00:00Z" });
  assert.equal(corrected.ok, true);
  assert.equal(corrected.behavior.defect.report,
    "the timeout was a bug in the reporter's own wrapper script, not the controller");
  // Correcting the account of the bug is not re-filing it: who, when, and
  // which goal it was first reported against all stay exactly as recorded.
  assert.equal(corrected.behavior.defect.reported_by, "first-reporter");
  assert.equal(corrected.behavior.defect.at, "2026-09-01T00:00:00Z");
  assert.equal(corrected.behavior.defect.goal_id, goalForReport.goal_id);
  assert.equal(corrected.behavior.updated_at, "2026-09-02T00:00:00Z");
  assert.equal(corrected.behavior.statement, captured.behavior.statement, "the statement is untouched");

  // gdd bugs still lists it, now carrying the corrected text.
  const bugs = gdd(root, ["bugs"]);
  assert.equal(bugs.defects.length, 1);
  assert.equal(bugs.defects[0].behavior_id, captured.behavior_id);
  assert.equal(bugs.defects[0].report,
    "the timeout was a bug in the reporter's own wrapper script, not the controller");

  // Not trimmed: report-defect doesn't trim either (pre-existing parity), and
  // a correction that started trimming would be a new, silent divergence.
  const padded = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--defect-report", "  leading and trailing space kept as typed  "]);
  assert.equal(padded.behavior.defect.report, "  leading and trailing space kept as typed  ");

  // A defect-report correction touches only the report: verified/acknowledged
  // stamps, set by entirely separate commands, must survive it untouched --
  // unlike --statement's correction branch, which deletes both on purpose
  // because the wording they anchor to has just changed (gdd.mjs, the
  // "delete amended.verified; delete amended.acknowledged;" lines inside the
  // "if (statement && statement !== true)" block -- no line number here,
  // since every prior attempt to pin one has gone stale within a round).
  const behaviorPath = join(root, ".gdd/behaviors", `${captured.behavior_id}.json`);
  const beforeStamps = JSON.parse(readFileSync(behaviorPath, "utf8"));
  writeFileSync(behaviorPath, JSON.stringify({
    ...beforeStamps,
    verified: { goal_id: goalForReport.goal_id, evidence_id: "EVD-0001", fingerprint: "f".repeat(64), at: "2026-09-01T00:00:00Z" },
    acknowledged: { commit: "a".repeat(40), at: "2026-09-01T00:00:00Z", by: "someone" },
  }, null, 2));
  const stampSurvives = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--defect-report", "yet another accurate correction, long enough for the schema"]);
  assert.equal(stampSurvives.ok, true);
  assert.deepEqual(stampSurvives.behavior.verified,
    { goal_id: goalForReport.goal_id, evidence_id: "EVD-0001", fingerprint: "f".repeat(64), at: "2026-09-01T00:00:00Z" },
    "an unrelated verified stamp must survive a defect-report correction untouched, field for field");
  assert.deepEqual(stampSurvives.behavior.acknowledged,
    { commit: "a".repeat(40), at: "2026-09-01T00:00:00Z", by: "someone" },
    "an unrelated acknowledged stamp must survive a defect-report correction untouched, field for field");

  // A correction too short for the schema is refused whether or not
  // --resolves-defect rides along: whenever --defect-report supplies a value,
  // it is validated against the schema before --resolves-defect below it
  // ever gets a chance to delete the whole field first and let an invalid
  // value slip through unchecked. Both refusals are labeled "corrected",
  // naming the report field the correction itself touched.
  const tooShortAlone = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--defect-report", "x"]);
  assert.equal(tooShortAlone.code, "schema_violation");
  assert.equal(tooShortAlone.message, "the corrected behavior would not conform to the schema");
  assert.deepEqual(tooShortAlone.details.errors, ["behavior.json.defect.report: shorter than 3"]);
  const tooShortCombined = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--defect-report", "x", "--resolves-defect"]);
  assert.equal(tooShortCombined.code, "schema_violation");
  assert.equal(tooShortCombined.message, "the corrected behavior would not conform to the schema");
  assert.deepEqual(tooShortCombined.details.errors, ["behavior.json.defect.report: shorter than 3"]);
  assert.ok(gdd(root, ["bugs"]).defects.some((entry) => entry.behavior_id === captured.behavior_id),
    "the refused combined call must not have cleared the defect either");

  // The other direction: a --statement value the schema rejects, combined
  // with a *valid* --defect-report correction, is refused under the other
  // label -- "amended" -- naming the statement, not the report this call's
  // correction actually touched. This pins the ordering fix (FIND-0018):
  // the whole-record check still runs, and still attributes the failure to
  // --statement, even with a valid --defect-report riding along. It does
  // not by itself prove the two schema checks are scoped to different
  // fields -- a valid report passes either a scoped or an unscoped check, so
  // this assertion cannot tell them apart. That scoping is pinned further
  // below instead: by repairedTogether (proving the report check does not
  // fail on a not-yet-fixed statement) and by correctedWithBrokenSibling
  // (proving it does not catch a broken sibling defect field either).
  const statementTooShortWithValidReport = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--statement", "xy",
    "--defect-report", "a perfectly valid correction of the report text"]);
  assert.equal(statementTooShortWithValidReport.code, "schema_violation");
  assert.equal(statementTooShortWithValidReport.message, "the amended behavior would not conform to the schema");
  assert.deepEqual(statementTooShortWithValidReport.details.errors, ["behavior.json.statement: shorter than 5"]);

  // Combinable with --statement in the same call.
  const both = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--statement", "certify run can time out against a slow reviewer.",
    "--defect-report", "a slow but honest reviewer can still be killed before it finishes"]);
  assert.equal(both.ok, true);
  assert.equal(both.behavior.statement, "certify run can time out against a slow reviewer.");
  assert.equal(both.behavior.defect.report, "a slow but honest reviewer can still be killed before it finishes");
  assert.equal(both.behavior.defect.reported_by, "first-reporter");

  // --resolves-defect still clears it after a correction, same as it always did.
  const resolved = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id, "--resolves-defect"]);
  assert.equal(resolved.behavior.defect, undefined);
  assert.equal(gdd(root, ["bugs"]).defects.length, 0);

  // Combining --defect-report with --resolves-defect in the same call is not
  // refused as contradictory when the correction is itself valid, and
  // persisted state then ends exactly where --resolves-defect alone would:
  // the whole defect field, correction included, is deleted before the one
  // write to disk. The *returned* changes array still records the correction
  // having run, which is one observable difference from --resolves-defect
  // alone -- but not the only one: a report the schema rejects (asserted
  // above) refuses the whole combined call instead, which is the larger,
  // whole-outcome difference.
  const reReported = gdd(root, ["behavior", "report-defect", "--behavior", captured.behavior_id,
    "--report", "regressed"]);
  assert.ok(reReported.behavior.defect);
  const clearedAfterCorrection = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--defect-report", "a fuller account of the regression, filed a moment before it was fixed",
    "--resolves-defect"]);
  assert.equal(clearedAfterCorrection.ok, true);
  assert.equal(clearedAfterCorrection.behavior.defect, undefined);
  assert.ok(clearedAfterCorrection.changes.some((line) => line.includes("defect report corrected")),
    "the correction step must still run when combined with --resolves-defect, even though the write path discards its result");
  assert.ok(clearedAfterCorrection.changes.some((line) => line.includes("defect resolved")));

  // A --defect-report correction combined with a --statement repair of an
  // already-invalid statement must not be refused for the very field it is
  // about to fix: the schema check on the corrected report is scoped to the
  // report field alone (its errors are filtered to the
  // "behavior.json.defect.report:" prefix), so it is indifferent to whether
  // --statement's own repair, applied separately below, has landed yet -- it
  // never inspects the statement. The same scoping also means a pre-existing
  // invalid reported_by, at, or goal_id on the same defect object is not
  // attributed to this correction either -- covered directly below.
  gdd(root, ["behavior", "report-defect", "--behavior", captured.behavior_id, "--report", "regressed again"]);
  const behaviorPathForRepair = join(root, ".gdd/behaviors", `${captured.behavior_id}.json`);
  const beforeRepair = JSON.parse(readFileSync(behaviorPathForRepair, "utf8"));
  writeFileSync(behaviorPathForRepair, JSON.stringify({ ...beforeRepair, statement: "xx" }, null, 2));
  const repairedTogether = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--statement", "a now-valid statement of sufficient length",
    "--defect-report", "a valid correction of the report text"]);
  assert.equal(repairedTogether.ok, true);
  assert.equal(repairedTogether.behavior.statement, "a now-valid statement of sufficient length");
  assert.equal(repairedTogether.behavior.defect.report, "a valid correction of the report text");

  // A pre-existing invalid value on a sibling defect field (reported_by, at,
  // or goal_id -- set by report-defect or a hand edit, never by this
  // correction) is not attributed to --defect-report either: the scoped
  // check only ever looks at the report field it is actually changing.
  gdd(root, ["behavior", "report-defect", "--behavior", captured.behavior_id, "--report", "regressed a third time"]);
  const behaviorPathForSibling = join(root, ".gdd/behaviors", `${captured.behavior_id}.json`);
  const beforeSibling = JSON.parse(readFileSync(behaviorPathForSibling, "utf8"));
  writeFileSync(behaviorPathForSibling, JSON.stringify({
    ...beforeSibling,
    defect: { ...beforeSibling.defect, reported_by: "" },
  }, null, 2));
  // Combined with --resolves-defect, the whole (still-broken) defect field is
  // deleted before any whole-record check runs, so the call succeeds; the
  // code comment above the --defect-report branch in gdd.mjs states that
  // *persisted* state then ends exactly where --resolves-defect alone would
  // -- neither this test nor clearedAfterCorrection above independently
  // re-verifies that by comparing on-disk JSON between the two calls (both
  // pin only .ok, .behavior.defect === undefined, and the changes array).
  // What this assertion pins, just below, is that the combined call's
  // *returned* changes array still carries the extra "defect report
  // corrected" line -- the smaller of the two differences from a bare
  // --resolves-defect call that gdd.mjs's own comment above the
  // --defect-report branch names. It holds only because this correction is
  // itself valid: a report the schema rejects is the larger difference that
  // same comment names, refusing the whole combined call instead (as
  // tooShortCombined above asserts) rather than reaching this line at all.
  const correctedWithBrokenSibling = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--defect-report", "a valid enough correction of the report text", "--resolves-defect"]);
  assert.equal(correctedWithBrokenSibling.ok, true);
  assert.equal(correctedWithBrokenSibling.behavior.defect, undefined);
  assert.ok(correctedWithBrokenSibling.changes.some((line) => line.includes("defect report corrected")),
    "the changes array still records the correction step even though the broken sibling was silently discarded, not caught");
  // Without --resolves-defect, the broken reported_by is still on disk and
  // still invalid, so the call is refused -- but by the final whole-record
  // check, labeled "amended" and naming reported_by, not "corrected".
  gdd(root, ["behavior", "report-defect", "--behavior", captured.behavior_id, "--report", "regressed a fourth time"]);
  const beforeSecondSibling = JSON.parse(readFileSync(behaviorPathForSibling, "utf8"));
  writeFileSync(behaviorPathForSibling, JSON.stringify({
    ...beforeSecondSibling,
    defect: { ...beforeSecondSibling.defect, reported_by: "" },
  }, null, 2));
  const refusedForBrokenSibling = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--defect-report", "a valid enough correction of the report text"]);
  assert.equal(refusedForBrokenSibling.code, "schema_violation");
  assert.equal(refusedForBrokenSibling.message, "the amended behavior would not conform to the schema");
  assert.deepEqual(refusedForBrokenSibling.details.errors, ["behavior.json.defect.reported_by: shorter than 1"]);
});

// --- A regression against a documented behavior is countable (GOAL-2026-09-a-regression-against-a-documented) ---

// verifies: B-dc8c57e5, B-66380bb5
test("behavior_regression is a finding classification, and finding add with it refuses without --behavior", () => {
  assert.ok(FINDING_CLASSIFICATIONS.includes("behavior_regression"),
    "behavior_regression must be a real classification, not a free-text string a filer has to remember");

  const root = workspace();
  startGoal(root);
  const bare = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "behavior_regression", "--summary", "the limiter stopped rejecting"]);
  assert.equal(bare.ok, false, JSON.stringify(bare));
  assert.equal(bare.code, "behavior_required");

  // A behavior that does not exist is refused too: an unresolvable id would
  // count toward the number while pointing at nothing.
  const unknown = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "behavior_regression",
    "--behavior", "B-deadbeef", "--summary", "x"]);
  assert.equal(unknown.ok, false, JSON.stringify(unknown));
  assert.equal(unknown.code, "no_such_behavior");

  // Nothing was written by either refusal.
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  assert.equal(graph.nodes.filter((node) => node.type === "finding").length, 0);
});

// verifies: B-dc8c57e5, B-66380bb5
test("finding add --classification behavior_regression stores the resolved behavior id on the finding", () => {
  const root = workspace();
  startGoal(root);
  const behavior = captureBehavior(root, "The limiter rejects a fourth request inside one second.", ["--applies-to", "src/limiter.ts"]);

  const added = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "behavior_regression",
    "--behavior", behavior.behavior_id, "--summary", "the fourth request is now accepted"]);
  assert.equal(added.ok, true, JSON.stringify(added));

  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  const node = graph.nodes.find((candidate) => candidate.id === added.event.payload.node_id);
  assert.equal(node.attributes.classification, "behavior_regression");
  assert.equal(node.attributes.behavior_id, behavior.behavior_id);

  // The link is on the event too, so the ledger records what the graph shows.
  const events = readFileSync(join(root, `.gdd/goals/${GOAL}/events.jsonl`), "utf8")
    .trim().split("\n").map((line) => JSON.parse(line));
  const recorded = events.findLast((event) => event.type === "finding.recorded");
  assert.equal(recorded.payload.behavior_id, behavior.behavior_id);
});

// verifies: B-dc8c57e5
test("a fragment resolves to the behavior, and a retired behavior is still a legal regression subject", () => {
  const root = workspace();
  startGoal(root);
  const behavior = captureBehavior(root, "The limiter rejects a fourth request inside one second.", ["--applies-to", "src/limiter.ts"]);
  const successor = captureBehavior(root, "The limiter rejects a third request inside one second.",
    ["--applies-to", "src/limiter.ts"], "2026-08-16T10:00:00Z");
  const removed = gdd(root, ["behavior", "remove", "--behavior", behavior.behavior_id,
    "--reason", "the threshold moved", "--superseded-by", successor.behavior_id, "--approved-by", "Rodney"]);
  assert.equal(removed.ok, true, JSON.stringify(removed));

  // A regression against a rule the application has since dropped still
  // happened; excluding it would delete the cases the catalog most visibly
  // failed to hold. The fragment resolves the same way every other --behavior
  // flag resolves one.
  const added = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "behavior_regression",
    "--behavior", behavior.behavior_id.slice(2), "--summary", "it was already broken before the retirement"]);
  assert.equal(added.ok, true, JSON.stringify(added));
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  assert.equal(graph.nodes.find((node) => node.id === added.event.payload.node_id).attributes.behavior_id, behavior.behavior_id);
});

// verifies: B-dc8c57e5
test("--behavior on any other classification refuses rather than recording a link nothing counts", () => {
  const root = workspace();
  startGoal(root);
  const behavior = captureBehavior(root, "The limiter rejects a fourth request inside one second.", ["--applies-to", "src/limiter.ts"]);
  const wrong = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "defect",
    "--behavior", behavior.behavior_id, "--summary", "x"]);
  assert.equal(wrong.ok, false, JSON.stringify(wrong));
  assert.equal(wrong.code, "wrong_classification");

  // And behavior_id joins the controller-owned attributes, so --attr cannot
  // forge one onto a finding of any classification.
  const forged = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "defect", "--summary", "x",
    "--attr", `behavior_id=${behavior.behavior_id}`]);
  assert.equal(forged.ok, false, JSON.stringify(forged));
  assert.equal(forged.code, "reserved_attribute");
});

// verifies: B-84b24d4a
test("gdd bugs counts open behavior_regression findings and breaks them down by behavior", () => {
  const root = workspace();
  startGoal(root);
  const first = captureBehavior(root, "The limiter rejects a fourth request inside one second.", ["--applies-to", "src/limiter.ts"]);
  const second = captureBehavior(root, "The limiter emits a Retry-After header on every rejection.",
    ["--applies-to", "src/limiter.ts"], "2026-08-16T10:00:00Z");

  assert.deepEqual(gdd(root, ["bugs"]).behavior_regressions, { open: 0, by_behavior: [] },
    "an empty count is reported as zero, not omitted");

  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "behavior_regression", "--behavior", first.behavior_id,
    "--summary", "the fourth request is accepted", "--non-blocking", "--affects", "SC-0001"]);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "behavior_regression", "--behavior", first.behavior_id,
    "--summary", "and the fifth", "--non-blocking", "--affects", "SC-0001"]);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "behavior_regression", "--behavior", second.behavior_id,
    "--summary", "the header is missing", "--non-blocking", "--affects", "SC-0001"]);
  // A plain defect is not a regression against a documented rule and must not
  // reach the count.
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "defect", "--summary", "unrelated", "--non-blocking", "--affects", "SC-0001"]);

  const counted = gdd(root, ["bugs"]).behavior_regressions;
  assert.equal(counted.open, 3);
  // Most-hit first: one behavior broken repeatedly is a different problem from
  // several broken once.
  assert.deepEqual(counted.by_behavior.map((row) => [row.behavior_id, row.open]),
    [[first.behavior_id, 2], [second.behavior_id, 1]]);
  assert.deepEqual(counted.by_behavior[0].findings, ["FIND-0001", "FIND-0002"]);

  // Resolving one takes it out of the count: the number is a backlog, not a
  // lifetime total.
  gdd(root, ["finding", "resolve", "--node", "FIND-0002", "--resolution", "the threshold was restored"]);
  const afterResolve = gdd(root, ["bugs"]).behavior_regressions;
  assert.equal(afterResolve.open, 2);
  assert.deepEqual(afterResolve.by_behavior.map((row) => [row.behavior_id, row.open]),
    [[first.behavior_id, 1], [second.behavior_id, 1]]);

  // The row itself carries the link, so a rendered table can show it without
  // reopening each goal's graph.
  const row = gdd(root, ["bugs"]).findings.find((finding) => finding.id === "FIND-0001");
  assert.equal(row.behavior_id, first.behavior_id);
  assert.equal(gdd(root, ["bugs"]).findings.find((finding) => finding.id === "FIND-0004").behavior_id, null);
});

// verifies: B-5e5d2b32
test("behaviors --behavior reports the open regression findings pointing at it, and omits the key when there are none", () => {
  const root = workspace();
  startGoal(root);
  const behavior = captureBehavior(root, "The limiter rejects a fourth request inside one second.", ["--applies-to", "src/limiter.ts"]);

  const behaviorsOf = (result) => result.groups.flatMap(function walk(group) {
    return [...(group.behaviors || []), ...(group.children || []).flatMap(walk)];
  });

  const before = behaviorsOf(gdd(root, ["behaviors", "--behavior", behavior.behavior_id]))
    .find((entry) => entry.id === behavior.behavior_id);
  assert.equal(Object.prototype.hasOwnProperty.call(before, "regression_findings"), false);

  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "behavior_regression", "--behavior", behavior.behavior_id,
    "--summary", "the fourth request is accepted", "--non-blocking", "--affects", "SC-0001"]);

  const after = behaviorsOf(gdd(root, ["behaviors", "--behavior", behavior.behavior_id]))
    .find((entry) => entry.id === behavior.behavior_id);
  assert.equal(after.regression_findings.length, 1);
  assert.equal(after.regression_findings[0].id, "FIND-0001");
  assert.equal(after.regression_findings[0].goal_id, GOAL);

  // The reverse index costs a scan of every goal, so a full listing does not
  // pay it -- the same rule preserving_goals already follows.
  const listed = behaviorsOf(gdd(root, ["behaviors", "--full"])).find((entry) => entry.id === behavior.behavior_id);
  assert.equal(Object.prototype.hasOwnProperty.call(listed, "regression_findings"), false);
});

// verifies: B-f7b0ea14
test("behaviors --behavior --full answers where the behavior is declared, which tests check it and how its record changed", () => {
  const root = workspace();
  const commit = (message) => {
    spawnSync("git", ["-C", root, "add", "-A"]);
    spawnSync("git", ["-C", root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", message]);
  };
  startGoal(root);
  const id = captureBehavior(root, "The limiter rejects a fourth request inside one second.",
    ["--applies-to", "src/limiter.mjs", "--goal", GOAL]).behavior_id;
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "test"), { recursive: true });
  writeFileSync(join(root, "src/limiter.mjs"),
    `// governs: none\nconst LIMIT = 3;\n\n// governs: ${id}\nexport function admit(count) { return count <= LIMIT; }\n`);
  writeFileSync(join(root, "test/limiter.test.mjs"),
    `import test from "node:test";\n\n// verifies: ${id}\ntest("a fourth request is rejected", () => {});\n`);
  commit("capture");
  const amended = gdd(root, ["behavior", "amend", "--behavior", id, "--goal", GOAL,
    "--statement", "The limiter rejects a fourth request inside one rolling second."], { now: "2026-08-17T09:00:00Z" });
  assert.equal(amended.ok, true, JSON.stringify(amended));
  commit("amend");

  const behaviorsOf = (result) => result.groups.flatMap(function walk(group) {
    return [...(group.behaviors || []), ...(group.children || []).flatMap(walk)];
  });
  const full = behaviorsOf(gdd(root, ["behaviors", "--behavior", id, "--full"])).find((entry) => entry.id === id);
  assert.deepEqual(full.anchors, [{ path: "src/limiter.mjs", line: 4, grain: "declaration", declaration: "function admit" }]);
  assert.deepEqual(full.verified_by, [{ path: "test/limiter.test.mjs", line: 4, test: "a fourth request is rejected", last_run: null }]);
  assert.deepEqual(full.history.map(({ event, goal_id, at, statement }) => ({ event, goal_id, at, statement })), [
    { event: "captured", goal_id: GOAL, at: "2026-08-16T09:00:00Z", statement: "The limiter rejects a fourth request inside one second." },
    { event: "amended", goal_id: GOAL, at: "2026-08-17T09:00:00Z", statement: "The limiter rejects a fourth request inside one rolling second." },
  ]);

  // The reads cost a scan of the repository and its history, so neither a
  // listing nor a single read without --full pays for them.
  for (const args of [["behaviors", "--behavior", id], ["behaviors", "--full"], ["behaviors"]]) {
    const result = gdd(root, args);
    const entry = (result.groups ? behaviorsOf(result) : result.behaviors).find((item) => item.id === id);
    for (const key of ["anchors", "verified_by", "history"]) assert.equal(Object.hasOwn(entry, key), false, `${args.join(" ")} carries ${key}`);
  }
});

// verifies: B-f7b0ea14
test("behaviors --behavior --full history names the goal on a second amendment by a goal already in amended_by", () => {
  const root = workspace();
  const commit = (message) => {
    spawnSync("git", ["-C", root, "add", "-A"]);
    spawnSync("git", ["-C", root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", message]);
  };
  startGoal(root);
  const id = captureBehavior(root, "The limiter accepts a fourth request inside one second.",
    ["--applies-to", "src/limiter.mjs", "--defect", "A fourth request inside one second must be rejected."]).behavior_id;
  commit("capture");
  const amend = (args, now) => {
    const result = gdd(root, ["behavior", "amend", "--behavior", id, ...args], { now });
    assert.equal(result.ok, true, JSON.stringify(result));
    commit(`amend ${now}`);
  };
  amend(["--goal", GOAL, "--applies-to", "src/limiter.mjs", "--applies-to", "src/window.mjs"], "2026-08-17T09:00:00Z");
  amend(["--goal", GOAL, "--resolves-defect", "--statement", "The limiter rejects a fourth request inside one second."], "2026-08-18T09:00:00Z");
  // An amend naming no goal is attributed to none, not to the last goal on record.
  amend(["--applies-to", "src/limiter.mjs"], "2026-08-19T09:00:00Z");

  const behaviorsOf = (result) => result.groups.flatMap(function walk(group) {
    return [...(group.behaviors || []), ...(group.children || []).flatMap(walk)];
  });
  const full = behaviorsOf(gdd(root, ["behaviors", "--behavior", id, "--full"])).find((entry) => entry.id === id);
  assert.deepEqual(full.history.map(({ event, goal_id, at }) => ({ event, goal_id, at })), [
    { event: "captured", goal_id: null, at: "2026-08-16T09:00:00Z" },
    { event: "defect_reported", goal_id: null, at: "2026-08-16T09:00:00Z" },
    { event: "amended", goal_id: GOAL, at: "2026-08-17T09:00:00Z" },
    { event: "amended", goal_id: GOAL, at: "2026-08-18T09:00:00Z" },
    { event: "defect_resolved", goal_id: GOAL, at: "2026-08-18T09:00:00Z" },
    { event: "amended", goal_id: null, at: "2026-08-19T09:00:00Z" },
  ]);
});

// verifies: B-f7b0ea14
test("behaviors --behavior --full leaves out what it has nothing to report, and answers over malformed declarations", () => {
  const root = workspace();
  const id = captureBehavior(root, "The limiter rejects a fourth request inside one second.", ["--applies-to", "src/limiter.mjs"]).behavior_id;
  const behaviorsOf = (result) => result.groups.flatMap(function walk(group) {
    return [...(group.behaviors || []), ...(group.children || []).flatMap(walk)];
  });

  // Never anchored and never tested: no key at all, not an empty one. Its
  // capture, still uncommitted, is the one change on record.
  const bare = behaviorsOf(gdd(root, ["behaviors", "--behavior", id, "--full"])).find((entry) => entry.id === id);
  for (const key of ["anchors", "verified_by"]) assert.equal(Object.hasOwn(bare, key), false, key);
  assert.deepEqual(bare.history.map((entry) => entry.event), ["captured"]);

  // A file that will not split still answers, through the whole-line fallback.
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/limiter.mjs"), `// governs: ${id}\nexport function admit(count) { return count <= ;\n`);
  const result = gdd(root, ["behaviors", "--behavior", id, "--full"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(behaviorsOf(result).find((entry) => entry.id === id).anchors, [{ path: "src/limiter.mjs", line: 1, grain: "file" }]);
});

// verifies: B-b245d03c, B-47de81c7, B-ddb71166, B-c304a7db
test("confined behaviors, outcomes, tests, and models-run edits isolate to their own domain behaviors with zero unrelated command overlap", () => {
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
  const slice6Modules = new Set([
    ".gdd-controller/commands/behaviors.mjs",
    ".gdd-controller/commands/outcomes.mjs",
    ".gdd-controller/commands/tests.mjs",
    ".gdd-controller/commands/models-run.mjs",
  ]);
  const nonSlice6CommandIds = new Set(
    [...behaviors.values()]
      .filter((record) => !record.applies_to.some((entry) => slice6Modules.has(entry.split(":")[0]))
        && record.applies_to.some((entry) => /^\.gdd-controller\/commands\/(?!_runtime\.mjs)/.test(entry)))
      .map((record) => record.id),
  );
  assert.ok(nonSlice6CommandIds.size > 0);

  const fixture = fixtureDir("gdd-slice6-isolation-");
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

  const originals = {
    ".gdd-controller/commands/behaviors.mjs": readFileSync(join(processRoot, "commands", "behaviors.mjs"), "utf8"),
    ".gdd-controller/commands/outcomes.mjs": readFileSync(join(processRoot, "commands", "outcomes.mjs"), "utf8"),
    ".gdd-controller/commands/tests.mjs": readFileSync(join(processRoot, "commands", "tests.mjs"), "utf8"),
    ".gdd-controller/commands/models-run.mjs": readFileSync(join(processRoot, "commands", "models-run.mjs"), "utf8"),
  };
  for (const [relPath, text] of Object.entries(originals)) writeFileSync(join(fixture, relPath), text);
  writeFileSync(join(fixture, ".gdd-controller", "commands", "_runtime.mjs"), readFileSync(join(processRoot, "commands", "_runtime.mjs"), "utf8"));
  writeFileSync(join(fixture, ".gdd-controller", "lib", "outcomes.mjs"), readFileSync(join(processRoot, "lib", "outcomes.mjs"), "utf8"));
  git("add", "-A");
  git("commit", "--quiet", "-m", "base");
  const baseCommit = git("rev-parse", "HEAD");

  const checkIsolated = (filePath, needle, replacement, expectedIds, unexpectedIds = []) => {
    const orig = originals[filePath];
    const edited = orig.replace(needle, replacement);
    assert.notEqual(edited, orig, `expected needle in ${filePath}`);
    writeFileSync(join(fixture, filePath), edited);
    const overlap = narrowBehaviorOverlap(fixture, baseCommit, [filePath], perFile, lookup, undefined, "worktree");
    const ids = new Set(overlap.behaviors.map((record) => record.id));
    for (const expectedId of expectedIds) assert.ok(ids.has(expectedId), `expected ${expectedId} on confined ${filePath} edit`);
    for (const unexpectedId of unexpectedIds) assert.equal(ids.has(unexpectedId), false, `unexpected overlap ${unexpectedId}`);
    assert.deepEqual([...ids].filter((id) => !behaviors.get(id).applies_to.some((entry) => entry === filePath || entry.startsWith(`${filePath}:`))), []);
    assert.deepEqual([...ids].filter((id) => nonSlice6CommandIds.has(id)), []);
    writeFileSync(join(fixture, filePath), orig);
  };

  checkIsolated(
    ".gdd-controller/commands/behaviors.mjs",
    "cannot conflict with itself",
    "cannot conflict with itself isolation probe",
    ["B-b245d03c"],
    ["B-47de81c7", "B-ddb71166", "B-c304a7db"],
  );
  checkIsolated(
    ".gdd-controller/commands/outcomes.mjs",
    "a standing outcome is one no goal delivered",
    "a standing outcome is one no goal delivered isolation probe",
    ["B-47de81c7"],
    ["B-b245d03c", "B-ddb71166", "B-c304a7db"],
  );
  checkIsolated(
    ".gdd-controller/commands/tests.mjs",
    "a test-path pattern may not be empty",
    "a test-path pattern may not be empty isolation probe",
    ["B-ddb71166"],
    ["B-b245d03c", "B-47de81c7", "B-c304a7db"],
  );
  checkIsolated(
    ".gdd-controller/commands/models-run.mjs",
    'command: "models show"',
    'command: "models show", probe: true',
    ["B-c304a7db"],
    ["B-b245d03c", "B-47de81c7", "B-ddb71166"],
  );
  rmSync(fixture, { recursive: true, force: true });
});

// verifies: B-5155e31c, B-42eaa03c, B-4ae4d9f3, B-e86f51c7, B-dec26288
test("confined reads, admin, goals-lifecycle, and goals-graph edits isolate to their own domain behaviors with zero unrelated command overlap", () => {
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
  const slice7Modules = new Set([
    ".gdd-controller/commands/reads.mjs",
    ".gdd-controller/commands/admin.mjs",
    ".gdd-controller/commands/goals-lifecycle.mjs",
    ".gdd-controller/commands/goals-graph.mjs",
  ]);
  const nonSlice7CommandIds = new Set(
    [...behaviors.values()]
      .filter((record) => !record.applies_to.some((entry) => slice7Modules.has(entry.split(":")[0]))
        && record.applies_to.some((entry) => /^\.gdd-controller\/commands\/(?!_runtime\.mjs)/.test(entry)))
      .map((record) => record.id),
  );
  assert.ok(nonSlice7CommandIds.size > 0);

  const fixture = fixtureDir("gdd-slice7-isolation-");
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

  const originals = {
    ".gdd-controller/commands/reads.mjs": readFileSync(join(processRoot, "commands", "reads.mjs"), "utf8"),
    ".gdd-controller/commands/admin.mjs": readFileSync(join(processRoot, "commands", "admin.mjs"), "utf8"),
    ".gdd-controller/commands/goals-lifecycle.mjs": readFileSync(join(processRoot, "commands", "goals-lifecycle.mjs"), "utf8"),
    ".gdd-controller/commands/goals-graph.mjs": readFileSync(join(processRoot, "commands", "goals-graph.mjs"), "utf8"),
  };
  for (const [relPath, text] of Object.entries(originals)) writeFileSync(join(fixture, relPath), text);
  writeFileSync(join(fixture, ".gdd-controller", "commands", "_runtime.mjs"), readFileSync(join(processRoot, "commands", "_runtime.mjs"), "utf8"));
  for (const libName of ["reversal.mjs", "grant.mjs", "certification-report.mjs", "goal-snapshot.mjs"]) {
    writeFileSync(join(fixture, ".gdd-controller", "lib", libName), readFileSync(join(processRoot, "lib", libName), "utf8"));
  }
  git("add", "-A");
  git("commit", "--quiet", "-m", "base");
  const baseCommit = git("rev-parse", "HEAD");

  const checkIsolated = (filePath, needle, replacement, expectedIds, unexpectedIds = []) => {
    const orig = originals[filePath];
    const edited = orig.replace(needle, replacement);
    assert.notEqual(edited, orig, `expected needle in ${filePath}`);
    writeFileSync(join(fixture, filePath), edited);
    const overlap = narrowBehaviorOverlap(fixture, baseCommit, [filePath], perFile, lookup, undefined, "worktree");
    const ids = new Set(overlap.behaviors.map((record) => record.id));
    for (const expectedId of expectedIds) assert.ok(ids.has(expectedId), `expected ${expectedId} on confined ${filePath} edit`);
    for (const unexpectedId of unexpectedIds) assert.equal(ids.has(unexpectedId), false, `unexpected overlap ${unexpectedId}`);
    assert.deepEqual([...ids].filter((id) => !behaviors.get(id).applies_to.some((entry) => entry === filePath || entry.startsWith(`${filePath}:`))), []);
    assert.deepEqual([...ids].filter((id) => nonSlice7CommandIds.has(id)), []);
    writeFileSync(join(fixture, filePath), orig);
  };

  checkIsolated(
    ".gdd-controller/commands/reads.mjs",
    'command: "dashboard"',
    'command: "dashboard", probe: true',
    ["B-5155e31c"],
    ["B-42eaa03c", "B-4ae4d9f3", "B-dec26288"],
  );
  checkIsolated(
    ".gdd-controller/commands/admin.mjs",
    'command: "mcp"',
    'command: "mcp", probe: true',
    ["B-42eaa03c"],
    ["B-5155e31c", "B-4ae4d9f3", "B-dec26288"],
  );
  checkIsolated(
    ".gdd-controller/commands/goals-lifecycle.mjs",
    "only a paused or blocked goal can be resumed",
    "only a paused or blocked goal can be resumed isolation probe",
    ["B-4ae4d9f3", "B-e86f51c7"],
    ["B-5155e31c", "B-42eaa03c", "B-dec26288"],
  );
  checkIsolated(
    ".gdd-controller/commands/goals-graph.mjs",
    'command: "goal compact"',
    'command: "goal compact", probe: true',
    ["B-dec26288"],
    ["B-5155e31c", "B-42eaa03c", "B-4ae4d9f3"],
  );
  rmSync(fixture, { recursive: true, force: true });
});
