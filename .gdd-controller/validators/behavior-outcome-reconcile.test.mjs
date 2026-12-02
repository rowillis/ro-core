// Process designer: Rodney Willis
// Verifies B-2d94f13b: git merge conflict reconciliation for behavior and outcome JSON records.
import "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURE_NONE, captureBehavior, gdd, startGoal, workspace } from "./gdd-fixture.mjs";
import { tryMergeBehaviorAdditive } from "../lib/reconcile-records.mjs";

const NOW = "2026-08-20T12:00:00Z";
const SEED_TIME = "2026-08-10T09:00:00Z";

function git(root, args, { allowFail = false } = {}) {
  try {
    return execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  } catch (error) {
    if (allowFail) return error;
    throw error;
  }
}

function seedAreaAndOutcome(root, goalId, statement = "Operators can inspect and reconcile conflicted catalog records") {
  const area = gdd(root, ["area", "propose", "--name", "Catalog Recovery"], { now: SEED_TIME });
  assert.equal(area.ok, true, JSON.stringify(area));
  const areaConfirm = gdd(root, ["area", "confirm", "--area", area.area_id, "--approved-by", "Rodney Willis"], { now: SEED_TIME });
  assert.equal(areaConfirm.ok, true, JSON.stringify(areaConfirm));
  const proposed = gdd(root, [
    "outcome", "propose",
    "--goal", goalId,
    "--area", area.area_id,
    "--statement", statement,
  ], { now: SEED_TIME });
  assert.equal(proposed.ok, true, JSON.stringify(proposed));
  return { areaId: area.area_id, outcomeId: proposed.outcome_id };
}

function seedSupportingBehavior(root, outcomeId, statement = "Every catalog entry preserves canonical schema structure across updates", extra = []) {
  const res = captureBehavior(root, statement, ["--supports", outcomeId, ...extra], SEED_TIME);
  assert.equal(res.ok, true, JSON.stringify(res));
  return res.behavior_id;
}

function behaviorPath(root, id) {
  return join(root, ".gdd/behaviors", `${id}.json`);
}

function outcomePath(root, id) {
  return join(root, ".gdd/outcomes", `${id}.json`);
}

function prettyJson(record) {
  return `${JSON.stringify(record, null, 2)}\n`;
}

function conflictWhole(ours, theirs, { oursLabel = "HEAD", theirsLabel = "feature/merge", base = null, eol = "\n" } = {}) {
  const oursText = typeof ours === "string" ? ours : prettyJson(ours);
  const theirsText = typeof theirs === "string" ? theirs : prettyJson(theirs);
  const baseBlock = base === null ? [] : [`||||||| base`, ...(typeof base === "string" ? base : prettyJson(base)).trimEnd().split("\n")];
  return [
    `<<<<<<< ${oursLabel}`,
    ...oursText.trimEnd().split("\n"),
    ...baseBlock,
    "=======",
    ...theirsText.trimEnd().split("\n"),
    `>>>>>>> ${theirsLabel}`,
    "",
  ].join(eol);
}

// verifies: B-2d94f13b
test("behavior reconcile refuses unconflicted valid records, corrupt JSON, and missing ids without writing", () => {
  const root = workspace(NOW);
  const started = startGoal(root);
  const { outcomeId } = seedAreaAndOutcome(root, started.goal_id);
  const behaviorId = seedSupportingBehavior(root, outcomeId);

  const validRaw = readFileSync(behaviorPath(root, behaviorId), "utf8");
  const notNeeded = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId], { now: NOW });
  assert.equal(notNeeded.ok, false);
  assert.equal(notNeeded.code, "behavior_reconcile_not_needed");
  assert.equal(readFileSync(behaviorPath(root, behaviorId), "utf8"), validRaw);

  const dryNotNeeded = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId, "--dry-run"], { now: NOW });
  assert.equal(dryNotNeeded.ok, false);
  assert.equal(dryNotNeeded.code, "behavior_reconcile_not_needed");

  const missing = gdd(root, ["behavior", "reconcile", "--behavior", "B-00000000"], { now: NOW });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "no_such_behavior");

  const corrupt = "{ not valid json\n";
  writeFileSync(behaviorPath(root, behaviorId), corrupt);
  const unreadable = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId], { now: NOW });
  assert.equal(unreadable.ok, false);
  assert.equal(unreadable.code, "unreadable_state");
  assert.equal(readFileSync(behaviorPath(root, behaviorId), "utf8"), corrupt);
});

// verifies: B-2d94f13b
test("outcome reconcile refuses unconflicted valid records, corrupt JSON, and missing ids without writing", () => {
  const root = workspace(NOW);
  const started = startGoal(root);
  const { outcomeId } = seedAreaAndOutcome(root, started.goal_id);

  const validRaw = readFileSync(outcomePath(root, outcomeId), "utf8");
  const notNeeded = gdd(root, ["outcome", "reconcile", "--outcome", outcomeId], { now: NOW });
  assert.equal(notNeeded.ok, false);
  assert.equal(notNeeded.code, "outcome_reconcile_not_needed");
  assert.equal(readFileSync(outcomePath(root, outcomeId), "utf8"), validRaw);

  const missing = gdd(root, ["outcome", "reconcile", "--outcome", "O-00000000"], { now: NOW });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "no_such_outcome");

  const corrupt = "{ broken outcome json\n";
  writeFileSync(outcomePath(root, outcomeId), corrupt);
  const unreadable = gdd(root, ["outcome", "reconcile", "--outcome", outcomeId], { now: NOW });
  assert.equal(unreadable.ok, false);
  assert.equal(unreadable.code, "unreadable_state");
  assert.equal(readFileSync(outcomePath(root, outcomeId), "utf8"), corrupt);
});

