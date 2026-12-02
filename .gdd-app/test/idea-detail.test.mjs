// Process designer: Rodney Willis
// The idea detail screen ports IdeaScreen's peeled plans and goals, desired
// outcomes, and six tabs (signals, assumptions, questions, options,
// evaluations, constraints & risks) — read-only, so every write action and
// modal the prototype offered alongside them (Park, Reopen, Discard,
// evaluate, refine, answer-question) is deliberately absent.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { ideaDetailScreen } from "../client/idea-detail.js";
import { resetFormatting, useFakeFormatting, useUnavailableFormatting } from "./formatting-fakes.mjs";

function fullIdea(overrides = {}) {
  return {
    idea_id: "IDEA-2026-08-x", status: "open", passed: true, errors: [],
    title: "An idea", revision: 2, need: "The need, stated plainly",
    beneficiaries: ["operators"], desired_outcomes: ["fewer duplicate reports"],
    signals: [{ id: "SIG-0001", statement: "seen twice", reference: "support tickets", strength: "indicative" }],
    assumptions: [{ id: "ASM-0001", statement: "operators check daily", assessment: "uncertain", evidence_refs: [] }],
    open_questions: [{ id: "Q-0001", question: "who owns triage?", status: "open", answer: null }],
    constraints: ["no new dependency"], risks: ["scope creep"],
    solution_options: [{ id: "OPT-0001", title: "Add a digest", description: "Batch reports daily", benefits: [], costs: [], risks: [], assessment: "unassessed" }],
    evaluations: [{ id: "EVAL-0001", idea_revision: 1, focus: "is this real", dimensions: [
      { name: "value", assessment: "supported", rationale: "three operators asked", references: [] },
    ], recommendation: "continue", summary: "worth pursuing", conducted_at: "2026-08-20T00:00:00Z" }],
    plan_ids: [], goal_ids: [], created_at: "2026-08-01T00:00:00Z", updated_at: "2026-08-20T00:00:00Z",
    ...overrides,
  };
}

// verifies: B-ebc4596e
test("a refusal renders as itself, not a blank or crashing screen", () => {
  const html = ideaDetailScreen({ ok: false, code: "no_such_idea", message: "no idea matches x" });
  assert.match(html, /no_such_idea/);
});

// verifies: B-a8fde27f
test("the idea's title, need, and desired outcomes are shown", () => {
  const html = ideaDetailScreen({ ok: true, ideas: [fullIdea()] });
  assert.match(html, /An idea/);
  assert.match(html, /The need, stated plainly/);
  assert.match(html, /fewer duplicate reports/);
});

// verifies: B-a8fde27f
test("desired outcomes states the empty case rather than an empty list", () => {
  const html = ideaDetailScreen({ ok: true, ideas: [fullIdea({ desired_outcomes: [] })] });
  assert.match(html, /none stated/i);
});

// verifies: B-102732a5
test("peeled plans and goals are shown as links, and an idea with neither says so", () => {
  const withPeels = ideaDetailScreen({ ok: true, ideas: [fullIdea({ plan_ids: ["2026-08-a-plan.md"], goal_ids: ["GOAL-2026-08-x"] })] });
  assert.match(withPeels, /href="#\/plan\/2026-08-a-plan\.md"/);
  assert.match(withPeels, /href="#\/goal\/GOAL-2026-08-x"/);
  const withoutPeels = ideaDetailScreen({ ok: true, ideas: [fullIdea()] });
  assert.match(withoutPeels, /nothing.*peeled|no plans|no goals/i);
});

