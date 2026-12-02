// Process designer: Rodney Willis
// Slice 3 of the outcomes stream: the certification brief carries the goal's
// Outcomes and every plumbing decision it made, certify.sh asks the reviewer
// to judge both, and `gdd audit --outcomes` makes plumbing drift visible.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { goalPlumbingShare, outcomesAudit } from "../lib/audit.mjs";

delete process.env.GDD_CERTIFICATION_CONFIG;
const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const NOW = "2026-09-28T10:00:00Z";
const REASON = "Keeps the brief's offsets in one frame for the reviewer.";

function gdd(root, args, { now = NOW, json = true } = {}) {
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", "--now", now, ...(json ? ["--json"] : []), ...args], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from ${args.join(" ")}\n${result.stderr}`);
  return json ? { ...JSON.parse(result.stdout), exit: result.status } : result.stdout;
}

function ok(result) {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

function workspace(t) {
  const root = fixtureDir("gdd-plumbing-guard-");
  t.after(() => spawnSync("rm", ["-rf", root]));
  ok(gdd(root, ["init"]));
  return root;
}

function area(root, name, slug, confirm = true) {
  ok(gdd(root, ["area", "propose", "--name", name, "--slug", slug]));
  if (confirm) ok(gdd(root, ["area", "confirm", "--area", slug, "--approved-by", "Pat Person"]));
  return `AREA-${slug}`;
}

function outcome(root, statement, areaSlug, { confirm = true, now = NOW, extra = [] } = {}) {
  const id = ok(gdd(root, ["outcome", "propose", "--statement", statement, "--area", areaSlug, ...extra], { now })).outcome_id;
  if (confirm) ok(gdd(root, ["outcome", "confirm", "--outcome", id, "--approved-by", "Pat Person"]));
  return id;
}

function capture(root, statement, link, extra = []) {
  return ok(gdd(root, ["behavior", "capture", "--statement", statement, ...link, "--applies-to", "src/app.js", ...extra])).behavior_id;
}

const plumbingOf = (id) => ["--plumbing-protects", id, "--plumbing-reason", REASON];

function startGoal(root, slug, link, extra) {
  const defect = capture(root, `Fixture root for ${slug}.`, link, ["--defect", "fixture defect for the goal root"]);
  return ok(gdd(root, ["goal", "start", "--title", `Goal ${slug}`, "--id", `GOAL-2026-09-${slug}`,
    "--outcome", "The thing is shipped.", "--success", "It responds.", "--from-defect", defect, "--input-form", "none|the fixture reads no input it does not control", ...extra])).goal_id;
}

/** The lines of one brief section, from its heading to the blank line that ends it. */
function section(text, heading) {
  const lines = text.split("\n");
  const start = lines.indexOf(heading);
  assert.notEqual(start, -1, `no ${heading} section in:\n${text}`);
  const end = lines.indexOf("", start);
  return lines.slice(start + 1, end);
}

/** Every file under .gdd with its size and mtime, to show a read wrote nothing. */
function snapshot(root) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const info = statSync(path);
      if (info.isDirectory()) walk(path);
      else out.push(`${path}:${info.size}:${info.mtimeMs}:${readFileSync(path, "utf8").length}`);
    }
  };
  walk(join(root, ".gdd"));
  return out;
}

