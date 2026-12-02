// Process designer: Rodney Willis
// A goal's cost sheet from what its own log already holds: elapsed time to
// its first and last satisfied, each work item's span, each decision's wait,
// and each certification round's reviewer wait, rung and tokens. Read only.
// A measure whose source is missing or unreadable is named under `unknown`,
// never printed as zero and never estimated.
import { basename } from "node:path";
import { ControllerError, existsSync, loadEvents, paths, readJson } from "./core.mjs";
import { literal } from "./presentation.mjs";
import { oversightTiming, priceInForce, readPrices, readUsageRecords } from "./usage.mjs";
import { describeRung, isServedRung, readModels, recordedRung, servedHarness } from "./models.mjs";
import { readTimestamp } from "./timestamp.mjs";
// governs: none
import { usageReader } from "./usage-readers.mjs";
export { readTimestamp } from "./timestamp.mjs";

/**
 * The one timestamp form the sheet reads: an RFC 3339 date-time with a zone,
 * as every controller event carries, each field in its calendar or clock
 * range. Anything else -- a date alone, a local time with no zone, a day the
 * month does not have, prose -- is not read, and the measure that needed it
 * is unknown.
 */

/**
 * Measures that need worker sessions: unknown, by name, until the usage
 * ledger holds what they are computed from. worker_tokens needs a usage
 * record for the goal; the three time measures need a read record that
 * carries time.
 */
// governs: B-a4c59b58
const LEDGER_MEASURES = {
  worker_tokens: "no usage ledger: worker tokens are not recorded",
  active_work: "no usage ledger: no worker session is recorded",
  blocked: "no usage ledger: no worker session is recorded",
  idle: "needs every worker session, and no usage ledger records them",
};
// governs: B-a4c59b58
const NO_RECORD_FOR_GOAL = "the usage ledger holds no record for this goal";
// governs: B-a4c59b58
const NO_TIMED_RECORD = "no usage record for this goal carries time";

/**
 * A rung in its recorded form: hosted -- provider, model and reasoning --
 * or served -- provider "served" or "local", format, endpoint and model, with reasoning
 * and api_key_env when present -- each a non-empty string. Anything else
 * is not a rung.
 */
// governs: B-26109b60
function readRung(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const text = (part) => typeof part === "string" && part.length > 0;
  if (isServedRung(value)) {
    const { provider, format, endpoint, model } = value;
    if (![format, endpoint, model].every(text)) return null;
    if (["reasoning", "api_key_env"].some((key) => key in value && !text(value[key]))) return null;
    return recordedRung(value);
  }
  const { provider, model, reasoning } = value;
  if (![provider, model, reasoning].every(text)) return null;
  return { provider, model, reasoning };
}

/**
 * A run's rung as a grouping key: every field the rung was recorded with, so
 * two local rungs that differ only in reasoning or api_key_env stay apart.
 */
// governs: B-421f0921
function rungKey(rung) {
  return JSON.stringify(["provider", "model", "reasoning", "format", "endpoint", "api_key_env"].map((key) => rung[key] ?? null));
}

/** A run's rung as text: describeRung, plus a local rung's reasoning and api_key_env when it has them. */
// governs: B-421f0921
function rungLabel(rung) {
  if (!rung) return "rung unknown";
  if (!isServedRung(rung)) return describeRung(rung);
  return [describeRung(rung), rung.reasoning ? `reasoning=${rung.reasoning}` : null, rung.api_key_env ? `api_key_env=${rung.api_key_env}` : null].filter(Boolean).join(" ");
}

// governs: B-26109b60
const readTokens = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);

/**
 * The cost sheet for one goal. `events` are the parsed log lines and
 * `eventErrors` the lines that did not parse; `nodes` is the graph's node
 * list; `now` the command's clock, for an open decision's age; `providers`
 * the described providers of `.gdd/models.json`, null when it could not be
 * read. Returns plain data; writes nothing.
 */
