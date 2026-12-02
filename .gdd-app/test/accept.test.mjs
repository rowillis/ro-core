// Process designer: Rodney Willis
// Accepting satisfied goals (.gdd/plans/2026-09-accepting-satisfied-goals-in-the-ui.md):
// eligibility and the skip, one name over the batch, a refusal that does not
// stop the rest, a refusal never rewritten into a skip, one result shape for
// a batch of one and of many, and the re-read that keeps the result.
import { fixtureDir } from "../../.gdd-controller/validators/fixture-temp.mjs";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURE_GITIGNORE, satisfiedWithEntries } from "../../.gdd-controller/test-support/acceptance-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { acceptForm, acceptLine, batchResultPanel, planBatch, resultShape, runBatch } from "../client/accept.js";
import { goalDetailScreen } from "../client/goal-detail.js";
import { createApp } from "../client/app.js";
import { invoke } from "../lib/commands.mjs";

const GOALS = [
  { id: "GOAL-a", title: "A", status: "satisfied" },
  { id: "GOAL-b", title: "B", status: "active" },
  { id: "GOAL-c", title: "C", status: "satisfied" },
  { id: "GOAL-d", title: "D", status: "accepted" },
];

/**
 * The write path as the server answers it: a held card, a named card whose
 * spawn_argv carries the name, and a run whose answer `decide` chooses per
 * goal. Every call is recorded, so a test can see exactly what was sent.
 */
function fakeServer(decide) {
  const calls = [];
  const cards = new Map();
  let next = 0;
  const post = async (path, body) => {
    calls.push({ path, body });
    if (path === "/api/invoke") {
      const id = `card-${next += 1}`;
      cards.set(id, { goal: body.flags.goal });
      return { ok: true, card: { id, command: body.command } };
    }
    if (path === "/api/approvals/approve") {
      const held = cards.get(body.card);
      const id = `card-${next += 1}`;
      cards.set(id, { ...held, approvedBy: body.approved_by });
      return { ok: true, card: { id, approved_by: body.approved_by, spawn_argv: ["node", "gdd.mjs", "goal", "accept", "--goal", held.goal, "--approved-by", body.approved_by] } };
    }
    if (path === "/api/approvals/run") return decide(cards.get(body.card).goal);
    throw new Error(`unexpected ${path}`);
  };
  return { post, calls };
}

const accepted = (goal) => ({ ok: true, command: "goal accept", goal_id: goal, goal: { id: goal, status: "accepted" } });

// verifies: B-d12c8443
test("a selected row that is not satisfied is skipped with its status, and a row the screen never read is skipped as unread", () => {
  const plan = planBatch(GOALS, ["GOAL-a", "GOAL-b", "GOAL-d", "GOAL-zz"]);
  assert.deepEqual(plan.eligible, ["GOAL-a"]);
  assert.deepEqual(plan.skipped, [
    { goal_id: "GOAL-b", because: "active" },
    { goal_id: "GOAL-d", because: "accepted" },
    { goal_id: "GOAL-zz", because: "unread" },
  ]);
});

// verifies: B-ca00cb4d
test("every eligible row is sent once with the one name, a refusal does not stop the rows after it, and a skipped row is never sent", async () => {
  const server = fakeServer((goal) => (goal === "GOAL-a"
    ? { ok: false, code: "not_satisfied", message: "GOAL-a must be satisfied before acceptance (it is active)", answered_by: "controller" }
    : accepted(goal)));
  const result = await runBatch({ post: server.post, goals: GOALS, goalIds: ["GOAL-a", "GOAL-b", "GOAL-c"], approvedBy: "Rodney Willis", from: "list" });

  const holds = server.calls.filter((call) => call.path === "/api/invoke");
  assert.deepEqual(holds.map((call) => [call.body.command, call.body.flags.goal]), [["goal accept", "GOAL-a"], ["goal accept", "GOAL-c"]], "GOAL-b was sent");
  const names = server.calls.filter((call) => call.path === "/api/approvals/approve").map((call) => call.body.approved_by);
  assert.deepEqual(names, ["Rodney Willis", "Rodney Willis"]);
  for (const argv of result.invocations) assert.deepEqual(argv.slice(-2), ["--approved-by", "Rodney Willis"]);

  // GOAL-a was satisfied when read and refused when run: that is a refusal,
  // carrying the controller's code, not a skip.
  assert.deepEqual(result.refused, [{ goal_id: "GOAL-a", code: "not_satisfied", message: "GOAL-a must be satisfied before acceptance (it is active)" }]);
  assert.deepEqual(result.succeeded, [{ goal_id: "GOAL-c", moved_to: "accepted" }]);
  assert.deepEqual(result.skipped, [{ goal_id: "GOAL-b", because: "active" }]);
  assert.equal(resultShape(result), "partial");
});