// verifies: B-ab2d2fdf, B-645d9944, B-1d2d9ff1
test("the brief's Outcomes section lists each outcome with its supporting behaviors, and Plumbing this goal recorded lists every plumbing capture and reclassification", (t) => {
  const root = workspace(t);
  // Captured before any outcome exists, so it starts unlinked.
  const assigned = capture(root, "Approver names are stored in NFC.", []);
  area(root, "Goal lifecycle", "goal-lifecycle");
  const main = outcome(root, "Only a named person accepts a goal.", "goal-lifecycle");
  const goalId = startGoal(root, "brief", ["--supports", main], ["--outcome-id", main]);
  ok(gdd(root, ["behavior", "amend", "--behavior", assigned, ...plumbingOf(main), "--goal", goalId]));
  const fresh = outcome(root, "People see every outcome a goal proposed.", "goal-lifecycle", { confirm: false, now: "2026-09-28T10:01:00Z", extra: ["--goal", goalId] });
  const established = capture(root, "Acceptance names its approver.\nSecond line stays out of the brief.", ["--supports", main], ["--goal", goalId]);
  const other = capture(root, "Acceptance records the time.", ["--supports", main]);
  const captured = capture(root, "The approver name is trimmed before it is stored.", plumbingOf(main), ["--goal", goalId]);
  const moved = capture(root, "Approver names are compared case-sensitively.", ["--supports", main]);
  ok(gdd(root, ["behavior", "amend", "--behavior", moved, ...plumbingOf(main), "--reclassify-reason", "No user sees this rule; it only normalizes input.", "--goal", goalId]));
  const unrelated = capture(root, "An unrelated rule nobody reclassified.", plumbingOf(main));

  const text = gdd(root, ["certify", "brief", "--goal", goalId], { json: false });
  const lines = text.split("\n");
  assert.ok(lines.indexOf("Constraints:") < lines.indexOf("Outcomes:"));
  assert.ok(lines.indexOf("Outcomes:") < lines.findIndex((line) => line.startsWith("Operating envelope")));
  const outcomes = section(text, "Outcomes:");
  assert.equal(outcomes[0], `- People see every outcome a goal proposed. (${fresh}) (proposed — a person confirms it at acceptance) — People see every outcome a goal proposed.`);
  assert.deepEqual(outcomes.slice(1, 3), ["  area: Goal lifecycle", "  supporting behaviors: (none)"]);
  const mainAt = outcomes.indexOf(`- Only a named person accepts a goal. (${main}) (confirmed) — Only a named person accepts a goal.`);
  assert.notEqual(mainAt, -1, outcomes.join("\n"));
  assert.equal(outcomes[mainAt + 1], "  area: Goal lifecycle");
  const supporters = outcomes.slice(mainAt + 2);
  assert.ok(supporters.includes(`  - Acceptance names its approver. (${established}) (this goal established): Acceptance names its approver.`), supporters.join("\n"));
  assert.ok(supporters.includes(`  - Acceptance records the time. (${other}): Acceptance records the time.`), supporters.join("\n"));
  assert.ok(!supporters.some((line) => line.includes(captured) || line.includes(moved) || line.includes("Second line")), "plumbing and later lines stay out");

  assert.ok(lines.indexOf("Behaviors this goal wrote, and their neighbours:") < lines.indexOf("Plumbing this goal recorded:"));
  assert.ok(lines.indexOf("Plumbing this goal recorded:") < lines.indexOf("Conflicts this goal resolved:"));
  const plumbing = section(text, "Plumbing this goal recorded:");
  // Two captures, one reclassification and one unlinked behavior marked plumbing by amend: four, three of them plumbing.
  assert.equal(plumbing[0], "Flagged by gdd audit --outcomes: 3 of 4 behaviors this goal captured, reclassified or amended are plumbing (share 0.75).");
  const rows = plumbing.slice(1).join("\n");
  assert.ok(rows.includes(`- The approver name is trimmed before it is stored. (${captured}) (captured by this goal): The approver name is trimmed before it is stored.\n  protects Only a named person accepts a goal. (${main}): Only a named person accepts a goal.\n  reason: ${REASON}`), rows);
  assert.ok(rows.includes(`- Approver names are compared case-sensitively. (${moved}) (reclassified by this goal): Approver names are compared case-sensitively.\n  protects Only a named person accepts a goal. (${main}): Only a named person accepts a goal.\n  reason: ${REASON}\n  reclassify-reason: No user sees this rule; it only normalizes input.`), rows);
  assert.ok(rows.includes(`- Approver names are stored in NFC. (${assigned}) (amended by this goal): Approver names are stored in NFC.\n  protects Only a named person accepts a goal. (${main}): Only a named person accepts a goal.\n  reason: ${REASON}`), rows);
  assert.ok(!rows.includes(unrelated), "a plumbing behavior the goal neither captured, reclassified nor amended is not listed");
  const goalRow = ok(gdd(root, ["audit", "--outcomes"])).outcomes_audit.goals.find((row) => row.goal_id === goalId);
  assert.deepEqual(goalRow, { goal_id: goalId, captured: 2, reclassified: 1, amended: 1, plumbing: 3, share: 0.75, flagged: true });
  assert.ok(!rows.includes(`${captured}: The approver name is trimmed before it is stored.\n  protects ${main}: Only a named person accepts a goal.\n  reason: ${REASON}\n  reclassify-reason`));
  // Independent fixture-derived complete row and membership oracle; retain all
  // original assertions above, including the flag and unrelated-member control.
  const expectedRows = [
    [captured, [`- The approver name is trimmed before it is stored. (${captured}) (captured by this goal): The approver name is trimmed before it is stored.`, `  protects Only a named person accepts a goal. (${main}): Only a named person accepts a goal.`, `  reason: ${REASON}`]],
    [moved, [`- Approver names are compared case-sensitively. (${moved}) (reclassified by this goal): Approver names are compared case-sensitively.`, `  protects Only a named person accepts a goal. (${main}): Only a named person accepts a goal.`, `  reason: ${REASON}`, "  reclassify-reason: No user sees this rule; it only normalizes input."]],
    [assigned, [`- Approver names are stored in NFC. (${assigned}) (amended by this goal): Approver names are stored in NFC.`, `  protects Only a named person accepts a goal. (${main}): Only a named person accepts a goal.`, `  reason: ${REASON}`]],
  ].sort(([a], [b]) => a.localeCompare(b)).flatMap(([, lines]) => lines);
  assert.deepEqual(plumbing.slice(1), expectedRows);
});

