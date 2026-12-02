// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { handoffReport, renderHandoff } from "../lib/handoff.mjs";
import { literal, readableResult, referenceRecords, references, workspaceReferences } from "../lib/presentation.mjs";
import { WORK_STUB, WORK_HEADING } from "../lib/plans.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function command(root, args) {
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--json", ...args], { encoding: "utf8" });
  return { status: result.status, value: JSON.parse(result.stdout) };
}

// verifies: B-398a9ed8
test("handoff reports the goal and next action without changing canonical files", () => {
  const root = fixtureDir("gdd-handoff-");
  assert.equal(command(root, ["init"]).status, 0);
  const behavior = command(root, ["behavior", "capture", "--statement", "Fixture is broken.", "--applies-to", "src/fixture.mjs", "--defect", "Fix fixture"]).value.behavior_id;
  const goal = command(root, ["goal", "start", "--title", "Fix fixture", "--outcome", "Fixture works", "--success", "Fixture passes", "--input-form", "none|fixture has no external inputs", "--from-defect", behavior]).value.goal_id;
  const work = command(root, ["work", "add", "--goal", goal, "--title", "Repair fixture", "--capability", "implement"]).value.event.payload.node_id;
  const dir = join(root, ".gdd", "goals", goal);
  const before = ["goal.json", "graph.json", "events.jsonl"].map((name) => readFileSync(join(dir, name)));
  const handoff = command(root, ["handoff", "--goal", goal]);
  assert.equal(handoff.status, 0);
  assert.equal(handoff.value.goal_id, goal);
  assert.equal(handoff.value.criteria.counts.pending, 1);
  assert.deepEqual(handoff.value.criteria.not_verified, ["SC-0001"]);
  assert.equal(handoff.value.next.run, `./gdd run --role coder --goal ${goal} --node ${work}`);
  assert.equal(handoff.value.next.session.end, false);
  assert.equal(handoff.value.events.at(-1).type, "work.added");
  const text = spawnSync(process.execPath, [controller, "--workspace", root, "handoff", "--goal", goal], { encoding: "utf8" });
  assert.equal(text.status, 0);
  assert.match(text.stdout, new RegExp(`Run: ./gdd run --role coder --goal ${goal} --node ${work}`));
  assert.ok(Buffer.byteLength(text.stdout) < 6000);
  assert.deepEqual(["goal.json", "graph.json", "events.jsonl"].map((name) => readFileSync(join(dir, name))), before);
});

// verifies: B-398a9ed8, B-1d2d9ff1
test("controller-created graph kinds resolve in actual handoff event slots with exact machine records", () => {
  const root = fixtureDir("gdd-handoff-kinds-");
  assert.equal(command(root, ["init"]).status, 0);
  const behavior = command(root, ["behavior", "capture", "--statement", "Kind fixture is broken.", "--applies-to", "src/kinds.mjs", "--defect", "Fix kind fixture"]).value.behavior_id;
  const goal = command(root, ["goal", "start", "--title", "Resolve graph kinds", "--outcome", "Kinds remain readable", "--success", "Kinds resolve", "--input-form", "none|fixture has no external inputs", "--from-defect", behavior]).value.goal_id;
  const cases = [
    ["risk", "RISK-0001", "Assess risk"], ["hypothesis", "HYP-0001", "Check hypothesis"],
    ["requirement", "REQ-0001", "Meet requirement"], ["architecture_element", "ARCH-0001", "Choose structure"],
    ["specification", "SPEC-0001", "Define details"], ["source_change", "SRC-0001", "Record source"],
    ["test", "TEST-0001", "Check result"], ["review", "REV-0001", "Review result"],
  ];
  for (const [type, id, title] of cases) {
    const added = command(root, ["node", "add", "--goal", goal, "--type", type, "--title", title,
      ...(type === "source_change" ? ["--attr", 'paths=["src/kinds.mjs"]'] : [])]);
    assert.equal(added.status, 0, JSON.stringify(added.value));
    assert.equal(added.value.event.payload.node_id, id);
  }
  const dir = join(root, ".gdd", "goals", goal);
  const files = ["goal.json", "graph.json", "events.jsonl"];
  const before = files.map(name => readFileSync(join(dir, name)));
  const report = command(root, ["handoff", "--goal", goal]);
  assert.equal(report.status, 0);
  assert.deepEqual(report.value.events.filter(event => event.type === "node.added").map(event => event.node_id), cases.map(([, id]) => id));
  const text = spawnSync(process.execPath, [controller, "--workspace", root, "handoff", "--goal", goal], { encoding: "utf8" });
  assert.equal(text.error, undefined);
  assert.equal(text.status, 0, text.stderr);
  for (const [, id, title] of cases) assert.ok(text.stdout.includes(`node.added ${title} (${id}) in Resolve graph kinds (${goal})`));
  assert.ok(Buffer.byteLength(text.stdout) < 6000);
  assert.deepEqual(files.map(name => readFileSync(join(dir, name))), before);
});

// verifies: B-398a9ed8, B-1d2d9ff1
test("synthetic structural controls share all identity forms without interpreting literal bodies or unsupported forms", () => {
  const goal = { id: "GOAL-2026-10-identity", title: "Identity control", status: "active", outcome: "PROP-0001 stays literal" };
  const forms = ["GOAL-2026-10-other", "IDEA-2026-10-other", "REL-2026-10-other", "AREA-other", "B-0123abcd", "O-0123abcd", "SESSION-0123456789abcdef01234567", "RAG-0001",
    ...["SC", "CON", "WORK", "EVD", "FIND", "DEC", "ASM", "SIG", "Q", "OPT", "EVAL", "SPEC", "AUT", "PRE", "EVT", "PROP", "PLAN", "PAU", "RISK", "HYP", "REQ", "ARCH", "SRC", "TEST", "REV"].map(kind => `${kind}-0001`),
    "PLAN-10000", "PAU-10000", "RISK-10000", "ENV-root-only", "ENV--", "ENV-root-"];
  for (const id of forms) {
    const record = { id, title: "Actual <label>" };
    const permission = { id, action: "Actual <label>", environment: "Synthetic fixture", limits: ["Fixture only"],
      recovery: "Delete fixture", observability: "Inspect output", granted_by: "Fixture human", granted_at: "2026-10-10T01:00:00Z", revoked_at: null };
    const owner = /^PAU-/.test(id) ? { ...goal, authority: { preauthorized_actions: [permission] } } : goal;
    const ref = references(referenceRecords(owner, { nodes: /^PAU-/.test(id) ? [] : [record] }));
    const run = `./gdd proposal assess --goal ${goal.id} --proposal PROP-0001`;
    const report = handoffReport({ ...goal, success: [], constraints: [] }, { nodes: [] },
      [{ type: "node.added", timestamp: "now", payload: { node_id: id } }],
      [{ id: "FIND-9999", status: "pending", summary: 'PROP-0001 "PROP-0001" `PROP-0001`' }],
      { action: "control", reason: "PROP-0001", node_ids: [id], run, session: { end: false } }, []);
    report.criteria.not_verified = [id];
    report.constraints.not_verified = [id];
    report.certification = { round: 1, verdict: "fail", not_met: [id] };
    const before = JSON.stringify(report);
    const text = renderHandoff(report, ref);
    // Expectations come from the actual source field, never the production transform.
    const label = /^PAU-/.test(id) ? permission.action : record.title;
    const escapedLabel = label.replace(/</g, "&lt;").replace(/>/g, "&gt;");
    assert.equal(text.split(`${escapedLabel} (${id})`).length - 1, 5, id);
    assert.ok(text.includes(`Outcome: ${goal.outcome}`));
    assert.ok(text.includes("Next: control; PROP-0001"));
    assert.ok(text.includes(`Run: ${run}`));
    assert.ok(text.includes('PROP-0001 "PROP-0001" \\`PROP-0001\\`'));
    assert.equal(JSON.stringify(report), before);
    assert.ok(Buffer.byteLength(text) < 6000);
  }
  for (const id of ["unknown", "PROP-", "WORK-0001/trailing", "WORK-0001 body", "WORK-0001\n", "PLAN-001", "PAU-abc", "PAU-001", "PAU-0001/trailing", "PAU-0001 body", "PAU-0001\n", "RISK-1", "ENV-UPPER", "B-0123abcd-tail", "SESSION-unsupported", "SESSION-0123456789abcdef01234567-tail", "RAG-1"]) {
    const report = handoffReport({ ...goal, success: [], constraints: [] }, { nodes: [] }, [], [],
      { action: "control", node_ids: [id], run: null, session: { end: false } }, []);
    const text = renderHandoff(report, () => { assert.fail(`unsupported identity resolved: ${id}`); });
    assert.ok(text.includes(`Next node IDs: 1\n  ${literal(id)}\n`));
  }
});