// verifies: B-2d94f13b
test("reconcile commands refuse malformed, nested, incomplete, out-of-order, mismatched-label markers and invalid JSON sides with state_file_conflicted", () => {
  const root = workspace(NOW);
  const started = startGoal(root);
  const { outcomeId } = seedAreaAndOutcome(root, started.goal_id);
  const behaviorId = seedSupportingBehavior(root, outcomeId);

  const bRecord = JSON.parse(readFileSync(behaviorPath(root, behaviorId), "utf8"));
  const oRecord = JSON.parse(readFileSync(outcomePath(root, outcomeId), "utf8"));
  const bValid = prettyJson(bRecord);
  const oValid = prettyJson(oRecord);

  const malformedCases = [
    ["nested <<<<<<<", `<<<<<<< HEAD\n${bValid}<<<<<<< inner\n=======\n${bValid}>>>>>>> branch\n`],
    ["unclosed at EOF", `<<<<<<< HEAD\n${bValid}=======\n${bValid}`],
    ["orphan =======", `${bValid}=======\n${bValid}>>>>>>> branch\n`],
    ["orphan >>>>>>>", `${bValid}>>>>>>> branch\n`],
    ["||||||| after =======", `<<<<<<< HEAD\n${bValid}=======\n||||||| base\n${bValid}>>>>>>> branch\n`],
    ["trailing text on =======", `<<<<<<< HEAD\n${bValid}======= unexpected\n${bValid}>>>>>>> branch\n`],
    ["truncated 6-angle marker", `<<<<<< HEAD\n${bValid}=======\n${bValid}>>>>>>> branch\n`],
    ["8-angle marker", `<<<<<<<< HEAD\n${bValid}=======\n${bValid}>>>>>>>> branch\n`],
    [
      "mismatched hunk labels",
      [
        "{",
        "<<<<<<< branch-a",
        '  "schema_version": "1.0",',
        "=======",
        '  "schema_version": "1.0",',
        ">>>>>>> branch-b",
        `  "id": "${behaviorId}",`,
        "<<<<<<< branch-c",
        '  "statement": "Version A",',
        "=======",
        '  "statement": "Version B",',
        ">>>>>>> branch-d",
        "}",
      ].join("\n"),
    ],
    ["invalid JSON on ours", conflictWhole("{ broken", bRecord)],
    ["invalid JSON on theirs", conflictWhole(bRecord, "{ broken")],
  ];

  for (const [label, raw] of malformedCases) {
    writeFileSync(behaviorPath(root, behaviorId), raw);
    const bRes = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId, "--select-from", "ours", "--approved-by", "Rodney Willis"], { now: NOW });
    assert.equal(bRes.ok, false, `behavior ${label}: ${JSON.stringify(bRes)}`);
    assert.equal(bRes.code, "state_file_conflicted", `behavior ${label}: ${JSON.stringify(bRes)}`);
    assert.equal(readFileSync(behaviorPath(root, behaviorId), "utf8"), raw, `behavior ${label} must not write`);
  }

  writeFileSync(outcomePath(root, outcomeId), conflictWhole(oRecord, "{ broken"));
  const oRes = gdd(root, ["outcome", "reconcile", "--outcome", outcomeId, "--select-from", "ours", "--approved-by", "Rodney Willis"], { now: NOW });
  assert.equal(oRes.ok, false);
  assert.equal(oRes.code, "state_file_conflicted");

  // Also ensure unconflicted valid JSON test leaves clean state.
  writeFileSync(outcomePath(root, outcomeId), oValid);
});

// verifies: B-2d94f13b
test("reconcile validates both parsed snapshots against schemas and verifies target record id", () => {
  const root = workspace(NOW);
  const started = startGoal(root);
  const { outcomeId } = seedAreaAndOutcome(root, started.goal_id);
  const behaviorId = seedSupportingBehavior(root, outcomeId);

  const bRecord = JSON.parse(readFileSync(behaviorPath(root, behaviorId), "utf8"));
  const oRecord = JSON.parse(readFileSync(outcomePath(root, outcomeId), "utf8"));

  // Behavior invalid: supports + plumbing violates behavior.schema.json not rule.
  const bSchemaBroken = { ...bRecord, plumbing: { protects: "storage", reason: "illegal pair with supports" } };
  const rawBrokenB = conflictWhole(bRecord, bSchemaBroken);
  writeFileSync(behaviorPath(root, behaviorId), rawBrokenB);
  const bSchemaRes = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId, "--select-from", "ours", "--approved-by", "Rodney Willis"], { now: NOW });
  assert.equal(bSchemaRes.ok, false);
  assert.equal(bSchemaRes.code, "schema_violation");
  assert.equal(readFileSync(behaviorPath(root, behaviorId), "utf8"), rawBrokenB);

  // Behavior wrong id inside target file.
  const bWrongId = { ...bRecord, id: "B-ffffffff" };
  writeFileSync(behaviorPath(root, behaviorId), conflictWhole(bRecord, bWrongId));
  const bIdRes = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId, "--select-from", "ours", "--approved-by", "Rodney Willis"], { now: NOW });
  assert.equal(bIdRes.ok, false);
  assert.equal(bIdRes.code, "schema_violation");

  // Outcome schema broken: invalid status.
  const oSchemaBroken = { ...oRecord, status: "invented_status" };
  const rawBrokenO = conflictWhole(oRecord, oSchemaBroken);
  writeFileSync(outcomePath(root, outcomeId), rawBrokenO);
  const oSchemaRes = gdd(root, ["outcome", "reconcile", "--outcome", outcomeId, "--select-from", "ours", "--approved-by", "Rodney Willis"], { now: NOW });
  assert.equal(oSchemaRes.ok, false);
  assert.equal(oSchemaRes.code, "schema_violation");
  assert.equal(readFileSync(outcomePath(root, outcomeId), "utf8"), rawBrokenO);

  // Outcome wrong id.
  const oWrongId = { ...oRecord, id: "O-ffffffff" };
  writeFileSync(outcomePath(root, outcomeId), conflictWhole(oRecord, oWrongId));
  const oIdRes = gdd(root, ["outcome", "reconcile", "--outcome", outcomeId, "--select-from", "ours", "--approved-by", "Rodney Willis"], { now: NOW });
  assert.equal(oIdRes.ok, false);
  assert.equal(oIdRes.code, "schema_violation");
});