// governs: B-4f8fe7b3, B-8ae10b03, B-0369d457, B-26109b60, B-a4c59b58, B-5bd1287f, B-421f0921, B-880b6b07
// governs: B-26094854, B-f1785842, B-351761cb, B-7351557c
export function costSheet({ events, eventErrors = [], nodes, now, usage = null, prices = null, related = [], providers = {} }) {
  const unknown = [];
  const unreadable = eventErrors.map((error) => ({ source: `events.jsonl ${error.replace(/^event /, "")}`.replace(/:.*$/, ""), reason: error }));
  const timed = [];
  for (const event of events) {
    const ms = readTimestamp(event?.timestamp);
    if (ms === null) {
      unreadable.push({ source: String(event?.id ?? "an event with no id"), reason: `timestamp ${JSON.stringify(event?.timestamp ?? null)} does not parse` });
    }
    timed.push({ event, ms });
  }
  const eventName = (event) => `${event.type} ${event.id ?? "(no id)"}`;

  // Elapsed from goal.created to the first and the last goal.satisfied.
  const created = timed.find(({ event }) => event?.type === "goal.created");
  const satisfied = timed.filter(({ event }) => event?.type === "goal.satisfied");
  const elapsed = (measure, end) => {
    if (!created) { unknown.push({ measure, reason: "the log has no goal.created event" }); return null; }
    if (created.ms === null) { unknown.push({ measure, reason: `${eventName(created.event)} has a timestamp that does not parse` }); return null; }
    if (!end) { unknown.push({ measure, reason: "the goal has no goal.satisfied event" }); return null; }
    if (end.ms === null) { unknown.push({ measure, reason: `${eventName(end.event)} has a timestamp that does not parse` }); return null; }
    return { from: created.event.timestamp, to: end.event.timestamp, ms: end.ms - created.ms };
  };
  const elapsedFirst = elapsed("elapsed_to_first_satisfied", satisfied[0]);
  const elapsedLast = elapsed("elapsed_to_last_satisfied", satisfied.at(-1));

  // Each work item's span: its first work.started to its last work.completed.
  const workItems = nodes.filter((node) => node?.type === "work_item").map((node) => node.id);
  const work_item_span = workItems.map((nodeId) => {
    const mine = timed.filter(({ event }) => event?.payload?.node_id === nodeId);
    const start = mine.find(({ event }) => event.type === "work.started");
    const done = mine.filter(({ event }) => event.type === "work.completed").at(-1);
    const row = { node_id: nodeId, started_at: start?.event.timestamp ?? null, completed_at: done?.event.timestamp ?? null, ms: null };
    const missing = !start ? "no work.started event" : !done ? "no work.completed event"
      : start.ms === null ? `${eventName(start.event)} has a timestamp that does not parse`
        : done.ms === null ? `${eventName(done.event)} has a timestamp that does not parse` : null;
    if (missing) unknown.push({ measure: "work_item_span", subject: nodeId, reason: missing });
    else row.ms = done.ms - start.ms;
    return row;
  });

  // Each decision's wait: raised (created_at) to answered (attributes.answered_at).
  const decisions = [];
  let totalMs = 0;
  let totalKnown = true;
  let answered = 0;
  let open = 0;
  const nowMs = readTimestamp(now);
  for (const node of nodes.filter((item) => item?.type === "decision" && !item.attributes?.agent_resolution)) {
    const raisedMs = readTimestamp(node.created_at);
    const answeredValue = node.attributes?.answered_at;
    // Open or answered is decided by the answer alone, whatever created_at holds.
    const isOpen = answeredValue === undefined || answeredValue === null;
    if (raisedMs === null) {
      unreadable.push({ source: node.id, reason: `created_at ${JSON.stringify(node.created_at ?? null)} does not parse` });
    }
    if (isOpen) {
      open += 1;
      const ageMs = raisedMs === null || nowMs === null ? null : nowMs - raisedMs;
      if (ageMs === null) unknown.push({ measure: "human_wait_age", subject: node.id, reason: raisedMs === null ? `${node.id} has no readable created_at` : "the command's clock does not parse" });
      decisions.push({ decision_id: node.id, raised_at: node.created_at ?? null, open: true, age_ms: ageMs });
      continue;
    }
    answered += 1;
    const answeredMs = readTimestamp(answeredValue);
    if (answeredMs === null) {
      unreadable.push({ source: node.id, reason: `attributes.answered_at ${JSON.stringify(answeredValue)} does not parse` });
    }
    if (raisedMs === null || answeredMs === null) {
      unknown.push({ measure: "human_wait", subject: node.id, reason: `${node.id} has no readable ${raisedMs === null ? "created_at" : "attributes.answered_at"}` });
      decisions.push({ decision_id: node.id, raised_at: node.created_at ?? null, answered_at: answeredValue, ms: null });
      totalKnown = false;
      continue;
    }
    decisions.push({ decision_id: node.id, raised_at: node.created_at, answered_at: answeredValue, ms: answeredMs - raisedMs });
    totalMs += answeredMs - raisedMs;
  }
  if (!totalKnown) unknown.push({ measure: "human_wait_total", reason: "an answered decision's wait could not be computed" });
  const human_wait = { decisions, total_ms: totalKnown ? totalMs : null, answered, open };

  // Each certification round: the certify.started for its subject since that
  // subject's previous answer, to its certification.answered.
  const reviewer_rounds = [];
  const pendingStart = new Map();
  for (const entry of timed) {
    const { event } = entry;
    const subject = event?.payload?.subject_id;
    if (event?.type === "certify.started") { pendingStart.set(subject, entry); continue; }
    if (event?.type !== "certification.answered") continue;
    const start = pendingStart.get(subject);
    pendingStart.delete(subject);
    const label = `${subject} round ${event.payload.round}`;
    const rung = readRung(event.payload.rung);
    const tokens = readTokens(event.payload.tokens);
    const row = {
      subject_id: subject ?? null, round: event.payload.round ?? null, verdict: event.payload.verdict ?? null,
      started_at: start?.event.timestamp ?? null, answered_at: event.timestamp ?? null, reviewer_wait_ms: null, rung, tokens,
    };
    const waitMissing = !start ? "no certify.started event precedes it: the round predates the start event"
      : start.ms === null ? `${eventName(start.event)} has a timestamp that does not parse`
        : entry.ms === null ? `${eventName(event)} has a timestamp that does not parse` : null;
    if (waitMissing) unknown.push({ measure: "reviewer_wait", subject: label, reason: waitMissing });
    else row.reviewer_wait_ms = entry.ms - start.ms;
    if (tokens === null) {
      unknown.push({ measure: "reviewer_tokens", subject: label, reason: !("tokens" in event.payload) ? "the round predates tokens on certification.answered"
        : event.payload.tokens === null ? "the reviewer printed no token count" : `tokens ${JSON.stringify(event.payload.tokens)} is not a non-negative integer` });
    }
    if (rung === null) {
      unknown.push({ measure: "reviewer_rung", subject: label, reason: !("rung" in event.payload) ? "the round predates rung on certification.answered"
        : event.payload.rung === null ? "the reviewer did not say which rung answered" : "rung is not { provider, model, reasoning } nor a local rung" });
    }
    reviewer_rounds.push(row);
  }

  const runs = runSheet(timed, unknown);
  uncoveredRuns(runs.items, providers, unknown);
  const claims = { rejected: rejectedClaims(timed, nodes, unknown) };
  const findings = findingStances(nodes, unknown);

  const records = usage?.records || [];
  const timedRecords = records.filter((record) => Object.keys(record.time_ms).length > 0);
  const work = timedRecords.length ? workerTime(timedRecords) : null;
  const idleValue = work ? idleTime({ timed: timedRecords, elapsedLast, reviewer_rounds, decisions }) : null;
  for (const [measure, reason] of Object.entries(LEDGER_MEASURES)) {
    if (!usage?.ledger) { unknown.push({ measure, reason }); continue; }
    if (measure === "worker_tokens") { if (!records.length) unknown.push({ measure, reason: NO_RECORD_FOR_GOAL }); continue; }
    if (measure === "idle" && work) { if (typeof idleValue === "string") unknown.push({ measure, reason: idleValue }); continue; }
    if (!work) unknown.push({ measure, reason: records.length ? NO_TIMED_RECORD : NO_RECORD_FOR_GOAL });
  }
  for (const entry of usage?.unreadable || []) unreadable.push(entry);
  const priceEntries = prices?.entries || [];
  for (const entry of prices?.unreadable || []) unreadable.push(entry);
  const tokens = records.length ? tokenSheet(records, priceEntries, { runs }) : null;
  if (tokens) {
    unknown.push(...tokens.grain_unknown);
    delete tokens.grain_unknown;
  }
  if (tokens?.cache_rewrite === null && records.length)
    unknown.push({ measure: "cache_rewrite", reason: records.some((record) => record.provider === "claude" && record.source === "read")
      ? "read before re-writes were counted; re-read with usage backfill" : "no Claude read record" });
  const relatedLines = related.map((item) => ({
    kind: item.kind, id: item.id, goals_sharing: item.goals_sharing,
    tokens: item.records.length ? stripGrain(tokenSheet(item.records, priceEntries)) : null,
  }));
  for (const item of relatedLines) {
    if (!item.tokens) unknown.push({ measure: `${item.kind}_tokens`, subject: item.id, reason: `the usage ledger holds no record for this ${item.kind}` });
  }

  return {
    elapsed_to_first_satisfied: elapsedFirst,
    elapsed_to_last_satisfied: elapsedLast,
    work_item_span,
    human_wait: { ...human_wait, basis: "per-decision totals; overlapping waits are counted per decision" },
    reviewer_rounds,
    runs,
    claims,
    findings,
    worker_tokens: tokens,
    unpriced_lines: tokens ? unpricedModels(tokens.lines) : null,
    active_work: work ? { total_ms: work.active_ms, workers: work.workers } : null,
    blocked: work ? { total_ms: work.blocked_ms, floor: "only waits read fail-safe count; a poll written any other way counts as active work" } : null,
    idle: typeof idleValue === "number" ? { ms: idleValue } : null,
    time_by_class: work ? work.by_class : null,
    related: relatedLines,
    unknown,
    unreadable,
  };
}

/**
 * Each `gdd run` the goal's log holds, from its run.finished: role, node,
 * rung, status, duration and tokens; then the same totalled per work item
 * and per rung. A run.finished whose rung, duration or tokens do not read
 * counts its run and leaves that measure out of the total, never zero.
 */
// governs: B-421f0921
function runSheet(timed, unknown) {
  const items = [];
  for (const { event } of timed) {
    if (event?.type !== "run.finished") continue;
    const payload = event.payload || {};
    const label = payload.node ?? `${event.type} ${event.id ?? "(no id)"}`;
    for (const [field, measure] of [["duration_ms", "run_duration"], ["tokens", "run_tokens"]]) {
      if (readTokens(payload[field]) === null) unknown.push({ measure, subject: label, reason: `run.finished ${field} is missing or not a non-negative integer` });
    }
    items.push({
      role: typeof payload.role === "string" ? payload.role : null,
      node_id: typeof payload.node === "string" ? payload.node : null,
      rung: readRung(payload.rung),
      status: typeof payload.status === "string" ? payload.status : null,
      duration_ms: readTokens(payload.duration_ms),
      tokens: readTokens(payload.tokens),
      finished_at: event.timestamp ?? null,
    });
  }
  const total = (key, label, rows) => {
    const groups = new Map();
    for (const item of rows) {
      const id = key(item);
      if (!groups.has(id)) groups.set(id, { [label]: label === "rung" ? item.rung : item.node_id, runs: 0, duration_ms: null, tokens: null });
      const group = groups.get(id);
      group.runs += 1;
      if (item.duration_ms !== null) group.duration_ms = (group.duration_ms ?? 0) + item.duration_ms;
      if (item.tokens !== null) group.tokens = (group.tokens ?? 0) + item.tokens;
    }
    return [...groups.values()];
  };
  return {
    items,
    by_node: total((item) => item.node_id, "node_id", items),
    by_rung: total((item) => (item.rung ? rungKey(item.rung) : null), "rung", items),
  };
}

