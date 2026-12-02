// Process designer: Rodney Willis
// The Cost screen (journey 5, "what did it cost?").
//
// One portfolio read carries the whole screen: `cost --all`, or
// `cost --release R` when a release is picked in the top bar. Both return a
// row per goal and one `totals` block, and both are expensive — 32s for all
// 273 goals here, 5s for a release — so the screen is paid for once and the
// Week / Month toggle re-buckets what is already in hand rather than reading
// again.
//
// The bucketing is done here because the portfolio read carries no date of
// its own. What it does carry per row is the satisfaction-to-acceptance span,
// and its `from` is the moment the goal was satisfied. That is the timestamp a
// week or a month is measured against. 18 of the 273 rows have no readable
// span; they are named as undated rather than dropped into or out of a bucket
// they were never placed in.
//
// The role split is the one thing the portfolio read does not carry: roles
// live on `cost --goal G` alone. Reading 273 of those would cost more than the
// screen is worth, so the bar covers exactly the goals in the table, fetched
// one read each after the first paint, and says so. A goal whose usage records
// carry no role shows as "role not recorded" — which, in this repository, is
// most of them, because most work never went through `gdd run`.
//
// Reads only. Nothing here records a price or a usage line.
import { escapeHtml } from "./render.js";

// governs: none
function refusal(code, message) {
  return `<div class="refusal"><p class="refusal-code">${escapeHtml(code || "refused")}</p>`
    + `<p>${escapeHtml(message || "the controller refused this read")}</p></div>`;
}

// governs: B-0df28351, B-eb93cbd4
export const PERIODS = [
  { key: "week", label: "This week", days: 7 },
  { key: "month", label: "This month", days: 30 },
  { key: "release", label: "Release", days: null },
];

/**
 * The state the screen keeps between renders, held by the shell so a
 * re-render after a lazy role read does not lose the chosen period.
 */
// governs: B-0df28351
export function emptyCostState({ period = "month", roleRows = 10 } = {}) {
  const known = PERIODS.some((p) => p.key === period);
  return {
    period: known ? period : "month",
    roleRows,
    roles: new Map(),
    rolesStatus: "idle",
  };
}

/** The satisfaction moment a row is bucketed by, or null when none is readable. */
// governs: B-eb93cbd4
export function satisfiedAt(row) {
  const span = row && row.oversight_timing && row.oversight_timing.voluntary_acceptance_span;
  if (!span || !span.from) return null;
  const at = Date.parse(span.from);
  return Number.isNaN(at) ? null : at;
}

/**
 * The rows a period covers, and the ones it could not place.
 *
 * The release period covers every row the read returned, because the read was
 * already scoped to that release — narrowing it again by date would answer a
 * different question than the one the toggle asks.
 */
// governs: B-eb93cbd4
export function bucket(rows, period, now) {
  const all = Array.isArray(rows) ? rows : [];
  const spec = PERIODS.find((p) => p.key === period) || PERIODS[1];
  if (spec.days === null) return { rows: all, undated: [], spec };
  const edge = (Number.isFinite(now) ? now : Date.now()) - (spec.days * 86400000);
  const inside = [];
  const undated = [];
  for (const row of all) {
    const at = satisfiedAt(row);
    if (at === null) undated.push(row);
    else if (at >= edge) inside.push(row);
  }
  return { rows: inside, undated, spec };
}

/** Every currency a set of rows priced, summed, with the unpriced lines counted. */
// governs: B-542e72db
export function money(rows) {
  const amounts = new Map();
  let unpriced = 0;
  let unknown = 0;
  for (const row of rows) {
    const dollars = row.dollars;
    if (!dollars) { unknown += 1; continue; }
    unpriced += dollars.unpriced_lines || 0;
    for (const [currency, value] of Object.entries(dollars.amounts || {})) {
      amounts.set(currency, (amounts.get(currency) || 0) + value);
    }
  }
  return { amounts, unpriced, unknown };
}