// verifies: B-2d94f13b
test("behavior reconcile auto-merges additive metadata arrays without --approved-by across hunk and diff3 markers, hides deprecated group in CLI output, and rewrites goal docs", () => {
  const root = workspace(NOW);
  const started = startGoal(root);
  const { outcomeId } = seedAreaAndOutcome(root, started.goal_id);
  const behaviorId = seedSupportingBehavior(root, outcomeId);

  const base = JSON.parse(readFileSync(behaviorPath(root, behaviorId), "utf8"));
  base.group = ["legacy-group"];
  const ours = {
    ...base,
    applies_to: ["src/alpha.mjs", "src/beta.mjs"],
    amended_by: [started.goal_id],
    file_grain: [{ path: "src/beta.mjs", why: "large module splitting cannot isolate one declaration" }],
    last_amended: { at: "2026-08-18T10:00:00Z", goal_id: started.goal_id },
    reclassified: [{ at: "2026-08-18T10:00:00Z", actor: "alice", from: "plumbing", to: "supports", reason: "promoted behavior directly into user outcome support" }],
    updated_at: "2026-08-18T10:00:00Z",
  };
  const theirs = {
    ...base,
    applies_to: ["src/alpha.mjs", "src/gamma.mjs"],
    amended_by: ["GOAL-2026-08-concurrent-goal"],
    file_grain: [{ path: "src/gamma.mjs", why: "generated file changes atomically on every rebuild" }],
    last_amended: { at: "2026-08-19T15:30:00Z", goal_id: "GOAL-2026-08-concurrent-goal" },
    reclassified: [{ at: "2026-08-19T15:30:00Z", actor: "bob", from: "supports", to: "plumbing", reason: "internal infrastructure protection behind outcome" }],
    updated_at: "2026-08-19T15:30:00Z",
  };

  // Multi-hunk + diff3 + CRLF conflict fixture matching hunk-by-hunk pretty JSON structure.
  const multiHunk = [
    "{",
    '  "schema_version": "1.0",',
    `  "id": "${behaviorId}",`,
    `  "statement": ${JSON.stringify(base.statement)},`,
    '  "status": "active",',
    "<<<<<<< HEAD",
    '  "applies_to": [',
    '    "src/alpha.mjs",',
    '    "src/beta.mjs"',
    "  ],",
    "||||||| base",
    '  "applies_to": [',
    '    "src/alpha.mjs"',
    "  ],",
    "=======",
    '  "applies_to": [',
    '    "src/alpha.mjs",',
    '    "src/gamma.mjs"',
    "  ],",
    ">>>>>>> feat/gamma",
    `  "supports": ${JSON.stringify(base.supports)},`,
    `  "source": ${JSON.stringify(base.source)},`,
    '  "group": ["legacy-group"],',
    "<<<<<<< HEAD",
    `  "amended_by": ${JSON.stringify(ours.amended_by)},`,
    `  "file_grain": ${JSON.stringify(ours.file_grain)},`,
    `  "last_amended": ${JSON.stringify(ours.last_amended)},`,
    `  "reclassified": ${JSON.stringify(ours.reclassified)},`,
    `  "updated_at": "${ours.updated_at}",`,
    "||||||| base",
    '  "amended_by": [],',
    `  "updated_at": "${base.updated_at}",`,
    "=======",
    `  "amended_by": ${JSON.stringify(theirs.amended_by)},`,
    `  "file_grain": ${JSON.stringify(theirs.file_grain)},`,
    `  "last_amended": ${JSON.stringify(theirs.last_amended)},`,
    `  "reclassified": ${JSON.stringify(theirs.reclassified)},`,
    `  "updated_at": "${theirs.updated_at}",`,
    ">>>>>>> feat/gamma",
    `  "created_at": ${JSON.stringify(base.created_at)}`,
    "}",
    "",
  ].join("\r\n");

  const goalMdPath = join(root, ".gdd/goals", started.goal_id, "goal.md");
  writeFileSync(behaviorPath(root, behaviorId), multiHunk);
  const dryRes = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId, "--dry-run"], { now: NOW });
  assert.equal(dryRes.ok, true, JSON.stringify(dryRes));
  assert.equal(dryRes.applied, false);
  assert.equal(dryRes.dry_run, true);
  assert.equal(dryRes.resolution, "auto_merged");
  assert.equal(dryRes.behavior.group, undefined, "CLI projection strips deprecated group");
  assert.deepEqual(dryRes.behavior.applies_to, ["src/alpha.mjs", "src/beta.mjs", "src/gamma.mjs"]);
  assert.deepEqual(dryRes.behavior.amended_by, [started.goal_id, "GOAL-2026-08-concurrent-goal"]);
  assert.equal(readFileSync(behaviorPath(root, behaviorId), "utf8"), multiHunk, "--dry-run must not modify file");

  // Also verify --select-from label orders theirs first without --approved-by.
  const dryTheirs = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId, "--select-from", "feat/gamma", "--dry-run"], { now: NOW });
  assert.equal(dryTheirs.ok, true, JSON.stringify(dryTheirs));
  assert.deepEqual(dryTheirs.behavior.applies_to, ["src/alpha.mjs", "src/gamma.mjs", "src/beta.mjs"]);
  assert.deepEqual(dryTheirs.behavior.amended_by, ["GOAL-2026-08-concurrent-goal", started.goal_id]);

  // Apply for real without --approved-by.
  writeFileSync(goalMdPath, "# Stale Goal Doc Placeholder\n");
  const res = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId], { now: NOW });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.applied, true);
  assert.equal(res.resolution, "auto_merged");
  assert.deepEqual(res.conflicting_fields, []);
  assert.equal(res.behavior.group, undefined);
  assert.equal(res.unreadable_goals, undefined);

  const written = JSON.parse(readFileSync(behaviorPath(root, behaviorId), "utf8"));
  assert.deepEqual(written.group, ["legacy-group"], "preserved on disk");
  assert.deepEqual(written.applies_to, ["src/alpha.mjs", "src/beta.mjs", "src/gamma.mjs"]);
  assert.deepEqual(written.amended_by, [started.goal_id, "GOAL-2026-08-concurrent-goal"]);
  assert.equal(written.file_grain.length, 2);
  assert.equal(written.reclassified.length, 2);
  assert.equal(written.last_amended.goal_id, "GOAL-2026-08-concurrent-goal");
  assert.equal(written.updated_at, NOW);
  assert.notEqual(readFileSync(goalMdPath, "utf8"), "# Stale Goal Doc Placeholder\n");
});

// verifies: B-2d94f13b
test("outcome reconcile auto-merges strictly additive provenance arrays, approvals, and history without --approved-by", () => {
  const root = workspace(NOW);
  const started = startGoal(root);
  const { outcomeId } = seedAreaAndOutcome(root, started.goal_id);
  const base = JSON.parse(readFileSync(outcomePath(root, outcomeId), "utf8"));

  const ours = {
    ...base,
    source: {
      goal_ids: [...base.source.goal_ids, "GOAL-2026-08-branch-a"],
      idea_ids: ["IDEA-2026-08-alpha"],
      plans: [".gdd/plans/a.md"],
    },
    amended_by: ["GOAL-2026-08-branch-a"],
    approvals: [{ action: "confirm", approved_by: "Rodney Willis", at: "2026-08-15T10:00:00Z" }],
    history: [
      ...base.history,
      { at: "2026-08-15T10:00:00Z", actor: "alice", action: "amend", goal_id: "GOAL-2026-08-branch-a" },
    ],
    updated_at: "2026-08-15T10:00:00Z",
  };
  const theirs = {
    ...base,
    source: {
      goal_ids: [...base.source.goal_ids, "GOAL-2026-08-branch-b"],
      idea_ids: ["IDEA-2026-08-beta"],
      plans: [".gdd/plans/b.md"],
    },
    amended_by: ["GOAL-2026-08-branch-b"],
    approvals: [{ action: "amend", approved_by: "Rodney Willis", at: "2026-08-16T11:00:00Z" }],
    history: [
      ...base.history,
      { at: "2026-08-16T11:00:00Z", actor: "bob", action: "amend", goal_id: "GOAL-2026-08-branch-b" },
    ],
    updated_at: "2026-08-16T11:00:00Z",
  };

  const conflicted = conflictWhole(ours, theirs, { oursLabel: "main", theirsLabel: "branch-b", base });
  writeFileSync(outcomePath(root, outcomeId), conflicted);

  const dry = gdd(root, ["outcome", "reconcile", "--outcome", outcomeId, "--dry-run"], { now: NOW });
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(dry.applied, false);
  assert.equal(dry.resolution, "auto_merged");
  assert.equal(readFileSync(outcomePath(root, outcomeId), "utf8"), conflicted);

  const res = gdd(root, ["outcome", "reconcile", "--outcome", outcomeId], { now: NOW });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.applied, true);
  assert.equal(res.resolution, "auto_merged");
  const written = JSON.parse(readFileSync(outcomePath(root, outcomeId), "utf8"));
  assert.deepEqual(written.source.goal_ids, [started.goal_id, "GOAL-2026-08-branch-a", "GOAL-2026-08-branch-b"]);
  assert.deepEqual(written.source.idea_ids, ["IDEA-2026-08-alpha", "IDEA-2026-08-beta"]);
  assert.deepEqual(written.source.plans, [".gdd/plans/a.md", ".gdd/plans/b.md"]);
  assert.deepEqual(written.amended_by, ["GOAL-2026-08-branch-a", "GOAL-2026-08-branch-b"]);
  assert.equal(written.approvals.length, 2);
  assert.equal(written.history.length, base.history.length + 2);
  assert.equal(written.updated_at, NOW);
});

