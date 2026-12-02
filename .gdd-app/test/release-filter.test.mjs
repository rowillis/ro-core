// Process designer: Rodney Willis
// Reconciling a stale remembered release filter against `releaseOptions`:
// when localStorage holds a release the filter no longer offers (deployed,
// cancelled, finished, vanished, or when the releases read refuses), both the
// top-bar selector and the Pipeline/Cost filter state fall back to All work
// with no stale dimming and clear the stale storage key.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../client/app.js";
import { KEYS, STORAGE_PREFIX } from "../client/store.js";
import { fakeStorage } from "./dom-fake.mjs";

const RELEASE_KEY = `${STORAGE_PREFIX}${KEYS.release}`;
const COST_PERIOD_KEY = `${STORAGE_PREFIX}${KEYS.costPeriod}`;

const IDEAS = [
  { id: "IDEA-a", title: "Thread A", lifecycle: "open", plan_ids: [], goal_ids: ["GOAL-a"] },
  { id: "IDEA-b", title: "Thread B", lifecycle: "open", plan_ids: [], goal_ids: ["GOAL-b"] },
];

const GOALS = [
  { id: "GOAL-a", title: "Goal in active release", status: "active", release: "REL-active", origin: { idea_id: "IDEA-a" } },
  { id: "GOAL-b", title: "Goal outside release", status: "active", origin: { idea_id: "IDEA-b" } },
];

const RELEASES_OK = {
  ok: true,
  releases: [
    { id: "REL-active", title: "Active Release", status: "planned", members: 1, rollup: { accepted: 0, active: 1 } },
    { id: "REL-deployed", title: "Deployed Release", status: "deployed", members: 1, rollup: { accepted: 0, active: 1 } },
    { id: "REL-cancelled", title: "Cancelled Release", status: "cancelled", members: 1, rollup: { accepted: 0, active: 1 } },
    { id: "REL-finished", title: "Finished Release", status: "ready", members: 2, rollup: { accepted: 2 } },
  ],
};

const COST_OK = {
  ok: true,
  command: "cost",
  scope: "all goals",
  now: "2026-11-22T12:00:00Z",
  usage_recorded: 1,
  rows: [],
  unreadable_prices: [],
};

function fakeElement() {
  const listeners = new Map();
  return {
    innerHTML: "",
    className: "",
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(handler);
    },
    dispatch(type, event = {}) {
      for (const handler of listeners.get(type) || []) handler(event);
    },
  };
}

