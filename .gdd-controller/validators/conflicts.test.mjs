// Process designer: Rodney Willis
// A conflict between two behaviors -- plan S9. `behavior report-conflict`
// writes the entry onto both records or onto neither; every refusal in S9 is
// produced here; the restore path is exercised through lib/conflicts.mjs's
// injectable writer, since from outside the process a file cannot be readable
// at load time and unwritable at write time.
import { fixtureDir } from "./fixture-temp.mjs";
import { fixtureControllerArgs } from './session-fixture.mjs';
import { workspaceReferences } from "../lib/presentation.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { repoKind } from "../lib/bundle.mjs";

import {
  CONFLICT_KINDS, CONFLICT_REPORT_MINIMUM, openConflictPairs, openConflictWith, withConflict, withConflictResolved,
  writeBothOrNeither,
} from "../lib/conflicts.mjs";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|conflict fixtures create goals only to hold behavior conflicts"];

// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here configures its own reviewer, so it must not inherit that one.
delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function gdd(workspace, args, { now = "2026-09-13T12:00:00Z" } = {}) {
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", now, ...args];
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, ...argv]), { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function workspace() {
  const root = fixtureDir("gdd-conflicts-");
  gdd(root, ["init"]);
  return root;
}

function capture(root, statement, path = "src/limiter.ts", extra = []) {
  const captured = gdd(root, ["behavior", "capture", "--statement", statement, "--applies-to", path, ...extra]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.behavior_id;
}

/** A goal with a defect root, so `--goal` has something real to name. */
function startGoal(root, slug = "ship-the-rate-limiter") {
  const defect = capture(root, `Fixture behaviour carrying a defect root for ${slug}.`, "test/fixture.ts", ["--defect", "fixture defect; not meant to be resolved"]);
  const started = gdd(root, ["goal", "start", "--title", "Ship the rate limiter", "--slug", slug, "--outcome", "Abusive traffic is rejected",
    "--success", "abusive clients receive 429 within three requests", ...FIXTURE_NONE, "--from-defect", defect], { now: "2026-09-04T09:00:00Z" });
  assert.equal(started.ok, true, JSON.stringify(started));
  return started.goal_id;
}

/** Two behaviors in an open conflict under `goal`, returned as [a, b]. */
function conflictingPair(root, goal, kind = "contradiction") {
  const a = capture(root, "The limiter rejects the second request in a burst.");
  const b = capture(root, "The limiter admits three requests before rejecting.");
  const reported = gdd(root, ["behavior", "report-conflict", "--behavior", a, "--with", b, "--kind", kind, "--report", REPORT, "--goal", goal]);
  assert.equal(reported.ok, true, JSON.stringify(reported));
  return [a, b];
}

function resolvedEntry(root, id, otherId) {
  const rec = record(root, id);
  assert.equal(openConflictWith(rec, otherId), null, `${id} should carry no open conflict with ${otherId}`);
  const entry = (rec.resolved_conflicts || []).find((e) => e.with === otherId);
  assert.ok(entry, `${id} should carry a resolved conflict with ${otherId}: ${JSON.stringify(rec)}`);
  return entry;
}

function record(root, id) {
  return JSON.parse(readFileSync(join(root, ".gdd", "behaviors", `${id}.json`), "utf8"));
}

const REPORT = "A says a burst of two is limited; B says three requests pass before any limit applies.";

/* ------------------------------------------------------------ the command */

// verifies: B-b245d03c
test("report-conflict writes the same entry, naming the other, onto both records", () => {
  const root = workspace();
  const goal = startGoal(root);
  const a = capture(root, "The limiter rejects the second request in a burst.");
  const b = capture(root, "The limiter admits three requests before rejecting.");
  const reported = gdd(root, ["behavior", "report-conflict", "--behavior", a, "--with", b, "--kind", "contradiction", "--report", REPORT, "--goal", goal]);
  assert.equal(reported.ok, true, JSON.stringify(reported));
  assert.deepEqual(reported.conflict, { behaviors: [a, b], kind: "contradiction", report: REPORT, reported_by: "tester", at: "2026-09-13T12:00:00Z", goal_id: goal });
  const onA = record(root, a);
  const onB = record(root, b);
  assert.deepEqual(onA.conflicts, [{ with: b, kind: "contradiction", report: REPORT, reported_by: "tester", at: "2026-09-13T12:00:00Z", goal_id: goal }]);
  assert.deepEqual(onB.conflicts, [{ with: a, kind: "contradiction", report: REPORT, reported_by: "tester", at: "2026-09-13T12:00:00Z", goal_id: goal }]);
  assert.equal(onA.updated_at, "2026-09-13T12:00:00Z");
  assert.equal(onB.updated_at, "2026-09-13T12:00:00Z");
  assert.equal(onA.resolved_conflicts, undefined);
  assert.deepEqual(reported.changes, [`~behavior ${a} conflicts += ${b} (contradiction)`, `~behavior ${b} conflicts += ${a} (contradiction)`]);
});

// verifies: B-b245d03c
test("report-conflict --dry-run writes neither record", () => {
  const root = workspace();
  const goal = startGoal(root);
  const a = capture(root, "The limiter rejects the second request in a burst.");
  const b = capture(root, "The limiter admits three requests before rejecting.");
  const beforeA = readFileSync(join(root, ".gdd", "behaviors", `${a}.json`), "utf8");
  const beforeB = readFileSync(join(root, ".gdd", "behaviors", `${b}.json`), "utf8");
  const dry = gdd(root, ["behavior", "report-conflict", "--dry-run", "--behavior", a, "--with", b, "--kind", "duplicate", "--report", REPORT, "--goal", goal]);
  assert.equal(dry.ok, true);
  assert.equal(dry.applied, false);
  assert.equal(dry.dry_run, true);
  assert.equal(readFileSync(join(root, ".gdd", "behaviors", `${a}.json`), "utf8"), beforeA);
  assert.equal(readFileSync(join(root, ".gdd", "behaviors", `${b}.json`), "utf8"), beforeB);
});

// verifies: B-b245d03c
test("report-conflict refuses same_behavior, behavior_retired on either side, already_in_conflict, missing --goal, and a short report -- each writing nothing", () => {
  const root = workspace();
  const goal = startGoal(root);
  const a = capture(root, "The limiter rejects the second request in a burst.");
  const b = capture(root, "The limiter admits three requests before rejecting.");
  const c = capture(root, "The limiter logs every rejection with the client id.");
  const snapshot = () => [a, b, c].map((id) => readFileSync(join(root, ".gdd", "behaviors", `${id}.json`), "utf8")).join("\n---\n");
  const before = snapshot();
  const base = ["behavior", "report-conflict", "--behavior", a, "--kind", "contradiction", "--report", REPORT, "--goal", goal];

  const same = gdd(root, [...base, "--with", a]);
  assert.equal(same.ok, false);
  assert.equal(same.code, "same_behavior");

  const missingGoal = gdd(root, ["behavior", "report-conflict", "--behavior", a, "--with", b, "--kind", "contradiction", "--report", REPORT]);
  assert.equal(missingGoal.ok, false);
  assert.equal(missingGoal.code, "missing_argument");
  assert.equal(missingGoal.details.flag, "goal");

  const short = gdd(root, ["behavior", "report-conflict", "--behavior", a, "--with", b, "--kind", "contradiction", "--report", "too short", "--goal", goal]);
  assert.equal(short.ok, false);
  assert.equal(short.code, "invalid_value");
  assert.equal(short.details.minimum, CONFLICT_REPORT_MINIMUM);

  const badKind = gdd(root, ["behavior", "report-conflict", "--behavior", a, "--with", b, "--kind", "overlap", "--report", REPORT, "--goal", goal]);
  assert.equal(badKind.ok, false);
  assert.equal(badKind.code, "invalid_value");
  // Precedence: a bad kind (or a short report) is judged only after the pair itself is -- same_behavior, then
  // behavior_retired, then already_in_conflict, then the missing --goal -- so each refusal is met in the recorded order.
  const badKindNoGoal = gdd(root, ["behavior", "report-conflict", "--behavior", a, "--with", b, "--kind", "overlap", "--report", "short"]);
  assert.equal(badKindNoGoal.code, "missing_argument");
  assert.equal(badKindNoGoal.details.flag, "goal");
  const badKindSame = gdd(root, ["behavior", "report-conflict", "--behavior", a, "--with", a, "--kind", "overlap", "--report", "short"]);
  assert.equal(badKindSame.code, "same_behavior");

  assert.equal(snapshot(), before, "a refusal must write nothing");

  const retire = gdd(root, ["behavior", "remove", "--behavior", c, "--reason", "no longer logged", "--approved-by", "rodney"]);
  assert.equal(retire.ok, true, JSON.stringify(retire));
  const retiredSide = gdd(root, [...base, "--with", c]);
  assert.equal(retiredSide.ok, false);
  assert.equal(retiredSide.code, "behavior_retired");
  assert.equal(retiredSide.details.behavior_id, c);
  const retiredFirst = gdd(root, ["behavior", "report-conflict", "--behavior", c, "--with", a, "--kind", "duplicate", "--report", REPORT, "--goal", goal]);
  assert.equal(retiredFirst.ok, false);
  assert.equal(retiredFirst.code, "behavior_retired");
  // A retired side outranks a bad kind, a short report, and a missing goal.
  const retiredBadKind = gdd(root, ["behavior", "report-conflict", "--behavior", a, "--with", c, "--kind", "overlap", "--report", "short"]);
  assert.equal(retiredBadKind.code, "behavior_retired");

  assert.equal(gdd(root, [...base, "--with", b]).ok, true);
  const again = gdd(root, [...base, "--with", b]);
  assert.equal(again.ok, false);
  assert.equal(again.code, "already_in_conflict");
  assert.deepEqual(again.details.behaviors, [a, b]);
  // The reverse direction is the same open pair.
  const reverse = gdd(root, ["behavior", "report-conflict", "--behavior", b, "--with", a, "--kind", "duplicate", "--report", REPORT, "--goal", goal]);
  assert.equal(reverse.ok, false);
  assert.equal(reverse.code, "already_in_conflict");
  assert.equal(record(root, a).conflicts.length, 1);
  assert.equal(record(root, b).conflicts.length, 1);
});

// verifies: B-b245d03c
test("report-conflict accepts every kind in CONFLICT_KINDS and nothing else, and the pair is in the schema", () => {
  assert.deepEqual(CONFLICT_KINDS, ["contradiction", "duplicate"]);
  const root = workspace();
  const goal = startGoal(root);
  const a = capture(root, "The limiter rejects the second request in a burst.");
  const b = capture(root, "The limiter rejects the second request of any burst.");
  const dup = gdd(root, ["behavior", "report-conflict", "--behavior", a, "--with", b, "--kind", "duplicate", "--report", "Both say the second request of a burst is rejected; one record should go.", "--goal", goal]);
  assert.equal(dup.ok, true, JSON.stringify(dup));
  // The written records still validate: `gdd behaviors` reads them through the schema-checked path.
  const listed = gdd(root, ["behaviors", "--applies-to", "src/limiter.ts"]);
  assert.equal(listed.ok, true);
  assert.equal(listed.unreadable_behaviors, undefined);
});

/* ----------------------------------------------------------- resolutions */

// verifies: B-19479a64
test("behavior amend --resolves-conflict with --statement moves the pair to resolved_conflicts on both records as amended, naming the goal", () => {
  const root = workspace();
  const goal = startGoal(root);
  const [a, b] = conflictingPair(root, goal);
  const amended = gdd(root, ["behavior", "amend", "--behavior", a, "--statement", "The limiter admits three requests before rejecting the fourth.",
    "--resolves-conflict", b, "--goal", goal], { now: "2026-09-14T08:00:00Z" });
  assert.equal(amended.ok, true, JSON.stringify(amended));
  assert.ok(amended.changes.includes(`~behavior ${a} conflict with ${b} resolved (amended)`), JSON.stringify(amended.changes));
  assert.ok(amended.changes.includes(`~behavior ${b} conflict with ${a} resolved (amended)`));
  for (const [id, other] of [[a, b], [b, a]]) {
    const entry = resolvedEntry(root, id, other);
    assert.equal(entry.resolution, "amended");
    assert.equal(entry.resolved_by_goal, goal);
    assert.equal(entry.resolved_at, "2026-09-14T08:00:00Z");
    assert.equal(entry.kind, "contradiction");
    assert.equal(entry.report, REPORT);
    assert.equal(record(root, id).conflicts, undefined, "an emptied conflicts array is gone, not []");
  }
  assert.equal(record(root, a).statement, "The limiter admits three requests before rejecting the fourth.");
  assert.equal(amended.counterpart.id, b);
});

// verifies: B-19479a64
test("behavior amend --resolves-conflict alone refuses no_change; without --goal refuses missing_argument; with no open pair refuses no_conflict; --group alone does not count", () => {
  const root = workspace();
  const goal = startGoal(root);
  const [a, b] = conflictingPair(root, goal);
  const c = capture(root, "The limiter logs every rejection with the client id.");
  const before = [a, b].map((id) => JSON.stringify(record(root, id))).join("|");

  const alone = gdd(root, ["behavior", "amend", "--behavior", a, "--resolves-conflict", b, "--goal", goal]);
  assert.equal(alone.ok, false);
  assert.equal(alone.code, "no_change");

  const groupOnly = gdd(root, ["behavior", "amend", "--behavior", a, "--group", "limiter", "--resolves-conflict", b, "--goal", goal]);
  assert.equal(groupOnly.ok, false);
  assert.equal(groupOnly.code, "group_deprecated");

  const noGoal = gdd(root, ["behavior", "amend", "--behavior", a, "--statement", "A corrected statement of the rule.", "--resolves-conflict", b]);
  assert.equal(noGoal.ok, false);
  assert.equal(noGoal.code, "missing_argument");
  assert.equal(noGoal.details.flag, "goal");

  const noPair = gdd(root, ["behavior", "amend", "--behavior", a, "--statement", "A corrected statement of the rule.", "--resolves-conflict", c, "--goal", goal]);
  assert.equal(noPair.ok, false);
  assert.equal(noPair.code, "no_conflict");
  assert.equal(noPair.details.with, c);

  assert.equal([a, b].map((id) => JSON.stringify(record(root, id))).join("|"), before, "a refusal writes nothing");
  // --applies-to also counts as the correction the resolution rides with.
  const moved = gdd(root, ["behavior", "amend", "--behavior", a, "--applies-to", "src/limiter.ts", "--applies-to", "src/burst.ts", "--resolves-conflict", b, "--goal", goal]);
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.equal(resolvedEntry(root, b, a).resolution, "amended");
});

// verifies: B-19479a64
test("a half pair -- the entry on one record only -- resolves on both records from any resolution, whichever side carries the entry", () => {
  // The entry on the record being resolved, missing on the counterpart.
  {
    const root = workspace();
    const goal = startGoal(root);
    const [a, b] = conflictingPair(root, goal);
    dropEntry(root, b);
    const amend = gdd(root, ["behavior", "amend", "--behavior", a, "--statement", "A corrected statement of the burst rule.", "--resolves-conflict", b, "--goal", goal], { now: "2026-09-14T08:00:00Z" });
    assert.equal(amend.ok, true, JSON.stringify(amend));
    for (const [id, other] of [[a, b], [b, a]]) {
      const entry = resolvedEntry(root, id, other);
      assert.equal(entry.resolution, "amended");
      assert.equal(entry.resolved_by_goal, goal);
      assert.equal(entry.kind, "contradiction");
    }
  }
  // The entry on the counterpart only: the record being resolved carries none.
  {
    const root = workspace();
    const goal = startGoal(root);
    const [a, b] = conflictingPair(root, goal);
    dropEntry(root, a);
    const defect = gdd(root, ["behavior", "report-defect", "--behavior", a, "--report", "the code admits three requests", "--resolves-conflict", b, "--goal", goal]);
    assert.equal(defect.ok, true, JSON.stringify(defect));
    assert.equal(resolvedEntry(root, a, b).resolution, "defect_reported");
    assert.equal(resolvedEntry(root, b, a).resolution, "defect_reported");
  }
  // Retirement: the half pair still requires --goal and resolves both sides as retired.
  {
    const root = workspace();
    const goal = startGoal(root);
    const [a, b] = conflictingPair(root, goal, "duplicate");
    dropEntry(root, a);
    const noGoal = gdd(root, ["behavior", "remove", "--behavior", a, "--reason", "duplicate of the other record", "--superseded-by", b, "--approved-by", "rodney"]);
    assert.equal(noGoal.code, "missing_argument", JSON.stringify(noGoal));
    assert.deepEqual(noGoal.details.conflicts, [b]);
    const removed = gdd(root, ["behavior", "remove", "--behavior", a, "--reason", "duplicate of the other record", "--superseded-by", b, "--approved-by", "rodney", "--goal", goal]);
    assert.equal(removed.ok, true, JSON.stringify(removed));
    assert.equal(resolvedEntry(root, a, b).resolution, "retired");
    assert.equal(resolvedEntry(root, b, a).resolution, "retired");
    assert.equal(record(root, b).conflicts, undefined, "the counterpart's dangling entry is gone");
  }
});

// verifies: B-19479a64
test("no conflict command accepts --approved-by: report-conflict and the two --resolves-conflict doors refuse approval_not_a_resolution and write nothing", () => {
  const root = workspace();
  const goal = startGoal(root);
  const a = capture(root, "The limiter rejects the second request in a burst.");
  const b = capture(root, "The limiter admits three requests before rejecting.");
  const before = () => [a, b].map((id) => readFileSync(join(root, ".gdd", "behaviors", `${id}.json`), "utf8")).join("|");
  const snap = before();
  const reported = gdd(root, ["behavior", "report-conflict", "--behavior", a, "--with", b, "--kind", "contradiction", "--report", REPORT, "--goal", goal, "--approved-by", "rodney"]);
  assert.equal(reported.code, "approval_not_a_resolution", JSON.stringify(reported));
  assert.equal(before(), snap);
  assert.equal(gdd(root, ["behavior", "report-conflict", "--behavior", a, "--with", b, "--kind", "contradiction", "--report", REPORT, "--goal", goal]).ok, true);
  const snap2 = before();
  const amend = gdd(root, ["behavior", "amend", "--behavior", a, "--statement", "A corrected statement.", "--resolves-conflict", b, "--goal", goal, "--approved-by", "rodney"]);
  assert.equal(amend.code, "approval_not_a_resolution");
  const defect = gdd(root, ["behavior", "report-defect", "--behavior", a, "--report", "the code admits three", "--resolves-conflict", b, "--goal", goal, "--approved-by", "rodney"]);
  assert.equal(defect.code, "approval_not_a_resolution");
  assert.equal(before(), snap2, "a refusal writes nothing");
  // behavior remove keeps its own --approved-by: it authorizes the retirement, and the resolution still needs --goal.
  assert.equal(gdd(root, ["behavior", "remove", "--behavior", a, "--reason", "duplicate", "--superseded-by", b, "--approved-by", "rodney", "--goal", goal]).ok, true);
});

// verifies: B-19479a64
test("behavior report-defect --resolves-conflict records the defect and moves the pair to resolved_conflicts on both records as defect_reported", () => {
  const root = workspace();
  const goal = startGoal(root);
  const [a, b] = conflictingPair(root, goal, "duplicate");
  const noGoal = gdd(root, ["behavior", "report-defect", "--behavior", a, "--report", "the code actually admits three requests", "--resolves-conflict", b]);
  assert.equal(noGoal.ok, false);
  assert.equal(noGoal.code, "missing_argument");
  const c = capture(root, "The limiter logs every rejection with the client id.");
  const noPair = gdd(root, ["behavior", "report-defect", "--behavior", a, "--report", "the code actually admits three requests", "--resolves-conflict", c, "--goal", goal]);
  assert.equal(noPair.ok, false);
  assert.equal(noPair.code, "no_conflict");
  assert.equal(record(root, a).defect, undefined, "a refusal writes nothing");

  const reported = gdd(root, ["behavior", "report-defect", "--behavior", a, "--report", "the code actually admits three requests", "--resolves-conflict", b, "--goal", goal], { now: "2026-09-14T09:00:00Z" });
  assert.equal(reported.ok, true, JSON.stringify(reported));
  assert.equal(record(root, a).defect.report, "the code actually admits three requests");
  assert.equal(record(root, a).defect.goal_id, goal);
  for (const [id, other] of [[a, b], [b, a]]) {
    const entry = resolvedEntry(root, id, other);
    assert.equal(entry.resolution, "defect_reported");
    assert.equal(entry.resolved_by_goal, goal);
    assert.equal(entry.resolved_at, "2026-09-14T09:00:00Z");
  }
  assert.equal(record(root, b).defect, undefined, "the counterpart carries no defect");
});

// verifies: B-19479a64
test("behavior remove on a behavior with open conflicts requires --goal and resolves every pair as retired on both sides", () => {
  const root = workspace();
  const goal = startGoal(root);
  const [a, b] = conflictingPair(root, goal, "duplicate");
  const c = capture(root, "The limiter never admits a second request inside one second.");
  assert.equal(gdd(root, ["behavior", "report-conflict", "--behavior", a, "--with", c, "--kind", "contradiction", "--report", REPORT, "--goal", goal]).ok, true);

  const noGoal = gdd(root, ["behavior", "remove", "--behavior", a, "--reason", "duplicate of the other record", "--superseded-by", b, "--approved-by", "rodney"]);
  assert.equal(noGoal.ok, false);
  assert.equal(noGoal.code, "missing_argument");
  assert.equal(noGoal.details.flag, "goal");
  assert.deepEqual(noGoal.details.conflicts.sort(), [b, c].sort());
  assert.equal(record(root, a).status, "active", "a refusal writes nothing");

  const removed = gdd(root, ["behavior", "remove", "--behavior", a, "--reason", "duplicate of the other record", "--superseded-by", b, "--approved-by", "rodney", "--goal", goal], { now: "2026-09-14T10:00:00Z" });
  assert.equal(removed.ok, true, JSON.stringify(removed));
  assert.equal(record(root, a).status, "retired");
  assert.equal(record(root, a).superseded_by, b);
  assert.equal(record(root, a).conflicts, undefined);
  assert.equal(record(root, a).resolved_conflicts.length, 2);
  for (const other of [b, c]) {
    assert.equal(resolvedEntry(root, a, other).resolution, "retired");
    const entry = resolvedEntry(root, other, a);
    assert.equal(entry.resolution, "retired");
    assert.equal(entry.resolved_by_goal, goal);
    assert.equal(entry.resolved_at, "2026-09-14T10:00:00Z");
  }
  assert.deepEqual(removed.counterparts.map((r) => r.id).sort(), [b, c].sort());
  // A behavior with no open conflict still retires without --goal, as before.
  const plain = gdd(root, ["behavior", "remove", "--behavior", c, "--reason", "no longer enforced", "--approved-by", "rodney"]);
  assert.equal(plain.ok, true, JSON.stringify(plain));
});

// verifies: B-19479a64
test("goal cancel retiring an established behavior drops its conflicts and removes the counterpart's entry -- dropped, not resolved", () => {
  const root = workspace();
  // A legacy-source root: no certification to satisfy and no defect to
  // resolve, so the establisher can close, and only a refused SATISFIED goal
  // retires what it established.
  const started = gdd(root, ["goal", "start", "--title", "Ship the rate limiter", "--slug", "establisher", "--outcome", "Abusive traffic is rejected",
    "--success", "abusive clients receive 429 within three requests", "--legacy-source", "legacy/limiter", "--approved-by", "Test Approver"], { now: "2026-09-04T09:00:00Z" });
  assert.equal(started.ok, true, JSON.stringify(started));
  const goal = started.goal_id;
  const other = capture(root, "The limiter admits three requests before rejecting.", "src/shared.ts");
  const established = gdd(root, ["behavior", "capture", "--goal", goal, "--statement", "The limiter rejects the second request in a burst.", "--applies-to", "src/shared.ts"]);
  assert.equal(established.ok, true, JSON.stringify(established));
  const mine = established.behavior_id;
  // Recorded under a bystander goal, not the establisher: a conflict recorded
  // under the closing goal holds its close (conflict_unresolved), and this
  // test is about what the cancel does to the records, not what close refuses.
  const bystander = startGoal(root, "bystander");
  assert.equal(gdd(root, ["behavior", "report-conflict", "--behavior", mine, "--with", other, "--kind", "contradiction", "--report", REPORT, "--goal", bystander]).ok, true);
  gdd(root, ["evidence", "record", "--goal", goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "observed"]);
  const closed = gdd(root, ["goal", "close", "--goal", goal]);
  assert.equal(closed.ok, true, JSON.stringify(closed.details ?? closed));
  const cancelled = gdd(root, ["goal", "cancel", "--goal", goal, "--reason", "the outcome was not wanted", "--approved-by", "a person"], { now: "2026-09-14T11:00:00Z" });
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
  assert.deepEqual(cancelled.event.payload.retired_behaviors, [mine]);
  const retired = record(root, mine);
  assert.equal(retired.status, "retired");
  assert.equal(retired.conflicts, undefined, "conflicts is dropped with the defect");
  assert.equal(retired.resolved_conflicts, undefined, "dropped, not resolved");
  const counterpart = record(root, other);
  assert.equal(counterpart.conflicts, undefined, "the counterpart's entry is removed");
  assert.equal(counterpart.resolved_conflicts, undefined, "removed, not moved to resolved");
  assert.equal(counterpart.status, "active");
  assert.ok(cancelled.changes.includes(`~behavior ${other} conflict with ${mine} dropped`), JSON.stringify(cancelled.changes));
});

/* --------------------------------------------------------------- listing */

/** The record rows of a `behaviors` answer in its grouped (`--full`) shape. */
function rowsOf(listing) {
  const rows = [];
  (function walk(group) { rows.push(...(group.behaviors || [])); for (const child of group.children || []) walk(child); })({ children: listing.groups });
  return rows;
}

// verifies: B-0a21398b
test("gdd behaviors rows carry conflicts, omitted when empty, and gdd bugs lists one row per open pair, newest first", () => {
  const root = workspace();
  const goal = startGoal(root);
  const [a, b] = conflictingPair(root, goal, "duplicate");
  const c = capture(root, "The limiter never admits a second request inside one second.");
  const d = capture(root, "The limiter logs every rejection with the client id.");
  assert.equal(gdd(root, ["behavior", "report-conflict", "--behavior", a, "--with", c, "--kind", "contradiction", "--report", REPORT, "--goal", goal], { now: "2026-09-13T15:00:00Z" }).ok, true);

  const listed = gdd(root, ["behaviors", "--applies-to", "src/limiter.ts", "--full"]);
  assert.equal(listed.ok, true, JSON.stringify(listed));
  const rows = rowsOf(listed);
  const rowA = rows.find((r) => r.id === a);
  assert.deepEqual(rowA.conflicts.map((e) => e.with).sort(), [b, c].sort());
  assert.equal(rowA.conflicts[0].kind !== undefined && rowA.conflicts[0].report !== undefined && rowA.conflicts[0].goal_id === goal, true);
  assert.deepEqual(rows.find((r) => r.id === b).conflicts.map((e) => e.with), [a]);
  assert.equal(rows.find((r) => r.id === d).conflicts, undefined, "omitted when empty");

  const bugs = gdd(root, ["bugs"]);
  assert.equal(bugs.ok, true, JSON.stringify(bugs));
  assert.equal(bugs.conflicts.length, 2);
  assert.deepEqual(bugs.conflicts[0], { behaviors: [a, c].sort(), kind: "contradiction", report: REPORT, reported_by: "tester", at: "2026-09-13T15:00:00Z", goal_id: goal });
  assert.deepEqual(bugs.conflicts[1].behaviors, [a, b].sort());
  assert.equal(bugs.conflicts[1].kind, "duplicate");

  // Resolving one pair drops it from both listings; resolved_conflicts is not an open conflict.
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", a, "--statement", "The limiter admits three requests before rejecting the fourth.", "--resolves-conflict", b, "--goal", goal]).ok, true);
  const after = gdd(root, ["bugs"]);
  assert.deepEqual(after.conflicts.map((r) => r.behaviors), [[a, c].sort()]);
  assert.deepEqual(rowsOf(gdd(root, ["behaviors", "--applies-to", "src/limiter.ts", "--full"])).find((r) => r.id === b).conflicts, undefined);
  assert.deepEqual(gdd(root, ["bugs"]).conflicts.length, 1);
});

// verifies: B-0a21398b
test("gdd bugs carries conflicts: [] when the catalog has none", () => {
  const root = workspace();
  capture(root, "The limiter rejects the second request in a burst.");
  const bugs = gdd(root, ["bugs"]);
  assert.deepEqual(bugs.conflicts, []);
});

/* ------------------------------------------------- what a conflict blocks */

// verifies: B-b53a0244
test("goal close refuses conflict_unresolved for an open conflict recorded under the closing goal, and closes once the pair is resolved", () => {
  const root = workspace();
  const started = gdd(root, ["goal", "start", "--title", "Ship the rate limiter", "--slug", "recorder", "--outcome", "Abusive traffic is rejected",
    "--success", "abusive clients receive 429 within three requests", "--legacy-source", "legacy/limiter", "--approved-by", "Test Approver"], { now: "2026-09-04T09:00:00Z" });
  const goal = started.goal_id;
  const [a, b] = conflictingPair(root, goal);
  gdd(root, ["evidence", "record", "--goal", goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "observed"]);
  const refused = gdd(root, ["goal", "close", "--goal", goal]);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "conflict_unresolved");
  assert.equal(refused.details.goal_id, goal);
  assert.deepEqual(refused.details.conflicts, [{ behaviors: [a, b].sort(), kind: "contradiction" }]);
  // A conflict recorded under ANOTHER goal does not hold this one.
  const other = startGoal(root, "bystander");
  const c = capture(root, "The limiter logs every rejection with the client id.");
  const d = capture(root, "The limiter logs nothing about rejected clients.");
  assert.equal(gdd(root, ["behavior", "report-conflict", "--behavior", c, "--with", d, "--kind", "contradiction", "--report", REPORT, "--goal", other]).ok, true);
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", a, "--statement", "The limiter admits three requests before rejecting the fourth.", "--resolves-conflict", b, "--goal", goal]).ok, true);
  const closed = gdd(root, ["goal", "close", "--goal", goal]);
  assert.equal(closed.ok, true, JSON.stringify(closed.details ?? closed));
});

// verifies: B-b53a0244
test("goal close refuses behavior_state_unreadable, not conflict_unresolved and not success, when a conflict's records cannot be read -- with no changed set at all", () => {
  const root = workspace();
  const started = gdd(root, ["goal", "start", "--title", "Ship the rate limiter", "--slug", "recorder", "--outcome", "Abusive traffic is rejected",
    "--success", "abusive clients receive 429 within three requests", "--legacy-source", "legacy/limiter", "--approved-by", "Test Approver"], { now: "2026-09-04T09:00:00Z" });
  const goal = started.goal_id;
  const [a, b] = conflictingPair(root, goal);
  gdd(root, ["evidence", "record", "--goal", goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "observed"]);
  // Both records corrupted: the pair would vanish from a scan of records that parse.
  writeFileSync(join(root, ".gdd", "behaviors", `${a}.json`), "{");
  writeFileSync(join(root, ".gdd", "behaviors", `${b}.json`), "{");
  const refused = gdd(root, ["goal", "close", "--goal", goal]);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "behavior_state_unreadable");
  assert.deepEqual(refused.details.behaviors.map((row) => row.behavior_id).sort(), [a, b].sort());
  assert.match(refused.message, /conflict recorded under/);
  // One record corrupted is enough to refuse: the surviving side still names the pair, but the gate does not guess.
  writeFileSync(join(root, ".gdd", "behaviors", `${a}.json`), "{");
  const stillRefused = gdd(root, ["goal", "close", "--goal", goal]);
  assert.equal(stillRefused.code, "behavior_state_unreadable");
});