// verifies: B-ca00cb4d
test("a hold refused by this app, a run the controller never answered, and a request that throws are listed as unsent, never as the controller's refusal, and none abandons the batch", async () => {
  let calls = 0;
  const post = async (path, body) => {
    calls += 1;
    if (path === "/api/invoke" && body.flags.goal === "GOAL-a") return { ok: false, code: "goal_immutable", message: "GOAL-a is accepted" };
    if (path === "/api/invoke" && body.flags.goal === "GOAL-c") throw new Error("connection reset");
    throw new Error(`unexpected ${path}`);
  };
  const result = await runBatch({ post, goals: GOALS, goalIds: ["GOAL-a", "GOAL-c"], approvedBy: "R", from: "list" });
  assert.equal(calls, 2);
  assert.deepEqual(result.refused, [], "an answer the controller never gave is in refused");
  assert.deepEqual(result.unsent.map((row) => row.code), ["goal_immutable", "request_failed"]);
  const html = batchResultPanel(result);
  assert.match(html, /data-unsent="2"/);
  assert.match(html, /<h2>Nothing was accepted — 2 could not reach the controller<\/h2>/);

  // A run that fails before the controller prints anything (no answered_by)
  // is unsent too; one the controller printed is refused.
  const spawnFailed = fakeServer(() => ({ ok: false, code: "controller_spawn_failed", message: "goal accept could not be run" }));
  const failed = await runBatch({ post: spawnFailed.post, goals: GOALS, goalIds: ["GOAL-a"], approvedBy: "R", from: "list" });
  assert.deepEqual([failed.refused.length, failed.unsent.map((row) => row.code)], [0, ["controller_spawn_failed"]]);
  assert.equal(result.succeeded.length, 0);
});

// verifies: B-ca00cb4d
test("a batch of one has the same result shape as a batch of many", async () => {
  const one = await runBatch({ post: fakeServer(accepted).post, goals: [{ id: "GOAL-a", status: "satisfied" }], goalIds: ["GOAL-a"], approvedBy: "R", from: "detail" });
  const many = await runBatch({ post: fakeServer(accepted).post, goals: GOALS, goalIds: GOALS.map((goal) => goal.id), approvedBy: "R", from: "list" });
  assert.deepEqual(Object.keys(one).sort(), Object.keys(many).sort());
  assert.deepEqual(one.succeeded, [{ goal_id: "GOAL-a", moved_to: "accepted" }]);
  assert.equal(many.succeeded.length, 2);
  assert.equal(many.skipped.length, 2);
});

// verifies: B-ca00cb4d
test("the result renders all three buckets with the tally, each refusal with its code and message", () => {
  const html = batchResultPanel({
    approved_by: "Rodney Willis", from: "list", invocations: [["x"], ["y"]],
    succeeded: [{ goal_id: "GOAL-c", moved_to: "accepted" }],
    skipped: [{ goal_id: "GOAL-b", because: "active" }],
    refused: [{ goal_id: "GOAL-a", code: "not_satisfied", message: "it is active <now>" }],
  });
  for (const name of ["succeeded", "skipped", "refused"]) {
    assert.match(html, new RegExp(`class="tally" data-bucket="${name}"><span class="t-n">1</span>`));
    assert.match(html, new RegExp(`class="bucket" data-bucket="${name}"`));
  }
  assert.match(html, /data-shape="partial"/);
  assert.match(html, /1 of 3 accepted — the rest did not run or were refused/);
  assert.match(html, /<code class="refusal-code">not_satisfied<\/code><p>it is active &lt;now&gt;<\/p>/);
  assert.doesNotMatch(html, /data-unsent/, "an empty unsent list is drawn");
  // An empty bucket is still drawn, so the reader sees it is empty rather than missing.
  const clean = batchResultPanel({ approved_by: "R", from: "detail", invocations: [["x"]], succeeded: [{ goal_id: "GOAL-c", moved_to: "accepted" }], skipped: [], refused: [] });
  assert.equal((clean.match(/Nothing in this bucket/g) || []).length, 2);
});

// verifies: B-d12c8443
test("Accept is on the goal detail for the goal open there, and its form says what will be sent", () => {
  const detail = goalDetailScreen({ ok: true, goal_id: "GOAL-a", title: "A", status: "satisfied" });
  assert.match(detail, /data-accept-goal="GOAL-a" data-status="satisfied"/);

  const form = acceptForm({ goals: GOALS, goalIds: ["GOAL-a", "GOAL-b"], from: "list", name: "Rodney Willis" });
  assert.doesNotMatch(form, /class="argv"/, "the form shows a line that is not the one that will run");
  assert.match(form, /<strong>1<\/strong> satisfied — will be sent · <strong>1<\/strong> other status — will be skipped/);
  assert.match(form, /id="accept-cancel"/);
});

// verifies: B-d12c8443
test("the tier-2 form shows the goal accept line with the name as typed, before anything is authorized", () => {
  const form = acceptForm({ goals: GOALS, goalIds: ["GOAL-a", "GOAL-b"], from: "list", name: "Rodney Willis" });
  assert.match(form, /<code id="accept-line" data-goal="GOAL-a">gdd goal accept --goal GOAL-a --approved-by &quot;Rodney Willis&quot;<\/code>/);
  const blank = acceptForm({ goals: GOALS, goalIds: ["GOAL-a"], from: "detail" });
  assert.match(blank, /--approved-by &quot;&lt;name&gt;&quot;/);
  assert.equal(acceptLine("GOAL-a", "Ann \"A\" Lee"), 'gdd goal accept --goal GOAL-a --approved-by "Ann \\"A\\" Lee"');
  const noneEligible = acceptForm({ goals: GOALS, goalIds: ["GOAL-b"], from: "list" });
  assert.doesNotMatch(noneEligible, /accept-line/, "a line is shown for a row that will not be sent");
});

// --- the screen: re-read on success, and the result survives it ----------

