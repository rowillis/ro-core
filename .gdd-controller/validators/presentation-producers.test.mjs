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
import { testShell } from "../lib/run.mjs";
import { acceptancePresentation, decisionExplanation, literal, readableProse, readableResult, referenceRecords, references, responseRecords, workspaceReferences } from "../lib/presentation.mjs";
import { costTotals, renderCostRows } from "../lib/cost.mjs";
import { renderGoal, renderIdea } from "../lib/render.mjs";
import { paths } from "../lib/core.mjs";
import { validateGoal, VALIDATORS } from "../lib/audit.mjs";
import { INPUT_FORMS_STUB, OUTCOME_DELTA_STUB } from "../lib/plans.mjs";
import { validateAgainst } from "../lib/schema.mjs";
import { controller, fixedNow, invoke, anyAttempt, fixture, start, stored } from "./presentation-fixture.mjs";


// verifies: B-1d2d9ff1
test("idea projection retains full multiline recorded bodies beside short labels", () => {
  const body = 'First SC-0001\nSecond WORK-9999 and `SC-0001`';
  const idea = { id: "IDEA-2026-10-bodies", title: body, status: "open", revision: 1, need: body, source: "Synthetic fixture", beneficiaries: [], desired_outcomes: [], constraints: [], risks: [], evaluations: [], specifications: [], solution_options: [], signals: [{ id: "SIG-0001", statement: body }], assumptions: [{ id: "ASM-0001", statement: body, evidence_refs: [] }], open_questions: [{ id: "Q-0001", question: body, status: "open" }] };
  const before = JSON.stringify(idea);
  const text = renderIdea(idea);
  assert.ok(text.includes('First SC-0001\nSecond WORK-9999 and \\`SC-0001\\`'));
  for (const id of ["SIG-0001", "ASM-0001", "Q-0001"]) assert.ok(text.includes(`First SC-0001 (${id}) in First SC-0001 (${idea.id})`));
  assert.equal(JSON.stringify(idea), before);
});


// verifies: B-0213321a, B-1ede1e12, B-1d2d9ff1
test("governing projection retains complete literal bodies and honest unsupported sources", t => {
  const root = fixture(t);
  const { id } = start(root, "governing-bodies");
  const goal = stored(root, id, "goal.json");
  const graph = stored(root, id);
  const cases = [
    ["First governing obligation.\nSecond governing obligation must remain visible.", "First governing obligation.\nSecond governing obligation must remain visible."],
    ["Long obligation. ".repeat(80), "Long obligation. ".repeat(80)],
    ["Long first obligation. ".repeat(40) + "\n" + "Long second obligation. ".repeat(40), "Long first obligation. ".repeat(40) + "\n" + "Long second obligation. ".repeat(40)],
    ['Quoted "SC-0001" and `SC-0001`\n<script> & [WORK-0001](bad) | **rule** # heading', 'Quoted "SC-0001" and \\`SC-0001\\`\n&lt;script&gt; &amp; \\[WORK-0001\\](bad) \\| \\*\\*rule\\*\\* \\# heading'],
  ];
  const before = JSON.stringify({ goal, graph });
  for (const [statement, expected] of cases) {
    const options = { governing: [{ behavior_id: "B-12345678", statement, matched_path: "sample.mjs", disposition: "preserved" }] };
    const text = renderGoal(goal, graph, options);
    const section = text.slice(text.indexOf("## Governing behaviors"), text.indexOf("## Risk"));
    const body = section.slice(section.indexOf("**\n\n") + 4);
    assert.ok(body.endsWith("\n\n"), "section boundary has two layout newlines");
    assert.equal(body.slice(0, -2), expected, "complete recorded body, independently escaped fixture expectation");
    assert.ok(section.includes("sample.mjs | preserved"));
    if (statement === cases[0][0]) {
      const result = { current_keeps_second_obligation: text.includes("Second governing obligation must remain visible.") };
      assert.equal(result.current_keeps_second_obligation,true,'governing behavior second obligation disappeared');
      const changed = renderGoal(goal, graph, { governing: [{ ...options.governing[0], statement: statement.replace("Second governing obligation must remain visible.", "Changed second obligation.") }] });
      assert.ok(changed.includes("First governing obligation. (B-12345678)"));
      assert.ok(changed.includes("First governing obligation.\nChanged second obligation."));
      assert.ok(!changed.includes("Second governing obligation must remain visible."));
    }
  }
  for (const statement of [undefined, null, "", "  ", 42, {}, ["Invented body"]]) {
    const text = renderGoal(goal, graph, { governing: [{ behavior_id: "B-12345678", statement, title: "Invented body", matched_path: "sample.mjs", disposition: "undisposed" }], unreadable: [{ path: ".gdd/behaviors/B-87654321.json" }] });
    const section = text.slice(text.indexOf("## Governing behaviors"), text.indexOf("## Risk"));
    assert.ok(section.includes("Description unavailable (B-12345678)"));
    assert.ok(section.includes("list may be incomplete"));
    assert.ok(section.includes("B-87654321.json"));
    assert.ok(!section.includes("Invented body"));
    assert.ok(!section.includes("**\n\n"));
  }
  assert.equal(JSON.stringify({ goal, graph }), before);
});


// verifies: B-0213321a, B-1ede1e12, B-1d2d9ff1
test("actual catalog reaches governing projection with later-line changes and canonical bytes intact", t => {
  const root = fixture(t);
  const statement = 'First catalog obligation.\nSecond catalog obligation with "SC-0001" and `SC-0001`.';
  const captured = invoke(root, ["behavior", "capture", "--statement", statement, "--applies-to", "fixture.mjs"]);
  assert.equal(captured.ok, true);
  const { id } = start(root, "catalog-bodies", "Catalog body owner", ["--in", "fixture.mjs"]);
  const files = ["goal.json", "graph.json", "events.jsonl"];
  const before = files.map(file => readFileSync(join(root, ".gdd/goals", id, file)));
  assert.equal(invoke(root, ["render"]).ok, true);
  const text = readFileSync(join(root, ".gdd/goals", id, "goal.md"), "utf8");
  const expected = 'First catalog obligation.\nSecond catalog obligation with "SC-0001" and \\`SC-0001\\`.';
  assert.ok(text.includes(`**First catalog obligation. (${captured.behavior_id})**\n\n${expected}\n`));
  assert.deepEqual(files.map(file => readFileSync(join(root, ".gdd/goals", id, file))), before);
  assert.equal(invoke(root, ["behavior", "amend", "--behavior", captured.behavior_id, "--statement", statement.replace("Second catalog", "Changed catalog")]).ok, true);
  assert.equal(invoke(root, ["render"]).ok, true);
  const changed = readFileSync(join(root, ".gdd/goals", id, "goal.md"), "utf8");
  assert.ok(changed.includes(`**First catalog obligation. (${captured.behavior_id})**\n\n${expected.replace("Second catalog", "Changed catalog")}\n`));
  assert.ok(!changed.includes(expected));
});


// verifies: B-0213321a, B-1d2d9ff1, B-df3289b9, B-3723384b
test("complete projection bodies keep literal identities despite different labels and repeated owners", () => {
  const body = 'First "SC-0001" and `WORK-0001`.\nSecond <rule> & [SC-0001](bad).';
  const expected = 'First "SC-0001" and \\`WORK-0001\\`.\nSecond &lt;rule&gt; &amp; \\[SC-0001\\](bad).';
  const owners = ["First source owner", "Second source owner"];
  for (const [index, title] of owners.entries()) {
    const goal = { id: `GOAL-2026-10-body-owner-${index}`, title, status: "satisfied", outcome: body, scope: { in: [], out: [] }, risk: { level: "low", triggers: [] }, authority: { preauthorized_actions: [] }, success: [{ id: "SC-0001", statement: body }], constraints: [{ id: "CON-0001", statement: body, behavior_id: "B-12345678" }] };
    const graph = { nodes: [{ id: "WORK-0001", type: "work_item", title: `${title} task`, attributes: {} }, { id: "EVD-0001", type: "evidence", title: `${title} check`, attributes: { summary: body, subject_id: "SC-0001", verdict: "pass", kind: "test" } }, { id: "FIND-0001", type: "finding", title: `${title} problem`, status: "pending", attributes: { summary: body } }], edges: [] };
    const other = { id: `GOAL-2026-10-body-owner-${1-index}`, title: owners[1-index] };
    const ref = references([...referenceRecords(goal, graph), ...referenceRecords(other, { nodes: [{ id: "WORK-0001", title: `${other.title} task` }, { id: "SC-0001", title: `${other.title} criterion` }] }), { item: { id: "B-12345678", statement: "Current catalog wording differs from frozen wording." }, source: "behavior catalog" }, { item: { id: "O-12345678", statement: body }, source: "outcome catalog" }]);
    const before = JSON.stringify({ goal, graph });
    const text = renderGoal(goal, graph, { reference: ref, catalogChanged: ["CON-0001"], outcomes: { outcomes: [{ id: "O-12345678", statement: body, area: "Body area", area_id: "AREA-body", status: "confirmed", relation: "delivered", supporting: [], goal_behaviors: [] }], awaiting_review: [] } });
    for (const [heading, nextHeading] of [["Success criteria", "Constraints"], ["Constraints", "Scope"], ["Outcomes", "Success criteria"]]) {
      const section = text.slice(text.indexOf(`## ${heading}\n`), text.indexOf(`## ${nextHeading}\n`));
      const start = section.indexOf("**\n\n") + 4;
      assert.equal(section.slice(start).split("\n\n")[0], expected);
    }
    assert.ok(text.includes(`**${title} check (EVD-0001)** — ${expected}\n`));
    assert.ok(text.includes(`**${title} problem (FIND-0001)** — ${expected}. Raised `));
    assert.ok(text.includes(`${title} task (WORK-0001)`));
    assert.ok(!text.includes(`${other.title} task (WORK-0001)`));
    assert.ok(text.includes("Current catalog wording differs from frozen wording."));
    assert.equal(JSON.stringify({ goal, graph }), before);
  }
});


