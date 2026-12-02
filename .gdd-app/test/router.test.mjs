// Process designer: Rodney Willis
// The router is async — every navigation fetches from the controller — so a
// slower earlier fetch resolving after a faster later one is a real
// possibility, not a hypothetical. An adversarial review of an earlier
// version found exactly that: `lastRoute` was assigned before the fetch and
// `lastData` after, so switching from Peel to Goals while the peel fetch was
// still in flight could leave the Goals screen showing peel data, or nothing
// at all, until the next navigation.
//
// A minimal fake DOM — just enough of `getElementById`/`querySelector`/
// `innerHTML`/`addEventListener` — rather than a jsdom dependency, which this
// app may not add (S1: no dependency outside the distribution). `innerHTML`
// assignment replaces content, matching real DOM semantics; an earlier draft
// of this harness appended instead, which made the race invisible to the
// assertion regardless of whether the fix was present.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createApp, DETAIL_ROUTES } from "../client/app.js";

function fakeElement() {
  const listeners = {};
  let html = "";
  return {
    get innerHTML() { return html; },
    set innerHTML(value) { html = value; },
    addEventListener(type, handler) { listeners[type] = handler; },
    dispatch(type, event) { if (listeners[type]) listeners[type](event); },
    className: "",
  };
}

function fakeDoc() {
  const root = fakeElement();
  let main = fakeElement();
  const controls = {};
  return {
    root,
    mainHtml: () => main.innerHTML,
    getElementById(id) {
      if (id === "root") return root;
      controls[id] ||= fakeElement();
      return controls[id];
    },
    querySelector(selector) {
      assert.equal(selector, "main");
      return main;
    },
    set rootReset(_) { main = fakeElement(); }, // unused hook, kept explicit for clarity
  };
}

/** A fetch stub where each command's response resolves after `delays[command]`
 *  ms, so the test can force out-of-order resolution deterministically. */
function fakeFetch(delays, responses) {
  return async (url) => {
    const command = decodeURIComponent(new URL(url, "http://x").pathname.replace("/api/", ""));
    await new Promise((resolve) => setTimeout(resolve, delays[command] ?? 0));
    return { json: async () => responses[command] ?? { ok: true, groups: [], behaviors: [], findings: [], goals: [], ideas: [], plans: [], releases: [] } };
  };
}

/** A detail route as the real router builds one, for the two commands whose
 *  screens name their own record: the five list screens are gone, so a race
 *  between two navigations is staged on these. */
function detailRoute(path, paramValue) {
  const detail = DETAIL_ROUTES[path];
  return { path, command: detail.command, render: detail.render, scoped: false, paramName: detail.paramName, paramValue };
}

const SLOW_IDEA = { ok: true, ideas: [{ idea_id: "IDEA-slow", title: "Slow", status: "open", need: "n", desired_outcomes: [], signals: [], assumptions: [], open_questions: [], solution_options: [], evaluations: [], constraints: [], risks: [], plan_ids: [], goal_ids: [], revision: 1 }] };
const FAST_BEHAVIOR = { ok: true, groups: [{ area_id: "A-1", name: "Area", children: [{ outcome_id: "O-1", name: "O-1 — It works", behaviors: [{ id: "B-fast", statement: "Fast", status: "active" }] }] }] };

// verifies: B-1a29c758
test("a slower earlier navigation does not overwrite a faster later one", async () => {
  const doc = fakeDoc();
  const fetchImpl = fakeFetch(
    { ideas: 30, behaviors: 0 },
    {
      // Non-empty so the slow screen would render its real record if it were
      // ever wrongly committed — an empty read renders a refusal string that
      // would make this assertion trivially pass regardless of whether the
      // race is actually fixed.
      ideas: SLOW_IDEA,
      behaviors: FAST_BEHAVIOR,
    },
  );
  const app = createApp({ doc, fetchImpl });

  const first = app.loadRoute(detailRoute("idea", "IDEA-slow"));
  const second = app.loadRoute(detailRoute("behavior", "B-fast"));
  await Promise.all([first, second]);

  const finalHtml = doc.mainHtml();
  assert.match(finalHtml, /B-fast/, "the fast navigation's data never rendered");
  assert.doesNotMatch(finalHtml, /IDEA-slow/, "the slow idea navigation overwrote the fast behavior navigation after it resolved");
});

// verifies: B-1a29c758
test("each navigation still renders when run one at a time", async () => {
  const doc = fakeDoc();
  const fetchImpl = fakeFetch({ ideas: 30 }, { ideas: SLOW_IDEA, behaviors: FAST_BEHAVIOR });
  const app = createApp({ doc, fetchImpl });
  await app.loadRoute(detailRoute("idea", "IDEA-slow"));
  assert.match(doc.mainHtml(), /IDEA-slow/);
  await app.loadRoute(detailRoute("behavior", "B-fast"));
  assert.match(doc.mainHtml(), /B-fast/);
});

// --- Detail routes: reached with an id, never listed in top nav ---------

