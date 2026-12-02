// Process designer: Rodney Willis
// Cost, usage, and pricing command handlers.
import { statSync } from "node:fs";
import { basename, dirname } from "node:path";
import { existsSync, fail, loadEvents, paths, readJson, relative, posixRelative } from "../lib/core.mjs";
import { listGoals } from "../lib/audit.mjs";
import { costRow, costTotals, goalCostSheet, originSubjects, readTimestamp, renderCostRows, renderCostSheet } from "../lib/cost.mjs";
import { controllerReferences } from "../lib/goal-snapshot.mjs";
import { resolvePlanAt } from "../lib/plans.mjs";
import {
  PROVIDERS, REASONING_LEVELS, TOKEN_TYPES, USAGE_ROLES, appendPrice, closedValue, parseInstant,
  parseOptionalCount, parseTokenValues, priceInForce, readDate, readPrices, readUsageRecords,
  usageRecordName, writeUsageRecord,
} from "../lib/usage.mjs";
import { PROVIDER_NAME_PATTERN } from "../lib/models.mjs";
import { READERS, splitSession } from "../lib/usage-readers.mjs";
import { certificationWindows, eventAttribution, filesBelow, insideRoots, peekCwd, readSessionIntoLedger, repositoryRoots, reviewerRound } from "../lib/session-sync.mjs";
import {
  bool, define, humanApproval, many, one, optionalValue, required, resolveGoal,
  resolveGoalId, resolveIdea, resolveRelease, syncSessions,
} from "./_runtime.mjs";

/**
 * What a goal cost, or with --release or --all one row per goal and the
 * column totals, an unknown counted and never added as zero. Before it
 * reports, records this repository's session files newer than the ledger.
 * Appends no goal event, on a goal of any status. --text prints the sheet
 * as lines.
 */
// governs: B-855bc18c, B-6040138b, B-351761cb
// governs: B-1d2d9ff1
define("cost", (context) => {
  const release = optionalValue(context.flags, "release");
  const all = bool(context.flags, "all");
  if ([release !== null, all, context.flags.has("goal")].filter(Boolean).length > 1) {
    fail("invalid_value", "cost takes one of --goal, --release or --all", { flags: ["goal", "release", "all"] });
  }
  const synced = syncSessions(context, { untilMs: Date.parse(context.now) });
  const withSync = (sheet) => ({
    ...sheet,
    ...(synced.written > 0 ? { usage_recorded: synced.written } : {}),
    ...(synced.unreadable.length ? { usage_unreadable: synced.unreadable } : {}),
  });
  const prices = readPrices(context.processRoot, context.workspace);
  let origins = null;
  const goalOrigins = () => {
    origins ??= listGoals(context.workspace).map((id) => originSubjects(readJson(paths.goal(context.workspace, id))));
    return origins;
  };
  if (release !== null || all) {
    const releaseId = release !== null ? resolveRelease(context, release) : null;
    const goalIds = releaseId ? readJson(paths.release(context.workspace, releaseId)).goal_ids || [] : listGoals(context.workspace);
    const rows = goalIds.map((goalId) => costRow(goalCostSheet(context, goalId, prices, goalOrigins)));
    const result = withSync({ ok: true, command: "cost", scope: releaseId ? `release ${releaseId}` : "all goals", now: context.now,
      rows, totals: costTotals(rows), unreadable_prices: prices.unreadable });
    return bool(context.flags, "text") ? { ...result, render: renderCostRows(result, controllerReferences(context.workspace), releaseId) } : result;
  }
  const goalId = resolveGoalId(context);
  const sheet = withSync({ ok: true, command: "cost", now: context.now, ...goalCostSheet(context, goalId, prices, goalOrigins) });
  return bool(context.flags, "text") ? { ...sheet, render: renderCostSheet(sheet, controllerReferences(context.workspace)) } : sheet;
});

/**
 * The subject a usage record is spent on: exactly one of --goal (any status),
 * --plan (stored as the plan document's file name without .md) or --idea.
 */
// governs: B-65f59e2d
function usageSubject(context) {
  const subjects = { goal: one(context.flags, "goal"), plan: one(context.flags, "plan"), idea: one(context.flags, "idea") };
  const given = Object.keys(subjects).filter((name) => subjects[name] !== null);
  if (given.length !== 1) fail("missing_argument", "usage record needs exactly one of --goal, --plan or --idea", { flags: ["goal", "plan", "idea"], given });
  const [kind] = given;
  const value = String(required(context.flags, kind));
  if (kind === "goal") return { kind, id: resolveGoal(context, value) };
  if (kind === "idea") return { kind, id: resolveIdea(context, value) };
  return { kind, id: basename(resolvePlanAt(context, value).name).replace(/\.md$/, "") };
}