/**
 * Names, once per node and harness, each run whose rung's harness has no
 * usage reader: copilot, a described provider whose usage is none, a
 * provider `.gdd/models.json` does not describe, or any provider when that
 * file could not be read. Such a run's tokens are unknown, never zero. A
 * run whose rung does not read is already counted under rung unknown.
 */
// governs: B-351761cb
function uncoveredRuns(items, providers, unknown) {
  const seen = new Set();
  for (const item of items) {
    if (!item.rung || usageReader(item.rung, providers ?? {})) continue;
    const harness = isServedRung(item.rung) ? servedHarness(item.rung) : item.rung.provider;
    const subject = item.node_id ?? "goal";
    const key = JSON.stringify([subject, harness]);
    if (seen.has(key)) continue;
    seen.add(key);
    const description = providers && Object.hasOwn(providers, harness) ? providers[harness] : null;
    const reason = harness === "copilot" ? "the copilot harness writes no session record that carries tokens or a model name, so nothing reads this run's usage"
      : isServedRung(item.rung) ? `harness ${harness} has no usage reader`
        : providers === null ? `.gdd/models.json could not be read, so the usage reader of provider ${harness} is not known`
          : description ? `described provider ${harness} declares usage ${description.usage ?? "none"}, so nothing reads this run's usage`
            : `provider ${harness} is not described in .gdd/models.json, so no usage reader is known for it`;
    unknown.push({ measure: "run_usage", subject, harness, reason });
  }
}

/** The goal's token lines with no price in force, totalled by provider and model: never counted as free. */
// governs: B-7351557c
function unpricedModels(lines) {
  const groups = new Map();
  for (const line of lines) {
    if (line.price) continue;
    const key = JSON.stringify([line.provider, line.model]);
    if (!groups.has(key)) groups.set(key, { provider: line.provider, model: line.model, lines: 0, tokens: {} });
    const group = groups.get(key);
    group.lines += 1;
    addTo(group.tokens, line.type, line.count);
  }
  return [...groups.values()];
}

/**
 * Every work-item claim a certifier rejected: one entry per answered round
 * per work item whose bound `criterion_claim` (scope `in`, not provisional)
 * names an id the round marked NOT MET, under the rung of that item's latest
 * `coder` run.finished before the round, grouped on the fields
 * `runs.by_rung` groups on. A rung that does not read, or an item with no
 * coder run before the round, is `unknown`, never dropped; a `not_met` that
 * is not a list is named unknown and yields no entry. Derived, never stored.
 */
// governs: B-f1785842
function rejectedClaims(timed, nodes, unknown) {
  const claimants = new Map();
  for (const node of nodes) {
    const claim = node?.type === "work_item" ? node.attributes?.criterion_claim : null;
    if (!claim || typeof claim !== "object" || claim.scope !== "in" || claim.provisional !== undefined || typeof claim.criterion !== "string") continue;
    if (!claimants.has(claim.criterion)) claimants.set(claim.criterion, []);
    claimants.get(claim.criterion).push(node.id);
  }
  const entries = [];
  const latestCoder = new Map();
  for (const { event } of timed) {
    const payload = event?.payload || {};
    if (event?.type === "run.finished" && payload.role === "coder" && typeof payload.node === "string") { latestCoder.set(payload.node, payload); continue; }
    if (event?.type !== "certification.answered") continue;
    const label = `${payload.subject_id ?? "(no subject)"} round ${payload.round ?? "?"}`;
    if (payload.not_met === undefined) continue;
    if (!Array.isArray(payload.not_met)) { unknown.push({ measure: "rejected_claims", subject: label, reason: "not_met is not a list of ids" }); continue; }
    for (const criterion of new Set(payload.not_met)) {
      for (const workItem of claimants.get(criterion) || []) {
        const run = latestCoder.get(workItem);
        const rung = run ? readRung(run.rung) : null;
        if (rung === null) {
          unknown.push({ measure: "rejected_claim_rung", subject: `${workItem} round ${payload.round ?? "?"}`,
            reason: run ? "the coder run.finished rung does not read" : `no coder run.finished for ${workItem} precedes ${label}` });
        }
        entries.push({ work_item: workItem, criterion, subject_id: payload.subject_id ?? null, round: payload.round ?? null, rung: rung ?? "unknown", kind: "claim_not_met" });
      }
    }
  }
  const groups = new Map();
  for (const entry of entries) {
    const key = entry.rung === "unknown" ? "unknown" : rungKey(entry.rung);
    if (!groups.has(key)) groups.set(key, { rung: entry.rung, kind: entry.kind, count: 0 });
    groups.get(key).count += 1;
  }
  return { total: entries.length, by_rung: [...groups.values()], entries };
}

/**
 * The findings whose recorder set aside the controller's computed blocking
 * (`overridden`) or blocked where it computed none (`escalated`), each
 * counted by the model of the producer `finding add` stamped:
 * `coordinator` for a null producer, `unknown` for a producer whose rung
 * does not read. A finding with no `blocking_claim`, or an `agreed` one, is
 * in neither count. No penalty is attached to either number.
 */
// governs: B-f1785842
function findingStances(nodes, unknown) {
  const counts = { overridden: Object.create(null), escalated: Object.create(null) };
  for (const node of nodes) {
    const claim = node?.type === "finding" ? node.attributes?.blocking_claim : null;
    if (!claim || typeof claim !== "object" || Array.isArray(claim)) continue;
    if (claim.agreement !== "overridden" && claim.agreement !== "escalated") continue;
    let model = "coordinator";
    if (claim.producer !== null) {
      const rung = claim.producer && typeof claim.producer === "object" ? readRung(claim.producer.rung) : null;
      model = rung ? rung.model : "unknown";
      if (!rung) unknown.push({ measure: `${claim.agreement}_model`, subject: node.id, reason: "blocking_claim.producer has no rung that reads" });
    }
    addTo(counts[claim.agreement], model, 1);
  }
  const present = (counter) => ({ total: Object.values(counter).reduce((sum, count) => sum + count, 0), by_model: Object.entries(counter).map(([model, count]) => ({ model, count })) });
  return { overridden: present(counts.overridden), escalated: present(counts.escalated) };
}

/** Adds `count` under `key` of a plain counter object. */
// governs: none
function addTo(target, key, count) {
  target[key] = (target[key] || 0) + count;
}

/** A currency amount rounded to millionths for printing; sums are kept unrounded. */
// governs: none
const money = (value) => Math.round(value * 1e6) / 1e6;

/**
 * The role a record is reported under. A record that names a role keeps it.
 * A record that does not is the one role whose `run.finished` window holds
 * the record's midpoint and whose rung is that record's provider and model
 * (a local rung matches on the window alone). Several roles, or none, stay
 * unknown. Tokens of an unknown role are still counted.
 */
// governs: B-351761cb
function joinedRole(record, runs) {
  if (typeof record.role === "string") return record.role;
  const start = readTimestamp(record.started_at);
  const end = readTimestamp(record.ended_at);
  if (start === null || end === null) return null;
  const mid = start + (end - start) / 2;
  const matches = (runs?.items || []).filter((run) => {
    if (run.duration_ms === null || !run.finished_at || typeof run.role !== "string") return false;
    const finished = readTimestamp(run.finished_at);
    if (finished === null) return false;
    const began = finished - run.duration_ms;
    if (mid < began || mid > finished) return false;
    if (!run.rung || isServedRung(run.rung)) return true;
    return run.rung.provider === record.provider && run.rung.model === record.model
      && (run.rung.reasoning == null || record.reasoning == null || run.rung.reasoning === record.reasoning);
  });
  const roles = new Set(matches.map((run) => run.role));
  return roles.size === 1 ? [...roles][0] : null;
}