// verifies: B-c78fd044
test("a detail route's id reaches the controller read as its own query parameter", async () => {
  const doc = fakeDoc();
  // The first request is the route's own read. The top bar fills the release
  // filter from a second read after the screen is on the page, so recording
  // the last URL instead of the first would assert against that one.
  let requestedUrl = null;
  const fetchImpl = async (url) => {
    requestedUrl ??= url;
    return { json: async () => ({ ok: true, ideas: [{ idea_id: "IDEA-2026-08-x", title: "X", status: "open", need: "n", desired_outcomes: [], signals: [], assumptions: [], open_questions: [], solution_options: [], evaluations: [], constraints: [], risks: [], plan_ids: [], goal_ids: [], revision: 1 }] }) };
  };
  const app = createApp({ doc, fetchImpl });
  const detail = DETAIL_ROUTES.idea;
  await app.loadRoute({ path: "idea", command: detail.command, render: detail.render, scoped: false, paramName: detail.paramName, paramValue: "IDEA-2026-08-x" });
  const parsed = new URL(requestedUrl, "http://x");
  assert.equal(parsed.pathname, "/api/ideas");
  assert.equal(parsed.searchParams.get("idea"), "IDEA-2026-08-x");
  assert.match(doc.mainHtml(), />X</);
});

// verifies: B-3fe35cfe
test("the behaviors catalog asks for --full, and a single behavior does not", async () => {
  // The controller returns `groups` only with --full; the screen renders
  // `groups`. Without the flag the catalog was blank over 287 records. The
  // catalog read lives on the Defects screen now, as its companion read: the
  // standalone Behaviors list screen is gone.
  const urls = [];
  const fetchImpl = async (url) => { urls.push(new URL(url, "http://x")); return { json: async () => ({ ok: true, groups: [], behaviors: [], findings: [] }) }; };
  const app = createApp({ doc: fakeDoc(), fetchImpl });
  await app.loadRoute(app.routes.find((route) => route.path === "defects"));
  // Only the behaviors reads say anything about --full; the bugs read and the
  // top bar's own `releases` read also land on this load.
  const catalogReads = urls.filter((asked) => asked.pathname === "/api/behaviors");
  assert.equal(catalogReads.length, 1);
  assert.equal(catalogReads[0].searchParams.has("full"), true, "the catalog read omits --full");

  const detail = DETAIL_ROUTES.behavior;
  await app.loadRoute({ path: "behavior", command: detail.command, render: detail.render, scoped: false, paramName: detail.paramName, paramValue: "B-x" });
  const single = urls.filter((asked) => asked.pathname === "/api/behaviors").at(-1);
  assert.equal(single.searchParams.get("behavior"), "B-x");
  assert.equal(single.searchParams.has("full"), false, "a one-behavior read was widened to the whole catalog");
});

// verifies: B-67003c84
test("the goal screen's status read asks for --full, because the rows it draws moved behind it", async () => {
  // `status` answers counts by default; criteria, constraints, work, findings
  // and pending decisions are returned only with --full. The goal screen draws
  // those rows, so without the flag every tab on it is empty.
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(new URL(url, "http://x"));
    return { json: async () => ({
      ok: true, goal_id: "GOAL-2026-11-x", title: "X", status: "active",
      risk: { level: "medium", triggers: [] }, criteria: [], constraints: [],
      work: [], findings: [], pending_decisions: [], failing: [],
    }) };
  };
  const app = createApp({ doc: fakeDoc(), fetchImpl });
  const detail = DETAIL_ROUTES.goal;
  await app.loadRoute({ path: "goal", command: detail.command, render: detail.render, scoped: false,
    paramName: detail.paramName, paramValue: "GOAL-2026-11-x" });
  const read = urls.find((asked) => asked.pathname === "/api/status");
  assert.ok(read, `no status read among ${urls.map((asked) => asked.pathname).join(", ")}`);
  assert.equal(read.searchParams.get("goal"), "GOAL-2026-11-x");
  assert.equal(read.searchParams.has("full"), true, "the goal screen's read omits --full");
});

// verifies: B-b1e43888
test("a detail route is not among the top-nav routes", () => {
  const doc = fakeDoc();
  const app = createApp({ doc, fetchImpl: async () => ({ json: async () => ({}) }) });
  assert.ok(!app.routes.some((route) => route.path === "idea"), "the idea detail route leaked into top nav");
  assert.ok(!app.routes.some((route) => route.path === "behavior"), "the behavior detail route leaked into top nav");
  assert.ok(!app.routes.some((route) => route.path === "goal"), "the goal detail route leaked into top nav");
  assert.ok(!app.routes.some((route) => route.path === "plan"), "the plan detail route leaked into top nav");
});

// verifies: B-c78fd044
test("a plan id, which is itself a path carrying slashes, reaches the controller read whole, not truncated at the first slash", async () => {
  const doc = fakeDoc();
  doc.defaultView = { location: { hash: "#/plan/.gdd/plans/2026-08-token-exchange.md" } };
  let requestedUrl = null;
  const fetchImpl = async (url) => {
    requestedUrl ??= url;
    return { json: async () => ({ ok: true, plan: ".gdd/plans/2026-08-token-exchange.md", title: "X", status: "Planning", preserves: [], retires: [], sections: { concept: { drafted: false, body: "" }, workflows: { drafted: false, body: "" }, specifications: { drafted: false, body: "" } } }) };
  };
  const app = createApp({ doc, fetchImpl });
  app.router();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const parsed = new URL(requestedUrl, "http://x");
  assert.equal(parsed.searchParams.get("plan"), ".gdd/plans/2026-08-token-exchange.md");
});