// verifies: B-b53a0244
test("preserved_behavior_conflicts fails completion for a live goal preserving a behavior in open conflict, names the resolution commands, and clears when the pair is resolved", () => {
  const root = workspace();
  const recorder = startGoal(root, "recorder");
  const [a, b] = conflictingPair(root, recorder);
  const preserver = gdd(root, ["goal", "start", "--title", "Ship the rate limiter", "--slug", "preserver", "--outcome", "Abusive traffic is rejected",
    "--success", "abusive clients receive 429 within three requests", "--legacy-source", "legacy/limiter", "--approved-by", "Test Approver", "--preserves", a], { now: "2026-09-05T09:00:00Z" });
  assert.equal(preserver.ok, true, JSON.stringify(preserver));
  // The whole per-check list rides under --full; the default carries `failing` only.
  const status = gdd(root, ["status", "--goal", preserver.goal_id, "--full"]);
  const check = status.checks.find((item) => item.id === "preserved_behavior_conflicts");
  assert.ok(check, JSON.stringify(status.checks.map((c) => c.id)));
  assert.equal(check.applicable, true);
  assert.equal(check.passed, false);
  assert.match(check.errors[0], new RegExp(`${a} is in open contradiction with ${b}, recorded under ${recorder}`));
  assert.match(check.errors[0], /behavior amend .*--resolves-conflict/);
  assert.match(check.errors[0], /behavior report-defect .*--resolves-conflict/);
  assert.match(check.errors[0], /behavior remove .*--superseded-by/);
  gdd(root, ["evidence", "record", "--goal", preserver.goal_id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "observed"]);
  gdd(root, ["evidence", "record", "--goal", preserver.goal_id, "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "still holds"]);
  const held = gdd(root, ["goal", "close", "--goal", preserver.goal_id]);
  assert.equal(held.ok, false);
  assert.equal(held.code, "completion_not_satisfied");
  // Resolving the pair under the recording goal clears the check on the preserver.
  assert.equal(gdd(root, ["behavior", "report-defect", "--behavior", b, "--report", "the code admits only two requests", "--resolves-conflict", a, "--goal", recorder]).ok, true);
  const after = gdd(root, ["status", "--goal", preserver.goal_id, "--full"]).checks.find((item) => item.id === "preserved_behavior_conflicts");
  assert.equal(after.passed, true, JSON.stringify(after));
  // A goal preserving nothing sees the check as inapplicable, like preserved_behavior_defects.
  const plain = startGoal(root, "plain");
  const plainCheck = gdd(root, ["status", "--goal", plain, "--full"]).checks.find((item) => item.id === "preserved_behavior_conflicts");
  assert.equal(plainCheck.applicable, false);
});

// verifies: B-b53a0244
test("goal close asks about every behavior in open conflict with one already in the question, labelled in_conflict_with, and stops once the pair is resolved", () => {
  const root = committedWorkspace();
  const recorder = startGoal(root, "recorder");
  const a = capture(root, "The limiter rejects the second request in a burst.", "src/limiter.ts");
  const b = capture(root, "The limiter admits three requests before rejecting.", "src/elsewhere.ts");
  assert.equal(gdd(root, ["behavior", "report-conflict", "--behavior", a, "--with", b, "--kind", "contradiction", "--report", REPORT, "--goal", recorder]).ok, true);
  const closer = gdd(root, ["goal", "start", "--title", "Ship the rate limiter", "--slug", "closer", "--outcome", "Abusive traffic is rejected",
    "--success", "abusive clients receive 429 within three requests", "--legacy-source", "legacy/limiter", "--approved-by", "Test Approver"], { now: "2026-09-05T09:00:00Z" });
  gdd(root, ["evidence", "record", "--goal", closer.goal_id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "observed"]);
  const refused = gdd(root, ["goal", "close", "--goal", closer.goal_id, "--changed", "src/limiter.ts"]);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  const rows = new Map(refused.details.unaddressed.map((row) => [row.behavior_id, row]));
  assert.ok(rows.has(a), "the behavior on the changed path is asked about");
  assert.ok(rows.has(b), `the behavior in open conflict with it is asked about too: ${JSON.stringify(refused.details.unaddressed)}`);
  assert.equal(rows.get(b).added_by, "in_conflict_with");
  assert.equal(rows.get(a).added_by, undefined);
  // Resolving the pair (under the goal that recorded it) removes the addition.
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", b, "--statement", "The limiter rejects the second request of any burst elsewhere too.", "--resolves-conflict", a, "--goal", recorder]).ok, true);
  const again = gdd(root, ["goal", "close", "--goal", closer.goal_id, "--changed", "src/limiter.ts"]);
  assert.equal(again.code, "behavior_overlap_unaddressed");
  assert.deepEqual(again.details.unaddressed.map((row) => row.behavior_id), [a]);
});

/* ----------------------------------------------------------------- the brief */

function briefText(root, goal) {
  const raw = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--actor", "tester", "certify", "brief", "--goal", goal]), { encoding: "utf8" });
  assert.ok(raw.stdout, raw.stderr);
  return raw.stdout;
}

function section(text, heading) {
  const start = text.indexOf(`${heading}\n`);
  assert.ok(start !== -1, `missing section ${heading} in:\n${text}`);
  const rest = text.slice(start + heading.length + 1);
  const end = rest.indexOf("\n\n");
  return end === -1 ? rest : rest.slice(0, end);
}

/** A workspace inside a git repository with one commit: `goal close` reads HEAD, and refuses git_failed without it. */
function committedWorkspace() {
  const root = workspace();
  git(root, "init", "-q");
  git(root, "config", "user.email", "t@example.invalid");
  git(root, "config", "user.name", "Tester");
  git(root, "commit", "-q", "--allow-empty", "-m", "base");
  return root;
}

function git(root, ...args) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

// verifies: B-16404322, B-e4d6efe8
test("the brief carries the three sections and the What to hunt block, each section reading (none) on a goal that classified, wrote and resolved nothing", () => {
  const root = workspace();
  const goal = startGoal(root);
  const text = briefText(root, goal);
  assert.equal(section(text, "Declarations this goal classified:"), "(none)");
  assert.equal(section(text, "Behaviors this goal wrote, and their neighbours:"), "(none)");
  assert.equal(section(text, "Conflicts this goal resolved:"), "(none)");
  const hunt = section(text, "What to hunt:");
  // Slice 3: both classification entries ask only for a fault that changes which behaviors goal close asks about.
  assert.match(hunt, /^- a classification that changes which behaviors `goal close` asks about: .*; name the behavior left unasked$/m);
  assert.match(hunt, /contradicts or duplicates a neighbour/);
  assert.match(hunt, /a resolution that does not resolve/);
  assert.match(hunt, /^- a split that narrowed onto the wrong declaration, so `goal close` never asks about a behavior anchored on the affected one; name the behavior left unasked$/m);
  assert.match(hunt, /missed saving, not a failure/);
  // Producer assertions are separated from controller gates on the first round.
  gdd(root, ["evidence", "record", "--goal", goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "a secret the certifier must not see"]);
  assert.match(section(briefText(root, goal), "Producer claims:"), /a secret the certifier must not see/);
  assert.doesNotMatch(section(briefText(root, goal), "Gates at HEAD:"), /a secret the certifier must not see/);
});

// verifies: B-16404322
test("the brief lists each changed declaration with its governs and verifies, each per-file path with its reason, each written behavior with its neighbours on a shared declaration, and each conflict the goal resolved", () => {
  const root = workspace();
  git(root, "init", "-q");
  git(root, "config", "user.email", "t@example.invalid");
  git(root, "config", "user.name", "Tester");
  mkdirSync(join(root, "src"), { recursive: true });
  const neighbour = capture(root, "The limiter counts requests per client IP.", "src/limiter.mjs");
  const mine = capture(root, "The limiter rejects the second request in a burst.", "src/limiter.mjs");
  const source = (n) => [
    `// governs: ${neighbour}, ${mine}`,
    `export function limit(client) { return count(client) > ${n}; }`,
    "// governs: none",
    "function count() { return 1; }",
    `// verifies: ${mine}`,
    "test(\"rejects the second\", () => {});",
    "",
  ].join("\n");
  writeFileSync(join(root, "src", "limiter.mjs"), source(1));
  writeFileSync(join(root, "notes.md"), "notes\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  const goal = startGoal(root);
  // The goal amends `mine` (so it is a behavior this goal wrote) and resolves a conflict.
  const other = capture(root, "The limiter admits three requests before rejecting.", "src/other.mjs");
  assert.equal(gdd(root, ["behavior", "report-conflict", "--behavior", mine, "--with", other, "--kind", "contradiction", "--report", REPORT, "--goal", goal]).ok, true);
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", mine, "--statement", "The limiter rejects the second request of any burst.", "--resolves-conflict", other, "--goal", goal]).ok, true);
  writeFileSync(join(root, "src", "limiter.mjs"), source(2));
  writeFileSync(join(root, "notes.md"), "notes changed\n");
  // The brief describes what narrowing sees, and narrowing reads HEAD.
  git(root, "commit", "-qm", "change the limit", "--", "src/limiter.mjs", "notes.md");
  gdd(root, ["work", "add", "--goal", goal, "--title", "Change the limit"]);
  gdd(root, ["work", "start", "--goal", goal, "--node", "WORK-0001"]);
  // work done holds the neighbour, which the goal neither preserves nor wrote, to a waiver.
  const done = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goal, "--node", "WORK-0001", "--changed", "src/limiter.mjs", "--changed", "notes.md",
    "--unaffected", `${neighbour}|the per-client counting is untouched by the new limit`, "--statement-read",`${neighbour}|the statement still describes the per-client counting in the limit declaration`]);
  assert.equal(done.ok, true, JSON.stringify(done));

  const text = briefText(root, goal);
  const classified = section(text, "Declarations this goal classified:");
  assert.ok(classified.split("\n").includes(`- src/limiter.mjs:1 function limit -- governs: ${neighbour}, ${mine}`));
  assert.doesNotMatch(classified, /function count/, "an unchanged declaration is not listed");
  assert.match(classified, /- notes\.md -- per-file \(not_splittable\)/);

  const wrote = section(text, "Behaviors this goal wrote, and their neighbours:");
  assert.ok(wrote.split("\n").includes(`- The limiter rejects the second request of any burst. (${mine}): The limiter rejects the second request of any burst.`));
  assert.ok(wrote.includes(`shares src/limiter.mjs:1 function limit with The limiter counts requests per client IP. (${neighbour}): The limiter counts requests per client IP.`));

  const resolved = section(text, "Conflicts this goal resolved:");
  const labels = new Map([[mine, `The limiter rejects the second request of any burst. (${mine})`], [other, `The limiter admits three requests before rejecting. (${other})`]]);
  assert.ok(resolved.split("\n").includes(`- ${[mine, other].sort().map(id => labels.get(id)).join(" / ")} (contradiction, resolved: amended)`));
  assert.ok(resolved.includes(`The limiter admits three requests before rejecting. (${other}): The limiter admits three requests before rejecting.`));
  assert.match(resolved, new RegExp(`report: ${REPORT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
});

// verifies: B-16404322, B-1d2d9ff1
test("the brief lists every behavior the goal wrote, a retired one marked as such, while neighbours stay active-only", () => {
  const root = workspace();
  const goal = startGoal(root);
  const kept = gdd(root, ["behavior", "capture", "--goal", goal, "--statement", "The limiter rejects the second request in a burst.", "--applies-to", "src/limiter.ts"]).behavior_id;
  const dropped = gdd(root, ["behavior", "capture", "--goal", goal, "--statement", "The limiter answers a rejected client with 503.", "--applies-to", "src/limiter.ts"]).behavior_id;
  assert.equal(gdd(root, ["behavior", "remove", "--behavior", dropped, "--reason", "the status code changed to 429", "--approved-by", "rodney"]).ok, true);
  const amended = capture(root, "The limiter reads its quota from the environment.");
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", amended, "--goal", goal, "--statement", "The limiter reads its quota from the environment, defaulting to 100."]).ok, true);
  const wrote = section(briefText(root, goal), "Behaviors this goal wrote, and their neighbours:");
  assert.ok(wrote.split("\n").includes(`- The limiter rejects the second request in a burst. (${kept}): The limiter rejects the second request in a burst.`), wrote);
  assert.ok(wrote.split("\n").includes(`- The limiter answers a rejected client with 503. (${dropped}): (retired) The limiter answers a rejected client with 503.`), wrote);
  assert.ok(wrote.split("\n").includes(`- The limiter reads its quota from the environment, defaulting to 100. (${amended}): The limiter reads its quota from the environment, defaulting to 100.`), wrote);
});

// verifies: B-16404322
test("the brief lists two different conflicts between one pair, resolved by the goal at the same timestamp, as two lines", () => {
  const root = workspace();
  const goal = startGoal(root);
  const a = capture(root, "The limiter rejects the second request in a burst.");
  const b = capture(root, "The limiter admits three requests before rejecting.");
  const first = "First disagreement: whether the second request is rejected at all.";
  const second = "Second disagreement, a duplicate claim about the same admission rule.";
  const at = { now: "2026-09-14T12:00:00Z" };
  assert.equal(gdd(root, ["behavior", "report-conflict", "--behavior", a, "--with", b, "--kind", "contradiction", "--report", first, "--goal", goal], at).ok, true);
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", a, "--statement", "The limiter rejects the second request of any burst.", "--resolves-conflict", b, "--goal", goal], at).ok, true);
  assert.equal(gdd(root, ["behavior", "report-conflict", "--behavior", a, "--with", b, "--kind", "duplicate", "--report", second, "--goal", goal], at).ok, true);
  assert.equal(gdd(root, ["behavior", "report-defect", "--behavior", b, "--report", "the code rejects the second request", "--resolves-conflict", a, "--goal", goal], at).ok, true);
  const resolved = section(briefText(root, goal), "Conflicts this goal resolved:");
  const statements = new Map([[a, "The limiter rejects the second request of any burst."], [b, "The limiter admits three requests before rejecting."]]);
  const prefix = `- ${[a, b].sort().map(id => `${statements.get(id)} (${id})`).join(" / ")} (`;
  const headers = resolved.split("\n").filter(line => line.startsWith(prefix)).map(line => /\((\w+), resolved: ([\w\\]+)\)$/.exec(line)).filter(Boolean).map(m => `${m[1]}:${m[2].replaceAll("\\_", "_")}`);
  assert.deepEqual(headers.sort(), ["contradiction:amended", "duplicate:defect_reported"]);
  assert.match(resolved, new RegExp(`report: ${first.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.match(resolved, new RegExp(`report: ${second.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
});

// verifies: B-16404322
test("the brief names a written record that cannot be read instead of printing (none)", () => {
  const root = workspace();
  const goal = startGoal(root);
  const written = gdd(root, ["behavior", "capture", "--goal", goal, "--statement", "The limiter rejects the second request in a burst.", "--applies-to", "src/limiter.ts"]).behavior_id;
  writeFileSync(join(root, ".gdd", "behaviors", `${written}.json`), "{");
  const wrote = section(briefText(root, goal), "Behaviors this goal wrote, and their neighbours:");
  assert.notEqual(wrote, "(none)");
  assert.match(wrote, new RegExp(`1 catalog record could not be read -- \\.gdd/behaviors/${written}\\.json -- so this list may be incomplete`));
});

/* ------------------------------------------------- an asymmetric pair reads as open */

function dropEntry(root, id) {
  const rec = record(root, id);
  delete rec.conflicts;
  writeFileSync(join(root, ".gdd", "behaviors", `${id}.json`), JSON.stringify(rec, null, 2) + "\n");
}

// verifies: B-b53a0244
test("a valid half pair -- the entry on one record only -- still blocks a preserving goal, is still added in_conflict_with, and still lists on both rows", () => {
  const root = committedWorkspace();
  const recorder = startGoal(root, "recorder");
  const a = capture(root, "The limiter rejects the second request in a burst.", "src/limiter.ts");
  const b = capture(root, "The limiter admits three requests before rejecting.", "src/elsewhere.ts");
  assert.equal(gdd(root, ["behavior", "report-conflict", "--behavior", a, "--with", b, "--kind", "contradiction", "--report", REPORT, "--goal", recorder]).ok, true);
  // b loses its entry by hand; only a still names the pair.
  dropEntry(root, b);
  // preserved_behavior_conflicts on a goal preserving b, the side with no entry.
  const preserver = gdd(root, ["goal", "start", "--title", "Ship the rate limiter", "--slug", "preserver", "--outcome", "Abusive traffic is rejected",
    "--success", "abusive clients receive 429 within three requests", "--legacy-source", "legacy/limiter", "--approved-by", "Test Approver", "--preserves", b], { now: "2026-09-05T09:00:00Z" });
  const check = gdd(root, ["status", "--goal", preserver.goal_id, "--full"]).checks.find((item) => item.id === "preserved_behavior_conflicts");
  assert.equal(check.passed, false, JSON.stringify(check));
  assert.match(check.errors[0], new RegExp(`${b} is in open contradiction with ${a}`));
  // in_conflict_with: closing a goal that changed b's path must also ask about a, which carries the only entry.
  const closer = gdd(root, ["goal", "start", "--title", "Ship the rate limiter", "--slug", "closer", "--outcome", "Abusive traffic is rejected",
    "--success", "abusive clients receive 429 within three requests", "--legacy-source", "legacy/closer", "--approved-by", "Test Approver"], { now: "2026-09-05T10:00:00Z" });
  assert.equal(closer.ok, true, JSON.stringify(closer));
  gdd(root, ["evidence", "record", "--goal", closer.goal_id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "observed"]);
  const refused = gdd(root, ["goal", "close", "--goal", closer.goal_id, "--changed", "src/elsewhere.ts"]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  const rows = new Map(refused.details.unaddressed.map((row) => [row.behavior_id, row]));
  assert.ok(rows.has(b));
  assert.equal(rows.get(a)?.added_by, "in_conflict_with", JSON.stringify(refused.details.unaddressed));
  // Both rows list the conflict, and bugs lists the pair once.
  const listed = rowsOf(gdd(root, ["behaviors", "--full"]));
  assert.equal(listed.find((r) => r.id === b).conflicts?.[0]?.with, a);
  assert.equal(listed.find((r) => r.id === a).conflicts?.[0]?.with, b);
  assert.equal(gdd(root, ["bugs"]).conflicts.length, 1);
});

/* ------------------------------------------------------------------ the sweep */

const CONFIGURE = ["certify", "configure", "--reviewer", "a person", "--invoke", "cat {brief}", "--approved-by", "rodney"];

function certification(root) {
  return JSON.parse(readFileSync(join(root, ".gdd", "certification.json"), "utf8"));
}

// verifies: B-9378a64d
test("certify configure --sweep-batch-chars is checked on the raw argument like --timeout-ms, a refusal writes nothing, there is no ceiling, and a later configure without it drops the setting", () => {
  const root = workspace();
  for (const bad of ["0", "-5", "1.5", "5.0", "abc", "5e3", "0x10", " 5 ", "+5", "05"]) {
    const rejected = gdd(root, [...CONFIGURE, "--sweep-batch-chars", bad]);
    assert.equal(rejected.ok, false, `expected --sweep-batch-chars ${bad} to be refused`);
    assert.equal(rejected.code, "invalid_value");
    assert.equal(existsSync(join(root, ".gdd/certification.json")), false, "a refusal writes nothing");
  }
  const noValue = gdd(root, [...CONFIGURE, "--sweep-batch-chars"]);
  assert.equal(noValue.ok, false);
  assert.equal(noValue.code, "invalid_value");
  const flagFollowed = gdd(root, ["certify", "configure", "--sweep-batch-chars", ...CONFIGURE.slice(2)]);
  assert.equal(flagFollowed.ok, false);
  assert.equal(flagFollowed.code, "invalid_value");

  const huge = gdd(root, [...CONFIGURE, "--sweep-batch-chars", "9000000000"]);
  assert.equal(huge.ok, true, JSON.stringify(huge));
  assert.equal(certification(root).sweep_batch_chars, 9000000000, "no ceiling");
  assert.ok(huge.changes.includes("~certification.json sweep_batch_chars -> 9000000000"));
  // No ceiling, but the value must stay an exact integer: past 2^53-1 it is
  // not, and past ~1e308 Number() is Infinity, which JSON writes as null.
  const largest = gdd(root, [...CONFIGURE, "--sweep-batch-chars", String(Number.MAX_SAFE_INTEGER)]);
  assert.equal(largest.ok, true, JSON.stringify(largest));
  for (const beyond of [String(Number.MAX_SAFE_INTEGER + 2), "9".repeat(400)]) {
    const unsafe = gdd(root, [...CONFIGURE, "--sweep-batch-chars", beyond]);
    assert.equal(unsafe.ok, false, `expected ${beyond.length}-digit value to be refused`);
    assert.equal(unsafe.code, "invalid_value");
    assert.equal(certification(root).sweep_batch_chars, Number.MAX_SAFE_INTEGER, "a refusal writes nothing");
  }

  const ordinary = gdd(root, [...CONFIGURE, "--sweep-batch-chars", "4000", "--timeout-ms", "5000"]);
  assert.equal(ordinary.ok, true);
  assert.deepEqual([certification(root).sweep_batch_chars, certification(root).timeout_ms], [4000, 5000]);
  // Written whole: omitting it drops it, as omitting --timeout-ms drops timeout_ms.
  assert.equal(gdd(root, CONFIGURE).ok, true);
  assert.equal(certification(root).sweep_batch_chars, undefined);
  assert.equal(certification(root).timeout_ms, undefined);
});

// verifies: B-9378a64d
test("certify brief|run --sweep refuse sweep_batch_unconfigured when no cap is configured and malformed_certification for a hand-edited value, each naming the configure command", () => {
  const root = workspace();
  const goal = startGoal(root);
  const none = gdd(root, ["certify", "brief", "--sweep", "--goal", goal, "--json"]);
  assert.equal(none.ok, false);
  assert.equal(none.code, "sweep_batch_unconfigured");
  assert.match(none.message, /certify configure --reviewer … --invoke … --sweep-batch-chars <n> --approved-by …/);
  // The same with no configuration file at all on certify run: the cap's refusal comes before the reviewer's.
  gdd(root, ["work", "add", "--goal", goal, "--title", "Sweep batch 0"]);
  const runNone = gdd(root, ["certify", "run", "--sweep", "--sweep-batch", "1", "--goal", goal, "--work", "WORK-0001", "--json"]);
  assert.equal(runNone.ok, false);
  assert.equal(runNone.code, "sweep_batch_unconfigured", JSON.stringify(runNone));
  assert.equal(existsSync(join(root, ".gdd", "certification.json")), false);
  assert.equal(gdd(root, CONFIGURE).ok, true);
  gdd(root, ["work", "add", "--goal", goal, "--title", "Sweep batch 1"]);
  const unset = gdd(root, ["certify", "run", "--sweep", "--sweep-batch", "1", "--goal", goal, "--work", "WORK-0001", "--json"]);
  assert.equal(unset.ok, false);
  assert.equal(unset.code, "sweep_batch_unconfigured");
  for (const bad of ["abc", 0, -1, 1.5, "10"]) {
    writeFileSync(join(root, ".gdd", "certification.json"), JSON.stringify({ ...certification(root), sweep_batch_chars: bad }));
    const malformed = gdd(root, ["certify", "brief", "--sweep", "--goal", goal, "--json"]);
    assert.equal(malformed.ok, false, JSON.stringify(malformed));
    assert.equal(malformed.code, "malformed_certification", `for ${JSON.stringify(bad)}`);
    assert.match(malformed.message, /--sweep-batch-chars <n>/);
  }
});

/** A git-backed workspace with `n` groups of two or more behaviors sharing a declaration each. */
function sweepWorkspace(n) {
  const root = workspace();
  git(root, "init", "-q");
  git(root, "config", "user.email", "t@example.invalid");
  git(root, "config", "user.name", "Tester");
  mkdirSync(join(root, "src"), { recursive: true });
  const groups = [];
  for (let i = 0; i < n; i++) {
    const size = 2 + (i % 3);
    const ids = [];
    for (let j = 0; j < size; j++) ids.push(capture(root, `Rule ${i}.${j}: the module ${i} decides thing ${j} in a way this sentence describes at some length.`, `src/m${i}.mjs`));
    const file = [`// governs: ${ids.join(", ")}`, `export function decide${i}() { return ${i}; }`, "// governs: none", `function helper${i}() { return 0; }`, ""].join("\n");
    writeFileSync(join(root, "src", `m${i}.mjs`), file);
    groups.push({ path: `src/m${i}.mjs`, ids: [...ids].sort() });
  }
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  return { root, groups };
}

// verifies: B-52bf3e6e, B-1d2d9ff1
test("certify brief --sweep reports groups, batches and the cap and renders nothing; every group lands in exactly one batch, whole, in path order, and an oversize group is a batch by itself", () => {
  const { root, groups } = sweepWorkspace(7);
  const goal = startGoal(root);
  const cap = 620;
  assert.equal(gdd(root, [...CONFIGURE, "--sweep-batch-chars", String(cap)]).ok, true);
  let plan = gdd(root, ["certify", "brief", "--sweep", "--goal", goal, "--json"]);
  assert.equal(plan.ok, true, JSON.stringify(plan));
  assert.equal(plan.sweep, true);
  assert.equal(plan.groups, 7);
  assert.equal(plan.sweep_batch_chars, cap);
  assert.ok(plan.batches >= 2 && plan.batches <= 7, `expected several batches, got ${plan.batches}`);
  // Renders nothing without --sweep-batch: the plain invocation prints the JSON report, not a brief.
  const plain = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--actor", "tester", "certify", "brief", "--sweep", "--goal", goal]), { encoding: "utf8" });
  assert.equal(JSON.parse(plain.stdout).sweep, true);
  assert.doesNotMatch(plain.stdout, /Consistency sweep brief/);

  gdd(root, ["work", "add", "--goal", goal, "--title", "Sweep batches"]);
  // Creating a work item changes the readable header. Measure the current state before rendering its batches.
  plan = gdd(root, ["certify", "brief", "--sweep", "--goal", goal, "--work", "WORK-0001", "--json"]);
  // A batch names its work item: without --work the batch brief refuses; the plan report above needed none.
  const noWork = gdd(root, ["certify", "brief", "--sweep", "--sweep-batch", "1", "--goal", goal, "--json"]);
  assert.equal(noWork.ok, false);
  assert.equal(noWork.code, "missing_argument");
  assert.equal(noWork.details.flag, "work");

  const seen = [];
  for (let k = 1; k <= plan.batches; k++) {
    const batch = gdd(root, ["certify", "brief", "--sweep", "--sweep-batch", String(k), "--goal", goal, "--work", "WORK-0001", "--json"]);
    assert.equal(batch.ok, true, JSON.stringify(batch));
    assert.equal(batch.batch, k);
    assert.equal(batch.batches, plan.batches);
    // The rendered brief itself comes from the plain invocation (the --json envelope strips render).
    const text = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--actor", "tester", "certify", "brief", "--sweep", "--sweep-batch", String(k), "--goal", goal, "--work", "WORK-0001"]), { encoding: "utf8" }).stdout;
    assert.ok(text.split("\n").includes(`Consistency sweep brief: Ship the rate limiter (${goal}) (work item Sweep batches (WORK-0001) in Ship the rate limiter (${goal})), batch ${k} of ${plan.batches}`), text);
    const headers = [...text.matchAll(/^Group -- (\S+):(\d+) (.+)$/gm)].map((m) => m[1]);
    assert.deepEqual(headers, batch.groups.map((g) => g.path), "the rendered groups are the batch's groups, in order");
    assert.ok(batch.groups.length >= 1, "no empty batch");
    // Whole groups only: every id of every group in the batch appears in its text.
    for (const group of batch.groups) for (const id of group.ids) assert.ok(text.includes(`- ${workspaceReferences(root)(id, goal)}: `), `${id} missing from batch ${k}`);
    // The RENDERED batch, frame included, is within the cap unless it is a single oversize group.
    if (batch.groups.length > 1) assert.ok(text.length <= cap, `batch ${k} of ${batch.groups.length} groups renders ${text.length} chars, over the cap ${cap}`);
    assert.ok(plan.batch_sizes[k - 1] >= text.length, `the reported size ${plan.batch_sizes[k - 1]} understates the rendered ${text.length}`);
    seen.push(...batch.groups.map((g) => g.path));
  }
  assert.deepEqual(seen, groups.map((g) => g.path).sort(), "every group exactly once, in path order");

  const outOfRange = gdd(root, ["certify", "brief", "--sweep", "--sweep-batch", String(plan.batches + 1), "--goal", goal, "--work", "WORK-0001", "--json"]);
  assert.equal(outOfRange.ok, false);
  assert.equal(outOfRange.code, "invalid_value");
  const zero = gdd(root, ["certify", "brief", "--sweep", "--sweep-batch", "0", "--goal", goal, "--work", "WORK-0001", "--json"]);
  assert.equal(zero.code, "invalid_value");

  // A cap smaller than any group: each group is its own batch.
  assert.equal(gdd(root, [...CONFIGURE, "--sweep-batch-chars", "1"]).ok, true);
  const singles = gdd(root, ["certify", "brief", "--sweep", "--goal", goal, "--json"]);
  assert.equal(singles.batches, 7);
});

// verifies: B-52bf3e6e
test("certify run --sweep needs --sweep-batch, and a batch run is keyed goal:work like any certification, with the batch brief as the reviewer's input", () => {
  const { root } = sweepWorkspace(3);
  const goal = startGoal(root);
  assert.equal(gdd(root, [...CONFIGURE, "--sweep-batch-chars", "100000"]).ok, true);
  gdd(root, ["work", "add", "--goal", goal, "--title", "Sweep batch 1"]);
  const noBatch = gdd(root, ["certify", "run", "--sweep", "--goal", goal, "--work", "WORK-0001", "--json"]);
  assert.equal(noBatch.ok, false);
  assert.equal(noBatch.code, "missing_argument");
  assert.equal(noBatch.details.flag, "sweep-batch");
  assert.equal(noBatch.details.batches, 1);
  // A batch is a work item: run --sweep without --work refuses, so no goal:goal receipt is ever written for a batch.
  const noWork = gdd(root, ["certify", "run", "--sweep", "--sweep-batch", "1", "--goal", goal, "--json"]);
  assert.equal(noWork.ok, false);
  assert.equal(noWork.code, "missing_argument");
  assert.equal(noWork.details.flag, "work");
  assert.equal(existsSync(join(root, ".gdd", ".certify-receipts.json")), false);
  const ran = gdd(root, ["certify", "run", "--sweep", "--sweep-batch", "1", "--goal", goal, "--work", "WORK-0001", "--json"]);
  assert.equal(ran.ok, true, JSON.stringify(ran));
  assert.equal(ran.work_id, "WORK-0001");
  assert.match(ran.stdout, /Consistency sweep brief: Ship the rate limiter \(GOAL-2026-09-ship-the-rate-limiter\) \(work item Sweep batch 1 \(WORK-0001\) in Ship the rate limiter \(GOAL-2026-09-ship-the-rate-limiter\)\), batch 1 of 1/);
  assert.match(ran.stdout, /Group -- src\/m0\.mjs:1 function decide0/);
  assert.doesNotMatch(ran.stdout, /Success criteria:/, "a sweep judges the catalog, not the goal's contract");
  const receipts = JSON.parse(readFileSync(join(root, ".gdd", ".certify-receipts.json"), "utf8"));
  assert.ok(receipts[`${goal}:WORK-0001`], Object.keys(receipts).join(","));
  assert.equal(receipts[`${goal}:WORK-0001`].transcript_fingerprint, ran.transcript_fingerprint);
  assert.equal(receipts[`${goal}:WORK-0001`].sweep_batch, 1, "the receipt records which batch it certifies");
  // A batch run writes its reviewer stderr under .gdd/reviews like any other, keyed to the work item.
  assert.equal(ran.stderr, undefined);
  assert.match(ran.stderr_path, new RegExp(`^\\.gdd/reviews/${goal}/WORK-0001-.*\\.stderr\\.log$`));
  assert.equal(ran.stderr_bytes, 0);
  assert.equal(readFileSync(join(root, ran.stderr_path), "utf8"), "");
});

// verifies: B-52bf3e6e, B-1d2d9ff1
test("an untracked, non-ignored splittable file contributes its shared-declaration group to the sweep and its neighbours to the brief; an ignored one does not", () => {
  const { root } = sweepWorkspace(2);
  const goal = startGoal(root);
  assert.equal(gdd(root, [...CONFIGURE, "--sweep-batch-chars", "100000"]).ok, true);
  const before = gdd(root, ["certify", "brief", "--sweep", "--goal", goal, "--json"]);
  assert.equal(before.groups, 2);
  // A new file, not yet `git add`ed, whose one declaration governs a behavior this goal wrote and one it did not.
  const mine = gdd(root, ["behavior", "capture", "--goal", goal, "--statement", "The limiter names the client in every rejection.", "--applies-to", "src/untracked.mjs"]).behavior_id;
  const other = capture(root, "The limiter logs every rejection with the client id.", "src/untracked.mjs");
  writeFileSync(join(root, "src", "untracked.mjs"), [`// governs: ${mine}, ${other}`, "export function log(client) { return client; }", ""].join("\n"));
  // An ignored file with a group of its own stays out.
  writeFileSync(join(root, ".gitignore"), "src/ignored.mjs\n");
  writeFileSync(join(root, "src", "ignored.mjs"), [`// governs: ${mine}, ${other}`, "export function ignored() { return 0; }", ""].join("\n"));
  const after = gdd(root, ["certify", "brief", "--sweep", "--goal", goal, "--json"]);
  assert.equal(after.groups, 3, JSON.stringify(after));
  const wrote = section(briefText(root, goal), "Behaviors this goal wrote, and their neighbours:");
  assert.ok(wrote.includes(`shares src/untracked.mjs:1 function log with The limiter logs every rejection with the client id. (${other})`), wrote);
  assert.doesNotMatch(wrote, /ignored\.mjs/);
});

// verifies: B-52bf3e6e
test("one work item certifies exactly one sweep batch: a run naming a work item bound to another batch refuses work_already_batched, by receipt and by recorded evidence", () => {
  const { root } = sweepWorkspace(4);
  const goal = startGoal(root);
  // A cap that splits the four groups into several batches.
  assert.equal(gdd(root, [...CONFIGURE, "--sweep-batch-chars", "100000"]).ok, true);
  const whole = gdd(root, ["certify", "brief", "--sweep", "--goal", goal, "--json"]);
  // Half the groups' own text over the frame: the frame (which carries the
  // operating envelope) is in every batch, so it is not halved.
  const cap = whole.frame_chars + Math.ceil((whole.batch_sizes[0] - whole.frame_chars) / 2);
  // The reviewer answers a verdict, so the evidence recorded below matches its transcript.
  assert.equal(gdd(root, [...CONFIGURE.slice(0, 5), "cat {brief}; echo 'VERDICT: PASS'", ...CONFIGURE.slice(6), "--sweep-batch-chars", String(cap)]).ok, true);
  const plan = gdd(root, ["certify", "brief", "--sweep", "--goal", goal, "--json"]);
  assert.ok(plan.batches >= 2, JSON.stringify(plan));
  gdd(root, ["work", "add", "--goal", goal, "--title", "Sweep batch 1"]);
  gdd(root, ["work", "add", "--goal", goal, "--title", "Sweep batch 2"]);
  const first = gdd(root, ["certify", "run", "--sweep", "--sweep-batch", "1", "--goal", goal, "--work", "WORK-0001", "--json"]);
  assert.equal(first.ok, true, JSON.stringify(first));
  // Same work item, different batch: refused by the live receipt.
  const reused = gdd(root, ["certify", "run", "--sweep", "--sweep-batch", "2", "--goal", goal, "--work", "WORK-0001", "--json"]);
  assert.equal(reused.ok, false);
  assert.equal(reused.code, "work_already_batched");
  assert.deepEqual([reused.details.bound_batch, reused.details.requested_batch], [1, 2]);
  const receipts = () => JSON.parse(readFileSync(join(root, ".gdd", ".certify-receipts.json"), "utf8"));
  assert.equal(receipts()[`${goal}:WORK-0001`].transcript_fingerprint, first.transcript_fingerprint, "the first batch's receipt was not overwritten");
  // Re-running the SAME batch on the same work item is allowed (a retry), and another work item takes batch 2.
  assert.equal(gdd(root, ["certify", "run", "--sweep", "--sweep-batch", "1", "--goal", goal, "--work", "WORK-0001", "--json"]).ok, true);
  const second = gdd(root, ["certify", "run", "--sweep", "--sweep-batch", "2", "--goal", goal, "--work", "WORK-0002", "--json"]);
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(receipts()[`${goal}:WORK-0002`].sweep_batch, 2);
  // Recording the certification evidence carries the binding onto the evidence, so it outlives the receipt.
  // A verdict moves its subject to verified, which a `ready` work item cannot take: the batch's work item is started and done first, as a real sweep batch would be.
  gdd(root, ["work", "start", "--goal", goal, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goal, "--node", "WORK-0001"]);
  const recorded = gdd(root, ["evidence", "record", "--goal", goal, "--subject", "WORK-0001", "--kind", "certification", "--verdict", "pass", "--basis", "verified",
    "--producer", "tester", "--certifier", "a person", "--transcript-fingerprint", receipts()[`${goal}:WORK-0001`].transcript_fingerprint,
    "--repro-command", "node .gdd-controller/gdd.mjs certify run --sweep --sweep-batch 1", "--summary", "batch 1 judged: no conflicts found"]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  const graph = JSON.parse(readFileSync(join(root, ".gdd", "goals", goal, "graph.json"), "utf8"));
  const node = graph.nodes.find((n) => n.type === "evidence" && n.attributes?.subject_id === "WORK-0001");
  assert.equal(node.attributes.sweep_batch, 1);
  // With the receipt consumed, the evidence still binds the work item to batch 1.
  const afterEvidence = gdd(root, ["certify", "run", "--sweep", "--sweep-batch", "2", "--goal", goal, "--work", "WORK-0001", "--json"]);
  assert.equal(afterEvidence.ok, false);
  assert.equal(afterEvidence.code, "work_already_batched");
});

// verifies: B-34b30cc0, B-52bf3e6e
test("over this repository's own groups (a local clone), every group lands in exactly one batch, whole, in path order, and every multi-group batch renders within the cap", () => {
  const repo = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, "");
  // Clones this process-source repository and drives one of its own goals;
  // an adopter checkout that installed the distribution has neither, so the
  // case does not apply there.
  if (repoKind(repo).kind !== "process_source") return;
  const root = fixtureDir("gdd-sweep-clone-");
  // A reviewer may read the source object store without permission to hard-link it.
  const cloned = spawnSync("git", ["clone", "-c", "core.longpaths=true", "-q", "--local", "--no-hardlinks", repo, join(root, "repo")], { encoding: "utf8" });
  assert.equal(cloned.status, 0, cloned.stderr);
  const ws = join(root, "repo");
  const goal = "GOAL-2026-09-behaviors-in-conflict-are-recorded-on";
  gdd(ws, ["work", "add", "--goal", goal, "--title", "Sweep batches (clone)"]);
  const work = gdd(ws, ["status", "--goal", goal, "--full"]).work?.at(-1)?.id || "WORK-0008";
  const whole = gdd(ws, [...CONFIGURE, "--sweep-batch-chars", String(Number.MAX_SAFE_INTEGER)]);
  assert.equal(whole.ok, true, JSON.stringify(whole));
  const all = gdd(ws, ["certify", "brief", "--sweep", "--goal", goal, "--json"]);
  assert.equal(all.ok, true, JSON.stringify(all));
  assert.ok(all.groups > 10, `this repository has many shared-declaration groups, got ${all.groups}`);
  assert.equal(all.batches, 1);
  // Cap at roughly a third of the whole: several batches, none split.
  const cap = Math.ceil(all.batch_sizes[0] / 3);
  assert.equal(gdd(ws, [...CONFIGURE, "--sweep-batch-chars", String(cap)]).ok, true);
  // The plan is measured with the work item the batches will name, as the fixture case above does:
  // a plan made without one budgets the widest work label, which can place a group at a cap boundary differently.
  const plan = gdd(ws, ["certify", "brief", "--sweep", "--goal", goal, "--work", work, "--json"]);
  assert.equal(plan.groups, all.groups);
  assert.ok(plan.batches >= 3, `expected at least three batches, got ${plan.batches}`);
  const ref = workspaceReferences(ws);
  const seen = [];
  for (let k = 1; k <= plan.batches; k++) {
    const batch = gdd(ws, ["certify", "brief", "--sweep", "--sweep-batch", String(k), "--goal", goal, "--work", work, "--json"]);
    assert.equal(batch.ok, true, JSON.stringify(batch));
    const rendered = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", ws, "--actor", "tester", "certify", "brief", "--sweep", "--sweep-batch", String(k), "--goal", goal, "--work", work]), { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
    assert.equal(rendered.error, undefined, `batch ${k}: ${rendered.error?.message}`);
    assert.equal(rendered.status, 0, `batch ${k}: ${rendered.stderr}`);
    const text = rendered.stdout;
    const headers = [...text.matchAll(/^Group -- (\S+):(\d+) (.+)$/gm)].map((m) => `${m[1]}:${m[2]}`);
    assert.deepEqual(headers, batch.groups.map((g) => `${g.path}:${g.line}`));
    if (batch.groups.length > 1) assert.ok(text.length <= cap, `batch ${k} renders ${text.length} > cap ${cap}`);
    assert.ok(plan.batch_sizes[k - 1] >= text.length, `batch ${k}: reported ${plan.batch_sizes[k - 1]} understates the rendered ${text.length} (a batch of ${batch.groups.length} groups)`);
    for (const g of batch.groups) for (const id of g.ids) assert.ok(text.includes(`- ${ref(id, goal)}: `), `${id} missing from batch ${k}`);
    seen.push(...batch.groups.map((g) => `${g.path}:${g.line}`));
  }
  assert.equal(seen.length, plan.groups, "every group exactly once");
  assert.equal(new Set(seen).size, seen.length, "no group twice");
  assert.deepEqual(seen, [...seen].sort((a, b) => {
    const [pa, la] = a.split(":"); const [pb, lb] = b.split(":");
    return pa.localeCompare(pb) || Number(la) - Number(lb);
  }), "path, then line order");
});

// verifies: B-b53a0244
test("a defect-carrying counterpart stays out of the question: in_conflict_with does not add it while its defect is open, and adds it once the defect is resolved", () => {
  const root = committedWorkspace();
  const recorder = startGoal(root, "recorder");
  const a = capture(root, "The limiter rejects the second request in a burst.", "src/limiter.ts");
  const b = capture(root, "The limiter admits three requests before rejecting.", "src/elsewhere.ts");
  assert.equal(gdd(root, ["behavior", "report-conflict", "--behavior", a, "--with", b, "--kind", "contradiction", "--report", REPORT, "--goal", recorder]).ok, true);
  // A defect on the counterpart, filed without resolving the pair: the pair stays open, but b is a description now, not a requirement.
  assert.equal(gdd(root, ["behavior", "report-defect", "--behavior", b, "--report", "the code admits only two requests before rejecting"]).ok, true);
  assert.equal(gdd(root, ["bugs"]).conflicts.length, 1, "the pair is still open");
  const closer = gdd(root, ["goal", "start", "--title", "Ship the rate limiter", "--slug", "closer", "--outcome", "Abusive traffic is rejected",
    "--success", "abusive clients receive 429 within three requests", "--legacy-source", "legacy/closer", "--approved-by", "Test Approver"], { now: "2026-09-05T09:00:00Z" });
  gdd(root, ["evidence", "record", "--goal", closer.goal_id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "observed"]);
  const refused = gdd(root, ["goal", "close", "--goal", closer.goal_id, "--changed", "src/limiter.ts"]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  assert.deepEqual(refused.details.unaddressed.map((row) => row.behavior_id), [a], "the defect-carrying counterpart is excluded from the question");
  // Resolving the defect (leaving the pair open) brings the counterpart back in.
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", b, "--statement", "The limiter admits two requests before rejecting.", "--resolves-defect"]).ok, true);
  const again = gdd(root, ["goal", "close", "--goal", closer.goal_id, "--changed", "src/limiter.ts"]);
  const rows = new Map(again.details.unaddressed.map((row) => [row.behavior_id, row]));
  assert.equal(rows.get(b)?.added_by, "in_conflict_with", JSON.stringify(again.details.unaddressed));
});

// verifies: B-b53a0244
test("a successful close records the behaviors an addition put into the question on the goal.satisfied event, labelled added_by", () => {
  const root = committedWorkspace();
  const recorder = startGoal(root, "recorder");
  const a = capture(root, "The limiter rejects the second request in a burst.", "src/limiter.ts");
  const b = capture(root, "The limiter admits three requests before rejecting.", "src/elsewhere.ts");
  assert.equal(gdd(root, ["behavior", "report-conflict", "--behavior", a, "--with", b, "--kind", "contradiction", "--report", REPORT, "--goal", recorder]).ok, true);
  const closer = gdd(root, ["goal", "start", "--title", "Ship the rate limiter", "--slug", "closer", "--outcome", "Abusive traffic is rejected",
    "--success", "abusive clients receive 429 within three requests", "--legacy-source", "legacy/limiter", "--approved-by", "Test Approver"], { now: "2026-09-05T09:00:00Z" });
  gdd(root, ["evidence", "record", "--goal", closer.goal_id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "observed"]);
  // A capture under the closing goal supplies the delta; both A and B are waived.
  gdd(root, ["behavior", "capture", "--goal", closer.goal_id, "--statement", "The limiter names the client in every rejection.", "--applies-to", "src/limiter.ts"]);
  const closed = gdd(root, ["goal", "close", "--goal", closer.goal_id, "--changed", "src/limiter.ts",
    "--unaffected", `${a}|the change touches logging only, not the burst rule`,
    "--unaffected", `${b}|the change touches logging only, not the admission rule`]);
  assert.equal(closed.ok, true, JSON.stringify(closed.details ?? closed));
  assert.deepEqual(closed.event.payload.additions, [{ behavior_id: b, added_by: "in_conflict_with" }]);
  assert.deepEqual(closed.event.payload.unaffected.map((w) => w.behavior_id).sort(), [a, b].sort());
});

/* ------------------------------------------------- both records or neither */

// verifies: B-b245d03c
test("writeBothOrNeither: when the second write fails the first is restored and the refusal names both files", () => {
  const written = [];
  const restored = [];
  let error;
  try {
    writeBothOrNeither({
      first: { id: "B-aaaaaaaa" },
      second: { id: "B-bbbbbbbb" },
      write: (record) => { if (record.id === "B-bbbbbbbb") throw new Error("disk full"); written.push(record.id); },
      restore: (record) => restored.push(record.id),
      paths: [".gdd/behaviors/B-aaaaaaaa.json", ".gdd/behaviors/B-bbbbbbbb.json"],
    });
  } catch (e) { error = e; }
  assert.ok(error, "expected a refusal");
  assert.equal(error.code, "conflict_write_incomplete");
  assert.deepEqual(error.details.files, [".gdd/behaviors/B-aaaaaaaa.json", ".gdd/behaviors/B-bbbbbbbb.json"]);
  assert.deepEqual(error.details.written, []);
  assert.match(error.message, /B-bbbbbbbb\.json could not be written \(disk full\)/);
  assert.match(error.message, /B-aaaaaaaa\.json was restored/);
  assert.deepEqual(written, ["B-aaaaaaaa"]);
  assert.deepEqual(restored, ["B-aaaaaaaa"]);
});

// verifies: B-b245d03c
test("writeBothOrNeither: when the restore also fails the refusal says what is left on disk", () => {
  let error;
  try {
    writeBothOrNeither({
      first: { id: "B-aaaaaaaa" },
      second: { id: "B-bbbbbbbb" },
      write: (record) => { if (record.id === "B-bbbbbbbb") throw new Error("disk full"); },
      restore: () => { throw new Error("read-only"); },
      paths: ["a.json", "b.json"],
    });
  } catch (e) { error = e; }
  assert.equal(error.code, "conflict_write_incomplete");
  assert.deepEqual(error.details.written, ["a.json"]);
  assert.equal(error.details.restore_failed, "a.json");
  assert.match(error.message, /a\.json now carries the conflict entry alone/);
});

// verifies: B-b245d03c
test("writeBothOrNeither: both writes succeeding writes both and restores nothing", () => {
  const written = [];
  const restored = [];
  writeBothOrNeither({ first: { id: "a" }, second: { id: "b" }, write: (r) => written.push(r.id), restore: (r) => restored.push(r.id), paths: ["a", "b"] });
  assert.deepEqual(written, ["a", "b"]);
  assert.deepEqual(restored, []);
});

/* --------------------------------------------------------- record helpers */

// verifies: B-b245d03c
test("withConflict / openConflictWith / withConflictResolved move an entry from conflicts to resolved_conflicts on one record", () => {
  const fields = { kind: "duplicate", report: REPORT, reported_by: "tester", at: "2026-09-13T12:00:00Z", goal_id: "GOAL-2026-09-x" };
  const a = withConflict({ id: "B-aaaaaaaa", updated_at: "old" }, "B-bbbbbbbb", fields, "2026-09-13T12:00:00Z");
  assert.deepEqual(openConflictWith(a, "B-bbbbbbbb"), { with: "B-bbbbbbbb", ...fields });
  assert.equal(openConflictWith(a, "B-cccccccc"), null);
  const resolved = withConflictResolved(a, "B-bbbbbbbb", { resolution: "retired", goalId: "GOAL-2026-09-y", now: "2026-09-14T00:00:00Z" });
  assert.equal(resolved.conflicts, undefined, "an emptied conflicts array is deleted, not left as []");
  assert.deepEqual(resolved.resolved_conflicts, [{ with: "B-bbbbbbbb", ...fields, resolution: "retired", resolved_by_goal: "GOAL-2026-09-y", resolved_at: "2026-09-14T00:00:00Z" }]);
  assert.equal(resolved.updated_at, "2026-09-14T00:00:00Z");
  assert.equal(withConflictResolved(a, "B-cccccccc", { resolution: "amended", goalId: "GOAL-2026-09-y", now: "x" }), null);
  // A record with two open conflicts keeps the other one.
  const two = withConflict(a, "B-cccccccc", { ...fields, kind: "contradiction" }, "2026-09-13T13:00:00Z");
  const oneLeft = withConflictResolved(two, "B-bbbbbbbb", { resolution: "amended", goalId: "GOAL-2026-09-y", now: "x" });
  assert.deepEqual(oneLeft.conflicts.map((e) => e.with), ["B-cccccccc"]);
});

// verifies: B-b245d03c
test("openConflictPairs lists each open pair once, newest first", () => {
  const f = (at) => ({ kind: "duplicate", report: REPORT, reported_by: "tester", at, goal_id: "GOAL-2026-09-x" });
  const records = [
    { id: "B-aaaaaaaa", conflicts: [{ with: "B-bbbbbbbb", ...f("2026-09-13T12:00:00Z") }, { with: "B-cccccccc", ...f("2026-09-13T15:00:00Z") }] },
    { id: "B-bbbbbbbb", conflicts: [{ with: "B-aaaaaaaa", ...f("2026-09-13T12:00:00Z") }] },
    { id: "B-cccccccc", conflicts: [{ with: "B-aaaaaaaa", ...f("2026-09-13T15:00:00Z") }] },
    { id: "B-dddddddd" },
  ];
  const rows = openConflictPairs(records);
  assert.deepEqual(rows.map((r) => r.behaviors), [["B-aaaaaaaa", "B-cccccccc"], ["B-aaaaaaaa", "B-bbbbbbbb"]]);
  assert.equal(rows[0].at, "2026-09-13T15:00:00Z");
});

// verifies: B-0a21398b
test("openConflictPairs orders by the instant a timestamp names, not by its text: a later offset time sorts as later even when its digits are smaller", () => {
  const f = (at) => ({ kind: "duplicate", report: REPORT, reported_by: "tester", at, goal_id: "GOAL-2026-09-x" });
  // 10:00+02:00 is 08:00Z -- earlier than 09:00Z, though its text sorts later.
  const records = [
    { id: "B-aaaaaaaa", conflicts: [{ with: "B-bbbbbbbb", ...f("2026-09-14T10:00:00+02:00") }, { with: "B-cccccccc", ...f("2026-09-14T09:00:00Z") }] },
    { id: "B-bbbbbbbb", conflicts: [{ with: "B-aaaaaaaa", ...f("2026-09-14T10:00:00+02:00") }] },
    { id: "B-cccccccc", conflicts: [{ with: "B-aaaaaaaa", ...f("2026-09-14T09:00:00Z") }] },
    // A calendar-impossible timestamp orders as the oldest rather than being normalized.
    { id: "B-dddddddd", conflicts: [{ with: "B-aaaaaaaa", ...f("2026-02-30T00:00:00Z") }] },
  ];
  const rows = openConflictPairs(records);
  assert.deepEqual(rows.map((r) => r.behaviors[1]), ["B-cccccccc", "B-bbbbbbbb", "B-dddddddd"]);
});

// verifies: B-52bf3e6e, B-1d2d9ff1
test("sweep measurements count the final text once when work labels contain another identity", () => {
  const { root, groups } = sweepWorkspace(4);
  const goal = startGoal(root);
  gdd(root, ["work", "add", "--goal", goal, "--title", "Sweep SC-0001"]);
  const amended = gdd(root, ["behavior", "amend", "--behavior", groups[0].ids[0], "--statement", "This rule protects SC-0001 while the sweep retains every member."]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  const cap = 3600;
  assert.equal(gdd(root, [...CONFIGURE, "--sweep-batch-chars", String(cap)]).ok, true);
  const plan = gdd(root, ["certify", "brief", "--sweep", "--goal", goal, "--work", "WORK-0001", "--json"]);
  const seen = [];
  const ref = workspaceReferences(root);
  for (let k = 1; k <= plan.batches; k++) {
    const args = ["certify", "brief", "--sweep", "--sweep-batch", String(k), "--goal", goal, "--work", "WORK-0001"];
    const batch = gdd(root, [...args, "--json"]);
    const text = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, ...args]), { encoding: "utf8" }).stdout;
    assert.equal(text.split("\n")[0], `Consistency sweep brief: Ship the rate limiter (${goal}) (work item Sweep SC-0001 (WORK-0001) in Ship the rate limiter (${goal})), batch ${k} of ${plan.batches}`);
    assert.ok(text.length <= plan.batch_sizes[k - 1]);
    if (batch.groups.length > 1) assert.ok(text.length <= cap);
    for (const group of batch.groups) {
      for (const id of group.ids) assert.ok(text.includes(`- ${ref(id, goal)}: `));
      seen.push(group.path);
    }
  }
  assert.deepEqual(seen, groups.map(group => group.path));
});

// verifies: B-52bf3e6e, B-aaab58b8, B-1d2d9ff1
test("implicit sweep planning selects actual widest rendered work and preserves exact source groups", () => {
  const { root, groups } = sweepWorkspace(4);
  const goal = startGoal(root);
  assert.equal(gdd(root, ["envelope", "set", ...["os-macos", "os-linux", "os-windows-wsl", "node", "path-absolute", "tmpdir", "paths-clean", "tool-output-utf8", "file-size", "refusal-json", "message-free-text"].flatMap(id => ["--remove", `ENV-${id}`]), "--entry", "ENV-fixture|output|Fixture scope.", "--approved-by", "Fixture human"]).ok, true);
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", "A"]).ok, true);
  assert.equal(gdd(root, [...CONFIGURE, "--sweep-batch-chars", "100000"]).ok, true);
  const short = gdd(root, ["certify", "brief", "--sweep", "--goal", goal, "--work", "WORK-0001", "--json"]);
  const implicitShort = gdd(root, ["certify", "brief", "--sweep", "--goal", goal, "--json"]);
  assert.equal(implicitShort.frame_chars, short.frame_chars, "a missing fallback label cannot displace a real short title");
  const title = "A much longer title containing SC-0001 literally";
  assert.equal(gdd(root, ["work", "add", "--goal", goal, "--title", title]).ok, true);
  // Independent fixture strings, not production reference/render helpers.
  const owner = `Ship the rate limiter (${goal})`;
  const head = spawnSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
  const frame = `Consistency sweep brief: ${owner} (work item ${title} (WORK-0002) in ${owner}), batch 4 of 4\n\nOperating envelope (source: repository; goal delta: none):\n- [output] Fixture scope. (ENV-fixture) — Fixture scope. (repo)\n\nGates at HEAD:\ncommit: ${head}\nNOT RUN: nested gate/test brief (GDD_GATES_RUNNING or NODE_TEST_CONTEXT is set); no gates executed.\ntests: (unavailable: gates not run)\n\n\nGroups in this batch (4 of 4; a group is every behavior one declaration's governs names):\n\nWhat to hunt:\n- two behaviors in one group that contradict each other: the same declaration cannot decide both\n- two behaviors in one group that say the same thing: a duplicate to retire in favour of the other, moving its anchors\n- a behavior whose statement does not describe what the shared declaration decides at all: a misplaced anchor, not a conflict\nRecord each contradiction or duplicate with \`gdd behavior report-conflict --behavior A --with B --kind contradiction|duplicate --report "…" --goal ${goal}\`; the goal stays open until each is resolved.\n`;
  const expected = groups.map((group, i) => {
    const records = group.ids.map(id => JSON.parse(readFileSync(join(root, ".gdd/behaviors", `${id}.json`))));
    const statements = Array.from({ length: 2 + i % 3 }, (_, j) => `Rule ${i}.${j}: the module ${i} decides thing ${j} in a way this sentence describes at some length.`);
    assert.deepEqual(records.map(r => r.statement).sort(), statements.sort());
    return { ...group, line: 1, name: `function decide${i}`, text: `Group -- src/m${i}.mjs:1 function decide${i}\n${records.map(r => `- ${r.statement} (${r.id}): ${r.statement}`).join("\n")}\n\n` };
  });
  const cap = frame.length + expected[0].text.length + expected[1].text.length;
  assert.equal(gdd(root, [...CONFIGURE, "--sweep-batch-chars", String(cap)]).ok, true);
  const plan = gdd(root, ["certify", "brief", "--sweep", "--goal", goal, "--json"]);
  assert.equal(plan.frame_chars, frame.length);
  assert.equal(plan.sweep_batch_chars, cap);
  assert.equal(plan.groups, 4);
  assert.deepEqual(plan.batch_sizes, [cap, frame.length + expected[2].text.length, frame.length + expected[3].text.length]);
  assert.equal(plan.batches, 3);
  const seen = [];
  for (let k = 1; k <= 3; k++) {
    const args = ["certify", "brief", "--sweep", "--sweep-batch", String(k), "--goal", goal, "--work", "WORK-0002"];
    const batch = gdd(root, [...args, "--json"]);
    const run = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, ...args]), { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    const members = k === 1 ? expected.slice(0, 2) : [expected[k]];
    assert.deepEqual(batch.groups, members.map(({ text, ...group }) => group));
    const expectedText = frame.replace("batch 4 of 4", `batch ${k} of 3`).replace("(4 of 4;", `(${members.length} of 4;`).replace("What to hunt:\n", members.map(g => g.text).join("") + "What to hunt:\n");
    assert.equal(run.stdout, expectedText);
    assert.equal(batch.goal_id, goal);
    assert.equal(batch.work_id, "WORK-0002");
    assert.equal(plan.batch_sizes[k - 1], run.stdout.length);
    if (members.length > 1) assert.ok(run.stdout.length <= cap);
    seen.push(...batch.groups);
  }
  assert.deepEqual(seen, expected.map(({ text, ...group }) => group));
  // A third group misses the widest frame's cap by one character. A shorter
  // work title must not admit it and change the planned batch membership.
  const boundaryCap = frame.length + expected.slice(0, 3).reduce((sum, group) => sum + group.text.length, 0) - 1;
  assert.equal(gdd(root, [...CONFIGURE, "--sweep-batch-chars", String(boundaryCap)]).ok, true);
  const boundaryPlan = gdd(root, ["certify", "brief", "--sweep", "--goal", goal, "--json"]);
  for (const work of ["WORK-0002", "WORK-0001"]) {
    const args = ["certify", "brief", "--sweep", "--sweep-batch", "1", "--goal", goal, "--work", work];
    const batch = gdd(root, [...args, "--json"]);
    assert.deepEqual(batch.groups, expected.slice(0, 2).map(({ text, ...group }) => group));
    const run = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, ...args]), { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.ok(run.stdout.length <= boundaryPlan.batch_sizes[0]);
  }
  assert.equal(gdd(root, [...CONFIGURE, "--sweep-batch-chars", "1"]).ok, true);
  assert.equal(gdd(root, ["certify", "brief", "--sweep", "--goal", goal, "--json"]).batches, 4, "existing single oversize permission remains");
});
