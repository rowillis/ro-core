// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import { reportInvocation, finishFixtureReview } from "./certification-fixture.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acceptancePresentation, decisionExplanation, literal, readableProse, readableResult, referenceRecords, references, responseRecords, workspaceReferences } from "../lib/presentation.mjs";
import { costTotals, renderCostRows } from "../lib/cost.mjs";
import { renderGoal, renderIdea } from "../lib/render.mjs";
import { paths } from "../lib/core.mjs";
import { validateGoal, VALIDATORS } from "../lib/audit.mjs";
import { INPUT_FORMS_STUB, OUTCOME_DELTA_STUB } from "../lib/plans.mjs";
import { validateAgainst } from "../lib/schema.mjs";
import { controller, fixedNow, invoke, anyAttempt, fixture, start, stored } from "./presentation-fixture.mjs";


// verifies: B-1d2d9ff1
test("actual permissions describe active filtered revoked and lifecycle grants under their own goals", t => {
  const root = fixture(t);
  const owners = [start(root, "permission-first", "First permission owner"), start(root, "permission-second", "Second permission owner")];
  for (const [index, owner] of owners.entries()) {
    const action = index ? "Refresh second preview" : "Refresh first preview";
    const grantArgs = ["goal", "preauthorize", "--goal", owner.id, "--action", action, "--environment", "Synthetic", "--limit", "Fixture only", "--recovery", "Delete fixture", "--observability", "Inspect output", "--approved-by", "Fixture human"];
    assert.ok(invoke(root, grantArgs, true).includes(`authorization: ${action} (PAU-0001)`));
    const before = ["goal.json", "graph.json", "events.jsonl"].map(file => readFileSync(join(root, ".gdd/goals", owner.id, file)));
    for (const filter of [[], ["--action", action], ["--action", "Absent permission"]]) {
      const args = ["authorizations", "--goal", owner.id, ...filter];
      const machine = invoke(root, args);
      const text = invoke(root, args, true);
      if (machine.active.length) assert.ok(text.includes(`${action} (PAU-0001) in ${index ? "Second" : "First"} permission owner (${owner.id})`), text);
      assert.deepEqual(invoke(root, args), machine);
    }
    assert.deepEqual(["goal.json", "graph.json", "events.jsonl"].map(file => readFileSync(join(root, ".gdd/goals", owner.id, file))), before);
    const revoked = invoke(root, ["goal", "revoke-authorization", "--goal", owner.id, "--authorization", "PAU-0001", "--reason", "Fixture complete"]);
    assert.equal(revoked.ok, true);
    assert.ok(readableResult(revoked, workspaceReferences(root)).includes(`authorization: ${action} (PAU-0001)`));
    const machine = invoke(root, ["authorizations", "--goal", owner.id]);
    assert.deepEqual(machine.revoked, ["PAU-0001"]);
    assert.ok(invoke(root, ["authorizations", "--goal", owner.id], true).includes(`${action} (PAU-0001)`));
    assert.ok(readFileSync(join(root, ".gdd/goals", owner.id, "goal.md"), "utf8").includes(`${action} (PAU-0001)`));
    assert.deepEqual(invoke(root, ["authorizations", "--goal", owner.id]), machine);
  }
});


// verifies: B-1d2d9ff1
test("actual permissions describe all eight schema optional metadata forms in mixed owner filtered and revoked views", t => {
  const root = fixture(t);
  const owners = [start(root, "optional-first", "First optional owner"), start(root, "optional-second", "Second optional owner")];
  const labels = ["Refresh first optional preview", "Refresh second optional preview"];
  for (const [index, owner] of owners.entries()) {
    const actions = [labels[index], "Keep ordinary permission", "Previously revoked permission"];
    for (const action of actions) assert.equal(invoke(root, ["goal", "preauthorize", "--goal", owner.id, "--action", action, "--environment", "Disposable fixture", "--limit", "Fixture only", "--recovery", "Delete fixture", "--observability", "Inspect fixture", "--approved-by", "Synthetic fixture human"]).ok, true);
    const goalPath = join(root, ".gdd/goals", owner.id, "goal.json");
    const original = stored(root, owner.id, "goal.json");
    for (let mask = 0; mask < 8; mask++) {
      const goal = structuredClone(original);
      const [optional, ordinary, revoked] = goal.authority.preauthorized_actions;
      for (const [bit, key] of ["revoked_at", "revoked_by", "revocation_reason"].entries()) if (!(mask & (1 << bit))) delete optional[key];
      revoked.revoked_at = fixedNow;
      delete revoked.revoked_by;
      delete revoked.revocation_reason;
      assert.deepEqual(validateAgainst(fileURLToPath(new URL("..", import.meta.url)), "goal.schema.json", goal), [], `mask ${mask}`);
      // Only disposable schema fixtures are edited, never repository authority.
      writeFileSync(goalPath, JSON.stringify(goal));
      const snapshots = () => ["goal.json", "graph.json", "events.jsonl", "goal.md"].map(file => readFileSync(join(root, ".gdd/goals", owner.id, file)));
      const before = snapshots();
      for (const action of [null, ...actions, "Absent optional permission"]) {
        const args = ["authorizations", "--goal", owner.id, ...(action === null ? [] : ["--action", action])];
        const active = action === null ? [optional, ordinary] : [optional, ordinary].filter(grant => grant.action === action);
        const expected = { ok: action === null || active.length > 0, command: "authorizations", ...(action !== null && !active.length ? { code: "not_preauthorized" } : {}), goal_id: owner.id, ...(action === null ? {} : { action }), active, revoked: ["PAU-0003"], malformed: [] };
        assert.deepEqual(invoke(root, args), expected);
        const text = invoke(root, args, true);
        for (const grant of active) assert.ok(text.includes(`${grant.action} (${grant.id}) in ${index ? "Second" : "First"} optional owner (${owner.id})`), `mask ${mask}: ${text}`);
        assert.ok(text.includes(`Previously revoked permission (PAU-0003) in ${index ? "Second" : "First"} optional owner (${owner.id})`), text);
        assert.ok(!text.includes(labels[1 - index]), text);
        assert.deepEqual(invoke(root, args), expected);
      }
      assert.deepEqual(snapshots(), before);
    }
  }
});


// verifies: B-1d2d9ff1
test("permission optional fields distinguish absent metadata from unsupported forms and missing descriptions", () => {
  const owner = { id: "GOAL-2026-10-optional-grammar", title: "Optional grammar owner", authority: { preauthorized_actions: [{ id: "PAU-0001", action: "Owning recorded action" }] } };
  const ref = references(referenceRecords(owner));
  const grant = { id: "PAU-0001", action: "Literal DEC-0001", environment: "Fixture", limits: ["PAU-0001"], recovery: "DEC-0001", observability: "./gdd authorizations --json", granted_by: "Fixture human", granted_at: fixedNow };
  const report = { ok: true, command: "authorizations", goal_id: owner.id, active: [grant], revoked: [], malformed: [] };
  for (const key of ["revoked_at", "revoked_by", "revocation_reason"]) for (const value of [null, "Recorded literal PAU-0001"]) {
    const input = { ...report, active: [{ ...grant, [key]: value }] };
    const before = JSON.stringify(input);
    const text = readableResult(input, ref);
    assert.ok(text.includes("Owning recorded action (PAU-0001)"), text);
    assert.ok(text.includes("action: Literal DEC-0001") && text.includes("observability: ./gdd authorizations --json"), text);
    assert.equal(JSON.stringify(input), before);
  }
  for (const action of [undefined, "", null, 42, { title: "Invented" }]) {
    const input = JSON.parse(JSON.stringify({ ...report, active: [{ ...grant, action }] }));
    const source = references(referenceRecords({ ...owner, authority: { preauthorized_actions: [{ id: grant.id, action }] } }));
    assert.ok(readableResult(input, source).includes("Description unavailable (PAU-0001) in Optional grammar owner"));
  }
  const unsupported = [{ ...grant, extra: true }, { ...grant, id: "PAU-1" }, ...["revoked_at", "revoked_by", "revocation_reason"].flatMap(key => [false, 42, [], {}].map(value => ({ ...grant, [key]: value })))];
  for (const key of ["environment", "limits", "recovery", "observability", "granted_by", "granted_at"]) {
    const missing = { ...grant }; delete missing[key]; unsupported.push(missing);
  }
  for (const item of unsupported) assert.ok(!readableResult({ ...report, active: [item] }, ref).includes("Owning recorded action"));
});


// verifies: B-1d2d9ff1
test("permission and reassessment reports use closed envelopes and literal unsupported containers", () => {
  const owner = { id: "GOAL-2026-10-report-owner", title: "Recorded owner" };
  const ref = references(referenceRecords({ ...owner, authority: { preauthorized_actions: [{ id: "PAU-0001", action: "Recorded action" }] } }, { nodes: [{ id: "DEC-0001", type: "decision", attributes: { question: "Recorded question?" } }] }));
  const permission = { ok: true, command: "authorizations", goal_id: owner.id, active: [], revoked: ["PAU-0001"], malformed: [] };
  assert.ok(readableResult(permission, ref).includes("Recorded action (PAU-0001) in Recorded owner"));
  const reassessment = { ok: true, command: "decide reassess", resolved: [], retained: [], assessment_needed: [{ goal_id: owner.id, decision_id: "DEC-0001", action: "decide propose" }], unreadable: [] };
  assert.ok(readableResult(reassessment, ref).includes("Recorded question? (DEC-0001) in Recorded owner"));
  for (const value of [null, "PAU-0001", [{ id: "PAU-0001", action: "Invented", extra: true }], ["PAU-0001", 42]]) {
    const text = readableResult({ ...permission, active: value, revoked: value }, ref);
    assert.ok(!text.includes("Recorded action"), text);
  }
  for (const row of [{ goal_id: owner.id, decision_id: "DEC-0001", action: "decide propose", extra: true }, { goal_id: owner.id, decision_id: "DEC-0001", action: "joined DEC-0001 prose" }]) {
    assert.ok(!readableResult({ ...reassessment, assessment_needed: [row] }, ref).includes("Recorded question?"));
  }
  const arbitrary = readableResult({ command: "extension", active: [{ id: "PAU-0001", action: "Literal DEC-0001" }], revoked: [{ id: "PAU-0001", title: "Invented" }], assessment_needed: reassessment.assessment_needed, attributes: reassessment }, ref);
  assert.ok(!arbitrary.includes("Recorded action") && !arbitrary.includes("Recorded question?"), arbitrary);
  assert.ok(!arbitrary.includes("Invented (PAU-0001)"), arbitrary);
  const lifecycle = { command: "goal.preauthorized", goal_id: owner.id, event: { type: "goal.preauthorized", goal_id: owner.id, payload: { authorization: "PAU-0001", action: "Recorded action", granted_by: "Fixture" } } };
  assert.ok(readableResult(lifecycle, ref).includes("authorization: Recorded action (PAU-0001)"));
  assert.ok(!readableResult({ ...lifecycle, event: { ...lifecycle.event, payload: { ...lifecycle.event.payload, extra: "Unsupported" } } }, ref).includes("authorization: Recorded action (PAU-0001)"));
  assert.ok(!readableResult({ ...lifecycle, event: { ...lifecycle.event, goal_id: "GOAL-2026-10-other" } }, ref).includes("authorization: Recorded action (PAU-0001)"));
});


// verifies: B-1d2d9ff1
test("reassessment optional producer rows keep structural subjects and literal reasons", () => {
  const goal = { id: "GOAL-2026-10-optional-reassessment", title: "Optional reassessment owner" };
  const ref = references(referenceRecords(goal, { nodes: [{ id: "DEC-0001", type: "decision", attributes: { question: "Keep the original request?" } }, { id: "PROP-0001", title: "Recorded proposal" }] }));
  const row = { goal_id: goal.id, decision_id: "DEC-0001" };
  const report = { ok: true, command: "decide reassess", resolved: [], retained: [], assessment_needed: [], unreadable: [] };
  const forms = [
    ["assessment_needed", { ...row, action: "decide propose" }],
    ...[undefined, "PROP-0001"].flatMap(proposal => [undefined, "Literal DEC-0001 ./gdd proposal assess --json"].map(reason => ["assessment_needed", JSON.parse(JSON.stringify({ ...row, action: "proposal assess", proposal_id: proposal, reason }))])),
    ...[false, true].map(applied => ["resolved", { ...row, proposal_id: "PROP-0001", applied }]),
    ...["outcome_scope", "destructive_irreversible", "trust_regulated_data", "breaking"].map(effect => ["retained", { ...row, proposal_id: "PROP-0001", effects: [effect] }]),
    ...[undefined, "DEC-0001"].map(decision => ["unreadable", JSON.parse(JSON.stringify({ goal_id: goal.id, decision_id: decision, reason: "Literal DEC-0001 ./gdd status --json" }))])
  ];
  for (const [category, item] of forms) {
    const input = { ...report, [category]: [item] };
    const before = JSON.stringify(input);
    const text = readableResult(input, ref);
    assert.ok(text.includes(`Optional reassessment owner (${goal.id})`), text);
    if (item.decision_id) assert.ok(text.includes("Keep the original request? (DEC-0001) in Optional reassessment owner"), text);
    if (item.proposal_id) assert.ok(text.includes("Recorded proposal (PROP-0001) in Optional reassessment owner"), text);
    if (item.reason) assert.ok(text.includes(`reason: ${item.reason}`), text);
    assert.equal(JSON.stringify(input), before);
    for (const bad of [{ ...item, extra: true }, { ...item, goal_id: "GOAL-malformed" }, { ...item, reason: {} }]) assert.ok(!readableResult({ ...report, [category]: [bad] }, ref).includes("Optional reassessment owner ("));
  }
});


// verifies: B-1d2d9ff1
test("actual reassessment separates repeated decisions and preserves literal request and command bodies", t => {
  const root = fixture(t);
  const owners = [start(root, "decision-first", "First decision owner"), start(root, "decision-second", "Second decision owner")];
  const questions = ["First recorded question?", "Second recorded question?"];
  for (const [i, owner] of owners.entries()) assert.equal(invoke(root, ["decide", "request", "--goal", owner.id, "--question", questions[i], "--trigger", "material_intent_change", "--option", "Keep", "--option", "Discard"]).ok, true);
  const args = ["decide", "reassess", "--dry-run"];
  const snapshots = () => owners.flatMap(owner => ["goal.json", "graph.json", "events.jsonl"].map(file => readFileSync(join(root, ".gdd/goals", owner.id, file))));
  const before = snapshots();
  const machine = invoke(root, args);
  assert.deepEqual(machine.assessment_needed.map(row => row.decision_id), ["DEC-0001", "DEC-0001"]);
  const text = invoke(root, args, true);
  for (const [i, owner] of owners.entries()) assert.ok(text.includes(`${questions[i]} (DEC-0001) in ${i ? "Second" : "First"} decision owner (${owner.id})`), text);
  assert.deepEqual(invoke(root, args), machine);
  assert.deepEqual(snapshots(), before);
});