/** Dollars for one token object, priced at `endedAt` against the record's provider and model. No price is not free. */
// governs: B-351761cb, B-7351557c
function priceTokens(record, tokens, endedAt, priceEntries) {
  const endedMs = readTimestamp(endedAt);
  const amounts = {};
  let priced = 0;
  let unpriced = 0;
  for (const [type, count] of Object.entries(tokens || {})) {
    const entry = endedMs === null ? null : priceInForce(priceEntries, { provider: record.provider, model: record.model, type, endedMs });
    if (!entry) { unpriced += 1; continue; }
    priced += 1;
    amounts[entry.currency] = (amounts[entry.currency] || 0) + (count * entry.per_million) / 1e6;
  }
  return { amounts, priced_lines: priced, unpriced_lines: unpriced };
}

// governs: none
function addDollars(target, next) {
  for (const [currency, amount] of Object.entries(next.amounts)) target.amounts[currency] = (target.amounts[currency] || 0) + amount;
  target.priced_lines += next.priced_lines;
  target.unpriced_lines += next.unpriced_lines;
}

// governs: none
function addTokenCounts(target, tokens) {
  for (const [type, count] of Object.entries(tokens || {})) target[type] = (target[type] || 0) + count;
}

/**
 * Tokens, dollars and time over records of one role or one rung. Each record
 * is priced at its own end. Time sums the classes a record measured; a record
 * with no time leaves that portion unknown and is never added as zero.
 */
// governs: B-351761cb
function foldUsage(records, priceEntries) {
  const tokens = {};
  const dollars = { amounts: {}, priced_lines: 0, unpriced_lines: 0 };
  let timeMs = null;
  let timeUnknown = false;
  let turns = 0;
  let turnsUnknown = 0;
  for (const record of records) {
    addTokenCounts(tokens, record.tokens);
    addDollars(dollars, priceTokens(record, record.tokens, record.ended_at, priceEntries));
    const classes = Object.values(record.time_ms || {});
    if (!classes.length) timeUnknown = true;
    else timeMs = (timeMs ?? 0) + classes.reduce((sum, value) => sum + value, 0);
    if (Array.isArray(record.turn_lines) && record.turn_lines.length) turns += record.turn_lines.length;
    else if (record.turns === 1) turns += 1;
    else turnsUnknown += 1;
  }
  return { tokens, dollars, time_ms: timeMs, time_unknown: timeUnknown, turns, turns_unknown: turnsUnknown };
}

/**
 * Per-role, per-rung and per-turn views of the same records. `by_role` stays
 * a count by the role the record stored. `roles` and `turns` use `joinedRole`.
 * A record with no `turn_lines` whose `turns` is not 1 contributes no turn
 * line; its tokens stay on the role, the rung and the goal.
 */
// governs: B-351761cb, B-4a1e4758
function usageBreakdown(records, priceEntries, runs) {
  const byRole = new Map();
  const byRung = new Map();
  const lines = [];
  let unknownRecords = 0;
  let roleUnknown = false;
  for (const record of records) {
    const role = joinedRole(record, runs);
    if (role === null) roleUnknown = true;
    const roleKey = role ?? "";
    if (!byRole.has(roleKey)) byRole.set(roleKey, { role, rows: [] });
    byRole.get(roleKey).rows.push(record);
    const key = JSON.stringify([record.provider, record.model, record.reasoning ?? null]);
    if (!byRung.has(key)) byRung.set(key, { provider: record.provider, model: record.model, reasoning: record.reasoning ?? null, rows: [] });
    byRung.get(key).rows.push(record);
    const identity = { role, provider: record.provider, model: record.model, reasoning: record.reasoning ?? null, node_id: record.node_id ?? null, round: record.round ?? null };
    if (Array.isArray(record.turn_lines) && record.turn_lines.length) {
      for (const line of record.turn_lines) {
        lines.push({
          ...identity, n: line.n, tokens: line.tokens,
          dollars: priceTokens(record, line.tokens, line.ended_at || record.ended_at, priceEntries),
          duration_ms: Number.isSafeInteger(line.duration_ms) ? line.duration_ms : null,
          started_at: line.started_at, ended_at: line.ended_at,
        });
      }
    } else if (record.turns === 1) {
      const classes = Object.values(record.time_ms || {});
      lines.push({
        ...identity, n: 1, tokens: record.tokens,
        dollars: priceTokens(record, record.tokens, record.ended_at, priceEntries),
        duration_ms: classes.length ? classes.reduce((sum, value) => sum + value, 0) : null,
        started_at: record.started_at, ended_at: record.ended_at,
      });
    } else unknownRecords += 1;
  }
  const present = (row) => {
    const folded = foldUsage(row.rows, priceEntries);
    const { rows, ...rest } = row;
    return { ...rest, ...folded };
  };
  // A role's dollars are the fold of its own priced lines, so the two cannot disagree.
  const presentRole = (row) => {
    const lines = pricedLines(row.rows, priceEntries);
    return { ...present(row), lines, dollars: foldLines(lines) };
  };
  const grain_unknown = [];
  if (unknownRecords > 0) grain_unknown.push({ measure: "turn_tokens", reason: `${unknownRecords} usage record(s) have no per-turn lines; re-read the session` });
  if (roleUnknown) grain_unknown.push({ measure: "role_tokens", reason: "a usage record names no role and does not fall inside exactly one run of one role" });
  return {
    roles: [...byRole.values()].map(presentRole),
    rungs: [...byRung.values()].map(present),
    turns: { lines, unknown_records: unknownRecords },
    grain_unknown,
  };
}

/**
 * Counts by provider, model, reasoning, type and source, each line priced by
 * the one price entry in force at its records' end (a line per entry used, or
 * one line with `price` and `amount` null when none is in force).
 */
// governs: B-7351557c, B-4a1e4758
function pricedLines(records, priceEntries) {
  const lines = new Map();
  for (const record of records) {
    const endedMs = readTimestamp(record.ended_at);
    for (const [type, count] of Object.entries(record.tokens)) {
      const entry = endedMs === null ? null : priceInForce(priceEntries, { provider: record.provider, model: record.model, type, endedMs });
      const lineKey = JSON.stringify([record.provider, record.model, record.reasoning, type, record.source, entry ? priceEntries.indexOf(entry) : null]);
      if (!lines.has(lineKey)) {
        lines.set(lineKey, {
          provider: record.provider, model: record.model, reasoning: record.reasoning, type, source: record.source, count: 0,
          price: entry ? { per_million: entry.per_million, currency: entry.currency, effective_from: entry.effective_from } : null,
          amount: entry ? 0 : null,
        });
      }
      const line = lines.get(lineKey);
      line.count += count;
      if (entry) line.amount += (count * entry.per_million) / 1e6;
    }
  }
  return [...lines.values()];
}

/** The dollar total of priced lines per currency, with the number of lines priced and left out. */
// governs: B-7351557c, B-4a1e4758
function foldLines(lines) {
  const amounts = {};
  for (const line of lines) if (line.price) amounts[line.price.currency] = (amounts[line.price.currency] || 0) + line.amount;
  const unpriced = lines.filter((line) => !line.price).length;
  return { amounts, priced_lines: lines.length - unpriced, unpriced_lines: unpriced };
}

/**
 * A subject's tokens from its usage records: counts by provider, model,
 * reasoning, type and source, each line priced by the one price entry in
 * force at its records' end (a line per entry used, or one line with no
 * price); counts by role and by work item and round; read and reported
 * totalled apart; and the dollar total per currency with the number of
 * lines it leaves out. `roles`, `rungs` and `turns` repeat those counts
 * with time and dollars at each grain. Counts come from the records;
 * amounts are computed here and stored nowhere.
 */
