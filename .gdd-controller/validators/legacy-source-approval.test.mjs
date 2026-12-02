// Process designer: Rodney Willis
// `goal start --legacy-source` requires explicit human `--approved-by` distinct
// from `--actor`, preserves `migration_sealed` / `duplicate_legacy_source`, and
// enforces `--dry-run` parity and Rule 17 invalid-input refusals (`B-0a37d694`).
import "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { controller, gdd as fixtureGdd, processRoot, workspace } from "./gdd-fixture.mjs";
import { validateAgainst } from "../lib/schema.mjs";

function runRaw(root, args, extraEnv = {}, { withNow = true } = {}) {
  const env = { ...process.env };
  delete env.GDD_RUN_SANDBOX;
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  const argv = [controller, "--workspace", root, ...(withNow ? ["--now", "2026-11-25T09:00:00Z"] : []), ...args];
  const result = spawnSync(process.execPath, argv, {
    encoding: "utf8",
    env: { ...env, GDD_GATES_RUNNING: "1", ...extraEnv },
  });
  assert.ok(result.stdout, `no output from ${args.join(" ")}: ${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function goalDirs(root) {
  const dir = join(root, ".gdd/goals");
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

function activeGoalOf(root) {
  const path = join(root, ".gdd/context.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")).active_goal : null;
}

const BASE_START = [
  "goal", "start",
  "--title", "Legacy release import",
  "--outcome", "Historical work is represented cleanly",
  "--success", "Historical checks are recorded",
];

// verifies: B-0a37d694
test("goal start --legacy-source refuses missing, bare, empty, and whitespace-only --approved-by with approval_required and writes nothing", () => {
  const root = workspace();
  assert.deepEqual(goalDirs(root), []);

  for (const extra of [
    [],
    ["--approved-by"],
    ["--approved-by", ""],
    ["--approved-by", "   "],
    ["--approved-by", "\t\n "],
    ["--approved-by", "Rodney Willis", "--approved-by", ""],
    ["--approved-by", "Rodney Willis", "--approved-by"],
  ]) {
    const refused = runRaw(root, [...BASE_START, "--actor", "antigravity", "--legacy-source", "legacy/r1", ...extra]);
    assert.equal(refused.ok, false, JSON.stringify(extra));
    assert.equal(refused.status, 1, JSON.stringify(extra));
    assert.equal(refused.code, "approval_required", JSON.stringify({ extra, refused }));
    assert.deepEqual(goalDirs(root), [], `refusal wrote a goal for ${JSON.stringify(extra)}`);
    assert.equal(activeGoalOf(root), null);
  }
});

// verifies: B-0a37d694, B-ab69fbf3
test("goal start --legacy-source refuses self-approval (trimmed, case-folded, default actor) outside and inside GDD_RUN_SANDBOX, and refuses blank --actor / --legacy-source (Rule 17)", () => {
  const root = workspace();

  for (const [actor, approver] of [
    ["alice", "alice"],
    ["  Alice ", "  ALICE  "],
    ["antigravity", "Antigravity"],
  ]) {
    const outside = runRaw(root, [...BASE_START, "--actor", actor, "--approved-by", approver, "--legacy-source", "legacy/self"]);
    assert.equal(outside.ok, false);
    assert.equal(outside.code, "self_approval_refused", JSON.stringify({ actor, approver, outside }));

    const inside = runRaw(
      root,
      [...BASE_START, "--actor", actor, "--approved-by", approver, "--legacy-source", "legacy/self"],
      { GDD_RUN_SANDBOX: "workspace-write" },
      { withNow: false },
    );
    assert.equal(inside.ok, false);
    assert.equal(inside.code, "self_approval_refused", JSON.stringify({ actor, approver, inside }));

    const clockRefused = runRaw(
      root,
      [...BASE_START, "--actor", actor, "--approved-by", "Distinct Approver", "--legacy-source", "legacy/clock"],
      { GDD_RUN_SANDBOX: "workspace-write" },
      { withNow: true },
    );
    assert.equal(clockRefused.ok, false);
    assert.equal(clockRefused.code, "clock_override_refused", JSON.stringify(clockRefused));
  }
  const blankSandbox = runRaw(
    root,
    [...BASE_START, "--actor", "agent", "--approved-by", "Distinct Approver", "--legacy-source", "legacy/blank-sandbox", "--dry-run"],
    { GDD_RUN_SANDBOX: "   " },
    { withNow: true },
  );
  assert.equal(blankSandbox.ok, true, JSON.stringify(blankSandbox));

  for (const nowArgs of [["--now"], ["--now", ""]]) {
    const bareNow = runRaw(
      root,
      [...BASE_START, "--actor", "agent", "--approved-by", "Distinct Approver", "--legacy-source", "legacy/bare-now", ...nowArgs],
      { GDD_RUN_SANDBOX: "workspace-write" },
      { withNow: false },
    );
    assert.equal(bareNow.ok, false);
    assert.equal(bareNow.code, "clock_override_refused", JSON.stringify({ nowArgs, bareNow }));
  }

  // Omitted --actor defaults to "controller"; --approved-by "Controller" refuses self_approval_refused too.
  const defaultActor = runRaw(root, [...BASE_START, "--approved-by", "Controller", "--legacy-source", "legacy/default-actor"]);
  assert.equal(defaultActor.ok, false);
  assert.equal(defaultActor.code, "self_approval_refused", JSON.stringify(defaultActor));

  // Blank or bare --actor refuses cleanly.
  for (const actorFlag of [["--actor"], ["--actor", ""], ["--actor", "   "]]) {
    const blankActor = runRaw(root, [...BASE_START, ...actorFlag, "--approved-by", "Rodney Willis", "--legacy-source", "legacy/blank-actor"]);
    assert.equal(blankActor.ok, false);
    assert.equal(blankActor.code, "invalid_value", JSON.stringify({ actorFlag, blankActor }));
  }

  // Unrecognized blank or bare --legacy-source refuses cleanly (Rule 17).
  const bareLegacy = runRaw(root, [...BASE_START, "--actor", "antigravity", "--approved-by", "Rodney Willis", "--legacy-source"]);
  assert.equal(bareLegacy.ok, false);
  assert.equal(bareLegacy.code, "missing_argument", JSON.stringify(bareLegacy));

  for (const blankSource of ["", "   "]) {
    const blankLegacy = runRaw(root, [...BASE_START, "--actor", "antigravity", "--approved-by", "Rodney Willis", "--legacy-source", blankSource]);
    assert.equal(blankLegacy.ok, false);
    assert.equal(blankLegacy.code, "invalid_value", JSON.stringify({ blankSource, blankLegacy }));
  }

  assert.deepEqual(goalDirs(root), []);
  assert.equal(activeGoalOf(root), null);
});

// verifies: B-0a37d694
test("goal start --legacy-source honors --dry-run parity: excuses absent --approved-by, refuses supplied blank or self-approval, and previews trimmed approver without writing", () => {
  const root = workspace();

  // Absent --approved-by under --dry-run previews cleanly per B-c268e6e9 / goal-migrate-legacy.
  const preview = runRaw(root, [...BASE_START, "--actor", "antigravity", "--legacy-source", "legacy/dry", "--dry-run"]);
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.equal(preview.applied, false);
  assert.equal(preview.dry_run, true);
  assert.equal(preview.goal.legacy.approved_by, "(dry run: nobody authorized this)");
  assert.deepEqual(validateAgainst(processRoot, "goal.schema.json", preview.goal, "goal.json"), []);
  assert.deepEqual(goalDirs(root), []);
  assert.equal(activeGoalOf(root), null);

  // Supplied bare or blank --approved-by under --dry-run refuses approval_required.
  for (const extra of [["--approved-by"], ["--approved-by", ""], ["--approved-by", "   "]]) {
    const refused = runRaw(root, [...BASE_START, "--actor", "antigravity", "--legacy-source", "legacy/dry", ...extra, "--dry-run"]);
    assert.equal(refused.ok, false, JSON.stringify(extra));
    assert.equal(refused.code, "approval_required", JSON.stringify({ extra, refused }));
  }

  // Self-approval under --dry-run refuses self_approval_refused.
  const drySelf = runRaw(root, [...BASE_START, "--actor", "alice", "--approved-by", " ALICE ", "--legacy-source", "legacy/dry", "--dry-run"]);
  assert.equal(drySelf.ok, false);
  assert.equal(drySelf.code, "self_approval_refused", JSON.stringify(drySelf));

  // Valid distinct approver under --dry-run previews trimmed approver without writing.
  const dryNamed = runRaw(root, [...BASE_START, "--actor", "antigravity", "--approved-by", "  Rodney Willis  ", "--legacy-source", "legacy/dry", "--dry-run"]);
  assert.equal(dryNamed.ok, true, JSON.stringify(dryNamed));
  assert.equal(dryNamed.applied, false);
  assert.equal(dryNamed.dry_run, true);
  assert.equal(dryNamed.goal.legacy.approved_by, "Rodney Willis");
  assert.deepEqual(goalDirs(root), []);
  assert.equal(activeGoalOf(root), null);
});

// verifies: B-0a37d694, B-137e6fbf, B-ec06ee18
test("goal start --legacy-source succeeds with a distinct named approver, records trimmed approved_by, enforces B-137e6fbf and B-ec06ee18, and gates idea to-goal --legacy-source", () => {
  const root = workspace();

  // Non-active legacy status leaves active_goal unchanged and records approved_by on goal.json and legacy.imported.
  const migrated = runRaw(root, [
    ...BASE_START,
    "--actor", "antigravity",
    "--approved-by", "  Rodney Willis  ",
    "--legacy-source", "project/releases/release-1",
    "--legacy-status", "migrated",
    "--legacy-info", "branch=release/1",
  ]);
  assert.equal(migrated.ok, true, JSON.stringify(migrated));
  assert.equal(migrated.goal.status, "migrated");
  assert.equal(migrated.goal.certification_required, false);
  assert.equal(migrated.goal.legacy.source, "project/releases/release-1");
  assert.equal(migrated.goal.legacy.approved_by, "Rodney Willis");
  assert.deepEqual(migrated.goal.legacy.release_info, { branch: "release/1" });
  assert.deepEqual(validateAgainst(processRoot, "goal.schema.json", migrated.goal, "goal.json"), []);
  assert.equal(activeGoalOf(root), null);

  const events = readFileSync(join(root, `.gdd/goals/${migrated.goal_id}/events.jsonl`), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(events[0].type, "legacy.imported");
  assert.equal(events[0].payload.approved_by, "Rodney Willis");

  // Duplicate legacy source still refuses duplicate_legacy_source.
  const duplicate = runRaw(root, [
    "goal", "start",
    "--title", "Duplicate legacy release import",
    "--outcome", "Historical work is represented cleanly",
    "--success", "Historical checks are recorded",
    "--actor", "antigravity",
    "--approved-by", "Rodney Willis",
    "--legacy-source", "project/releases/release-1",
  ]);
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.code, "duplicate_legacy_source", JSON.stringify(duplicate));

  // Shared legacyOrigin caller idea to-goal --legacy-source also enforces approval_required and self_approval_refused.
  const idea = fixtureGdd(root, ["idea", "capture", "--title", "Legacy idea", "--need", "Track pre-existing release"]);
  assert.equal(idea.ok, true, JSON.stringify(idea));
  const ideaNoApproval = runRaw(root, [
    "idea", "to-goal", "--idea", idea.idea_id, "--actor", "antigravity",
    "--success", "Imported cleanly", "--legacy-source", "project/releases/release-2",
  ]);
  assert.equal(ideaNoApproval.ok, false);
  assert.equal(ideaNoApproval.code, "approval_required", JSON.stringify(ideaNoApproval));
  const ideaSelf = runRaw(root, [
    "idea", "to-goal", "--idea", idea.idea_id, "--actor", "antigravity", "--approved-by", "ANTIGRAVITY",
    "--success", "Imported cleanly", "--legacy-source", "project/releases/release-2",
  ]);
  assert.equal(ideaSelf.ok, false);
  assert.equal(ideaSelf.code, "self_approval_refused", JSON.stringify(ideaSelf));
  const ideaOk = runRaw(root, [
    "idea", "to-goal", "--idea", idea.idea_id, "--actor", "antigravity", "--approved-by", "Rodney Willis",
    "--success", "Imported cleanly", "--legacy-source", "project/releases/release-2",
  ]);
  assert.equal(ideaOk.ok, true, JSON.stringify(ideaOk));
  assert.equal(ideaOk.goal.goal.legacy.approved_by, "Rodney Willis");

  // Autonomous --legacy-source continues to refuse autonomous_root_required.
  const autoLegacy = runRaw(root, [
    "goal", "start",
    "--title", "Autonomous legacy import",
    "--outcome", "Historical work is represented cleanly",
    "--success", "Historical checks are recorded",
    "--actor", "antigravity", "--autonomous", "--legacy-source", "project/releases/release-3",
  ]);
  assert.equal(autoLegacy.ok, false);
  assert.equal(autoLegacy.code, "autonomous_root_required", JSON.stringify(autoLegacy));

  // Sealing closes further legacy imports with migration_sealed.
  const sealed = runRaw(root, ["migrate", "seal", "--actor", "antigravity", "--source-root", "project/releases"]);
  assert.equal(sealed.ok, true, JSON.stringify(sealed));
  const afterSeal = runRaw(root, [
    "goal", "start",
    "--title", "Sealed legacy import",
    "--outcome", "Historical work is represented cleanly",
    "--success", "Historical checks are recorded",
    "--actor", "antigravity",
    "--approved-by", "Rodney Willis",
    "--legacy-source", "project/releases/release-4",
  ]);
  assert.equal(afterSeal.ok, false);
  assert.equal(afterSeal.code, "migration_sealed", JSON.stringify(afterSeal));
});