// verifies: B-398a9ed8, B-1d2d9ff1
test("handoff permission references use controller grants under their actual owners without changing machine or history bytes", () => {
  const root = fixtureDir("gdd-handoff-permissions-");
  assert.equal(command(root, ["init"]).status, 0);
  const owners = [];
  for (const title of ["First permission owner", "Second permission owner"]) {
    const behavior = command(root, ["behavior", "capture", "--statement", `${title} fixture is broken.`, "--applies-to", "src/permissions.mjs", "--defect", "Fix fixture"]).value.behavior_id;
    const created = command(root, ["goal", "start", "--title", title, "--outcome", "Permissions remain readable", "--success", "Permission owners resolve", "--input-form", "none|fixture has no external inputs", "--from-defect", behavior]);
    assert.equal(created.status, 0, JSON.stringify(created.value));
    const id = created.value.goal_id;
    const action = `${title} refresh "DEC-0001" \`PAU-0001\``;
    const granted = command(root, ["goal", "preauthorize", "--goal", id, "--action", action,
      "--environment", "Synthetic fixture", "--limit", "Fixture only", "--recovery", "Delete fixture", "--observability", "Inspect output", "--approved-by", "Fixture human"]);
    assert.equal(granted.status, 0, JSON.stringify(granted.value));
    const dir = join(root, ".gdd", "goals", id);
    const owner = JSON.parse(readFileSync(join(dir, "goal.json"), "utf8"));
    assert.equal(owner.authority.preauthorized_actions[0].action, action);
    assert.equal(owner.authority.preauthorized_actions[0].id, "PAU-0001");
    owners.push({ id, title, action, dir, owner });
  }
  const files = ["goal.json", "graph.json", "events.jsonl"];
  const before = owners.flatMap(({ dir }) => files.map(file => readFileSync(join(dir, file))));
  const ref = workspaceReferences(root);
  for (const { id, title, action, owner } of owners) {
    const actual = command(root, ["handoff", "--goal", id]);
    assert.equal(actual.status, 0, JSON.stringify(actual.value));
    assert.equal(actual.value.events.at(-1).type, "goal.preauthorized");
    assert.equal(actual.value.events.at(-1).node_id, null);
    const machineArgs = [controller, "--workspace", root, "--json", "handoff", "--goal", id];
    const machineBefore = spawnSync(process.execPath, machineArgs, { encoding: "utf8" });
    assert.equal(machineBefore.status, 0, machineBefore.stderr);
    const text = spawnSync(process.execPath, [controller, "--workspace", root, "handoff", "--goal", id], { encoding: "utf8" });
    assert.equal(text.status, 0, text.stderr);
    assert.ok(Buffer.byteLength(text.stdout) < 6000);
    assert.deepEqual(command(root, ["handoff", "--goal", id]).value, actual.value);
    const machineAfter = spawnSync(process.execPath, machineArgs, { encoding: "utf8" });
    assert.equal(machineAfter.status, 0, machineAfter.stderr);
    assert.equal(machineAfter.stdout, machineBefore.stdout);
    // Actual grant events have no node_id; exercise all five structural slots
    // with the controller-produced permission and its independently known action.
    const run = `./gdd authorizations --goal ${id} --json`;
    const report = handoffReport(owner, { nodes: [] }, [{ type: "node.added", timestamp: "now", payload: { node_id: "PAU-0001" } }], [],
      { action: "control", reason: action, node_ids: ["PAU-0001"], run, session: { end: false } }, []);
    report.criteria.not_verified = ["PAU-0001"];
    report.constraints.not_verified = ["PAU-0001"];
    report.certification = { round: 1, verdict: "fail", not_met: ["PAU-0001"] };
    const machine = JSON.stringify(report);
    const rendered = renderHandoff(report, ref);
    const escapedAction = title + ' refresh "DEC-0001" \\`PAU-0001\\`';
    assert.equal(rendered.split(`${escapedAction} (PAU-0001) in ${title} (${id})`).length - 1, 5);
    assert.ok(!rendered.includes(`${title === owners[0].title ? owners[1].title : owners[0].title} refresh`));
    assert.ok(rendered.includes(`Next: control; ${escapedAction}`));
    assert.ok(rendered.includes(`Run: ${run}`));
    assert.equal(JSON.stringify(report), machine);
    assert.ok(Buffer.byteLength(rendered) < 6000);
  }
  assert.deepEqual(owners.flatMap(({ dir }) => files.map(file => readFileSync(join(dir, file)))), before);
});