// verifies: B-1d2d9ff1
test("report source fallbacks preserve owners and never use graph permission titles or arbitrary source fields", t => {
  const root = fixture(t);
  const first = start(root, "source-first", "First source owner");
  const second = start(root, "source-second", "Second source owner");
  const permission = { ok: true, command: "authorizations", goal_id: first.id, active: [], revoked: ["PAU-0001"], malformed: [] };
  const reassessment = { ok: true, command: "decide reassess", resolved: [], retained: [], assessment_needed: [{ goal_id: first.id, decision_id: "DEC-0001", action: "decide propose" }, { goal_id: second.id, decision_id: "DEC-0001", action: "decide propose" }], unreadable: [] };
  // Only disposable optional-label sources are seeded; these are not authority grants.
  for (const action of [undefined, "", 42, { title: "Invented" }]) {
    const goal = stored(root, first.id, "goal.json");
    goal.authority.preauthorized_actions = [{ id: "PAU-0001", action, statement: "Invented statement", title: "Invented title" }];
    writeFileSync(join(root, ".gdd/goals", first.id, "goal.json"), JSON.stringify(goal));
    const graph = stored(root, first.id);
    graph.nodes.push({ id: "PAU-0001", title: "Invented graph action" });
    writeFileSync(join(root, ".gdd/goals", first.id, "graph.json"), JSON.stringify(graph));
    const text = readableResult(permission, workspaceReferences(root));
    assert.ok(text.includes(`Description unavailable (PAU-0001) in First source owner (${first.id})`), text);
    assert.ok(text.includes("goal.json authority.preauthorized\\_actions: no usable description recorded"), text);
    assert.ok(!text.includes("Invented"), text);
  }
  for (const value of [null, {}, "unsupported"]) {
    const goal = stored(root, first.id, "goal.json");
    goal.authority.preauthorized_actions = value;
    writeFileSync(join(root, ".gdd/goals", first.id, "goal.json"), JSON.stringify(goal));
    assert.ok(readableResult(permission, workspaceReferences(root)).includes("goal.json authority.preauthorized\\_actions: record unavailable"));
  }
  for (const question of [undefined, "", 42, { question: "Invented" }]) {
    for (const owner of [first, second]) {
      const graph = stored(root, owner.id);
      graph.nodes = [{ id: "DEC-0001", type: "decision", attributes: { question, summary: "Invented" } }];
      writeFileSync(join(root, ".gdd/goals", owner.id, "graph.json"), JSON.stringify(graph));
    }
    const text = readableResult(reassessment, workspaceReferences(root));
    for (const owner of [first, second]) assert.ok(text.includes(`.gdd/goals/${owner.id}/graph.json: no usable description recorded`), text);
    assert.ok(!text.includes("Invented"), text);
  }
  const foreign = stored(root, first.id, "goal.json");
  foreign.id = second.id;
  foreign.title = "Foreign owner title";
  writeFileSync(join(root, ".gdd/goals", first.id, "goal.json"), JSON.stringify(foreign));
  const foreignText = readableResult(permission, workspaceReferences(root));
  assert.ok(!foreignText.includes("Foreign owner title"), foreignText);
  assert.ok(foreignText.includes(`in Description unavailable (${first.id})`), foreignText);
  for (const owner of [first, second]) for (const file of ["goal.json", "graph.json"]) rmSync(join(root, ".gdd/goals", owner.id, file));
  for (const unreadable of [false, true]) {
    if (unreadable) for (const owner of [first, second]) for (const file of ["goal.json", "graph.json"]) writeFileSync(join(root, ".gdd/goals", owner.id, file), "{");
    const before = readdirSync(join(root, ".gdd/goals", first.id));
    const ref = workspaceReferences(root);
    const text = readableResult(reassessment, ref);
    for (const owner of [first, second]) assert.ok(text.includes(`Description unavailable (DEC-0001) in Description unavailable (${owner.id}) — .gdd/goals/${owner.id}/graph.json: record unavailable`), text);
    assert.ok(readableResult(permission, ref).includes(`.gdd/goals/${first.id}/goal.json authority.preauthorized\\_actions: record unavailable`));
    assert.deepEqual(readdirSync(join(root, ".gdd/goals", first.id)), before);
    const args = ["decide", "reassess", "--dry-run"];
    const machine = invoke(root, args);
    assert.equal(machine.ok, true, JSON.stringify(machine));
    assert.deepEqual(machine.unreadable.map(row => row.goal_id), [first.id, second.id]);
    const actual = invoke(root, args, true);
    for (const owner of [first, second]) assert.ok(actual.includes(`goal id: Description unavailable (${owner.id}) — .gdd/goals/${owner.id}/goal.json`), actual);
    assert.deepEqual(invoke(root, args), machine);
  }
});


// verifies: B-1d2d9ff1
test("actual permission action bodies and reassessment reason fields stay literal", t => {
  const root = fixture(t);
  const owner = start(root, "literal-permissions", "Literal permission owner");
  const action = 'Refresh "DEC-0001" `PAU-0001` ./gdd authorizations --json';
  const escaped = 'Refresh "DEC-0001" \\`PAU-0001\\` ./gdd authorizations --json';
  assert.equal(invoke(root, ["goal", "preauthorize", "--goal", owner.id, "--action", action, "--environment", "Fixture", "--limit", "PAU-0001", "--recovery", "DEC-0001", "--observability", "./gdd status --json", "--approved-by", "Fixture human"]).ok, true);
  const args = ["authorizations", "--goal", owner.id];
  const machine = invoke(root, args);
  const text = invoke(root, args, true);
  assert.ok(text.includes(`${escaped} (PAU-0001)`), text);
  assert.ok(text.includes(`action: ${escaped}`), text);
  assert.ok(text.includes("recovery: DEC-0001") && text.includes("observability: ./gdd status --json"), text);
  assert.deepEqual(invoke(root, args), machine);
  // Corrupt only optional description data in the disposable source, retaining
  // the actual producer's complete grant record and exact read semantics.
  for (const description of [undefined, "", null, 42, { title: "Invented action" }]) {
    const goal = stored(root, owner.id, "goal.json");
    goal.authority.preauthorized_actions[0].action = description;
    writeFileSync(join(root, ".gdd/goals", owner.id, "goal.json"), JSON.stringify(goal));
    const before = readFileSync(join(root, ".gdd/goals", owner.id, "goal.json"));
    const malformed = invoke(root, args);
    const readable = invoke(root, args, true);
    assert.ok(readable.includes(`Description unavailable (PAU-0001) in Literal permission owner (${owner.id})`), readable);
    assert.ok(!readable.includes("Invented action (PAU-0001)"), readable);
    assert.deepEqual(invoke(root, args), malformed);
    assert.deepEqual(readFileSync(join(root, ".gdd/goals", owner.id, "goal.json")), before);
  }
  const result = { ok: true, command: "decide reassess", resolved: [], retained: [], assessment_needed: [{ goal_id: owner.id, decision_id: "DEC-0001", action: "proposal assess", reason: 'Original "DEC-0001" `PAU-0001` ./gdd status --json' }], unreadable: [{ goal_id: owner.id, reason: 'Unreadable "DEC-0001" `PAU-0001`' }] };
  const before = JSON.stringify(result);
  const display = readableResult(result, workspaceReferences(root));
  assert.ok(display.includes('reason: Original "DEC-0001" \\`PAU-0001\\` ./gdd status --json'), display);
  assert.ok(display.includes('reason: Unreadable "DEC-0001" \\`PAU-0001\\`'), display);
  assert.equal(JSON.stringify(result), before);
});


// verifies: B-1d2d9ff1
test("actual replacement listings describe both goal directions and the scalar behavior successor", t => {
  const root = fixture(t);
  const old = start(root, "old-goal", "First recorded goal");
  assert.equal(invoke(root, ["goal", "cancel", "--goal", old.id, "--reason", "Synthetic replacement", "--approved-by", "Synthetic fixture human"]).ok, true);
  const next = start(root, "next-goal", "Replacement recorded goal", ["--supersedes", old.id]);
  const first = invoke(root, ["behavior", "capture", "--statement", "First obsolete synthetic rule", "--applies-to", "fixture.mjs"]);
  const replacement = invoke(root, ["behavior", "capture", "--statement", "Replacement synthetic rule", "--applies-to", "fixture.mjs"]);
  assert.equal(invoke(root, ["behavior", "remove", "--behavior", first.behavior_id, "--superseded-by", replacement.behavior_id, "--reason", "Synthetic replacement", "--approved-by", "Synthetic fixture human"]).ok, true);
  const machine = invoke(root, ["goals", "--history"]);
  assert.deepEqual(machine.goals.find(row => row.id === old.id).superseded_by, [next.id]);
  assert.deepEqual(machine.goals.find(row => row.id === next.id).supersedes, [old.id]);
  const before = [old.id, next.id].map(id => ["goal.json", "graph.json", "events.jsonl"].map(file => readFileSync(join(root, ".gdd/goals", id, file))));
  const text = invoke(root, ["goals", "--history"], true);
  assert.ok(text.includes(`supersedes: 1\n        item: First recorded goal (${old.id})`), text);
  assert.ok(text.includes(`superseded by: 1\n        item: Replacement recorded goal (${next.id})`), text);
  for (const flags of [["--full"], ["--behavior", first.behavior_id]]) {
    const listing = invoke(root, ["behaviors", ...flags]);
    assert.ok(invoke(root, ["behaviors", ...flags], true).includes(`superseded by: Replacement synthetic rule (${replacement.behavior_id})`), JSON.stringify(listing));
  }
  assert.deepEqual(invoke(root, ["goals", "--history"]), machine);
  assert.deepEqual([old.id, next.id].map(id => ["goal.json", "graph.json", "events.jsonl"].map(file => readFileSync(join(root, ".gdd/goals", id, file)))), before);
});


// verifies: B-1d2d9ff1
test("actual conflicts describe both statements and the reporting goal in bug and behavior views", t => {
  const root = fixture(t);
  const goal = start(root, "conflict-owner", "Recorded conflict owner");
  const first = invoke(root, ["behavior", "capture", "--statement", "The synthetic widget is blue", "--applies-to", "fixture.mjs"]);
  const second = invoke(root, ["behavior", "capture", "--statement", "The synthetic widget is red", "--applies-to", "fixture.mjs"]);
  const body = `${goal.id} "${first.behavior_id}" \`${second.behavior_id}\` ./gdd bugs --json`;
  const reported = invoke(root, ["behavior", "report-conflict", "--behavior", first.behavior_id, "--with", second.behavior_id, "--kind", "contradiction", "--report", body, "--goal", goal.id]);
  assert.equal(reported.ok, true, JSON.stringify(reported));
  const before = [first.behavior_id, second.behavior_id].map(id => readFileSync(join(root, ".gdd/behaviors", id + ".json")));
  const bugs = invoke(root, ["bugs"]);
  assert.deepEqual(bugs.conflicts[0].behaviors, [first.behavior_id, second.behavior_id].sort());
  assert.equal(bugs.conflicts[0].goal_id, goal.id);
  assert.equal(bugs.conflicts[0].report, body);
  for (const args of [["bugs"], ["behaviors", "--full"], ["behaviors", "--behavior", first.behavior_id], ["behaviors", "--goal", goal.id]]) {
    const text = invoke(root, args, true);
    if (args[0] === "bugs") {
      for (const [id, statement] of [[first.behavior_id, "The synthetic widget is blue"], [second.behavior_id, "The synthetic widget is red"]]) assert.ok(text.includes(`item: ${statement} (${id})`), text);
    } else if (!args.includes("--goal")) assert.ok(text.includes(`with: The synthetic widget is red (${second.behavior_id})`), text);
    if (!args.includes("--goal")) {
      assert.ok(text.includes(`goal id: Recorded conflict owner (${goal.id})`), text);
      assert.ok(text.includes(`report: ${literal(body)}`), text);
    }
  }
  assert.deepEqual(invoke(root, ["bugs"]), bugs);
  assert.deepEqual([first.behavior_id, second.behavior_id].map(id => readFileSync(join(root, ".gdd/behaviors", id + ".json"))), before);
});


// verifies: B-1d2d9ff1
test("replacement and conflict grammar retains malformed forms unknown containers and literal bodies", () => {
  const goal = { id: "GOAL-2026-10-owner", title: "Actual structural owner" };
  const next = { id: "GOAL-2026-10-next", title: "Replacement <goal>" };
  const behavior = { id: "B-0123abcd", statement: "Replacement `rule`" };
  const missing = "B-ffffffff";
  const body = `${goal.id} "${behavior.id}" \`${behavior.id}\` ./gdd bugs --json`;
  const ref = references([{ item: goal }, { item: next }, { item: behavior }, { item: { id: missing, unavailable: "missing optional source" }, source: "synthetic behavior catalog" }]);
  const result = { command: "bugs", goal_id: goal.id, goals: [{ id: goal.id, supersedes: [next.id], superseded_by: [next.id] }],
    behaviors: [{ id: behavior.id, superseded_by: missing, conflicts: [{ with: missing, goal_id: goal.id, report: body }] }],
    conflicts: [{ behaviors: [behavior.id, missing], goal_id: goal.id, report: body }],
    unknown: { superseded_by: behavior.id, conflicts: [{ with: behavior.id, goal_id: goal.id }] },
    attributes: { superseded_by: behavior.id }, history: [{ conflicts: [{ with: behavior.id }] }], run: body, summary: body };
  const before = JSON.stringify(result);
  const text = readableResult(result, ref);
  assert.ok(text.includes(`item: ${literal(next.title)} (${next.id})`), text);
  assert.ok(text.includes(`item: ${literal(behavior.statement)} (${behavior.id})`), text);
  assert.ok(text.includes(`with: Description unavailable (${missing}) — synthetic behavior catalog: missing optional source`), text);
  assert.ok(text.includes(`superseded by: Description unavailable (${missing}) — synthetic behavior catalog: missing optional source`), text);
  assert.ok(text.includes(`goal id: Actual structural owner (${goal.id})`));
  assert.ok(text.includes(`report: ${literal(body)}`));
  assert.ok(text.includes(`summary: ${literal(body)}`));
  assert.ok(text.includes(`run: ${body}`));
  assert.ok(text.includes(`unknown:\n    superseded by: ${behavior.id}`));
  assert.deepEqual(JSON.parse(text.split("```json\n")[1].split("\n```\n")[0]), result.attributes);
  assert.equal(JSON.stringify(result), before);
  for (const value of [behavior.id, { id: behavior.id }, [[behavior.id]], [behavior.id, { id: behavior.id }], null]) {
    const malformed = readableResult({ conflicts: value }, ref);
    assert.ok(!malformed.includes(`(${behavior.id})`), malformed);
  }
  for (const value of [{ behaviors: { id: behavior.id } }, { behaviors: [[behavior.id]] }, { behaviors: [behavior.id, "UNKNOWN-0001"] }, { with: next.id }, { with: { id: behavior.id } }]) {
    const malformed = readableResult({ conflicts: [value] }, ref);
    assert.ok(!malformed.includes(`(${behavior.id})`), malformed);
    assert.ok(!malformed.includes(`(${next.id})`), malformed);
  }
  for (const key of ["supersedes", "superseded_by"]) for (const value of [{ id: next.id }, [[next.id]], [next.id, "UNKNOWN-0001"], true, "GOAL-2026-10-next/path"]) {
    assert.ok(!readableResult({ [key]: value }, ref).includes(`(${next.id})`), JSON.stringify(value));
  }
});