// verifies: B-2d94f13b
test("behavior reconcile refuses substantive conflicts without --select-from, enforces human approval and self-approval refusal even under --dry-run, and accepts explicit selection", () => {
  const root = workspace(NOW);
  const started = startGoal(root);
  const { outcomeId } = seedAreaAndOutcome(root, started.goal_id);
  const behaviorId = seedSupportingBehavior(root, outcomeId);
  const base = JSON.parse(readFileSync(behaviorPath(root, behaviorId), "utf8"));

  // Case 1: colliding file_grain on same path with different why is substantive.
  const grainOurs = { ...base, file_grain: [{ path: "src/shared.mjs", why: "shared file exceeds declaration grain on branch alpha" }] };
  const grainTheirs = { ...base, file_grain: [{ path: "src/shared.mjs", why: "shared file exceeds declaration grain on branch beta" }] };
  writeFileSync(behaviorPath(root, behaviorId), conflictWhole(grainOurs, grainTheirs));
  const grainRefused = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId], { now: NOW });
  assert.equal(grainRefused.ok, false);
  assert.equal(grainRefused.code, "behavior_history_forked");

  // Case 2: statement + defect + supports/plumbing substantive fork.
  const ours = {
    ...base,
    statement: "Branch A enforces strict token ordering during reconcile",
    defect: { report: "Defect reported on branch A", reported_by: "alice", at: "2026-08-17T09:00:00Z", goal_id: started.goal_id },
  };
  const theirs = {
    ...base,
    statement: "Branch B allows custom field selection during reconcile",
    status: "active",
  };
  delete theirs.supports;
  theirs.plumbing = { protects: outcomeId, reason: "internal state invariant protecting catalog consistency" };

  const rawForked = conflictWhole(ours, theirs, { oursLabel: "HEAD", theirsLabel: "topic/b" });
  writeFileSync(behaviorPath(root, behaviorId), rawForked);

  // Missing --select-from refuses even under --dry-run.
  const noSide = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId, "--dry-run"], { now: NOW });
  assert.equal(noSide.ok, false);
  assert.equal(noSide.code, "behavior_history_forked");
  assert.ok(Array.isArray(noSide.details?.conflicting_fields));
  assert.ok(noSide.details.conflicting_fields.includes("statement"));

  // Invalid --select-from refuses invalid_value.
  const badSide = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId, "--select-from", "nonexistent", "--approved-by", "Rodney Willis"], { now: NOW });
  assert.equal(badSide.ok, false);
  assert.equal(badSide.code, "invalid_value");

  // Bare --select-from refuses missing_argument.
  const bareSide = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId, "--select-from"], { now: NOW });
  assert.equal(bareSide.ok, false);
  assert.equal(bareSide.code, "missing_argument");

  // Ambiguous shared hunk label refuses invalid_value when selected by shared label.
  writeFileSync(behaviorPath(root, behaviorId), conflictWhole(ours, theirs, { oursLabel: "shared-label", theirsLabel: "shared-label" }));
  const ambig = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId, "--select-from", "shared-label", "--approved-by", "Rodney Willis"], { now: NOW });
  assert.equal(ambig.ok, false);
  assert.equal(ambig.code, "invalid_value");

  writeFileSync(behaviorPath(root, behaviorId), rawForked);

  // Missing --approved-by on real write refuses approval_required.
  const noApproval = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId, "--select-from", "topic/b"], { now: NOW });
  assert.equal(noApproval.ok, false);
  assert.equal(noApproval.code, "approval_required");

  // Blank or bare --approved-by refuses approval_required even under --dry-run.
  for (const args of [
    ["behavior", "reconcile", "--behavior", behaviorId, "--select-from", "ours", "--approved-by", "   ", "--dry-run"],
    ["behavior", "reconcile", "--behavior", behaviorId, "--select-from", "ours", "--approved-by", "", "--dry-run"],
    ["behavior", "reconcile", "--behavior", behaviorId, "--select-from", "ours", "--approved-by", "--dry-run"],
  ]) {
    const blank = gdd(root, args, { now: NOW });
    assert.equal(blank.ok, false, args.join(" "));
    assert.equal(blank.code, "approval_required", args.join(" "));
  }

  // Self-approval (case-insensitive) refuses outside GDD_RUN_SANDBOX and under --dry-run.
  for (const extra of [[], ["--dry-run"]]) {
    const selfRes = gdd(root, [
      "behavior", "reconcile", "--behavior", behaviorId, "--select-from", "topic/b",
      "--actor", "antigravity", "--approved-by", "Antigravity", ...extra,
    ], { now: NOW });
    assert.equal(selfRes.ok, false);
    assert.equal(selfRes.code, "self_approval_refused");
  }

  // Dry-run WITHOUT --approved-by previews cleanly and preserves conflicted file.
  const dryOk = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId, "--select-from", "topic/b", "--dry-run"], { now: NOW });
  assert.equal(dryOk.ok, true, JSON.stringify(dryOk));
  assert.equal(dryOk.applied, false);
  assert.equal(dryOk.dry_run, true);
  assert.equal(dryOk.selected, "theirs");
  assert.equal(dryOk.selected_label, "topic/b");
  assert.equal(dryOk.behavior.statement, theirs.statement);
  assert.equal(readFileSync(behaviorPath(root, behaviorId), "utf8"), rawForked);

  // Real resolution selects theirs cleanly.
  const applied = gdd(root, [
    "behavior", "reconcile", "--behavior", behaviorId,
    "--select-from", "topic/b", "--actor", "antigravity", "--approved-by", "Rodney Willis",
  ], { now: NOW });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.applied, true);
  assert.equal(applied.resolution, "selected");
  assert.equal(applied.selected, "theirs");
  assert.equal(applied.approved_by, "Rodney Willis");
  const written = JSON.parse(readFileSync(behaviorPath(root, behaviorId), "utf8"));
  assert.equal(written.statement, theirs.statement);
  assert.deepEqual(written.plumbing, theirs.plumbing);
  assert.equal(written.supports, undefined);
  assert.equal(written.defect, undefined);
});