// verifies: B-398a9ed8, B-1d2d9ff1
test("handoff never invents permission descriptions from graph titles or missing owner action sources", () => {
  const goal = { id: "GOAL-2026-10-permission-source", title: "Permission source owner", status: "active", outcome: "PAU-0001 stays literal", success: [], constraints: [] };
  const graph = { nodes: [{ id: "PAU-0001", title: "Invented graph permission" }] };
  const report = handoffReport(goal, { nodes: [] }, [{ type: "node.added", timestamp: "now", payload: { node_id: "PAU-0001" } }], [],
    { action: "control", reason: 'PAU-0001 "PAU-0001" `PAU-0001`', node_ids: ["PAU-0001"], run: "./gdd authorizations --json", session: { end: false } }, []);
  report.criteria.not_verified = ["PAU-0001"];
  report.constraints.not_verified = ["PAU-0001"];
  report.certification = { round: 1, verdict: "fail", not_met: ["PAU-0001"] };
  const before = JSON.stringify(report);
  for (const source of [undefined, [], null, {}, "unsupported", ...[undefined, "", null, 42, { title: "Invented action" }].map(action => [{ id: "PAU-0001", action, title: "Invented permission", statement: "Invented statement" }])]) {
    const owner = { ...goal, authority: { preauthorized_actions: source } };
    const records = referenceRecords(owner, graph);
    const snapshot = JSON.stringify({ owner, graph });
    const text = renderHandoff(report, references(records));
    assert.equal(text.split("Description unavailable (PAU-0001)").length - 1, 5);
    assert.ok(!text.includes("Invented"), text);
    if (Array.isArray(source) && source.length) assert.ok(text.includes("goal.json authority.preauthorized\\_actions: no usable description recorded"));
    assert.ok(text.includes(`Outcome: ${goal.outcome}`));
    assert.ok(text.includes('Next: control; PAU-0001 "PAU-0001" \\`PAU-0001\\`'));
    assert.ok(text.includes("Run: ./gdd authorizations --json"));
    assert.equal(JSON.stringify({ owner, graph }), snapshot);
    assert.equal(JSON.stringify(report), before);
    assert.ok(Buffer.byteLength(text) < 6000);
  }
  const foreign = { ...goal, id: "GOAL-2026-10-foreign-permission", title: "Foreign permission owner", authority: { preauthorized_actions: [{ id: "PAU-0001", action: "Foreign action" }] } };
  for (const records of [referenceRecords(null, graph), referenceRecords(foreign, graph)]) {
    const text = renderHandoff(report, references(records));
    assert.equal(text.split("Description unavailable (PAU-0001)").length - 1, 5);
    assert.ok(!text.includes("Foreign") && !text.includes("Invented"));
    assert.equal(JSON.stringify(report), before);
    assert.ok(Buffer.byteLength(text) < 6000);
  }
});

// verifies: B-398a9ed8
test("handoff text caps long lists and names the status command", () => {
  const report = {
    goal_id: "GOAL-2026-10-long", title: "Long", status: "active", outcome: "Works",
    next: { action: "none", node_ids: [], run: null, session: { end: false } },
    criteria: { counts: {}, not_verified: [] }, constraints: { counts: {}, not_verified: [] }, certification: null,
    open_findings: Array.from({ length: 15 }, (_, index) => ({ id: `FIND-${index}`, status: "pending", summary: "x".repeat(200) })),
    pending_decisions: [], plan_slices_pending: [], event_count: 0, events: [],
  };
  const output = renderHandoff(report);
  assert.equal((output.match(/FIND-/g) || []).length, 10);
  assert.match(output, /5 more; \.\/gdd status --goal GOAL-2026-10-long/);
  assert.ok(Buffer.byteLength(output) < 6000);
});

// verifies: B-398a9ed8
test("handoff refuses an absent goal", () => {
  const root = fixtureDir("gdd-handoff-refusal-");
  assert.equal(command(root, ["init"]).status, 0);
  assert.equal(command(root, ["handoff"]).value.code, "no_active_goal");
  assert.equal(command(root, ["handoff", "--goal", "nothing-matches"]).value.code, "no_such_goal");
});

// verifies: B-398a9ed8
test("handoff reads node from run event payloads", () => {
  const report = handoffReport({ id: "G", title: "T", status: "active", outcome: "O", success: [], constraints: [] },
    { nodes: [] }, [{ type: "run.started", timestamp: "now", payload: { node: "WORK-0003" } }], [],
    { action: "none", node_ids: [], run: null, session: { end: false } }, []);
  assert.equal(report.events[0].node_id, "WORK-0003");
});

// verifies: B-398a9ed8
test("handoff preserves ten entries and overflow in every list under the byte cap", () => {
  const ids = Array.from({ length: 13 }, (_, i) => `ID-${i}`);
  const report = {
    goal_id: "GOAL-2026-10-long", title: "Long", status: "active", outcome: "Works",
    next: { action: "verify", node_ids: ids, run: null, session: { end: false } },
    criteria: { counts: { pending: 13 }, not_verified: ids },
    constraints: { counts: { pending: 13 }, not_verified: ids },
    certification: { round: 1, verdict: "fail", not_met: ids },
    open_findings: ids.map((id) => ({ id, status: "open", summary: "🌍".repeat(200) })),
    pending_decisions: ids.map((id) => ({ id, summary: "🌍".repeat(200) })),
    plan_slices_pending: [{ plan: "PLAN-1", pending: ids.map((id) => ({ slice: `SLICE-${id}` })) }], event_count: 13,
    events: ids.slice(0, 10).map((id) => ({ timestamp: "now", type: "run.started", node_id: id })),
  };
  const output = renderHandoff(report);
  assert.ok(Buffer.byteLength(output) < 6000);
  assert.equal((output.match(/3 more; \.\/gdd status --goal GOAL-2026-10-long/g) || []).length, 8);
  assert.match(output, /SLICE-ID-9/);
  assert.doesNotMatch(output, /SLICE-ID-10/);
  assert.match(output, /ID-9/);
  assert.doesNotMatch(output, /ID-10/);
  assert.ok(!output.includes("�"));
});