// A fake DOM just rich enough for the delegated listeners: elements carry
// every listener added, `closest` on a synthetic target, and an element for
// an id exists only while some rendered HTML carries that id — a stale
// element from an earlier render is never handed back.
function fakeElement() {
  const listeners = {};
  let html = "";
  return {
    get innerHTML() { return html; },
    set innerHTML(value) { html = value; },
    insertAdjacentHTML(_, more) { html += more; },
    addEventListener(type, handler) { (listeners[type] ||= []).push(handler); },
    async fire(type, event = {}) { for (const handler of [...(listeners[type] || [])]) await handler(event); },
    className: "",
    value: "",
    disabled: false,
    dataset: {},
  };
}

function fakeDoc() {
  // Every assignment to the overlay is a new render, and a real DOM gives a
  // new render new elements; the version keys them so a stale element from
  // an earlier render is never handed back with its old listeners.
  const overlay = fakeElement();
  let version = 0;
  let overlayHtml = "";
  Object.defineProperty(overlay, "innerHTML", {
    get: () => overlayHtml,
    set: (value) => { overlayHtml = value; version += 1; },
  });
  overlay.insertAdjacentHTML = (_, more) => { overlayHtml += more; };
  const fixed = { root: fakeElement(), overlay, header: fakeElement() };
  const main = fakeElement();
  const made = new Map();
  return {
    main,
    overlay: fixed.overlay,
    getElementById(id) {
      if (id === "root" || id === "overlay" || id === "header") return fixed[id];
      if (id === "scope-all") return fakeElement();
      const source = fixed.overlay.innerHTML;
      if (!source.includes(`id="${id}"`)) return null;
      const key = `${id}\u0000${version}`;
      if (!made.has(key)) made.set(key, fakeElement());
      return made.get(key);
    },
    querySelector(selector) {
      assert.equal(selector, "main");
      return main;
    },
  };
}

function target(selector, dataset = {}) {
  return { closest: (wanted) => (wanted === selector ? { dataset } : null) };
}