// verifies: B-2d94f13b
test("outcome reconcile refuses substantive conflicts without --select-from, enforces human approval and --dry-run rules, and applies chosen side", () => {
  const root = workspace(NOW);
  const started = startGoal(root);
  const { outcomeId } = seedAreaAndOutcome(root, started.goal_id);
  const base = JSON.parse(readFileSync(outcomePath(root, outcomeId), "utf8"));

  const ours = {
    ...base,
    statement: "Operators confirm catalog entries before merging branches",
    status: "confirmed",
    approvals: [...base.approvals, { action: "confirm", approved_by: "Rodney Willis", at: "2026-08-18T10:00:00Z" }],
  };
  const theirs = {
    ...base,
    statement: "Operators retire superseded catalog entries automatically",
    kind: "standing",
  };

  const rawForked = conflictWhole(ours, theirs, { oursLabel: "HEAD", theirsLabel: "topic/outcome" });
  writeFileSync(outcomePath(root, outcomeId), rawForked);

  const noSide = gdd(root, ["outcome", "reconcile", "--outcome", outcomeId, "--dry-run"], { now: NOW });
  assert.equal(noSide.ok, false);
  assert.equal(noSide.code, "outcome_history_forked");
  assert.ok(noSide.details.conflicting_fields.includes("statement"));
  assert.ok(noSide.details.conflicting_fields.includes("status"));
  assert.ok(noSide.details.conflicting_fields.includes("kind"));

  const noApproval = gdd(root, ["outcome", "reconcile", "--outcome", outcomeId, "--select-from", "ours"], { now: NOW });
  assert.equal(noApproval.ok, false);
  assert.equal(noApproval.code, "approval_required");

  const selfApproval = gdd(root, ["outcome", "reconcile", "--outcome", outcomeId, "--select-from", "ours", "--actor", "codex", "--approved-by", "CODEX", "--dry-run"], { now: NOW });
  assert.equal(selfApproval.ok, false);
  assert.equal(selfApproval.code, "self_approval_refused");

  const dryOk = gdd(root, ["outcome", "reconcile", "--outcome", outcomeId, "--select-from", "ours", "--dry-run"], { now: NOW });
  assert.equal(dryOk.ok, true, JSON.stringify(dryOk));
  assert.equal(dryOk.applied, false);
  assert.equal(dryOk.selected, "ours");
  assert.equal(readFileSync(outcomePath(root, outcomeId), "utf8"), rawForked);

  const applied = gdd(root, ["outcome", "reconcile", "--outcome", outcomeId, "--select-from", "topic/outcome", "--actor", "antigravity", "--approved-by", "Rodney Willis"], { now: NOW });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.applied, true);
  assert.equal(applied.selected, "theirs");
  assert.equal(applied.selected_label, "topic/outcome");
  const written = JSON.parse(readFileSync(outcomePath(root, outcomeId), "utf8"));
  assert.equal(written.statement, theirs.statement);
  assert.equal(written.kind, "standing");
  assert.equal(written.status, "proposed");
});

// verifies: B-2d94f13b
test("real git merge conflict on behavior and outcome files resolves cleanly via reconcile commands and passes audit", () => {
  const root = workspace(NOW);
  git(root, ["config", "user.name", "Test User"]);
  git(root, ["config", "user.email", "test@example.com"]);
  const started = startGoal(root);
  const { outcomeId } = seedAreaAndOutcome(root, started.goal_id);
  const additiveBehaviorId = seedSupportingBehavior(root, outcomeId, "Additive behavior stays valid after concurrent metadata updates");
  const forkedBehaviorId = seedSupportingBehavior(root, outcomeId, "Original behavior statement before concurrent edits");

  git(root, ["add", "."]);
  git(root, ["commit", "-q", "-m", "base"]);

  // Branch A updates metadata on additiveBehavior, substantive on forkedBehavior, substantive on outcomeId.
  git(root, ["checkout", "-q", "-b", "branch-a"]);
  writeFileSync(join(root, "a.mjs"), `// governs: ${additiveBehaviorId}\nexport const a = 1;\n`);
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", additiveBehaviorId, "--goal", started.goal_id, "--applies-to", "a.mjs"], { now: "2026-08-18T10:00:00Z" }).ok, true);
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", forkedBehaviorId, "--goal", started.goal_id, "--statement", "Branch A statement for forked behavior"], { now: "2026-08-18T10:00:00Z" }).ok, true);
  assert.equal(gdd(root, ["outcome", "amend", "--outcome", outcomeId, "--statement", "Branch A statement for forked outcome"], { now: "2026-08-18T10:00:00Z" }).ok, true);
  git(root, ["add", "."]);
  git(root, ["commit", "-q", "-m", "branch a"]);

  // Branch B updates distinct metadata on additiveBehavior and conflicting statements on forkedBehavior & outcomeId.
  git(root, ["checkout", "-q", "-b", "branch-b", "main"]);
  writeFileSync(join(root, "b.mjs"), `// governs: ${additiveBehaviorId}\nexport const b = 2;\n`);
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", additiveBehaviorId, "--applies-to", "b.mjs"], { now: "2026-08-19T10:00:00Z" }).ok, true);
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", forkedBehaviorId, "--statement", "Branch B statement for forked behavior"], { now: "2026-08-19T10:00:00Z" }).ok, true);
  assert.equal(gdd(root, ["outcome", "amend", "--outcome", outcomeId, "--statement", "Branch B statement for forked outcome"], { now: "2026-08-19T10:00:00Z" }).ok, true);
  git(root, ["add", "."]);
  git(root, ["commit", "-q", "-m", "branch b"]);

  const mergeResult = git(root, ["merge", "branch-a"], { allowFail: true });
  assert.notEqual(mergeResult.status ?? 0, 0, "expected real git merge conflict");

  assert.match(readFileSync(behaviorPath(root, additiveBehaviorId), "utf8"), /^<{7} /m);
  assert.match(readFileSync(behaviorPath(root, forkedBehaviorId), "utf8"), /^<{7} /m);
  assert.match(readFileSync(outcomePath(root, outcomeId), "utf8"), /^<{7} /m);

  // Additive behavior auto-merges without --approved-by.
  const recAdditive = gdd(root, ["behavior", "reconcile", "--behavior", additiveBehaviorId], { now: NOW });
  assert.equal(recAdditive.ok, true, JSON.stringify(recAdditive));
  assert.equal(recAdditive.resolution, "auto_merged");

  // Substantive behavior requires --select-from and --approved-by.
  const recForkedDenied = gdd(root, ["behavior", "reconcile", "--behavior", forkedBehaviorId], { now: NOW });
  assert.equal(recForkedDenied.ok, false);
  assert.equal(recForkedDenied.code, "behavior_history_forked");
  const recForked = gdd(root, ["behavior", "reconcile", "--behavior", forkedBehaviorId, "--select-from", "branch-a", "--approved-by", "Rodney Willis"], { now: NOW });
  assert.equal(recForked.ok, true, JSON.stringify(recForked));
  assert.equal(recForked.selected, "theirs");

  // Substantive outcome requires --select-from and --approved-by.
  const recOutcomeDenied = gdd(root, ["outcome", "reconcile", "--outcome", outcomeId], { now: NOW });
  assert.equal(recOutcomeDenied.ok, false);
  assert.equal(recOutcomeDenied.code, "outcome_history_forked");
  const recOutcome = gdd(root, ["outcome", "reconcile", "--outcome", outcomeId, "--select-from", "ours", "--approved-by", "Rodney Willis"], { now: NOW });
  assert.equal(recOutcome.ok, true, JSON.stringify(recOutcome));
  assert.equal(recOutcome.selected, "ours");

  const listedBehaviors = gdd(root, ["behaviors"], { now: NOW });
  assert.equal(listedBehaviors.ok, true, JSON.stringify(listedBehaviors));
  assert.deepEqual(listedBehaviors.unreadable_behaviors ?? [], []);
  const listedOutcomes = gdd(root, ["outcomes"], { now: NOW });
  assert.equal(listedOutcomes.ok, true, JSON.stringify(listedOutcomes));
  const shownOutcome = gdd(root, ["outcome", "show", "--outcome", outcomeId], { now: NOW });
  assert.equal(shownOutcome.ok, true, JSON.stringify(shownOutcome));
  assert.equal(shownOutcome.outcome.statement, "Branch B statement for forked outcome");
  const auditedAnchors = gdd(root, ["audit", "--anchors"], { now: NOW });
  assert.equal(auditedAnchors.ok, true, JSON.stringify(auditedAnchors));
});

