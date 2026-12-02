// Process designer: Rodney Willis
// Pure session-file scanning, attribution, window matching, and ledger ingestion.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { ACP_SESSION_ID_PATTERN, canonicalEffort, isPlainObject } from "./acp-adapters.mjs";
import { listGoals } from "./audit.mjs";
import { existsSync, loadEvents, paths, relative, slashPath } from "./core.mjs";
import { hostPlatformAdapter, resolvePlatformAdapter } from "./platform.mjs";
import { readTimestamp } from "./cost.mjs";
import { gitProcessEnv } from "./refstore.mjs";
import { READERS, splitSession } from "./usage-readers.mjs";
import { readUsageRecords, replaceWorkerReads, usageRecordName, usageRecordPath } from "./usage.mjs";

// governs: B-351761cb
export const FIXTURE_RUN_MARKER = ".gdd-fixture-run";

/** True when an ancestor of the workspace is a validator fixture run. */

// governs: B-351761cb, B-855bc18c
export function fixtureWorkspace(workspace) {
  let dir = resolve(workspace);
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(join(dir, FIXTURE_RUN_MARKER))) return true;
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
  return false;
}

// governs: B-351761cb
export function ledgerWatermark(context) {
  const usage = readUsageRecords(context.processRoot, context.workspace, null);
  let max = 0;
  for (const record of usage.records) {
    const ms = readTimestamp(record.recorded_at);
    if (ms !== null && ms > max) max = ms;
  }
  return max;
}

/**
 * A session file's working directory from its first bytes, or undefined when
 * that prefix does not say. Undefined means read the file; a directory that
 * is not this repository is skipped.
 */
// governs: B-351761cb, B-1567e544
export function peekCwd(provider, path) {
  if (provider === "grok") {
    try { return decodeURIComponent(basename(dirname(dirname(path)))); } catch { return undefined; }
  }
  // An agy transcript names no working directory.
  if (provider === "gemini") return undefined;
  let fd;
  try {
    fd = openSync(path, "r");
    const buf = Buffer.alloc(provider === "codex" ? 65536 : 262144);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const text = buf.toString("utf8", 0, n);
    if (provider === "codex") {
      const line = text.split("\n", 1)[0];
      if (!line) return undefined;
      const cwd = JSON.parse(line)?.payload?.cwd;
      return typeof cwd === "string" ? cwd : undefined;
    }
    const match = /"cwd"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(text);
    return match ? JSON.parse(`"${match[1]}"`) : undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* the descriptor is already closed */ } }
  }
}

/** A file changed inside `(sinceMs, untilMs]` and, when asked, born at or after `bornAfterMs`. */

// governs: B-351761cb
export function mtimeInWindow(path, sinceMs, untilMs, bornAfterMs) {
  let st;
  try { st = statSync(path); } catch { return false; }
  if (!(st.mtimeMs > sinceMs && st.mtimeMs <= untilMs + 5000)) return false;
  if (bornAfterMs === null || bornAfterMs === undefined) return true;
  const born = st.birthtimeMs > 0 ? st.birthtimeMs : st.ctimeMs;
  return born >= bornAfterMs;
}

/** Claude Code jsonl files under this repository's project directory, three levels down. */

// governs: B-351761cb
export function claudeSessionFiles(root, repoRoots, sinceMs, untilMs, bornAfterMs) {
  if (!root || !existsSync(root)) return [];
  const encoded = repoRoots.map((item) => item.replace(/[^A-Za-z0-9]/g, "-"));
  const ours = (project) => encoded.some((name) => project === name || project.startsWith(`${name}-`));
  const files = [];
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return []; }
  for (const entry of entries) {
    if (!entry.isDirectory() || !ours(entry.name)) continue;
    for (const path of filesBelow(join(root, entry.name), (name) => name.endsWith(".jsonl"), 3)) {
      if (mtimeInWindow(path, sinceMs, untilMs, bornAfterMs)) files.push(path);
    }
  }
  return files;
}

/** Codex rollout files under year/month/day directories that exist and overlap the window. */