// governs: B-7351557c, B-65f59e2d, B-880b6b07, B-351761cb, B-4a1e4758
export function tokenSheet(records, priceEntries, { runs = null } = {}) {
  const byRole = new Map();
  const byNode = new Map();
  const totals = { read: {}, reported: {} };
  const counts = { read: 0, reported: 0 };
  const claudeReads = records.filter((record) => record.provider === "claude" && record.source === "read");
  const rewriteLines = new Map();
  const rewriteAll = { cache_write_5m: {}, cache_write_1h: {} };
  const rewriteTotals = { cache_write_5m: 0, cache_write_1h: 0, unjudged: 0 };
  let recordsWithoutRewrite = 0;
  for (const record of records) {
    if (record.provider === "claude" && record.source === "read") {
      if (!record.cache_rewrite) recordsWithoutRewrite += 1;
      else {
        for (const type of ["cache_write_5m", "cache_write_1h", "unjudged"]) rewriteTotals[type] += record.cache_rewrite[type] ?? 0;
        for (const type of ["cache_write_5m", "cache_write_1h"]) {
          const endedMs = readTimestamp(record.ended_at);
          const entry = endedMs === null ? null : priceInForce(priceEntries, { provider: record.provider, model: record.model, type, endedMs });
          if (entry && type in record.tokens) rewriteAll[type][entry.currency] = (rewriteAll[type][entry.currency] || 0) + record.tokens[type] * entry.per_million / 1e6;
          if (!(type in record.cache_rewrite)) continue;
          const key = JSON.stringify([record.model, record.reasoning, type, entry ? priceEntries.indexOf(entry) : null]);
          if (!rewriteLines.has(key)) rewriteLines.set(key, { provider: record.provider, model: record.model, reasoning: record.reasoning, type, count: 0,
            price: entry ? { per_million: entry.per_million, currency: entry.currency, effective_from: entry.effective_from } : null, amount: entry ? 0 : null });
          const line = rewriteLines.get(key);
          line.count += record.cache_rewrite[type];
          if (entry) line.amount += record.cache_rewrite[type] * entry.per_million / 1e6;
        }
      }
    }
    counts[record.source] += 1;
    for (const [type, count] of Object.entries(record.tokens)) {
      addTo(totals[record.source], type, count);
      const roleKey = JSON.stringify([record.role, record.source, type]);
      if (!byRole.has(roleKey)) byRole.set(roleKey, { role: record.role, source: record.source, type, count: 0 });
      byRole.get(roleKey).count += count;
      const nodeKey = JSON.stringify([record.node_id, record.round, record.source, type]);
      if (!byNode.has(nodeKey)) byNode.set(nodeKey, { node_id: record.node_id, round: record.round, source: record.source, type, count: 0 });
      byNode.get(nodeKey).count += count;
    }
  }
  // A type some records of a provider's model give and others of the same
  // model do not is unknown for the others: their count of it is missing,
  // not zero. Providers report different types (Claude splits cache writes
  // by lifetime, Codex does not), so one model's types say nothing of another's.
  const missing = { read: {}, reported: {} };
  const byModel = new Map();
  for (const record of records) {
    const key = JSON.stringify([record.source, record.provider, record.model]);
    if (!byModel.has(key)) byModel.set(key, []);
    byModel.get(key).push(record);
  }
  for (const group of byModel.values()) {
    const given = new Set(group.flatMap((record) => Object.keys(record.tokens)));
    for (const type of given) {
      // A record lacking the type, or one whose own total of it is partial.
      const lacking = group.filter((record) => !(type in record.tokens) || record.tokens_missing?.[type]).length;
      if (lacking) missing[group[0].source][type] = (missing[group[0].source][type] || 0) + lacking;
    }
  }
  const lineList = pricedLines(records, priceEntries);
  const breakdown = usageBreakdown(records, priceEntries, runs);
  const rewriteLineList = [...rewriteLines.values()];
  const rewriteAmounts = {};
  const byType = {};
  for (const type of ["cache_write_5m", "cache_write_1h"]) {
    const rewrite = {};
    for (const line of rewriteLineList.filter((item) => item.type === type && item.price)) {
      rewrite[line.price.currency] = (rewrite[line.price.currency] || 0) + line.amount;
      rewriteAmounts[line.price.currency] = (rewriteAmounts[line.price.currency] || 0) + line.amount;
    }
    byType[type] = { rewrite, all: rewriteAll[type] };
  }
  return {
    records: counts,
    lines: lineList,
    by_role: [...byRole.values()],
    by_node: [...byNode.values()],
    totals,
    missing,
    dollars: foldLines(lineList),
    roles: breakdown.roles,
    rungs: breakdown.rungs,
    turns: breakdown.turns,
    grain_unknown: breakdown.grain_unknown,
    cache_rewrite: !claudeReads.length || recordsWithoutRewrite === claudeReads.length ? null : {
      lines: rewriteLineList, totals: rewriteTotals, records_without: recordsWithoutRewrite,
      dollars: { amounts: rewriteAmounts, priced_lines: rewriteLineList.length - rewriteLineList.filter((line) => !line.price).length,
        unpriced_lines: rewriteLineList.filter((line) => !line.price).length }, by_type: byType,
    },
  };
}

/** Drops the grain notes `costSheet` copies onto `unknown`, so a related subject does not carry them twice. */
// governs: none
function stripGrain(tokens) {
  delete tokens.grain_unknown;
  return tokens;
}

/**
 * One row of a release or repository sheet: the goal's elapsed time, its
 * waits, its tokens by type and its dollar amounts, each null when the
 * goal's sheet could not compute it.
 */
// governs: B-6040138b, B-880b6b07
export function costRow(sheet) {
  const reviewerKnown = sheet.reviewer_rounds.every((row) => row.reviewer_wait_ms !== null);
  const tokens = sheet.worker_tokens;
  const byType = tokens ? Object.fromEntries(TOKEN_TYPE_ORDER.map((type) => [type, (tokens.totals.read[type] ?? 0) + (tokens.totals.reported[type] ?? 0)]).filter(([type]) => type in tokens.totals.read || type in tokens.totals.reported)) : null;
  return {
    goal_id: sheet.goal_id,
    status: sheet.status,
    oversight_timing: sheet.oversight_timing ?? null,
    elapsed_to_last_satisfied_ms: sheet.elapsed_to_last_satisfied?.ms ?? null,
    human_wait_ms: sheet.human_wait.total_ms,
    reviewer_wait_ms: reviewerKnown ? sheet.reviewer_rounds.reduce((sum, row) => sum + row.reviewer_wait_ms, 0) : null,
    tokens: byType,
    // The same counts with read and reported apart, as the goal sheet keeps them.
    tokens_by_source: tokens ? tokens.totals : null,
    // Records that lack a type the goal's other records give: that type's total is partial.
    tokens_missing: tokens ? Object.fromEntries(TOKEN_TYPE_ORDER.map((type) => [type, (tokens.missing.read[type] ?? 0) + (tokens.missing.reported[type] ?? 0)]).filter(([, n]) => n > 0)) : null,
    dollars: tokens ? tokens.dollars : null,
    cache_rewrite_tokens: tokens?.cache_rewrite ? { ...tokens.cache_rewrite.totals, records_without: tokens.cache_rewrite.records_without } : null,
    cache_rewrite_dollars: tokens?.cache_rewrite ? { ...tokens.cache_rewrite.dollars, by_type: tokens.cache_rewrite.by_type,
      partial: tokens.cache_rewrite.records_without > 0 || tokens.cache_rewrite.totals.unjudged > 0 } : null,
    unknown: sheet.unknown.length,
  };
}