// verifies: B-1d2d9ff1
test("required repair siblings retain actual owners and literal bodies while unknown containers remain literal", () => {
  const owner = { id: "GOAL-2026-10-repairs", title: "Repair delivery" };
  const foreign = { id: "GOAL-2026-10-foreign", title: "Other delivery" };
  const body = "WORK-0001 FIND-0001 `DEC-0001` ./gdd work start --node WORK-0001 <script>";
  const records = referenceRecords(owner, { nodes: [
    { id: "WORK-0001", title: "Repair current output" },
    { id: "FIND-0001", title: "Missing repair descriptions" },
    { id: "DEC-0001", type: "decision", attributes: { question: "Require this repair?" } },
    { id: "EVD-0001", type: "evidence", title: "Repair regression passed" },
  ] });
  records.push(...referenceRecords(foreign, { nodes: [{ id: "WORK-0001", title: "Repair another output" }] }));
  const result = { command: "status", goal_id: owner.id, required_repairs: [
    { work_id: "WORK-0001", finding_id: "FIND-0001", decision_id: "DEC-0001", evidence_id: "EVD-0001", subject_id: owner.id, summary: body, transcript_fingerprint: "sha256:exact" },
    { goal_id: foreign.id, work_id: "WORK-0001", finding_id: "FIND-0001" },
    { goal_id: "GOAL-2026-10-missing", work_id: "WORK-0001" },
    { work_id: "WORK-0001-extra", finding_id: null },
  ], required_repair: { work_id: "WORK-0001" },
    rows: [{ required_repairs: [{ work_id: "WORK-0001" }] }],
    unknown: { required_repairs: [{ id: "WORK-0001", title: "Invented description", work_id: "WORK-0001" }] },
    attributes: { required_repair: { work_id: "WORK-0001", body } }, run: body };
  const before = JSON.stringify(result);
  const ref = references([...records, ...responseRecords(result)]);
  const text = readableResult(result, ref, owner.id);
  assert.equal((text.match(/work id: Repair current output \(WORK-0001\) in Repair delivery/g) || []).length, 3);
  assert.ok(text.includes("finding id: Missing repair descriptions (FIND-0001) in Repair delivery"));
  assert.ok(text.includes("decision id: Require this repair? (DEC-0001) in Repair delivery"));
  assert.ok(text.includes("evidence id: Repair regression passed (EVD-0001) in Repair delivery"));
  assert.ok(text.includes("work id: Repair another output (WORK-0001) in Other delivery"));
  assert.ok(text.includes("finding id: Description unavailable (FIND-0001) in Other delivery"));
  assert.ok(text.includes("work id: Description unavailable (WORK-0001) — source unknown: record unavailable"));
  assert.ok(text.includes("work id: WORK-0001-extra"));
  assert.ok(text.includes("summary: WORK-0001 FIND-0001 \\`DEC-0001\\` ./gdd work start --node WORK-0001 &lt;script&gt;"));
  assert.ok(text.includes(`run: ${body}`));
  assert.ok(text.includes("work id: WORK-0001\n"));
  assert.deepEqual(JSON.parse(text.split("```json\n")[1].split("\n```\n")[0]), result.attributes);
  assert.ok(!responseRecords(result).some(row => row.item.title === "Invented description"));
  assert.equal(JSON.stringify(result), before);
});


// verifies: B-1d2d9ff1
test("missing release controller output and cost headings cite the canonical file", t => {
  const root = fixture(t);
  const id = "REL-2026-10-missing";
  const args = ["release", "add-goal", "--release", id, "--goal", "GOAL-2026-10-missing", "--dry-run"];
  const machine = invoke(root, args);
  assert.equal(machine.code, "no_such_release", JSON.stringify(machine));
  assert.equal(machine.details.given, id);
  const before = JSON.stringify(machine);
  const expected = `Description unavailable (${id}) — ${paths.release(".", id).replaceAll("\\", "/")}: record unavailable`;
  const text = invoke(root, args, true);
  assert.ok(text.includes(`no release matches ${id}`), text);
  assert.ok(text.includes(`given: ${expected}`), text);
  assert.ok(!text.includes(`${id}/release.json`), text);
  assert.equal(renderCostRows({ scope: "all goals", rows: [], totals: costTotals([]) }, workspaceReferences(root), id).split("\n")[0], `Cost: release ${expected}`);
  assert.equal(JSON.stringify(machine), before);
  assert.deepEqual(invoke(root, args), machine);
});


// verifies: B-1d2d9ff1
test("missing source siblings match canonical paths without guessing local ownership", t => {
  const root = fixture(t);
  const ref = workspaceReferences(root);
  for (const [id, path] of [
    ["GOAL-2026-10-missing", paths.goal(".", "GOAL-2026-10-missing")],
    ["GOAL-0001", paths.goal(".", "GOAL-0001")],
    ["B-ffffffff", paths.behavior(".", "B-ffffffff")],
    ["O-ffffffff", paths.outcome(".", "O-ffffffff")],
    ["AREA-missing", paths.area(".", "AREA-missing")],
    ["REL-0001", paths.release(".", "REL-0001")],
    [".gdd/plans/2026-10-missing.md", join(paths.plansRoot("."), "2026-10-missing.md")],
    ["SESSION-0123456789abcdef01234567", paths.session(".", "SESSION-0123456789abcdef01234567")],
  ]) assert.equal(ref(id), `Description unavailable (${id}) — ${path.replaceAll("\\", "/")}: record unavailable`);
  assert.equal(ref("WORK-0001"), "Description unavailable (WORK-0001) — source unknown: record unavailable");
});


// verifies: B-1d2d9ff1
test("missing release lookup preserves malformed identities, unsupported containers and literal bodies", t => {
  const root = fixture(t);
  const id = "REL-2026-10-missing";
  const body = `${id} ./gdd cost --release ${id}`;
  const result = { command: "status", release_id: id, unknown: { release_id: id }, summary: body, run: body, attributes: { release_id: id } };
  const before = JSON.stringify(result);
  const text = readableResult(result, workspaceReferences(root));
  assert.ok(text.includes(`release id: Description unavailable (${id}) — ${paths.release(".", id).replaceAll("\\", "/")}: record unavailable`), text);
  assert.ok(text.includes(`release id: ${id}\n`), text);
  assert.ok(text.includes(`summary: ${body}`), text);
  assert.ok(text.includes(`run: ${body}`), text);
  assert.deepEqual(JSON.parse(text.split("```json\n")[1].split("\n```\n")[0]), result.attributes);
  assert.equal(JSON.stringify(result), before);
  for (const bad of [`${id}/child`, `${id}.json`, `${id} extra`, "REL-"]) {
    const value = { command: "status", release_id: bad };
    const output = readableResult(value, workspaceReferences(root));
    assert.ok(output.includes(`release id: ${bad}`), output);
    assert.ok(!output.includes("Description unavailable"), output);
    assert.equal(workspaceReferences(root)(bad), `Description unavailable (${bad}) — source unknown: record unavailable`);
  }
  // The existing broader display grammar recognizes these, but canonical storage cannot be guessed.
  for (const unsupported of ["REL-short", "REL-2026-10-Missing"]) {
    const output = readableResult({ command: "status", release_id: unsupported }, workspaceReferences(root));
    assert.ok(output.includes(`Description unavailable (${unsupported}) — source unknown: record unavailable`), output);
    assert.ok(!output.includes(".gdd/releases/"), output);
  }
});


// verifies: B-1d2d9ff1
test("release cost siblings use explicit identities and keep unsupported scope bodies literal", () => {
  const ref = references([{ item: { id: "REL-2026-10-known", name: "Ship <safe> [release]" }, source: "release.json" }]);
  const result = { scope: "all goals", rows: [], totals: costTotals([]) };
  assert.equal(renderCostRows(result, ref).split("\n")[0], "Cost: all goals");
  assert.equal(renderCostRows(result, ref, "REL-2026-10-known").split("\n")[0], "Cost: release Ship &lt;safe&gt; \\[release\\] (REL-2026-10-known)");
  assert.equal(renderCostRows(result, ref, "REL-2026-10-missing").split("\n")[0], "Cost: release Description unavailable (REL-2026-10-missing) — source unknown: record unavailable");
  const body = "release REL-2026-10-known `REL-2026-10-known` ./gdd cost --release REL-2026-10-known";
  assert.equal(renderCostRows({ ...result, scope: body }, ref).split("\n")[0], "Cost: release REL-2026-10-known \\`REL-2026-10-known\\` ./gdd cost --release REL-2026-10-known");
});


// verifies: B-1d2d9ff1
test("checkpoint and session reports describe canonical sessions but preserve unsupported and literal provider identities", t => {
  const root = fixture(t);
  const { id: goal } = start(root, "session-readback");
  const session = invoke(root, ["session", "start", "--goal", goal, "--approved-by", "Synthetic fixture human", "--interval-seconds", "3600"]);
  assert.equal(session.ok, true, JSON.stringify(session));
  const id = session.session_id || session.session?.session_id;
  assert.match(id, /^SESSION-[a-f0-9]{24}$/);
  const path = join(root, `.gdd/sessions/${id}/session.json`);
  const before = readFileSync(path);
  const machine = invoke(root, ["session", "status", "--session", id]);
  const text = readableResult(machine, workspaceReferences(root));
  assert.ok(invoke(root, ["session", "status", "--session", id], true).includes("unsupported session flag combination"));
  assert.ok(text.includes(`Description unavailable (${id}) — .gdd/sessions/${id}/session.json: no usable description recorded`), text);
  assert.equal(machine.session_id, id);
  assert.deepEqual(readFileSync(path), before);
  rmSync(path);
  assert.ok(readableResult({ command: "status", session_id: id }, workspaceReferences(root)).includes(`.gdd/sessions/${id}/session.json:`));
  assert.equal(invoke(root, ["session", "status", "--session", id]).timing, "known");
  writeFileSync(path, before);
  const body = `${id} ./gdd session resume --session ${id}`;
  const value = { command: "status", checkpoint: { session_id: id }, session_ids: [id], unknown: { session_id: id }, summary: body, run: body };
  const output = readableResult(value, workspaceReferences(root));
  assert.ok(output.includes(`session id: Description unavailable (${id})`));
  assert.ok(output.includes(`session id: ${id}\n`));
  assert.ok(output.includes(`summary: ${body}`));
  assert.ok(output.includes(`run: ${body}`));
  for (const bad of ["SESSION-short", `${id}-extra`, `${id}/child`, "provider-session-id"]) {
    assert.ok(readableResult({ command: "status", session_id: bad }, workspaceReferences(root)).includes(`session id: ${bad}`));
    assert.ok(!readableResult({ command: "status", session_id: bad }, workspaceReferences(root)).includes("Description unavailable"));
  }
});


// verifies: B-1d2d9ff1
test("unsupported repair container shapes cannot invent references or descriptions", () => {
  const goal = { id: "GOAL-2026-10-shapes", title: "Repair shapes" };
  const ref = references(referenceRecords(goal, { nodes: [{ id: "WORK-0001", title: "Actual repair" }] }));
  for (const result of [
    { required_repairs: { id: "WORK-0001", title: "Invented repair", work_id: "WORK-0001" } },
    { required_repair: [{ id: "WORK-0001", title: "Invented repair", work_id: "WORK-0001" }] },
    { required_repairs: "WORK-0001" },
  ]) {
    const value = { command: "status", goal_id: goal.id, ...result };
    const output = readableResult(value, ref, goal.id);
    assert.ok(!output.includes("Actual repair"), output);
    assert.ok(!output.includes("Invented repair (WORK-0001)"), output);
    assert.ok(!responseRecords(value).some(row => row.item.title === "Invented repair"));
  }
});