// governs: B-351761cb
export function codexSessionFiles(root, sinceMs, untilMs, bornAfterMs) {
  if (!root || !existsSync(root)) return [];
  const files = [];
  let years;
  try { years = readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const since = new Date(sinceMs || 0);
  const until = new Date(Number.isFinite(untilMs) ? untilMs : 0);
  for (const year of years) {
    if (!year.isDirectory() || !/^\d{4}$/.test(year.name)) continue;
    const y = Number(year.name);
    if (y < since.getUTCFullYear() || y > until.getUTCFullYear()) continue;
    let months;
    try { months = readdirSync(join(root, year.name), { withFileTypes: true }); } catch { continue; }
    for (const month of months) {
      if (!month.isDirectory() || !/^\d{2}$/.test(month.name)) continue;
      let days;
      try { days = readdirSync(join(root, year.name, month.name), { withFileTypes: true }); } catch { continue; }
      for (const day of days) {
        if (!day.isDirectory() || !/^\d{2}$/.test(day.name)) continue;
        const start = Date.UTC(y, Number(month.name) - 1, Number(day.name));
        if (start + 86400000 <= sinceMs || start > untilMs + 5000) continue;
        for (const path of filesBelow(join(root, year.name, month.name, day.name), (name) => /^rollout-.*\.jsonl$/.test(name), 2)) {
          if (mtimeInWindow(path, sinceMs, untilMs, bornAfterMs)) files.push(path);
        }
      }
    }
  }
  return files;
}

/** Grok usage.json files whose encoded directory is this repository. */

// governs: B-351761cb
export function grokSessionFiles(root, repoRoots, sinceMs, untilMs, bornAfterMs) {
  if (!root || !existsSync(root)) return [];
  const files = [];
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return []; }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    let cwd;
    try { cwd = decodeURIComponent(entry.name); } catch { continue; }
    if (!insideRoots(repoRoots, cwd)) continue;
    for (const path of filesBelow(join(root, entry.name), (name) => name === "usage.json", 2)) {
      if (mtimeInWindow(path, sinceMs, untilMs, bornAfterMs)) files.push(path);
    }
  }
  return files;
}

// governs: B-351761cb
const ACP_USAGE_FIELDS = Object.freeze([
  ["inputTokens", "input"],
  ["cachedReadTokens", "cache_read"],
  ["cachedWriteTokens", "cache_write"],
  ["outputTokens", "output"],
  ["thoughtTokens", "reasoning"],
  ["totalTokens", null],
]);