// governs: none
const TOKEN_TYPE_ORDER = ["input", "cache_read", "cache_write_5m", "cache_write_1h", "cache_write", "output", "reasoning"];

/**
 * Column totals over rows: each column sums the rows that know it and counts
 * the rows that do not under `unknown`; an unknown is never added as zero.
 */
// governs: B-6040138b, B-880b6b07
export function costTotals(rows) {
  const column = (pick) => {
    const known = rows.map(pick).filter((value) => value !== null);
    return { total: known.reduce((sum, value) => sum + value, 0), known: known.length, unknown: rows.length - known.length };
  };
  const tokens = {};
  for (const type of TOKEN_TYPE_ORDER) {
    const known = rows.filter((row) => row.tokens && type in row.tokens);
    if (known.length) {
      tokens[type] = { total: known.reduce((sum, row) => sum + row.tokens[type], 0), known: known.length, unknown: rows.length - known.length,
        partial: known.filter((row) => row.tokens_missing?.[type]).length };
    }
  }
  const amounts = {};
  let unpriced = 0;
  const rewriteTokens = { cache_write_5m: 0, cache_write_1h: 0, unjudged: 0 };
  const rewriteAmounts = {};
  const rewriteByType = Object.fromEntries(["cache_write_5m", "cache_write_1h"].map((type) => [type, { rewrite: {}, all: {} }]));
  let rewriteUnpriced = 0;
  let rewritePartial = 0;
  for (const row of rows) {
    if (row.cache_rewrite_tokens) {
      for (const type of Object.keys(rewriteTokens)) rewriteTokens[type] += row.cache_rewrite_tokens[type] ?? 0;
      if (row.cache_rewrite_dollars.partial) rewritePartial += 1;
      rewriteUnpriced += row.cache_rewrite_dollars.unpriced_lines;
      for (const [currency, amount] of Object.entries(row.cache_rewrite_dollars.amounts)) rewriteAmounts[currency] = (rewriteAmounts[currency] || 0) + amount;
      for (const type of Object.keys(rewriteByType)) for (const part of ["rewrite", "all"])
        for (const [currency, amount] of Object.entries(row.cache_rewrite_dollars.by_type[type][part]))
          rewriteByType[type][part][currency] = (rewriteByType[type][part][currency] || 0) + amount;
    }
    if (!row.dollars) continue;
    unpriced += row.dollars.unpriced_lines;
    for (const [currency, amount] of Object.entries(row.dollars.amounts)) amounts[currency] = (amounts[currency] || 0) + amount;
  }
  return {
    goals: rows.length,
    elapsed_to_last_satisfied_ms: column((row) => row.elapsed_to_last_satisfied_ms),
    human_wait_ms: column((row) => row.human_wait_ms),
    reviewer_wait_ms: column((row) => row.reviewer_wait_ms),
    tokens: { by_type: tokens, unknown: rows.filter((row) => !row.tokens).length, by_source: sourceTotals(rows) },
    dollars: { amounts, unpriced_lines: unpriced, unknown: rows.filter((row) => !row.dollars).length },
    cache_rewrite: { tokens: rewriteTokens, dollars: { amounts: rewriteAmounts, unpriced_lines: rewriteUnpriced, by_type: rewriteByType },
      unknown: rows.filter((row) => !row.cache_rewrite_tokens).length, partial: rewritePartial },
  };
}

/**
 * Whole hours, minutes and seconds for a duration, for the text sheet. A
 * negative value is its absolute value with one leading minus, so each group
 * stays non-negative.
 */