// verifies: B-1d2d9ff1
test("slice, unreadable-plan and completion containers reject unsupported forms and retain resolvable literal bodies", () => {
  const goal = { id: "GOAL-2026-10-known-ledger", title: "Known delivery" };
  const plan = { id: ".gdd/plans/2026-10-known-ledger.md", title: "Known plan" };
  const ref = references([{ item: goal }, { item: plan }, { item: { id: "2", title: "Known slice" }, owner: plan }, { item: { id: "WORK-0001", title: "Known work" }, owner: goal }]);
  const body = `${goal.id} "WORK-0001" \`WORK-0001\` ./gdd work start --goal ${goal.id} --node WORK-0001`;
  const subjects = new Map([[JSON.stringify([goal.id, "work_terminal"]), ["WORK-0001"]]]);
  const value = { command: "fixture", goal_id: goal.id, plan: plan.id, slices: { pending: [{ slice: 2, state: "deferred", reason: body }], emitted: [], dropped: [], problems: [{ line: 1, text: body, expected: body }], commands: [body], reminder: body }, checks: [{ id: "work_terminal", errors: [body] }], arbitrary: { plan: plan.id, slice: 2, checks: [{ id: "work_terminal", errors: [body] }] } };
  const original = structuredClone(value);
  const text = readableResult(value, ref, goal.id, subjects);
  assert.ok(text.includes("slice: Known slice (2) in Known plan"), text);
  assert.equal((text.match(/Check subject:/g) || []).length, 1);
  assert.ok(text.includes(`reason: ${literal(body)}`), text);
  assert.ok(text.includes(`text: ${literal(body)}`), text);
  assert.ok(text.includes(`item: ${literal(body)}`), text);
  assert.deepEqual(value, original);
  for (const malformed of ["opaque", { pending: {}, emitted: [], dropped: [], problems: [] }, { pending: [{ slice: "2" }], emitted: [], dropped: [], problems: [] }, { pending: [{ slice: 2 }], emitted: [], dropped: [], problems: [], extension: { goal_id: goal.id } }]) {
    const rendered = readableResult({ command: "fixture", plan: plan.id, slices: malformed }, ref);
    assert.ok(!rendered.includes("Known slice"), rendered);
  }
  for (const malformed of [{ plan: plan.id, problems: [] }, [{ plan: plan.id, problems: "opaque" }], [{ plan: "opaque", problems: [] }]]) {
    const rendered = readableResult({ command: "fixture", plan_slices_unreadable: malformed }, ref);
    assert.ok(!rendered.includes("Known plan"), rendered);
  }
  assert.ok(!readableResult({ command: "fixture", goal_id: goal.id, checks: { id: "work_terminal", errors: [] } }, ref, goal.id, subjects).includes("Check subject:"));
  assert.ok(!readableResult({ command: "fixture", details: { failing: [{ id: "work_terminal", errors: [] }], extension: body } }, ref, goal.id, subjects).includes("Check subject:"));
});


// verifies: B-1d2d9ff1
test("completion producers explain actual finding decision invalidation retry and behavior siblings", t => {
  const root = fixture(t);
  const goal = start(root, "predicate-subjects", "Explain completion subjects");
  for (const summary of ["First blocking observation", "Second blocking observation"]) {
    assert.equal(invoke(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goal.id, "--classification", "other", "--summary", summary]).ok, true);
  }
  for (const question of ["Choose the first consequence?", "Choose the second consequence?"]) {
    assert.equal(invoke(root, ["decide", "request", "--goal", goal.id, "--question", question, "--trigger", "material_intent_change", "--option", "keep", "--option", "change"]).ok, true);
  }
  for (const title of ["First exhausted delivery", "Second exhausted delivery", "Invalidated delivery"]) {
    assert.equal(invoke(root, ["work", "add", "--goal", goal.id, "--title", title, "--satisfies", "SC-0001"]).ok, true);
  }
  const second = invoke(root, ["behavior", "capture", "--statement", "Second preserved defect", "--applies-to", "fixture.mjs", "--defect", "Synthetic defect"]);
  assert.equal(second.ok, true);
  const directory = join(root, ".gdd/goals", goal.id);
  const snapshot = stored(root, goal.id, "goal.json");
  const graph = stored(root, goal.id);
  const work = graph.nodes.filter(node => node.type === "work_item");
  for (const node of work.slice(0, 2)) { node.status = "failed"; node.attributes.retry_count = 3; node.attributes.retry_limit = 3; }
  work[2].status = "invalidated";
  const constraint = { id: "CON-0001", statement: "Second preserved defect", behavior_id: second.behavior_id };
  snapshot.constraints = [constraint];
  snapshot.resolves = [goal.behavior, second.behavior_id];
  graph.nodes.push({ ...graph.nodes.find(node => node.type === "success_criterion"), id: constraint.id, type: "constraint", attributes: constraint });
  const firstRecord = JSON.parse(readFileSync(join(root, ".gdd/behaviors", goal.behavior + ".json"), "utf8"));
  firstRecord.conflicts = [{ with: second.behavior_id, kind: "contradiction", report: 'Literal "WORK-0001" `SC-0001`', goal_id: goal.id, status: "open" }];
  writeFileSync(join(root, ".gdd/behaviors", goal.behavior + ".json"), JSON.stringify(firstRecord));
  writeFileSync(join(directory, "goal.json"), JSON.stringify(snapshot));
  writeFileSync(join(directory, "graph.json"), JSON.stringify(graph));
  const before = ["goal.json", "graph.json", "events.jsonl"].map(file => readFileSync(join(directory, file)));
  const subjects = new Map();
  const processRoot = fileURLToPath(new URL("../", import.meta.url));
  const audit = validateGoal(processRoot, root, goal.id);
  assert.deepEqual(validateGoal(processRoot, root, goal.id, false, (id, ids) => subjects.set(id, ids)), audit);
  for (const [check, expected] of [
    ["blocking_findings", ["FIND-0001", "FIND-0002"]], ["pending_decisions", ["DEC-0001", "DEC-0002"]],
    ["invalidation_closure", [work[2].id]], ["retry_exhaustion", work.slice(0, 2).map(node => node.id)],
    ["preserved_behavior_defects", [second.behavior_id]], ["preserved_behavior_conflicts", [second.behavior_id, goal.behavior, goal.id]],
    ["from_defect_resolution", [goal.behavior, second.behavior_id]],
  ]) assert.deepEqual(subjects.get(check), expected, check);
  for (const args of [["status", "--goal", goal.id], ["audit", "--goal", goal.id], ["audit", "--all"], ["goal", "close", "--goal", goal.id]]) {
    const machine = invoke(root, args);
    const text = invoke(root, args, true);
    for (const expected of ["First blocking observation (FIND-0001)", "Second blocking observation (FIND-0002)", "Choose the first consequence? (DEC-0001)", "Choose the second consequence? (DEC-0002)", `Invalidated delivery (${work[2].id})`, `Second preserved defect (${second.behavior_id})`]) assert.ok(text.includes(`Check subject: ${expected}`), text);
    for (const check of audit.checks.filter(check => !check.passed)) for (const error of check.errors) assert.ok(text.includes(literal(error)), error);
    assert.ok(text.includes("Original diagnostics (literal technical source)"), text);
    assert.deepEqual(anyAttempt(invoke(root, args)), anyAttempt(machine));
  }
  assert.deepEqual(["goal.json", "graph.json", "events.jsonl"].map(file => readFileSync(join(directory, file))), before);
  for (const hook of [true, {}, () => { throw new Error("Synthetic optional display failure"); }]) assert.deepEqual(validateGoal(processRoot, root, goal.id, false, hook), audit);
  assert.deepEqual(validateGoal(processRoot, root, goal.id, false, (_id, ids) => { ids.splice(0, ids.length, "invented"); }), audit);
  rmSync(join(root, ".gdd/behaviors", goal.behavior + ".json"));
  writeFileSync(join(root, ".gdd/behaviors", second.behavior_id + ".json"), 'Unknown source "WORK-0001" `SC-0001`');
  const unavailable = validateGoal(processRoot, root, goal.id, false, (check, ids) => subjects.set(check, ids));
  assert.deepEqual(subjects.get("from_defect_resolution"), [goal.behavior, second.behavior_id]);
  assert.deepEqual(subjects.get("preserved_behavior_defects"), [second.behavior_id]);
  const fallback = invoke(root, ["status", "--goal", goal.id], true);
  for (const id of [goal.behavior, second.behavior_id]) assert.ok(fallback.includes(`Check subject: Description unavailable (${id})`), fallback);
  assert.ok(fallback.includes(`.gdd/behaviors/${goal.behavior}.json: record unavailable`), fallback);
  for (const check of unavailable.checks.filter(check => !check.passed)) for (const error of check.errors) assert.ok(fallback.includes(literal(error)), error);
});


// verifies: B-1d2d9ff1
test("completion presentation accepts only known predicates and exact subject identities", () => {
  const goal = { id: "GOAL-2026-10-check-controls", title: "Known completion owner" };
  const ref = references([{ item: goal }, { item: { id: "WORK-0001", title: "Known completion work" }, owner: goal }]);
  const check = { id: "work_terminal", applicable: true, passed: false, errors: ['Original "WORK-0001" `WORK-0001` ./gdd work start --node WORK-0001'] };
  const input = { command: "status", goal_id: goal.id, checks: [check] };
  const key = JSON.stringify([goal.id, check.id]);
  for (const malformed of [new Map([[key, ["WORK-0001-extra"]]]), null, {}, "opaque", new Map([[key, "WORK-0001"]]), new Map([[key, [null]]]), new Map([[key, [{ id: "WORK-0001", title: "Invented" }]]]), new Map([[key, ["WORK-0001-extra"]]])]) {
    const text = readableResult(input, ref, goal.id, malformed);
    assert.ok(!text.includes("Check subject:"), text);
    assert.ok(text.includes(literal(check.errors[0])), text);
  }
  const unknown = { ...input, checks: [{ ...check, id: "unknown_predicate" }] };
  assert.ok(!readableResult(unknown, ref, goal.id, new Map([[JSON.stringify([goal.id, "unknown_predicate"]), ["WORK-0001"]]])).includes("Check subject:"));
  // A close refusal's details carry the close-attempt companion beside failing; only its two written forms keep subjects.
  const refused = companion => readableResult({ ok: false, code: "completion_not_satisfied", goal_id: goal.id, message: "Original refusal", details: { failing: [check], ...companion } }, ref, goal.id, new Map([[key, ["WORK-0001"]]]));
  for (const companion of [{}, { attempt_record: ".gdd/close-attempts/20261010T010000000Z-0123abcd.json" }, { attempt_record: "unwritten", attempt_record_reason: "Synthetic write failure" }]) {
    assert.ok(refused(companion).includes("Check subject: Known completion work (WORK-0001)"), JSON.stringify(companion));
  }
  for (const companion of [{ attempt_record: 7 }, { attempt_record: "unwritten" }, { attempt_record_reason: "Orphan reason" }, { attempt_record: ".gdd/close-attempts/20261010T010000000Z-0123abcd.json", attempt_record_reason: "Unexpected" }, { attempt_record: "WORK-0001" }, { extension: "WORK-0001" }]) {
    const text = refused(companion);
    assert.ok(!text.includes("Check subject:"), JSON.stringify(companion));
    assert.ok(text.includes(literal(check.errors[0])), text);
  }
  const missing = readableResult(input, ref, goal.id, new Map([[key, ["WORK-0002"]]]));
  assert.ok(missing.includes("Description unavailable (WORK-0002)"));
  assert.ok(missing.includes("source unknown: record unavailable"));
  const blank = references([{ item: goal }, { item: { id: "WORK-0002", title: " " }, owner: goal, source: "graph.json" }]);
  assert.ok(readableResult(input, blank, goal.id, new Map([[key, ["WORK-0002"]]])).includes("graph.json: no usable description recorded"));
  for (const malformed of [{ ...check, extension: { id: "WORK-0001" } }, { ...check, applicable: "true" }, { ...check, passed: null }, { ...check, errors: [{ id: "WORK-0001" }] }]) assert.ok(!readableResult({ ...input, checks: [malformed] }, ref, goal.id, new Map([[key, ["WORK-0001"]]])).includes("Check subject:"));
  assert.equal(VALIDATORS.length, 18);
});