async function settle() {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

async function screenAfterBatch(decide, { reread = null, thenNavigate = false, statusOf = null, goal = "GOAL-a" } = {}) {
  const doc = fakeDoc();
  const server = fakeServer(decide);
  let reads = 0;
  const fetchImpl = async (url, init) => {
    if (init && init.method === "POST") {
      const answer = await server.post(url, JSON.parse(init.body));
      return { json: async () => answer };
    }
    // The form reads each eligible goal's status for its outcomes; that is not
    // the goals re-read these cases count.
    if (url.startsWith("/api/status")) {
      const id = new URL(url, "http://app.test").searchParams.get("goal");
      return { json: async () => ({ ok: true, goal_id: id, status: statusOf ? statusOf(id) : reread ? reread.find(row => row.id === id)?.status || "satisfied" : "satisfied", outcomes: [], before_you_accept: {digest:"sha256:"+"f".repeat(64),entries:[],text:"Fixture complete review"} }) };
    }
    // Only the goals read counts: the Pipeline's companion reads (ideas,
    // plans, behaviors) are paid for at paint and say nothing about status.
    if (!url.startsWith("/api/goals")) return { json: async () => ({ ok: true, ideas: [], plans: [], behaviors: [], outcomes: [], areas: [], threads: [] }) };
    reads += 1;
    return { json: async () => ({ ok: true, goals: reads > 1 && reread ? reread : GOALS }) };
  };
  const app = createApp({ doc, fetchImpl });
  const pipeline = app.routes.find((route) => route.path === "pipeline");
  let confirmed = null;
  // Accept reaches the form from the goal open on screen; the Pipeline's own
  // read is what the submission judges that goal's status against.
  await app.loadRoute(pipeline);
  const opened = GOALS.find((row) => row.id === goal);
  await doc.main.fire("click", { target: target("[data-accept-goal]", { acceptGoal: goal, status: opened.status }) });
  assert.match(doc.overlay.innerHTML, /data-accept-form="detail"/);
  // The form's own per-goal status reads (for outcomes) land before submission.
  await settle();
  // A read after the form opened, when the test asks for one: the submission
  // must judge eligibility against it, not the snapshot the form opened with.
  if (reread) await app.loadRoute(pipeline);
  // A screen that reads no goals must not wind eligibility back to the snapshot.
  if (thenNavigate) await app.loadRoute(app.routes.find((route) => route.path === "outcomes"));
  await settle();
  doc.getElementById("accept-approver").value = "Rodney Willis";
  await doc.getElementById("accept-submit").fire("click");
  await settle();
  if (reread && !doc.getElementById("accept-run") && doc.getElementById("accept-submit")) {
    // A newly eligible row needs its whole review shown before authorization.
    await doc.getElementById("accept-submit").fire("click");
    await settle();
  }
  // The confirm panel: every complete line, shown before any runs.
  const runButton = doc.getElementById("accept-run");
  if (runButton) {
    confirmed = doc.overlay.innerHTML;
    await runButton.fire("click");
    await settle();
  }
  return { doc, server, reads: () => reads, confirmed: () => confirmed };
}

// verifies: B-ca00cb4d
test("the screen re-reads when a row succeeded and the result survives the re-render", async () => {
  const { doc, reads } = await screenAfterBatch(accepted);
  assert.equal(reads(), 2, "no re-read followed a success");
  assert.match(doc.overlay.innerHTML, /1 of 1 accepted/, "the result did not survive the re-read");
  await doc.getElementById("batch-ack").fire("click");
  assert.equal(doc.overlay.innerHTML, "");
  assert.equal(reads(), 2, "acknowledging re-ran something");
});

// verifies: B-ca00cb4d
test("the screen does not re-read when nothing succeeded", async () => {
  const { doc, reads } = await screenAfterBatch(() => ({ ok: false, code: "not_satisfied", message: "no", answered_by: "controller" }));
  assert.equal(reads(), 1);
  assert.match(doc.overlay.innerHTML, /Nothing was accepted — 1 refused/);
});

// verifies: B-d12c8443
test("eligibility is judged against the latest read at submission, in both directions", async () => {
  const flipped = GOALS.map((goal) => ({ ...goal, status: goal.status === "satisfied" ? "active" : goal.status === "active" ? "satisfied" : goal.status }));
  // Satisfied when the form opened, active by the time it was submitted.
  const stale = await screenAfterBatch(accepted, { reread: flipped });
  assert.deepEqual(stale.server.calls.filter((call) => call.path === "/api/invoke").map((call) => call.body.flags.goal), [],
    "a row judged on the snapshot the form opened with");
  // And the other way: active when it opened, satisfied by submission.
  const fresh = await screenAfterBatch(accepted, { reread: flipped, goal: "GOAL-b" });
  assert.deepEqual(fresh.server.calls.filter((call) => call.path === "/api/invoke").map((call) => call.body.flags.goal), ["GOAL-b"],
    "a row that became eligible was not sent");
});

// verifies: B-d12c8443
test("navigating to a screen that reads no goals keeps the latest read for eligibility", async () => {
  const flipped = GOALS.map((goal) => ({ ...goal, status: goal.status === "satisfied" ? "active" : goal.status === "active" ? "satisfied" : goal.status }));
  const { server } = await screenAfterBatch(accepted, { reread: flipped, thenNavigate: true, goal: "GOAL-b" });
  const sent = server.calls.filter((call) => call.path === "/api/invoke").map((call) => call.body.flags.goal);
  assert.deepEqual(sent, ["GOAL-b"]);
});

// verifies: B-ca00cb4d
test("a run whose answer is lost or unreadable is an unknown outcome, never unsent or nothing-accepted, and the person is offered a read rather than one being started", async () => {
  const lost = fakeServer((goal) => {
    if (goal === "GOAL-a") throw new Error("socket hang up");
    return { ok: false, code: "not_satisfied", message: "no", answered_by: "controller" };
  });
  const result = await runBatch({ post: lost.post, goals: GOALS, goalIds: ["GOAL-a", "GOAL-c"], approvedBy: "R", from: "list" });
  assert.deepEqual(result.unknown.map((row) => [row.goal_id, row.code]), [["GOAL-a", "response_lost"]]);
  assert.deepEqual(result.unsent, []);
  const html = batchResultPanel(result);
  assert.match(html, /<h2>0 of 2 confirmed accepted — 1 outcome unknown — 1 refused<\/h2>/);
  assert.doesNotMatch(html, /Nothing was accepted/);
  assert.match(html, /data-unknown="1"/);

  const unreadable = fakeServer(() => ({ ok: false, code: "controller_unparseable", message: "goal accept did not return JSON" }));
  const read = await runBatch({ post: unreadable.post, goals: GOALS, goalIds: ["GOAL-a"], approvedBy: "R", from: "list" });
  assert.deepEqual(read.unknown.map((row) => row.code), ["controller_unparseable"]);

  const { reads, doc } = await screenAfterBatch((goal) => { if (goal === "GOAL-a") throw new Error("socket hang up"); return { ok: false, code: "not_satisfied", message: "no", answered_by: "controller" }; });
  // SC-0006: nothing is known to have succeeded, so the batch does not re-read
  // on its own; the person can, and the result survives their read.
  assert.equal(reads(), 1, "an unknown outcome re-read with no known success");
  assert.match(doc.overlay.innerHTML, /outcome unknown/);
  await doc.getElementById("batch-reread").fire("click");
  await settle();
  assert.equal(reads(), 2, "the person's own read did not happen");
  assert.match(doc.overlay.innerHTML, /outcome unknown/, "the result did not survive the person's read");
});

// verifies: B-ca00cb4d
test("before anything runs, the confirm panel shows each complete line exactly as the named card will run it, and nothing is run until Run", async () => {
  let ran = 0;
  const { doc, server, confirmed } = await screenAfterBatch((goal) => { ran += 1; return accepted(goal); });
  const shown = confirmed();
  assert.ok(shown, "no confirm panel was shown");
  const named = server.calls.filter((call) => call.path === "/api/approvals/approve").length;
  const runs = server.calls.filter((call) => call.path === "/api/approvals/run");
  assert.equal(runs.length, 1);
  const line = ["node", "gdd.mjs", "goal", "accept", "--goal", "GOAL-a", "--approved-by", "Rodney Willis"].map((part) => `<li><code>${part}</code></li>`).join("");
  assert.ok(shown.includes(line), "the confirm panel did not show GOAL-a's complete line");
  assert.equal(named, 1);
  assert.match(doc.overlay.innerHTML, /1 of 1 accepted/);
  assert.equal(ran, 1);
});

// verifies: B-ca00cb4d
test("Discard on the confirm panel releases every named card and runs nothing", async () => {
  const doc = fakeDoc();
  const server = fakeServer(accepted);
  const discarded = [];
  const post = async (url, body) => {
    if (url === "/api/approvals/discard") { discarded.push(body.card); return { ok: true }; }
    return server.post(url, body);
  };
  const fetchImpl = async (url, init) => (init && init.method === "POST"
    ? { json: async () => post(url, JSON.parse(init.body)) }
    : { json: async () => url.startsWith("/api/status") ? ({ok:true,goal_id:new URL(url,"http://fixture").searchParams.get("goal"),status:"satisfied",outcomes:[],before_you_accept:REVIEW_LIST}) : ({ ok: true, goals: GOALS, ideas: [], plans: [], behaviors: [] }) });
  const app = createApp({ doc, fetchImpl });
  await app.loadRoute(app.routes.find((route) => route.path === "pipeline"));
  await doc.main.fire("click", { target: target("[data-accept-goal]", { acceptGoal: "GOAL-a", status: "satisfied" }) });
  await settle();
  doc.getElementById("accept-approver").value = "R";
  await doc.getElementById("accept-submit").fire("click");
  await settle();
  await doc.getElementById("accept-discard").fire("click");
  await settle();
  assert.equal(server.calls.filter((call) => call.path === "/api/approvals/run").length, 0);
  assert.equal(discarded.length, 1);
  assert.equal(doc.overlay.innerHTML, "");
});

const REVIEW_LIST = {
  digest: `sha256:${"a".repeat(64)}`,
  entries: [
    { kind: "decision", source: "DEC-0001", text: "Does the scope stand? — answered \"The scope stands as stated\" by Rodney Willis" },
    { kind: "minor_finding", source: "FIND-0002", text: "the time has no zone — not filed" },
  ],
  text: "Decisions answered (1):\n- DEC-0001: Does the scope stand?\n\nMinor findings:\n- the time has no zone — not filed",
};

// verifies: B-67003c84
test("the goal screen shows Before you accept above the Accept button on a satisfied goal, and its Accept sends that digest as --reviewed", async () => {
  const html = goalDetailScreen({ ok: true, goal_id: "GOAL-a", title: "A", status: "satisfied", before_you_accept: REVIEW_LIST });
  const list = html.indexOf("Before you accept");
  const button = html.indexOf("data-accept-goal");
  assert.ok(list >= 0 && list < button, "the list sits above the Accept button");
  assert.match(html, /DEC-0001/);
  assert.match(html, /the time has no zone — not filed/);
  assert.match(html, new RegExp(`data-reviewed="${REVIEW_LIST.digest}"`));
  const server = fakeServer(accepted);
  const result = await runBatch({ post: server.post, goals: [{ id: "GOAL-a", status: "satisfied", reviewed: REVIEW_LIST.digest }], goalIds: ["GOAL-a"], approvedBy: "Rodney Willis", from: "detail" });
  const hold = server.calls.find((call) => call.path === "/api/invoke");
  assert.deepEqual(hold.body.flags, { goal: "GOAL-a", reviewed: REVIEW_LIST.digest });
  assert.deepEqual(result.succeeded, [{ goal_id: "GOAL-a", moved_to: "accepted" }]);
});

// verifies: B-67003c84
test("an empty Before you accept shows its one sentence; a goal not satisfied shows no list and sends no digest", () => {
  const empty = goalDetailScreen({ ok: true, goal_id: "GOAL-a", title: "A", status: "satisfied",
    before_you_accept: { digest: `sha256:${"b".repeat(64)}`, entries: [], text: "Nothing was changed or let through without a round." } });
  assert.match(empty, /Nothing was changed or let through without a round\./);
  const active = goalDetailScreen({ ok: true, goal_id: "GOAL-b", title: "B", status: "active", before_you_accept: REVIEW_LIST });
  assert.doesNotMatch(active, /Before you accept/);
  assert.doesNotMatch(active, /data-reviewed/);
});

/**
 * A workspace running the real controller, with a satisfied goal whose
 * Before you accept lists one minor finding and one note.
 */

// verifies: B-67003c84
test("an acceptance made from the goal screen, with the digest it displayed, succeeds against the real controller; one without it is accepted too, returning the list and recording no digest", () => {
  const { root, goalId, status } = satisfiedWithEntries();
  assert.ok(status.before_you_accept.entries.some((entry) => entry.kind === "minor_finding" && entry.text.includes("the time has no zone")));
  assert.ok(status.before_you_accept.entries.some((entry) => entry.kind === "note" && entry.text.includes("clearer message")));
  const html = goalDetailScreen(status);
  assert.ok(html.indexOf("the time has no zone") < html.indexOf("data-accept-goal"));
  const digest = /data-reviewed="([^"]+)"/.exec(html)[1];
  assert.equal(digest, status.before_you_accept.digest);
  const accepted = invoke(root, "goal accept", ["--goal", goalId, "--reviewed", digest], { approvedBy: "Rodney Willis" });
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
});

