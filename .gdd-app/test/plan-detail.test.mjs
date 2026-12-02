// Process designer: Rodney Willis
// Ports PlanScreen's three-level tabs (Concept, Workflows, Specifications) —
// read-only: Scaffold prototype, Specify, and Close the stream, the write
// actions the prototype offered alongside them, are deliberately absent.
import { fixtureDir } from "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../client/app.js";
import { planDetailScreen } from "../client/plan-detail.js";
import { invoke } from "../lib/commands.mjs";
import { resetFormatting, useFakeFormatting, useUnavailableFormatting } from "./formatting-fakes.mjs";

function fullPlan(overrides = {}) {
  return {
    ok: true, plan: ".gdd/plans/2026-08-token-exchange.md", title: "Token Exchange", status: "Specifying",
    idea: "IDEA-2026-08-x", goal: null, goals: [], disposition: null,
    preserves: ["B-11111111"], retires: ["B-22222222"],
    drafted: ["concept", "workflows"],
    sections: {
      concept: { present: true, drafted: true, body: "Short-lived tokens instead of a shared secret." },
      workflows: { present: true, drafted: true, body: "A caller asks the broker for a token." },
      specifications: { present: true, drafted: false, body: "_Not drafted yet — formulas..._" },
    },
    ...overrides,
  };
}

// verifies: B-ebc4596e
test("a refusal renders as itself, not a blank or crashing screen", () => {
  const html = planDetailScreen({ ok: false, code: "unknown_plan", message: "no such plan matches x" });
  assert.match(html, /unknown_plan/);
});

// verifies: B-3ff8e058
test("the plan's title, status, idea, goals, preserves, and retires are shown", () => {
  const html = planDetailScreen(fullPlan({ goals: ["GOAL-2026-08-x"] }));
  assert.match(html, /Token Exchange/);
  assert.match(html, /Specifying/);
  assert.match(html, /href="#\/idea\/IDEA-2026-08-x"/);
  assert.match(html, /href="#\/goal\/GOAL-2026-08-x"/);
  assert.match(html, /href="#\/behavior\/B-11111111"/);
  assert.match(html, /href="#\/behavior\/B-22222222"/);
});

// verifies: B-72099ac6
test("all three levels are present as tabs", () => {
  const html = planDetailScreen(fullPlan());
  assert.match(html, /data-tab="concept"/);
  assert.match(html, /data-tab="workflows"/);
  assert.match(html, /data-tab="specifications"/);
});

// verifies: B-72099ac6
test("a drafted level renders its actual prose", () => {
  const html = planDetailScreen(fullPlan());
  assert.match(html, /Short-lived tokens instead of a shared secret\./);
  assert.match(html, /A caller asks the broker for a token\./);
});

// verifies: B-d9993958
test("an undrafted Workflows level names why plan specify would refuse it, without offering to run it", () => {
  const html = planDetailScreen(fullPlan({ drafted: ["concept"], sections: { ...fullPlan().sections, workflows: { present: true, drafted: false, body: "_Not drafted yet_" } } }));
  assert.match(html, /plan specify refuses/i);
  assert.doesNotMatch(html, />Specify</);
});

// verifies: B-d9993958
test("an undrafted, non-Workflows level uses the plain hand-edited-document empty state", () => {
  const html = planDetailScreen(fullPlan());
  const specSection = html.match(/data-panel="specifications"[^]*?(?=data-panel|$)/)[0];
  assert.match(specSection, /not drafted yet/i);
  assert.doesNotMatch(specSection, /plan specify refuses/i);
});

// verifies: B-4c3b0594
test("no write control — nothing offering to Scaffold, Specify, or Close the stream — is present anywhere", () => {
  const html = planDetailScreen(fullPlan());
  for (const forbidden of ["Scaffold prototype", "Specify", "Close the stream"]) {
    assert.doesNotMatch(html, new RegExp(`>${forbidden}<`), `a ${forbidden} control leaked onto the read-only detail screen`);
  }
});

// verifies: B-3ff8e058
test("a plan with no preserves or retires says none bound, rather than an empty list", () => {
  const html = planDetailScreen(fullPlan({ preserves: [], retires: [] }));
  assert.match(html, /none bound/i);
});