// verifies: B-1d2d9ff1
test("completion certification repair and usage subjects come from populated producer records", t => {
  const root = fixture(t);
  const goal = start(root, "review-subjects", "Completion review owner");
  for (const title of ["First required repair", "Second required repair", "Review returned source", "Review assessment source"]) assert.equal(invoke(root, ["work", "add", "--goal", goal.id, "--title", title, "--satisfies", "SC-0001"]).ok, true);
  for (const summary of ["First repair finding", "Second repair finding"]) assert.equal(invoke(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goal.id, "--summary", summary, "--classification", "other"]).ok, true);
  assert.equal(invoke(root, ["decide", "request", "--goal", goal.id, "--question", "Apply the assessed amendment?", "--trigger", "material_intent_change", "--option", "keep", "--option", "change"]).ok, true);
  const directory = join(root, ".gdd/goals", goal.id);
  const graph = stored(root, goal.id);
  const works = graph.nodes.filter(node => node.type === "work_item");
  for (const [index, node] of works.slice(0, 2).entries()) node.attributes.required_repair = { finding_id: `FIND-000${index + 1}`, subject_id: "SC-0001" };
  const decision = graph.nodes.find(node => node.type === "decision");
  decision.status = "resolved";
  const coverage = { delivered_behavior: "Synthetic preserved delivery", remaining_checks: ["SC-0001"], removed_checks: [], removal_reason: "No checks removed" };
  decision.attributes.agent_resolution = { by: "agent", actor: "Synthetic fixture", proposal_id: "PROP-0001", revision: 1, digest: "sha256:synthetic", selected: "keep", rejected: [{ option: "change", reason: "Synthetic consequence" }], rationale: "Synthetic resolution", assessment: "EVD-0001", reviewed_fingerprint: "synthetic", outcome_ids: [], constraint_ids: [], evidence_refs: [], coverage_before: coverage, coverage_after: coverage, amendment_digest: "sha256:synthetic", at: fixedNow };
  writeFileSync(join(directory, "graph.json"), JSON.stringify(graph));
  const events = readFileSync(join(directory, "events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  const base = events.at(-1);
  const extra = [
    { type: "certification.report-returned", payload: { subject_id: works[2].id } },
    { type: "certification.reviewed", payload: { subject_id: works[3].id } },
    { type: "certification.assessed", payload: { subject_id: works[3].id, disputed: ["FIND-0002"], decision_ids: [decision.id] } },
    { type: "run.finished", payload: { role: "coder", node: works[0].id } },
    { type: "run.finished", payload: { role: "advisor", node: works[1].id } },
  ].map((row, index) => ({ ...base, ...row, id: `EVT-9000${String(index).padStart(2, "0")}`, operation_id: `op-fixture-${index}` }));
  appendFileSync(join(directory, "events.jsonl"), extra.map(row => JSON.stringify(row)).join("\n") + "\n");
  const processRoot = fileURLToPath(new URL("../", import.meta.url));
  const subjects = new Map();
  const audit = validateGoal(processRoot, root, goal.id, false, (check, ids) => subjects.set(check, ids));
  assert.deepEqual(subjects.get("pending_decisions"), [decision.id], "resolved but unapplied amendment remains a decision obligation");
  const certification = subjects.get("certification_required");
  for (const id of [works[2].id, works[3].id, "FIND-0002", decision.id, works[0].id, "FIND-0001", "SC-0001", works[1].id]) assert.ok(certification.includes(id), certification.join(","));
  assert.deepEqual(subjects.get("usage_recorded"), [extra[3].id, works[0].id, extra[4].id, works[1].id]);
  const before = ["goal.json", "graph.json", "events.jsonl"].map(file => readFileSync(join(directory, file)));
  for (const args of [["status", "--goal", goal.id], ["audit", "--goal", goal.id], ["goal", "close", "--goal", goal.id]]) {
    const machine = invoke(root, args);
    const text = invoke(root, args, true);
    for (const title of ["First required repair", "Second required repair", "Review returned source", "Review assessment source"]) assert.ok(text.includes(`Check subject: ${title}`), text);
    for (const id of [extra[3].id, extra[4].id]) assert.ok(text.includes(`Description unavailable (${id}) in Completion review owner (${goal.id}) — .gdd/goals/${goal.id}/events.jsonl`), text);
    for (const check of audit.checks.filter(check => !check.passed)) for (const error of check.errors) assert.ok(text.includes(literal(error)), error);
    assert.deepEqual(anyAttempt(invoke(root, args)), anyAttempt(machine));
  }
  assert.deepEqual(["goal.json", "graph.json", "events.jsonl"].map(file => readFileSync(join(directory, file))), before);
  assert.deepEqual(validateGoal(processRoot, root, goal.id), audit);
  // Exercise the other certification producers without interpreting their messages.
  graph.nodes.push({ ...graph.nodes.find(node => node.type === "success_criterion"), id: "EVD-0001", type: "evidence", status: "failed", title: "Unauthenticated review observation", attributes: { kind: "certification", subject_id: works[0].id, verdict: "fail", transcript_fingerprint: "synthetic receipt" } });
  writeFileSync(join(directory, "graph.json"), JSON.stringify(graph));
  appendFileSync(join(directory, "events.jsonl"), [
    { type: "certification.receipted", payload: { subject_id: works[0].id, provenance: { transcript_fingerprint: "synthetic receipt" } } },
    { type: "certification.answered", payload: { subject_id: works[0].id, verdict: "FAIL", assessment: {} } },
    { type: "certification.report-obsolete", payload: { subject_id: works[1].id } },
  ].map((row, index) => JSON.stringify({ ...base, ...row, id: `EVT-90001${index}`, operation_id: `op-extra-fixture-${index}` })).join("\n") + "\n");
  const additional = validateGoal(processRoot, root, goal.id, false, (check, ids) => subjects.set(check, ids));
  const errors = additional.checks.find(check => check.id === "certification_required").errors;
  assert.ok(errors.includes("certification authentication failed for EVD-0001"));
  assert.ok(errors.includes(`current effective certification failed for ${works[0].id}`));
  assert.ok(errors.includes(`current review required for ${works[1].id}`));
  assert.ok(subjects.get("certification_required").includes("EVD-0001"));
  assert.ok(invoke(root, ["status", "--goal", goal.id], true).includes("Check subject: Unauthenticated review observation (EVD-0001)"));
});


// verifies: B-1d2d9ff1
test("completion whole-goal obligations and corrupt known subjects keep their exact diagnostics", t => {
  const root = fixture(t);
  const goal = start(root, "whole-checks", "Whole delivery obligations");
  const directory = join(root, ".gdd/goals", goal.id);
  const snapshot = stored(root, goal.id, "goal.json");
  snapshot.risk = { level: "high", triggers: ["trust_boundary_or_regulated_data_change", "destructive_or_irreversible_effect", "user_facing_interaction_change", "breaking_contract_or_high_blast_radius_migration"] };
  snapshot.certification_required = true;
  writeFileSync(join(directory, "goal.json"), JSON.stringify(snapshot));
  writeFileSync(join(root, ".gdd/releases/REL-2026-10-fixture.json"), JSON.stringify({ status: "deployed", goal_ids: [goal.id] }));
  const graph = stored(root, goal.id);
  graph.nodes.find(node => node.type === "success_criterion").status = "unknown status with WORK-0001";
  graph.edges.push({ source: "SC-0001", target: "WORK-9999", relation: "unknown relation with SC-0001" });
  writeFileSync(join(directory, "graph.json"), JSON.stringify(graph));
  const processRoot = fileURLToPath(new URL("../", import.meta.url));
  const subjects = new Map();
  const audit = validateGoal(processRoot, root, goal.id, false, (check, ids) => subjects.set(check, ids));
  for (const check of ["independent_review", "certification_required", "trust_boundary", "recovery", "accessibility", "deployment"]) assert.deepEqual(subjects.get(check), [goal.id], check);
  assert.deepEqual(subjects.get("graph_integrity"), [goal.id, "SC-0001", "WORK-9999"]);
  const text = invoke(root, ["status", "--goal", goal.id], true);
  assert.ok(text.includes("Check subject: Description unavailable (WORK-9999)"));
  for (const check of audit.checks.filter(check => !check.passed)) for (const error of check.errors) assert.ok(text.includes(literal(error)), error);
  // An actual ledger read exception remains literal source.
  const base = JSON.parse(readFileSync(join(directory, "events.jsonl"), "utf8").trim().split("\n").at(-1));
  appendFileSync(join(directory, "events.jsonl"), JSON.stringify({ ...base, id: "EVT-900020", operation_id: "op-ledger-fixture", type: "run.finished", payload: { role: "coder", node: "SC-0001" } }) + "\n");
  rmSync(join(root, ".gdd/usage"), { recursive: true, force: true });
  writeFileSync(join(root, ".gdd/usage"), 'Not a directory "SC-0001" `SC-0001`');
  const corrupt = validateGoal(processRoot, root, goal.id, false, (check, ids) => subjects.set(check, ids));
  assert.deepEqual(subjects.get("usage_recorded"), [goal.id]);
  const diagnostic = corrupt.checks.find(check => check.id === "usage_recorded").errors[0];
  assert.ok(diagnostic.startsWith("the usage ledger could not be read:"));
  assert.ok(invoke(root, ["status", "--goal", goal.id], true).includes(literal(diagnostic)));
});


// verifies: B-1d2d9ff1, B-f6c1eb0b
test("actual outcome delta producer describes all three populated buckets and retains diagnostics and authored source", t => {
  const root = fixture(t);
  const area = invoke(root, ["area", "propose", "--name", "Producer display fixtures"]);
  assert.equal(invoke(root, ["area", "confirm", "--area", area.area_id, "--approved-by", "Synthetic fixture human"]).ok, true);
  const statements = ["Readers see delivered outcomes", "Readers see changed outcomes", "Readers see proposed <outcomes>"];
  const labels = ["Readers see delivered outcomes", "Readers see changed outcomes", "Readers see proposed &lt;outcomes&gt;"];
  const ids = statements.map(statement => {
    const proposed = invoke(root, ["outcome", "propose", "--statement", statement, "--area", area.area_id]);
    assert.equal(proposed.ok, true, JSON.stringify(proposed));
    return proposed.outcome_id;
  });
  const plan = invoke(root, ["plan", "new", "--name", "Independent outcome display", "--concept", "Read the full outcome delta"]);
  const path = join(root, plan.plan);
  const body = readFileSync(path, "utf8").replace(/## Workflows\n\n_Not drafted yet[^\n]*\n/, "## Workflows\n\nA reader checks the outcome delta.\n")
    .replace(/_Not drafted yet — formulas[^\n]*\n/, "The specifications are drafted for this fixture.\n")
    .replace(OUTCOME_DELTA_STUB, "### Outcome delta\n\n" + ["Deliver", "Change", "Propose"].map((bucket, i) => `**${bucket}**\n\n- \`${ids[i]}\`\n`).join("\n"));
  writeFileSync(path, body);
  assert.equal(invoke(root, ["plan", "specify", "--plan", plan.plan]).ok, true);
  const machine = invoke(root, ["plan", "specify", "--plan", plan.plan]);
  assert.deepEqual(machine.outcome_delta, { state: "authored", deliver: [ids[0]], change: [ids[1]], propose: [ids[2]], unproposed: 0, problems: [] });
  const before = readFileSync(path);
  const text = invoke(root, ["plan", "specify", "--plan", plan.plan], true);
  for (let i = 0; i < ids.length; i++) assert.ok(text.includes(`${["deliver", "change", "propose"][i]}: 1\n      item: ${labels[i]} (${ids[i]})`), text);
  assert.deepEqual(readFileSync(path), before);
  assert.deepEqual(invoke(root, ["plan", "specify", "--plan", plan.plan]), machine);
  writeFileSync(path, ids.reduce((body, id) => body.replace(id, id.slice(0, 6)), before.toString()));
  const fragments = invoke(root, ["plan", "specify", "--plan", plan.plan]);
  assert.deepEqual(fragments.outcome_delta.deliver, [ids[0].slice(0, 6)]);
  assert.deepEqual(fragments.outcome_delta.change, [ids[1].slice(0, 6)]);
  assert.deepEqual(fragments.outcome_delta.propose, [ids[2].slice(0, 6)]);
  const fragmentText = invoke(root, ["plan", "specify", "--plan", plan.plan], true);
  for (let i = 0; i < ids.length; i++) assert.ok(fragmentText.includes(`item: ${labels[i]} (${ids[i].slice(0, 6)})`), fragmentText);
  writeFileSync(path, before);
  const missingPath = join(root, ".gdd/outcomes", ids[0] + ".json");
  rmSync(missingPath);
  assert.ok(invoke(root, ["plan", "specify", "--plan", plan.plan], true).includes(`item: Description unavailable (${ids[0]}) — .gdd/outcomes/${ids[0]}.json: record unavailable`));
  writeFileSync(missingPath, "{");
  assert.ok(invoke(root, ["plan", "specify", "--plan", plan.plan], true).includes(`item: Description unavailable (${ids[0]}) — ${literal(missingPath.replaceAll("\\", "/"))}:`));
  writeFileSync(path, before.toString().replace("**Deliver**", "Deliver:"));
  const malformed = invoke(root, ["plan", "specify", "--plan", plan.plan]);
  assert.equal(malformed.outcome_delta.state, "unreadable");
  assert.ok(malformed.outcome_delta.problems.length > 0);
  const malformedText = invoke(root, ["plan", "specify", "--plan", plan.plan], true);
  for (const diagnostic of malformed.outcome_delta.problems) assert.ok(malformedText.includes(literal(diagnostic)), malformedText);
  assert.equal(invoke(root, ["plan", "to-goal", "--plan", plan.plan, "--outcome", "Synthetic outcome", "--success", "Synthetic check", "--input-form", "none|Synthetic fixture has no product inputs"]).code, "outcome_delta_unreadable");
});


// verifies: B-1d2d9ff1, B-54692f67
test("actual reconciliation producer keeps dry runs unchanged and resolves repeated constraint numbers under each goal", t => {
  const root = fixture(t);
  const oldStatement = "The recorded rule is preserved";
  const newStatement = "The recorded rule remains preserved";
  const behavior = invoke(root, ["behavior", "capture", "--statement", oldStatement, "--applies-to", "fixture.mjs"]);
  const owners = [start(root, "promise-first", "First readable promise owner", ["--preserves", behavior.behavior_id]), start(root, "promise-second", "Second readable promise owner", ["--preserves", behavior.behavior_id])];
  const args = ["behavior", "amend", "--behavior", behavior.behavior_id, "--statement", newStatement];
  const snapshots = () => [readFileSync(join(root, ".gdd/behaviors", behavior.behavior_id + ".json")), ...owners.flatMap(owner => ["goal.json", "graph.json", "goal.md", "events.jsonl"].map(file => readFileSync(join(root, ".gdd/goals", owner.id, file))))];
  const before = snapshots();
  const dry = invoke(root, [...args, "--dry-run"]);
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.deepEqual(dry.reconciled, owners.map(owner => ({ goal_id: owner.id, constraint_id: "CON-0001" })));
  const dryText = invoke(root, [...args, "--dry-run"], true);
  for (const [i, owner] of owners.entries()) {
    assert.ok(dryText.includes(`goal id: ${i === 0 ? "First" : "Second"} readable promise owner (${owner.id})`), dryText);
    assert.ok(dryText.includes(`constraint id: ${oldStatement} (CON-0001) in ${i === 0 ? "First" : "Second"} readable promise owner (${owner.id})`), dryText);
  }
  assert.deepEqual(snapshots(), before);
  const appliedText = invoke(root, args, true);
  for (const [i, owner] of owners.entries()) {
    assert.ok(appliedText.includes(`constraint id: ${newStatement} (CON-0001) in ${i === 0 ? "First" : "Second"} readable promise owner (${owner.id})`), appliedText);
    assert.equal(stored(root, owner.id, "goal.json").constraints[0].statement, newStatement);
    assert.equal(stored(root, owner.id).nodes.find(node => node.id === "CON-0001").attributes.statement, newStatement);
    assert.equal(stored(root, owner.id).nodes.find(node => node.id === "CON-0001").title, newStatement);
  }
  const current = snapshots();
  const rendered = readableResult({ command: "behavior amend", reconciled: dry.reconciled }, workspaceReferences(root));
  assert.ok(rendered.includes(`constraint id: ${newStatement} (CON-0001)`), rendered);
  assert.deepEqual(snapshots(), current);
  // The actual returned rows still point to their original owners when optional source reads fail.
  for (const owner of owners) for (const file of ["goal.json", "graph.json"]) rmSync(join(root, ".gdd/goals", owner.id, file));
  const missing = readableResult(dry, workspaceReferences(root, { extraRecords: responseRecords(dry) }));
  for (const owner of owners) assert.ok(missing.includes(`.gdd/goals/${owner.id}/graph.json: record unavailable`), missing);
  for (const owner of owners) for (const file of ["goal.json", "graph.json"]) writeFileSync(join(root, ".gdd/goals", owner.id, file), "{");
  const unreadable = readableResult(dry, workspaceReferences(root, { extraRecords: responseRecords(dry) }));
  for (const owner of owners) assert.ok(unreadable.includes(`.gdd/goals/${owner.id}/graph.json: record unavailable`), unreadable);
});


// verifies: B-1d2d9ff1, B-7a5f84b4
test("actual closed carried producer describes findings with repeated numbers under their source goals", t => {
  const root = fixture(t);
  const owners = [start(root, "carried-first", "First carried finding owner"), start(root, "carried-second", "Second carried finding owner")];
  const behavior = invoke(root, ["behavior", "capture", "--statement", "The carried fixture rule holds", "--applies-to", "fixture.mjs"]);
  const summaries = ["First fixture observes a dropped row", "Second fixture observes a missing total"];
  for (const [i, owner] of owners.entries()) {
    assert.equal(invoke(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", owner.id, "--classification", "risk", "--summary", summaries[i], "--non-blocking", "--affects", "SC-0001"]).ok, true);
    assert.equal(invoke(root, ["finding", "carry", "--goal", owner.id, "--node", "FIND-0001", "--to-behavior", behavior.behavior_id]).ok, true);
  }
  const text = invoke(root, ["behavior", "amend", "--behavior", behavior.behavior_id, "--resolves-defect"], true);
  for (const [i, owner] of owners.entries()) {
    assert.ok(text.includes(`finding id: ${summaries[i]} (FIND-0001) in ${i === 0 ? "First" : "Second"} carried finding owner (${owner.id})`), text);
    assert.equal(stored(root, owner.id).nodes.find(node => node.id === "FIND-0001").status, "resolved");
  }
  assert.equal(JSON.parse(readFileSync(join(root, ".gdd/behaviors", behavior.behavior_id + ".json"))).defect, undefined);
});


// verifies: B-1d2d9ff1
test("producer containers reject unsupported shapes and retain unknown authored payloads literally", () => {
  const goal = { id: "GOAL-2026-10-owner", title: "Actual producer owner" };
  const outcome = { id: "O-0123abcd", statement: "Recorded outcome label" };
  const behavior = { id: "B-0123abcd", statement: "Recorded counterpart label", status: "active", applies_to: ["fixture.mjs"] };
  const constraint = { id: "CON-0001", statement: "Recorded constraint label" };
  const finding = { id: "FIND-0001", title: "Recorded finding label" };
  const ref = references([{ item: goal }, { item: outcome }, { item: behavior }, { item: constraint, owner: goal }, { item: finding, owner: goal }]);
  const delta = { state: "authored", deliver: [outcome.id], change: [outcome.id], propose: [outcome.id], unproposed: 0, problems: [] };
  const reconciled = [{ goal_id: goal.id, constraint_id: constraint.id }];
  const closed = [{ goal_id: goal.id, finding_id: finding.id }];
  const body = `${goal.id} "${outcome.id}" \`${constraint.id}\` ./gdd behavior amend --json`;
  const result = { outcome_delta: { ...delta, problems: [body] }, reconciled, closed_carried: closed, counterpart: behavior,
    unknown: { outcome_delta: delta, reconciled, counterpart: behavior }, attributes: { outcome_delta: delta, reconciled },
    history: [{ closed_carried: closed }], statement: body, summary: body, diagnostics: body, reviewer: body, code: body, run: body };
  const before = JSON.stringify(result);
  const text = readableResult(result, ref);
  assert.ok(text.includes(`item: Recorded outcome label (${outcome.id})`), text);
  assert.ok(text.includes(`constraint id: Recorded constraint label (CON-0001) in Actual producer owner (${goal.id})`), text);
  assert.ok(text.includes(`finding id: Recorded finding label (FIND-0001) in Actual producer owner (${goal.id})`), text);
  assert.ok(text.includes(`item: Recorded counterpart label (${behavior.id})`), text);
  assert.ok(text.includes(`item: ${literal(body)}`), text);
  assert.ok(text.includes(`unknown:\n    outcome delta:\n      state: authored\n      deliver: 1\n        item: ${outcome.id}`), text);
  for (const key of ["statement", "summary", "diagnostics", "reviewer", "code"]) assert.ok(text.includes(`${key}: ${literal(body)}`), text);
  assert.ok(text.includes(`run: ${body}`), text);
  assert.equal(JSON.stringify(result), before);
  for (const [key, values] of [
    ["outcome_delta", [null, [delta], outcome.id, { ...delta, state: "other" }, { ...delta, extension: { id: outcome.id } }, { ...delta, unproposed: -1 }, { ...delta, problems: [{ id: outcome.id }] }, { ...delta, deliver: [[outcome.id]] }, { ...delta, change: [outcome.id + "-extra"] }, { ...delta, propose: [outcome.id, "UNKNOWN-0001"] }]],
    ["reconciled", [null, reconciled[0], [[reconciled[0]]], [{ ...reconciled[0], extension: outcome }], [{ goal_id: goal.id, constraint_id: "CON-1" }], [{ goal_id: goal.id + "/path", constraint_id: constraint.id }]]],
    ["closed_carried", [null, closed[0], [[closed[0]]], [{ ...closed[0], extension: outcome }], [{ goal_id: goal.id, finding_id: "FIND-1" }]]],
    ["counterpart", [null, [behavior], { ...behavior, id: "B-0123abcd-extra" }, { ...behavior, status: "other" }, { ...behavior, extension: { id: outcome.id } }]],
    ["counterparts", [null, behavior, [[behavior]], [{ ...behavior, id: "B-0123abcd-extra" }], [{ ...behavior, extension: { id: outcome.id } }]]],
  ]) for (const value of values) {
    const malformed = { [key]: value };
    assert.equal(responseRecords(malformed).length, 0, JSON.stringify(malformed));
    const view = readableResult(malformed, ref);
    for (const item of [goal, outcome, constraint, finding, behavior]) assert.ok(!view.includes(`(${item.id})`), view);
  }
  const unavailable = references([{ item: goal }, { item: { id: constraint.id, unavailable: "source cannot be read" }, owner: goal, source: `.gdd/goals/${goal.id}/graph.json` }]);
  assert.ok(readableResult({ reconciled }, unavailable).includes(`constraint id: Description unavailable (CON-0001) in Actual producer owner (${goal.id}) — .gdd/goals/${goal.id}/graph.json: source cannot be read`));
  assert.equal(responseRecords({ unknown: { counterpart: behavior } }).length, 0);
  assert.equal(responseRecords({ counterpart: behavior })[0].item.statement, behavior.statement);
});


// verifies: B-1d2d9ff1
test("actual conflict repair producers describe singular and plural counterpart containers", t => {
  const root = fixture(t);
  const goal = start(root, "counterpart-owner", "Actual counterpart owner");
  for (const action of ["amend", "report-defect", "remove"]) {
    const first = invoke(root, ["behavior", "capture", "--statement", `The ${action} fixture is blue`, "--applies-to", "fixture.mjs"]);
    const second = invoke(root, ["behavior", "capture", "--statement", `The ${action} fixture is red`, "--applies-to", "fixture.mjs"]);
    assert.equal(invoke(root, ["behavior", "report-conflict", "--behavior", first.behavior_id, "--with", second.behavior_id, "--kind", "contradiction", "--report", "Synthetic producer conflict", "--goal", goal.id]).ok, true);
    const args = ["behavior", action, "--behavior", second.behavior_id, ...(action === "amend" ? ["--statement", `The ${action} fixture is blue when selected`, "--resolves-conflict", first.behavior_id] : action === "report-defect" ? ["--report", "Synthetic fixture reports the false red rule", "--resolves-conflict", first.behavior_id] : ["--reason", "Synthetic fixture retires the false rule", "--approved-by", "Synthetic fixture human"]), "--goal", goal.id];
    const result = invoke(root, args);
    assert.equal(result.ok, true, JSON.stringify(result));
    const key = action === "remove" ? "counterparts" : "counterpart";
    assert.equal((action === "remove" ? result[key][0] : result[key]).id, first.behavior_id);
    const text = readableResult(result, workspaceReferences(root, { extraRecords: responseRecords(result) }));
    const container = text.split(`${key}:`)[1];
    assert.ok(container?.includes(`item: The ${action} fixture is blue (${first.behavior_id})`), text);
    assert.ok(container.includes(`resolved by goal: Actual counterpart owner (${goal.id})`), text);
    const snapshots = [first.behavior_id, second.behavior_id].map(id => readFileSync(join(root, ".gdd/behaviors", id + ".json")));
    readableResult(result, workspaceReferences(root, { extraRecords: responseRecords(result) }));
    assert.deepEqual([first.behavior_id, second.behavior_id].map(id => readFileSync(join(root, ".gdd/behaviors", id + ".json"))), snapshots);
  }
});


// verifies: B-1d2d9ff1
test("outcome producer fragments use unique catalog matches and honest ambiguous missing unreadable fallbacks", t => {
  const root = fixture(t);
  const first = { id: "O-0123abcd", statement: "First catalog outcome" };
  const second = { id: "O-0123ffff", statement: "Second catalog outcome" };
  // Deliberate optional catalog description fixtures; no controller selection or writes depend on them.
  mkdirSync(join(root, ".gdd/outcomes"), { recursive: true });
  for (const item of [first, second]) writeFileSync(join(root, ".gdd/outcomes", item.id + ".json"), JSON.stringify(item));
  const result = { outcome_delta: { state: "authored", deliver: ["O-0123a"], change: ["O-0123"], propose: ["O-9999"], unproposed: 0, problems: [] } };
  const before = JSON.stringify(result);
  const text = readableResult(result, workspaceReferences(root));
  assert.ok(text.includes("item: First catalog outcome (O-0123a)"), text);
  assert.ok(text.includes("item: Description unavailable (O-0123) — .gdd/outcomes: fragment matches multiple outcome records"), text);
  assert.ok(text.includes("item: Description unavailable (O-9999) — .gdd/outcomes (outcome fragment): record unavailable"), text);
  const path = join(root, ".gdd/outcomes", first.id + ".json");
  writeFileSync(path, "{");
  const unreadable = readableResult(result, workspaceReferences(root));
  assert.ok(unreadable.includes(`item: Description unavailable (O-0123a) — ${literal(path.replaceAll("\\", "/"))}:`), unreadable);
  assert.ok(!unreadable.includes("First catalog outcome"), unreadable);
  rmSync(path);
  const missing = readableResult(result, workspaceReferences(root));
  assert.ok(missing.includes("item: Description unavailable (O-0123a) — .gdd/outcomes (outcome fragment): record unavailable"), missing);
  assert.equal(JSON.stringify(result), before);
});


// verifies: B-1d2d9ff1
test("actual linked outcome goal previews and applied siblings describe catalog identities without dry-run writes", t => {
  const root = fixture(t);
  const area = invoke(root, ["area", "propose", "--name", "Linked outcome fixtures"]);
  assert.equal(invoke(root, ["area", "confirm", "--area", area.area_id, "--approved-by", "Synthetic fixture human"]).ok, true);
  const statements = ["Readers recognize the linked outcome", "Readers see <linked> [outcomes] `safely`"];
  const labels = ["Readers recognize the linked outcome", "Readers see &lt;linked&gt; \\[outcomes\\] \\`safely\\`"];
  const ids = statements.map(statement => {
    const proposed = invoke(root, ["outcome", "propose", "--statement", statement, "--area", area.area_id]);
    assert.equal(proposed.ok, true, JSON.stringify(proposed));
    assert.equal(invoke(root, ["outcome", "confirm", "--outcome", proposed.outcome_id, "--approved-by", "Synthetic fixture human"]).ok, true);
    return proposed.outcome_id;
  });
  const snapshot = (directory = root) => readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? [[path, "directory"], ...snapshot(path)] : [[path, readFileSync(path)]];
  });
  const args = ["goal", "start", "--title", "A readable linked goal", "--outcome", "Link the recorded outcome", "--success", "Readers see the link", "--legacy-source", "Independent historical fixture", "--approved-by", "Test Approver", ...ids.flatMap(id => ["--outcome-id", id])];
  const before = snapshot();
  const machine = invoke(root, [...args, "--dry-run"]);
  assert.equal(machine.ok, true, JSON.stringify(machine));
  assert.deepEqual(machine.goal.outcomes, ids);
  const text = invoke(root, [...args, "--dry-run"], true);
  for (let i = 0; i < ids.length; i++) assert.ok(text.includes(`item: ${labels[i]} (${ids[i]})`), text);
  assert.deepEqual(invoke(root, [...args, "--dry-run"]), machine);
  assert.deepEqual(snapshot(), before);
  const applied = invoke(root, args);
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.deepEqual(applied.goal.outcomes, ids);
  for (let i = 0; i < ids.length; i++) assert.ok(readableResult(applied, workspaceReferences(root)).includes(`item: ${labels[i]} (${ids[i]})`));
  const actualText = invoke(root, args.map(arg => arg === "A readable linked goal" ? "Another readable linked goal" : arg === "Independent historical fixture" ? "Another historical fixture" : arg), true);
  for (let i = 0; i < ids.length; i++) assert.ok(actualText.includes(`item: ${labels[i]} (${ids[i]})`), actualText);
  const storedBefore = snapshot();
  for (const command of [["status", "--goal", applied.goal_id], ["status", "--goal", applied.goal_id, "--full"], ["outcomes", "--goal", applied.goal_id]]) {
    const report = invoke(root, command);
    assert.equal(report.ok, true, JSON.stringify(report));
    const display = invoke(root, command, true);
    for (let i = 0; i < ids.length; i++) assert.ok(display.includes(`${labels[i]} (${ids[i]})`), display);
    assert.deepEqual(invoke(root, command), report);
  }
  assert.deepEqual(snapshot(), storedBefore);
  const projection = readFileSync(join(root, ".gdd/goals", applied.goal_id, "goal.md"), "utf8");
  for (let i = 0; i < ids.length; i++) assert.ok(projection.includes(`${labels[i]} (${ids[i]})`), projection);
  assert.deepEqual(stored(root, applied.goal_id, "goal.json").outcomes, ids);
  for (const command of [["next", "--goal", applied.goal_id], ["handoff", "--goal", applied.goal_id]]) {
    const report = invoke(root, command);
    assert.equal(report.ok, true, JSON.stringify(report));
    const beforeRead = snapshot();
    const display = invoke(root, command, true);
    // These compact consumers do not display the catalog outcome list.
    assert.ok(!display.includes(`item: ${ids[0]}`), display);
    assert.deepEqual(invoke(root, command), report);
    assert.deepEqual(snapshot(), beforeRead);
  }
  const plan = invoke(root, ["plan", "new", "--name", "Linked outcome production", "--concept", "Describe linked goals"]);
  const planPath = join(root, plan.plan);
  const planBody = readFileSync(planPath, "utf8").replace(/## Workflows\n\n_Not drafted yet[^\n]*\n/, "## Workflows\n\nReaders preview linked goals.\n")
    .replace(/_Not drafted yet — formulas[^\n]*\n/, "Specifications drafted for this fixture.\n")
    .replace(OUTCOME_DELTA_STUB, `### Outcome delta\n\n**Deliver**\n\n${ids.map(id => `- \`${id}\``).join("\n")}\n\n**Change**\n\n_None._\n\n**Propose**\n\n_None._`)
    .replace(INPUT_FORMS_STUB, "### Input forms\n\n_None: this synthetic fixture has no product inputs._");
  for (const route of ["to-goal", "emit"]) {
    // Each producer gets its own authored plan so applied conversion cannot hide emission.
    writeFileSync(planPath, planBody);
    const flags = ["plan", route, "--plan", plan.plan, "--outcome", "Readers preview the linked goal", "--success", "The outcome links are readable", "--dry-run"];
    flags.push("--title", `Linked ${route} production`);
    const beforePreview = snapshot();
    const preview = invoke(root, flags);
    assert.equal(preview.ok, true, JSON.stringify(preview));
    assert.deepEqual(preview.created.goal.outcomes, ids);
    const display = invoke(root, flags, true);
    for (let i = 0; i < ids.length; i++) assert.ok(display.includes(`item: ${labels[i]} (${ids[i]})`), display);
    assert.deepEqual(invoke(root, flags), preview);
    assert.deepEqual(snapshot(), beforePreview);
    const appliedText = invoke(root, flags.filter(flag => flag !== "--dry-run"), true);
    for (let i = 0; i < ids.length; i++) assert.ok(appliedText.includes(`item: ${labels[i]} (${ids[i]})`), appliedText);
    assert.deepEqual(stored(root, preview.goal_id, "goal.json").outcomes, ids);
  }
  const idea = invoke(root, ["idea", "capture", "--title", "Linked outcome idea", "--need", "Preview the actual outcome links"]);
  assert.equal(idea.ok, true, JSON.stringify(idea));
  const ideaPlan = invoke(root, ["idea", "to-plan", "--idea", idea.idea_id, "--name", "Linked idea production"]);
  assert.equal(ideaPlan.ok, true, JSON.stringify(ideaPlan));
  const ideaPlanPath = join(root, ideaPlan.plan);
  const originalIdeaPlan = readFileSync(ideaPlanPath, "utf8");
  writeFileSync(ideaPlanPath, originalIdeaPlan.slice(0, originalIdeaPlan.indexOf("## Concept")) + planBody.slice(planBody.indexOf("## Concept")));
  const ideaFlags = ["plan", "to-goal", "--plan", ideaPlan.plan, "--title", "Linked idea plan production", "--outcome", "Readers preview linked ideas", "--success", "The outcome links remain readable", "--dry-run"];
  const ideaBefore = snapshot();
  const ideaPreview = invoke(root, ideaFlags);
  assert.equal(ideaPreview.ok, true, JSON.stringify(ideaPreview));
  assert.deepEqual(ideaPreview.created.goal.goal.outcomes, ids);
  const ideaText = invoke(root, ideaFlags, true);
  for (let i = 0; i < ids.length; i++) assert.ok(ideaText.includes(`item: ${labels[i]} (${ids[i]})`), ideaText);
  assert.deepEqual(invoke(root, ideaFlags), ideaPreview);
  assert.deepEqual(snapshot(), ideaBefore);
});


// verifies: B-1d2d9ff1
test("linked outcome scalar arrays resolve missing unreadable and statementless catalog sources honestly", t => {
  const root = fixture(t);
  const outcome = { id: "O-0123abcd", statement: "Actual catalog statement" };
  const path = join(root, ".gdd/outcomes", outcome.id + ".json");
  mkdirSync(join(root, ".gdd/outcomes"), { recursive: true });
  const result = { command: "goal start", goal: { id: "GOAL-2026-10-missing", title: "Preview owner", outcomes: [outcome.id] } };
  const before = JSON.stringify(result);
  writeFileSync(path, JSON.stringify(outcome));
  assert.ok(readableResult(result, workspaceReferences(root)).includes(`item: Actual catalog statement (${outcome.id})`));
  writeFileSync(path, JSON.stringify({ id: outcome.id, statement: " " }));
  assert.ok(readableResult(result, workspaceReferences(root)).includes(`item: Description unavailable (${outcome.id}) — ${literal(path.replaceAll("\\", "/"))}: no usable description recorded`));
  writeFileSync(path, "{");
  assert.ok(readableResult(result, workspaceReferences(root)).includes(`item: Description unavailable (${outcome.id}) — ${literal(path.replaceAll("\\", "/"))}:`));
  rmSync(path);
  assert.ok(readableResult(result, workspaceReferences(root)).includes(`item: Description unavailable (${outcome.id}) — .gdd/outcomes/${outcome.id}.json: record unavailable`));
  assert.equal(JSON.stringify(result), before);
});


// verifies: B-1d2d9ff1
test("linked outcome array grammar preserves object reports and literal unsupported bodies", () => {
  const outcome = { id: "O-0123abcd", statement: "Independent catalog label" };
  const owner = { id: "GOAL-2026-10-linked", title: "Independent goal owner" };
  const ref = references([{ item: outcome, source: "fixture outcome catalog" }, { item: owner }]);
  const body = `${outcome.id} <body> ./gdd goal start --outcome-id ${outcome.id}`;
  const result = { command: "goal start", goal: { ...owner, outcomes: [outcome.id], attributes: { outcomes: [outcome.id] }, statement: body },
    unknown: { outcomes: [outcome.id], goal: { outcomes: [outcome.id] } }, history: [{ outcomes: [outcome.id] }], event: { payload: { outcomes_set: { outcomes: [outcome.id] } } },
    run: `./gdd goal start --outcome-id ${outcome.id}`, message: body };
  const before = JSON.stringify(result);
  const text = readableResult(result, ref);
  assert.equal(text.split(`item: Independent catalog label (${outcome.id})`).length - 1, 1, text);
  assert.ok(text.includes(`message: ${literal(body)}`));
  assert.ok(text.includes(`statement: ${literal(body)}`));
  assert.ok(text.includes(`run: ./gdd goal start --outcome-id ${outcome.id}`));
  for (const key of ["attributes", "history", "event"]) {
    const sourceValue = key === "attributes" ? result.goal.attributes : result[key];
    assert.ok(text.includes(JSON.stringify(sourceValue, null, 2)), text);
  }
  for (const unsupported of [null, outcome.id, [outcome.id, null], [outcome.id, 1], [[outcome.id]], [outcome.id, { id: outcome.id, statement: "Forged label" }], [outcome.id + "-extra"], ["O-0123"], ["O-0123ABCD"], ["B-0123abcd"], { ids: [outcome.id], extra: true }]) {
    const input = { goal: { ...owner, outcomes: unsupported } };
    const original = JSON.stringify(input);
    const displayed = readableResult(input, ref);
    assert.ok(!displayed.includes(`Independent catalog label (${outcome.id})`), displayed);
    assert.ok(!displayed.includes("Forged label ("), displayed);
    assert.equal(JSON.stringify(input), original);
    assert.ok(!responseRecords(input).some(row => row.item.id === outcome.id), JSON.stringify(input));
  }
  for (const supported of [[outcome], { outcomes: [outcome], awaiting_review: [] }, { proposed: 0, confirmed: 1, retired: 0 }]) {
    const input = { outcomes: supported };
    const display = readableResult(input, ref);
    if (Array.isArray(supported) || supported.outcomes) {
      assert.ok(display.includes(`Independent catalog label (${outcome.id})`), display);
      assert.ok(responseRecords(input).some(row => row.item.id === outcome.id));
    } else assert.ok(display.includes("confirmed: 1"), display);
  }
  assert.equal(JSON.stringify(result), before);
});


// verifies: B-1d2d9ff1
test("linked outcome created wrappers accept producer forms and retain unsupported extensions literally", () => {
  const outcome = { id: "O-0123abcd", statement: "Independent linked outcome" };
  const goal = { id: "GOAL-2026-10-wrapper", title: "Independent wrapper owner", outcomes: [outcome.id] };
  const created = { ok: true, command: "goal start", goal_id: goal.id, operation_id: "fixture-operation", applied: false, dry_run: true, changes: [], goal };
  const ref = references([{ item: outcome }, { item: goal }]);
  for (const input of [created, { ...created, command: "idea.goal-created", goal: created, event: { payload: { outcomes: [outcome.id] } } }]) {
    const result = { command: "plan emit", created: input };
    const before = JSON.stringify(result);
    assert.ok(readableResult(result, ref).includes(`item: Independent linked outcome (${outcome.id})`));
    assert.ok(responseRecords(result).some(row => row.item.id === goal.id && row.item.title === goal.title));
    assert.equal(JSON.stringify(result), before);
  }
  for (const unsupported of [null, [created], goal.id, { ...created, extension: true }, { ...created, command: "unknown" }, { ...created, ok: false }, { ...created, applied: "false" }, { ...created, dry_run: "true" }, { ...created, changes: [1] }, { ...created, goal_id: goal.id + "/WORK-0001" }, { ...created, goal: { ...goal, id: "GOAL-2026-10-other" } }, { ...created, command: "idea.goal-created", goal }]) {
    const result = { created: unsupported };
    const before = JSON.stringify(result);
    const text = readableResult(result, ref);
    assert.ok(!text.includes(`Independent linked outcome (${outcome.id})`), text);
    assert.deepEqual(responseRecords(result), []);
    assert.equal(JSON.stringify(result), before);
  }
  const error = { ok: false, code: "outcome_not_named", message: `Original ${outcome.id} diagnostic`, details: { goal_id: goal.id, outcome_id: "O-ffffffff", outcomes: [outcome.id] } };
  const originalError = JSON.stringify(error);
  const text = readableResult(error, ref);
  assert.ok(text.includes(`item: ${outcome.id}`), text);
  assert.ok(!text.includes(`Independent linked outcome (${outcome.id})`), text);
  assert.ok(text.includes(`message: Original ${outcome.id} diagnostic`), text);
  assert.equal(JSON.stringify(error), originalError);
});


// verifies: B-1d2d9ff1, B-0213321a
test("recorded report fields from supported commands preserve literal markup and source paths", t => {
  const root = fixture(t);
  const path = "src/__tests__/input.mjs";
  mkdirSync(join(root, "src/__tests__"), { recursive: true });
  writeFileSync(join(root, path), "// Disposable fixture.\n");
  const made = invoke(root, ["idea", "capture", "--title", "Input accessibility", "--need", "Keep accessible controls", "--signal", `Input disappears|${path}|strong`]);
  assert.equal(made.ok, true, JSON.stringify(made));
  const evaluated = invoke(root, ["idea", "evaluate", "--idea", made.idea_id, "--focus", "Input control", "--dimension", `<input> accessibility|supported|Checked ${path}`, "--recommendation", "continue", "--summary", "Control needs a label"]);
  assert.equal(evaluated.ok, true, JSON.stringify(evaluated));
  const ideaText = readFileSync(join(root, ".gdd/ideas", made.idea_id, "idea.md"), "utf8");
  const encodedPath = 'src/\\_\\_tests\\_\\_/input.mjs';
  assert.ok(ideaText.includes(`| &lt;input&gt; accessibility | supported | Checked ${encodedPath} | — |`), ideaText);
  assert.ok(ideaText.includes(`| strong | ${encodedPath} |`), ideaText);
  const { id } = start(root, "literal-report-fields", "Explain input accessibility", ["--in", path]);
  const captured = invoke(root, ["behavior", "capture", "--statement", "Input tests stay readable", "--applies-to", path]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const hostile = 'Only <input> & __tests__ `code`\n```\n# Heading | 🧭\u202e unknown';
  const expected = 'Only &lt;input&gt; &amp; \\_\\_tests\\_\\_ \\`code\\`\n\\`\\`\\`\n\\# Heading \\| 🧭\u202e unknown';
  const granted = invoke(root, ["goal", "preauthorize", "--goal", id, "--action", "Run accessibility checks", "--environment", hostile, "--limit", `Only ${path}`, "--limit", hostile, "--recovery", hostile, "--observability", hostile, "--approved-by", hostile]);
  assert.equal(granted.ok, true, JSON.stringify(granted));
  let text = readFileSync(join(root, ".gdd/goals", id, "goal.md"), "utf8");
  assert.ok(text.includes(`| ${encodedPath} | undisposed |`), text);
  assert.ok(text.includes(`- Limits: Only ${encodedPath}; ${expected}`), text);
  for (const line of [` · ${expected} · active`, `- Recovery: ${expected}`, `- Observability: ${expected}`, `- Granted by ${expected} on`]) assert.ok(text.includes(line), line);
  const revoked = invoke(root, ["goal", "revoke-authorization", "--goal", id, "--authorization", granted.authorization?.id || "PAU-0001", "--reason", hostile, "--actor", hostile]);
  assert.equal(revoked.ok, true, JSON.stringify(revoked));
  text = readFileSync(join(root, ".gdd/goals", id, "goal.md"), "utf8");
  assert.ok(text.includes(`- Revoked by ${expected} on`), text);
  assert.ok(text.includes(`: ${expected}.`), text);
  const files = ["goal.json", "graph.json", "events.jsonl"];
  const before = files.map(file => readFileSync(join(root, ".gdd/goals", id, file)));
  assert.equal(invoke(root, ["render"]).ok, true);
  assert.deepEqual(files.map(file => readFileSync(join(root, ".gdd/goals", id, file))), before);
  assert.equal(readFileSync(join(root, ".gdd/goals", id, "goal.md"), "utf8"), text);
});


// verifies: B-1d2d9ff1, B-501953cd, B-3968c610, B-81af7f1c, B-2509674a
test("recorded sibling projection fields keep full bodies and table boundaries", () => {
  const body = '<input> & __tests__ | `code`\r\n```\n# 🧭\u202e unknown ' + 'long_label_'.repeat(400);
  const prose = '&lt;input&gt; &amp; \\_\\_tests\\_\\_ \\| \\`code\\`\n\\`\\`\\`\n\\# 🧭\u202e unknown ' + 'long\\_label\\_'.repeat(400);
  const cellText = '&lt;input&gt; &amp; \\_\\_tests\\_\\_ &#124; \\`code\\`<br>\\`\\`\\`<br>\\# 🧭\u202e unknown ' + 'long\\_label\\_'.repeat(400);
  const idea = { id: "IDEA-2026-10-literal-fields", title: "Recorded fields", status: "open", revision: 1, need: "Need", source: "Fixture", beneficiaries: [], desired_outcomes: [], constraints: [], risks: [], solution_options: [], assumptions: [], open_questions: [], signals: [{ id: "SIG-0001", statement: "Signal", strength: "strong", reference: body }], evaluations: [{ id: "EVAL-0001", summary: "Evaluation", recommendation: "continue", dimensions: [{ name: body, assessment: "supported", rationale: body, references: [body] }] }], specifications: [{ id: "SPEC-0001", status: "draft", summary: "Specification", major_work: [], validation_strategy: [body], rollout: [body], recovery: [body], unresolved_question_ids: [] }] };
  const before = JSON.stringify(idea);
  const text = renderIdea(idea);
  assert.ok(text.includes(`| ${cellText} | supported | ${cellText} | ${cellText} |`));
  assert.ok(text.includes(`| strong | ${cellText} |`));
  for (const field of ["Validation", "Rollout", "Recovery"]) assert.ok(text.includes(`- ${field}: ${prose}`));
  assert.equal(JSON.stringify(idea), before);
  const goal = { id: "GOAL-2026-10-literal-siblings", title: "Sibling fields", status: "active", outcome: "Readable fields", legacy: { source: body }, scope: { in: [], out: [] }, risk: { level: "low", triggers: [] }, authority: { preauthorized_actions: [{ id: "PAU-0001", action: "Malformed entry", limits: null }] }, success: [], constraints: [], envelope: { approved_by: body } };
  const graph = { goal_id: goal.id, nodes: [{ id: "EVD-0001", type: "evidence", title: "Sibling notes", attributes: { subject_id: goal.id, kind: "test", verdict: "pass", summary: "Sibling notes", notes: [body], out_of_envelope: [{ entry_id: null, text: body }] } }], edges: [] };
  const snapshot = JSON.stringify({ goal, graph });
  const rendered = renderGoal(goal, graph, { grain: [{ path: body, grain: "file", reason: body, per_file: 1, asked: 1 }] });
  assert.ok(rendered.includes(`> Imported from: ${prose}`));
  assert.ok(rendered.includes(`| ${cellText} | per-file | ${cellText} | — | 1 → 1 |`));
  assert.ok(rendered.includes(`Approved by ${prose}.`));
  for (const heading of ["Out-of-envelope notes (1)", "Reviewer notes (1)"]) {
    const noteSection = rendered.split(`## ${heading}\n\n`)[1].split("\n## ")[0];
    assert.ok(noteSection.includes(`| ${cellText} |`), "both complete note cells remain literal");
  }
  assert.ok(rendered.includes("malformed pre-authorization entry"));
  assert.equal(JSON.stringify({ goal, graph }), snapshot);
});


// verifies: B-1d2d9ff1, B-a9e35681, B-1837b76e
test("supported evidence references retain executable backticks and separate commands", t => {
  const root = fixture(t);
  const { id } = start(root, "reference-commands", "Recheck evidence commands");
  const commands = ["node -e 'console.log(`all checks pass`)'", "node -e 'console.log(1)'\nnode -e 'console.log(2)'"];
  const recorded = invoke(root, ["evidence", "record", "--goal", id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Synthetic commands execute", ...commands.flatMap(command => ["--reference", command])]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  const files = ["goal.json", "graph.json", "events.jsonl"];
  const snapshot = files.map(file => readFileSync(join(root, ".gdd/goals", id, file)));
  const text = readFileSync(join(root, ".gdd/goals", id, "goal.md"), "utf8");
  const inline = text.match(/``(node -e '[^\n]+')``/);
  const block = text.match(/\n```text\n(node -e '[^\n]+'\nnode -e '[^\n]+')\n```/);
  assert.ok(inline, "template-literal command needs a delimiter longer than its embedded backticks");
  assert.ok(block, "multiline command needs a code block rather than a whitespace-normalizing code span");
  for (const [index, copied] of [inline[1], block[1]].entries()) {
    assert.equal(copied, commands[index]);
    const shOrig = testShell(commands[index]);
    const shRend = testShell(copied);
    const original = spawnSync(shOrig.file, shOrig.args, { encoding: "utf8" });
    const rendered = spawnSync(shRend.file, shRend.args, { encoding: "utf8" });
    assert.equal(original.status, 0, original.stderr);
    assert.equal(rendered.status, 0, rendered.stderr);
    assert.equal(rendered.stdout, index ? "1\n2\n" : "all checks pass\n");
    assert.equal(rendered.stdout, original.stdout);
  }
  assert.deepEqual(stored(root, id).nodes.find(node => node.type === "evidence").attributes.references, commands);
  assert.equal(invoke(root, ["render"]).ok, true);
  assert.equal(readFileSync(join(root, ".gdd/goals", id, "goal.md"), "utf8"), text);
  assert.deepEqual(files.map(file => readFileSync(join(root, ".gdd/goals", id, file))), snapshot);
});


// verifies: B-1d2d9ff1, B-a9e35681, B-1837b76e
test("evidence reference delimiters preserve boundary whitespace and hostile markup", () => {
  const references = ["src/__tests__/input.mjs", "`edge`", " leading and trailing ", "```<input> & [link](bad)~~~", "one\n```\n# heading\n~~~\ntwo", "one\rtwo", "   "];
  const goal = { id: "GOAL-2026-10-reference-boundaries", title: "Reference boundaries", status: "active", outcome: "Readable references", scope: { in: [], out: [] }, risk: { level: "low", triggers: [] }, authority: { preauthorized_actions: [] }, success: [], constraints: [] };
  const graph = { goal_id: goal.id, nodes: [{ id: "EVD-0001", type: "evidence", title: "Reference fixtures", attributes: { subject_id: goal.id, kind: "test", verdict: "pass", summary: "Reference fixtures", references } }], edges: [] };
  const snapshot = JSON.stringify({ goal, graph });
  const text = renderGoal(goal, graph);
  for (const expected of ["`src/__tests__/input.mjs`", "`` `edge` ``", "`  leading and trailing  `", "```` ```<input> & [link](bad)~~~ ````", "\n````text\none\n```\n# heading\n~~~\ntwo\n````\n", "\n```text\none\rtwo\n```\n", "\n```text\n   \n```\n"]) assert.ok(text.includes(expected), expected);
  assert.equal(JSON.stringify({ goal, graph }), snapshot);
});