// verifies: B-67003c84
test("clicking the goal screen's Accept sends the digest its button carries, even after a later read of the goals", async () => {
  const doc = fakeDoc();
  const server = fakeServer(accepted);
  const fetchImpl = async (url, init) => (init && init.method === "POST"
    ? { json: async () => server.post(url, JSON.parse(init.body)) }
    : { json: async () => url.startsWith("/api/status") ? ({ok:true,goal_id:new URL(url,"http://fixture").searchParams.get("goal"),status:"satisfied",outcomes:[],before_you_accept:REVIEW_LIST}) : ({ ok: true, goals: GOALS }) });
  const app = createApp({ doc, fetchImpl });
  // The Pipeline's read puts GOAL-a in the latest read, without a digest.
  await app.loadRoute(app.routes.find((route) => route.path === "pipeline"));
  await doc.main.fire("click", { target: target("[data-accept-goal]", { acceptGoal: "GOAL-a", status: "satisfied", reviewed: REVIEW_LIST.digest }) });
  assert.match(doc.overlay.innerHTML, /data-accept-form="detail"/);
  await settle();
  doc.getElementById("accept-approver").value = "Rodney Willis";
  await doc.getElementById("accept-submit").fire("click");
  await settle();
  await doc.getElementById("accept-run").fire("click");
  await settle();
  const held = server.calls.filter((call) => call.path === "/api/invoke");
  assert.deepEqual(held.map((call) => call.body.flags), [{ goal: "GOAL-a", reviewed: REVIEW_LIST.digest }]);
});