/** Token totals by type across a set of rows, plus the rows that had none. */
// governs: B-542e72db
export function tokenTotals(rows) {
  const byType = new Map();
  let unknown = 0;
  for (const row of rows) {
    if (!row.tokens) { unknown += 1; continue; }
    for (const [type, count] of Object.entries(row.tokens)) {
      byType.set(type, (byType.get(type) || 0) + (count || 0));
    }
  }
  let total = 0;
  for (const count of byType.values()) total += count;
  return { byType, total, unknown };
}

/** A whole number of milliseconds as the largest unit that stays readable. */
// governs: B-542e72db
export function readableMs(ms) {
  if (!Number.isFinite(ms)) return "unknown";
  const units = [["d", 86400000], ["h", 3600000], ["m", 60000], ["s", 1000]];
  for (const [suffix, size] of units) {
    if (ms >= size) return `${Math.round((ms / size) * 10) / 10}${suffix}`;
  }
  return `${Math.round(ms)}ms`;
}

/** A token count as a short magnitude, so a bar's legend stays one line. */
// governs: B-542e72db
export function readableCount(count) {
  if (!Number.isFinite(count)) return "unknown";
  if (count >= 1e9) return `${Math.round(count / 1e8) / 10}B`;
  if (count >= 1e6) return `${Math.round(count / 1e5) / 10}M`;
  if (count >= 1e3) return `${Math.round(count / 100) / 10}k`;
  return String(count);
}

/** Dollars as one line per currency, or the honest absence of a price. */
// governs: B-542e72db
function moneyLabel(sums) {
  const parts = [...sums.amounts.entries()].map(([currency, value]) => `${currency === "USD" ? "$" : `${currency} `}${value.toFixed(2)}`);
  return parts.length ? parts.join(" · ") : "no price";
}

/** A millisecond measure summed across rows, counting the rows that lacked it. */
// governs: B-542e72db
function msTotal(rows, field) {
  let total = 0;
  let unknown = 0;
  for (const row of rows) {
    const value = row[field];
    if (!Number.isFinite(value)) unknown += 1;
    else total += value;
  }
  return { total, unknown };
}

// governs: B-542e72db
function tile(label, value, note) {
  return `<div class="tile" data-help="cost-${label.toLowerCase().replace(/[^a-z]+/g, "-")}">
    <p class="tile-label">${escapeHtml(label)}</p>
    <p class="tile-value">${escapeHtml(value)}</p>
    <p class="tile-note">${escapeHtml(note)}</p>
  </div>`;
}

/**
 * A stacked bar. Each segment is sized by its share of the whole, and a
 * segment too thin to see is still listed in the legend beneath, so nothing
 * disappears for being small.
 */
// governs: B-a2debfa4
function stacked(segments) {
  const total = segments.reduce((sum, s) => sum + (s.value || 0), 0);
  if (!total) return { bar: "", legend: "", total: 0 };
  const bar = `<div class="cost-bar">${segments.filter((s) => s.value > 0).map((s, i) => `
    <span class="cost-bar-part tone-${i % 6}" style="width:${((s.value / total) * 100).toFixed(2)}%" title="${escapeHtml(`${s.label}: ${readableCount(s.value)}`)}"></span>`).join("")}</div>`;
  const legend = `<ul class="legend">${segments.map((s, i) => `
    <li><span class="swatch tone-${i % 6}"></span>${escapeHtml(s.label)} <code>${escapeHtml(readableCount(s.value))}</code>
      <span class="meta">${((s.value / total) * 100).toFixed(1)}%</span></li>`).join("")}</ul>`;
  return { bar, legend, total };
}

/**
 * Role segments across the goals the table lists, from one `cost --goal` read
 * each. A role the usage records never named is kept as its own segment rather
 * than folded into another role or dropped.
 */
// governs: B-a2debfa4
export function roleSegments(reads) {
  const byRole = new Map();
  let refused = 0;
  for (const read of reads) {
    if (!read || read.ok === false) { refused += 1; continue; }
    const roles = (read.worker_tokens || {}).roles || [];
    for (const entry of roles) {
      const label = entry.role || "role not recorded";
      const tokens = entry.tokens || {};
      let count = 0;
      for (const value of Object.values(tokens)) count += value || 0;
      byRole.set(label, (byRole.get(label) || 0) + count);
    }
  }
  const segments = [...byRole.entries()]
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value);
  return { segments, refused };
}