/**
 * Records what a coordinator was told a finished worker spent: one
 * content-addressed file under .gdd/usage/, source reported. The same record
 * again writes nothing and says so. Appends no goal event and changes no
 * status, so a goal of any status can receive one.
 */
// governs: B-65f59e2d
define("usage record", (context) => {
  const subject = usageSubject(context);
  const model = one(context.flags, "model");
  if (model === null || model === true || !String(model).trim()) fail("missing_argument", "--model is required", { flag: "model" });
  const provider = closedValue(String(required(context.flags, "provider")), PROVIDERS, "provider");
  const roleValue = optionalValue(context.flags, "role");
  const role = roleValue === null ? null : closedValue(String(roleValue), USAGE_ROLES, "role");
  const reasoningValue = optionalValue(context.flags, "reasoning");
  const reasoning = reasoningValue === null ? null : closedValue(String(reasoningValue), REASONING_LEVELS, "reasoning");
  const nodeValue = optionalValue(context.flags, "subject");
  if (nodeValue !== null && !/^[A-Z]+-\d{4,}$/.test(String(nodeValue))) fail("invalid_value", `--subject must name a node such as WORK-0003: ${nodeValue}`, { value: nodeValue });
  const round = parseOptionalCount(optionalValue(context.flags, "round"), "round");
  if (round === 0) fail("invalid_value", "--round must be 1 or more: 0", { value: "0" });
  const startedAt = String(required(context.flags, "started"));
  const endedAt = String(required(context.flags, "ended"));
  const startedMs = parseInstant(startedAt, "started");
  const endedMs = parseInstant(endedAt, "ended");
  if (endedMs < startedMs) fail("invalid_value", `--ended ${endedAt} is before --started ${startedAt}`, { value: endedAt, started: startedAt });
  const tokenValues = many(context.flags, "tokens");
  if (!tokenValues.length) fail("missing_argument", "--tokens is required at least once: '<type>=<count>'", { flag: "tokens", types: TOKEN_TYPES });
  const tokens = parseTokenValues(tokenValues);
  const turns = parseOptionalCount(optionalValue(context.flags, "turns"), "turns");
  const toolUses = parseOptionalCount(optionalValue(context.flags, "tool-uses"), "tool-uses");
  const record = {
    schema_version: "1.0", subject, node_id: nodeValue === null ? null : String(nodeValue), round: round ?? null, role,
    provider, model: String(model), reasoning, source: "reported", backfilled: false,
    started_at: startedAt, ended_at: endedAt, tokens, as_reported: { ...tokens },
    ...(turns === undefined ? {} : { turns }), ...(toolUses === undefined ? {} : { tool_uses: toolUses }),
    time_ms: {}, worker: {}, recorded_by: context.actor, recorded_at: context.now,
  };
  const { path, written, present: duplicate } = writeUsageRecord(context.processRoot, context.workspace, record, { dryRun: context.dryRun });
  const where = posixRelative(context.workspace, path);
  return {
    ok: true, command: "usage record", applied: written, ...(context.dryRun ? { dry_run: true } : {}),
    record_id: usageRecordName(record), path: where,
    ...(duplicate ? { message: "an identical usage record is already in the ledger; nothing was written" } : {}),
    changes: written ? [`+usage ${where}`] : [],
  };
});

/**
 * Appends one dated price to .gdd/prices.json under a person's name. An
 * older entry for the same provider, model and type stays, so a record is
 * priced by the entry in force when it was spent.
 */
// governs: B-7351557c, B-dbffe079
define("prices set", (context) => {
  const provider = String(required(context.flags, "provider"));
  if (!PROVIDER_NAME_PATTERN.test(provider)) {
    fail("invalid_value", `--provider must match ${PROVIDER_NAME_PATTERN}: ${provider}`, { flag: "provider", value: provider, pattern: String(PROVIDER_NAME_PATTERN) });
  }
  const model = String(required(context.flags, "model"));
  const type = closedValue(String(required(context.flags, "type")), TOKEN_TYPES, "type");
  const perMillionText = String(required(context.flags, "per-million"));
  if (!/^\d+(?:\.\d+)?$/.test(perMillionText)) fail("invalid_value", `--per-million must be a non-negative decimal number: ${perMillionText}`, { value: perMillionText });
  const currency = String(required(context.flags, "currency"));
  if (!/^[A-Z]{3}$/.test(currency)) fail("invalid_value", `--currency must be a three-letter code such as USD: ${currency}`, { value: currency });
  const effective = String(required(context.flags, "effective"));
  if (readDate(effective) === null) fail("invalid_value", `--effective must be a calendar date YYYY-MM-DD: ${effective}`, { value: effective });
  const approvedBy = humanApproval(context, "setting a price");
  const entry = { provider, model, type, per_million: Number(perMillionText), currency, effective_from: effective, approved_by: approvedBy, recorded_at: context.now };
  const table = appendPrice(context.processRoot, context.workspace, entry, { dryRun: context.dryRun });
  return { ok: true, command: "prices set", applied: !context.dryRun, ...(context.dryRun ? { dry_run: true } : {}), entry, entries: table.entries.length,
    changes: [`+prices ${provider} ${model} ${type} ${perMillionText} ${currency} from ${effective}`] };
});