// verifies: B-398a9ed8, B-1d2d9ff1, B-ae66fe4b
test("checkpoint references preserve all ten findings and events within the existing byte cap", () => {
  const id = "SESSION-0123456789abcdef01234567";
  const report = {
    goal_id: "GOAL-2026-10-long", title: "Long", status: "active", outcome: "Works",
    next: { action: "none", node_ids: [], run: null, session: { end: false } },
    criteria: { counts: {}, not_verified: [] }, constraints: { counts: {}, not_verified: [] }, certification: null,
    open_findings: Array.from({ length: 15 }, (_, i) => ({ id: `FIND-${String(i + 1).padStart(4, '0')}`, status: "pending", summary: "🌍".repeat(200) })),
    pending_decisions: [], plan_slices_pending: [], event_count: 15,
    events: Array.from({ length: 10 }, (_, i) => ({ timestamp: "now", type: "run.started", node_id: `FIND-${String(i + 1).padStart(4, '0')}` })),
    checkpoint: { session_id: id, interval_ms: 3600000, interval_source: "session", elapsed_working_ms: 42, remaining_ms: 3599958 },
    decision_digest: { full_record: ".gdd/goals/GOAL-2026-10-long/events.jsonl" },
  };
  const text = renderHandoff(report);
  assert.ok(Buffer.byteLength(text) < 6000);
  assert.ok(text.includes(`Checkpoint: Description unavailable (${id}) — .gdd/sessions/${id}/session.json: record unavailable`));
  assert.equal((text.match(/\(FIND-/g) || []).length, 20);
  assert.ok(text.includes("(FIND-0010)"));
  assert.ok(!text.includes("FIND-0011"));
  assert.equal((text.match(/5 more; \.\/gdd status --goal/g) || []).length, 2);
  assert.ok(text.includes("interval 3600000ms (session), elapsed 42ms, remaining 3599958ms; running"));
  assert.ok(!text.includes("�"));
  const malformed = renderHandoff({ ...report, checkpoint: { ...report.checkpoint, session_id: "SESSION-unsupported" } });
  assert.ok(malformed.includes("Checkpoint: SESSION-unsupported,"));
  assert.ok(!malformed.includes("Description unavailable (SESSION-unsupported)"));
});

// verifies: B-398a9ed8, B-1d2d9ff1
test("populated controller handoffs retain every required reference in all output modes", () => {
  const root = fixtureDir("gdd-handoff-populated-");
  assert.equal(command(root, ["init"]).status, 0);
  const behavior = command(root, ["behavior", "capture", "--statement", "Populated fixture is broken", "--applies-to", "fixture.mjs", "--defect", "Repair fixture"]).value.behavior_id;
  const goal = command(root, ["goal", "start", "--title", "Publish readable checkpoint reports", "--slug", "publish-readable-checkpoint-reports-for-the-controller", "--outcome", "People read populated reports", "--from-defect", behavior, "--input-form", "none|Synthetic fixture has no product inputs",
    ...Array.from({ length: 10 }, (_, i) => ["--success", `Report requirement ${i}`]).flat(),
    ...Array.from({ length: 9 }, (_, i) => ["--constraint", `Retain report property ${i}`]).flat()]).value.goal_id;
  for (let i = 0; i < 10; i++) {
    assert.equal(command(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goal, "--classification", "other", "--summary", `Check report detail ${i}`, "--non-blocking", "--affects", "SC-0001"]).status, 0);
    assert.equal(command(root, ["decide", "request", "--goal", goal, "--question", `Choose delivery option ${i}`, "--trigger", "material_intent_change", "--option", "keep", "--option", "change"]).status, 0);
  }
  const dir = join(root, ".gdd/goals", goal);
  const files = ["goal.json", "graph.json", "events.jsonl"];
  const before = files.map(file => readFileSync(join(dir, file)));
  for (const mode of [[], ["--text"], ["--json"], ["--text", "--json"]]) {
    const run = spawnSync(process.execPath, [controller, "--workspace", root, "handoff", "--goal", goal, ...mode], { encoding: "utf8" });
    assert.equal(run.status, 0, `${mode}: ${run.stderr}`);
    if (mode.includes("--json")) {
      const report = JSON.parse(run.stdout);
      assert.equal(report.goal_id, goal);
      assert.equal(report.criteria.not_verified.length, 10);
      assert.equal(report.constraints.not_verified.length, 9);
      assert.equal(report.open_findings.length, 10);
      assert.equal(report.pending_decisions.length, 10);
      assert.equal(Object.hasOwn(report, "render"), false);
    } else {
      assert.ok(Buffer.byteLength(run.stdout) < 6000);
      assert.ok(run.stdout.startsWith(`Publish readable checkpoint reports (${goal})`));
      for (const [prefix, count] of [["SC", 10], ["CON", 9], ["FIND", 10], ["DEC", 10]]) {
        for (let i = 1; i <= count; i++) assert.ok(run.stdout.includes(`(${prefix}-${String(i).padStart(4, "0")})`), run.stdout);
      }
    }
  }
  assert.deepEqual(files.map(file => readFileSync(join(dir, file))), before);
});

// verifies: B-398a9ed8, B-1d2d9ff1
test("populated sibling sections condense Unicode labels with actual goal and plan ownership", () => {
  const goal = { id: "GOAL-2026-10-populated-checkpoint-with-long-owner", title: "🌍".repeat(150), status: "active", outcome: "Works" };
  const ids = Array.from({ length: 13 }, (_, i) => `WORK-${String(i + 1).padStart(4, "0")}`);
  const graph = { nodes: ids.map(id => ({ id, title: "🌍".repeat(150) })) };
  const plan = { id: ".gdd/plans/2026-10-long-owner.md", title: "🌍".repeat(150) };
  const report = {
    goal_id: goal.id, title: goal.title, status: "active", outcome: "Works",
    next: { action: "verify", node_ids: ids, run: `./gdd run --role advisor --goal ${goal.id}`, session: { end: false } },
    criteria: { counts: { pending: 13 }, not_verified: ids }, constraints: { counts: { pending: 13 }, not_verified: ids },
    certification: { round: 1, verdict: "fail", not_met: ids },
    open_findings: ids.map(id => ({ id, status: "pending", summary: "🌍".repeat(200) })),
    pending_decisions: ids.map(id => ({ id, summary: "🌍".repeat(200) })),
    plan_slices_pending: [{ plan: plan.id, pending: ids.map((_, i) => ({ slice: i + 1 })) }],
    event_count: 13, events: ids.slice(0, 10).map(id => ({ timestamp: "now", type: "run.started", node_id: id })),
  };
  const records = referenceRecords(goal, graph, null, [{ item: plan }, ...ids.map((_, i) => ({ item: { id: String(i + 1), title: `Slice ${i + 1}` }, owner: plan })),
    ...referenceRecords({ id: "GOAL-2026-10-competing", title: "Competing goal" }, { nodes: ids.map(id => ({ id, title: "Competing description" })) })]);
  const before = JSON.stringify(report);
  const text = renderHandoff(report, references(records));
  assert.ok(Buffer.byteLength(text) < 6000);
  assert.ok(text.includes(`Run: ${report.next.run}`));
  assert.equal((text.match(/3 more;/g) || []).length, 8);
  for (const id of ids.slice(0, 10)) assert.equal(text.split(`(${id})`).length - 1, 7);
  assert.ok(!text.includes(ids[10]));
  assert.ok(text.includes("(10)") && !text.includes("(11)"));
  assert.ok(!text.includes("�"));
  assert.ok(!text.includes("Competing"));
  assert.equal(JSON.stringify(report), before);
});

// verifies: B-1d2d9ff1
test("unsupported description source ledgers retain the ordinary honest fallback", () => {
  const ref = references([]);
  for (const unsupported of [[], {}, "unknown", 42]) {
    assert.equal(ref("WORK-0001", null, 12, null, unsupported), "Description unavailable (WORK-0001) — source unknown: record unavailable");
  }
});

// verifies: B-398a9ed8, B-1d2d9ff1
test("populated handoffs retain honest missing descriptions and their sources", () => {
  const goal = { id: "GOAL-2026-10-missing-descriptions-for-checkpoint", title: "🌍".repeat(150) };
  const ids = Array.from({ length: 10 }, (_, i) => `WORK-${String(i + 1).padStart(4, "0")}`);
  const report = {
    goal_id: goal.id, title: goal.title, status: "active", outcome: "Works",
    next: { action: "verify", node_ids: ids, run: null, session: { end: false } },
    criteria: { counts: { pending: 10 }, not_verified: ids }, constraints: { counts: { pending: 10 }, not_verified: ids },
    certification: { round: 1, verdict: "fail", not_met: ids },
    open_findings: ids.map(id => ({ id, status: "pending", summary: "" })), pending_decisions: ids.map(id => ({ id, summary: "" })),
    plan_slices_pending: [], event_count: 10, events: ids.map(id => ({ timestamp: "now", type: "run.started", node_id: id })),
  };
  const before = JSON.stringify(report);
  for (const records of [[], referenceRecords(goal, { nodes: ids.map(id => ({ id })) })]) {
    const text = renderHandoff(report, references(records));
    assert.ok(Buffer.byteLength(text) < 6000);
    for (const id of ids) assert.equal(text.split(`Description unavailable (${id})`).length - 1, 7);
    assert.ok(text.includes(records.length ? "graph.json: no usable description recorded" : "source unknown: record unavailable"));
    assert.equal(JSON.stringify(report), before);
  }
});