// verifies: B-bf743fc8
test("with formatting ready each drafted section renders through renderMarkdown in block mode", async () => {
  await useFakeFormatting();
  try {
    const html = planDetailScreen(fullPlan());
    assert.match(html, /\[clean\]<md>Short-lived tokens instead of a shared secret\.<\/md>/);
    assert.match(html, /\[clean\]<md>A caller asks the broker for a token\.<\/md>/);
    assert.doesNotMatch(html, /formatting-note/);
  } finally { resetFormatting(); }
});

// verifies: B-bf743fc8
test("with formatting unavailable the screen is today's escaped paragraphs plus one note at the top, hiding nothing", async () => {
  const plan = fullPlan({ sections: { ...fullPlan().sections, concept: { present: true, drafted: true, body: "One <b>x</b>\n\n```mermaid\nflowchart LR\n\n  A-->B\n```" } } });
  const before = planDetailScreen(plan);
  await useUnavailableFormatting();
  try {
    const html = planDetailScreen(plan);
    assert.equal(html, `<p class="formatting-note">Formatting unavailable — showing plain text.</p>${before}`);
    assert.match(html, /<p>One &lt;b&gt;x&lt;\/b&gt;<\/p><p>```mermaid\nflowchart LR<\/p><p> {2}A--&gt;B\n```<\/p>/);
  } finally { resetFormatting(); }
});

// The real read the app makes for a plan screen, opened straight from its
// link: no earlier list read has cached a behavior statement, and a parked
// idea is not in the in-flight ideas read either, so only the plans answer
// itself can name them.
// verifies: B-df19dd19
test("opened from its link, the plan screen names the idea and each preserved or retired behavior by what the controller recorded", async (t) => {
  const root = fixtureDir("gdd-plan-descriptions-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  symlinkSync(fileURLToPath(new URL("../../.gdd-controller", import.meta.url)), join(root, ".gdd-controller"), process.platform === "win32" ? "junction" : undefined);
  const controller = join(root, ".gdd-controller/gdd.mjs");
  const gdd = (...args) => {
    const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", ...args], { encoding: "utf8" });
    const answer = JSON.parse(result.stdout);
    assert.equal(answer.ok, true, result.stdout + result.stderr);
    return answer;
  };
  gdd("init");
  const idea = gdd("idea", "capture", "--title", "behaviors support outcomes", "--need", "Behaviors should name the outcome they serve").idea_id;
  const plan = gdd("plan", "new", "--name", "outcomes stream", "--idea", idea).plan;
  const kept = gdd("behavior", "capture", "--statement", "A kept rule still holds.", "--applies-to", "src/fixture.ts").behavior_id;
  const retired = gdd("behavior", "capture", "--statement", "A retired rule stops holding.", "--applies-to", "src/fixture.ts").behavior_id;
  gdd("idea", "park", "--idea", idea, "--reason", "parked to prove the title still reads");
  const path = join(root, plan);
  writeFileSync(path, readFileSync(path, "utf8").replace("> Idea:", `> Preserves: ${kept}, B-00000000\n> Retires: ${retired}\n> Idea:`));

  const element = () => ({ innerHTML: "", className: "", addEventListener() {} });
  const main = element();
  const controls = new Map();
  const doc = { defaultView: { location: new URL(`http://local/#/plan/${encodeURIComponent(plan)}`) },
    getElementById(id) { if (!controls.has(id)) controls.set(id, element()); return controls.get(id); },
    querySelector() { return main; } };
  const app = createApp({ doc, loadFormattingImpl: async () => {}, drawDiagramsImpl: async () => {}, fetchImpl: async (url) => {
    const asked = new URL(url, "http://local/");
    const answer = asked.pathname === "/api/plans" ? invoke(root, "plans", ["--plan", asked.searchParams.get("plan")]) : { ok: true };
    return { json: async () => answer };
  } });
  await app.router();

  assert.match(main.innerHTML, /behaviors support outcomes<\/span> \(<code>IDEA-/);
  assert.match(main.innerHTML, new RegExp(`A kept rule still holds\\.</span> \\(<code>${kept}</code>\\)`));
  assert.match(main.innerHTML, new RegExp(`A retired rule stops holding\\.</span> \\(<code>${retired}</code>\\)`));
  // A preserved identifier with no record keeps the identifier and says why.
  assert.match(main.innerHTML, /Description unavailable<\/span> \(<code>B-00000000<\/code>\) <span class="meta">— plans behavior link: no usable description in this response/);
  assert.equal([...main.innerHTML.matchAll(/Description unavailable/g)].length, 1);
});
