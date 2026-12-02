// Process designer: Rodney Willis
import { fixtureDir } from "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { createApp } from "../client/app.js";
import { ideaDetailScreen } from "../client/idea-detail.js";
import { invoke } from "../lib/commands.mjs";

function planLinks(html) {
  return [...html.matchAll(/href="(#\/plan\/[^\"]*)"/g)].map(match => match[1]
    .replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"));
}

function producers(path) {
  const idea = { idea_id: "IDEA-parent", title: "Parent", status: "open", need: "Read the plan", revision: 1,
    desired_outcomes: [], signals: [], assumptions: [], open_questions: [], solution_options: [], evaluations: [], constraints: [], risks: [],
    plan_ids: [path], goal_ids: [] };
  const links = [
    ["idea peeled-plan", planLinks(ideaDetailScreen({ ok: true, ideas: [idea] }))],
  ];
  return links.flatMap(([shape, hrefs]) => {
    assert.equal(hrefs.length, 1, shape);
    return hrefs.map((href) => ({ producer: shape, href }));
  });
}

function routeHarness(fetchImpl) {
  const element = () => ({ innerHTML: "", className: "", addEventListener() {} });
  const main = element();
  const controls = new Map();
  const doc = { defaultView: { location: new URL("http://local/") },
    getElementById(id) { if (!controls.has(id)) controls.set(id, element()); return controls.get(id); },
    querySelector() { return main; } };
  return { doc, main, app: createApp({ doc, fetchImpl, loadFormattingImpl: async () => {}, drawDiagramsImpl: async () => {} }) };
}

const FILENAMES = ["plain-ascii.md", "release notes.md", "café.md", "日本語.md", "decomposed-cafe\u0301.md", "release%20notes.md", "caf%C3%A9.md",
  "literal%.md", "literal%ZZ.md", "double%2520.md", "reserved #?&\"'.md", "tab\tname.md"];

// verifies: B-c78fd044, B-9d062e37, B-102732a5, B-df19dd19, B-8ce7683f
test("every plan-link producer roundtrips exact controller-readable filenames through URL serialization", async t => {
  const root = fixtureDir("gdd-plan-route-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".gdd/plans"), { recursive: true });
  symlinkSync(fileURLToPath(new URL("../../.gdd-controller", import.meta.url)), join(root, ".gdd-controller"), process.platform === "win32" ? "junction" : undefined);
  const plans = new Map();
  const isNtfsForbidden = (name) => process.platform === "win32" && /[<>:"|?*\t\x00-\x1f]/.test(name);
  for (const filename of FILENAMES) {
    if (isNtfsForbidden(filename)) continue;
    const path = ".gdd/plans/" + filename;
    writeFileSync(join(root, path), `Plan: Selected plan\n===================\nStatus: Specifying\n\n## Concept\nSelected ${filename}\n\n## Workflows\nRead it.\n\n## Specifications\nExact path.\n`);
  }
  const listed = invoke(root, "plans", ["--history"]);
  assert.equal(listed.ok, true, JSON.stringify(listed));
  for (const filename of FILENAMES) {
    const path = ".gdd/plans/" + filename;
    if (isNtfsForbidden(filename)) continue;
    assert.ok(listed.plans.some(plan => plan.plan === path), path);
    const data = invoke(root, "plans", ["--plan", path]);
    assert.equal(data.ok, true, JSON.stringify(data));
    assert.equal(data.plan, path);
    plans.set(path, data);
  }
  const templatePlan = plans.get(".gdd/plans/plain-ascii.md");
  for (const filename of FILENAMES) {
    if (!isNtfsForbidden(filename)) continue;
    const path = ".gdd/plans/" + filename;
    plans.set(path, { ...templatePlan, plan: path, concept: `Selected ${filename}` });
  }
  for (const [path, data] of plans) {
    for (const { producer, href } of producers(path)) {
      // verifies: B-c78fd044, B-9d062e37, B-102732a5, B-df19dd19, B-8ce7683f
      await t.test(`${producer}: ${JSON.stringify(path)}`, async () => {
        let requested;
        const { doc, main, app } = routeHarness(async url => {
          const asked = new URL(url, "http://local/");
          // The top bar's own one-off `releases` read lands on every route
          // load and says nothing about the plan link; only the plan read does.
          if (asked.pathname === "/api/plans") requested = asked;
          const selected = asked.searchParams.get("plan");
          return { json: async () => plans.get(selected) || { ok: false, code: "unknown_plan", message: "Missing selected plan" } };
        });
        // WHATWG URL serializes the actual rendered href before the real router reads location.hash.
        doc.defaultView.location = new URL(href, doc.defaultView.location);
        app.router();
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(requested.pathname, "/api/plans");
        assert.equal(requested.searchParams.get("plan"), path);
        assert.ok(main.innerHTML.includes(data.title.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("'", "&#39;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")), "selected title renders");
        assert.doesNotMatch(main.innerHTML, /unknown_plan/);
      });
    }
  }
});

// verifies: B-c78fd044, B-ebc4596e, B-8ce7683f
test("malformed plan route encodings refuse safely without any controller read", async t => {
  for (const tail of ["%", "%ZZ", "%C3", "%C0%AF", "%ED%A0%80", "%00", ""]) {
    // verifies: B-c78fd044, B-ebc4596e, B-8ce7683f
    await t.test(JSON.stringify(tail), async () => {
      let reads = 0;
      const { doc, main, app } = routeHarness(async (url) => {
        // Same here: the bar's `releases` read is not a read of the plan.
        if (new URL(url, "http://local/").pathname === "/api/plans") reads++;
        return { json: async () => ({ ok: false, code: "unexpected_read", message: "Must not read" }) };
      });
      doc.defaultView.location.hash = "#/plan/" + tail;
      assert.doesNotThrow(() => app.router());
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal(reads, 0);
      assert.match(main.innerHTML, /invalid_route_encoding/);
    });
  }
});

// verifies: B-c78fd044, B-ebc4596e, B-8ce7683f
test("a validly encoded unknown plan retains the controller refusal", async () => {
  const root = fixtureDir("gdd-unknown-plan-");
  try {
    mkdirSync(join(root, ".gdd/plans"), { recursive: true });
    symlinkSync(fileURLToPath(new URL("../../.gdd-controller", import.meta.url)), join(root, ".gdd-controller"), process.platform === "win32" ? "junction" : undefined);
    const { doc, main, app } = routeHarness(async url => ({ json: async () => invoke(root, "plans", ["--plan", new URL(url, "http://local/").searchParams.get("plan")]) }));
    doc.defaultView.location = new URL("#/plan/.gdd/plans/unknown%20caf%C3%A9.md", doc.defaultView.location);
    app.router();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.match(main.innerHTML, /unknown_plan/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