// Numeric endings retain the original producer control. Trailing decoration stays
// in its original position in independently authored regression fixtures.
function handoffCase1(fixture) {
  const root = fixtureDir("gdd-handoff-multiplan-");
  assert.equal(command(root, ["init"]).status, 0);
  const behavior = command(root, ["behavior", "capture", "--statement", "Crowded fixture is broken", "--applies-to", "fixture.mjs", "--defect", "Repair reports"]).value.behavior_id;
  const goal = command(root, ["goal", "start", "--title", fixture.title, "--slug", "publish-readable-checkpoint-reports-for-the-controller", "--outcome", "People read reports", "--from-defect", behavior, "--input-form", "none|Synthetic fixture has no product inputs",
    ...Array.from({ length: 10 }, (_, i) => ["--success", `Requirement ${i}`, "--constraint", `Keep property ${i}`]).flat()]).value.goal_id;
  for (let i = 0; i < 10; i++) {
    assert.equal(command(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goal, "--classification", "other", "--summary", `Check report ${i}`, "--non-blocking", "--affects", "SC-0001"]).status, 0);
    assert.equal(command(root, ["decide", "request", "--goal", goal, "--question", `Choose option ${i}`, "--trigger", "material_intent_change", "--option", "keep", "--option", "change"]).status, 0);
  }
  const plans = [];
  for (let i = 0; i < 10; i++) {
    const made = command(root, ["plan", "new", "--name", `Stream ${i}`, "--concept", "Deliver useful reports"]);
    assert.equal(made.status, 0);
    plans.push(made.value.plan);
    const path = join(root, made.value.plan);
    const text = readFileSync(path, "utf8").replace(WORK_STUB, `### ${WORK_HEADING}\n\n` + Array.from({ length: 13 }, (_, j) => `- **Deliver part ${j + 1}** — implement — slice ${j + 1}`).join("\n"))
      .replace(/## Workflows\n\n_Not drafted yet[^\n]*\n/, "## Workflows\n\nDrafted fixture workflows.\n")
      .replace(/_Not drafted yet — formulas[^\n]*\n/, "Drafted fixture specifications.\n");
    writeFileSync(path, text);
    assert.equal(command(root, ["plan", "specify", "--plan", made.value.plan]).status, 0);
    assert.equal(command(root, ["plan", "slice", "--plan", made.value.plan, "--defer", "13", "--reason", "Wait for preceding work"]).status, 0);
    // Reachable producer controls for every populated plan count.
    const stored = ["goal.json", "graph.json", "events.jsonl"].map(file => join(root, ".gdd/goals", goal, file)).concat(plans.map(plan => join(root, plan)));
    const before = stored.map(path => readFileSync(path));
    const machine = command(root, ["handoff", "--goal", goal]).value;
    assert.deepEqual(machine.plan_slices_pending.map(plan => plan.plan), plans);
    for (const plan of machine.plan_slices_pending) {
      assert.deepEqual(plan.pending.map(entry => entry.slice), Array.from({ length: 13 }, (_, j) => j + 1));
      assert.equal(plan.pending[12].state, "deferred");
      assert.equal(plan.pending[12].reason, "Wait for preceding work");
    }
    for (const mode of [[], ["--text"], ["--json"], ["--text", "--json"]]) {
      const result = spawnSync(process.execPath, [controller, "--workspace", root, "handoff", "--goal", goal, ...mode], { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      if (mode.includes("--json")) assert.equal(result.stdout, JSON.stringify(machine, null, 2) + "\n");
      else {
        assert.ok(Buffer.byteLength(result.stdout) < 6000);
        let previous = -1;
        for (const plan of plans) {
          const position = result.stdout.indexOf(`(${plan})`);
          assert.ok(position > previous);
          const row = result.stdout.slice(position, result.stdout.indexOf("\n", position));
          assert.ok(row.includes("Description unavailable (1)") && row.includes("slice description not recorded"), row);
          let slicePosition = -1;
          for (let j = 1; j <= 10; j++) {
            const next = row.indexOf(`(${j})`);
            assert.ok(next > slicePosition, row);
            slicePosition = next;
          }
          previous = position;
        }
        assert.equal((result.stdout.match(/3 more; \.\/gdd status --goal/g) || []).length, plans.length);
      }
    }
    assert.deepEqual(stored.map(path => readFileSync(path)), before);
  }
  const paths = ["goal.json", "graph.json", "events.jsonl"].map(file => join(root, ".gdd/goals", goal, file));
  paths.push(...plans.map(plan => join(root, plan)));
  for (const described of [false, true, "all"]) {
    if (described) {
      for (let i = described === "all" ? 0 : 1; i < plans.length; i += 2) {
        const path = join(root, plans[i]);
        writeFileSync(path, readFileSync(path, "utf8") + "\n### Acceptance criteria\n\n" + Array.from({ length: 13 }, (_, j) => `**Slice ${j + 1}: ${fixture.trailing ? `Read part ${j + 1} [🌍]` : `Known 🌍 part ${j + 1}`}**\nOutcome: People read part ${j + 1}\n1. Part ${j + 1} is readable\n`).join("\n"));
        assert.equal(command(root, ["plan", "specify", "--plan", plans[i]]).status, 0);
      }
    }
    const before = paths.map(path => readFileSync(path));
    const machine = command(root, ["handoff", "--goal", goal]);
    assert.equal(machine.status, 0);
    assert.deepEqual(machine.value.plan_slices_pending.map(plan => plan.plan), plans);
    for (const plan of machine.value.plan_slices_pending) {
      assert.deepEqual(plan.pending.map(entry => entry.slice), Array.from({ length: 13 }, (_, i) => i + 1));
      assert.equal(plan.pending[12].state, "deferred");
      assert.equal(plan.pending[12].reason, "Wait for preceding work");
    }
    let human = null;
    for (const mode of [[], ["--text"], ["--json"], ["--text", "--json"]]) {
      const result = spawnSync(process.execPath, [controller, "--workspace", root, "handoff", "--goal", goal, ...mode], { encoding: "utf8" });
      assert.equal(result.status, 0, `${mode}: ${result.stderr}`);
      if (mode.includes("--json")) {
        assert.deepEqual(JSON.parse(result.stdout), machine.value);
        assert.equal(result.stdout, JSON.stringify(machine.value, null, 2) + "\n");
      }
      else {
        assert.ok(Buffer.byteLength(result.stdout) < 6000);
        if (human !== null) assert.equal(result.stdout, human);
        human = result.stdout;
        for (const prefix of ["SC", "CON", "FIND", "DEC"]) {
          let previous = -1;
          for (let i = 1; i <= 10; i++) {
            const position = human.indexOf(`(${prefix}-${String(i).padStart(4, "0")})`);
            assert.ok(position > previous, `${prefix} ${i}: ${human}`);
            previous = position;
          }
        }
        for (const [prefix, description] of [["SC", "Requirement"], ["CON", "Keep property"], ["FIND", "Check report"], ["DEC", "Choose option"]]) {
          const shortened = { SC: "Requi…nt", CON: "Keep …ty", FIND: "Check…rt", DEC: "Choose…n" };
          for (let i = 1; i <= 10; i++) assert.ok(human.includes(`${described === "all" ? shortened[prefix] : description} ${i - 1} (${prefix}-${String(i).padStart(4, "0")})`), human);
        }
        let previous = -1;
        for (const plan of plans) {
          const position = human.indexOf(`(${plan})`);
          assert.ok(position > previous);
          assert.ok(human.slice(human.lastIndexOf("\n", position) + 1, position).includes(`Stream ${plans.indexOf(plan)}`));
          const row = human.slice(position, human.indexOf("\n", position));
          let slicePosition = -1;
          for (let i = 1; i <= 10; i++) {
            const next = row.indexOf(`(${i})`);
            assert.ok(next > slicePosition, row);
            slicePosition = next;
          }
          assert.ok(!row.includes("(11)"));
          const known = described === "all" || described && plans.indexOf(plan) % 2 === 1;
          if (known) {
            for (let i = 1; i <= 10; i++) {
              if (fixture.trailing) {
                // Explicit fixture word, never derived through the production clipper.
                assert.match(row, new RegExp(`Read[^,()\\n]* \\(${i}\\)`));
              } else {
                const expected = described === "all" ? (i === 10 ? "Known… 10" : `Known…t ${i}`) : `Known 🌍 part ${i}`;
                assert.ok(row.includes(`${expected} (${i})`), row);
              }
            }
          } else assert.ok(row.includes("Description unavailable (1)"), row);
          assert.ok(!human.includes("label 1"));
          if (!known) assert.ok(row.includes("slice description not recorded"), row);
          previous = position;
        }
        assert.equal((human.match(/3 more; \.\/gdd status --goal/g) || []).length, 10);
        if (described !== "all") assert.ok(human.includes("Description unavailable"));
        assert.ok(!human.includes("Deliver part"));
        assert.ok(human.includes(`./gdd status --goal ${goal}`));
      }
    }
    assert.deepEqual(paths.map(path => readFileSync(path)), before);
  }
}

// verifies: B-398a9ed8, B-1d2d9ff1, B-a9fee9b0
test("actual crowded multi-plan handoffs retain membership and source words: numeric endings", () => handoffCase1({"title":"Publish readable reports","trailing":false,"name":"numeric endings"}));

// verifies: B-398a9ed8, B-1d2d9ff1, B-a9fee9b0
test("actual crowded multi-plan handoffs retain membership and source words: trailing decoration ordinary heading", () => handoffCase1({"title":"Publish readable reports","trailing":true,"name":"trailing decoration ordinary heading"}));

// verifies: B-398a9ed8, B-1d2d9ff1, B-a9fee9b0
test("actual crowded multi-plan handoffs retain membership and source words: trailing decoration long heading", () => handoffCase1({"title":"🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍🌍","trailing":true,"name":"trailing decoration long heading"}));

// verifies: B-398a9ed8, B-1d2d9ff1
test("all populated sibling-list combinations fit alongside mixed known and unknown Unicode plan slices", () => {
  const goal = { id: "GOAL-2026-10-crowded-sibling-controls", title: "🌍".repeat(150), status: "active", outcome: "Literal WORK-9999 stays here" };
  const ids = Array.from({ length: 13 }, (_, i) => `WORK-${String(i + 1).padStart(4, "0")}`);
  const graph = { nodes: ids.map(id => ({ id, title: "🌍".repeat(150) })) };
  const plans = Array.from({ length: 13 }, (_, i) => ({ id: `.gdd/plans/2026-10-stream-with-long-name-${i}.md`, title: "🌍".repeat(150) }));
  const records = referenceRecords(goal, graph, null, plans.flatMap((owner, i) => [
    { item: owner, source: owner.id },
    ...(i % 2 ? ids.map((_, j) => ({ item: { id: String(j + 1), title: "🌍".repeat(150) }, owner, source: owner.id })) : []),
  ]));
  // Colliding local IDs in a foreign goal must not supply descriptions or owners.
  records.push(...referenceRecords({ id: "GOAL-2026-10-foreign", title: "Foreign owner" }, { nodes: ids.map(id => ({ id, title: "Foreign label" })) }));
  for (let mask = 0; mask < 128; mask++) {
    const populated = bit => mask & (1 << bit);
    const report = {
      goal_id: goal.id, title: goal.title, status: "active", outcome: goal.outcome,
      next: { action: "verify", node_ids: populated(0) ? ids : [], run: `./gdd run --role advisor --goal ${goal.id}`, session: { end: false } },
      criteria: { counts: { pending: populated(1) ? 13 : 0 }, not_verified: populated(1) ? ids : [] },
      constraints: { counts: { pending: populated(2) ? 13 : 0 }, not_verified: populated(2) ? ids : [] },
      certification: populated(3) ? { round: 1, verdict: "fail", not_met: ids } : null,
      open_findings: populated(4) ? ids.map(id => ({ id, status: "pending", summary: "🌍".repeat(200) })) : [],
      pending_decisions: populated(5) ? ids.map(id => ({ id, summary: "🌍".repeat(200) })) : [],
      plan_slices_pending: plans.map(plan => ({ plan: plan.id, pending: ids.map((_, i) => ({ slice: i + 1 })) })),
      event_count: populated(6) ? 13 : 0, events: populated(6) ? ids.slice(0, 10).map(id => ({ timestamp: "now", type: "run.started", node_id: id })) : [],
    };
    const before = JSON.stringify(report);
    const text = renderHandoff(report, references(records));
    assert.ok(Buffer.byteLength(text) < 6000, `mask ${mask}`);
    for (const id of ids.slice(0, 10)) assert.equal(text.split(`(${id})`).length - 1, [...Array(7).keys()].filter(populated).length, `mask ${mask}`);
    assert.ok(!text.includes(ids[10]));
    let previous = -1;
    for (const plan of plans.slice(0, 10)) {
      const position = text.indexOf(`(${plan.id})`);
      assert.ok(position > previous, `mask ${mask}`);
      const row = text.slice(position, text.indexOf("\n", position));
      for (let i = 1; i <= 10; i++) assert.ok(row.includes(`(${i})`), `mask ${mask}: ${row}`);
      assert.ok(!row.includes("(11)"));
      if (plans.indexOf(plan) % 2) assert.ok(row.includes("🌍") && !row.includes("label "), row);
      else assert.ok(row.includes("Description unavailable (1)") && row.includes("slice description not recorded"), row);
      previous = position;
    }
    assert.ok(!text.includes(plans[10].id));
    assert.equal((text.match(/3 more;/g) || []).length, 11 + [...Array(7).keys()].filter(populated).length);
    assert.ok(text.includes(`Run: ${report.next.run}`));
    assert.ok(text.includes(`Outcome: ${goal.outcome}`));
    assert.ok(text.includes("slice description not recorded"));
    assert.ok(!text.includes("Foreign") && !text.includes("�"));
    assert.equal(JSON.stringify(report), before);
  }
});

// verifies: B-398a9ed8, B-1d2d9ff1
test("distinct populated names fit all 128 sibling combinations through ten plan owners", () => {
  const goal = { id: "GOAL-2026-10-crowded-sibling-controls", title: "Crowded 🌍 reports", status: "active", outcome: "Literal WORK-9999 stays here" };
  const ids = Array.from({ length: 13 }, (_, i) => `WORK-${String(i + 1).padStart(4, "0")}`);
  const graph = { nodes: ids.map(id => ({ id, title: `Read [🌍] report ${id.slice(-4)}` })) };
  const plans = Array.from({ length: 13 }, (_, i) => ({ id: `.gdd/plans/2026-10-stream-with-long-name-${i}.md`, title: `Stream 🌍 ${i} [end]` }));
  for (const longHeading of [false, true]) {
  goal.title = longHeading ? "🌍".repeat(150) : "Crowded 🌍 reports";
  for (const pattern of ["odd", "even", "all"]) {
  const described = i => pattern === "all" || i % 2 === (pattern === "odd" ? 1 : 0);
  const records = referenceRecords(goal, graph, null, plans.flatMap((owner, i) => [
    { item: owner, source: owner.id },
    ...(described(i) ? ids.map((_, j) => ({ item: { id: String(j + 1), title: `Read [🌍] part ${j + 1}` }, owner, source: owner.id })) : []),
  ]));
  // Colliding local IDs in a foreign goal must not supply descriptions or owners.
  records.push(...referenceRecords({ id: "GOAL-2026-10-foreign", title: "Foreign owner" }, { nodes: ids.map(id => ({ id, title: "Foreign label" })) }));
  for (let planCount = 1; planCount <= 10; planCount++) for (let mask = 0; mask < 128; mask++) {
    const populated = bit => mask & (1 << bit);
    const report = {
      goal_id: goal.id, title: goal.title, status: "active", outcome: goal.outcome,
      next: { action: "verify", node_ids: populated(0) ? ids : [], run: `./gdd run --role advisor --goal ${goal.id}`, session: { end: false } },
      criteria: { counts: { pending: populated(1) ? 13 : 0 }, not_verified: populated(1) ? ids : [] },
      constraints: { counts: { pending: populated(2) ? 13 : 0 }, not_verified: populated(2) ? ids : [] },
      certification: populated(3) ? { round: 1, verdict: "fail", not_met: ids } : null,
      open_findings: populated(4) ? ids.map(id => ({ id, status: "pending", summary: "🌍".repeat(200) })) : [],
      pending_decisions: populated(5) ? ids.map(id => ({ id, summary: "🌍".repeat(200) })) : [],
      plan_slices_pending: plans.slice(0, planCount).map(plan => ({ plan: plan.id, pending: ids.map((_, i) => ({ slice: i + 1 })) })),
      event_count: populated(6) ? 13 : 0, events: populated(6) ? ids.slice(0, 10).map(id => ({ timestamp: "now", type: "run.started", node_id: id })) : [],
    };
    const before = JSON.stringify(report);
    const text = renderHandoff(report, references(records));
    assert.ok(Buffer.byteLength(text) < 6000, `mask ${mask}`);
    for (const id of ids.slice(0, 10)) assert.equal(text.split(`(${id})`).length - 1, [...Array(7).keys()].filter(populated).length, `mask ${mask}`);
    assert.ok(!text.includes(ids[10]));
    let previous = -1;
    for (const plan of plans.slice(0, planCount)) {
      const position = text.indexOf(`(${plan.id})`);
      assert.ok(position > previous, `mask ${mask}`);
      const row = text.slice(position, text.indexOf("\n", position));
      for (let i = 1; i <= 10; i++) assert.ok(row.includes(`(${i})`), `mask ${mask}: ${row}`);
      assert.ok(!row.includes("(11)"));
      if (described(plans.indexOf(plan))) {
        const entries = row.slice(row.indexOf(": ") + 2).split(", ");
        for (let i = 1; i <= 10; i++) {
          const label = entries[i - 1].slice(0, entries[i - 1].indexOf(` (${i})`));
          assert.ok(label.startsWith(longHeading ? "Rea" : "Read"), row);
          if (label.includes("…")) assert.ok(label.endsWith(String(i)), row);
          else assert.ok(literal(`Read [🌍] part ${i}`).startsWith(label), row);
        }
        assert.ok(!row.includes("Description unavailable") && !row.includes("label "), row);
      }
      else assert.ok(row.includes("Description unavailable (1)") && row.includes("slice description not recorded"), row);
      previous = position;
    }
    assert.ok(!text.includes(plans[10].id));
    assert.equal((text.match(/3 more;/g) || []).length, planCount + [...Array(7).keys()].filter(populated).length);
    assert.ok(text.includes(`Run: ${report.next.run}`));
    assert.ok(text.includes(`Outcome: ${goal.outcome}`));
    if (plans.slice(0, planCount).some((_, i) => !described(i))) assert.ok(text.includes("slice description not recorded"));
    for (const id of ids.slice(0, 10)) if ([...Array(7).keys()].some(populated)) assert.match(text, new RegExp(`${longHeading ? "Rea" : "Read"}[^,()\n]* \\(${id}\\)`));
    assert.ok(!text.includes("Foreign") && !text.includes("�"));
    assert.equal(JSON.stringify(report), before);
  }
  }
  }
});

// verifies: B-1d2d9ff1
test("adjacent reference descriptions preserve distinct source failures, owners and unsupported option forms", () => {
  const plan = { id: ".gdd/plans/2026-10-source.md", title: "Source plan" };
  for (const unavailable of [undefined, "unreadable plan text", "ambiguous plan source"]) {
    const ref = references([{ item: { ...plan, ...(unavailable ? { unavailable } : {}) }, source: plan.id }]);
    const text = ref("1", plan.id);
    assert.equal(text, `Description unavailable (1) in Source plan (${plan.id}) — ${plan.id}: ${unavailable || "slice description not recorded"}`);
    const sources = new Map();
    const context = new Map();
    assert.equal(ref("1", plan.id, 200, plan.id, sources, context), `Description unavailable (1) — ${unavailable || "slice description not recorded"}`);
    assert.equal(ref("2", plan.id, 200, plan.id, sources, context), "(2)");
    assert.deepEqual([...sources], []);
    for (const unsupported of [null, [], {}, 42, "unsupported"]) {
      assert.equal(ref("1", plan.id, 200, null, null, unsupported), text);
    }
    for (const unsupported of ["0", "-1", "1x", "01", "9007199254740992"]) assert.ok(ref(unsupported, plan.id).includes("source unknown: record unavailable"));
    const malformed = references([{ item: { id: ".gdd/plans/extra/path.md", title: "Unsupported owner" } }]);
    assert.equal(malformed("1", ".gdd/plans/extra/path.md"), "Description unavailable (1) — source unknown: record unavailable");
  }
  const foreign = { id: "GOAL-2026-10-other", title: "Foreign goal" };
  const context = new Map();
  const ref = references(referenceRecords(foreign, { nodes: [{ id: "WORK-0001", title: "Own work" }] }));
  assert.equal(ref("WORK-0001", foreign.id, 200, null, null, context), `Own work (WORK-0001) in Foreign goal (${foreign.id})`);
  const planRef = references([{ item: plan, source: plan.id }, ...["1", "3"].map(id => ({ item: { id, title: "Known part" }, owner: plan, source: plan.id }))]);
  const sources = new Map();
  const planContext = new Map();
  assert.deepEqual(["1", "2", "3", "4"].map(id => planRef(id, plan.id, 200, plan.id, sources, planContext)), ["Known part (1)", "Description unavailable (2) — slice description not recorded", "Known part (3)", "Description unavailable (4) — slice description not recorded"]);

});

// verifies: B-398a9ed8, B-1d2d9ff1
test("crowded handoffs keep resolvable identifiers literal inside recorded bodies", () => {
  const goal = { id: "GOAL-2026-10-literal-crowded", title: "Crowded source", status: "active", outcome: 'WORK-0001 "WORK-0001" `WORK-0001`' };
  const plan = { id: ".gdd/plans/2026-10-literal-source.md", title: "Source plan" };
  const ids = Array.from({ length: 13 }, (_, i) => `WORK-${String(i + 1).padStart(4, "0")}`);
  const body = 'WORK-0001 "WORK-0001" `WORK-0001`';
  const records = referenceRecords(goal, { nodes: ids.map(id => ({ id, title: "🌍".repeat(150) })) }, null, [{ item: plan, source: plan.id }]);
  const report = {
    goal_id: goal.id, title: goal.title, status: "active", outcome: goal.outcome,
    next: { action: "verify", reason: body, node_ids: ids, run: `./gdd run --role advisor --goal ${goal.id} --node WORK-0001`, session: { end: true, reason: body } },
    criteria: { counts: { pending: 13 }, not_verified: ids }, constraints: { counts: { pending: 13 }, not_verified: ids },
    certification: { round: 1, verdict: "fail", not_met: ids },
    open_findings: ids.map(id => ({ id, status: "pending", summary: body })), pending_decisions: ids.map(id => ({ id, summary: body })),
    plan_slices_pending: [{ plan: plan.id, pending: ids.map((_, i) => ({ slice: i + 1 })) }],
    event_count: 13, events: ids.slice(0, 10).map(id => ({ timestamp: "now", type: "run.started", node_id: id })),
  };
  const before = JSON.stringify(report);
  const text = renderHandoff(report, references(records));
  assert.ok(Buffer.byteLength(text) < 6000);
  assert.ok(text.includes(`Outcome: ${literal(body)}`));
  assert.ok(text.includes(`Next: verify; ${literal(body)}`));
  assert.ok(text.includes(`Session: end — ${literal(body)}`));
  assert.ok(text.includes(`Run: ${report.next.run}`));
  // Condensed summaries are literal prefixes of the source, even though its ID resolves.
  for (const line of text.split("\n").filter(line => /^  .*\(WORK-[0-9]+\)(?: pending)?: /.test(line))) {
    const summary = line.slice(line.lastIndexOf(": ") + 2);
    assert.ok(Array.from({ length: body.length + 1 }, (_, i) => literal(body.slice(0, i))).includes(summary), line);
  }
  assert.equal(JSON.stringify(report), before);
});

// verifies: B-1d2d9ff1
test("byte-condensed descriptions distinguish stored endings and never share clipped collisions", () => {
  const plan = { id: ".gdd/plans/2026-10-distinct.md", title: "Distinct slices" };
  const names = ["Deliver a complete report for 🌍 North", "Deliver a complete report for 🌍 South"];
  const ref = references([{ item: plan }, ...names.map((title, i) => ({ item: { id: String(i + 1), title }, owner: plan, source: plan.id }))]);
  const context = new Map();
  const first = ref("1", plan.id, 24, plan.id, null, context, 24);
  const second = ref("2", plan.id, 24, plan.id, null, context, 24);
  assert.ok(first.startsWith("Deliver") && first.endsWith("North (1)"), first);
  assert.ok(second.startsWith("Deliver") && second.endsWith("South (2)"), second);
  assert.ok(Buffer.byteLength(first.slice(0, -4)) <= 24);
  assert.ok(Buffer.byteLength(second.slice(0, -4)) <= 24);
  assert.ok(!first.includes("�") && !second.includes("�"));
  // Different full labels must not become a shared context even with identical clipped prefixes.
  const collision = references([{ item: { id: "1", title: "Same prefix different North" }, owner: plan }, { item: { id: "2", title: "Same prefix different South" }, owner: plan }]);
  const clipped = new Map();
  assert.equal(collision("1", plan.id, 4, plan.id, null, clipped), "Same (1)");
  assert.equal(collision("2", plan.id, 4, plan.id, null, clipped), "Same (2)");
});

// verifies: B-1d2d9ff1, B-a9fee9b0
test("escaped trailing suffixes keep source words without sharing distinct condensed collisions", () => {
  const plan = { id: ".gdd/plans/2026-10-trailing.md", title: "Trailing source words" };
  const titles = ["Read part 1 [🌍]", "Read part 2 [🌍]", "Read part 3 [🌍🌍🌍🌍]", "Read part 4 [decorative ending]", "Read part 5 世界", "Read part 6 123456789"];
  const ref = references([{ item: plan, source: plan.id }, ...titles.map((title, i) => ({ item: { id: String(i + 1), title }, owner: plan, source: plan.id }))]);
  for (const budget of [9, 10, 12, 16, 24]) {
    const context = new Map();
    for (let i = 1; i <= titles.length; i++) {
      const text = ref(String(i), plan.id, 24, plan.id, null, context, budget);
      assert.match(text, new RegExp(`^Read[^()\\n]* \\(${i}\\)$`));
      assert.ok(Buffer.byteLength(text.slice(0, text.lastIndexOf(" ("))) <= budget, text);
      assert.ok(!text.includes("�"));
    }
  }
  // Ordinary/unbounded references keep their literal full label and owner.
  assert.equal(ref("1", plan.id), "Read part 1 \\[🌍\\] (1) in Trailing source words (.gdd/plans/2026-10-trailing.md)");
  assert.equal(ref("6", plan.id, 24, plan.id, null, null, 12), "Read …6789 (6)");
});

// verifies: B-1d2d9ff1
test("literal negative controls use identifiers that really resolve in reviewer and exception bodies", () => {
  const goal = { id: "GOAL-2026-10-literal-owner", title: "Actual owner" };
  const ref = references(referenceRecords(goal, { nodes: [{ id: "WORK-0001", title: "Actual repair" }] }));
  assert.equal(ref("WORK-0001", goal.id), `Actual repair (WORK-0001) in Actual owner (${goal.id})`);
  const body = 'WORK-0001 "WORK-0001" `WORK-0001`';
  const result = { goal_id: goal.id, statement: body, summary: body, question: body, quoted: body, code: body, reviewer: body, exception: body, extension: { node_id: "WORK-0001", body } };
  const before = JSON.stringify(result);
  const text = readableResult(result, ref);
  for (const key of ["statement", "summary", "question", "quoted", "code", "reviewer", "exception"]) assert.ok(text.includes(`${key}: ${literal(body)}`), text);
  assert.ok(text.includes("extension:\n    node id: WORK-0001"), text);
  assert.equal(JSON.stringify(result), before);
});
