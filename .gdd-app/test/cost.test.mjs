// Process designer: Rodney Willis
// WORK-0008: the Cost screen. What these hold is the honesty of the screen's
// four claims — which goals a period covers and which it could not place, what
// a tile says when a measure has no source, what the role bar covers and what
// it does not, and the order the table puts goals in.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  PERIODS, bucket, costScreen, emptyCostState, expensive, money, readableCount,
  readableMs, roleSegments, satisfiedAt, tokenTotals,
} from "../client/cost.js";

const NOW = Date.parse("2026-11-08T12:00:00Z");
const ago = (days) => new Date(NOW - (days * 86400000)).toISOString();

const row = (id, over = {}) => ({
  goal_id: id,
  status: "satisfied",
  oversight_timing: { voluntary_acceptance_span: { from: ago(3), to: null, open: false, ms: 0 } },
  elapsed_to_last_satisfied_ms: 3600000,
  human_wait_ms: 60000,
  reviewer_wait_ms: 30000,
  tokens: { input: 1000, output: 500 },
  dollars: { amounts: { USD: 10 }, priced_lines: 4, unpriced_lines: 0 },
  ...over,
});

const READ = {
  ok: true,
  command: "cost",
  scope: "all goals",
  now: new Date(NOW).toISOString(),
  usage_recorded: 56,
  rows: [
    row("GOAL-2026-11-near"),
    row("GOAL-2026-11-old", { oversight_timing: { voluntary_acceptance_span: { from: ago(45) } } }),
    row("GOAL-2026-11-undated", { oversight_timing: { voluntary_acceptance_span: {} } }),
  ],
  unreadable_prices: [],
  goalList: { ok: true, goals: [{ id: "GOAL-2026-11-near", title: "Build the Cost screen" }] },
};

const screen = (over = {}, state = emptyCostState(), release = null) =>
  costScreen({ cost: { ...READ, ...over }, goalList: READ.goalList }, state, release);

// verifies: B-eb93cbd4
test("a period covers the goals satisfied inside it, and nothing else", () => {
  const week = bucket(READ.rows, "week", NOW);
  assert.deepEqual(week.rows.map((r) => r.goal_id), ["GOAL-2026-11-near"]);
  const month = bucket(READ.rows, "month", NOW);
  assert.deepEqual(month.rows.map((r) => r.goal_id), ["GOAL-2026-11-near"]);
  assert.equal(month.spec.days, 30);
});

// verifies: B-eb93cbd4
test("a goal with no readable satisfaction time is named, not bucketed either way", () => {
  const { rows, undated } = bucket(READ.rows, "month", NOW);
  assert.deepEqual(undated.map((r) => r.goal_id), ["GOAL-2026-11-undated"]);
  assert.ok(!rows.some((r) => r.goal_id === "GOAL-2026-11-undated"));
  assert.equal(satisfiedAt({ oversight_timing: { voluntary_acceptance_span: { from: "not a date" } } }), null);
  assert.equal(satisfiedAt({}), null);

  assert.match(screen(), /1 goal carries no readable satisfaction time/);
  assert.match(screen(), /in no period rather than counted in this one/);
});

// verifies: B-eb93cbd4
test("the release period keeps every row the read returned, because the read was already scoped", () => {
  const { rows, undated } = bucket(READ.rows, "release", NOW);
  assert.equal(rows.length, 3);
  assert.equal(undated.length, 0);
});

// verifies: B-eb93cbd4
test("an unknown stored period falls back to the month, and bad rows do not throw", () => {
  assert.equal(emptyCostState({ period: "fortnight" }).period, "month");
  assert.equal(emptyCostState({ period: "week" }).period, "week");
  assert.equal(bucket(null, "month", NOW).rows.length, 0);
  assert.equal(bucket(READ.rows, "fortnight", NOW).spec.key, "month");
});

// verifies: B-eb93cbd4
test("the period buttons are the periods, the chosen one marked, and Release off until one is picked", () => {
  const html = screen({}, emptyCostState({ period: "week" }));
  for (const p of PERIODS) assert.match(html, new RegExp(`data-cost-period="${p.key}"`));
  assert.match(html, /class="period-seg on" data-cost-period="week"/);
  assert.match(html, /data-cost-period="release" disabled/);

  const picked = screen({}, emptyCostState({ period: "release" }), "REL-2026-09-bug-bash-mechanism");
  assert.match(picked, /Release REL-2026-09-bug-bash-mechanism/);
  assert.doesNotMatch(picked, /data-cost-period="release" disabled/);
});

// verifies: B-542e72db
test("a tile sums only what it has and counts what it does not", () => {
  const rows = [row("A"), row("B", { dollars: null, tokens: null })];
  const sums = money(rows);
  assert.equal(sums.amounts.get("USD"), 10);
  assert.equal(sums.unknown, 1);
  const tokens = tokenTotals(rows);
  assert.equal(tokens.total, 1500);
  assert.equal(tokens.unknown, 1);
});