/**
 * The price table, and every provider, model and token type the usage
 * ledger holds with no entry at all for it.
 */
// governs: B-7351557c
define("prices", (context) => {
  const prices = readPrices(context.processRoot, context.workspace);
  const usage = readUsageRecords(context.processRoot, context.workspace);
  // Unpriced: a count the cost sheet prints as no price -- no entry for its
  // provider, model and type at all, or none in force when its record ended.
  const unpriced = new Map();
  for (const record of usage.records) {
    const endedMs = readTimestamp(record.ended_at);
    for (const type of Object.keys(record.tokens)) {
      const any = prices.entries.some((entry) => entry.provider === record.provider && entry.model === record.model && entry.type === type);
      if (any && priceInForce(prices.entries, { provider: record.provider, model: record.model, type, endedMs })) continue;
      const key = JSON.stringify([record.provider, record.model, type]);
      const reason = any ? "no entry in force when a record ended" : "no entry";
      if (!unpriced.has(key) || reason === "no entry") unpriced.set(key, { provider: record.provider, model: record.model, type, reason });
    }
  }
  return { ok: true, command: "prices", entries: prices.entries, unpriced: [...unpriced.values()], unreadable: [...prices.unreadable, ...usage.unreadable] };
});

/** The --goal, --plan or --idea a read names, or null to place each tool call by the goal logs. */
// governs: B-ee2499e2
function fixedSubject(context) {
  const given = ["goal", "plan", "idea"].filter((name) => context.flags.has(name));
  if (given.length > 1) fail("invalid_value", "usage read takes at most one of --goal, --plan or --idea", { given });
  return given.length ? usageSubject(context) : null;
}

/**
 * Sums a finished session's usage from the provider's own file and writes
 * it to the ledger. The record keeps counts, model, timestamps and the
 * file's sha256 -- never its text or its path. Run again on the same file it
 * writes nothing new.
 */
// governs: B-0b44d963, B-ee2499e2
define("usage read", (context) => {
  const provider = closedValue(String(required(context.flags, "provider")), Object.keys(READERS), "provider");
  const transcript = String(required(context.flags, "transcript"));
  if (!existsSync(transcript)) fail("missing_file", "--transcript names no file", { flag: "transcript" });
  const roleValue = optionalValue(context.flags, "role");
  const role = roleValue === null ? null : closedValue(String(roleValue), USAGE_ROLES, "role");
  const nodeValue = optionalValue(context.flags, "subject");
  if (nodeValue !== null && !/^[A-Z]+-\d{4,}$/.test(String(nodeValue))) fail("invalid_value", `--subject must name a node such as WORK-0003: ${nodeValue}`, { value: nodeValue });
  const round = parseOptionalCount(optionalValue(context.flags, "round"), "round") ?? null;
  const result = readSessionIntoLedger(context, provider, transcript, { fixed: fixedSubject(context), role, nodeId: nodeValue === null ? null : String(nodeValue), round });
  return {
    ok: true, command: "usage read", provider, applied: result.written.length > 0, ...(context.dryRun ? { dry_run: true } : {}),
    written: result.written, already_present: result.present, unrecognized: result.unrecognized,
    ...(result.usage_messages ? {} : { message: "the file holds no usage record in a form this reader recognizes; nothing was written" }),
    changes: result.written.map((item) => `+usage ${item.path}`),
  };
});

/**
 * Reads every Claude Code, Codex and Grok session file of this repository
 * changed since a date and records its usage, marked backfilled. A session
 * whose working directory is outside this repository's checkouts is not
 * read into the ledger. Reports, for each goal with an event since that
 * date, whether any record was recovered, and names the rest unknown.
 */