// verifies: B-ab2d2fdf, B-645d9944
test("a technical goal's brief reads Technical with its reason, a goal from before outcomes reads (none), and no plumbing reads None.", (t) => {
  const root = workspace(t);
  const legacy = startGoal(root, "legacy", [], []);
  const before = gdd(root, ["certify", "brief", "--goal", legacy], { json: false });
  assert.deepEqual(section(before, "Outcomes:"), ["(none)"]);
  assert.deepEqual(section(before, "Plumbing this goal recorded:"), ["None."]);

  area(root, "Goal lifecycle", "goal-lifecycle");
  const main = outcome(root, "Only a named person accepts a goal.", "goal-lifecycle");
  const reason = "Moves helpers between modules; nothing a user sees changes.";
  const technical = startGoal(root, "technical", ["--supports", main], ["--technical", reason]);
  capture(root, "One plumbing rule is not a drift.", plumbingOf(main), ["--goal", technical]);
  const text = gdd(root, ["certify", "brief", "--goal", technical], { json: false });
  assert.deepEqual(section(text, "Outcomes:"), [`Technical — ${reason}`]);
  const plumbing = section(text, "Plumbing this goal recorded:");
  assert.ok(!plumbing[0].startsWith("Flagged"), "one plumbing capture of two is under the floor");
  assert.match(plumbing[0], /^- One plumbing rule is not a drift\. \(B-[0-9a-f]{8}\) \(captured by this goal\): One plumbing rule is not a drift\.$/);
});