// governs: B-855bc18c
export function duration(ms) {
  const rounded = Math.round(ms / 1000);
  const sign = rounded < 0 ? "-" : "";
  const seconds = Math.abs(rounded);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${sign}${hours}h${String(minutes).padStart(2, "0")}m${String(seconds % 60).padStart(2, "0")}s`;
}

/** The sheet as plain lines for `--text`: each measure under its name, unknown where it is. */
// governs: B-a4c59b58, B-0369d457, B-855bc18c, B-26109b60, B-421f0921, B-880b6b07
// governs: B-26094854
// governs: B-1d2d9ff1, B-f1785842
export function renderCostSheet(sheet, reference = id => id) {
  const ref = id => /^(?:GOAL|IDEA|REL|SC|CON|WORK|EVD|FIND|DEC|SESSION|B|O|ENV|EVT)-[A-Za-z0-9-]+$/.test(id || "") ? reference(id, sheet.goal_id) : id;
  const lines = [`Cost sheet: ${ref(sheet.goal_id)} (${sheet.status})`, ""];
  const show = (name, value) => lines.push(`${name.padEnd(28)} ${value}`);
  show("elapsed_to_first_satisfied", sheet.elapsed_to_first_satisfied ? duration(sheet.elapsed_to_first_satisfied.ms) : "unknown");
  show("elapsed_to_last_satisfied", sheet.elapsed_to_last_satisfied ? duration(sheet.elapsed_to_last_satisfied.ms) : "unknown");
  for (const row of sheet.work_item_span) show(`work_item_span ${ref(row.node_id)}`, row.ms === null ? "unknown" : duration(row.ms));
  for (const row of sheet.human_wait.decisions) {
    const raised = row.raised_at ?? "unknown";
    show(`human_wait ${ref(row.decision_id)}`, row.open ? `${raised} -> open, age ${row.age_ms === null ? "unknown" : duration(row.age_ms)}`
      : `${raised} -> ${row.answered_at ?? "unknown"} = ${row.ms === null ? "unknown" : duration(row.ms)}`);
  }
  show("human_wait basis", "per-decision totals; not the union of waits");
  const oversight = sheet.oversight_timing;
  show("checkpoint_wait", oversight?.checkpoint_wait ? duration(oversight.checkpoint_wait.total_ms) : "unknown");
  show("voluntary_acceptance_span", oversight?.voluntary_acceptance_span ? `${duration(oversight.voluntary_acceptance_span.ms)}${oversight.voluntary_acceptance_span.open ? " (available, open)" : ""}` : "unknown");
  for (const entry of oversight?.unknown || []) show(entry.measure, `unknown: ${entry.reason}`);
  show("worker time basis", "per-worker sums; parallel workers can exceed wall time");
  show("human_wait total", sheet.human_wait.total_ms === null ? "unknown" : `${duration(sheet.human_wait.total_ms)} over ${sheet.human_wait.answered} answered`);
  for (const row of sheet.reviewer_rounds) {
    const rung = rungLabel(row.rung);
    const tokens = row.tokens === null ? "tokens unknown" : `${row.tokens} tokens`;
    show(`reviewer ${ref(row.subject_id)} round ${row.round}`, `${row.verdict}, wait ${row.reviewer_wait_ms === null ? "unknown" : duration(row.reviewer_wait_ms)}, ${rung}, ${tokens}`);
  }
  const tokensText = (n) => (n === null ? "tokens unknown" : `${n} tokens`);
  for (const row of sheet.runs?.items || []) {
    show(`run ${row.role ?? "?"} ${row.node_id ? ref(row.node_id) : "goal"}`, `${row.status ?? "unknown"}, ${row.duration_ms === null ? "unknown" : duration(row.duration_ms)}, ${rungLabel(row.rung)}, ${tokensText(row.tokens)}`);
  }
  for (const row of sheet.runs?.by_node || []) show(`runs on ${row.node_id ? ref(row.node_id) : "goal"}`, `${row.runs} run(s), ${duration(row.duration_ms)}, ${tokensText(row.tokens)}`);
  for (const row of sheet.runs?.by_rung || []) show(`runs on ${rungLabel(row.rung)}`, `${row.runs} run(s), ${duration(row.duration_ms)}, ${tokensText(row.tokens)}`);
  const rejected = sheet.claims?.rejected;
  if (rejected) {
    show("claims rejected", `${rejected.total}`);
    for (const row of rejected.by_rung) show(`claims rejected on ${row.rung === "unknown" ? "rung unknown" : rungLabel(row.rung)}`, `${row.count} ${row.kind}`);
  }
  for (const agreement of ["overridden", "escalated"]) {
    const counted = sheet.findings?.[agreement];
    if (!counted) continue;
    show(`findings ${agreement}`, `${counted.total}`);
    for (const row of counted.by_model) show(`findings ${agreement} by ${row.model}`, `${row.count}`);
  }
  if (sheet.worker_tokens) {
    const totals = {};
    for (const source of ["read", "reported"]) for (const [type, count] of Object.entries(sheet.worker_tokens.totals[source] || {})) totals[type] = (totals[type] || 0) + count;
    const elapsed = sheet.elapsed_to_last_satisfied ? duration(sheet.elapsed_to_last_satisfied.ms) : "time unknown";
    show("goal", `${elapsed}, ${tokenText(totals)}, ${pricedText(sheet.worker_tokens.dollars)}`);
    renderTokens(lines, "worker_tokens", sheet.worker_tokens);
  } else show("worker_tokens", "unknown");
  for (const row of sheet.unpriced_lines || []) show(`unpriced ${row.provider} ${row.model}`, `${row.lines} line(s), ${tokenText(row.tokens)}`);
  if (sheet.worker_tokens?.cache_rewrite) {
    const rewrite = sheet.worker_tokens.cache_rewrite;
    show("cache_rewrite", `${rewrite.totals.cache_write_5m} 5m, ${rewrite.totals.cache_write_1h} 1h, ${rewrite.totals.unjudged} unjudged${rewrite.records_without || rewrite.totals.unjudged ? `; partial: ${rewrite.records_without} record(s) without measurement, ${rewrite.totals.unjudged} unjudged` : ""}`);
    for (const line of rewrite.lines) show(`  ${line.type}`, `${line.count} tokens, ${line.price ? `${money(line.amount)} ${line.price.currency}` : "no price"}`);
    for (const [type, pair] of Object.entries(rewrite.by_type)) show(`  ${type} dollars`, `rewrite ${amountText(pair.rewrite)} of ${amountText(pair.all)} all`);
    show("  re-write dollars", `${amountText(rewrite.dollars.amounts)}; leaves out ${rewrite.dollars.unpriced_lines} unpriced line(s)`);
  } else show("cache_rewrite", "unknown");
  show("active_work", sheet.active_work ? `${duration(sheet.active_work.total_ms)} over ${sheet.active_work.workers.length} worker(s)` : "unknown");
  for (const worker of sheet.active_work?.workers || []) show(`  worker ${worker.provider} ${worker.agent_id ?? worker.session_id ?? "-"}`, `active ${duration(worker.active_ms)}, blocked ${duration(worker.blocked_ms)}`);
  show("blocked", sheet.blocked ? `${duration(sheet.blocked.total_ms)} (a floor: only plainly written waits count)` : "unknown");
  show("idle", sheet.idle ? duration(sheet.idle.ms) : "unknown");
  for (const item of sheet.related || []) {
    const label = `${item.kind} ${ref(item.id)} (shared by ${item.goals_sharing} goal${item.goals_sharing === 1 ? "" : "s"})`;
    if (item.tokens) renderTokens(lines, label, item.tokens);
    else show(label, "unknown");
  }
  lines.push("", `Unknown (${sheet.unknown.length})`);
  for (const entry of sheet.unknown) lines.push(`- ${entry.measure}${entry.subject ? ` ${ref(entry.subject)}` : ""}: ${entry.reason}`);
  if (sheet.unreadable.length) {
    lines.push("", `Unreadable (${sheet.unreadable.length})`);
    for (const entry of sheet.unreadable) lines.push(`- ${entry.source}: ${entry.reason}`);
  }
  return `${lines.join("\n")}\n`;
}

/** An amount per currency as text, e.g. `12.5 USD`, or `none` with no priced line. */
// governs: none
function amountText(amounts) {
  const parts = Object.entries(amounts).map(([currency, amount]) => `${money(amount)} ${currency}`);
  return parts.length ? parts.join(" + ") : "none";
}

/** Token counts as `input=3, output=4`, or a note when the object is empty. */
// governs: none
function tokenText(tokens) {
  const parts = Object.entries(tokens || {});
  return parts.length ? parts.map(([type, count]) => `${type}=${count}`).join(", ") : "no token counts";
}

/** A dollar total, `no price` when nothing was priced. Unpriced lines are named, never treated as free. */
// governs: B-7351557c
function pricedText(dollars) {
  if (!dollars || dollars.priced_lines === 0) return dollars?.unpriced_lines ? `no price (${dollars.unpriced_lines} unpriced)` : "no price";
  const amounts = amountText(dollars.amounts);
  return dollars.unpriced_lines ? `${amounts} (${dollars.unpriced_lines} unpriced)` : amounts;
}

/** A duration, `time unknown` when none was measured, and `(partial)` when some of the group had no time. */
// governs: B-351761cb
function grainTime(ms, unknown) {
  if (ms === null) return "time unknown";
  return unknown ? `${duration(ms)} (partial)` : duration(ms);
}

/** A token sheet as lines: one per priced or unpriced line, then role, rung and turn, then the dollar total. */
// governs: B-7351557c, B-351761cb
function renderTokens(lines, label, tokens) {
  lines.push(`${label}: ${tokens.records.read} read and ${tokens.records.reported} reported record(s)`);
  for (const line of tokens.lines) {
    const price = line.price ? `${money(line.amount)} ${line.price.currency} at ${line.price.per_million}/M from ${line.price.effective_from}` : "no price";
    lines.push(`  ${line.source.padEnd(8)} ${line.provider} ${line.model} ${line.reasoning ?? "-"} ${line.type.padEnd(14)} ${String(line.count).padStart(12)}  ${price}`);
  }
  for (const source of ["read", "reported"]) {
    for (const [type, n] of Object.entries(tokens.missing[source])) lines.push(`  ${type} unknown on ${n} ${source} record(s): its total is partial`);
  }
  for (const row of tokens.roles || []) {
    lines.push(`  role ${(row.role ?? "unknown").padEnd(12)} ${grainTime(row.time_ms, row.time_unknown)}, ${tokenText(row.tokens)}, ${pricedText(row.dollars)}`);
  }
  for (const row of tokens.rungs || []) {
    lines.push(`  rung ${row.provider} ${row.model} ${row.reasoning ?? "-"}  ${grainTime(row.time_ms, row.time_unknown)}, ${tokenText(row.tokens)}, ${pricedText(row.dollars)}`);
  }
  for (const row of tokens.turns?.lines || []) {
    const spent = row.duration_ms === null ? "time unknown" : duration(row.duration_ms);
    lines.push(`  turn ${row.n} ${row.role ?? "unknown"} ${row.provider} ${row.model}  ${spent}, ${tokenText(row.tokens)}, ${pricedText(row.dollars)}`);
  }
  if (tokens.turns?.unknown_records) lines.push(`  turns unknown on ${tokens.turns.unknown_records} usage record(s); re-read the session`);
  lines.push(`  dollars: ${amountText(tokens.dollars.amounts)}; leaves out ${tokens.dollars.unpriced_lines} unpriced line(s)`);
}

/** A release or repository sheet as lines: a row per goal, then the column totals. */
// governs: B-6040138b, B-880b6b07
// governs: B-1d2d9ff1
export function renderCostRows(result, ref = id => id, releaseId = null) {
  const cell = (value, format = (item) => item) => (value === null ? "unknown" : format(value));
  const lines = [`Cost: ${releaseId ? `release ${ref(releaseId)}` : literal(result.scope)}`, ""];
  for (const row of result.rows) {
    const tokens = row.tokens ? Object.entries(row.tokens).map(([type, count]) => `${type}=${count}${row.tokens_missing?.[type] ? ` (partial: ${row.tokens_missing[type]} record(s) missing)` : ""}`).join(" ") : "tokens unknown";
    const dollars = row.dollars ? `${amountText(row.dollars.amounts)} (${row.dollars.unpriced_lines} unpriced)` : "dollars unknown";
    const rewrite = row.cache_rewrite_tokens ? `cache re-write ${row.cache_rewrite_tokens.cache_write_5m} 5m, ${row.cache_rewrite_tokens.cache_write_1h} 1h, ${amountText(row.cache_rewrite_dollars.amounts)}${row.cache_rewrite_dollars.partial ? " partial" : ""}; ${Object.entries(row.cache_rewrite_dollars.by_type).map(([type, pair]) => `${type} rewrite ${amountText(pair.rewrite)} of ${amountText(pair.all)}`).join(", ")}` : "cache re-write unknown";
    lines.push(`${ref(row.goal_id)} (${row.status}): elapsed ${cell(row.elapsed_to_last_satisfied_ms, duration)}, human wait ${cell(row.human_wait_ms, duration)}, reviewer wait ${cell(row.reviewer_wait_ms, duration)}, ${tokens}, ${dollars}, ${rewrite}, ${row.unknown} unknown`);
  }
  const t = result.totals;
  const col = (c) => `${duration(c.total)} over ${c.known}, ${c.unknown} unknown`;
  lines.push("", `Totals over ${t.goals} goal(s)`);
  lines.push(`elapsed_to_last_satisfied    ${col(t.elapsed_to_last_satisfied_ms)}`);
  lines.push(`human_wait                   ${col(t.human_wait_ms)}`);
  lines.push(`reviewer_wait                ${col(t.reviewer_wait_ms)}`);
  lines.push(`tokens                       ${Object.entries(t.tokens.by_type).map(([type, item]) => `${type}=${item.total} (${item.unknown} goal(s) unknown${item.partial ? `, ${item.partial} partial` : ""})`).join(" ") || "none"}, ${t.tokens.unknown} goal(s) with no tokens`);
  lines.push(`dollars                      ${amountText(t.dollars.amounts)}, ${t.dollars.unpriced_lines} unpriced line(s), ${t.dollars.unknown} goal(s) unknown`);
  lines.push(`cache_rewrite                ${t.cache_rewrite.tokens.cache_write_5m} 5m, ${t.cache_rewrite.tokens.cache_write_1h} 1h, ${amountText(t.cache_rewrite.dollars.amounts)}, ${t.cache_rewrite.unknown} unknown, ${t.cache_rewrite.partial} partial`);
  return `${lines.join("\n")}\n`;
}

/**
 * Worker time from read records that carry it: active is model plus tool,
 * blocked is blocked, each per worker (session and agent) and summed across
 * workers, so parallel workers can exceed elapsed time.
 */
// governs: B-0659cca8
function workerTime(timed) {
  const workers = new Map();
  const byClass = {};
  for (const record of timed) {
    const key = JSON.stringify([record.provider, record.worker.session_id ?? null, record.worker.agent_id ?? null]);
    if (!workers.has(key)) workers.set(key, { provider: record.provider, session_id: record.worker.session_id ?? null, agent_id: record.worker.agent_id ?? null, active_ms: 0, blocked_ms: 0 });
    const worker = workers.get(key);
    worker.active_ms += (record.time_ms.model ?? 0) + (record.time_ms.tool ?? 0);
    worker.blocked_ms += record.time_ms.blocked ?? 0;
    for (const [name, ms] of Object.entries(record.time_ms)) byClass[name] = (byClass[name] || 0) + ms;
  }
  const list = [...workers.values()];
  return { workers: list, active_ms: list.reduce((sum, item) => sum + item.active_ms, 0), blocked_ms: list.reduce((sum, item) => sum + item.blocked_ms, 0), by_class: byClass };
}

/**
 * Idle: elapsed to the last satisfied less the union of worker sessions,
 * reviewer waits and answered decision waits inside it. The reason it is
 * unknown, as a string, when any of those is unknown.
 */
// governs: B-0659cca8
function idleTime({ timed, elapsedLast, reviewer_rounds, decisions }) {
  if (!elapsedLast) return "the goal has no readable elapsed_to_last_satisfied";
  if (reviewer_rounds.some((row) => row.reviewer_wait_ms === null)) return "a reviewer wait is unknown";
  if (decisions.some((row) => !row.open && row.ms === null)) return "a decision's wait is unknown";
  const from = readTimestamp(elapsedLast.from);
  const to = readTimestamp(elapsedLast.to);
  const spans = [
    ...timed.map((record) => [readTimestamp(record.started_at), readTimestamp(record.ended_at)]),
    ...reviewer_rounds.map((row) => [readTimestamp(row.started_at), readTimestamp(row.answered_at)]),
    ...decisions.filter((row) => !row.open).map((row) => [readTimestamp(row.raised_at), readTimestamp(row.answered_at)]),
  ].map(([start, end]) => [Math.max(start, from), Math.min(end, to)]).filter(([start, end]) => end > start).sort((a, b) => a[0] - b[0]);
  let covered = 0;
  let reach = from;
  for (const [start, end] of spans) {
    if (end <= reach) continue;
    covered += end - Math.max(start, reach);
    reach = end;
  }
  return elapsedLast.ms - covered;
}

/** Token counts over rows with read and reported apart, each type summed over the rows that give it. */
// governs: B-6040138b
function sourceTotals(rows) {
  const totals = { read: {}, reported: {} };
  for (const row of rows) {
    for (const source of ["read", "reported"]) {
      for (const [type, count] of Object.entries(row.tokens_by_source?.[source] || {})) totals[source][type] = (totals[source][type] || 0) + count;
    }
  }
  return totals;
}

/** The plan (its file name without .md) and the idea a goal was peeled from, each null when it has none. */
// governs: B-7351557c
export function originSubjects(goal) {
  const origin = goal?.origin || {};
  return {
    plan: typeof origin.plan === "string" ? basename(origin.plan).replace(/\.md$/, "") : null,
    idea: typeof origin.idea_id === "string" ? origin.idea_id : null,
  };
}

/**
 * One goal's cost sheet: what its own log accounts for, its usage records
 * priced at report time, and on their own lines the plan and the idea it
 * came from, each with how many goals share it. Reads the ledger; the
 * command records newer sessions before it calls this.
 */
// governs: B-855bc18c, B-7351557c, B-634468c7
// governs: B-26094854
export function goalCostSheet(context, goalId, prices, goalOrigins, { oversight = true } = {}) {
  const goal = readJson(paths.goal(context.workspace, goalId));
  const graph = readJson(paths.graph(context.workspace, goalId));
  const { events, errors } = loadEvents(paths.goalEvents(context.workspace, goalId));
  const usage = readUsageRecords(context.processRoot, context.workspace, [{ kind: "goal", id: goalId }]);
  const related = [];
  for (const [kind, id] of Object.entries(originSubjects(goal))) {
    if (!id) continue;
    const found = readUsageRecords(context.processRoot, context.workspace, [{ kind, id }]);
    usage.unreadable.push(...found.unreadable);
    related.push({ kind, id, records: found.records, goals_sharing: goalOrigins().filter((origin) => origin[kind] === id).length });
  }
  let providers = {};
  if (existsSync(paths.models(context.workspace))) {
    try { providers = readModels(context.processRoot, context.workspace).providers || {}; } catch (error) {
      if (!(error instanceof ControllerError)) throw error;
      providers = null;
      usage.unreadable.push({ source: ".gdd/models.json", reason: error.message });
    }
  }
  return { goal_id: goalId, status: goal.status,
    ...costSheet({ events, eventErrors: errors, nodes: graph.nodes || [], now: context.now, usage, prices, related, providers }),
    ...(oversight ? { oversight_timing: oversightTiming(context, goalId, events, errors) } : {}) };
}
