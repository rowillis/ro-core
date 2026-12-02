// Process designer: Rodney Willis
// Ports GoalScreen's criteria, constraints, work items, findings, decisions,
// and a stated next action — read-only: Accept, Refuse, and Record-session,
// the three write actions the prototype offered alongside them, are
// deliberately absent.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { goalDetailScreen } from "../client/goal-detail.js";
import { checkpointDigest } from "../../.gdd-controller/lib/render.mjs";
import { resetFormatting, useFakeFormatting, useUnavailableFormatting } from "./formatting-fakes.mjs";

function fullStatus(overrides = {}) {
  return {
    ok: true, goal_id: "GOAL-2026-08-x", title: "Ship the thing", status: "active",
    risk: { level: "medium", triggers: [] }, branch: "goal/goal-2026-08-x",
    passed: false,
    failing: [{ id: "work_terminal", applicable: true, passed: false, errors: ["work in flight"] }],
    checks: [
      { id: "graph_integrity", applicable: true, passed: true, errors: [] },
      { id: "work_terminal", applicable: true, passed: false, errors: ["work in flight"] },
    ],
    criteria: [{ id: "SC-0001", statement: "the thing ships", status: "pending" }],
    constraints: [{ id: "CON-0001", statement: "no new dependency", status: "verified" }],
    work: [{ id: "WORK-0001", title: "Build the thing", status: "In Progress", horizon: "Present" }],
    findings: [{ id: "FIND-0001", summary: "no rehearsal", status: "pending", blocking: true, classification: "risk" }],
    pending_decisions: [{ id: "DEC-0001", question: "Cut over when?", trigger: "destructive_or_irreversible_effect" }],
    next: { goal_id: "GOAL-2026-08-x", action: "finish_work", reason: "work WORK-0001 is in progress", capability: "implement", models: ["sonnet ultracode"], node_ids: ["WORK-0001"], human_authorization_required: false },
    ...overrides,
  };
}

// verifies: B-ebc4596e
test("a refusal renders as itself, not a blank or crashing screen", () => {
  const html = goalDetailScreen({ ok: false, code: "no_such_goal", message: "no goal matches x" });
  assert.match(html, /no_such_goal/);
});

// verifies: B-01c86835
test("the goal's title, status, and branch are shown", () => {
  const html = goalDetailScreen(fullStatus());
  assert.match(html, /Ship the thing/);
  assert.match(html, /active/);
  assert.match(html, /goal\/goal-2026-08-x/);
});

// verifies: B-4b7c0ae2
test("criteria, constraints, work, findings, and decisions each render their real content", () => {
  const html = goalDetailScreen(fullStatus());
  assert.match(html, /SC-0001/);
  assert.match(html, /the thing ships/);
  assert.match(html, /CON-0001/);
  assert.match(html, /no new dependency/);
  assert.match(html, /WORK-0001/);
  assert.match(html, /Build the thing/);
  assert.match(html, /FIND-0001/);
  assert.match(html, /no rehearsal/);
  assert.match(html, /DEC-0001/);
  assert.match(html, /Cut over when\?/);
  assert.match(html, /destructive_or_irreversible_effect/);
});

// verifies: B-d676511e
test("each empty section states its own empty case rather than an empty list", () => {
  const html = goalDetailScreen(fullStatus({ criteria: [], constraints: [], work: [], findings: [], pending_decisions: [] }));
  assert.match(html, /no criteria/i);
  assert.match(html, /no constraints/i);
  assert.match(html, /no work/i);
  assert.match(html, /no findings/i);
  assert.match(html, /no (decision|pending)/i);
});

// verifies: B-ce120bce
test("the next action is stated as a sentence, not merely the raw action name", () => {
  const html = goalDetailScreen(fullStatus());
  assert.match(html, /finish_work/);
  assert.match(html, /work WORK-0001 is in progress/);
});