// governs: B-351761cb, B-dbffe079
function grokTranscriptPath(grokSessionRoot, roots, sessionId) {
  if (!grokSessionRoot || !Array.isArray(roots)) return null;
  for (const root of roots) {
    const candidate = join(grokSessionRoot, encodeURIComponent(root), sessionId, "usage.json");
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Parse an ACP rung JSON sidecar file written under `GDD_ACP_META_FILE`.
 * Returns `null` when the file is missing, `{ unreadable }` on malformed bytes,
 * or `{ sidecar, sha256 }` when valid.
 */
// governs: B-351761cb, B-0b44d963
export function readAcpSidecar(metaPath) {
  if (!metaPath || !existsSync(metaPath)) return null;
  let bytes;
  let parsed;
  try {
    bytes = readFileSync(metaPath);
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    return { unreadable: `${basename(metaPath)}: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (
    !isPlainObject(parsed)
    || parsed.protocol !== "acp"
    || typeof parsed.provider !== "string" || !parsed.provider
    || typeof parsed.model !== "string" || !parsed.model
    || typeof parsed.sessionId !== "string" || !ACP_SESSION_ID_PATTERN.test(parsed.sessionId)
  ) {
    return { unreadable: `${basename(metaPath)}: invalid ACP sidecar metadata` };
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { sidecar: parsed, sha256 };
}

// governs: B-351761cb, B-0b44d963
function buildAcpFallbackRecord(context, { sidecar, sha256, fixed, role, nodeId, round }) {
  if (!isPlainObject(sidecar.usage)) return null;
  const tokens = {};
  const asReported = {};
  for (const [src, dst] of ACP_USAGE_FIELDS) {
    const value = sidecar.usage[src];
    if (value === undefined || value === null) continue;
    if (!Number.isSafeInteger(value) || value < 0) return null;
    asReported[src] = value;
    if (dst) tokens[dst] = value;
  }
  if (!Object.keys(asReported).length) return null;
  const startedMs = readTimestamp(sidecar.startedAt);
  const endedMs = readTimestamp(sidecar.endedAt);
  const nowMs = readTimestamp(context.now);
  const startedAt = startedMs !== null ? new Date(startedMs).toISOString() : context.now;
  const rawEndMs = endedMs !== null ? endedMs : (nowMs !== null ? nowMs : startedMs);
  const safeEndMs = startedMs !== null && rawEndMs !== null ? Math.max(startedMs, rawEndMs) : rawEndMs;
  const endedAt = safeEndMs !== null ? new Date(safeEndMs).toISOString() : startedAt;
  return {
    schema_version: "1.0",
    subject: fixed,
    node_id: nodeId ?? null,
    round: round ?? null,
    role: role ?? null,
    provider: sidecar.provider,
    model: sidecar.model,
    reasoning: canonicalEffort(sidecar.reasoning),
    source: "read",
    attribution: "given",
    backfilled: false,
    started_at: startedAt,
    ended_at: endedAt,
    tokens,
    as_reported: asReported,
    turns: 1,
    time_ms: {},
    worker: { session_id: sidecar.sessionId },
    transcript_sha256: sha256,
    recorded_by: context.actor,
    recorded_at: context.now,
  };
}

/**
 * Ingest ACP rung sessions directly by each sidecar's `sessionId` (never
 * scanning unrelated session directories), falling back to canonical
 * `source: "read"` sidecar token counts when the provider transcript is absent
 * or unreadable.
 */
// governs: B-351761cb, B-0b44d963
export function ingestAcpSidecars(context, sidecarPaths, { geminiSessionRoot = null, grokSessionRoot = null, allowHostSessionRoot = false, providers = {}, roots, fixed, role = null, nodeId = null, round = null } = {}) {
  let written = 0;
  const unreadable = [];
  if (!Array.isArray(sidecarPaths) || !sidecarPaths.length || !fixed) return { written, unreadable };
  for (const metaPath of sidecarPaths) {
    const read = readAcpSidecar(metaPath);
    if (!read) continue;
    if (read.unreadable) {
      unreadable.push(read.unreadable);
      continue;
    }
    const { sidecar, sha256 } = read;
    const configuredUsage = providers && Object.hasOwn(providers, sidecar.provider) ? providers[sidecar.provider]?.usage : null;
    if (configuredUsage === "none") continue;
    const transcriptProvider = configuredUsage && Object.hasOwn(READERS, configuredUsage)
      ? configuredUsage
      : sidecar.provider;
    if (allowHostSessionRoot && transcriptProvider === "gemini" && geminiSessionRoot) {
      const transcriptPath = join(geminiSessionRoot, sidecar.sessionId, ".system_generated", "logs", "transcript.jsonl");
      if (existsSync(transcriptPath)) {
        const direct = ingestSessionFile(context, "gemini", transcriptPath, {
          roots, fixed, role, nodeId, round, requireKnownCwd: false,
        });
        if (!direct.unreadable) {
          written += direct.written || 0;
          continue;
        }
        unreadable.push(direct.unreadable);
      }
    }
    if (allowHostSessionRoot && transcriptProvider === "grok" && grokSessionRoot) {
      const transcriptPath = grokTranscriptPath(grokSessionRoot, roots, sidecar.sessionId);
      if (transcriptPath) {
        const direct = ingestSessionFile(context, "grok", transcriptPath, {
          roots, fixed, role, nodeId, round, requireKnownCwd: false,
        });
        if (!direct.unreadable) {
          written += direct.written || 0;
          continue;
        }
        unreadable.push(direct.unreadable);
      }
    }
    const fallback = buildAcpFallbackRecord(context, { sidecar, sha256, fixed, role, nodeId, round });
    if (!fallback) continue;
    try {
      const stored = replaceWorkerReads(context.processRoot, context.workspace, [fallback], { dryRun: context.dryRun });
      written += stored.written.length;
    } catch (error) {
      unreadable.push(`${basename(metaPath)}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { written, unreadable };
}

/**
 * Reads one session file into the ledger. A transcript that does not parse,
 * or a record outside the schema, is named and skipped. It does not fail
 * the command that asked for the read.
 */
// governs: B-351761cb, B-0b44d963
export function ingestSessionFile(context, provider, path, { roots, fixed = null, role = null, nodeId = null, round = null, attribute = null, windows = null, requireKnownCwd = true }) {
  try {
    if (!READERS[provider]) return { written: 0 };
    const peeked = peekCwd(provider, path);
    if (typeof peeked === "string" && !insideRoots(roots, peeked)) return { written: 0 };
    const read = READERS[provider](path);
    const cwd = provider === "grok" ? peeked : read.cwd;
    if (typeof cwd === "string" && !insideRoots(roots, cwd)) return { written: 0 };
    if (requireKnownCwd && (cwd === null || cwd === undefined)) return { written: 0 };
    let subject = fixed;
    let usedRole = role;
    let usedRound = round;
    if (!subject) {
      const walked = splitSession(read, { attribute: attribute ?? (() => []) });
      const attributed = walked.some((group) => group.subject.kind === "goal");
      const matched = attributed || !windows ? null : reviewerRound(windows, read);
      if (matched) {
        subject = { kind: "goal", id: matched.goalId };
        usedRole = "certifier";
        usedRound = matched.round;
      }
    }
    const result = readSessionIntoLedger(context, provider, path, { fixed: subject, role: usedRole, nodeId, round: usedRound, read, attribute });
    return { written: result.written.length };
  } catch (error) {
    return { written: 0, unreadable: `${basename(path)}: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * Served-rung transcripts copied beside stdout before the temporary home is
 * deleted. The directory is `<n>-<provider>.stdout.sessions`, and the nth
 * launched rung's reader, `readers[n - 1]`, is the harness it names; a
 * directory with no reader is not read.
 */
// governs: B-351761cb
export function ingestCopiedSessions(context, dir, readers, { fixed, role, nodeId }) {
  let written = 0;
  const unreadable = [];
  let names;
  try { names = readdirSync(dir); } catch { return { written, unreadable }; }
  const roots = repositoryRoots(context.workspace);
  for (const name of names) {
    const match = /^([1-9][0-9]*)-[a-z0-9-]+\.stdout\.sessions$/.exec(name);
    if (!match) continue;
    const provider = readers[Number(match[1]) - 1] ?? null;
    if (!provider || !Object.hasOwn(READERS, provider)) continue;
    const keep = provider === "grok" ? (file) => file === "usage.json" : (file) => file.endsWith(".jsonl");
    for (const path of filesBelow(join(dir, name), keep, 8)) {
      const result = ingestSessionFile(context, provider, path, { roots, fixed, role, nodeId, requireKnownCwd: false });
      written += result.written || 0;
      if (result.unreadable) unreadable.push(result.unreadable);
    }
  }
  return { written, unreadable };
}

/**
 * Every goal's logged events on one clock: `{ ms, until, goalId }` sorted by
 * time, an event stamped in whole seconds covering that second. An event
 * whose timestamp does not parse is left out; it can place no stretch.
 */
// governs: B-ee2499e2
export function goalEventClock(workspace) {
  const events = [];
  for (const goalId of listGoals(workspace)) {
    for (const event of loadEvents(paths.goalEvents(workspace, goalId)).events) {
      const ms = readTimestamp(event?.timestamp);
      if (ms === null) continue;
      events.push({ ms, until: /\.\d+(?:Z|[+-])/.test(event.timestamp) ? ms + 1 : ms + 1000, goalId });
    }
  }
  return events.sort((a, b) => a.ms - b.ms);
}

/**
 * `attribute(from, to)` for splitSession: the goals with a logged event
 * inside a tool call's window. Transcript and log times are both read as
 * RFC 3339 instants, so they share one clock; an event's second overlaps
 * the window when it starts by the result and ends after the call.
 */
// governs: B-ee2499e2
export function eventAttribution(workspace) {
  let clock = null;
  return (from, to) => {
    clock ??= goalEventClock(workspace);
    let low = 0;
    let high = clock.length;
    while (low < high) { const middle = (low + high) >> 1; if (clock[middle].ms < from - 1000) low = middle + 1; else high = middle; }
    const goals = new Set();
    for (let index = low; index < clock.length && clock[index].ms <= to; index += 1) if (clock[index].until > from) goals.add(clock[index].goalId);
    return [...goals];
  };
}

/**
 * Reads one session file with its provider's reader and writes one usage
 * record per (subject, model, effort), source read. Returns what was
 * written, what was already there, and how many lines were unrecognized.
 */
// governs: B-0b44d963, B-ee2499e2, B-351761cb, B-1567e544
export function readSessionIntoLedger(context, provider, path, { fixed = null, role = null, nodeId = null, round = null, backfilled = false, read = null, attribute = null, subject = null, preview = null }) {
  const session = read ?? READERS[provider](path);
  const groups = splitSession(session, { fixed, attribute: attribute ?? eventAttribution(context.workspace) });
  const records = [];
  for (const group of groups) {
    records.push({
      schema_version: "1.0", subject: group.subject, node_id: nodeId, round, role, provider, model: group.model, reasoning: group.effort,
      source: "read", attribution: fixed ? "given" : "walked", backfilled, started_at: new Date(group.started).toISOString(), ended_at: new Date(group.ended).toISOString(),
      ...(group.ways > 1 ? { split_ways: group.ways } : {}), tokens: group.tokens, ...(Object.keys(group.tokens_missing).length ? { tokens_missing: group.tokens_missing } : {}), as_reported: group.as_reported,
      ...(group.cache_rewrite ? { cache_rewrite: group.cache_rewrite } : {}),
      ...(group.turnsKnown ? { turns: group.turns } : {}),
      ...(Array.isArray(group.turn_lines) && group.turn_lines.length ? { turn_lines: group.turn_lines.map((line, index) => ({
        n: index + 1, tokens: line.tokens,
        started_at: new Date(line.started_ms).toISOString(), ended_at: new Date(line.ended_ms).toISOString(),
        duration_ms: Math.max(0, Math.round(line.ended_ms - line.started_ms)),
      })) } : {}),
      ...(group.toolsKnown ? { tool_uses: group.tool_uses } : {}),
      time_ms: session.untimed ? {} : group.time_ms, worker: group.worker, transcript_sha256: session.sha256,
      recorded_by: context.actor, recorded_at: context.now,
    });
  }
  const result = replaceWorkerReads(context.processRoot, context.workspace, records, { dryRun: context.dryRun, subject, preview });
  const entry = (record) => ({ record_id: usageRecordName(record), path: slashPath(relative(context.workspace, usageRecordPath(context.workspace, record))),
    subject: record.subject, model: record.model, reasoning: record.reasoning, ...(record.read_empty ? { read_empty: true } : {}) });
  return { written: result.written.map(entry), present: result.present.map(entry), removed: result.removed, removedRecords: result.removedRecords.map(entry),
    unrecognized: session.unrecognized, usage_messages: session.steps.filter((step) => step.usage).length };
}

/** The repository's checkout roots: this workspace and every git worktree of it. */

// governs: B-1567e544
export function repositoryRoots(workspace) {
  const roots = new Set([resolve(workspace)]);
  try { roots.add(realpathSync(workspace)); } catch { /* the resolved path stands */ }
  const listed = spawnSync("git", ["-C", workspace, "worktree", "list", "--porcelain"], { encoding: "utf8", env: gitProcessEnv() });
  if (listed.status === 0) {
    for (const line of listed.stdout.split("\n")) if (line.startsWith("worktree ")) roots.add(line.slice("worktree ".length));
  }
  return [...roots];
}

// governs: B-1567e544, B-e5cfcea3, B-09631020, B-e66944f0
export const insideRoots = (roots, path, ...rest) =>
  (rest.length === 0 ? hostPlatformAdapter() : resolvePlatformAdapter(rest[0])).insideRoots(roots, path);

/**
 * Each certification.answered on any goal, with the certify.started before
 * it when there is one: the window a reviewer session with no controller
 * invocation of its own is matched to.
 */
// governs: B-1567e544
export function certificationWindows(workspace) {
  const windows = [];
  for (const goalId of listGoals(workspace)) {
    const { events } = loadEvents(paths.goalEvents(workspace, goalId));
    const started = new Map();
    for (const event of events) {
      const subject = event?.payload?.subject_id;
      if (event?.type === "certify.started") started.set(subject, readTimestamp(event.timestamp));
      if (event?.type !== "certification.answered") continue;
      const answered = readTimestamp(event.timestamp);
      if (answered !== null) windows.push({ goalId, round: Number.isSafeInteger(event.payload.round) ? event.payload.round : null, from: started.get(subject) ?? null, answered });
      started.delete(subject);
    }
  }
  return windows;
}

// governs: B-1567e544
export const REVIEWER_ANSWER_SLACK_MS = 120000;

/**
 * The one certification round a session with no attributed usage served:
 * its last record within two minutes before the round's answer and, when
 * the round has a start, not before it. Null for none or for several.
 */
// governs: B-1567e544
export function reviewerRound(windows, read) {
  const times = read.steps.map((step) => step.ms);
  if (!times.length) return null;
  const first = Math.min(...times);
  const last = Math.max(...times);
  const matches = windows.filter((window) => last <= window.answered && window.answered - last <= REVIEWER_ANSWER_SLACK_MS && (window.from === null || first >= window.from));
  return matches.length === 1 ? matches[0] : null;
}

/** Every file under `dir` whose name passes `keep`, recursively; a directory that cannot be read is skipped. */

// governs: B-1567e544
export function filesBelow(dir, keep, depth = 6) {
  const found = [];
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return found; }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && depth > 0) found.push(...filesBelow(path, keep, depth - 1));
    else if (entry.isFile() && keep(entry.name, path)) found.push(path);
  }
  return found;
}