// verifies: B-2d94f13b
test("behavior reconcile auto-merges disjoint conflicts and resolved_conflicts while refusing open-vs-resolved collisions on the same conflict", () => {
  const root = workspace(NOW);
  const started = startGoal(root);
  const { outcomeId } = seedAreaAndOutcome(root, started.goal_id);
  const behaviorId = seedSupportingBehavior(root, outcomeId);
  const otherA = seedSupportingBehavior(root, outcomeId, "Other behavior alpha for conflict list test");
  const otherB = seedSupportingBehavior(root, outcomeId, "Other behavior beta for resolved list test");
  const base = JSON.parse(readFileSync(behaviorPath(root, behaviorId), "utf8"));

  const conflictA = {
    with: otherA,
    kind: "duplicate",
    report: "Reported duplicate between alpha behavior and target behavior",
    reported_by: "alice",
    at: "2026-08-18T09:00:00Z",
    goal_id: started.goal_id,
  };
  const resolvedB = {
    with: otherB,
    kind: "contradiction",
    report: "Reported contradiction with beta behavior later resolved cleanly",
    reported_by: "bob",
    at: "2026-08-17T09:00:00Z",
    goal_id: started.goal_id,
    resolution: "amended",
    resolved_by_goal: started.goal_id,
    resolved_at: "2026-08-18T11:00:00Z",
  };

  // Disjoint conflicts + resolved_conflicts auto-merge without --approved-by.
  const oursDisjoint = { ...base, conflicts: [conflictA] };
  const theirsDisjoint = { ...base, resolved_conflicts: [resolvedB] };
  writeFileSync(behaviorPath(root, behaviorId), conflictWhole(oursDisjoint, theirsDisjoint));
  const merged = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId], { now: NOW });
  assert.equal(merged.ok, true, JSON.stringify(merged));
  assert.equal(merged.resolution, "auto_merged");
  const written = JSON.parse(readFileSync(behaviorPath(root, behaviorId), "utf8"));
  assert.equal(written.conflicts.length, 1);
  assert.equal(written.resolved_conflicts.length, 1);

  // Same conflict open on ours and resolved on theirs refuses behavior_history_forked without --select-from.
  const openX = {
    with: otherA,
    kind: "contradiction",
    report: "Shared conflict still open on ours but resolved on theirs",
    reported_by: "alice",
    at: "2026-08-18T12:00:00Z",
    goal_id: started.goal_id,
  };
  const resolvedX = {
    ...openX,
    resolution: "amended",
    resolved_by_goal: started.goal_id,
    resolved_at: "2026-08-19T12:00:00Z",
  };
  writeFileSync(behaviorPath(root, behaviorId), conflictWhole({ ...base, conflicts: [openX] }, { ...base, resolved_conflicts: [resolvedX] }));
  const collision = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId], { now: NOW });
  assert.equal(collision.ok, false);
  assert.equal(collision.code, "behavior_history_forked");
  assert.ok(collision.details.conflicting_fields.includes("conflicts"));
});

// verifies: B-2d94f13b
test("behavior reconcile refuses two distinct open conflicts targeting the same counterpart behavior (FIND-0001)", () => {
  const root = workspace(NOW);
  git(root, ["config", "user.name", "Test User"]);
  git(root, ["config", "user.email", "test@example.com"]);
  const g1Res = startGoal(root, ["--title", "Goal One", "--legacy-source", "src-1", "--approved-by", "Test Approver"]);
  assert.equal(g1Res.ok, true, JSON.stringify(g1Res));
  const g2Res = startGoal(root, ["--title", "Goal Two", "--legacy-source", "src-2", "--approved-by", "Test Approver"]);
  assert.equal(g2Res.ok, true, JSON.stringify(g2Res));
  const g1 = g1Res.goal_id;
  const g2 = g2Res.goal_id;
  const b1 = captureBehavior(root, "First behavior rule for duplicate open conflict check", [], SEED_TIME).behavior_id;
  const b2 = captureBehavior(root, "Second behavior rule for duplicate open conflict check", [], SEED_TIME).behavior_id;
  git(root, ["add", "."]);
  git(root, ["commit", "-q", "-m", "base"]);

  git(root, ["checkout", "-q", "-b", "branch-a"]);
  assert.equal(gdd(root, ["behavior", "report-conflict", "--behavior", b1, "--with", b2, "--kind", "contradiction", "--report", "Branch A reports contradiction between behaviors", "--goal", g1], { now: "2026-08-18T10:00:00Z" }).ok, true);
  git(root, ["add", "."]);
  git(root, ["commit", "-q", "-m", "branch a"]);

  git(root, ["checkout", "-q", "-b", "branch-b", "main"]);
  assert.equal(gdd(root, ["behavior", "report-conflict", "--behavior", b1, "--with", b2, "--kind", "duplicate", "--report", "Branch B reports duplicate between behaviors", "--goal", g2], { now: "2026-08-19T10:00:00Z" }).ok, true);
  git(root, ["add", "."]);
  git(root, ["commit", "-q", "-m", "branch b"]);

  const merged = git(root, ["merge", "branch-a"], { allowFail: true });
  assert.notEqual(merged.status ?? 0, 0);

  const refused = gdd(root, ["behavior", "reconcile", "--behavior", b1], { now: NOW });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "behavior_history_forked");
  assert.ok(refused.details.conflicting_fields.includes("conflicts"));

  const resolved = gdd(root, ["behavior", "reconcile", "--behavior", b1, "--select-from", "branch-a", "--approved-by", "Rodney Willis"], { now: NOW });
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  const saved = JSON.parse(readFileSync(behaviorPath(root, b1), "utf8"));
  assert.equal(saved.conflicts.length, 1);
  assert.equal(saved.conflicts[0].kind, "contradiction");
});

// verifies: B-2d94f13b
test("behavior reconcile rewrites goal.md for active goals governed only by deselected applies_to paths (FIND-0002)", () => {
  const root = workspace(NOW);
  const srcDir = join(root, "src");
  mkdirSync(srcDir, { recursive: true });
  writeFileSync(join(srcDir, "alpha.mjs"), "export const a = 1;\n");
  writeFileSync(join(srcDir, "beta.mjs"), "export const b = 2;\n");

  const cap = captureBehavior(root, "Alpha rule originally governs src/alpha.mjs only", ["--applies-to", "src/alpha.mjs"], SEED_TIME);
  assert.equal(cap.ok, true, JSON.stringify(cap));
  const behaviorId = cap.behavior_id;

  const gx = gdd(root, [
    "goal", "start",
    "--title", "Alpha scoped goal",
    "--outcome", "Alpha behavior updates stay projected accurately",
    "--success", "goal.md stays accurate",
    "--in", "src/alpha.mjs",
    "--legacy-source", "src-alpha", "--approved-by", "Test Approver",
    ...FIXTURE_NONE,
  ], { now: SEED_TIME });
  assert.equal(gx.ok, true, JSON.stringify(gx));
  const goalMdPath = join(root, ".gdd/goals", gx.goal_id, "goal.md");
  assert.equal(readFileSync(goalMdPath, "utf8").includes(behaviorId), true);

  const rec = JSON.parse(readFileSync(behaviorPath(root, behaviorId), "utf8"));
  const ours = { ...rec, statement: "Ours alpha rule text", applies_to: ["src/alpha.mjs"] };
  const theirs = { ...rec, statement: "Theirs beta rule text", applies_to: ["src/beta.mjs"] };
  writeFileSync(behaviorPath(root, behaviorId), conflictWhole(ours, theirs));

  const res = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId, "--select-from", "theirs", "--approved-by", "Rodney Willis"], { now: NOW });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(readFileSync(goalMdPath, "utf8").includes(behaviorId), false, "goal.md must drop deselected behavior row");
});