// verifies: B-645d9944, B-16404322, B-1d2d9ff1
test("plumbing rows retain complete literal multiline behavior and protected outcome bodies", t => {
  const root = workspace(t);
  area(root, "Literal source bodies", "literal-bodies");
  const main = outcome(root, 'First outcome obligation.\nSecond "SC-0001" and `WORK-0001` <rule>.', "literal-bodies");
  const goalId = startGoal(root, "literal-plumbing", ["--supports", main], ["--outcome-id", main]);
  const member = capture(root, 'First plumbing obligation.\nSecond "SC-0001" and `WORK-0001` <rule>.', ["--plumbing-protects", main, "--plumbing-reason", "Keep <rule> & [source] literal."], ["--goal", goalId]);
  const text = gdd(root, ["certify", "brief", "--goal", goalId], { json: false });
  assert.deepEqual(section(text, "Plumbing this goal recorded:"), [
    `- First plumbing obligation. (${member}) (captured by this goal): First plumbing obligation.`,
    'Second "SC-0001" and \\`WORK-0001\\` &lt;rule&gt;.',
    `  protects First outcome obligation. (${main}): First outcome obligation.`,
    'Second "SC-0001" and \\`WORK-0001\\` &lt;rule&gt;.',
    "  reason: Keep &lt;rule&gt; &amp; \\[source\\] literal.",
  ]);
  // Only the disposable fixture loses a source. Missing records must remain
  // unavailable observations, rather than fabricated protected statements.
  rmSync(join(root, ".gdd/outcomes", `${main}.json`));
  const missing = gdd(root, ["certify", "brief", "--goal", goalId], { json: false });
  const rows = section(missing, "Plumbing this goal recorded:");
  assert.deepEqual(rows.slice(0, 2), section(text, "Plumbing this goal recorded:").slice(0, 2));
  assert.match(rows[2], new RegExp(`^  protects Description unavailable \\(${main}\\).*: \\(outcome record missing or unreadable\\)$`));
  assert.equal(rows[3], "  reason: Keep &lt;rule&gt; &amp; \\[source\\] literal.");
  assert.equal(rows.length, 4);
});

// verifies: B-aeab802d
test("goalPlumbingShare flags a goal only above half and at three or more captured or reclassified behaviors", () => {
  const G = "GOAL-2026-09-share";
  const rec = (id, link, extra = {}) => ({ id, status: "active", source: { goal_id: G }, ...link, ...extra });
  const pl = { plumbing: { protects: "O-00000001", reason: REASON } };
  const sup = { supports: ["O-00000001"] };
  // Two of two plumbing: share 1, under the floor of three.
  assert.equal(goalPlumbingShare([rec("B-1", pl), rec("B-2", pl)], G).flagged, false);
  // Two of four: exactly half is not more than half.
  const half = goalPlumbingShare([rec("B-1", pl), rec("B-2", pl), rec("B-3", sup), rec("B-4", sup)], G);
  assert.deepEqual([half.captured, half.plumbing, half.share, half.flagged], [4, 2, 0.5, false]);
  // Just over half flags even where the displayed share rounds to 0.5: 501 of 1001.
  const many = Array.from({ length: 1001 }, (_, n) => rec(`B-${n}`, n < 501 ? pl : sup));
  const over = goalPlumbingShare(many, G);
  assert.deepEqual([over.plumbing, over.share, over.flagged], [501, 0.5, true]);
  // Two of three: flagged.
  assert.equal(goalPlumbingShare([rec("B-1", pl), rec("B-2", pl), rec("B-3", sup)], G).flagged, true);
  // A reclassification by this goal counts toward the floor; one by another goal, a retired record, and another goal's capture do not.
  const reclassified = rec("B-5", pl, { source: { goal_id: "GOAL-2026-09-other" }, reclassified: [{ at: NOW, actor: "a", from: "supports", to: "plumbing", reason: "first reason given here.", goal_id: G }, { at: NOW, actor: "a", from: "supports", to: "plumbing", reason: "second reason given here.", goal_id: G }] });
  const foreign = rec("B-6", pl, { source: { goal_id: "GOAL-2026-09-other" }, reclassified: [{ at: NOW, actor: "a", from: "supports", to: "plumbing", reason: "someone else's reason here.", goal_id: "GOAL-2026-09-other" }] });
  const retired = rec("B-7", pl, { status: "retired" });
  const mixed = goalPlumbingShare([rec("B-1", pl), rec("B-3", sup), reclassified, foreign, retired], G);
  assert.deepEqual([mixed.captured, mixed.reclassified, mixed.amended, mixed.plumbing, mixed.share, mixed.flagged], [2, 1, 0, 2, 0.667, true]);
  assert.deepEqual(mixed.behaviors.map((row) => [row.record.id, row.how, row.reclassify_reason]), [["B-1", "captured", null], ["B-5", "reclassified", "second reason given here."]]);
  // A behavior the goal amended counts when it is plumbing now (an unlinked one marked plumbing records no reclassified entry); one it amended that supports does not.
  const amendedPlumbing = rec("B-8", pl, { source: { goal_id: "GOAL-2026-09-other" }, amended_by: [G] });
  const amendedSupport = rec("B-9", sup, { source: { goal_id: "GOAL-2026-09-other" }, amended_by: [G] });
  const withAmend = goalPlumbingShare([rec("B-3", sup), amendedPlumbing, amendedSupport], G);
  assert.deepEqual([withAmend.captured, withAmend.reclassified, withAmend.amended, withAmend.plumbing, withAmend.flagged], [1, 0, 1, 1, false]);
  assert.deepEqual(withAmend.behaviors.map((row) => [row.record.id, row.how]), [["B-8", "amended"]]);
  assert.deepEqual(goalPlumbingShare([], G), { goal_id: G, captured: 0, reclassified: 0, amended: 0, plumbing: 0, share: 0, flagged: false, behaviors: [] });
});