// verifies: B-1d2d9ff1, B-9af66546, B-67003c84
test("actual human waiver close report describes its decision and retains literal history and acceptance", t => {
  const root = fixture(t);
  assert.equal(spawnSync("git", ["init", root]).status, 0);
  assert.equal(invoke(root, ["autonomy", "enable", "--approved-by", "Synthetic fixture human"]).ok, true);
  const goal = start(root, "waiver-report", "Synthetic waiver owner", ["--autonomous"]);
  assert.equal(invoke(root, ["behavior", "amend", "--behavior", goal.behavior, "--resolves-defect"]).ok, true);
  const body = 'DEC-0001 "DEC-0001" `DEC-0001` ./gdd bugs --json';
  const finding = invoke(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goal.id, "--classification", "risk", "--summary", body]);
  const requested = invoke(root, ["decide", "request", "--goal", goal.id, "--trigger", "risk_acceptance_or_control_waiver", "--question", "Accept the synthetic clock uncertainty?", "--option", "waive", "--option", "fix"]);
  assert.equal(requested.ok, true, JSON.stringify(requested));
  const decision = requested.event.payload.node_id;
  assert.equal(invoke(root, ["decide", "answer", "--goal", goal.id, "--node", decision, "--choice", "waive", "--rationale", "Synthetic fixture only", "--approved-by", "Synthetic fixture human"]).ok, true);
  const waived = invoke(root, ["finding", "waive", "--goal", goal.id, "--node", finding.event.payload.node_id, "--decision", decision, "--approved-by", "Synthetic fixture human"]);
  assert.equal(waived.ok, true, JSON.stringify(waived));
  assert.equal(waived.event.payload.decision_id, decision);
  for (const [subject, kind] of [["SC-0001", "test"], [goal.id, "certification"], [goal.id, "independent_review"]]) {
    const recorded = invoke(root, ["evidence", "record", "--goal", goal.id, "--subject", subject, "--kind", kind, "--verdict", "pass", "--summary", "Synthetic fixture only", ...(kind === "certification" ? ["--producer", "fixture", "--certifier", "Synthetic reviewer", "--manual", "--basis", "verified", "--approved-by", "Synthetic fixture human"] : [])]);
    assert.equal(recorded.ok, true, JSON.stringify(recorded));
  }
  const closed = invoke(root, ["goal", "close", "--goal", goal.id]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.autonomy_report.counts, { decisions: 0, waivers: 1, amendments: 0, escalations: 1, findings: 1 });
  const report = readFileSync(join(root, ".gdd/goals", goal.id, "autonomy-report.md"), "utf8");
  if (process.env.PRESENTATION_CAPTURE) appendFileSync(process.env.PRESENTATION_CAPTURE, `${JSON.stringify({ artifact: "waiver autonomy-report.md" })}\n${report}\n`);
  assert.ok(report.includes(`by Synthetic fixture human: under Accept the synthetic clock uncertainty? (${decision}) in Synthetic waiver owner (${goal.id})`), report);
  assert.ok(report.includes(literal(body)), report);
  // Closed findings keep the existing condensed history row; the report holds waiver authority.
  assert.ok(readFileSync(join(root, ".gdd/goals", goal.id, "goal.md"), "utf8").includes(`(${finding.event.payload.node_id})** — waived`));
  const before = ["goal.json", "graph.json", "events.jsonl"].map(file => readFileSync(join(root, ".gdd/goals", goal.id, file)));
  const review = invoke(root, ["status", "--goal", goal.id]).before_you_accept;
  assert.ok(invoke(root, ["status", "--goal", goal.id], true).includes(review.text));
  assert.deepEqual(["goal.json", "graph.json", "events.jsonl"].map(file => readFileSync(join(root, ".gdd/goals", goal.id, file))), before);
  const accepted = invoke(root, ["goal", "accept", "--goal", goal.id, "--approved-by", "Synthetic fixture human", "--reviewed", review.digest]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.ok(stored(root, goal.id).nodes.some(node => node.id === finding.event.payload.node_id && node.status === "waived"));
  const events = readFileSync(join(root, ".gdd/goals", goal.id, "events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(events.find(event => event.type === "finding.waived"), waived.event);
  assert.equal(events.find(event => event.type === "goal.accepted").payload.reviewed, review.digest);
});


// verifies: B-1d2d9ff1
test("actual inventory sibling displays describe defect claims origins dashboard tasks and preservation evidence", t => {
  const root = fixture(t);
  const rule = invoke(root, ["behavior", "capture", "--statement", "The fixture retains a stable rule", "--applies-to", "fixture.mjs"]);
  const goal = start(root, "inventory-siblings", "Inventory sibling owner", ["--preserves", rule.behavior_id]);
  const work = invoke(root, ["work", "add", "--goal", goal.id, "--title", "Check the actual sibling views", "--satisfies", "SC-0001"]);
  assert.equal(work.ok, true, JSON.stringify(work));
  assert.equal(invoke(root, ["evidence", "record", "--goal", goal.id, "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "Synthetic preservation observation"]).ok, true);
  const views = [
    [["bugs"], `behavior id: Synthetic defect for inventory-siblings (${goal.behavior})`, `item: Inventory sibling owner (${goal.id})`],
    [["goals"], `defect behavior id: Synthetic defect for inventory-siblings (${goal.behavior})`],
    [["dashboard", "--goal", goal.id], `Check the actual sibling views (${work.event.payload.node_id}) in Inventory sibling owner (${goal.id})`],
    [["queue"], `item: Inventory sibling owner (${goal.id})`],
    [["behaviors", "--applies-to", "fixture.mjs"], `The fixture retains a stable rule (${rule.behavior_id})`],
    [["behaviors", "--behavior", rule.behavior_id], `goal id: Inventory sibling owner (${goal.id})`, "constraint id: The fixture retains a stable rule (CON-0001) in Inventory sibling owner"],
    [["audit", "--behavior-evidence", "--goal", goal.id], `goal id: Inventory sibling owner (${goal.id})`, "evidence id: test pass for CON-0001 (EVD-0001) in Inventory sibling owner"],
    [["audit", "--outcomes"], `item: The fixture retains a stable rule (${rule.behavior_id})`],
  ];
  const before = ["goal.json", "graph.json", "events.jsonl"].map(file => readFileSync(join(root, ".gdd/goals", goal.id, file)));
  for (const [args, ...expected] of views) {
    const machine = invoke(root, args);
    assert.equal(machine.ok, true, JSON.stringify(machine));
    const text = invoke(root, args, true);
    for (const fragment of expected) assert.ok(text.includes(fragment), `${args.join(" ")}\n${text}`);
    assert.deepEqual(invoke(root, args), machine);
  }
  assert.deepEqual(["goal.json", "graph.json", "events.jsonl"].map(file => readFileSync(join(root, ".gdd/goals", goal.id, file))), before);
});


// verifies: B-1d2d9ff1
test("actual anchor proposals and missing replacement sources use descriptions or known-source fallbacks", t => {
  const root = fixture(t);
  assert.equal(spawnSync("git", ["init", root]).status, 0);
  writeFileSync(join(root, "fixture.mjs"), "export function fixtureReport() { return 'fixture report'; }\n");
  assert.equal(spawnSync("git", ["-C", root, "add", "fixture.mjs"]).status, 0);
  const rule = invoke(root, ["behavior", "capture", "--statement", "The fixture report retains its source", "--applies-to", "fixture.mjs"]);
  assert.equal(rule.ok, true, JSON.stringify(rule));
  const machine = invoke(root, ["anchors", "propose", "--path", "fixture.mjs"]);
  assert.ok(machine.unclassified[0].candidates.some(row => row.behavior_id === rule.behavior_id), JSON.stringify(machine));
  const text = invoke(root, ["anchors", "propose", "--path", "fixture.mjs"], true);
  assert.ok(text.includes(`behavior id: The fixture report retains its source (${rule.behavior_id})`), text);
  const first = invoke(root, ["behavior", "capture", "--statement", "The old synthetic report is retired", "--applies-to", "fixture.mjs"]);
  assert.equal(invoke(root, ["behavior", "remove", "--behavior", first.behavior_id, "--superseded-by", rule.behavior_id, "--reason", "Synthetic replacement display check", "--approved-by", "Synthetic fixture human"]).ok, true);
  // Deleting only the optional replacement description is a disposable negative control.
  rmSync(join(root, ".gdd/behaviors", rule.behavior_id + ".json"));
  const missing = invoke(root, ["behaviors", "--full"], true);
  assert.ok(missing.includes(`superseded by: Description unavailable (${rule.behavior_id}) — .gdd/behaviors/${rule.behavior_id}.json: record unavailable`), missing);
  const path = join(root, ".gdd/behaviors", rule.behavior_id + ".json");
  writeFileSync(path, "{");
  const unreadable = invoke(root, ["behaviors", "--full"], true);
  assert.ok(unreadable.includes(`superseded by: Description unavailable (${rule.behavior_id}) — ${literal(path.replaceAll("\\", "/"))}:`), unreadable);
});


// verifies: B-1d2d9ff1
test("actual outcome retirement conflict resolution and supporting views use structural references", t => {
  const root = fixture(t);
  const area = invoke(root, ["area", "propose", "--name", "Synthetic inventory area"]);
  assert.equal(area.ok, true, JSON.stringify(area));
  assert.equal(invoke(root, ["area", "confirm", "--area", area.area_id, "--approved-by", "Synthetic fixture human"]).ok, true);
  const old = invoke(root, ["outcome", "propose", "--area", area.area_id, "--statement", "The fixture shows its old outcome"]);
  const next = invoke(root, ["outcome", "propose", "--area", area.area_id, "--statement", "The fixture shows its replacement outcome"]);
  assert.equal(old.ok, true, JSON.stringify(old));
  assert.equal(next.ok, true, JSON.stringify(next));
  const retire = invoke(root, ["outcome", "retire", "--outcome", old.outcome_id, "--superseded-by", next.outcome_id, "--reason", "Synthetic replacement for display checks"]);
  assert.equal(retire.ok, true, JSON.stringify(retire));
  assert.ok(readableResult(retire, workspaceReferences(root)).includes(`superseded by: The fixture shows its replacement outcome (${next.outcome_id})`));
  assert.ok(invoke(root, ["outcome", "show", "--outcome", old.outcome_id], true).includes(`superseded by: The fixture shows its replacement outcome (${next.outcome_id})`));
  const first = invoke(root, ["behavior", "capture", "--statement", "The synthetic linked widget is blue", "--applies-to", "fixture.mjs", "--supports", next.outcome_id]);
  const second = invoke(root, ["behavior", "capture", "--statement", "The synthetic linked widget is red", "--applies-to", "fixture.mjs", "--supports", next.outcome_id]);
  const goal = start(root, "resolved-conflict-owner", "Resolved conflict owner");
  assert.equal(invoke(root, ["behavior", "report-conflict", "--behavior", first.behavior_id, "--with", second.behavior_id, "--kind", "contradiction", "--goal", goal.id, "--report", "Synthetic conflict for the structural display audit"]).ok, true);
  const resolved = invoke(root, ["behavior", "amend", "--behavior", second.behavior_id, "--statement", "The synthetic linked widget is blue when selected", "--resolves-conflict", first.behavior_id, "--goal", goal.id]);
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  const text = readableResult(resolved, workspaceReferences(root));
  assert.ok(text.includes(`resolved by goal: Resolved conflict owner (${goal.id})`), text);
  assert.ok(text.includes(`with: The synthetic linked widget is blue (${first.behavior_id})`), text);
  const show = invoke(root, ["outcome", "show", "--outcome", next.outcome_id], true);
  assert.ok(show.includes(`The synthetic linked widget is blue (${first.behavior_id})`), show);
  const grouped = invoke(root, ["behaviors", "--applies-to", "fixture.mjs"], true);
  assert.ok(grouped.includes(`outcome id: The fixture shows its replacement outcome (${next.outcome_id})`), grouped);
  const brief = invoke(root, ["certify", "brief", "--goal", goal.id], true);
  assert.ok(brief.includes(`The synthetic linked widget is blue (${first.behavior_id}) / The synthetic linked widget is blue when selected (${second.behavior_id})`) || brief.includes(`The synthetic linked widget is blue when selected (${second.behavior_id}) / The synthetic linked widget is blue (${first.behavior_id})`), brief);
});


// verifies: B-1d2d9ff1
test("inventory array containers reject unknown shapes and keep body and owner controls", () => {
  const goal = { id: "GOAL-2026-10-array-owner", title: "Actual array owner" };
  const work = { id: "WORK-0001", title: "Actual array work", goal_id: goal.id };
  const body = 'WORK-0001 "WORK-0001" `WORK-0001` ./gdd status --json';
  const ref = references(referenceRecords(goal, { nodes: [work] }));
  const containers = ["defects", "stale_behaviors", "peels", "tasks", "anchored", "reaching", "preserving_goals", "regression_findings", "carried_findings", "behavior_evidence", "by_outcome", "unsupported_outcomes", "single_support_outcomes", "proposed_outcomes", "proposed_areas", "emitted", "slices", "work_rows", "not_inherited", "dropped_callouts", "constraints_not_inherited", "unkept_forecast", "deferred_behavior_work", "dropped_promises", "also_governing", "exclusions", "unclassified", "unanchored", "candidates", "dangling"];
  for (const name of containers) {
    // This exercises the accepted presentation record shape, not reachability of WORK in every command.
    const result = { command: "status", [name]: [{ ...work, summary: body }], unknown: { [name]: [{ ...work, title: "Invented extension" }] } };
    const before = JSON.stringify(result);
    const text = readableResult(result, ref);
    assert.ok(text.includes("Actual array work (WORK-0001) in Actual array owner"), name);
    assert.ok(text.includes(`summary: ${literal(body)}`), name);
    assert.ok(text.includes("id: WORK-0001"), name);
    assert.ok(!responseRecords(result).some(row => row.item.title === "Invented extension"), name);
    assert.equal(JSON.stringify(result), before);
    for (const value of [work, work.id, [[work]], [work, null], [work.id], { extra: work }]) {
      const malformed = { [name]: value };
      assert.equal(responseRecords(malformed).length, 0, `${name}: ${JSON.stringify(value)}`);
      assert.ok(!readableResult(malformed, ref).includes("(WORK-0001)"), `${name}: ${JSON.stringify(value)}`);
    }
  }
});


// verifies: B-1d2d9ff1
test("actual plan lists and idea plan pointers describe file identities without touching authored sections", t => {
  const root = fixture(t);
  const idea = invoke(root, ["idea", "capture", "--title", "Synthetic structural idea", "--need", "People need to read actual plan pointers"]);
  assert.equal(idea.ok, true, JSON.stringify(idea));
  const plan = invoke(root, ["idea", "to-plan", "--idea", idea.idea_id, "--name", "synthetic structural plan"]);
  assert.equal(plan.ok, true, JSON.stringify(plan));
  const body = `${idea.idea_id} "${idea.idea_id}" \`${idea.idea_id}\` ./gdd plans --json`;
  const path = join(root, plan.plan);
  writeFileSync(path, readFileSync(path, "utf8").replace(/## Workflows\n/, `## Workflows\n\n${body}\n`));
  const before = readFileSync(path);
  const label = `Synthetic Structural Plan (${plan.plan})`;
  assert.ok(invoke(root, ["plans"], true).includes(`plan: ${label}`));
  assert.ok(invoke(root, ["ideas", "--idea", idea.idea_id], true).includes(`item: ${label}`));
  const full = invoke(root, ["plans", "--plan", plan.plan], true);
  assert.ok(full.includes(literal(body)), full);
  assert.deepEqual(readFileSync(path), before);
});


// verifies: B-1d2d9ff1
test("actual goal projection describes its canonical source plan and retains plan provenance", t => {
  const root = fixture(t);
  const plan = invoke(root, ["plan", "new", "--name", "synthetic source plan", "--concept", "A person reads the local report"]);
  assert.equal(plan.ok, true, JSON.stringify(plan));
  const path = join(root, plan.plan);
  const text = readFileSync(path, "utf8");
  const drafted = readFileSync(new URL("./fixtures/plan-advisor/combined-deficiency.md", import.meta.url), "utf8");
  writeFileSync(path, text.slice(0, text.indexOf("## Concept")) + drafted.slice(drafted.indexOf("## Concept")));
  const goal = invoke(root, ["goal", "start", "--from-plan", plan.plan, "--title", "Synthetic source goal", "--outcome", "People read the report root", "--success", "The report names its source", "--technical", "Synthetic display-only fixture"]);
  assert.equal(goal.ok, true, JSON.stringify(goal));
  const id = goal.goal_id || goal.goal?.id;
  const snapshot = readFileSync(join(root, ".gdd/goals", id, "goal.json"));
  const projection = readFileSync(join(root, ".gdd/goals", id, "goal.md"), "utf8");
  if (process.env.PRESENTATION_CAPTURE) appendFileSync(process.env.PRESENTATION_CAPTURE, `${JSON.stringify({ artifact: "source-plan goal.md" })}\n${projection}\n`);
  assert.ok(projection.includes(`> Origin: Synthetic Source Plan (${plan.plan})`), projection);
  assert.equal(JSON.parse(snapshot).origin.plan, plan.plan);
  assert.deepEqual(readFileSync(join(root, ".gdd/goals", id, "goal.json")), snapshot);
  for (const plan of ["../arbitrary-plan.md", ".gdd/plans/nested/unknown.md", ".gdd/plans/not-a-plan.md extra"]) {
    const value = { ...JSON.parse(snapshot), origin: { plan } };
    assert.ok(renderGoal(value, stored(root, id), { reference: workspaceReferences(root) }).includes(`> Origin: ${literal(plan)}`));
  }
});


// verifies: B-1d2d9ff1
test("actual unavailable plan review explains the plan and preserves source diagnostics", t => {
  const root = fixture(t);
  const idea = invoke(root, ["idea", "capture", "--title", "Synthetic unavailable review idea", "--need", "Read the unavailable review plan"]);
  const plan = invoke(root, ["idea", "to-plan", "--idea", idea.idea_id, "--name", "synthetic unavailable review"]);
  assert.equal(plan.ok, true, JSON.stringify(plan));
  const path = join(root, plan.plan);
  const original = readFileSync(path, "utf8");
  const header = original.slice(0, original.indexOf("## Concept"));
  writeFileSync(path, `${header}## Concept\nA person reads a synthetic local report.\n\n## Workflows\nThe person invokes the report and reads the result.\n\n## Specifications\nThe report prints a local result and exits successfully.\n`);
  rmSync(join(root, ".gdd/ideas", idea.idea_id), { recursive: true });
  const machine = invoke(root, ["run", "--role", "advisor", "--plan", plan.plan]);
  assert.equal(machine.status, "unavailable", JSON.stringify(machine));
  const text = invoke(root, ["run", "--role", "advisor", "--plan", plan.plan], true);
  assert.ok(text.startsWith(`Plan review unavailable: Synthetic Unavailable Review (${plan.plan})\n`), text);
  assert.equal(text.split("\n").slice(1).join("\n"), machine.review.diagnostics.join("\n") + "\n");
  assert.equal(machine.subject, plan.plan);
});


// verifies: B-1d2d9ff1, B-5ee48c5d
test("actual corrected autonomy report describes its reviewer evidence without rewriting correction history", t => {
  const root = fixture(t);
  assert.equal(spawnSync("git", ["init", root]).status, 0);
  assert.equal(invoke(root, ["autonomy", "enable", "--approved-by", "Synthetic fixture human"]).ok, true);
  const goal = start(root, "correction-report", "Synthetic correction owner", ["--autonomous"]);
  assert.equal(invoke(root, ["behavior", "amend", "--behavior", goal.behavior, "--resolves-defect"]).ok, true);
  const reviewer = join(root, "reviewer.mjs");
  const config = join(root, ".gdd/certification.json");
  const output = 'SC-0001: MET\nWording corrections\nSC-0001 same meaning "Every report keeps its evidence"\nVERDICT: PASS\n';
  writeFileSync(reviewer, `process.stdout.write(${JSON.stringify(output)});\n`);
  assert.equal(invoke(root, ["certify", "configure", "--reviewer", "Synthetic fixture reviewer", "--invoke", reportInvocation(`node '${reviewer.replaceAll("\\", "/")}' {brief}`), "--approved-by", "Synthetic fixture human"]).ok, true);
  const args = ["certify", "run", "--goal", goal.id, "--certification-config", config];
  const reviewed = finishFixtureReview(invoke(root, args), next => invoke(root, next), args, root);
  assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
  const evidence = invoke(root, ["evidence", "record", "--goal", goal.id, "--subject", goal.id, "--kind", "certification", "--verdict", "pass", "--basis", "verified", "--producer", "Synthetic fixture producer", "--certifier", "Synthetic fixture reviewer", "--summary", "Synthetic correction review", "--transcript-fingerprint", reviewed.transcript_fingerprint, "--certification-config", config]);
  assert.equal(evidence.ok, true, JSON.stringify(evidence));
  const corrected = invoke(root, ["goal", "amend", "--goal", goal.id, "--correct", "SC-0001", "--statement", "Every report keeps its evidence", "--from-round", evidence.event.payload.node_id]);
  assert.equal(corrected.ok, true, JSON.stringify(corrected));
  for (const [subject, kind] of [["SC-0001", "test"], [goal.id, "certification"], [goal.id, "independent_review"]]) {
    const record = invoke(root, ["evidence", "record", "--goal", goal.id, "--subject", subject, "--kind", kind, "--verdict", "pass", "--summary", "Synthetic fixture after correction", ...(kind === "certification" ? ["--producer", "fixture", "--certifier", "Synthetic reviewer", "--manual", "--basis", "verified", "--approved-by", "Synthetic fixture human"] : [])]);
    assert.equal(record.ok, true, JSON.stringify(record));
  }
  const closed = invoke(root, ["goal", "close", "--goal", goal.id]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const report = readFileSync(join(root, ".gdd/goals", goal.id, "autonomy-report.md"), "utf8");
  if (process.env.PRESENTATION_CAPTURE) appendFileSync(process.env.PRESENTATION_CAPTURE, `${JSON.stringify({ artifact: "correction autonomy-report.md" })}\n${report}\n`);
  assert.ok(report.includes(`the reviewer's round certification pass for ${goal.id} (${evidence.event.payload.node_id}) in Synthetic correction owner (${goal.id})`), report);
  const events = readFileSync(join(root, ".gdd/goals", goal.id, "events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(events.find(event => event.id === corrected.event.id), corrected.event);
  assert.equal(corrected.event.payload.correction.from_round, evidence.event.payload.node_id);
});


// verifies: B-1d2d9ff1
test("repository autonomy commands describe grants honestly and retain exact read and history bytes", t => {
  const root = fixture(t);
  const args = ["--approved-by", "Synthetic fixture human"];
  const enabled = invoke(root, ["autonomy", "enable", ...args, "--limit", "RAG-0001 `RAG-0001` ./gdd autonomy"]);
  assert.equal(enabled.ok, true, JSON.stringify(enabled));
  assert.equal(enabled.grant.id, "RAG-0001");
  const expected = "Description unavailable (RAG-0001) — .gdd/autonomy.json grant: no usable description recorded";
  assert.ok(readableResult(enabled, references(responseRecords(enabled))).includes(`id: ${expected}`));
  const path = join(root, ".gdd/autonomy.json");
  const before = readFileSync(path);
  const machine = invoke(root, ["autonomy"]);
  const text = invoke(root, ["autonomy"], true);
  assert.deepEqual(machine, { ok: true, command: "autonomy", grant: enabled.grant, history: [], merge_grant: null, merge_history: [], scoped_merge_grants: [], scoped_merge_history: [] });
  assert.ok(text.includes(`id: ${expected}`), text);
  assert.ok(text.includes(literal(enabled.grant.limits[0])));
  assert.deepEqual(readFileSync(path), before);
  const dryEnabled = invoke(root, ["autonomy", "enable", ...args, "--dry-run"]);
  assert.equal(dryEnabled.code, "already_enabled");
  const disabled = invoke(root, ["autonomy", "disable", ...args]);
  assert.equal(disabled.ok, true, JSON.stringify(disabled));
  const revokedExpected = "Description unavailable (RAG-0001) — .gdd/autonomy.json history: no usable description recorded";
  assert.ok(readableResult(disabled, references(responseRecords(disabled))).includes(`id: ${revokedExpected}`));
  const after = readFileSync(path);
  const revokedRead = invoke(root, ["autonomy"]);
  const revokedText = invoke(root, ["autonomy"], true);
  assert.equal(revokedRead.grant, null);
  assert.deepEqual(revokedRead.history, [disabled.revoked]);
  assert.ok(revokedText.includes("history (literal technical source):"));
  assert.deepEqual(JSON.parse(revokedText.split("```json\n")[1].split("\n```\n")[0]), revokedRead.history);
  assert.deepEqual(readFileSync(path), after);
  const disableRoot = fixture(t);
  assert.equal(invoke(disableRoot, ["autonomy", "enable", ...args]).ok, true);
  assert.ok(invoke(disableRoot, ["autonomy", "disable", ...args], true).includes(`id: ${revokedExpected}`));
  const enableRoot = fixture(t);
  assert.ok(invoke(enableRoot, ["autonomy", "enable", ...args], true).includes(`id: ${expected}`));
});


// verifies: B-1d2d9ff1
test("inherited grants use repository records or known-source fallbacks without interpreting bodies or unknown forms", t => {
  const root = fixture(t);
  const goal = { id: "GOAL-2026-10-inherited", title: "Real goal owner", authority: { autonomous: { id: "AUT-0001", repository_grant: "RAG-0001" } } };
  const payload = 'RAG-0001 "RAG-0001" `RAG-0001` ./gdd autonomy --json';
  const result = { command: "status", goal_id: goal.id, title: goal.title, autonomous: { ...goal.authority.autonomous, plan: "fake.md", summary: payload },
    unknown: { repository_grant: "RAG-0001" }, history: [{ repository_grant: "RAG-0001", summary: payload }], run: "./gdd autonomy --json" };
  const before = JSON.stringify(result);
  const path = join(root, ".gdd/autonomy.json");
  const granted = invoke(root, ["autonomy", "enable", "--approved-by", "Synthetic fixture human"]);
  assert.equal(granted.ok, true);
  for (const state of ["active", "revoked", "missing", "unreadable", "unknown"]) {
    if (state === "revoked") assert.equal(invoke(root, ["autonomy", "disable", "--approved-by", "Synthetic fixture human"]).ok, true);
    if (state === "missing") rmSync(path);
    if (state === "unreadable") writeFileSync(path, "{");
    // Unsupported optional description records are synthetic controls, never authority.
    if (state === "unknown") writeFileSync(path, JSON.stringify({ unknown: { id: "RAG-0001", title: "Invented title" }, grant: [{ id: "RAG-0001", title: "Invented array title" }], history: {} }));
    const ref = workspaceReferences(root, { goal, extraRecords: [...responseRecords(result), { item: { id: "RAG-0001", title: "Wrong goal-local description" }, owner: goal }] });
    const text = readableResult(result, ref, goal.id);
    const source = state === "active" ? " grant" : state === "revoked" ? " history" : "";
    assert.ok(text.includes(`repository grant: Description unavailable (RAG-0001) — .gdd/autonomy.json${source}:`), text);
    assert.doesNotMatch(text, /\(RAG-0001\) in Real goal owner|Invented title|Invented array title|Wrong goal-local description/);
    assert.ok(text.includes(`summary: ${literal(payload)}`));
    assert.ok(text.includes("unknown:\n    repository grant: RAG-0001"));
    assert.deepEqual(JSON.parse(text.split("```json\n")[1].split("\n```\n")[0]), result.history);
    assert.ok(text.includes(`run: ${result.run}`));
    for (const id of ["RAG-1", "RAG-0001suffix", "RAG-0001/path", "WORK-0001", null, { id: "RAG-0001" }]) {
      const malformed = readableResult({ autonomous: { repository_grant: id } }, ref, goal.id);
      assert.ok(!malformed.includes("Description unavailable (RAG-0001)"), JSON.stringify(id));
    }
  }
  assert.equal(JSON.stringify(result), before);
});


// verifies: B-1d2d9ff1
test("repository grants reject invented descriptions owners and malformed or body identities", () => {
  const goal = { id: "GOAL-2026-10-grants", title: "Synthetic goal" };
  const payload = "RAG-0001 `RAG-0001` ./gdd autonomy --json";
  const result = { command: "autonomy", goal_id: goal.id, title: goal.title,
    grant: { id: "RAG-0001", title: "Invented grant title", goal_id: goal.id, plan: "fake.md", limits: [payload] },
    revoked: { id: "RAG-10000" }, subject_id: "RAG-9999", run: payload,
    history: [{ id: "RAG-0001", title: "Invented historical title" }],
    unknown: { grant: { id: "RAG-7777", title: "Invented nested title" } },
    attributes: { id: "RAG-0001", summary: payload }, summary: payload };
  const before = JSON.stringify(result);
  const rows = responseRecords(result);
  const ref = references([...referenceRecords(goal), ...rows]);
  const text = readableResult(result, ref, goal.id);
  assert.ok(text.includes("id: Description unavailable (RAG-0001) — .gdd/autonomy.json grant: no usable description recorded"), text);
  assert.ok(text.includes("id: Description unavailable (RAG-10000) — .gdd/autonomy.json history: no usable description recorded"));
  assert.ok(text.includes("subject id: Description unavailable (RAG-9999) — source unknown: record unavailable"));
  assert.ok(!rows.some(row => row.item.id === "RAG-7777"));
  assert.ok(!rows.some(row => row.item.title?.startsWith("Invented")));
  assert.equal(responseRecords({ command: "unknown", grant: result.grant }).length, 0);
  assert.equal(responseRecords({ command: "status", nodes: [{ id: "RAG-0001", title: "Invented node title" }] }).length, 0);
  assert.ok(!text.includes("(RAG-0001) in "));
  assert.ok(text.includes(`summary: ${literal(payload)}`));
  assert.ok(text.includes(`run: ${payload}`));
  assert.deepEqual(JSON.parse(text.split("```json\n")[1].split("\n```\n")[0]), result.history);
  assert.equal(JSON.stringify(result), before);
  for (const id of ["RAG-1", "RAG-abc", "RAG-0001-extra", "RAG-0001/child", "RAG-0001.extra", "UNKNOWN-0001"]) {
    const malformed = { command: "autonomy", grant: { id }, subject_id: id };
    assert.equal(responseRecords(malformed).length, 0, id);
    assert.ok(!readableResult(malformed, ref).includes(`Description unavailable (${id})`), id);
  }
});


// verifies: B-1d2d9ff1
test("every supported canonical identity kind resolves whole identifiers including envelope boundary forms", () => {
  const owner = { id: "GOAL-2026-10-identities", title: "Identity owner" };
  const roots = ["GOAL-0001", "GOAL-2026-10-root", "IDEA-0001", "IDEA-2026-10-root", "REL-0001", "REL-2026-10-root", "AREA-root", "B-0123abcd", "O-0123abcd", "SESSION-0123456789abcdef01234567"];
  const locals = ["SC", "CON", "WORK", "EVD", "FIND", "DEC", "ASM", "SIG", "Q", "OPT", "EVAL", "SPEC", "AUT", "PROP", "PLAN", "PAU", "RISK", "HYP", "REQ", "ARCH", "SRC", "TEST", "REV"].map(kind => `${kind}-0001`);
  locals.push("EVT-000001", "ENV-root-only", "ENV-root-", "ENV--", "ENV-0001", "PLAN-10000", "WORK-10000");
  for (const id of [...roots, ...locals]) {
    const result = { command: "status", goal_id: owner.id, title: owner.title, items: [{ id, title: "Canonical item" }], subject_id: id };
    const ref = references([...referenceRecords(owner), ...responseRecords(result)]);
    assert.equal(responseRecords(result).filter(row => row.item.id === id).length, 1, id);
    const expected = `Canonical item (${id})${locals.includes(id) ? " in Identity owner" : ""}`;
    assert.ok(readableResult(result, ref, owner.id).includes(`subject id: ${expected}`), id);
    assert.ok(readableProse(id, ref, owner.id).startsWith(expected), id);
  }
});


// verifies: B-1d2d9ff1
test("canonical envelope slugs and sibling local forms resolve only in supported structures", () => {
  const goal = { id: "GOAL-2026-10-envelope", title: "Envelope owner" };
  const foreign = { id: "GOAL-2026-10-foreign", title: "Foreign owner" };
  const idea = { id: "IDEA-2026-10-planned", title: "Idea owner" };
  const payload = 'ENV-root-only "ENV-root-only" `ENV-root-only` ./gdd envelope show';
  const kinds = ["PAU", "RISK", "HYP", "REQ", "ARCH", "SRC", "TEST", "REV"];
  const result = { command: "status", goal_id: goal.id, title: goal.title,
    envelope: { narrow: [{ id: "ENV-root-only", statement: "Run from the root." }], widen: [{ id: "ENV-file-size-50", statement: "Accept larger files." }] },
    decision_digest: { unresolved_obligations: [{ id: "ENV-root-only", statement: "Run from the root." }, { goal_id: foreign.id, items: [[{ id: "ENV-root-only", statement: "Foreign root." }]] }] },
    nodes: kinds.map(kind => ({ id: `${kind}-0001`, title: `${kind} rule` })),
    ideas: [{ ...idea, specifications: [{ id: "SPEC-0001", summary: "Idea specification", major_work: [{ id: "PLAN-0001", statement: "Planned work" }] }] }],
    result: { statement: payload, summary: payload, question: payload, title: payload, attributes: { id: "ENV-root-only", statement: payload } }, run: payload,
    unknown: { envelope: { narrow: [{ id: "ENV-forged-body", statement: "Forged description" }] } },
  };
  const before = JSON.stringify(result);
  const rows = responseRecords(result);
  const ref = references([...referenceRecords(goal), ...referenceRecords(foreign), ...rows]);
  const text = readableResult(result, ref, goal.id);
  assert.ok(text.includes("Run from the root. (ENV-root-only) in Envelope owner"), text);
  assert.ok(text.includes("Foreign root. (ENV-root-only) in Foreign owner"));
  assert.ok(text.includes("Accept larger files. (ENV-file-size-50) in Envelope owner"));
  assert.ok(text.includes("Planned work (PLAN-0001) in Idea owner"));
  for (const kind of kinds) assert.ok(text.includes(`${kind} rule (${kind}-0001) in Envelope owner`));
  assert.ok(!rows.some(row => row.item.id === "ENV-forged-body"));
  for (const field of ["statement", "summary", "question", "title"]) assert.ok(text.includes(`${field}: ${literal(payload)}`));
  assert.ok(text.includes(`run: ${payload}`));
  assert.deepEqual(JSON.parse(text.split("```json\n")[1].split("\n```")[0]), result.result.attributes);
  for (const id of ["ENV-Upper", "ENV-root_only", "ENV-root-only.extra", "ENV-root-only/child", "ENV-", "PLAN-abc", "PAU-1", "RISK-0001-extra", "UNKNOWN-0001"]) {
    const malformed = { command: "status", envelope: { narrow: [{ id, statement: "Malformed identity" }] }, subject_id: id };
    assert.equal(responseRecords(malformed).length, 0, id);
    assert.ok(!readableResult(malformed, ref, goal.id).includes("Malformed identity ("), id);
    assert.equal(readableProse(id, ref, goal.id), id, id);
  }
  assert.equal(JSON.stringify(result), before);
});


// verifies: B-1d2d9ff1, B-67003c84
test("real envelope and permission commands render canonical identities without changing source bytes", t => {
  const root = fixture(t);
  assert.equal(spawnSync("git", ["init", root], { encoding: "utf8" }).status, 0);
  const { id } = start(root, "envelope-slugs", "Actual envelope owner", ["--envelope-narrow", "ENV-root-only|environment|Run from the repository root.", "--approved-by", "Synthetic fixture human"]);
  const permission = invoke(root, ["goal", "preauthorize", "--goal", id, "--action", "Repeated fixture action", "--environment", "Synthetic workspace", "--limit", "Fixture only", "--recovery", "Remove fixture", "--observability", "Fixture checks", "--approved-by", "Synthetic fixture human"]);
  assert.equal(permission.ok, true, JSON.stringify(permission));
  assert.equal(invoke(root, ["session", "start", "--goal", id, "--approved-by", "Synthetic fixture human"]).ok, true);
  const reviewer = join(root, "reviewer.mjs");
  const note = "ENV-root-only: A run elsewhere is outside this envelope.";
  writeFileSync(reviewer, `process.stdout.write(${JSON.stringify(`SC-0001: MET\nOut of envelope (non-blocking)\n- ${note}\nVERDICT: PASS\n`)});\n`);
  const config = join(root, ".gdd/certification.json");
  assert.equal(invoke(root, ["certify", "configure", "--reviewer", "Synthetic fixture reviewer", "--invoke", reportInvocation(`node '${reviewer.replaceAll("\\", "/")}' {brief}`), "--approved-by", "Synthetic fixture human"]).ok, true);
  const runArgs = ["certify", "run", "--goal", id, "--certification-config", config];
  const run = finishFixtureReview(invoke(root, runArgs), args => invoke(root, args), runArgs, root);
  assert.equal(run.ok, true, JSON.stringify(run));
  const recorded = invoke(root, ["evidence", "record", "--goal", id, "--subject", id, "--kind", "certification", "--verdict", "pass", "--basis", "verified", "--producer", "Synthetic fixture producer", "--certifier", "Synthetic fixture reviewer", "--summary", "Synthetic envelope observation", "--transcript-fingerprint", run.transcript_fingerprint, "--certification-config", config]);
  assert.equal(recorded.ok, true, JSON.stringify({ recorded, run }));
  const files = ["goal.json", "graph.json", "events.jsonl"];
  const before = files.map(file => readFileSync(join(root, ".gdd/goals", id, file)));
  const ref = workspaceReferences(root);
  assert.ok(ref("PAU-0001", id).includes("Repeated fixture action (PAU-0001) in Actual envelope owner"));
  for (const flags of [[], ["--full"]]) {
    const machine = invoke(root, ["status", "--goal", id, ...flags]);
    const snapshot = JSON.stringify(machine);
    const text = invoke(root, ["status", "--goal", id, ...flags], true);
    assert.ok(text.includes("Run from the repository root. (ENV-root-only) in Actual envelope owner"), text);
    assert.ok(readableResult(machine, ref, id).includes("Run from the repository root. (ENV-root-only)"));
    assert.equal(JSON.stringify(machine), snapshot);
    assert.equal(machine.out_of_envelope[0].entry_id, "ENV-root-only");
    assert.equal(machine.out_of_envelope[0].text, note);
    assert.ok(text.includes(`text: ${note}`));
  }
  const envelope = invoke(root, ["envelope", "show", "--goal", id]);
  assert.ok(envelope.effective.some(entry => entry.id === "ENV-root-only"));
  assert.ok(invoke(root, ["envelope", "show", "--goal", id], true).includes("Run from the repository root. (ENV-root-only)"));
  files.forEach((file, index) => assert.deepEqual(readFileSync(join(root, ".gdd/goals", id, file)), before[index]));
});


// verifies: B-1d2d9ff1
test("digest obligation and sibling containers resolve nested records without reading arbitrary bodies", () => {
  const goal = { id: "GOAL-2026-10-digest", title: "Deliver the digest" };
  const other = { id: "GOAL-2026-10-other", title: "Other owner" };
  const work = { id: "WORK-0001", title: "Finish delivery" };
  const finding = { id: "FIND-0001", summary: "Ignored observation" };
  const event = { id: "EVT-0001", title: "Change the criterion" };
  const result = { command: "status", goal_id: goal.id, title: goal.title, decision_digest: {
    unresolved_obligations: [work, { goal_id: other.id, items: [[{ ...work, title: "Foreign delivery" }]] }, { id: "WORK-9999" }],
    ignored_findings: [finding], criterion_changes: [event],
    unknown: { unresolved_obligations: [{ id: "WORK-7777", title: "Invented body" }] },
  }, summary: 'WORK-0001 "FIND-0001" `EVT-0001` ./gdd status' };
  const before = JSON.stringify(result);
  const rows = responseRecords(result);
  const ref = references([...referenceRecords(goal), ...referenceRecords(other), ...rows]);
  const text = readableResult(result, ref, goal.id);
  assert.ok(text.includes("Finish delivery (WORK-0001) in Deliver the digest"));
  assert.ok(text.includes("Foreign delivery (WORK-0001) in Other owner"));
  assert.ok(text.includes("Ignored observation (FIND-0001) in Deliver the digest"));
  assert.ok(text.includes("Change the criterion (EVT-0001) in Deliver the digest"));
  assert.ok(text.includes("Description unavailable (WORK-9999)"));
  assert.ok(!rows.some(row => row.item.id === "WORK-7777"));
  assert.ok(text.includes("id: WORK-7777"));
  assert.ok(text.includes('summary: WORK-0001 "FIND-0001" \\`EVT-0001\\` ./gdd status'));
  assert.equal(JSON.stringify(result), before);
  for (const value of [null, 1, "WORK-0001 extra", { id: ["WORK-0001"], title: "Malformed identity" }, { id: "FOO-0001", title: "Malformed identity" }]) {
    const invalid = { command: "status", goal_id: goal.id, decision_digest: { unresolved_obligations: value } };
    assert.doesNotThrow(() => readableResult(invalid, ref, goal.id));
    assert.ok(!responseRecords(invalid).some(row => row.item.title === "Malformed identity"));
    assert.ok(!readableResult(invalid, ref, goal.id).includes("Malformed identity ("));
    if (Array.isArray(value?.id)) assert.ok(readableResult(invalid, ref, goal.id).includes("item: WORK-0001"));
  }
});


// verifies: B-1d2d9ff1
test("source plans do not own grants or nested goal records and slices keep plan context", () => {
  const goal = { id: "GOAL-2026-10-owner", title: "Actual goal" };
  const plan = { id: ".gdd/plans/source.md", title: "Source plan" };
  const grant = { id: "AUT-0001", title: "Approved goal grant" };
  const result = { command: "status", goal_id: goal.id, title: goal.title, autonomous: { ...grant, plan: plan.id,
    items: [[{ id: "PRE-0001", title: "Goal permission" }, { id: "ENV-0001", statement: "Goal envelope" }, { id: "PROP-0001", title: "Goal proposal" }]],
  }, rows: [{ plan: plan.id, slice: 1 }] };
  const before = JSON.stringify(result);
  const ref = references([...referenceRecords(goal), { item: plan }, { item: { id: "1", title: "First slice" }, owner: plan }, ...responseRecords(result)]);
  const text = readableResult(result, ref, goal.id);
  for (const label of ["Approved goal grant (AUT-0001)", "Goal permission (PRE-0001)", "Goal envelope (ENV-0001)", "Goal proposal (PROP-0001)"]) assert.ok(text.includes(`${label} in Actual goal`));
  assert.ok(text.includes("plan: Source plan (.gdd/plans/source.md)"));
  assert.ok(text.includes("slice: First slice (1) in Source plan"));
  assert.doesNotMatch(text, /\((?:AUT|PRE|ENV|PROP)-0001\) in Source plan/);
  assert.equal(JSON.stringify(result), before);
  const noTitle = readableResult({ goal_id: goal.id, autonomous: { id: grant.id, plan: plan.id } }, ref, goal.id);
  assert.ok(noTitle.includes("Approved goal grant (AUT-0001) in Actual goal"));
  for (const malformed of [plan.id, [goal.id], { id: goal.id }, "IDEA-2026-10-wrong-field"]) {
    const text = readableResult({ goal_id: goal.id, autonomous: { id: grant.id, goal_id: malformed, plan: plan.id } }, ref, goal.id);
    assert.ok(text.includes("Approved goal grant (AUT-0001) in Actual goal"));
  }
});


// verifies: B-1d2d9ff1, B-67003c84
test("status text resolves full and compact obligations and keeps a real grant under its goal", t => {
  const root = fixture(t);
  const made = invoke(root, ["plan", "new", "--name", "Different source plan", "--concept", "Deliver readable status"]);
  assert.equal(made.ok, true, JSON.stringify(made));
  const planPath = join(root, made.plan);
  // Plans are authored documents; controller snapshots and history are never edited.
  writeFileSync(planPath, readFileSync(planPath, "utf8")
    .replace(/## Workflows\n\n_Not drafted yet[^\n]*\n/, "## Workflows\n\nRead the delivery status.\n")
    .replace(/## Specifications\n\n_Not drafted yet[^\n]*\n/, "## Specifications\n\nStatus names delivery obligations.\n"));
  assert.equal(invoke(root, ["plan", "approve", "--plan", made.plan, "--approved-by", "Synthetic fixture human"]).ok, true);
  const started = invoke(root, ["goal", "start", "--from-plan", made.plan, "--autonomous", "--approved-by", "Synthetic fixture human", "--title", "Actual delivery goal", "--outcome", "Readable status", "--success", "Obligations have names", "--input-form", "none|Synthetic fixture has no product inputs"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const id = started.goal_id;
  const added = invoke(root, ["work", "add", "--goal", id, "--title", "Finish named delivery", "--kind", "engineering", "--capability", "implement", "--satisfies", "SC-0001"]);
  assert.equal(added.ok, true, JSON.stringify(added));
  const files = ["goal.json", "graph.json", "events.jsonl"];
  const before = files.map(file => readFileSync(join(root, ".gdd/goals", id, file)));
  for (const flags of [[], ["--full"]]) {
    const machine = invoke(root, ["status", "--goal", id, ...flags]);
    const text = invoke(root, ["status", "--goal", id, ...flags], true);
    const obligations = text.match(/^    unresolved obligations:[\s\S]*?(?=^  \S|^    (?:full|graph) record:)/m)?.[0];
    assert.ok(obligations, text);
    assert.ok(obligations.includes("Finish named delivery (WORK-0001)"));
    assert.ok(obligations.includes("Obligations have names (SC-0001)"));
    assert.match(text, /Description unavailable \(AUT-0001\) in Actual delivery goal/);
    assert.doesNotMatch(text, /\(AUT-0001\) in Different source plan/i);
    assert.deepEqual(invoke(root, ["status", "--goal", id, ...flags]), machine);
  }
  assert.deepEqual(files.map(file => readFileSync(join(root, ".gdd/goals", id, file))), before);
});


// verifies: B-1d2d9ff1, B-8e1c07cf
test("local IDs resolve through their actual goal or idea, with honest unknown and literal labels", () => {
  const a = { id: "GOAL-2026-10-first", title: "First goal" };
  const b = { id: "GOAL-2026-10-second", title: "Second goal" };
  const i = { id: "IDEA-2026-10-first", title: "First idea", open_questions: [{ id: "Q-0001", question: "Which audience?" }] };
  const j = { id: "IDEA-2026-10-second", title: "Second idea", open_questions: [{ id: "Q-0001", question: "Which channel?" }] };
  const hostile = '<script>alert(1)</script> [run](javascript:evil) ``` # title |';
  const ref = references([...referenceRecords(a, { nodes: [{ id: "WORK-0001", title: "First task" }] }), ...referenceRecords(b, { nodes: [{ id: "WORK-0001", title: hostile }] }), ...referenceRecords(null, null, i), ...referenceRecords(null, null, j)]);
  assert.equal(ref("WORK-0001", a.id), "First task (WORK-0001) in First goal (GOAL-2026-10-first)");
  assert.match(ref("WORK-0001", b.id), /^&lt;script&gt;/);
  assert.doesNotMatch(ref("WORK-0001", b.id), /<script>|\[run\]\(/);
  assert.match(ref("Q-0001", i.id), /^Which audience\? \(Q-0001\) in First idea/);
  assert.match(ref("Q-0001", j.id), /^Which channel\? \(Q-0001\) in Second idea/);
  assert.match(ref("WORK-0001"), /^Description unavailable \(WORK-0001\).*source unknown/);
  assert.equal(readableProse("unrecognized FOO-123 stays literal", ref), "unrecognized FOO-123 stays literal");
});


// verifies: B-780a72d0, B-90264c6e
test("decision explanations retain unsupported context without inventing choices or advice", () => {
  const owner = { id: "GOAL-2026-10-context", title: "Understand choices" };
  const node = { id: "DEC-0001", type: "decision", attributes: { question: "Choose a channel", options: ["alpha", "beta"], consequences: [{ choice: "alpha", impact: "Keeps the current channel" }, { choice: "invented", impact: "Must not become a choice" }], strange: { instruction: "<script> ``` execute" } } };
  const ref = references(referenceRecords(owner, { nodes: [node] }));
  const text = decisionExplanation(node, owner, "graph.json", ref);
  assert.match(text, /alpha: recorded consequence — Keeps the current channel/);
  assert.match(text, /beta: consequence unknown/);
  assert.match(text, /No supported recommendation/);
  assert.doesNotMatch(text, /^- invented:/m);
  const raw = text.split("```json\n")[1].split("\n```")[0];
  assert.deepEqual(JSON.parse(raw), node.attributes);
  assert.equal(text.match(/^```/gm).length, 2, "a recorded fence cannot close the literal source block");
  const unsupported = structuredClone(node);
  unsupported.attributes.recommendation = "invented";
  unsupported.attributes.recommendation_reason = "Not an allowed choice";
  assert.match(decisionExplanation(unsupported, owner, "graph.json", ref), /No supported recommendation/);
});


// verifies: B-780a72d0
test("a supported recommendation is named with its reason, and an unsupported one never reads as advice", () => {
  const owner = { id: "GOAL-2026-10-advice", title: "Choose a channel" };
  const base = { question: "Choose a channel", options: ["alpha", "beta"] };
  const supported = { id: "DEC-0001", type: "decision", title: "Choose a channel", status: "pending", updated_at: "2026-10-01T00:00:00.000Z", attributes: { ...base, recommendation: "alpha", recommendation_reason: "Alpha keeps the current channel" } };
  const ref = references(referenceRecords(owner, { nodes: [supported] }));
  const text = decisionExplanation(supported, owner, "graph.json", ref);
  assert.match(text, /Recorded recommendation: alpha — Alpha keeps the current channel\. Independent confirmation unknown\./);
  assert.doesNotMatch(text, /No supported recommendation/);
  assert.match(text, /updated 2026-10-01T00:00:00\.000Z/);
  const viaRationale = structuredClone(supported);
  delete viaRationale.attributes.recommendation_reason;
  viaRationale.attributes.rationale = "Beta costs a migration";
  viaRationale.updated_at = undefined;
  const fallback = decisionExplanation(viaRationale, owner, "graph.json", ref);
  assert.match(fallback, /Recorded recommendation: alpha — Beta costs a migration\./);
  assert.match(fallback, /updated unknown\./, "a missing timestamp reads as an explicit unknown, never as a date");
  const stringConsequences = structuredClone(supported);
  stringConsequences.attributes.consequences = "Either choice keeps the <channel> open";
  const recorded = decisionExplanation(stringConsequences, owner, "graph.json", ref);
  assert.match(recorded, /^Recorded consequences: Either choice keeps the &lt;channel&gt; open$/m,
    "a recorded consequences string is retained as literal technical source, never dropped");
  assert.doesNotMatch(recorded, /^- alpha: recorded consequence/m, "a string value names no per-option consequence");
  const goal = { id: owner.id, title: owner.title, status: "active", outcome: "Readable decisions", scope: { in: [], out: [] }, risk: { level: "low", triggers: [] }, authority: { preauthorized_actions: [] }, success: [], constraints: [] };
  const document = node => renderGoal(goal, { goal_id: goal.id, nodes: [{ id: goal.id, type: "goal", title: goal.title }, node], edges: [] });
  assert.match(document(supported), /^- Recommended: alpha — Alpha keeps the current channel$/m);
  for (const [why, attributes] of [
    ["an invented choice", { ...base, recommendation: "invented", recommendation_reason: "Not an allowed choice" }],
    ["a reasonless allowed choice", { ...base, recommendation: "alpha" }],
  ]) {
    const unsupported = { ...supported, attributes };
    const body = document(unsupported);
    assert.match(body, /No supported recommendation is available/, why);
    assert.doesNotMatch(body, /^- Recommended:/m, `${why} must not read as advice in the goal document`);
    assert.match(body, /^- Recorded recommendation \(unsupported, not advice\): /m, why);
  }
});


// verifies: B-77407c06
test("unreadable descriptive storage does not replace a refusal or invent a label", t => {
  const root = fixture(t);
  // Synthetic invalid configuration, outside every production goal/event stream.
  writeFileSync(join(root, ".gdd/storage.json"), "unrecognized configuration");
  const result = invoke(root, ["status", "--goal", "GOAL-2026-10-missing"]);
  assert.equal(result.ok, false);
  assert.equal(result.code, "no_such_goal");
  assert.equal(result.message, "no goal matches GOAL-2026-10-missing");
  const text = invoke(root, ["status", "--goal", "GOAL-2026-10-missing"], true);
  assert.match(text, /Description unavailable/);
  assert.match(text, /Descriptions unavailable/);
});


// verifies: B-1d2d9ff1, B-77407c06
test("refusals retain raw machine messages and describe only structured identities in text", t => {
  const root = fixture(t);
  const label = "Reject <unsafe> *_markup_ and WORK-0001 literally";
  const behavior = invoke(root, ["behavior", "capture", "--statement", label, "--applies-to", "fixture.mjs"]);
  const args = ["behavior", "amend", "--behavior", behavior.behavior_id, "--defect-report", "no defect exists"];
  const before = readFileSync(join(root, ".gdd/behaviors", `${behavior.behavior_id}.json`));
  const expected = { ok: false, code: "no_defect", message: `${behavior.behavior_id} carries no defect to correct`, details: { behavior_id: behavior.behavior_id } };
  assert.deepEqual(invoke(root, args), expected);
  assert.deepEqual(invoke(root, [...args, "--text"]), expected, "--json retains precedence over --text");
  const defaultRun = spawnSync(process.execPath, [controller, "--workspace", root, ...args], { encoding: "utf8" });
  assert.equal(defaultRun.status, 1);
  assert.deepEqual(JSON.parse(defaultRun.stdout), expected);
  for (const mode of [["--json"], ["--text", "--json"]]) {
    const run = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, ...args, ...mode]), { encoding: "utf8" });
    assert.equal(run.status, 1);
    assert.equal(run.stdout, defaultRun.stdout, "all machine refusal modes retain exact JSON bytes");
  }
  const textRun = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, ...args, "--text"]), { encoding: "utf8" });
  assert.equal(textRun.status, 1);
  const text = textRun.stdout;
  assert.ok(text.startsWith(`behavior id: Reject &lt;unsafe&gt; \\*\\_markup\\_ and WORK-0001 literally (${behavior.behavior_id})\n`));
  assert.ok(text.includes("code: no\\_defect"));
  assert.ok(text.includes("details:"));
  assert.ok(text.includes(`${behavior.behavior_id} carries no defect to correct`));
  assert.ok(!text.includes("references:"));
  assert.deepEqual(readFileSync(join(root, ".gdd/behaviors", `${behavior.behavior_id}.json`)), before);
  const unknown = "opaque_*<source>|schema_version WORK-0001";
  assert.equal(invoke(root, [unknown]).message, `unknown command: ${unknown}. Run \`gdd help\` for the command list.`);
  const unknownText = invoke(root, [unknown], true);
  assert.ok(unknownText.includes("opaque\\_\\*&lt;source&gt;\\|schema\\_version WORK-0001"), "arbitrary bodies are escaped literally");
  assert.ok(!unknownText.includes("Description unavailable"), "arbitrary message identifiers are not inferred");
  assert.ok(!invoke(root, ["status", "--goal", "unmatched-fragment"], true).includes("Description unavailable (unmatched-fragment)"), "lookup fragments are not invented root identifiers");
});


// verifies: B-1d2d9ff1
test("a goal document can name its owner once while foreign local references keep their actual owner", () => {
  const here = { id: "GOAL-2026-10-here", title: "Read this goal" };
  const elsewhere = { id: "GOAL-2026-10-elsewhere", title: "Read another goal" };
  const ref = references([{ item: { id: "WORK-0001", title: "Keep the report" }, owner: here }, { item: { id: "WORK-0001", title: "Fix the source" }, owner: elsewhere }]);
  assert.equal(ref("WORK-0001", here.id, Infinity, here.id), "Keep the report (WORK-0001)");
  assert.equal(ref("WORK-0001", elsewhere.id, Infinity, here.id), "Fix the source (WORK-0001) in Read another goal (GOAL-2026-10-elsewhere)");
  assert.notEqual(ref("WORK-0001", elsewhere.id, Infinity, here.id), "Fix the source (WORK-0001)", "a foreign owner cannot be suppressed by this document's header");
  assert.doesNotMatch(ref("WORK-0001", elsewhere.id, Infinity, here.id), /Keep the report|Read this goal/, "a shared local ID never borrows this goal's description or ownership");
  assert.equal(ref("WORK-0001", "GOAL-2026-10-unavailable", Infinity, here.id), "Description unavailable (WORK-0001) — source unknown: record unavailable");
  assert.equal(ref("WORK-0001", here.id), "Keep the report (WORK-0001) in Read this goal (GOAL-2026-10-here)");
});


// verifies: B-1d2d9ff1
test("unavailable optional idea discovery states its source while available canonical descriptions win", () => {
  const id = "IDEA-2026-10-missing";
  const error = "git_command_failed: git rev-parse --git-common-dir failed: spawnSync git ENOENT";
  const missing = references([], error);
  assert.equal(missing(id), `Description unavailable (${id}) — local idea storage (.gdd/storage.json or shared Git config/refs): git\\_command\\_failed: git rev-parse --git-common-dir failed: spawnSync git ENOENT`);
  assert.ok(readableResult({ idea_id: id }, missing).includes(`Description unavailable (${id}) — local idea storage`));
  const local = references(referenceRecords(null, null, { id, title: "Keep local context" }), error);
  assert.equal(local(id), `Keep local context (${id})`);
  assert.equal(missing("FOO-unknown"), "Description unavailable (FOO-unknown) — source unknown: record unavailable");
});


// verifies: B-67003c84
test("live acceptance digest binds semantic entries and complete NFC canonical text, independent of styling", () => {
  const entries = [{ kind: "decision", source: "DEC-0001", text: "Cafe\u0301: complete choice" }, { kind: "note", source: "EVD-0001", text: "Every note stays" }];
  const canonical = "Review Cafe\u0301\n\nDecisions answered (1):\n- Choose channel (DEC-0001): complete choice\n\nNotes (1):\n- Evidence (EVD-0001): Every note stays";
  const first = acceptancePresentation(entries, canonical);
  const old = "sha256:" + createHash("sha256").update(JSON.stringify(first.entries.map(e => [e.kind, e.source, e.text]))).digest("hex");
  assert.notEqual(first.digest, old);
  assert.equal(first.digest, "sha256:" + createHash("sha256").update(JSON.stringify(["acceptance-presentation-v2", first.entries.map(e => [e.kind, e.source, e.text]), first.text])).digest("hex"));
  assert.notEqual(first.digest, acceptancePresentation(entries, canonical.replace("Choose channel", "Choose delivery channel")).digest);
  assert.equal(first.digest, acceptancePresentation(entries, canonical.normalize("NFC")).digest);
  for (const style of ["font: 16px", "font: 20px"]) assert.equal(acceptancePresentation(entries, canonical).digest, first.digest, style);
  assert.deepEqual(first.entries.map(e => e.source), ["DEC-0001", "EVD-0001"]);
});


// verifies: B-1d2d9ff1, B-8e1c07cf, B-67003c84
test("readable views leave executable commands, paths, routes, raw source and the authoritative list exact", () => {
  const goal = { id: "GOAL-2026-10-copy", title: "Copy the command" };
  const ref = references(referenceRecords(goal));
  const run = "./gdd work start --goal GOAL-2026-10-copy --node WORK-0001";
  const before = acceptancePresentation([], "One whole\n  canonical list");
  const result = { command: "status", goal_id: goal.id, run, path: ".gdd/goals/GOAL-2026-10-copy/goal.json", route: "#/goal/GOAL-2026-10-copy", before_you_accept: before, recorded_context: { attributes: { question: "``` <script>" } } };
  const snapshot = JSON.stringify(result);
  const text = readableResult(result, ref);
  assert.ok(text.includes(run));
  assert.ok(text.includes(result.path));
  assert.ok(text.includes(result.route));
  assert.ok(text.includes(before.text));
  assert.equal(JSON.stringify(result), snapshot);
  assert.equal(readableProse(`Run: ${run}\n\`./gdd status --goal ${goal.id}\`\n\`\`\`json\n{"goal_id":"${goal.id}"}\n\`\`\``, ref), `Run: ${run}\n\`./gdd status --goal ${goal.id}\`\n\`\`\`json\n{"goal_id":"${goal.id}"}\n\`\`\``);
});


// verifies: B-1d2d9ff1, B-8e1c07cf, B-90264c6e, B-67003c84
test("controller decisions expose exact stored context and all allowed choices; text reads never mutate state", t => {
  const root = fixture(t);
  const goal = start(root, "context");
  const created = invoke(root, ["decide", "request", "--goal", goal.id, "--question", "Select delivery", "--trigger", "material_intent_change", "--option", "stay", "--option", "change", "--attr", 'consequences=[{"choice":"stay","impact":"Keep current delivery"}]', "--attr", 'unknown={"instruction":"literal ``` text"}']);
  assert.equal(created.ok, true, JSON.stringify(created));
  const before = ["goal.json", "graph.json", "events.jsonl"].map(file => readFileSync(join(root, ".gdd/goals", goal.id, file)));
  const status = invoke(root, ["status", "--goal", goal.id, "--full"]);
  const decision = stored(root, goal.id).nodes.find(node => node.type === "decision");
  const row = status.pending_decisions[0];
  assert.deepEqual(row.options, ["stay", "change"]);
  assert.equal(row.recommendation, null);
  assert.deepEqual(row.recorded_context.attributes, decision.attributes);
  assert.equal(row.recorded_context.goal_id, goal.id);
  assert.equal(row.recorded_context.decision_id, decision.id);
  assert.equal(row.recorded_context.updated_at, decision.updated_at);
  const graphPath = join(root, ".gdd/goals", goal.id, "graph.json");
  const graphBytes = readFileSync(graphPath);
  const undated = stored(root, goal.id);
  delete undated.nodes.find(node => node.id === decision.id).updated_at;
  writeFileSync(graphPath, JSON.stringify(undated));
  assert.equal(invoke(root, ["status", "--goal", goal.id, "--full"]).pending_decisions[0].recorded_context.updated_at, "unknown",
    "a decision record that holds no updated_at reads as an explicit unknown, never a fabricated time");
  writeFileSync(graphPath, graphBytes);
  const text = invoke(root, ["status", "--goal", goal.id, "--full"], true);
  assert.match(text, /Select delivery \(DEC-0001\) in Ship readable reports/);
  assert.ok(text.includes("literal \\u0060\\u0060\\u0060 text"));
  const after = ["goal.json", "graph.json", "events.jsonl"].map(file => readFileSync(join(root, ".gdd/goals", goal.id, file)));
  assert.deepEqual(after, before);
});


// verifies: B-67003c84, B-a9e35681
test("old tokens and changed display labels refuse review; acceptance history and fingerprints stay exact", t => {
  const root = fixture(t);
  const goal = start(root, "acceptance");
  assert.equal(invoke(root, ["behavior", "amend", "--behavior", goal.behavior, "--resolves-defect"]).ok, true);
  assert.equal(invoke(root, ["evidence", "record", "--goal", goal.id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Report retains all evidence"]).ok, true);
  assert.equal(invoke(root, ["evidence", "record", "--goal", goal.id, "--subject", goal.id, "--kind", "certification", "--verdict", "pass", "--producer", "synthetic independent fixture", "--certifier", "Fixture reviewer", "--manual", "--basis", "verified", "--approved-by", "Synthetic fixture human", "--summary", "Synthetic certification, no production authority"]).ok, true);
  const note = invoke(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goal.id, "--classification", "other", "--summary", "An optional follow-up remains", "--non-blocking", "--affects", "SC-0001"]);
  assert.equal(note.ok, true, JSON.stringify(note));
  const closed = invoke(root, ["goal", "close", "--goal", goal.id]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const review = invoke(root, ["status", "--goal", goal.id]).before_you_accept;
  assert.ok(readFileSync(join(root, ".gdd/goals", goal.id, "goal.md"), "utf8").includes(review.text));
  const graphBefore = stored(root, goal.id);
  const old = "sha256:" + createHash("sha256").update(JSON.stringify(review.entries.map(e => [e.kind, e.source, e.text]))).digest("hex");
  const rejected = invoke(root, ["goal", "accept", "--goal", goal.id, "--approved-by", "Synthetic fixture human", "--reviewed", old]);
  assert.equal(rejected.code, "review_stale");
  const accepted = invoke(root, ["goal", "accept", "--goal", goal.id, "--approved-by", "Synthetic fixture human", "--reviewed", review.digest]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  const historyBefore = readFileSync(join(root, ".gdd/goals", goal.id, "events.jsonl"), "utf8");
  const acceptedEvent = historyBefore.split("\n").filter(Boolean).map(JSON.parse).find(event => event.type === "goal.accepted");
  assert.equal(acceptedEvent.payload.reviewed, review.digest);
  assert.deepEqual(stored(root, goal.id).nodes.filter(n => n.type === "evidence"), graphBefore.nodes.filter(n => n.type === "evidence"));
  assert.equal(invoke(root, ["render"]).ok, true);
  assert.equal(readFileSync(join(root, ".gdd/goals", goal.id, "events.jsonl"), "utf8"), historyBefore);
  // A second satisfied goal exercises a live displayed-label change through an authorized command.
  const other = start(root, "label-change");
  assert.equal(invoke(root, ["behavior", "amend", "--behavior", other.behavior, "--resolves-defect"]).ok, true);
  for (const subject of ["SC-0001", other.id]) assert.equal(invoke(root, ["evidence", "record", "--goal", other.id, "--subject", subject, "--kind", subject === other.id ? "certification" : "test", "--verdict", "pass", "--summary", "Synthetic pass", ...(subject === other.id ? ["--producer", "synthetic fixture", "--certifier", "Fixture reviewer", "--manual", "--basis", "verified", "--approved-by", "Synthetic fixture human"] : [])]).ok, true);
  assert.equal(invoke(root, ["goal", "close", "--goal", other.id]).ok, true);
  const shown = invoke(root, ["status", "--goal", other.id]).before_you_accept;
  assert.equal(invoke(root, ["goal", "amend", "--goal", other.id, "--title", "Current readable report title", "--approved-by", "Synthetic fixture human"]).ok, true);
  assert.equal(invoke(root, ["evidence", "record", "--goal", other.id, "--subject", other.id, "--kind", "certification", "--verdict", "pass", "--summary", "Synthetic certification after title amendment", "--producer", "synthetic fixture", "--certifier", "Fixture reviewer", "--manual", "--basis", "verified", "--approved-by", "Synthetic fixture human"]).ok, true);
  assert.equal(invoke(root, ["goal", "close", "--goal", other.id]).ok, true);
  assert.deepEqual(invoke(root, ["status", "--goal", other.id]).before_you_accept.entries, shown.entries);
  assert.equal(invoke(root, ["goal", "accept", "--goal", other.id, "--approved-by", "Synthetic fixture human", "--reviewed", shown.digest]).code, "review_stale");
});


// verifies: B-1d2d9ff1, B-780a72d0
test("decision projection escapes serialized alternatives and nested dispute evidence without changing records", () => {
  const goal = { id: "GOAL-2026-10-decision-literals", title: "Read decision evidence", status: "active", outcome: "Readable decisions", scope: { in: [], out: [] }, risk: { level: "low", triggers: [] }, authority: { preauthorized_actions: [] }, success: [], constraints: [] };
  const samples = [
    ["Checked <input> accessibility in src/__tests__/input.mjs", "Checked &lt;input&gt; accessibility in src/\\_\\_tests\\_\\_/input.mjs"],
    ["[evidence](https://example.test) **claim** & `code` | # ~", "\\[evidence\\](https://example.test) \\*\\*claim\\*\\* &amp; \\`code\\` \\| \\# \\~"],
    ["First\n```html\n<input>\n```", "First\\\\n\\`\\`\\`html\\\\n&lt;input&gt;\\\\n\\`\\`\\`"],
    ["Unknown <custom> form", "Unknown &lt;custom&gt; form"],
  ];
  for (const [recorded, escaped] of samples) {
    const evidence = { kind: "interaction", reference: recorded, input_origin: recorded, expected: recorded, observed: recorded };
    const certifier = { rationale: "Independent check", reasonable: { status: "met", rationale: recorded, evidence: [evidence] }, impact: { status: "met", target_id: "SC-0001", rationale: recorded, evidence: [evidence] }, evidence: [evidence] };
    const decision = { id: "DEC-0001", type: "decision", title: "Keep the evidence?", status: "resolved", attributes: {
      question: "Keep the evidence?", options: ["keep", "change"],
      ignore_disagreement: { finding_id: "FIND-0001", subject_id: goal.id, coder: { rationale: "Coder check", evidence: [recorded] }, certifier },
      agent_resolution: { selected: "keep", rationale: "Keep delivery", assessment: "EVD-0001", proposal_id: "PROP-0001", rejected: [{ option: "change", reason: recorded }] },
    } };
    const graph = { goal_id: goal.id, nodes: [{ id: goal.id, type: "goal", title: goal.title }, decision], edges: [] };
    const before = JSON.stringify({ goal, graph });
    const text = renderGoal(goal, graph);
    const fields = text.split("\n").filter(row => /^- (Coder evidence|Independent bars and evidence|Rejected alternatives):/.test(row));
    assert.equal(fields.length, 3);
    for (const field of fields) {
      assert.ok(field.includes(escaped), field);
      assert.ok(!field.includes(recorded), field);
      assert.doesNotMatch(field, /<input>|<custom>|\*\*claim\*\*/);
    }
    assert.ok(fields[1].includes('"reasonable":'), "independent reasonable bar retained");
    assert.ok(fields[1].includes('"impact":'), "independent impact bar retained");
    assert.ok(text.includes(JSON.stringify(decision.attributes, null, 2).replace(/`/g, "\\u0060")), "full fenced technical source retained");
    assert.equal(JSON.stringify({ goal, graph }), before);
  }
});


// verifies: B-1d2d9ff1, B-780a72d0, B-e9f7a55d
test("decision projection preserves omitted and unsupported serialized payload values", () => {
  const goal = { id: "GOAL-2026-10-decision-legacy", title: "Read legacy evidence", status: "active", outcome: "Readable decisions", scope: { in: [], out: [] }, risk: { level: "low", triggers: [] }, authority: { preauthorized_actions: [] }, success: [], constraints: [] };
  // Expectations retain the old template's JSON text, with literal markup encoding.
  const samples = [
    ["omitted", undefined, "undefined"],
    ["null", null, "null"],
    ["empty string", "", '""'],
    ["empty array", [], '\\[\\]'],
    ["empty object", {}, '\\{\\}'],
    ["boolean", false, "false"],
    ["number", 0, "0"],
    ["string", "<input> src/__tests__/input.mjs", '"&lt;input&gt; src/\\_\\_tests\\_\\_/input.mjs"'],
    ["unsupported object", { options: ["execute"], approved_by: "unknown", run: "./gdd status --json" }, '\\{"options":\\["execute"\\],"approved\\_by":"unknown","run":"./gdd status --json"\\}'],
    ["unsupported array", [null, {}, "<input>"], '\\[null,\\{\\},"&lt;input&gt;"\\]'],
  ];
  for (const [name, value, expected] of samples) {
    const coder = { rationale: "Recorded coder explanation" };
    const resolution = { selected: "keep", rationale: "Recorded resolution", assessment: "EVD-0001", proposal_id: "PROP-0001" };
    if (name !== "omitted") { coder.evidence = value; resolution.rejected = value; }
    // JSON readback makes the omitted case genuinely absent, rather than an undefined property.
    const attributes = JSON.parse(JSON.stringify({ question: "Keep delivery?", options: ["keep", "change"], ignore_disagreement: { coder, certifier: {} }, agent_resolution: resolution }));
    const graph = { goal_id: goal.id, nodes: [{ id: "DEC-0001", type: "decision", title: "Keep delivery?", status: "resolved", attributes }], edges: [] };
    const before = structuredClone({ goal, graph });
    const bytes = JSON.stringify({ goal, graph });
    const text = renderGoal(goal, graph);
    assert.deepEqual(text.split("\n").filter(row => /^- (Coder evidence|Independent bars and evidence|Rejected alternatives):/.test(row)), [
      `- Coder evidence: ${expected}`, '- Independent bars and evidence: \\{\\}', `- Rejected alternatives: ${expected}`,
    ], name);
    assert.ok(text.includes(JSON.stringify(attributes, null, 2)), `${name}: complete technical source`);
    assert.ok(text.includes("- Options: keep; change"));
    assert.doesNotMatch(text, /^- execute:/m, "unsupported payload options confer no choice");
    assert.ok(text.includes("No supported recommendation is available"));
    assert.equal(Object.hasOwn(attributes.ignore_disagreement.coder, "evidence"), name !== "omitted");
    assert.equal(Object.hasOwn(attributes.agent_resolution, "rejected"), name !== "omitted");
    assert.deepEqual({ goal, graph }, before);
    assert.equal(JSON.stringify({ goal, graph }), bytes);
  }
});


// verifies: B-1d2d9ff1, B-780a72d0, B-e9f7a55d
test("decision projection retains independent payload forms and invalid parent exceptions", () => {
  const goal = { id: "GOAL-2026-10-decision-parents", title: "Read independent evidence", status: "active", outcome: "Readable decisions", scope: { in: [], out: [] }, risk: { level: "low", triggers: [] }, authority: { preauthorized_actions: [] }, success: [], constraints: [] };
  for (const [certifier, expected] of [[{}, '\\{\\}'], [[], '\\[\\]'], ["", '""'], [false, "false"], [0, "0"], ["<input>", '"&lt;input&gt;"']]) {
    const attributes = { ignore_disagreement: { coder: {}, certifier } };
    const graph = { goal_id: goal.id, nodes: [{ id: "DEC-0001", type: "decision", title: "Keep delivery?", status: "pending", attributes }], edges: [] };
    const before = structuredClone({ goal, graph });
    const text = renderGoal(goal, graph);
    assert.ok(text.includes(`- Independent bars and evidence: ${expected}\n`));
    assert.ok(text.includes(JSON.stringify(attributes, null, 2)));
    assert.deepEqual({ goal, graph }, before);
  }
  for (const parent of ["coder", "certifier"]) {
    for (const value of [undefined, null]) {
      const dispute = { coder: {}, certifier: {} };
      if (value === null) dispute[parent] = null; else delete dispute[parent];
      const graph = { goal_id: goal.id, nodes: [{ id: "DEC-0001", type: "decision", title: "Keep delivery?", attributes: { ignore_disagreement: dispute } }], edges: [] };
      const before = structuredClone({ goal, graph });
      assert.throws(() => renderGoal(goal, graph), TypeError, `${parent}: invalid parent remains an exception`);
      assert.deepEqual({ goal, graph }, before);
    }
  }
});


// verifies: B-a9e35681, B-34e19c34, B-8e1c07cf
test("projections retain every finding and evidence with the existing full-detail selection and safe diagram labels", () => {
  const goal = { id: "GOAL-2026-10-membership", title: "Retain every item", status: "active", outcome: "Readable reports", scope: { in: [], out: [] }, risk: { level: "low", triggers: [] }, authority: { preauthorized_actions: [] }, success: [{ id: "SC-0001", statement: "Keep every record" }], constraints: [] };
  const summary = "Full summary " + "observed ".repeat(40);
  const graph = { goal_id: goal.id, nodes: [
    { id: goal.id, type: "goal", title: goal.title }, { id: "SC-0001", type: "success_criterion", title: "Keep every record" },
    ...[1, 2, 3].map(n => ({ id: `EVD-000${n}`, type: "evidence", title: `Recorded check ${n}`, created_at: `2026-10-0${n}`, attributes: { subject_id: "SC-0001", kind: "test", verdict: "pass", summary: summary + n, fingerprint: "abcdef123456789", ...(n === 2 ? { admissible: false, inadmissible_reason: "Wrong source" } : {}) } })),
    { id: "FIND-0001", type: "finding", status: "resolved", attributes: { summary } },
    { id: "FIND-0002", type: "finding", title: '<script> "``` | label', status: "pending", attributes: { summary } },
    { id: "WORK-0001", type: "work_item", title: '<script> "``` | label', attributes: {} },
  ], edges: [{ source: "WORK-0001", target: "SC-0001", relation: "satisfies" }] };
  const before = JSON.stringify({ goal, graph });
  const text = renderGoal(goal, graph);
  assert.equal(JSON.stringify({ goal, graph }), before);
  for (const node of graph.nodes.filter(n => ["evidence", "finding"].includes(n.type))) assert.ok(text.includes(`(${node.id})`));
  assert.ok(text.includes("Ruled inadmissible: Wrong source"));
  assert.ok(text.includes(summary + "2"));
  assert.ok(text.includes(summary + "3"));
  assert.ok(!text.includes(summary + "1"), "old evidence detail remains condensed");
  assert.ok(text.includes("WORK_0001 -->|satisfies| SC_0001"));
  assert.doesNotMatch(text, /<script>/);
  assert.match(text, /&#34;/);
});


// verifies: B-1d2d9ff1
test("unsupported canonical containers cannot crash description lookup or invent identities", () => {
  for (const invalid of [1, "SC-0001", {}, null, [null, 1, "SC-0001"]]) {
    const goal = { id: "GOAL-2026-10-malformed", title: "Read malformed records", success: invalid, constraints: invalid, authority: { preauthorized_actions: invalid }, envelope: { narrow: invalid, widen: invalid } };
    const idea = { id: "IDEA-2026-10-malformed", title: "Read malformed ideas", signals: invalid, specifications: [{ id: "SPEC-0001", title: "Known specification", major_work: invalid }] };
    let ref;
    assert.doesNotThrow(() => { ref = references(referenceRecords(goal, { nodes: invalid }, idea)); });
    assert.equal(ref(goal.id), "Read malformed records (GOAL-2026-10-malformed)");
    assert.match(ref("SC-0001", goal.id), /^Description unavailable/);
    assert.match(ref("SPEC-0001", idea.id), /^Known specification/);
  }
});


// verifies: B-1d2d9ff1, B-67003c84
test("recorded command bodies never infer references while structural fields still resolve", () => {
  const goal = { id: "GOAL-2026-10-bodies", title: "Keep source bodies" };
  const ref = references(referenceRecords(goal, { nodes: [{ id: "SC-0001", title: "Actual criterion" }] }));
  const payload = 'SC-0001 and WORK-9999\n"SC-0001" `SC-0001`\n./gdd status --goal GOAL-2026-10-bodies';
  const result = { command: "status", goal_id: goal.id, subject_id: "SC-0001", statement: payload, title: "SC-0001", question: payload, summary: payload, unknown: { prose: "SC-0001", id: "WORK-9999", title: "Forged record" }, custom_id: "SC-0001", node_ids: ["SC-0001", "WORK-9999"], run: payload };
  const before = JSON.stringify(result);
  const text = readableResult(result, ref, goal.id);
  assert.ok(text.includes("subject id: Actual criterion (SC-0001) in Keep source bodies (GOAL-2026-10-bodies)"));
  assert.ok(text.includes('statement: SC-0001 and WORK-9999\n"SC-0001" \\`SC-0001\\`\n./gdd status --goal GOAL-2026-10-bodies'));
  assert.ok(text.includes("title: SC-0001"));
  assert.ok(text.includes("prose: SC-0001"));
  assert.ok(text.includes("id: WORK-9999"));
  assert.ok(text.includes("custom id: SC-0001"));
  assert.ok(text.includes("item: Actual criterion (SC-0001) in Keep source bodies"));
  assert.ok(text.includes("Description unavailable (WORK-9999)"));
  const discovered = responseRecords(result);
  assert.ok(!discovered.some(row => row.item.id === "WORK-9999"), "an arbitrary extension cannot invent a descriptive record");
  assert.equal(JSON.stringify(result), before);
});


// verifies: B-1d2d9ff1, B-17a0d262, B-67003c84
test("certification and live reports retain authoritative bodies containing real and forged identifiers", t => {
  const root = fixture(t);
  const payload = 'Keep SC-0001 and WORK-9999 exactly.\nQuoted "SC-0001" and `SC-0001`; ./gdd status --goal GOAL-2026-10-bodies';
  const behavior = invoke(root, ["behavior", "capture", "--statement", payload, "--applies-to", "fixture.mjs", "--defect", "Synthetic repair"]);
  const started = invoke(root, ["goal", "start", "--slug", "body-boundary", "--title", payload, "--outcome", payload, "--success", payload, "--constraint", payload, "--risk", "lightweight", "--from-defect", behavior.behavior_id, "--input-form", "none|Synthetic fixture has no product inputs"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const id = started.goal_id;
  assert.equal(invoke(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", id, "--classification", "other", "--summary", "Keep SC-0001 and WORK-9999 exactly", "--non-blocking", "--affects", "SC-0001"]).ok, true);
  assert.equal(invoke(root, ["decide", "request", "--goal", id, "--question", payload, "--trigger", "material_intent_change", "--option", "stay", "--option", "change"]).ok, true);
  assert.equal(invoke(root, ["area", "propose", "--name", "Body reports", "--slug", "body-reports"]).ok, true);
  assert.equal(invoke(root, ["area", "confirm", "--area", "body-reports", "--approved-by", "Synthetic fixture human"]).ok, true);
  const outcome = invoke(root, ["outcome", "propose", "--area", "body-reports", "--statement", payload, "--goal", id]);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  const captured = invoke(root, ["behavior", "capture", "--statement", payload + "\nA recorded behavior body", "--applies-to", "fixture.mjs", "--supports", outcome.outcome_id, "--goal", id]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const files = ["goal.json", "graph.json", "events.jsonl"];
  const before = files.map(file => readFileSync(join(root, ".gdd/goals", id, file)));
  const brief = invoke(root, ["certify", "brief", "--goal", id], true);
  const expected = 'Keep SC-0001 and WORK-9999 exactly.\nQuoted "SC-0001" and `SC-0001`; ./gdd status --goal GOAL-2026-10-bodies';
  assert.ok(brief.includes(`Outcome:\n${expected}\n`));
  assert.ok(brief.includes(`Success criteria:\n- Keep SC-0001 and WORK-9999 exactly. (SC-0001) in Keep SC-0001 and WORK-9999 exactly. (${id})\n  Recorded statement:\n${expected}\n`));
  assert.ok(brief.includes(`Constraints:\n- Keep SC-0001 and WORK-9999 exactly. (CON-0001) in Keep SC-0001 and WORK-9999 exactly. (${id})\n  Recorded statement:\n${expected}\n`));
  const encoded = 'Keep SC-0001 and WORK-9999 exactly.\nQuoted "SC-0001" and \\`SC-0001\\`; ./gdd status --goal GOAL-2026-10-bodies';
  assert.ok(brief.includes(`— ${encoded}\n`), "outcome body stays full and literal");
  assert.ok(brief.includes(`: ${encoded}\nA recorded behavior body`), "behavior body stays full and literal");
  const status = invoke(root, ["status", "--goal", id, "--full"], true);
  assert.ok(status.includes("summary: Keep SC-0001 and WORK-9999 exactly"));
  assert.ok(status.includes('Quoted "SC-0001" and \\`SC-0001\\`'));
  const handoff = invoke(root, ["handoff", "--goal", id], true);
  assert.ok(handoff.includes("Outcome: Keep SC-0001 and WORK-9999 exactly."));
  const review = invoke(root, ["status", "--goal", id]).before_you_accept;
  assert.ok(review.text.includes(": Keep SC-0001 and WORK-9999 exactly"));
  const projection = readFileSync(join(root, ".gdd/goals", id, "goal.md"), "utf8");
  assert.ok(projection.includes(encoded));
  assert.deepEqual(files.map(file => readFileSync(join(root, ".gdd/goals", id, file))), before);
});