function fakeDoc() {
  const root = fakeElement();
  const main = fakeElement();
  const controls = new Map();
  let rootHtml = "";
  Object.defineProperty(root, "innerHTML", {
    get() { return rootHtml; },
    set(value) {
      rootHtml = value;
      const headerMatch = /<div id="header">([\s\S]*?)<\/div>/.exec(value);
      if (headerMatch) {
        const headerEl = controls.get("header") || fakeElement();
        controls.set("header", headerEl);
        headerEl.innerHTML = headerMatch[1];
      }
      const mainMatch = /<main([^>]*)>([\s\S]*?)<\/main>/.exec(value);
      if (mainMatch) {
        const classMatch = /class="([^"]*)"/.exec(mainMatch[1]);
        main.className = classMatch ? classMatch[1] : "";
        main.innerHTML = mainMatch[2];
      }
    },
  });
  return {
    root,
    main,
    header: () => controls.get("header")?.innerHTML || root.innerHTML,
    mainHtml: () => main.innerHTML,
    getElementById(id) {
      if (id === "root") return root;
      if (!controls.has(id)) controls.set(id, fakeElement());
      return controls.get(id);
    },
    querySelector(selector) {
      assert.equal(selector, "main");
      return main;
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

async function withStorage(seed, fn) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const store = fakeStorage({ seed });
  Object.defineProperty(globalThis, "localStorage", { value: store, configurable: true, writable: true });
  try {
    return await fn(store);
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  }
}

function makeFetch(overrides = {}) {
  const requested = [];
  const fetchImpl = async (url) => {
    requested.push(url);
    const parsed = new URL(url, "http://local/");
    const command = decodeURIComponent(parsed.pathname.replace(/^\/api\//, ""));
    if (Object.hasOwn(overrides, command)) {
      const value = overrides[command];
      if (typeof value === "function") return value(parsed);
      return { json: async () => value };
    }
    if (command === "goals") return { json: async () => ({ ok: true, goals: GOALS }) };
    if (command === "ideas") return { json: async () => ({ ok: true, ideas: IDEAS }) };
    if (command === "plans") return { json: async () => ({ ok: true, plans: [] }) };
    if (command === "releases") return { json: async () => RELEASES_OK };
    if (command === "cost") return { json: async () => COST_OK };
    if (command === "bugs") return { json: async () => ({ ok: true, defects: [] }) };
    if (command === "behaviors") return { json: async () => ({ ok: true, groups: [] }) };
    return { json: async () => ({ ok: true }) };
  };
  return { fetchImpl, requested };
}

async function flushAsync() {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

// verifies: B-3bec4bbf
test("stale remembered release IDs (deployed, cancelled, finished, vanished, unrecognized) clear on Pipeline load with no dimming", async (t) => {
  for (const staleId of ["REL-deployed", "REL-cancelled", "REL-finished", "REL-vanished", "   "]) {
    // verifies: B-3bec4bbf
    await t.test(`stale release ${JSON.stringify(staleId)}`, async () => {
      await withStorage({ [RELEASE_KEY]: staleId }, async (store) => {
        const doc = fakeDoc();
        const { fetchImpl } = makeFetch();
        const app = createApp({ doc, fetchImpl });

        await app.loadRoute(app.routes.find((r) => r.path === "pipeline"));
        await flushAsync();

        assert.match(doc.header(), /<option value="" selected>All work<\/option>/);
        assert.doesNotMatch(doc.mainHtml(), /class="thread dimmed"/, "threads must not be dimmed for a stale release");
        assert.doesNotMatch(doc.mainHtml(), /Not in this release/, "threads must not show 'Not in this release'");
        assert.doesNotMatch(doc.mainHtml(), /was not in the releases read/, "no stale release card should render");
        assert.equal(store.getItem(RELEASE_KEY), null, "stale release key must be removed from localStorage");
      });
    });
  }
});

// verifies: B-3bec4bbf
test("a refused or failed releases read resets a remembered release on Pipeline with no dimming", async (t) => {
  const failureCases = [
    ["controller refusal", { ok: false, code: "releases_refused", message: "cannot read releases" }],
    ["network rejection", async () => { throw new Error("socket closed"); }],
  ];
  for (const [label, releasesHandler] of failureCases) {
    // verifies: B-3bec4bbf
    await t.test(label, async () => {
      await withStorage({ [RELEASE_KEY]: "REL-active" }, async (store) => {
        const doc = fakeDoc();
        const { fetchImpl } = makeFetch({ releases: releasesHandler });
        const app = createApp({ doc, fetchImpl });

        await app.loadRoute(app.routes.find((r) => r.path === "pipeline"));
        await flushAsync();

        assert.match(doc.header(), /<option value="" selected>All work<\/option>/);
        assert.doesNotMatch(doc.mainHtml(), /class="thread dimmed"/, "threads must not be dimmed when releases read refuses");
        assert.doesNotMatch(doc.mainHtml(), /Not in this release/, "no 'Not in this release' marker when releases read refuses");
        assert.equal(store.getItem(RELEASE_KEY), null, "remembered release key must be cleared when releases read refuses");
      });
    });
  }
});

// verifies: B-3bec4bbf
test("an offered remembered release is preserved and continues to scope Pipeline", async () => {
  await withStorage({ [RELEASE_KEY]: "REL-active" }, async (store) => {
    const doc = fakeDoc();
    const { fetchImpl } = makeFetch();
    const app = createApp({ doc, fetchImpl });

    await app.loadRoute(app.routes.find((r) => r.path === "pipeline"));
    await flushAsync();

    assert.match(doc.header(), /<option value="REL-active" selected>/);
    assert.match(doc.mainHtml(), /class="thread dimmed"/);
    assert.match(doc.mainHtml(), /Not in this release/);
    assert.match(doc.mainHtml(), /Active Release/);
    assert.equal(store.getItem(RELEASE_KEY), "REL-active");
  });
});

// verifies: B-3bec4bbf
test("landing on Cost with a stale remembered release reconciles once fillReleases resolves", async () => {
  await withStorage({ [RELEASE_KEY]: "REL-deployed", [COST_PERIOD_KEY]: "release" }, async (store) => {
    const doc = fakeDoc();
    const { fetchImpl, requested } = makeFetch();
    const app = createApp({ doc, fetchImpl });

    await app.loadRoute(app.routes.find((r) => r.path === "cost"));
    await flushAsync();

    assert.equal(store.getItem(RELEASE_KEY), null, "stale release key cleared after fillReleases");
    assert.equal(store.getItem(COST_PERIOD_KEY), "month", "cost period falls back to month when stale release is cleared");
    assert.match(doc.header(), /<option value="" selected>All work<\/option>/);
    assert.match(doc.mainHtml(), /data-cost-period="release" disabled>Release<\/button>/);
    assert.match(doc.mainHtml(), /class="period-seg on" data-cost-period="month"/);
    assert.ok(requested.some((url) => url === "/api/cost?all="), `expected fallback cost?all= read, saw: ${requested.join(", ")}`);
  });
});

// verifies: B-3bec4bbf
test("landing on another screen reconciles a stale release before navigating to Pipeline", async () => {
  await withStorage({ [RELEASE_KEY]: "REL-deployed" }, async (store) => {
    const doc = fakeDoc();
    const { fetchImpl } = makeFetch();
    const app = createApp({ doc, fetchImpl });

    await app.loadRoute(app.routes.find((r) => r.path === "defects"));
    await flushAsync();

    assert.equal(store.getItem(RELEASE_KEY), null);
    assert.match(doc.header(), /<option value="" selected>All work<\/option>/);

    await app.loadRoute(app.routes.find((r) => r.path === "pipeline"));
    await flushAsync();

    assert.doesNotMatch(doc.mainHtml(), /class="thread dimmed"/);
    assert.doesNotMatch(doc.mainHtml(), /Not in this release/);
  });
});

// verifies: B-1a29c758, B-3bec4bbf
test("fillReleases resolving while leaving Cost never hijacks or overwrites the newer navigation", async (t) => {
  for (const period of ["release", "month"]) {
    // verifies: B-1a29c758, B-3bec4bbf
    await t.test(`leaving Cost with cost-period=${period}`, async () => {
      await withStorage({ [RELEASE_KEY]: "REL-deployed", [COST_PERIOD_KEY]: period }, async (store) => {
        const doc = fakeDoc();
        const releasesGate = deferred();
        const bugsGate = deferred();
        const { fetchImpl, requested } = makeFetch({
          releases: () => releasesGate.promise,
          bugs: () => bugsGate.promise,
        });
        const app = createApp({ doc, fetchImpl });

        await app.loadRoute(app.routes.find((r) => r.path === "cost"));
        const navDefects = app.loadRoute(app.routes.find((r) => r.path === "defects"));

        releasesGate.resolve({ json: async () => RELEASES_OK });
        await flushAsync();

        assert.equal(doc.mainHtml(), "Reading…", "fillReleases must not overwrite the newer navigation's loading screen");
        assert.match(doc.header(), /href="#\/defects" class="nav current" aria-current="page"/, "fillReleases must not overwrite the newer route's header");
        assert.equal(store.getItem(RELEASE_KEY), null, "stale release key is still cleared");
        assert.equal(store.getItem(COST_PERIOD_KEY), "month", "cost period falls back to month");
        assert.equal(requested.filter((url) => url.startsWith("/api/cost")).length, 1, "fillReleases must not re-fetch Cost after leaving it");

        bugsGate.resolve({ json: async () => ({ ok: true, defects: [] }) });
        await navDefects;
        await flushAsync();

        assert.match(doc.mainHtml(), /<h1>Defects<\/h1>/, "the newer Defects navigation must render");
        assert.match(doc.header(), /<option value="" selected>All work<\/option>/);
        assert.equal(requested.filter((url) => url.startsWith("/api/cost")).length, 1);
      });
    });
  }
});

// verifies: B-1a29c758, B-3bec4bbf
test("navigating into Cost while fillReleases is in flight reloads Cost with all goals once a stale release clears", async (t) => {
  // verifies: B-1a29c758, B-3bec4bbf
  await t.test("fillReleases resolves before the stale Cost read", async () => {
    await withStorage({ [RELEASE_KEY]: "REL-vanished", [COST_PERIOD_KEY]: "release" }, async (store) => {
      const doc = fakeDoc();
      const releasesGate = deferred();
      const staleCostGate = deferred();
      const { fetchImpl, requested } = makeFetch({
        releases: () => releasesGate.promise,
        cost: (parsed) => {
          if (parsed.searchParams.get("release") === "REL-vanished") return staleCostGate.promise;
          return { json: async () => COST_OK };
        },
      });
      const app = createApp({ doc, fetchImpl });

      await app.loadRoute(app.routes.find((r) => r.path === "defects"));
      const navCost = app.loadRoute(app.routes.find((r) => r.path === "cost"));

      releasesGate.resolve({ json: async () => ({ ok: true, releases: [] }) });
      await flushAsync();

      assert.equal(doc.mainHtml(), "Reading…", "fillReleases must not paint the prior route over Cost's loading screen");
      assert.equal(store.getItem(RELEASE_KEY), null);
      assert.equal(store.getItem(COST_PERIOD_KEY), "month");

      staleCostGate.resolve({ json: async () => ({ ok: false, code: "no_such_release", message: "unknown release REL-vanished" }) });
      await navCost;
      await flushAsync();

      assert.match(doc.mainHtml(), /<h1>Cost<\/h1>/);
      assert.doesNotMatch(doc.mainHtml(), /no_such_release/, "Cost must reload with all goals instead of rendering a stale refusal");
      assert.match(doc.mainHtml(), /data-cost-period="release" disabled>Release<\/button>/);
      assert.match(doc.mainHtml(), /class="period-seg on" data-cost-period="month"/);
      assert.match(doc.header(), /<option value="" selected>All work<\/option>/);
      assert.ok(requested.includes("/api/cost?all="), `expected fallback /api/cost?all=, saw: ${requested.join(", ")}`);
    });
  });

  // verifies: B-1a29c758, B-3bec4bbf
  await t.test("the stale Cost read resolves before fillReleases", async () => {
    await withStorage({ [RELEASE_KEY]: "REL-vanished", [COST_PERIOD_KEY]: "release" }, async (store) => {
      const doc = fakeDoc();
      const releasesGate = deferred();
      const { fetchImpl, requested } = makeFetch({
        releases: () => releasesGate.promise,
        cost: (parsed) => {
          if (parsed.searchParams.get("release") === "REL-vanished") {
            return { json: async () => ({ ok: false, code: "no_such_release", message: "unknown release REL-vanished" }) };
          }
          return { json: async () => COST_OK };
        },
      });
      const app = createApp({ doc, fetchImpl });

      await app.loadRoute(app.routes.find((r) => r.path === "defects"));
      await app.loadRoute(app.routes.find((r) => r.path === "cost"));

      releasesGate.resolve({ json: async () => ({ ok: true, releases: [] }) });
      await flushAsync();

      assert.match(doc.mainHtml(), /<h1>Cost<\/h1>/);
      assert.doesNotMatch(doc.mainHtml(), /no_such_release/);
      assert.match(doc.header(), /<option value="" selected>All work<\/option>/);
      assert.equal(store.getItem(RELEASE_KEY), null);
      assert.equal(store.getItem(COST_PERIOD_KEY), "month");
      assert.ok(requested.includes("/api/cost?all="), `expected fallback /api/cost?all=, saw: ${requested.join(", ")}`);
    });
  });
});

// verifies: B-1a29c758, B-3bec4bbf
test("navigating from Defects to Pipeline while fillReleases is in flight keeps Pipeline authoritative", async (t) => {
  // verifies: B-1a29c758, B-3bec4bbf
  await t.test("fillReleases resolves before Pipeline finishes", async () => {
    await withStorage({ [RELEASE_KEY]: "REL-deployed" }, async (store) => {
      const doc = fakeDoc();
      const releasesGate = deferred();
      const goalsGate = deferred();
      let releasesCalls = 0;
      const { fetchImpl } = makeFetch({
        releases: () => {
          releasesCalls += 1;
          return releasesCalls === 1 ? releasesGate.promise : { json: async () => RELEASES_OK };
        },
        goals: () => goalsGate.promise,
      });
      const app = createApp({ doc, fetchImpl });

      await app.loadRoute(app.routes.find((r) => r.path === "defects"));
      const navPipeline = app.loadRoute(app.routes.find((r) => r.path === "pipeline"));

      releasesGate.resolve({ json: async () => RELEASES_OK });
      await flushAsync();

      assert.equal(doc.mainHtml(), "Reading…", "fillReleases must not overwrite Pipeline's loading screen");
      assert.match(doc.header(), /href="#\/pipeline" class="nav current" aria-current="page"/);

      goalsGate.resolve({ json: async () => ({ ok: true, goals: GOALS }) });
      await navPipeline;
      await flushAsync();

      assert.match(doc.mainHtml(), /<h1>Pipeline<\/h1>/);
      assert.doesNotMatch(doc.mainHtml(), /class="thread dimmed"/);
      assert.equal(store.getItem(RELEASE_KEY), null);
    });
  });

  // verifies: B-1a29c758, B-3bec4bbf
  await t.test("Pipeline resolves with fresh releases before an older fillReleases finishes", async () => {
    await withStorage({ [RELEASE_KEY]: "REL-active" }, async (store) => {
      const doc = fakeDoc();
      const releasesGate = deferred();
      let releasesCalls = 0;
      const { fetchImpl } = makeFetch({
        releases: () => {
          releasesCalls += 1;
          return releasesCalls === 1 ? releasesGate.promise : { json: async () => RELEASES_OK };
        },
      });
      const app = createApp({ doc, fetchImpl });

      await app.loadRoute(app.routes.find((r) => r.path === "defects"));
      await app.loadRoute(app.routes.find((r) => r.path === "pipeline"));

      const headerEl = doc.getElementById("header");
      let headerWrites = 0;
      let headerValue = headerEl.innerHTML;
      Object.defineProperty(headerEl, "innerHTML", {
        get() { return headerValue; },
        set(v) { headerWrites += 1; headerValue = v; },
      });

      releasesGate.resolve({ json: async () => ({ ok: false, code: "releases_refused", message: "stale failure" }) });
      await flushAsync();

      assert.equal(headerWrites, 0, "superseded fillReleases must not repaint header after Pipeline already updated releases");
      assert.equal(store.getItem(RELEASE_KEY), "REL-active", "offered release from Pipeline must remain preserved");
      assert.match(doc.header(), /<option value="REL-active" selected>/);
    });
  });
});

// verifies: B-1a29c758
test("post-paint Cost role and Outcomes defect reads never overwrite an in-flight navigation", async (t) => {
  // verifies: B-1a29c758
  await t.test("fillCostRoles stops and does not overwrite Defects loading screen", async () => {
    const doc = fakeDoc();
    const roleGateA = deferred();
    const bugsGate = deferred();
    const costRows = [
      {
        goal_id: "GOAL-a",
        status: "satisfied",
        oversight_timing: { voluntary_acceptance_span: { from: "2026-11-21T12:00:00Z" } },
        tokens: { input: 100 },
        dollars: { amounts: { USD: 5 }, priced_lines: 1, unpriced_lines: 0 },
      },
      {
        goal_id: "GOAL-b",
        status: "satisfied",
        oversight_timing: { voluntary_acceptance_span: { from: "2026-11-21T12:00:00Z" } },
        tokens: { input: 50 },
        dollars: { amounts: { USD: 2 }, priced_lines: 1, unpriced_lines: 0 },
      },
    ];
    const { fetchImpl, requested } = makeFetch({
      cost: (parsed) => {
        if (parsed.searchParams.get("goal") === "GOAL-a") return roleGateA.promise;
        if (parsed.searchParams.get("goal")) return { json: async () => ({ ok: true, worker_tokens: { roles: [] } }) };
        return { json: async () => ({ ...COST_OK, rows: costRows }) };
      },
      bugs: () => bugsGate.promise,
    });
    const app = createApp({ doc, fetchImpl });

    await app.loadRoute(app.routes.find((r) => r.path === "cost"));
    const navDefects = app.loadRoute(app.routes.find((r) => r.path === "defects"));

    roleGateA.resolve({ json: async () => ({ ok: true, worker_tokens: { roles: [{ role: "coder", tokens: { input: 100 } }] } }) });
    await flushAsync();

    assert.equal(doc.mainHtml(), "Reading…", "fillCostRoles must not overwrite Defects's loading screen");
    assert.ok(!requested.some((url) => url.includes("goal=GOAL-b")), "fillCostRoles must stop fetching remaining goals after leaving Cost");

    bugsGate.resolve({ json: async () => ({ ok: true, defects: [] }) });
    await navDefects;
    await flushAsync();

    assert.match(doc.mainHtml(), /<h1>Defects<\/h1>/);
  });

  // verifies: B-1a29c758
  await t.test("fillOutcomeDefects does not overwrite Audit loading screen", async () => {
    const doc = fakeDoc();
    const bugsGate = deferred();
    const auditGate = deferred();
    const { fetchImpl } = makeFetch({
      outcomes: { ok: true, command: "outcomes", count: 1, areas: [{ area_id: "AREA-1", name: "Area", status: "confirmed", outcomes: [{ id: "O-1", statement: "Works", status: "confirmed", goals: [] }] }] },
      areas: { ok: true, areas: [{ id: "AREA-1", name: "Area", description: "Desc", status: "confirmed" }] },
      bugs: () => bugsGate.promise,
      audit: () => auditGate.promise,
    });
    const app = createApp({ doc, fetchImpl });

    await app.loadRoute(app.routes.find((r) => r.path === "outcomes"));
    const navAudit = app.loadRoute(app.routes.find((r) => r.path === "audit"));

    bugsGate.resolve({ json: async () => ({ ok: true, defects: [] }) });
    await flushAsync();

    assert.equal(doc.mainHtml(), "Reading…", "fillOutcomeDefects must not overwrite Audit's loading screen");

    auditGate.resolve({ json: async () => ({ ok: true, command: "audit", passed: true, checks: [], goals: [] }) });
    await navAudit;
    await flushAsync();

    assert.match(doc.mainHtml(), /<h1>Audit<\/h1>/);
  });
});