// verifies: B-c4746963
test("gdd audit --outcomes reports plumbing share per area and per goal with its flags, unlinked behaviors and thin outcomes, writes nothing and exits 0", (t) => {
  const root = workspace(t);
  area(root, "Goal lifecycle", "goal-lifecycle");
  area(root, "Certification", "certification");
  area(root, "Waiting room", "waiting-room", false);
  // Before any outcome is confirmed a capture needs no link: this one stays unlinked.
  const unlinked = capture(root, "A rule nobody has linked yet.", []);
  const a = outcome(root, "Only a named person accepts a goal.", "goal-lifecycle");
  const a2 = outcome(root, "A goal names what it is for.", "goal-lifecycle", { now: "2026-09-28T10:01:00Z" });
  const c = outcome(root, "The reviewer sees what the change is for.", "certification", { now: "2026-09-28T10:02:00Z" });
  const lonely = outcome(root, "Nobody supports this outcome yet.", "certification", { now: "2026-09-28T10:03:00Z" });
  const pending = outcome(root, "A proposal waiting on a person.", "certification", { confirm: false, now: "2026-09-28T10:04:00Z" });
  // goal-lifecycle: three supporters (one supporting both of its outcomes, counted once) and one plumbing = 25%, not flagged.
  capture(root, "Supports both lifecycle outcomes.", ["--supports", a, "--supports", a2]);
  capture(root, "Supports acceptance.", ["--supports", a]);
  capture(root, "Supports naming.", ["--supports", a2]);
  capture(root, "Lifecycle plumbing.", plumbingOf(a));
  // certification: one supporter and one plumbing = 50%, flagged.
  capture(root, "Supports the reviewer.", ["--supports", c]);
  capture(root, "Certification plumbing.", plumbingOf(c));

  const before = snapshot(root);
  const result = gdd(root, ["audit", "--outcomes"]);
  assert.equal(result.exit, 0);
  assert.equal(result.ok, true);
  assert.deepEqual(snapshot(root), before, "audit --outcomes writes nothing");
  const report = result.outcomes_audit;
  assert.deepEqual(report.areas, [
    { area_id: "AREA-certification", supporting: 1, plumbing: 1, plumbing_share: 0.5, flagged: true },
    { area_id: "AREA-goal-lifecycle", supporting: 3, plumbing: 1, plumbing_share: 0.25, flagged: false },
    { area_id: "AREA-waiting-room", supporting: 0, plumbing: 0, plumbing_share: 0, flagged: false },
  ]);
  assert.deepEqual(report.unlinked, [unlinked]);
  assert.deepEqual(report.unsupported_outcomes.map((row) => row.outcome_id).sort(), [lonely, pending].sort());
  assert.deepEqual(report.single_support_outcomes.map((row) => row.outcome_id), [c]);
  assert.deepEqual(report.proposed_outcomes.map((row) => row.outcome_id), [pending]);
  assert.deepEqual(report.proposed_areas, [{ area_id: "AREA-waiting-room", name: "Waiting room" }]);
  assert.deepEqual(report.thresholds, { area_plumbing_share: 0.25, goal_plumbing_share: 0.5, goal_minimum: 3 });
  assert.deepEqual(report.goals, []);

  // A goal whose captures are mostly plumbing is flagged; one accepted or cancelled is not reported.
  const goalId = startGoal(root, "drift", ["--supports", a], ["--outcome-id", a]);
  for (const n of [1, 2]) capture(root, `Drift plumbing ${n}.`, plumbingOf(a), ["--goal", goalId]);
  capture(root, "Drift support.", ["--supports", a], ["--goal", goalId]);
  const flagged = ok(gdd(root, ["audit", "--outcomes"])).outcomes_audit.goals;
  assert.deepEqual(flagged, [{ goal_id: goalId, captured: 3, reclassified: 0, amended: 0, plumbing: 2, share: 0.667, flagged: true }]);
  ok(gdd(root, ["goal", "cancel", "--goal", goalId, "--reason", "fixture goal cancelled to leave the audit", "--approved-by", "Pat Person"]));
  assert.deepEqual(ok(gdd(root, ["audit", "--outcomes"])).outcomes_audit.goals, []);
});