// verifies: B-d12c8443
test("a goal the form's own outcome read finds no longer satisfied is skipped, for every status goal accept does not take", async () => {
  for (const moved of ["active", "blocked", "awaiting_human", "paused", "accepted", "cancelled", "migrated"]) {
    const { server } = await screenAfterBatch(accepted, { statusOf: (goal) => (goal === "GOAL-a" ? moved : "satisfied") });
    const sent = server.calls.filter((call) => call.path === "/api/invoke").map((call) => call.body.flags.goal);
    assert.deepEqual(sent, [], `GOAL-a read as ${moved} was still sent`);
  }
});

// verifies: B-67003c84, B-ca00cb4d, B-d12c8443, B-5dfcd159
 test('disposable real acceptance binds full reviews, rejects changed presentations and keeps mixed results with their owners', async t => {
  const {createApprovals}=await import('../lib/approvals.mjs');
  const {acceptancePresentation}=await import('../../.gdd-controller/lib/presentation.mjs');
  const {createHash}=await import('node:crypto');
  const {readFileSync,rmSync}=await import('node:fs');
  const {join}=await import('node:path');
  const first=satisfiedWithEntries({title:'Disposable single owner',slug:'disposable-single'});
  const second=satisfiedWithEntries({root:first.root,title:'Disposable batch alpha',slug:'disposable-alpha'});
  const third=satisfiedWithEntries({root:first.root,title:'Disposable batch beta',slug:'disposable-beta'});
  const fourth=satisfiedWithEntries({root:first.root,title:'Disposable batch gamma',slug:'disposable-gamma'});
  t.after(()=>rmSync(first.root,{recursive:true,force:true}));
  for(const fixture of [first,second,third,fourth])fixture.status=invoke(first.root,'status',['--goal',fixture.goalId]);
  const approvals=createApprovals();const calls=[];const actualRuns=[];
  const post=async(path,body)=> {
    calls.push({path,body});
    if(path==='/api/invoke')return approvals.hold(first.root,body.command,Object.entries(body.flags).flatMap(([key,value])=>['--'+key,value]));
    if(path==='/api/approvals/approve')return approvals.approve(first.root,body.card,body.approved_by);
    if(path==='/api/approvals/run'){const answer=approvals.runNamed(first.root,body.card);actualRuns.push(answer);return answer;}
    throw new Error('Unexpected '+path);
  };
  const reviewed=first.status.before_you_accept;
  const historyPath=join(first.root,'.gdd/goals',first.goalId,'events.jsonl');
  const originalHistory=readFileSync(historyPath,'utf8');
  const staleTokens=[
    createHash('sha256').update(JSON.stringify(reviewed.entries.map(e=>[e.kind,e.source,e.text]))).digest('hex'),
    ...[
      [reviewed.entries,reviewed.text.replace(first.status.title,'Changed displayed label')],
      [reviewed.entries,reviewed.text.replace(first.goalId,second.goalId)],
      [reviewed.entries.slice(1),reviewed.text],
      [[...reviewed.entries].reverse(),reviewed.text],
      [reviewed.entries,reviewed.text.replace('Notes','Changed canonical heading')],
      [reviewed.entries,reviewed.text+'\n  changed whitespace'],
    ].map(([entries,text])=>acceptancePresentation(entries,text).digest.slice(7)),
  ].map(value=>'sha256:'+value);
  for(const token of staleTokens) {
    const result=await runBatch({post,goals:[{id:first.goalId,title:first.status.title,status:'satisfied',reviewed:token}],goalIds:[first.goalId],approvedBy:'Disposable Fixture Tester',from:'detail'});
    assert.equal(result.succeeded.length,0);
    assert.equal(result.refused[0].code,'review_stale');
    assert.equal(readFileSync(historyPath,'utf8'),originalHistory);
  }
  for(const approvedBy of [undefined,'','  ']) {
    const before=calls.length;
    const result=await runBatch({post,goals:[{id:first.goalId,status:'satisfied',reviewed:reviewed.digest}],goalIds:[first.goalId],approvedBy,from:'detail'});
    assert.equal(calls.length,before);assert.equal(result.unsent[0].code,'approval_required');
  }
  const single=await runBatch({post,goals:[{id:first.goalId,title:first.status.title,status:'satisfied',reviewed:reviewed.digest}],goalIds:[first.goalId],approvedBy:'Disposable Fixture Tester',from:'detail'});
  // Observe the actual producer independently of the client's classification.
  t.diagnostic('Actual disposable acceptance response: '+JSON.stringify(actualRuns.at(-1)));
  assert.equal(actualRuns.at(-1).event.type,'goal.accepted');
  assert.equal(actualRuns.at(-1).command,'goal.accepted');
  assert.equal(actualRuns.at(-1).goal_id,first.goalId);
  assert.equal(actualRuns.at(-1).goal,undefined);
  const {outcomePanel}=await import('../client/write-surface.js');
  const actualPanel=outcomePanel(actualRuns.at(-1));
  assert.ok(actualPanel.includes(first.goalId));
  assert.match(actualPanel,/Description unavailable/);
  assert.ok(!actualPanel.includes(second.status.title));
  assert.deepEqual(single.succeeded,[{goal_id:first.goalId,moved_to:'accepted'}]);
  assert.deepEqual(single.unknown,[]);
  assert.equal(invoke(first.root,'status',['--goal',first.goalId]).status,'accepted');
  const events=readFileSync(historyPath,'utf8').trim().split('\n').map(JSON.parse);
  const acceptance=events.find(event=>event.type==='goal.accepted');
  assert.equal(acceptance.payload.approved_by,'Disposable Fixture Tester');
  assert.equal(acceptance.payload.reviewed,reviewed.digest);
  assert.equal(acceptance.actor,'controller');
  const actual=actualRuns.at(-1);
  // Each expectation is authored here from the controller contract, never
  // obtained by asking the production resolver to classify its own output.
  const controls=[
    ['ok alone',()=>({ok:true})],
    ['unknown command',a=>({...a,command:'goal.updated'})],
    ['missing command',a=>{delete a.command;return a;}],
    ['unknown event type',a=>({...a,event:{...a.event,type:'goal.satisfied'}})],
    ['missing outer owner',a=>{delete a.goal_id;return a;}],
    ['wrong outer owner',a=>({...a,goal_id:second.goalId})],
    ['missing event owner',a=>{delete a.event.goal_id;return a;}],
    ['conflicting event owner',a=>({...a,event:{...a.event,goal_id:second.goalId}})],
    ['missing event',a=>{delete a.event;return a;}],
    ['null event',a=>({...a,event:null})],
    ['array event',a=>({...a,event:[a.event]})],
    ['string event',a=>({...a,event:'goal.accepted'})],
    ['null payload',a=>({...a,event:{...a.event,payload:null}})],
    ['array payload',a=>({...a,event:{...a.event,payload:[a.event.payload]}})],
    ['missing event authority',a=>{delete a.event.payload.approved_by;return a;}],
    ['blank event authority',a=>({...a,event:{...a.event,payload:{approved_by:'  '}}})],
    ['wrong event authority',a=>({...a,event:{...a.event,payload:{approved_by:'Another tester'}}})],
    ['dry run',a=>({...a,dry_run:true})],
    ['null snapshot',a=>({...a,goal:null})],
    ['array snapshot',a=>({...a,goal:[{id:first.goalId,status:'accepted'}]})],
    ['string snapshot',a=>({...a,goal:'accepted'})],
    ['missing snapshot owner',a=>({...a,goal:{status:'accepted'}})],
    ['conflicting snapshot owner',a=>({...a,goal:{id:second.goalId,status:'accepted'}})],
    ['contradictory snapshot status',a=>({...a,goal:{id:first.goalId,status:'satisfied'}})],
    ['missing snapshot status',a=>({...a,goal:{id:first.goalId}})],
    ['snapshot alone under event command',a=>{delete a.event;return {...a,goal:{id:first.goalId,status:'accepted'}};}],
    ['event alone under snapshot command',a=>({...a,command:'goal accept'})],
  ];
  for(const [label,change] of controls) {
    const server=fakeServer(()=>change(structuredClone(actual)));
    const result=await runBatch({post:server.post,goals:[{id:first.goalId,status:'satisfied'}],goalIds:[first.goalId],approvedBy:'Disposable Fixture Tester',from:'detail'});
    assert.deepEqual(result.succeeded,[],label);
    assert.deepEqual(result.unknown.map(row=>[row.goal_id,row.code]),[[first.goalId,'unsupported_result']],label);
    assert.deepEqual(result.refused,[],label);assert.deepEqual(result.unsent,[],label);
  }
  const combined=fakeServer(()=>({...actual,goal:{id:first.goalId,status:'accepted'}}));
  const confirmed=await runBatch({post:combined.post,goals:[{id:first.goalId,status:'satisfied'}],goalIds:[first.goalId],approvedBy:'Disposable Fixture Tester',from:'detail'});
  assert.deepEqual(confirmed.succeeded,[{goal_id:first.goalId,moved_to:'accepted'}]);
  // One actual refusal, one confirmed acceptance, one acceptance whose reply
  // is deliberately replaced with an unsupported transport shape.
  const rows=[first,second,fourth,third].map(f=>({id:f.goalId,title:f.status.title,status:'satisfied',reviewed:f.status.before_you_accept.digest}));
  const lostPost=async(path,body)=> {
    const card=path==='/api/approvals/run'?approvals.get(body.card).card:null;
    const answer=await post(path,body);
    return card?.argv.includes(third.goalId)?{ok:true,unsupportedSuccess:true}:answer;
  };
  const mixed=await runBatch({post:lostPost,goals:rows,goalIds:rows.map(row=>row.id),approvedBy:'Disposable Fixture Tester',from:'list'});
  assert.equal(resultShape(mixed),'partial');
  assert.equal(mixed.refused[0].goal_id,first.goalId);
  assert.deepEqual(mixed.succeeded,[{goal_id:second.goalId,moved_to:'accepted'},{goal_id:fourth.goalId,moved_to:'accepted'}]);
  assert.deepEqual(mixed.unknown.map(row=>row.goal_id),[third.goalId]);
  assert.equal(invoke(first.root,'status',['--goal',third.goalId]).status,'accepted');
  const batchCalls=calls.filter(c=>c.path==='/api/invoke').slice(-rows.length);
  assert.deepEqual(batchCalls.map(c=>c.body.flags.goal),rows.map(row=>row.id));
  for(const fixture of [second,fourth,third]) {
    assert.equal(invoke(first.root,'status',['--goal',fixture.goalId]).status,'accepted');
    const event=readFileSync(join(first.root,'.gdd/goals',fixture.goalId,'events.jsonl'),'utf8').trim().split('\n').map(JSON.parse).find(e=>e.type==='goal.accepted');
    assert.equal(event.goal_id,fixture.goalId);assert.equal(event.actor,'controller');
    assert.equal(event.payload.approved_by,'Disposable Fixture Tester');
    assert.equal(event.payload.reviewed,fixture.status.before_you_accept.digest);
  }
  for(const row of rows)assert.ok(batchResultPanel(mixed).includes(row.title));
  for(const call of calls.filter(c=>c.path==='/api/invoke'))assert.match(call.body.flags.reviewed,/^sha256:[a-f0-9]{64}$/);
 });