/** The goals in scope, most expensive first; a goal with no price sorts by tokens. */
// governs: B-e1177298
export function expensive(rows, limit) {
  const scored = rows.map((row) => {
    const amounts = (row.dollars || {}).amounts || {};
    let dollars = 0;
    for (const value of Object.values(amounts)) dollars += value;
    let tokens = 0;
    for (const value of Object.values(row.tokens || {})) tokens += value || 0;
    return { row, dollars, tokens };
  });
  scored.sort((a, b) => (b.dollars - a.dollars) || (b.tokens - a.tokens));
  return scored.slice(0, limit);
}

/**
 * A goal as the prototype draws it in this table: the title on its own line,
 * the identifier quiet underneath. `itemReference` renders the pair inline as
 * `title (ID)`, which is right everywhere else and wrong here — inline, a long
 * goal title wraps its identifier onto a second line mid-parenthesis and the
 * column loses its shape. The honesty rule it carries is kept: an unusable
 * title says so and names the read it came from, rather than showing the id
 * twice.
 */
// governs: B-e1177298
function goalCell(goalId, title) {
  const known = typeof title === "string" && title.trim();
  const label = known ? escapeHtml(title) : "Description unavailable";
  const gap = known ? "" : " — cost rows: no usable description in this response";
  return `<a href="#/goal/${encodeURIComponent(goalId)}">${label}</a>`
    + `<span class="meta"><code>${escapeHtml(goalId)}</code>${escapeHtml(gap)}</span>`;
}

// governs: B-e1177298
function table(scored, titles) {
  if (!scored.length) return `<p class="empty">No goal in this period has a cost sheet.</p>`;
  return `<table class="cost-table">
    <thead><tr><th>Goal</th><th>Spend</th><th>Tokens</th><th>To satisfied</th><th>Status</th></tr></thead>
    <tbody>${scored.map(({ row, dollars, tokens }) => `<tr>
      <td class="cost-goal">${goalCell(row.goal_id, titles.get(row.goal_id))}</td>
      <td><code>${escapeHtml(row.dollars ? (dollars ? `$${dollars.toFixed(2)}` : "no price") : "unknown")}</code></td>
      <td><code>${escapeHtml(row.tokens ? readableCount(tokens) : "unknown")}</code></td>
      <td><code>${escapeHtml(readableMs(row.elapsed_to_last_satisfied_ms))}</code></td>
      <td>${escapeHtml(row.status || "unknown")}</td>
    </tr>`).join("")}</tbody></table>`;
}

// governs: B-0df28351
function toggle(period, release) {
  return `<div class="period-bar" data-help="cost-period">${PERIODS.map((p) => {
    const label = p.key === "release" ? (release ? `Release ${release}` : "Release") : p.label;
    const off = p.key === "release" && !release;
    return `<button type="button" class="period-seg${p.key === period ? " on" : ""}" data-cost-period="${p.key}"${off ? " disabled" : ""}>${escapeHtml(label)}</button>`;
  }).join("")}</div>`;
}

/**
 * The whole screen. `data.cost` is the portfolio read, `data.goalList` the
 * titles the cost rows do not carry, and `state.roles` the per-goal reads the
 * role bar fills in afterwards.
 */