// verifies: B-635a1443
test("all six tabs are present, each with its own recorded content", () => {
  const html = ideaDetailScreen({ ok: true, ideas: [fullIdea()] });
  assert.match(html, /data-tab="signals"/);
  assert.match(html, /data-tab="assumptions"/);
  assert.match(html, /data-tab="questions"/);
  assert.match(html, /data-tab="options"/);
  assert.match(html, /data-tab="evaluations"/);
  assert.match(html, /data-tab="bounds"/);
  assert.match(html, /seen twice/); // signals
  assert.match(html, /operators check daily/); // assumptions
  assert.match(html, /who owns triage\?/); // questions
  assert.match(html, /Add a digest/); // options
  assert.match(html, /worth pursuing/); // evaluations
  assert.match(html, /no new dependency/); // bounds: constraints
  assert.match(html, /scope creep/); // bounds: risks
});

// verifies: B-200d1033
test("each item's own markup renders as real tags, never double-escaped into visible source text", () => {
  // An earlier version routed each tab's pre-built <code>/<span> fragments
  // through the same escaping helper used for plain-text lists, so every
  // tag and entity rendered as literal escaped text instead of formatting.
  const html = ideaDetailScreen({ ok: true, ideas: [fullIdea()] });
  assert.match(html, /<code>SIG-0001<\/code>/);
  assert.match(html, /<code>ASM-0001<\/code>/);
  assert.match(html, /<code>Q-0001<\/code>/);
  assert.match(html, /<code>OPT-0001<\/code>/);
  assert.doesNotMatch(html, /&lt;code&gt;/, "a tag rendered as escaped source text instead of a real element");
});

// verifies: B-cfcbdd1c
test("each empty tab states its own empty case rather than an empty list", () => {
  const html = ideaDetailScreen({ ok: true, ideas: [fullIdea({
    signals: [], assumptions: [], open_questions: [], solution_options: [], evaluations: [], constraints: [], risks: [],
  })] });
  assert.match(html, /no signals/i);
  assert.match(html, /no assumptions/i);
  assert.match(html, /no questions/i);
  assert.match(html, /no solution options|no options/i);
  assert.match(html, /never pressure-tested|no evaluations/i);
  assert.match(html, /none\./i);
});

// verifies: B-4c3b0594
test("no write control — nothing offering to Park, Reopen, Discard, Evaluate, Refine, or Answer — is present anywhere", () => {
  // The tab bar's own buttons are a client-side view toggle, not a write
  // action, so this checks for the specific forbidden controls by name
  // rather than banning <button> outright.
  const html = ideaDetailScreen({ ok: true, ideas: [fullIdea()] });
  for (const forbidden of ["Park", "Reopen", "Discard", "Evaluate", "Refine", "Answer"]) {
    assert.doesNotMatch(html, new RegExp(`>${forbidden}<`), `a ${forbidden} control leaked onto the read-only detail screen`);
  }
});

// verifies: B-17690080
test("an evaluation conducted at a stale revision says so", () => {
  const html = ideaDetailScreen({ ok: true, ideas: [fullIdea({ revision: 3 })] });
  assert.match(html, /stale/i);
});

// verifies: B-bf743fc8
test("with formatting ready the need and every signal and assumption statement render inline", async () => {
  await useFakeFormatting();
  try {
    const html = ideaDetailScreen({ ok: true, ideas: [fullIdea()] });
    assert.match(html, /<p class="lede">\[clean\]<mi>The need, stated plainly<\/mi><\/p>/);
    assert.match(html, /\[clean\]<mi>seen twice<\/mi>/);
    assert.match(html, /\[clean\]<mi>operators check daily<\/mi>/);
  } finally { resetFormatting(); }
});

// verifies: B-bf743fc8
test("with formatting unavailable the idea screen is today's escaped text plus one note at the top", async () => {
  const data = { ok: true, ideas: [fullIdea({ need: "a <b>need</b>" })] };
  const before = ideaDetailScreen(data);
  assert.match(before, /a &lt;b&gt;need&lt;\/b&gt;/);
  await useUnavailableFormatting();
  try {
    assert.equal(ideaDetailScreen(data), `<p class="formatting-note">Formatting unavailable — showing plain text.</p>${before}`);
  } finally { resetFormatting(); }
});