// verifies: B-31c84012, B-5dfcd159, B-67003c84
test('a late review preserves the typed name and cannot authorize an unreadable or wrong-owner review', async () => {
  for(const mode of ['valid','failed','unreadable','wrong-owner']) {
    const doc=fakeDoc();const server=fakeServer(accepted);const pending=new Map();
    const fetchImpl=async(url,init)=> {
      if(init?.method==='POST')return {json:async()=>server.post(url,JSON.parse(init.body))};
      if(url.startsWith('/api/status')) {
        const id=new URL(url,'http://fixture').searchParams.get('goal');
        return {json:()=>new Promise((resolve,reject)=>pending.set(id,{resolve,reject}))};
      }
      return {json:async()=>({ok:true,goals:GOALS,ideas:[],plans:[],behaviors:[]})};
    };
    const app=createApp({doc,fetchImpl});await app.loadRoute(app.routes.find(r=>r.path==='pipeline'));
    await doc.main.fire('click',{target:target('[data-accept-goal]',{acceptGoal:'GOAL-a',status:'satisfied'})});
    await settle();
    const field=doc.getElementById('accept-approver');field.value='Disposable Typed Tester';
    // The form's own review read has not answered yet, so nothing may be sent.
    await doc.getElementById('accept-submit').fire('click');
    assert.equal(server.calls.length,0);
    assert.equal(doc.getElementById('accept-approver'),field);assert.equal(field.value,'Disposable Typed Tester');
    if(mode==='failed')pending.get('GOAL-a').reject(new Error('Fixture read failed'));
    else pending.get('GOAL-a').resolve(mode==='unreadable'?null:{ok:true,goal_id:mode==='wrong-owner'?'GOAL-c':'GOAL-a',title:'A review owner',status:'satisfied',outcomes:[],before_you_accept:REVIEW_LIST});
    await settle();await doc.getElementById('accept-submit').fire('click');await settle();
    assert.equal(field.value,'Disposable Typed Tester');
    if(mode==='valid') {
      assert.deepEqual(server.calls.filter(c=>c.path==='/api/invoke').map(c=>c.body.flags),[{goal:'GOAL-a',reviewed:REVIEW_LIST.digest}]);
      assert.equal(server.calls.filter(c=>c.path==='/api/approvals/run').length,0);
    } else {assert.equal(server.calls.length,0);assert.match(doc.overlay.innerHTML,/Complete controller reviews must finish loading/);}
  }
 });

// verifies: B-227d1f94
test("the acceptance fixture writes its own ignore file and keeps one the workspace already has", () => {
  const { root } = satisfiedWithEntries({ slug: "ignore-written" });
  assert.equal(readFileSync(join(root, ".gitignore"), "utf8"), FIXTURE_GITIGNORE);
  for (const path of [".gdd-app/.local/activity.jsonl", ".gdd/runs/RUN-x/out.txt", ".gdd/context.json", ".gdd/test-runs/RUN-x.log"]) {
    assert.equal(spawnSync("git", ["-C", root, "check-ignore", "-q", path]).status, 0, `${path} is not ignored`);
  }
  const kept = fixtureDir("gdd-app-accept-kept-");
  writeFileSync(join(kept, ".gitignore"), "custom-rule/\n");
  satisfiedWithEntries({ root: kept, slug: "ignore-kept" });
  assert.equal(readFileSync(join(kept, ".gitignore"), "utf8"), "custom-rule/\n");
});