// verifies: B-a6849def
test("certify.sh's goal instructions ask the reviewer to judge outcomes and the would-a-user-notice plumbing test; the sweep instructions do not", () => {
  const script = readFileSync(new URL("../scripts/certify.sh", import.meta.url), "utf8");
  const goalTask = script.split("\n").find((line) => line.startsWith('    TASK="This brief is a GOAL certification.'));
  const sweepTask = script.split("\n").find((line) => line.startsWith('    TASK="This brief is ONE BATCH of a consistency sweep.'));
  assert.ok(goalTask && sweepTask);
  assert.ok(goalTask.includes("For every row under 'Plumbing this goal recorded', ask whether a user of the product would notice if this rule broke. If they would, the rule is not plumbing: report it as a failure naming the behavior and the outcome it should support."));
  assert.ok(goalTask.includes("report a change that makes an outcome's statement false as a failure even when every behavior sentence still reads true"));
  assert.ok(goalTask.includes("A plumbing misclassification is a substantive defect, not an out-of-envelope note."));
  assert.ok(!sweepTask.includes("Plumbing this goal recorded") && !sweepTask.includes("Outcomes"));
});

// verifies: B-c4746963
test("an area just over a quarter plumbing is flagged even where its displayed share rounds to 0.25", (t) => {
  const root = fixtureDir("gdd-plumbing-guard-area-");
  t.after(() => spawnSync("rm", ["-rf", root]));
  const write = (dir, id, record) => {
    mkdirSync(join(root, ".gdd", dir), { recursive: true });
    writeFileSync(join(root, ".gdd", dir, `${id}.json`), JSON.stringify({ id, ...record }));
  };
  write("areas", "AREA-big", { name: "Big", status: "confirmed" });
  write("outcomes", "O-0000000b", { statement: "A big outcome.", area_id: "AREA-big", status: "confirmed" });
  // 126 of 503 is 25.05%, displayed as 0.25.
  for (let n = 0; n < 503; n += 1) {
    const id = `B-${n.toString(16).padStart(8, "0")}`;
    write("behaviors", id, { status: "active", statement: "x", ...(n < 126 ? { plumbing: { protects: "O-0000000b", reason: REASON } } : { supports: ["O-0000000b"] }) });
  }
  assert.deepEqual(outcomesAudit(root).areas, [{ area_id: "AREA-big", supporting: 377, plumbing: 126, plumbing_share: 0.25, flagged: true }]);
});
