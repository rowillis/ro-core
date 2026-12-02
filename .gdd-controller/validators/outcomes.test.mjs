// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { outcomeIdFor } from "../lib/outcomes.mjs";
import { hashId } from "../lib/core.mjs";
import { validate, validateAgainst } from "../lib/schema.mjs";

delete process.env.GDD_CERTIFICATION_CONFIG;
const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("../", import.meta.url));
const NOW = "2026-09-28T10:00:00Z";

function gdd(root, args, { now = NOW, actor = "tester" } = {}) {
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", actor, "--now", now, "--json", ...args], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

function workspace() {
  const root = fixtureDir("gdd-outcomes-");
  gdd(root, ["init"]);
  return root;
}

function confirmedArea(root, name = "Goal lifecycle", slug = "goal-lifecycle") {
  assert.equal(gdd(root, ["area", "propose", "--name", name, "--slug", slug]).ok, true);
  assert.equal(gdd(root, ["area", "confirm", "--area", slug, "--approved-by", "Pat Person"]).ok, true);
  return `AREA-${slug}`;
}

function proposed(root, statement, area = "goal-lifecycle", now = NOW) {
  const result = gdd(root, ["outcome", "propose", "--statement", statement, "--area", area], { now });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.outcome_id;
}

function confirmed(root, statement, area = "goal-lifecycle", now = NOW) {
  const id = proposed(root, statement, area, now);
  assert.equal(gdd(root, ["outcome", "confirm", "--outcome", id, "--approved-by", "Pat Person"]).ok, true);
  return id;
}

const record = (root, dir, id) => JSON.parse(readFileSync(join(root, ".gdd", dir, `${id}.json`), "utf8"));
const snapshot = (root) => ["outcomes", "areas", "behaviors"].flatMap((dir) => {
  const path = join(root, ".gdd", dir);
  return existsSync(path) ? readdirSync(path).map((name) => `${dir}/${name}:${readFileSync(join(path, name), "utf8")}`) : [];
}).sort().join("\n");

// verifies: B-47de81c7
test("outcome propose writes a schema-valid proposed record whose id is hashId(O, statement, created_at, actor)", () => {
  const root = workspace();
  confirmedArea(root);
  const id = proposed(root, "Only a named person accepts a goal.");
  const outcome = record(root, "outcomes", id);
  assert.equal(outcome.status, "proposed");
  assert.equal(outcome.kind, "delivered");
  assert.deepEqual(validateAgainst(processRoot, "outcome.schema.json", outcome, "outcome"), []);
  assert.equal(id, hashId("O", "Only a named person accepts a goal.", NOW, "tester"));
  assert.equal(id, outcomeIdFor("  Only a named person accepts a goal.  ", NOW, "tester"));
  // Two branches: different statements never collide; the same inputs are the same id.
  const other = fixtureDir("gdd-outcomes-branch-");
  gdd(other, ["init"]);
  confirmedArea(other);
  assert.equal(proposed(other, "Only a named person accepts a goal."), id);
  assert.notEqual(proposed(other, "A goal cannot close on failing evidence.", "goal-lifecycle", "2026-09-28T10:01:00Z"), id);
  // The same three inputs again refuse as a duplicate.
  assert.equal(gdd(root, ["outcome", "propose", "--statement", "Only a named person accepts a goal.", "--area", "goal-lifecycle"]).code, "duplicate_outcome");
  // Length bounds.
  assert.equal(gdd(root, ["outcome", "propose", "--statement", "short", "--area", "goal-lifecycle"]).code, "invalid_value");
  assert.equal(gdd(root, ["outcome", "propose", "--statement", "x".repeat(401), "--area", "goal-lifecycle"]).code, "invalid_value");
});

// verifies: B-ac250e12, B-d27634fd
test("every person-gated outcome and area command refuses without --approved-by, succeeds with it recording the approval, and previews under --dry-run writing nothing", () => {
  const root = workspace();
  gdd(root, ["area", "propose", "--name", "Goal lifecycle", "--slug", "goal-lifecycle"]);
  gdd(root, ["area", "propose", "--name", "Findings", "--slug", "findings"]);
  const cases = [
    { args: ["area", "confirm", "--area", "goal-lifecycle"], dir: "areas", id: "AREA-goal-lifecycle", action: "confirm" },
    { args: ["area", "confirm", "--area", "findings"], dir: "areas", id: "AREA-findings", action: "confirm" },
    { args: ["area", "rename", "--area", "findings", "--name", "Findings and defects"], dir: "areas", id: "AREA-findings", action: "rename" },
  ];
  const run = ({ args, dir, id, action }) => {
    assert.equal(gdd(root, args).code, "human_authorization_required", args.join(" "));
    const before = snapshot(root);
    const preview = gdd(root, [...args, "--dry-run"]);
    assert.equal(preview.ok, true, JSON.stringify(preview));
    assert.equal(preview.applied, false);
    assert.equal(snapshot(root), before, `${args.join(" ")} --dry-run wrote`);
    assert.equal(gdd(root, [...args, "--approved-by", "Pat Person"]).ok, true);
    const approvals = record(root, dir, id).approvals;
    assert.deepEqual(approvals.at(-1), { action, approved_by: "Pat Person", at: NOW });
  };
  cases.forEach(run);
  const outcome = proposed(root, "Only a named person accepts a goal.");
  run({ args: ["outcome", "confirm", "--outcome", outcome], dir: "outcomes", id: outcome, action: "confirm" });
  run({ args: ["outcome", "amend", "--outcome", outcome, "--statement", "Only a named person accepts a finished goal."], dir: "outcomes", id: outcome, action: "amend" });
  const spare = confirmed(root, "A goal cannot close on failing evidence.", "goal-lifecycle", "2026-09-28T10:02:00Z");
  run({ args: ["outcome", "retire", "--outcome", spare, "--reason", "Folded into the acceptance outcome by review."], dir: "outcomes", id: spare, action: "retire" });
  run({ args: ["area", "merge", "--area", "findings", "--into", "goal-lifecycle"], dir: "areas", id: "AREA-findings", action: "merge" });
  // A proposed outcome is the proposer's to amend without a person.
  const draft = proposed(root, "Plans carry diagrams the app draws.", "goal-lifecycle", "2026-09-28T10:03:00Z");
  const amended = gdd(root, ["outcome", "amend", "--outcome", draft, "--statement", "Plans carry diagrams and the app draws them."]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  assert.equal(record(root, "outcomes", draft).id, draft, "amending never moves the id");
});

// verifies: B-ac250e12, B-47de81c7
test("outcome propose refuses area_unconfirmed; area merge moves every outcome and leaves the source merged", () => {
  const root = workspace();
  gdd(root, ["area", "propose", "--name", "Drafts", "--slug", "drafts"]);
  assert.equal(gdd(root, ["outcome", "propose", "--statement", "A draft outcome in a draft area.", "--area", "drafts"]).code, "area_unconfirmed");
  confirmedArea(root, "Old area", "old");
  confirmedArea(root, "New area", "new");
  const one = proposed(root, "First outcome filed under old.", "old");
  const two = confirmed(root, "Second outcome filed under old.", "old", "2026-09-28T10:05:00Z");
  assert.equal(gdd(root, ["area", "merge", "--area", "old", "--into", "old", "--approved-by", "P"]).code, "same_area");
  assert.equal(gdd(root, ["area", "merge", "--area", "old", "--into", "drafts", "--approved-by", "P"]).code, "area_unconfirmed");
  const merged = gdd(root, ["area", "merge", "--area", "old", "--into", "new", "--approved-by", "P"]);
  assert.equal(merged.ok, true, JSON.stringify(merged));
  for (const id of [one, two]) {
    const outcome = record(root, "outcomes", id);
    assert.equal(outcome.area_id, "AREA-new");
    assert.deepEqual({ ...outcome.history.at(-1), at: undefined }, { at: undefined, actor: "tester", action: "area_merged", approved_by: "P", from: "AREA-old", to: "AREA-new" });
  }
  const old = record(root, "areas", "AREA-old");
  assert.equal(old.status, "merged");
  assert.equal(old.merged_into, "AREA-new");
  assert.equal(gdd(root, ["areas"]).areas.some((area) => area.id === "AREA-old"), false);
  assert.equal(gdd(root, ["areas", "--history"]).areas.some((area) => area.id === "AREA-old"), true);
  assert.equal(gdd(root, ["outcome", "propose", "--statement", "Filed under a merged area.", "--area", "old"]).code, "area_unconfirmed");
});

// verifies: B-d27634fd
test("outcome retire refuses outcome_has_support while an active behavior links it, and --reassign-to relinks and retires together", () => {
  const root = workspace();
  confirmedArea(root);
  const target = confirmed(root, "Only a named person accepts a goal.");
  const other = confirmed(root, "Refusing a goal reverts its code.", "goal-lifecycle", "2026-09-28T10:01:00Z");
  const supporter = gdd(root, ["behavior", "capture", "--statement", "goal accept refuses without --approved-by.", "--supports", target]).behavior_id;
  const protector = gdd(root, ["behavior", "capture", "--statement", "the accept parser trims names.", "--plumbing-protects", target,
    "--plumbing-reason", "Keeps the approver name comparable across commands."], { now: "2026-09-28T10:02:00Z" }).behavior_id;
  const refused = gdd(root, ["outcome", "retire", "--outcome", target, "--reason", "Superseded by the acceptance review outcome.", "--approved-by", "P"]);
  assert.equal(refused.code, "outcome_has_support");
  assert.deepEqual(refused.details.behaviors.sort(), [supporter, protector].sort());
  const retired = gdd(root, ["outcome", "retire", "--outcome", target, "--reason", "Superseded by the acceptance review outcome.",
    "--reassign-to", other, "--approved-by", "P"]);
  assert.equal(retired.ok, true, JSON.stringify(retired));
  assert.deepEqual(record(root, "behaviors", supporter).supports, [other]);
  assert.equal(record(root, "behaviors", protector).plumbing.protects, other);
  assert.equal(record(root, "outcomes", target).status, "retired");
  // A retired outcome is never linked again.
  assert.equal(gdd(root, ["behavior", "capture", "--statement", "a new rule links nothing retired.", "--supports", target]).code, "outcome_retired");
  // An agent may withdraw its own still-proposed, unlinked outcome without a person.
  const own = proposed(root, "A proposal nobody linked yet.", "goal-lifecycle", "2026-09-28T10:09:00Z");
  assert.equal(gdd(root, ["outcome", "retire", "--outcome", own, "--reason", "Withdrawn: it duplicated an existing outcome."]).ok, true);
});

// verifies: B-5e88eb74, B-41c35603
test("behavior capture requires a link only once outcome-enabled, and refuses the malformed link forms", () => {
  const root = workspace();
  confirmedArea(root);
  // Before enablement: no link needed.
  assert.equal(gdd(root, ["behavior", "capture", "--statement", "captured before outcomes exist."]).ok, true);
  const pending = proposed(root, "Only a named person accepts a goal.");
  assert.equal(gdd(root, ["behavior", "capture", "--statement", "still not enabled while only proposed."], { now: "2026-09-28T10:01:00Z" }).ok, true);
  gdd(root, ["outcome", "confirm", "--outcome", pending, "--approved-by", "P"]);
  assert.equal(gdd(root, ["behavior", "capture", "--statement", "now a link is required."], { now: "2026-09-28T10:02:00Z" }).code, "outcome_link_required");
  assert.equal(gdd(root, ["behavior", "capture", "--statement", "both links.", "--supports", pending, "--plumbing-protects", pending, "--plumbing-reason", "a long enough plumbing reason"]).code, "supports_and_plumbing");
  assert.equal(gdd(root, ["behavior", "capture", "--statement", "half plumbing.", "--plumbing-protects", pending]).code, "plumbing_incomplete");
  assert.equal(gdd(root, ["behavior", "capture", "--statement", "half plumbing.", "--plumbing-reason", "a long enough plumbing reason"]).code, "plumbing_incomplete");
  assert.equal(gdd(root, ["behavior", "capture", "--statement", "short reason.", "--plumbing-protects", pending, "--plumbing-reason", "too short"]).code, "invalid_value");
  assert.equal(gdd(root, ["behavior", "capture", "--statement", "unknown outcome.", "--supports", "O-ffffffff"]).code, "no_such_outcome");
  const ok = gdd(root, ["behavior", "capture", "--statement", "linked by fragment.", "--supports", pending.slice(0, 6)]);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const raw = readFileSync(join(root, ".gdd/behaviors", `${ok.behavior_id}.json`), "utf8");
  assert.match(raw, new RegExp(`"supports": \\["${pending}"\\]`), "supports is one line");
  assert.equal(JSON.parse(raw).group, undefined);
});

// verifies: B-c7a1031a
test("behavior amend moving supports to plumbing needs --reclassify-reason and appends one reclassified entry", () => {
  const root = workspace();
  confirmedArea(root);
  const outcome = confirmed(root, "Only a named person accepts a goal.");
  const id = gdd(root, ["behavior", "capture", "--statement", "goal accept names the approver.", "--supports", outcome]).behavior_id;
  const plumbing = ["--plumbing-protects", outcome, "--plumbing-reason", "Keeps the approver name comparable across commands."];
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", id, ...plumbing]).code, "reclassify_reason_required");
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", id, ...plumbing, "--reclassify-reason", "short"]).code, "invalid_value");
  const moved = gdd(root, ["behavior", "amend", "--behavior", id, ...plumbing, "--reclassify-reason", "No user sees this rule; it only normalizes input."]);
  assert.equal(moved.ok, true, JSON.stringify(moved));
  const after = record(root, "behaviors", id);
  assert.equal(after.supports, undefined);
  assert.equal(after.reclassified.length, 1);
  assert.deepEqual({ ...after.reclassified[0], at: undefined }, { at: undefined, actor: "tester", from: "supports", to: "plumbing", reason: "No user sees this rule; it only normalizes input." });
  // Plumbing back to supporting needs no reason, and is recorded too.
  const back = gdd(root, ["behavior", "amend", "--behavior", id, "--supports", outcome]);
  assert.equal(back.ok, true, JSON.stringify(back));
  assert.equal(record(root, "behaviors", id).reclassified.length, 2);
  assert.equal(record(root, "behaviors", id).plumbing, undefined);
});

// verifies: B-22b90412, B-41c35603
test("--group refuses group_deprecated on capture, amend and behaviors, and an existing group survives amend byte-for-byte", () => {
  const root = workspace();
  assert.equal(gdd(root, ["behavior", "capture", "--statement", "a grouped rule.", "--group", "Old"]).code, "group_deprecated");
  const id = gdd(root, ["behavior", "capture", "--statement", "a rule captured before groups went away."]).behavior_id;
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", id, "--group", "Old"]).code, "group_deprecated");
  const listing = gdd(root, ["behaviors", "--group", "Old"]);
  assert.equal(listing.code, "group_deprecated");
  assert.equal(listing.details.replacement, "--outcome");
  // A record written before deprecation keeps its group on disk untouched.
  const path = join(root, ".gdd/behaviors", `${id}.json`);
  const legacy = readFileSync(path, "utf8").replace('"applies_to": []', '"group": ["Web [legacy]", "Forms"],\n  "applies_to": []');
  writeFileSync(path, legacy);
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", id, "--statement", "a rule restated after deprecation."]).ok, true);
  assert.match(readFileSync(path, "utf8"), /\n {2}"group": \["Web \[legacy\]","Forms"\],\n/);
  // No listing shows it.
  for (const args of [["behaviors"], ["behaviors", "--full"], ["behaviors", "--behavior", id], ["behaviors", "--applies-to", "x"]]) {
    assert.doesNotMatch(JSON.stringify(gdd(root, args)), /Web \[legacy\]/, args.join(" "));
  }
});

// verifies: B-b36ebd5b, B-8295f54f
test("behaviors --applies-to answers by_outcome, plumbing and unlinked whose union is anchored and reaching; --outcome filters", () => {
  const root = workspace();
  confirmedArea(root);
  confirmedArea(root, "Findings", "findings");
  const a = confirmed(root, "Only a named person accepts a goal.");
  const b = confirmed(root, "Findings carry to the goal they belong to.", "findings", "2026-09-28T10:01:00Z");
  const capture = (statement, extra, now) => gdd(root, ["behavior", "capture", "--statement", statement, "--applies-to", "src/**", ...extra], { now }).behavior_id;
  const both = capture("supports two outcomes.", ["--supports", a, "--supports", b], "2026-09-28T11:00:00Z");
  const onlyB = capture("supports one outcome.", ["--supports", b], "2026-09-28T11:01:00Z");
  const pipe = capture("plumbing for a.", ["--plumbing-protects", a, "--plumbing-reason", "Normalizes names before they are compared."], "2026-09-28T11:02:00Z");
  const bare = gdd(root, ["behavior", "capture", "--statement", "no link at all.", "--applies-to", "src/**", "--supports", a], { now: "2026-09-28T11:03:00Z" }).behavior_id;
  // Strip the link from one record to model a pre-seed behavior.
  const bare_path = join(root, ".gdd/behaviors", `${bare}.json`);
  const stripped = JSON.parse(readFileSync(bare_path, "utf8"));
  delete stripped.supports;
  writeFileSync(bare_path, JSON.stringify(stripped, null, 2));
  const answer = gdd(root, ["behaviors", "--applies-to", "src/x.ts"]);
  assert.equal(answer.ok, true, JSON.stringify(answer));
  const union = new Set([...answer.by_outcome.flatMap((row) => row.behavior_ids), ...answer.plumbing.flatMap((row) => row.behavior_ids), ...answer.unlinked]);
  const listed = new Set([...answer.anchored.map((row) => row.id), ...answer.reaching.map((row) => row.id)]);
  assert.deepEqual([...union].sort(), [...listed].sort());
  assert.deepEqual(answer.by_outcome.map((row) => row.outcome_id), [b, a], "ordered by area name then statement");
  assert.deepEqual(answer.by_outcome.find((row) => row.outcome_id === a).behavior_ids, [both]);
  assert.deepEqual(answer.by_outcome.find((row) => row.outcome_id === b).behavior_ids.sort(), [both, onlyB].sort());
  assert.deepEqual(answer.plumbing, [{ protects: a, behavior_ids: [pipe] }]);
  assert.deepEqual(answer.unlinked, [bare]);
  // --outcome: supporters and protectors of one outcome.
  const filtered = gdd(root, ["behaviors", "--outcome", a]);
  assert.deepEqual(filtered.behaviors.map((row) => row.id).sort(), [both, pipe].sort());
  assert.equal(gdd(root, ["behaviors", "--outcome", "O-ffffffff"]).code, "no_such_outcome");
  // The full tree is area, then outcome; each behavior appears once.
  const full = gdd(root, ["behaviors", "--full"]);
  const names = full.groups.map((group) => group.name);
  assert.deepEqual(names, ["Findings", "Goal lifecycle", "Unlinked"]);
  const walk = (groups) => groups.flatMap((group) => [...(group.behaviors || []).map((row) => row.id), ...walk(group.children || [])]);
  assert.equal(walk(full.groups).length, full.count);
});

function seedFile(root, behaviors) {
  const seed = {
    schema_version: "1.0", repository: "fixture", study: "docs/study.md", created_at: "2026-10-02T00:00:00Z", actor: "outcome seed (fixture)",
    areas: [{ key: "A", slug: "goal-lifecycle", name: "Goal lifecycle", description: "How goals run." }],
    outcomes: [
      { label: "OUT-001", area: "A", kind: "delivered", statement: "Only a named person accepts a goal.", sources: { goal_ids: [], idea_ids: [], plans: [] } },
      { label: "ST-1", area: "A", kind: "standing", statement: "GDD runs on Node 22.13 or later." },
    ],
    links: [
      { behavior: behaviors[0], supports: ["OUT-001"] },
      { behavior: behaviors[1], plumbing: { protects: "ST-1", reason: "Checks the Node floor before anything else runs." } },
      { behavior: behaviors[2], retire: "Describes a test corpus, not the product." },
    ],
  };
  writeFileSync(join(root, "seed.json"), JSON.stringify(seed, null, 2));
  return seed;
}

// verifies: B-5c75299e
test("outcome seed: the dry run reports and writes nothing; apply refuses seed_incomplete, then writes confirmed records and links, then refuses seed_already_applied", () => {
  const root = workspace();
  const ids = ["one rule.", "two rule.", "three rule.", "four rule."].map((statement, index) =>
    gdd(root, ["behavior", "capture", "--statement", statement], { now: `2026-09-28T10:0${index}:00Z` }).behavior_id);
  seedFile(root, ids);
  assert.equal(gdd(root, ["outcome", "seed", "--from", "seed.json"]).code, "human_authorization_required");
  const before = snapshot(root);
  const dry = gdd(root, ["outcome", "seed", "--from", "seed.json", "--dry-run"]);
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(snapshot(root), before, "the dry run wrote");
  assert.deepEqual(dry.unassigned, [ids[3]]);
  assert.deepEqual(dry.links, { supports: 1, plumbing: 1, retire: 1 });
  assert.deepEqual(dry.proposed_retirements, [{ behavior_id: ids[2], reason: "Describes a test corpus, not the product." }]);
  assert.equal(dry.outcomes[0].outcome_id, outcomeIdFor("Only a named person accepts a goal.", "2026-10-02T00:00:00Z", "outcome seed (fixture)"));
  assert.deepEqual(dry.plumbing_share, [{ area_id: "AREA-goal-lifecycle", supporting: 1, plumbing: 1, plumbing_share: 0.5 }]);
  const incomplete = gdd(root, ["outcome", "seed", "--from", "seed.json", "--approved-by", "Pat Person"]);
  assert.equal(incomplete.code, "seed_incomplete");
  assert.deepEqual(incomplete.details.unassigned, [ids[3]]);
  // Mention the fourth; apply.
  const seed = JSON.parse(readFileSync(join(root, "seed.json"), "utf8"));
  seed.links.push({ behavior: ids[3], supports: ["OUT-001", "ST-1"] });
  writeFileSync(join(root, "seed.json"), JSON.stringify(seed));
  const applied = gdd(root, ["outcome", "seed", "--from", "seed.json", "--approved-by", "Pat Person"]);
  assert.equal(applied.ok, true, JSON.stringify(applied));
  const [out1, st1] = applied.outcomes.map((row) => row.outcome_id);
  for (const id of [out1, st1]) {
    const outcome = record(root, "outcomes", id);
    assert.equal(outcome.status, "confirmed");
    assert.deepEqual(outcome.approvals, [{ action: "seed", approved_by: "Pat Person", at: NOW }]);
    assert.deepEqual(validateAgainst(processRoot, "outcome.schema.json", outcome, "outcome"), []);
  }
  assert.equal(record(root, "outcomes", out1).seed_label, "OUT-001");
  assert.equal(record(root, "areas", "AREA-goal-lifecycle").status, "confirmed");
  assert.deepEqual(record(root, "behaviors", ids[0]).supports, [out1]);
  assert.equal(record(root, "behaviors", ids[1]).plumbing.protects, st1);
  assert.equal(record(root, "behaviors", ids[2]).status, "active", "retirements are never applied by the seed");
  assert.equal(gdd(root, ["outcome", "seed", "--from", "seed.json", "--approved-by", "Pat Person"]).code, "seed_already_applied");
});

// verifies: B-5c75299e
test("outcome seed refuses an invalid file, an unknown label, an unknown or retired behavior", () => {
  const root = workspace();
  const ids = ["one rule.", "two rule.", "three rule."].map((statement, index) =>
    gdd(root, ["behavior", "capture", "--statement", statement], { now: `2026-09-28T10:0${index}:00Z` }).behavior_id);
  const seed = seedFile(root, ids);
  const write = (value) => writeFileSync(join(root, "seed.json"), JSON.stringify(value));
  write({ ...seed, links: [{ behavior: ids[0], supports: ["OUT-001"], retire: "both forms at once here" }] });
  assert.equal(gdd(root, ["outcome", "seed", "--from", "seed.json", "--dry-run"]).code, "seed_invalid");
  write({ ...seed, links: [{ behavior: ids[0], supports: ["OUT-404"] }] });
  assert.equal(gdd(root, ["outcome", "seed", "--from", "seed.json", "--dry-run"]).code, "seed_label_unknown");
  write({ ...seed, links: [{ behavior: "B-ffffffff", supports: ["OUT-001"] }] });
  assert.equal(gdd(root, ["outcome", "seed", "--from", "seed.json", "--dry-run"]).code, "seed_unknown_behavior");
  gdd(root, ["behavior", "remove", "--behavior", ids[0], "--reason", "gone from the app", "--approved-by", "P"]);
  write({ ...seed, links: [{ behavior: ids[0], supports: ["OUT-001"] }] });
  assert.equal(gdd(root, ["outcome", "seed", "--from", "seed.json", "--dry-run"]).code, "seed_behavior_retired");
  writeFileSync(join(root, "seed.json"), "{ not json");
  assert.equal(gdd(root, ["outcome", "seed", "--from", "seed.json", "--dry-run"]).code, "seed_invalid");
  // Schema-invalid shapes refuse by name before any file rule walks them.
  for (const bad of [null, { ...seed, areas: {} }, { ...seed, areas: [null] }, { ...seed, outcomes: {} }, { ...seed, outcomes: [null] }, { ...seed, links: {} }, { ...seed, links: [null] }]) {
    write(bad);
    const result = spawnSync(process.execPath, [controller, "--workspace", root, "--json", "outcome", "seed", "--from", "seed.json", "--dry-run"], { encoding: "utf8" });
    assert.equal(result.status, 1, `${JSON.stringify(bad).slice(0, 40)}: ${result.stderr}`);
    assert.equal(JSON.parse(result.stdout).code, "seed_invalid");
  }
});

// verifies: B-67b1770b
test("readers skip an unreadable outcome and name it; a deciding write refuses outcome_state_unreadable", () => {
  const root = workspace();
  confirmedArea(root);
  const id = confirmed(root, "Only a named person accepts a goal.");
  writeFileSync(join(root, ".gdd/outcomes", "O-00000000.json"), "{ broken");
  const listing = gdd(root, ["outcomes"]);
  assert.equal(listing.ok, true);
  assert.equal(listing.unreadable_outcomes[0].outcome_id, "O-00000000");
  assert.equal(gdd(root, ["behavior", "capture", "--statement", "a rule while the catalog is broken.", "--supports", id]).code, "outcome_state_unreadable");
  assert.equal(gdd(root, ["outcome", "propose", "--statement", "Another outcome while broken.", "--area", "goal-lifecycle"]).code, "outcome_state_unreadable");
});

// verifies: B-67b1770b, B-47de81c7
test("outcome show and outcomes report supporters, plumbing and goals", () => {
  const root = workspace();
  confirmedArea(root);
  const id = confirmed(root, "Only a named person accepts a goal.");
  const s = gdd(root, ["behavior", "capture", "--statement", "goal accept refuses without a name.", "--supports", id]).behavior_id;
  const shown = gdd(root, ["outcome", "show", "--outcome", id]);
  assert.equal(shown.ok, true);
  assert.deepEqual(shown.supporting, [{ id: s, first_line: "goal accept refuses without a name." }]);
  assert.deepEqual(shown.goals, { source: [], in_flight: [] });
  const listing = gdd(root, ["outcomes"]);
  assert.equal(listing.areas[0].outcomes[0].supports, 1);
  assert.equal(gdd(root, ["outcome", "propose", "--statement", "A standing outcome with a source.", "--area", "goal-lifecycle", "--standing", "--source-goal", "GOAL-x"]).code, "no_such_goal");
});

// verifies: B-50bc42bb
test("the schema validator reports maxLength and not violations", () => {
  const schema = { type: "object", not: { required: ["a", "b"] }, properties: { a: { type: "string", maxLength: 3 }, b: { type: "string" } } };
  assert.deepEqual(validate({ a: "abc" }, schema), []);
  assert.match(validate({ a: "abcd" }, schema).join(), /longer than 3/);
  assert.match(validate({ a: "x", b: "y" }, schema).join(), /must not match/);
});

// verifies: B-22b90412
test("no command that returns a behavior record shows a legacy group: amend, remove, report-defect, report-conflict", () => {
  const root = workspace();
  const goal = gdd(root, ["goal", "start", "--title", "Fixture goal", "--outcome", "The fixture outcome holds.", "--success", "The fixture criterion is met.", "--legacy-source", "legacy/x", "--approved-by", "Test Approver"]).goal_id;
  const ids = ["first legacy rule.", "second legacy rule."].map((statement, index) =>
    gdd(root, ["behavior", "capture", "--statement", statement], { now: `2026-09-28T10:0${index}:00Z` }).behavior_id);
  for (const id of ids) {
    const path = join(root, ".gdd/behaviors", `${id}.json`);
    writeFileSync(path, readFileSync(path, "utf8").replace('"applies_to": []', '"group": ["LegacyGroupName"],\n  "applies_to": []'));
  }
  const results = [
    gdd(root, ["behavior", "amend", "--behavior", ids[0], "--statement", "first legacy rule, restated.", "--dry-run"]),
    gdd(root, ["behavior", "remove", "--behavior", ids[0], "--reason", "a preview of retirement", "--dry-run"]),
    gdd(root, ["behavior", "report-defect", "--behavior", ids[0], "--report", "a preview of a defect report", "--dry-run"]),
    gdd(root, ["behavior", "report-conflict", "--behavior", ids[0], "--with", ids[1], "--goal", goal, "--kind", "duplicate", "--report", "a preview of a duplicate between the two", "--dry-run"]),
    gdd(root, ["behavior", "amend", "--behavior", ids[0], "--statement", "first legacy rule, restated for real."]),
    gdd(root, ["behavior", "report-conflict", "--behavior", ids[0], "--with", ids[1], "--goal", goal, "--kind", "duplicate", "--report", "the two rules say the same thing today"]),
    // Retiring one side of an open conflict returns the counterpart too.
    gdd(root, ["behavior", "remove", "--behavior", ids[0], "--reason", "the duplicate side is retired", "--approved-by", "P", "--goal", goal]),
  ];
  assert.ok(results.at(-1).counterparts?.length, "remove returned the conflict counterpart");
  for (const result of results) {
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.doesNotMatch(JSON.stringify(result), /LegacyGroupName/, result.command);
  }
  assert.match(readFileSync(join(root, ".gdd/behaviors", `${ids[0]}.json`), "utf8"), /"group": \["LegacyGroupName"\]/, "still on disk");
});

// verifies: B-5c75299e
test("outcome seed refuses two area keys sharing a slug, and records its approval on an area already confirmed", () => {
  const root = workspace();
  const ids = ["one rule.", "two rule.", "three rule."].map((statement, index) =>
    gdd(root, ["behavior", "capture", "--statement", statement], { now: `2026-09-28T10:0${index}:00Z` }).behavior_id);
  const seed = seedFile(root, ids);
  writeFileSync(join(root, "seed.json"), JSON.stringify({ ...seed, areas: [...seed.areas, { key: "B", slug: "goal-lifecycle", name: "Second area" }] }));
  const clash = gdd(root, ["outcome", "seed", "--from", "seed.json", "--dry-run"]);
  assert.equal(clash.code, "seed_invalid");
  assert.match(clash.details.errors.join(), /slug goal-lifecycle is used twice/);
  confirmedArea(root);
  writeFileSync(join(root, "seed.json"), JSON.stringify(seed));
  assert.equal(gdd(root, ["outcome", "seed", "--from", "seed.json", "--approved-by", "Pat Person"]).ok, true);
  const area = record(root, "areas", "AREA-goal-lifecycle");
  assert.deepEqual(area.approvals.map((row) => row.action), ["confirm", "seed"]);
  assert.equal(area.history.at(-1).action, "seed");
});

// verifies: B-758476b7, B-67b1770b
test("a catalog write never fails after it lands because a sibling goal's state parses but is malformed", () => {
  for (const [label, corrupt] of [
    ["constraints object", (goal) => ({ ...goal, constraints: {} })],
    ["null constraint", (goal) => ({ ...goal, constraints: [null] })],
    ["scope.in object", (goal) => ({ ...goal, scope: { ...(goal.scope || {}), in: {} } })],
  ]) {
    const root = workspace();
    const goal = gdd(root, ["goal", "start", "--title", "Fixture goal", "--outcome", "The fixture outcome holds.", "--success", "The fixture criterion is met.", "--legacy-source", "legacy/x", "--approved-by", "Test Approver"]).goal_id;
    const goalPath = join(root, ".gdd/goals", goal, "goal.json");
    writeFileSync(goalPath, JSON.stringify(corrupt(JSON.parse(readFileSync(goalPath, "utf8")))));
    const run = (args) => spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", "--now", NOW, "--json", ...args], { encoding: "utf8" });
    const captured = run(["behavior", "capture", "--statement", "a rule over src.", "--applies-to", "src/**"]);
    assert.equal(captured.status, 0, `${label}: ${captured.stdout}${captured.stderr}`);
    const id = JSON.parse(captured.stdout).behavior_id;
    const defect = run(["behavior", "report-defect", "--behavior", id, "--report", "the rule is wrong somewhere"]);
    assert.equal(defect.status, 0, `${label}: ${defect.stdout}${defect.stderr}`);
    assert.ok(JSON.parse(defect.stdout).unreadable_goals.some((row) => row.goal_id === goal), label);
    // remove decides on the goals preserving the behavior before it writes:
    // a malformed constraint list refuses by name; otherwise it lands and
    // reports the stale document. Never a crash.
    const removed = run(["behavior", "remove", "--behavior", id, "--reason", "gone from the app", "--approved-by", "P"]);
    assert.notEqual(removed.status, 2, `${label}: ${removed.stderr}`);
    const answer = JSON.parse(removed.stdout);
    if (answer.ok) assert.ok(answer.unreadable_goals.some((row) => row.goal_id === goal), label);
    else assert.equal(answer.code, "goal_state_unreadable", label);
  }
});