// governs: B-1567e544, B-e5cfcea3
define("usage backfill", (context) => {
  const goalValue = optionalValue(context.flags, "goal");
  const subject = goalValue === null ? null : { kind: "goal", id: resolveGoal(context, String(goalValue)) };
  const since = String(required(context.flags, "since"));
  const sinceMs = readDate(since);
  if (sinceMs === null) fail("invalid_value", `--since must be a calendar date YYYY-MM-DD: ${since}`, { value: since });
  const sources = { claude: optionalValue(context.flags, "session-root"), codex: optionalValue(context.flags, "codex-root"), grok: optionalValue(context.flags, "grok-root") };
  if (!Object.values(sources).some((root) => root !== null)) fail("missing_argument", "usage backfill needs --session-root, --codex-root or --grok-root", { flags: ["session-root", "codex-root", "grok-root"] });
  const roots = repositoryRoots(context.workspace);
  const windows = certificationWindows(context.workspace);
  const attribute = eventAttribution(context.workspace);
  const recent = (path) => { try { return statSync(path).mtimeMs >= sinceMs; } catch { return false; } };
  const files = [];
  let foreign = 0;
  // Claude Code names a project directory for its working directory, every
  // character but a letter or digit written as `-`: only this repository's are read.
  const encoded = roots.map((root) => root.replace(/[^A-Za-z0-9]/g, "-"));
  const ours = (project) => encoded.some((name) => project === name || project.startsWith(`${name}-`));
  if (sources.claude !== null) {
    const base = String(sources.claude);
    for (const path of filesBelow(base, (name, full) => name.endsWith(".jsonl") && recent(full), 3)) {
      // Another directory's project is counted, not read.
      if (ours(posixRelative(base, path).split("/")[0])) files.push(["claude", path]);
      else foreign += 1;
    }
  }
  if (sources.codex !== null) for (const path of filesBelow(String(sources.codex), (name, full) => /^rollout-.*\.jsonl$/.test(name) && recent(full))) files.push(["codex", path]);
  if (sources.grok !== null) {
    for (const path of filesBelow(String(sources.grok), (name, full) => name === "usage.json" && recent(full), 2)) {
      let cwd = null;
      try { cwd = decodeURIComponent(basename(dirname(dirname(path)))); } catch { cwd = null; }
      // Another directory's Grok session is counted, not read.
      if (insideRoots(roots, cwd)) files.push(["grok", path]);
      else foreign += 1;
    }
  }
  const totals = { files_read: 0, other_repository: foreign, written: 0, removed: 0, already_present: 0, unrecognized: 0, reviewer_rounds_matched: 0 };
  const mutations = { written: [], removed: [] };
  const preview = context.dryRun ? {} : null;
  const bySubject = new Map();
  for (const [provider, path] of files) {
    if (provider !== "grok") {
      const peeked = peekCwd(provider, path);
      if (typeof peeked === "string" && !insideRoots(roots, peeked)) { totals.other_repository += 1; continue; }
    }
    const read = READERS[provider](path);
    if (provider !== "grok" && !insideRoots(roots, read.cwd)) { totals.other_repository += 1; continue; }
    totals.files_read += 1;
    totals.unrecognized += read.unrecognized;
    const walked = splitSession(read, { attribute });
    const attributed = walked.some((group) => group.subject.kind === "goal");
    const round = attributed ? null : reviewerRound(windows, read);
    if (round && (subject === null || round.goalId === subject.id)) totals.reviewer_rounds_matched += 1;
    const result = readSessionIntoLedger(context, provider, path, round
      ? { fixed: { kind: "goal", id: round.goalId }, role: "certifier", round: round.round, backfilled: true, read, subject, preview }
      : { backfilled: true, read, attribute, subject, preview });
    totals.written += result.written.length;
    totals.removed += result.removed;
    mutations.written.push(...result.written);
    mutations.removed.push(...result.removedRecords);
    totals.already_present += result.present.length;
    for (const item of [...result.written, ...result.present]) {
      if (item.read_empty) continue;
      const key = `${item.subject.kind} ${item.subject.id}`;
      bySubject.set(key, (bySubject.get(key) || 0) + 1);
    }
  }
  const goals = subject ? [subject.id] : listGoals(context.workspace).filter((goalId) => {
    const { events } = loadEvents(paths.goalEvents(context.workspace, goalId));
    return events.some((event) => (readTimestamp(event?.timestamp) ?? -1) >= sinceMs);
  });
  return {
    ok: true, command: "usage backfill", since, scope: subject ?? { kind: "repository" },
    applied: !context.dryRun && (totals.written > 0 || totals.removed > 0), ...(context.dryRun ? { dry_run: true } : {}), ...totals, mutations,
    recovered: Object.fromEntries([...bySubject].sort()),
    unknown: goals.filter((goalId) => !bySubject.has(`goal ${goalId}`)).map((goalId) => ({ goal_id: goalId, reason: "no session file read since the date attributes usage to this goal" })),
  };
});