// verifies: B-9af540cc
test("a next action requiring a person is marked, and one that does not is not", () => {
  const human = goalDetailScreen(fullStatus({ next: { goal_id: "x", action: "accept_or_refuse", reason: "satisfied", human_authorization_required: true } }));
  assert.match(human, /human/i);
  const notHuman = goalDetailScreen(fullStatus());
  assert.doesNotMatch(notHuman.match(/<h2>Next action<\/h2>[^]*?<h2>/)[0], /human/i);
});

// verifies: B-bf743fc8
test("with formatting ready the outcome and every criterion and constraint statement render inline", async () => {
  await useFakeFormatting();
  try {
    const html = goalDetailScreen(fullStatus({ outcome: "Readers see *formatted* text" }));
    assert.match(html, /<p class="lede">\[clean\]<mi>Readers see \*formatted\* text<\/mi><\/p>/);
    assert.match(html, /<span>\[clean\]<mi>the thing ships<\/mi><\/span>/);
    assert.match(html, /<span>\[clean\]<mi>no new dependency<\/mi><\/span>/);
  } finally { resetFormatting(); }
});

// verifies: B-bf743fc8
test("with formatting unavailable the goal screen is today's escaped text plus one note at the top", async () => {
  const data = fullStatus({ outcome: "a <b>bold</b> outcome" });
  const before = goalDetailScreen(data);
  assert.match(before, /a &lt;b&gt;bold&lt;\/b&gt; outcome/);
  await useUnavailableFormatting();
  try {
    assert.equal(goalDetailScreen(data), `<p class="formatting-note">Formatting unavailable — showing plain text.</p>${before}`);
  } finally { resetFormatting(); }
});

// verifies: B-ae66fe4b
test('checkpoint view shows exact timing, decision provenance and escaped full records without truncating choices', () => {
  const changes = checkpointDigest({ id: 'GOAL-fixture', status: 'active' }, { nodes: [] }, [
    { id: 'EVT-narrow', type: 'decision.answered', payload: { choice: 'Narrow the criterion', amended: ['SC-0001'] } },
    { id: 'EVT-file', type: 'decision.answered', payload: { choice: 'File the remainder as defects', amended: ['SC-0002'] } },
    { id: 'EVT-wording', type: 'decision.answered', payload: { choice: 'Change the wording as proposed', wording_changed: { id: 'SC-0003', old: 'old', new: '<script>new</script>' } } },
  ]);
  const changedHtml = goalDetailScreen(fullStatus({ decision_digest: changes }));
  for (const choice of ['Narrow the criterion', 'File the remainder as defects', 'Change the wording as proposed']) assert.ok(changedHtml.includes(choice));
  assert.match(changedHtml, /&lt;script&gt;new&lt;\/script&gt;/);
  assert.doesNotMatch(changedHtml, /<script>/);
  const html = goalDetailScreen(fullStatus({ acceptance_available: true, checkpoint: { interval_ms: 14400000, interval_source: 'default', elapsed_working_ms: 1500, remaining_ms: 14398500, wait_reason: 'checkpoint_waiting' }, decision_digest: { full_record: '<script>record</script>', graph_record: 'graph.json', decisions: Array.from({ length: 25 }, (_, i) => ({ id: `DEC-${i}`, provenance: i ? 'agent' : 'human', question: `Question ${i}`, resolution: { selected: '<img onerror=bad>' } })), criterion_changes: [], ignored_findings: [], unresolved_obligations: [] } }));
  assert.match(html, /14400000ms \(default\)/);
  assert.match(html, /14398500ms/);
  assert.match(html, /checkpoint_waiting/);
  assert.match(html, /DEC-24/);
  assert.match(html, /human: Question 0/);
  assert.match(html, /agent: Question 24/);
  assert.match(html, /&lt;script&gt;record/);
  assert.doesNotMatch(html, /<script>|<img/);
  assert.match(html, /Voluntary named acceptance is available/);
});