// verifies: B-542e72db
test("several currencies are each shown, and no price at all says so", () => {
  const html = screen({ rows: [row("A", { dollars: { amounts: { USD: 2, EUR: 3 }, unpriced_lines: 1 } })] });
  assert.match(html, /\$2\.00/);
  assert.match(html, /EUR 3\.00/);
  assert.match(screen({ rows: [row("A", { dollars: { amounts: {}, unpriced_lines: 2 } })] }), /no price/);
});

// verifies: B-542e72db
test("a measure with no source reads unknown rather than zero", () => {
  assert.equal(readableMs(undefined), "unknown");
  assert.equal(readableCount(undefined), "unknown");
  assert.equal(readableMs(90000), "1.5m");
  assert.equal(readableMs(172800000), "2d");
  assert.equal(readableCount(2400000000), "2.4B");
  assert.equal(readableCount(950), "950");

  const html = screen({ rows: [row("A", { elapsed_to_last_satisfied_ms: null, dollars: null, tokens: null })] });
  assert.match(html, /unknown/);
  assert.match(html, /1 goal recorded none/);
  assert.match(html, /1 goals never reached it/);
});

// verifies: B-542e72db
test("price records that could not be read are named against the spend", () => {
  assert.match(screen({ unreadable_prices: ["prices/2026-10.json"] }), /1 price records could not be read/);
});

// verifies: B-a2debfa4
test("the role bar covers the listed goals only, and says so", () => {
  const state = emptyCostState({ roleRows: 2 });
  state.rolesStatus = "ready";
  state.roles.set("GOAL-2026-11-near", { ok: true, worker_tokens: { roles: [{ role: "coder", tokens: { input: 90, output: 10 } }] } });
  state.roles.set("GOAL-2026-11-old", { ok: true, worker_tokens: { roles: [{ role: "advisor", tokens: { input: 50 } }] } });
  const html = costScreen({ cost: { ...READ, rows: [row("GOAL-2026-11-near"), row("GOAL-2026-11-old")] }, goalList: READ.goalList }, state, null);
  assert.match(html, /coder/);
  assert.match(html, /this bar covers the 2 goals listed below — not the whole period/);
});

// verifies: B-a2debfa4
test("a role the usage records never named keeps its own segment", () => {
  const { segments, refused } = roleSegments([
    { ok: true, worker_tokens: { roles: [{ role: null, tokens: { input: 300 } }, { role: "coder", tokens: { input: 100 } }] } },
    { ok: false, code: "read_failed" },
  ]);
  assert.deepEqual(segments, [{ label: "role not recorded", value: 300 }, { label: "coder", value: 100 }]);
  assert.equal(refused, 1);
});

// verifies: B-a2debfa4
test("before the per-goal reads land the bar says it is reading, and a failure says the split is unknown", () => {
  assert.match(screen(), /Reading the role split for 1 goals… 0 of 1 in\./);
  const failed = emptyCostState();
  failed.rolesStatus = "failed";
  assert.match(screen({}, failed), /the role split is unknown/);
});

// verifies: B-a2debfa4
test("goals that recorded usage against no role at all say that, rather than showing an empty bar", () => {
  const state = emptyCostState();
  state.rolesStatus = "ready";
  state.roles.set("GOAL-2026-11-near", { ok: true, worker_tokens: { roles: [] } });
  assert.match(screen({}, state), /recorded usage against no role/);
});

// verifies: B-e1177298
test("the table is ordered by spend, and a goal with no price falls back to its tokens", () => {
  const rows = [
    row("A", { dollars: { amounts: { USD: 1 } } }),
    row("B", { dollars: { amounts: { USD: 9 } } }),
    row("C", { dollars: null, tokens: { input: 5 } }),
    row("D", { dollars: null, tokens: { input: 7 } }),
  ];
  assert.deepEqual(expensive(rows, 4).map((s) => s.row.goal_id), ["B", "A", "D", "C"]);
  assert.equal(expensive(rows, 2).length, 2);
});

// verifies: B-e1177298
test("each row links to its goal and carries the title the cost read does not", () => {
  const html = screen();
  assert.match(html, /href="#\/goal\/GOAL-2026-11-near"/);
  assert.match(html, /Build the Cost screen/);
  assert.match(html, /GOAL-2026-11-near/);
});

// verifies: B-e1177298
test("a period with nothing in it says so instead of drawing an empty table", () => {
  const html = screen({ rows: [] });
  assert.match(html, /No goal in this period has a cost sheet/);
  assert.match(html, /No goal in this period recorded a token count/);
});

// verifies: B-0df28351
test("a refused cost read shows the refusal, and an unread one says it was not read", () => {
  const refused = costScreen({ cost: { ok: false, code: "unknown_command", message: "no such read" } });
  assert.match(refused, /unknown_command/);
  assert.match(refused, /no such read/);
  assert.match(costScreen({}), /The cost sheet was not read/);
});

// verifies: B-0df28351
test("the screen names its scope and how many usage records stand behind it", () => {
  assert.match(screen(), /all goals · 56 usage records/);
  assert.match(screen({ usage_recorded: null }), /unknown usage records/);
});