// verifies: B-2d94f13b
test("behavior reconcile treats created_at as substantive (FIND-0003) and handles sub-ms timestamps, file_grain merged_fields parity, and mixed labeled/unlabeled hunks", () => {
  const root = workspace(NOW);
  const started = startGoal(root);
  const { outcomeId } = seedAreaAndOutcome(root, started.goal_id);
  const behaviorId = seedSupportingBehavior(root, outcomeId);
  const base = JSON.parse(readFileSync(behaviorPath(root, behaviorId), "utf8"));

  // Diverging created_at must refuse behavior_history_forked.
  writeFileSync(
    behaviorPath(root, behaviorId),
    conflictWhole({ ...base, created_at: "2026-08-10T09:00:00Z" }, { ...base, created_at: "2026-08-11T09:00:00Z" }),
  );
  const createdFork = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId], { now: NOW });
  assert.equal(createdFork.ok, false);
  assert.equal(createdFork.code, "behavior_history_forked");
  assert.ok(createdFork.details.conflicting_fields.includes("created_at"));

  // Sub-millisecond newer last_amended on theirs wins, and file_grain on primary only is recorded in merged_fields.
  const subMsOurs = {
    ...base,
    file_grain: [{ path: "src/only-ours.mjs", why: "reason at least twenty characters long here" }],
    last_amended: { at: "2026-08-18T10:00:00.0001Z", goal_id: started.goal_id },
  };
  const subMsTheirs = {
    ...base,
    last_amended: { at: "2026-08-18T10:00:00.0009Z", goal_id: "GOAL-2026-08-subms-winner" },
  };
  writeFileSync(behaviorPath(root, behaviorId), conflictWhole(subMsOurs, subMsTheirs));
  const subMsRes = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId, "--dry-run"], { now: NOW });
  assert.equal(subMsRes.ok, true, JSON.stringify(subMsRes));
  assert.equal(subMsRes.behavior.last_amended.goal_id, "GOAL-2026-08-subms-winner");
  assert.ok(subMsRes.merged_fields.includes("file_grain"));

  // Mixed labeled and unlabeled hunks refuse state_file_conflicted.
  const mixedLabels = [
    "<<<<<<< HEAD",
    "{",
    "=======",
    "{",
    ">>>>>>> branch",
    `  "id": "${behaviorId}"`,
    "<<<<<<<",
    "}",
    "=======",
    "}",
    ">>>>>>>",
    "",
  ].join("\n");
  writeFileSync(behaviorPath(root, behaviorId), mixedLabels);
  const mixedRes = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId], { now: NOW });
  assert.equal(mixedRes.ok, false);
  assert.equal(mixedRes.code, "state_file_conflicted");
});

// verifies: B-2d94f13b
test("behavior reconcile auto-merges identical-fingerprint verified stamps by newer at and tie-breaks equal timestamps to ours", () => {
  const root = workspace(NOW);
  const started = startGoal(root);
  const { outcomeId } = seedAreaAndOutcome(root, started.goal_id);
  const behaviorId = seedSupportingBehavior(root, outcomeId);
  const base = JSON.parse(readFileSync(behaviorPath(root, behaviorId), "utf8"));
  const sharedFp = "a".repeat(64);

  const oursOlder = {
    ...base,
    verified: {
      goal_id: started.goal_id,
      evidence_id: "EVD-0001",
      fingerprint: sharedFp,
      at: "2026-08-18T10:00:00Z",
    },
  };
  const theirsNewer = {
    ...base,
    verified: {
      goal_id: "GOAL-2026-08-newer-branch",
      evidence_id: "EVD-0002",
      fingerprint: sharedFp,
      at: "2026-08-19T11:30:00Z",
    },
  };
  writeFileSync(behaviorPath(root, behaviorId), conflictWhole(oursOlder, theirsNewer));
  const mergedNewerTheirs = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId], { now: NOW });
  assert.equal(mergedNewerTheirs.ok, true, JSON.stringify(mergedNewerTheirs));
  assert.equal(mergedNewerTheirs.resolution, "auto_merged");
  assert.ok(mergedNewerTheirs.merged_fields.includes("verified"));
  assert.deepEqual(mergedNewerTheirs.behavior.verified, theirsNewer.verified);
  const writtenNewerTheirs = JSON.parse(readFileSync(behaviorPath(root, behaviorId), "utf8"));
  assert.deepEqual(writtenNewerTheirs.verified, theirsNewer.verified);

  // When ours has the newer timestamp, auto-merge keeps ours.
  const oursNewer = {
    ...base,
    verified: {
      goal_id: started.goal_id,
      evidence_id: "EVD-0003",
      fingerprint: sharedFp,
      at: "2026-08-20T08:00:00.0005Z",
    },
  };
  const theirsOlder = {
    ...base,
    verified: {
      goal_id: "GOAL-2026-08-older-branch",
      evidence_id: "EVD-0004",
      fingerprint: sharedFp,
      at: "2026-08-20T08:00:00.0001Z",
    },
  };
  writeFileSync(behaviorPath(root, behaviorId), conflictWhole(oursNewer, theirsOlder));
  const mergedNewerOurs = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId, "--dry-run"], { now: NOW });
  assert.equal(mergedNewerOurs.ok, true, JSON.stringify(mergedNewerOurs));
  assert.equal(mergedNewerOurs.resolution, "auto_merged");
  assert.deepEqual(mergedNewerOurs.behavior.verified, oursNewer.verified);

  // Equal instants (even across timezone offsets) tie-break cleanly to ours.
  const oursEqual = {
    ...base,
    verified: {
      goal_id: started.goal_id,
      evidence_id: "EVD-0005",
      fingerprint: sharedFp,
      at: "2026-08-19T14:00:00Z",
    },
  };
  const theirsEqual = {
    ...base,
    verified: {
      goal_id: "GOAL-2026-08-tie-branch",
      evidence_id: "EVD-0006",
      fingerprint: sharedFp,
      at: "2026-08-19T10:00:00-04:00",
    },
  };
  writeFileSync(behaviorPath(root, behaviorId), conflictWhole(oursEqual, theirsEqual));
  const mergedTie = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId], { now: NOW });
  assert.equal(mergedTie.ok, true, JSON.stringify(mergedTie));
  assert.equal(mergedTie.resolution, "auto_merged");
  assert.ok(mergedTie.merged_fields.includes("verified"));
  assert.deepEqual(mergedTie.behavior.verified, oursEqual.verified);
  const writtenTie = JSON.parse(readFileSync(behaviorPath(root, behaviorId), "utf8"));
  assert.deepEqual(writtenTie.verified, oursEqual.verified);
});