// governs: B-0df28351, B-eb93cbd4, B-542e72db, B-a2debfa4, B-e1177298
export function costScreen(data, state = emptyCostState(), release = null) {
  if (!data || !data.cost) return `<h1>Cost</h1><p class="empty">The cost sheet was not read.</p>`;
  const cost = data.cost;
  if (cost.ok === false) return `<h1>Cost</h1>${refusal(cost.code, cost.message)}`;

  const now = Date.parse(cost.now);
  const { rows, undated, spec } = bucket(cost.rows, state.period, now);
  const titles = new Map(((data.goalList || {}).goals || []).map((g) => [g.id, g.title]));

  const sums = money(rows);
  const tokens = tokenTotals(rows);
  const elapsed = msTotal(rows, "elapsed_to_last_satisfied_ms");
  const human = msTotal(rows, "human_wait_ms");
  const reviewer = msTotal(rows, "reviewer_wait_ms");

  const tiles = `<div class="tiles">
    ${tile("Spend", moneyLabel(sums), sums.unknown ? `${sums.unknown} of ${rows.length} goals have no cost sheet` : `${sums.unpriced} unpriced lines`)}
    ${tile("Tokens", readableCount(tokens.total), tokens.unknown ? `${tokens.unknown} ${tokens.unknown === 1 ? "goal" : "goals"} recorded none` : "every goal in scope recorded some")}
    ${tile("Goals", String(rows.length), `${escapeHtml(spec.label)}, by when each was satisfied`)}
    ${tile("To satisfied", readableMs(elapsed.total), elapsed.unknown ? `${elapsed.unknown} goals never reached it` : "summed across the period")}
    ${tile("Waiting on a person", readableMs(human.total), `reviewers waited ${readableMs(reviewer.total)}${reviewer.unknown ? `, ${reviewer.unknown} unknown` : ""}`)}
  </div>`;

  const typeBar = stacked([...tokens.byType.entries()].map(([label, value]) => ({ label, value })));
  const tokenSection = typeBar.total
    ? `<h2>Where the tokens went</h2>${typeBar.bar}${typeBar.legend}`
    : `<h2>Where the tokens went</h2><p class="empty">No goal in this period recorded a token count.</p>`;

  const scored = expensive(rows, state.roleRows);
  const reads = scored.map(({ row }) => state.roles.get(row.goal_id)).filter(Boolean);
  const roleBar = stacked(roleSegments(reads).segments);
  const roleNote = `<p class="meta">Roles live on the per-goal cost sheet, not the portfolio read, so this bar covers the ${scored.length} goals listed below — not the whole period.</p>`;
  let roleSection;
  if (!scored.length) roleSection = `<h2>By role</h2><p class="empty">No goal in this period has a cost sheet to split.</p>`;
  else if (state.rolesStatus === "failed") roleSection = `<h2>By role</h2><p class="meta">The per-goal cost sheets could not be read, so the role split is unknown.</p>`;
  else if (reads.length < scored.length) roleSection = `<h2>By role</h2><p class="meta">Reading the role split for ${scored.length} goals… ${reads.length} of ${scored.length} in.</p>`;
  else if (!roleBar.total) roleSection = `<h2>By role</h2><p class="empty">These goals recorded usage against no role: most work here never went through <code>gdd run</code>.</p>${roleNote}`;
  else roleSection = `<h2>By role</h2>${roleBar.bar}${roleBar.legend}${roleNote}`;

  const undatedNote = undated.length
    ? `<p class="meta">${undated.length} ${undated.length === 1 ? "goal carries" : "goals carry"} no readable satisfaction time, so ${undated.length === 1 ? "it is" : "they are"} in no period rather than counted in this one.</p>`
    : "";
  const unpriced = (cost.unreadable_prices || []).length
    ? `<p class="meta">${cost.unreadable_prices.length} price records could not be read; what they cover is missing from the spend above.</p>`
    : "";

  // The prototype puts the title, the period toggle and the scope note on one
  // line, and the token split beside the role split rather than under it. Two
  // half-width panels read as one answer to "where did it go"; stacked, the
  // role bar falls below the fold and nobody scrolls to it.
  return `<div class="screen-head">
      <h1>Cost</h1>
      ${toggle(state.period, release)}
      <p class="meta">${escapeHtml(cost.scope || "")} · ${escapeHtml(String(cost.usage_recorded ?? "unknown"))} usage records</p>
    </div>
    ${tiles}
    ${undatedNote}
    ${unpriced}
    <div class="cost-split">
      <section class="panel">${tokenSection}</section>
      <section class="panel">${roleSection}</section>
    </div>
    <h2>Most expensive goals</h2>
    ${table(scored, titles)}`;
}