// verifies: B-2d94f13b
test("behavior reconcile refuses differing, single-sided, blank, or unreadable verified stamps without writing", () => {
  const root = workspace(NOW);
  const started = startGoal(root);
  const { outcomeId } = seedAreaAndOutcome(root, started.goal_id);
  const behaviorId = seedSupportingBehavior(root, outcomeId);
  const base = JSON.parse(readFileSync(behaviorPath(root, behaviorId), "utf8"));
  const fpA = "a".repeat(64);
  const fpB = "b".repeat(64);

  const oursValid = {
    ...base,
    verified: {
      goal_id: started.goal_id,
      evidence_id: "EVD-0001",
      fingerprint: fpA,
      at: "2026-08-18T10:00:00Z",
    },
  };

  // Differing fingerprints refuse behavior_history_forked and approval_required without writing.
  const theirsDiffFp = {
    ...base,
    verified: {
      goal_id: "GOAL-2026-08-diff-fp",
      evidence_id: "EVD-0002",
      fingerprint: fpB,
      at: "2026-08-19T10:00:00Z",
    },
  };
  const rawDiffFp = conflictWhole(oursValid, theirsDiffFp);
  writeFileSync(behaviorPath(root, behaviorId), rawDiffFp);
  const diffFork = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId], { now: NOW });
  assert.equal(diffFork.ok, false);
  assert.equal(diffFork.code, "behavior_history_forked");
  assert.ok(diffFork.details.conflicting_fields.includes("verified"));
  assert.equal(readFileSync(behaviorPath(root, behaviorId), "utf8"), rawDiffFp);

  const diffApproval = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId, "--select-from", "theirs"], { now: NOW });
  assert.equal(diffApproval.ok, false);
  assert.equal(diffApproval.code, "approval_required");
  assert.equal(readFileSync(behaviorPath(root, behaviorId), "utf8"), rawDiffFp);

  // Single-sided verified (absent on one side) refuses without writing.
  const rawSingleOurs = conflictWhole(oursValid, base);
  writeFileSync(behaviorPath(root, behaviorId), rawSingleOurs);
  const singleOursFork = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId], { now: NOW });
  assert.equal(singleOursFork.ok, false);
  assert.equal(singleOursFork.code, "behavior_history_forked");
  assert.ok(singleOursFork.details.conflicting_fields.includes("verified"));
  assert.equal(readFileSync(behaviorPath(root, behaviorId), "utf8"), rawSingleOurs);

  const singleOursApproval = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId, "--select-from", "ours"], { now: NOW });
  assert.equal(singleOursApproval.ok, false);
  assert.equal(singleOursApproval.code, "approval_required");
  assert.equal(readFileSync(behaviorPath(root, behaviorId), "utf8"), rawSingleOurs);

  const rawSingleTheirs = conflictWhole(base, oursValid);
  writeFileSync(behaviorPath(root, behaviorId), rawSingleTheirs);
  const singleTheirsFork = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId], { now: NOW });
  assert.equal(singleTheirsFork.ok, false);
  assert.equal(singleTheirsFork.code, "behavior_history_forked");
  assert.ok(singleTheirsFork.details.conflicting_fields.includes("verified"));
  assert.equal(readFileSync(behaviorPath(root, behaviorId), "utf8"), rawSingleTheirs);

  // Whitespace-only fingerprint passes schema minLength:32 and still fails safe to behavior_history_forked / approval_required.
  const blankFp = " ".repeat(32);
  const oursBlank = { ...base, verified: { goal_id: started.goal_id, evidence_id: "EVD-0003", fingerprint: blankFp, at: "2026-08-18T10:00:00Z" } };
  const theirsBlank = { ...base, verified: { goal_id: "GOAL-2026-08-blank-fp", evidence_id: "EVD-0004", fingerprint: blankFp, at: "2026-08-19T10:00:00Z" } };
  const rawBlank = conflictWhole(oursBlank, theirsBlank);
  writeFileSync(behaviorPath(root, behaviorId), rawBlank);
  const blankFork = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId], { now: NOW });
  assert.equal(blankFork.ok, false);
  assert.equal(blankFork.code, "behavior_history_forked");
  assert.ok(blankFork.details.conflicting_fields.includes("verified"));
  assert.equal(readFileSync(behaviorPath(root, behaviorId), "utf8"), rawBlank);

  const blankApproval = gdd(root, ["behavior", "reconcile", "--behavior", behaviorId, "--select-from", "ours"], { now: NOW });
  assert.equal(blankApproval.ok, false);
  assert.equal(blankApproval.code, "approval_required");
  assert.equal(readFileSync(behaviorPath(root, behaviorId), "utf8"), rawBlank);

  // Rule 17 direct helper checks for non-schema shapes (empty fingerprint, missing fingerprint, non-object, unreadable at).
  const commonBase = { ...base, applies_to: ["src/a.mjs"] };
  for (const [label, oursV, theirsV] of [
    ["empty fingerprint", { goal_id: started.goal_id, evidence_id: "EVD-0001", fingerprint: "", at: "2026-08-18T10:00:00Z" }, { goal_id: "GOAL-2026-08-other", evidence_id: "EVD-0002", fingerprint: "", at: "2026-08-19T10:00:00Z" }],
    ["missing fingerprint", { goal_id: started.goal_id, evidence_id: "EVD-0001", at: "2026-08-18T10:00:00Z" }, { goal_id: "GOAL-2026-08-other", evidence_id: "EVD-0002", at: "2026-08-19T10:00:00Z" }],
    ["non-object shape", ["not-an-object"], { goal_id: "GOAL-2026-08-other", evidence_id: "EVD-0002", fingerprint: fpA, at: "2026-08-19T10:00:00Z" }],
    ["unparseable timestamp", { goal_id: started.goal_id, evidence_id: "EVD-0001", fingerprint: fpA, at: "not-a-timestamp" }, { goal_id: "GOAL-2026-08-other", evidence_id: "EVD-0002", fingerprint: fpA, at: "2026-08-19T10:00:00Z" }],
    ["invalid calendar timestamp", { goal_id: started.goal_id, evidence_id: "EVD-0001", fingerprint: fpA, at: "2026-02-30T10:00:00Z" }, { goal_id: "GOAL-2026-08-other", evidence_id: "EVD-0002", fingerprint: fpA, at: "2026-08-19T10:00:00Z" }],
  ]) {
    const res = tryMergeBehaviorAdditive({ ...commonBase, verified: oursV }, { ...commonBase, verified: theirsV }, NOW);
    assert.ok(res.conflicts.includes("verified"), `${label}: expected verified conflict, got ${JSON.stringify(res.conflicts)}`);
    assert.equal(res.mergedFields.includes("verified"), false, `${label}: must not mark verified merged`);
  }
});
