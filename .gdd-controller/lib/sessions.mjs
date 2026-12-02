// Process designer: Rodney Willis
// Session timing is operational state; the goal graph remains the work ledger.
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { closeSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeSync } from "node:fs";
import { hostname, homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { deriveOperationId, existsSync, fail, fingerprint, listDirectories, loadEvents, paths, readJson, readText, refuseConflictedState, writeTextAtomic } from "./core.mjs";
import { resolveAdapterOption } from "./platform.mjs";
import { validateAgainst } from "./schema.mjs";
import { readTimestamp } from "./timestamp.mjs";
import { writeAllOrNone } from "./conflicts.mjs";
import { gitProcessEnv } from "./refstore.mjs";
import { goalLandingAuthorized, goalNeedsLanding } from "./audit.mjs";
import { checkpointDigest } from "./render.mjs";
import { PROPOSAL_ASSESSMENT_VALIDATORS, PROPOSAL_EFFECTS, assessmentRecordForm } from "./proposals.mjs";

// governs: B-7aaef650
export const DEFAULT_INTERVAL_MS = 14_400_000;

/** Only whole decimal seconds: no sign, whitespace, exponent or fractional form. */
// governs: B-7aaef650
export function intervalMilliseconds(value) {
  if (typeof value !== "string" || !/^[0-9]+$/.test(value)) fail("invalid_value", "interval seconds must be a positive whole decimal integer");
  const ms = Number(value) * 1000;
  if (!Number.isSafeInteger(ms) || ms <= 0) fail("invalid_value", "interval seconds must convert to positive safe integer milliseconds");
  return ms;
}

// governs: B-7aaef650, B-ebfa5577
function validRecord(context, schema, record) {
  const errors = validateAgainst(context.processRoot, schema, record);
  if (errors.length) fail("invalid_value", `invalid ${schema}`, { errors });
  if (record.interval_ms !== undefined && !Number.isSafeInteger(record.interval_ms)) fail("invalid_value", "interval milliseconds must be a safe integer");
  return record;
}

// governs: B-7aaef650
export function checkpointInterval(context, override = null) {
  const path = paths.checkpoints(context.workspace);
  let configuration = null;
  if (existsSync(path)) {
    try { configuration = validRecord(context, "checkpoint.schema.json", readJson(path)); }
    catch (error) { fail("invalid_value", "checkpoint configuration is corrupt", { path, reason: error.message }); }
  }
  // Even an override cannot turn corrupt configuration into absent configuration.
  if (override !== null) return { interval_ms: intervalMilliseconds(override), interval_source: "session" };
  return { interval_ms: configuration?.interval_ms ?? DEFAULT_INTERVAL_MS, interval_source: configuration ? "repository" : "default" };
}

/** Local SESSION-* dirs keep identity only when tracked/staged in git or outside git/unignored; gitignored untracked leftovers from branch switches or retired sessions are ignored. */
// governs: B-ebfa5577, B-700d3fde, B-fc03ce58
function trackedOrUnignoredLocalSessions(workspace, local) {
  if (!local.length) return [];
  const env = gitProcessEnv();
  const top = spawnSync("git", ["-C", workspace, "rev-parse", "--is-inside-work-tree"], { encoding: "utf8", env });
  if (top.status !== 0) return local;
  const rels = local.map((id) => `.gdd/sessions/${id}/session.json`);
  const tracked = spawnSync("git", ["-C", workspace, "ls-files", "--cached", "-z", "--", ...rels], { encoding: "utf8", env });
  const trackedSet = new Set(tracked.status === 0 ? tracked.stdout.split("\0").filter(Boolean) : []);
  const staged = spawnSync("git", ["-C", workspace, "diff", "--cached", "--name-only", "-z", "--", ...rels], { encoding: "utf8", env });
  for (const p of staged.status === 0 ? staged.stdout.split("\0").filter(Boolean) : []) trackedSet.add(p);
  const checkIgnore = spawnSync("git", ["-C", workspace, "check-ignore", "--no-index", "-z", "--stdin"], {
    encoding: "utf8",
    env,
    input: `${rels.join("\0")}\0`,
  });
  const ignoredSet = new Set((checkIgnore.status === 0 || checkIgnore.status === 1) ? checkIgnore.stdout.split("\0").filter(Boolean) : []);
  return local.filter((id) => {
    const rel = `.gdd/sessions/${id}/session.json`;
    return trackedSet.has(rel) || !ignoredSet.has(rel);
  });
}

// governs: B-ebfa5577, B-700d3fde, B-fc03ce58
export function sessionIds(context, { allowInvalidJournal = false } = {}) {
  const local = listDirectories(paths.sessionsRoot(context.workspace), /^SESSION-[a-f0-9]{24}$/);
  const path = paths.sessionEvents(context.workspace);
  if (!existsSync(path)) return trackedOrUnignoredLocalSessions(context.workspace, local);
  let events = [];
  if (allowInvalidJournal) {
    try {
      const lines = readFileSync(path, "utf8").split(/\r?\n/).filter((line) => line.trim());
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) events.push(parsed);
        } catch { /* Mid-merge conflicted or unparseable lines are handled by workingSource. */ }
      }
    } catch { events = []; }
    const retired = new Set(
      events.filter((event) => event?.type === "session.reconciled")
        .flatMap((event) => event?.payload?.result?.reconciliation?.retired_sessions || []),
    );
    const fromJournal = events
      .map((event) => event?.session_id)
      .filter((id) => typeof id === "string" && /^SESSION-[a-f0-9]{24}$/.test(id) && !retired.has(id));
    return [...new Set([...fromJournal, ...trackedOrUnignoredLocalSessions(context.workspace, local)])].sort();
  }
  try {
    events = readSessionEvents(context);
  } catch (error) {
    passConflicted(error);
    try {
      events = loadEvents(path).events.filter((event) => event && typeof event === "object" && !Array.isArray(event));
    } catch (loadError) {
      passConflicted(loadError);
      events = [];
    }
    return events.length === 0
      ? local
      : [...new Set([...journalSessionIds(events), ...trackedOrUnignoredLocalSessions(context.workspace, local)])].sort();
  }
  return events.length === 0
    ? local
    : [...new Set([...journalSessionIds(events), ...trackedOrUnignoredLocalSessions(context.workspace, local)])].sort();
}

/** Closed stretch-level authorization tuple (excludes mutable projection/action/state fields). */
// governs: B-da39e2e2, B-fc03ce58, B-ebfa5577
function stretchAuth(record, includeStart = true) {
  const { goal_ids: _g, recorded_at: _r, active_action: _a, state: _s, waits: _w, started_at: startedAt, ...rest } = record;
  return fingerprint(includeStart ? { ...rest, started_at: startedAt } : rest);
}

// governs: B-da39e2e2, B-fc03ce58, B-ebfa5577
function stretchAuthWithoutStart(record) {
  return stretchAuth(record, false);
}

/** Closed wait shape permitted on checkpoint_wait events. */
// governs: B-da39e2e2, B-fc03ce58
function isValidCheckpointWaits(waits) {
  if (!Array.isArray(waits) || waits.length !== 1) return false;
  const wait = waits[0];
  return Boolean(
    wait && typeof wait === "object" && !Array.isArray(wait)
    && wait.reason === "checkpoint"
    && typeof wait.reference === "string" && wait.reference.length > 0
    && readTimestamp(wait.started_at) !== null
    && wait.ended_at === null,
  );
}

// governs: B-700d3fde, B-fc03ce58
function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Validate closed `{ actor, report_event, report_reference }` continuation metadata against its `checkpoint_wait` report. */
// governs: B-700d3fde, B-fc03ce58
function isAutonomousContinuationObject(continuation, sessionId, prevStretch, lookupReportEvent) {
  if (!isPlainObject(continuation)) return null;
  const keys = Object.keys(continuation);
  if (keys.length !== 3 || !keys.every((key) => key === "actor" || key === "report_event" || key === "report_reference")) {
    return null;
  }
  if (typeof continuation.actor !== "string" || continuation.actor.length === 0) return null;
  if (continuation.report_reference !== `${sessionId}:${prevStretch}`) return null;
  if (typeof continuation.report_event !== "string" || continuation.report_event.length === 0) return null;
  const reportEvent = lookupReportEvent(continuation.report_event);
  if (!reportEvent || reportEvent.type !== "session.updated" || reportEvent.session_id !== sessionId) return null;
  const reportRec = reportEvent.payload?.record;
  if (!reportRec || reportRec.stretch !== prevStretch || reportRec.state !== "checkpoint_wait") return null;
  if (!isValidCheckpointWaits(reportRec.waits)) return null;
  return reportEvent;
}

/** Find a `checkpoint_wait` report event using priority maps (current original_id -> current id -> ancestors -> unreplayed). */
// governs: B-700d3fde, B-fc03ce58, B-da39e2e2
function resolvePriorityReport(reportId, maps) {
  if (typeof reportId !== "string" || reportId.length === 0) return null;
  for (const map of maps) {
    if (map && map.has(reportId)) return map.get(reportId);
  }
  return null;
}

// governs: B-da39e2e2, B-fc03ce58, B-700d3fde
function recordChainAnchor(chainAnchors, stretchNum, entry) {
  if (!chainAnchors.has(stretchNum)) chainAnchors.set(stretchNum, entry);
}

// governs: B-da39e2e2, B-fc03ce58, B-700d3fde
function matchAnchorFromMaps(candidateMaps, stretchNum, expectedAuth) {
  let matched = null;
  let seenCheckpointWait = false;
  for (const map of candidateMaps) {
    const hit = map?.get(stretchNum);
    if (!hit || hit.auth !== expectedAuth) continue;
    if (!matched) matched = hit;
    if (hit.seenCheckpointWait) seenCheckpointWait = true;
  }
  return matched ? { ...matched, seenCheckpointWait } : null;
}

// governs: B-da39e2e2, B-fc03ce58, B-700d3fde
function lookupReplayAnchor(replayKey, stretchNum, expectedAuth, chainAnchorsByKey, unreplayedAnchors) {
  const checked = new Set([replayKey]);
  const candidates = [];
  let cursor = replayKey;
  while (cursor) {
    const gt = cursor.lastIndexOf(">");
    if (gt === -1) break;
    cursor = cursor.slice(0, gt);
    checked.add(cursor);
    if (chainAnchorsByKey.has(cursor)) candidates.push(chainAnchorsByKey.get(cursor));
  }
  candidates.push(unreplayedAnchors);
  const siblings = [];
  for (const [key, map] of chainAnchorsByKey) {
    if (!checked.has(key)) siblings.push(map);
  }
  siblings.reverse();
  candidates.push(...siblings);
  return matchAnchorFromMaps(candidates, stretchNum, expectedAuth);
}

// governs: B-da39e2e2, B-fc03ce58, B-700d3fde
function replayReportLookupMaps(replayKey, reportsOrigByKey, reportsIdByKey, unreplayedReportsById) {
  const visited = new Set([replayKey]);
  const maps = [reportsOrigByKey.get(replayKey), reportsIdByKey.get(replayKey)];
  let cursor = replayKey;
  while (cursor) {
    const gt = cursor.lastIndexOf(">");
    if (gt === -1) break;
    cursor = cursor.slice(0, gt);
    visited.add(cursor);
    maps.push(reportsOrigByKey.get(cursor), reportsIdByKey.get(cursor));
  }
  maps.push(unreplayedReportsById);
  const siblingOrig = [];
  const siblingId = [];
  for (const [key, map] of reportsOrigByKey) {
    if (!visited.has(key)) siblingOrig.push(map);
  }
  for (const [key, map] of reportsIdByKey) {
    if (!visited.has(key)) siblingId.push(map);
  }
  siblingOrig.reverse();
  siblingId.reverse();
  for (let i = 0; i < Math.max(siblingOrig.length, siblingId.length); i += 1) {
    if (siblingOrig[i]) maps.push(siblingOrig[i]);
    if (siblingId[i]) maps.push(siblingId[i]);
  }
  return maps;
}

/** Enforce `replayed.previous <= reconTime` and `replayed.active === null` for direct child chains of a reconciliation. */
// governs: B-da39e2e2, B-700d3fde, B-fc03ce58
function assertDirectReplayedChildrenClosed(replayChains, prefix, reconTime, sessionId) {
  for (const [otherKey, seg] of replayChains) {
    if (!otherKey.startsWith(prefix) || otherKey.slice(prefix.length).includes(">")) continue;
    if (seg.previous > reconTime || seg.active !== null) {
      fail("session_time_unknown", "replayed action history ends after its reconciliation", { session_id: sessionId });
    }
  }
}

/** Advance and validate one event inside a `replayChains` entry, resetting on autonomous `session.resumed`. */
// governs: B-da39e2e2, B-fc03ce58, B-700d3fde
function stepReplayedChainEvent(state, { event, index, replayKey, sessionId, targetStretch, baseAuth }) {
  const { replayChains, chainAnchorsByKey, unreplayedAnchors, reportsOrigByKey, reportsIdByKey, unreplayedReportsById, originalIds, sameStretchReplaySpans } = state;
  const rec = event.payload.record;
  if (!["running", "checkpoint_wait", "recovery_wait"].includes(rec.state)) {
    fail("session_history_forked", `unrecognized session state ${rec.state}`, { session_id: sessionId, event_id: event.id, state: rec.state });
  }
  if (rec.state === "recovery_wait") {
    fail("session_history_forked", "recovery_wait cannot appear in a forked or non-terminal stretch", { session_id: sessionId, event_id: event.id });
  }
  const time = readTimestamp(event.timestamp);
  if (time === null) fail("session_time_unknown", "action timing history is unreadable", { session_id: sessionId, event_id: event.id });

  if (!reportsOrigByKey.has(replayKey)) reportsOrigByKey.set(replayKey, new Map());
  if (!reportsIdByKey.has(replayKey)) reportsIdByKey.set(replayKey, new Map());
  if (!chainAnchorsByKey.has(replayKey)) chainAnchorsByKey.set(replayKey, new Map());

  let chain = replayChains.get(replayKey);
  if (event.type === "session.resumed") {
    if (chain) {
      if (chain.active !== null) {
        fail("session_history_forked", "open active action cannot cross autonomous continuation boundary", { session_id: sessionId, event_id: event.id });
      }
      if (rec.stretch !== chain.stretch + 1 || rec.interval_ms !== chain.intervalMs || rec.interval_source !== chain.intervalSource) {
        fail("session_history_forked", "session stretch authorization diverged across merged histories", { session_id: sessionId, event_id: event.id });
      }
      if (time < chain.previous) fail("session_time_unknown", "action history has regressed timing");
    }
    if (rec.approved_by !== null || rec.state !== "running" || !Array.isArray(rec.waits) || rec.waits.length > 0 || rec.active_action !== null) {
      fail("session_history_forked", "session stretch authorization diverged across merged histories", { session_id: sessionId, event_id: event.id });
    }
    const maps = replayReportLookupMaps(replayKey, reportsOrigByKey, reportsIdByKey, unreplayedReportsById);
    const reportEvent = isAutonomousContinuationObject(rec.continuation, sessionId, rec.stretch - 1, (id) => resolvePriorityReport(id, maps));
    if (!reportEvent) {
      fail("session_history_forked", "replayed autonomous continuation lacks a matching checkpoint_wait report", { session_id: sessionId, event_id: event.id });
    }
    const reportRec = reportEvent.payload.record;
    if (rec.interval_ms !== reportRec.interval_ms || rec.interval_source !== reportRec.interval_source) {
      fail("session_history_forked", "session stretch authorization diverged across merged histories", { session_id: sessionId, event_id: event.id });
    }
    const repMs = readTimestamp(reportEvent.timestamp);
    const startMs = readTimestamp(rec.started_at);
    if (repMs === null || startMs === null || startMs < repMs || time < startMs || (chain && startMs < chain.previous)) {
      fail("session_time_unknown", "replayed continuation timing precedes its report boundary", { session_id: sessionId, event_id: event.id });
    }
    const nextAuth = stretchAuth(rec);
    chain = {
      stretch: rec.stretch,
      auth: nextAuth,
      intervalMs: rec.interval_ms,
      intervalSource: rec.interval_source,
      previous: time,
      active: null,
      seenCheckpointWait: false,
      isAutonomousFork: nextAuth !== baseAuth || rec.stretch !== targetStretch,
    };
    replayChains.set(replayKey, chain);
    recordChainAnchor(chainAnchorsByKey.get(replayKey), rec.stretch, { auth: nextAuth, startedAtMs: startMs, intervalMs: rec.interval_ms, intervalSource: rec.interval_source, seenCheckpointWait: false });
    return;
  }

  if (!chain) {
    const anchor = lookupReplayAnchor(replayKey, rec.stretch, stretchAuth(rec), chainAnchorsByKey, unreplayedAnchors);
    if (!anchor || anchor.auth === null || stretchAuth(rec) !== anchor.auth) {
      fail("session_history_forked", "session stretch authorization diverged across merged histories", { session_id: sessionId, event_id: event.id });
    }
    chain = {
      stretch: rec.stretch,
      auth: anchor.auth,
      intervalMs: rec.interval_ms,
      intervalSource: rec.interval_source,
      previous: anchor.startedAtMs,
      active: null,
      seenCheckpointWait: Boolean(anchor.seenCheckpointWait),
      isAutonomousFork: anchor.auth !== baseAuth || rec.stretch !== targetStretch,
    };
    replayChains.set(replayKey, chain);
    recordChainAnchor(chainAnchorsByKey.get(replayKey), rec.stretch, { auth: anchor.auth, startedAtMs: anchor.startedAtMs, intervalMs: rec.interval_ms, intervalSource: rec.interval_source, seenCheckpointWait: Boolean(anchor.seenCheckpointWait) });
  } else if (rec.stretch !== chain.stretch || stretchAuth(rec) !== chain.auth) {
    fail("session_history_forked", "session stretch authorization diverged across merged histories", { session_id: sessionId, event_id: event.id });
  }

  if (chain.previous === null || time < chain.previous) fail("session_time_unknown", "action history has regressed timing");
  if (chain.seenCheckpointWait && rec.state === "running") {
    fail("session_history_forked", "running event cannot follow checkpoint_wait", { session_id: sessionId, event_id: event.id });
  }
  if (rec.state === "checkpoint_wait") {
    if (rec.active_action !== null || !isValidCheckpointWaits(rec.waits)) {
      fail("session_history_forked", "checkpoint_wait carries an unrecognized wait shape", { session_id: sessionId, event_id: event.id });
    }
    chain.seenCheckpointWait = true;
    const stretchAnchor = chainAnchorsByKey.get(replayKey)?.get(rec.stretch);
    if (stretchAnchor) stretchAnchor.seenCheckpointWait = true;
    reportsIdByKey.get(replayKey).set(event.id, event);
    const origId = originalIds.get(index);
    if (origId) reportsOrigByKey.get(replayKey).set(origId, event);
  } else if (rec.waits.length > 0) {
    fail("session_history_forked", "running events cannot carry waits across forked branches", { session_id: sessionId, event_id: event.id });
  }
  if (!chain.active && !rec.active_action && event.payload?.result?.finished_action) {
    fail("session_time_unknown", "admitted action has no authenticated completion boundary");
  }
  if (event.type === "session.reconciled") {
    assertDirectReplayedChildrenClosed(replayChains, `${replayKey}>${index}:`, time, sessionId);
  }
  const next = actionBoundary(chain.active, event);
  if (chain.active && !next && !chain.isAutonomousFork && rec.stretch === targetStretch) {
    sameStretchReplaySpans.push({ started_at: chain.active.started_at, ended_at: event.timestamp });
  }
  chain.active = next;
  chain.previous = time;
}

/**
 * Derive the authoritative active-stretch session record and action spans in memory
 * from `.gdd/sessions/events.jsonl` across clean or union-merged histories.
 */
// governs: B-da39e2e2, B-fc03ce58, B-ebfa5577, B-8c1a97fd, B-700d3fde
function projectActiveStretch(context, history, sessionId, { stretch = null } = {}) {
  const { chains: replayedChain, originalIds } = replayWalk(history, sessionId);
  const sessionEntries = [];
  for (const [index, event] of history.entries()) {
    if (event.session_id !== sessionId) continue;
    sessionEntries.push({ event, index });
  }
  const maxStretch = sessionEntries.reduce((best, item) => Math.max(best, item.event.payload.record.stretch), 0);
  let baselineIdx = 0;
  if (maxStretch > 0) {
    // Advance past a verified human-selected non-replay session.reconciled baseline
    // only when the exact prefix of history up to that event matches one of its recorded source digests
    // (never when merge=union interleaved unreconciled events before it).
    for (let i = 0; i < sessionEntries.length; i += 1) {
      const { event, index } = sessionEntries[i];
      const recon = event.type === "session.reconciled"
        ? event.payload?.result?.reconciliation
        : null;
      if (recon && !Array.isArray(recon.replayed_events) && typeof recon.approved_by === "string" && recon.approved_by.length > 0) {
        const prefixDigest = sha256(history.slice(0, index).map((item) => JSON.stringify(item) + "\n").join(""));
        if (Array.isArray(recon.sources) && recon.sources.some((source) => source?.sha256 === prefixDigest)) {
          baselineIdx = i;
        }
      }
    }
  }
  const effectiveStartIdx = stretch !== null && sessionEntries[baselineIdx]?.event.payload.record.stretch > stretch ? 0 : baselineIdx;

  const stretchAuthByNum = new Map();
  const stretchRecoveryByNum = new Map();
  const stretchMaxTimeByNum = new Map();
  const unreplayedAnchors = new Map();
  const unreplayedReportsById = new Map();
  const seenUnreplayedGoals = new Set();
  if (maxStretch > 0) {
    let seenMaxStretch = 0;
    for (const { event, index } of sessionEntries.slice(effectiveStartIdx)) {
      if (replayedChain.has(index)) continue;
      const rec = event.payload.record;
      const evStretch = rec.stretch;
      const time = readTimestamp(event.timestamp);
      const authKey = rec.state === "recovery_wait"
        ? (rec.started_at === null ? stretchAuthWithoutStart(rec) : null)
        : stretchAuth(rec);
      const authNoStart = stretchAuthWithoutStart(rec);
      const sStart = rec.started_at === null ? null : readTimestamp(rec.started_at);

      if (stretch === null) {
        if (!["running", "checkpoint_wait", "recovery_wait"].includes(rec.state)) {
          fail("session_history_forked", `unrecognized session state ${rec.state}`, { session_id: sessionId, event_id: event.id, state: rec.state });
        }
        if (evStretch < seenMaxStretch) {
          fail("session_history_forked", "session stretch regressed across merged histories", {
            session_id: sessionId,
            previous_stretch: seenMaxStretch,
            stretch: evStretch,
            event_id: event.id,
          });
        }
        seenMaxStretch = evStretch;
        if (time === null) fail("session_time_unknown", "action timing history is unreadable", { session_id: sessionId, event_id: event.id });
        if (rec.state === "recovery_wait" && rec.started_at !== null) {
          fail("session_history_forked", "session stretch authorization diverged", { session_id: sessionId, event_id: event.id });
        }
        if (!stretchAuthByNum.has(evStretch)) {
          if (seenUnreplayedGoals.size > 0) {
            for (const g of seenUnreplayedGoals) {
              if (!rec.goal_ids.includes(g)) {
                fail("session_history_forked", "merged branch dropped an enrolled goal across stretches", { session_id: sessionId, stretch: evStretch, goal_id: g, event_id: event.id });
              }
            }
          }
          if (sStart !== null) {
            for (const [prevS, prevMaxTime] of stretchMaxTimeByNum) {
              if (prevS < evStretch && prevMaxTime > sStart) {
                fail("session_history_forked", "earlier stretch activity postdates next stretch start", { session_id: sessionId, previous_stretch: prevS, stretch: evStretch, event_id: event.id });
              }
            }
          }
          stretchAuthByNum.set(evStretch, { auth: rec.state === "recovery_wait" ? null : authKey, authNoStart });
        } else {
          const expected = stretchAuthByNum.get(evStretch);
          if (rec.state === "recovery_wait") {
            if (authNoStart !== expected.authNoStart) {
              fail("session_history_forked", "session stretch authorization diverged", { session_id: sessionId, event_id: event.id });
            }
            stretchRecoveryByNum.set(evStretch, true);
          } else {
            if (stretchRecoveryByNum.get(evStretch)) {
              fail("session_history_forked", "recovery_wait cannot appear in a forked or non-terminal stretch", { session_id: sessionId, event_id: event.id });
            }
            if (expected.auth === null) expected.auth = authKey;
            if (authKey !== expected.auth || authNoStart !== expected.authNoStart) {
              fail("session_history_forked", "session stretch authorization diverged across merged histories", { session_id: sessionId, event_id: event.id });
            }
          }
        }
        stretchMaxTimeByNum.set(evStretch, Math.max(stretchMaxTimeByNum.get(evStretch) ?? time, time));
        for (const g of rec.goal_ids) seenUnreplayedGoals.add(g);
      }
      if (!unreplayedAnchors.has(evStretch) && rec.state !== "recovery_wait") {
        unreplayedAnchors.set(evStretch, { auth: authKey, startedAtMs: sStart, intervalMs: rec.interval_ms, intervalSource: rec.interval_source });
      }
      if (event.type === "session.updated" && rec.state === "checkpoint_wait") {
        unreplayedReportsById.set(event.id, event);
      }
    }
  }
  const targetStretch = stretch ?? maxStretch;
  if (targetStretch <= 0) return null;
  const stretchEntries = sessionEntries.filter(({ event }) => event.payload.record.stretch === targetStretch);
  if (!stretchEntries.length) return stretch !== null ? { record: null, spans: [] } : null;

  const baseRecord = (stretchEntries.find(({ index }) => !replayedChain.has(index)) ?? stretchEntries[0]).event.payload.record;
  const baseAuth = stretchAuth(baseRecord);
  const baseAuthNoStart = stretchAuthWithoutStart(baseRecord);
  const stretchStartMs = readTimestamp(baseRecord.started_at);

  const replayChains = new Map();
  const sameStretchReplaySpans = [];
  const replayState = {
    replayChains,
    chainAnchorsByKey: new Map(),
    unreplayedAnchors,
    reportsOrigByKey: new Map(),
    reportsIdByKey: new Map(),
    unreplayedReportsById,
    originalIds,
    sameStretchReplaySpans,
  };
  for (const { event, index } of sessionEntries.slice(effectiveStartIdx)) {
    const replayKey = replayedChain.get(index);
    if (replayKey !== undefined) {
      stepReplayedChainEvent(replayState, { event, index, replayKey, sessionId, targetStretch, baseAuth });
    } else if (event.type === "session.reconciled") {
      const reconTime = readTimestamp(event.timestamp);
      if (reconTime === null) fail("session_time_unknown", "action timing history is unreadable", { session_id: sessionId, event_id: event.id });
      assertDirectReplayedChildrenClosed(replayChains, `${index}:`, reconTime, sessionId);
    }
  }

  const mainChains = [];
  const spans = [...sameStretchReplaySpans];
  let checkpointWaitTuple = null;
  let sawRecoveryWait = false;
  let recoveryWaitClosed = false;
  let latestTime = null;
  let latestTimestamp = null;
  const goalIds = [];
  const seenGoals = new Set();
  const runningTimestamps = [];
  let targetStretchHasReplay = false;
  const findOpenChain = (actionId) => {
    for (let i = mainChains.length - 1; i >= 0; i -= 1) {
      if (mainChains[i].active?.id === actionId) return mainChains[i];
    }
    return null;
  };
  let runningHasWaits = false;

  for (const { event, index } of stretchEntries) {
    const rec = event.payload.record;
    if (!["running", "checkpoint_wait", "recovery_wait"].includes(rec.state)) {
      fail("session_history_forked", `unrecognized session state ${rec.state}`, { session_id: sessionId, event_id: event.id, state: rec.state });
    }
    for (const goalId of rec.goal_ids) {
      if (!seenGoals.has(goalId)) {
        seenGoals.add(goalId);
        goalIds.push(goalId);
      }
    }
    const time = readTimestamp(event.timestamp);
    if (time === null) fail("session_time_unknown", "action timing history is unreadable", { session_id: sessionId, event_id: event.id });
    if (latestTime === null || time > latestTime) {
      latestTime = time;
      latestTimestamp = event.timestamp;
    }

    if (replayedChain.has(index)) {
      targetStretchHasReplay = true;
      continue;
    }

    if (rec.state === "recovery_wait") {
      if (rec.started_at !== null || stretchAuthWithoutStart(rec) !== baseAuthNoStart) {
        fail("session_history_forked", "session stretch authorization diverged", { session_id: sessionId, event_id: event.id });
      }
      sawRecoveryWait = true;
    } else {
      if (sawRecoveryWait) recoveryWaitClosed = true;
      if (stretchAuth(rec) !== baseAuth) {
        fail("session_history_forked", "session stretch authorization diverged across merged histories", { session_id: sessionId, event_id: event.id });
      }
    }

    if (rec.state === "checkpoint_wait") {
      if (rec.active_action !== null) {
        fail("session_history_forked", "checkpoint_wait event cannot carry an active_action", { session_id: sessionId, event_id: event.id });
      }
      if (!isValidCheckpointWaits(rec.waits)) {
        fail("session_history_forked", "checkpoint_wait carries an unrecognized wait shape", { session_id: sessionId, event_id: event.id });
      }
      const fp = fingerprint(rec.waits);
      const waitTime = readTimestamp(rec.waits[0].started_at);
      if (checkpointWaitTuple === null) checkpointWaitTuple = { fp, waits: rec.waits, waitTime };
      else if (checkpointWaitTuple.fp !== fp) {
        fail("session_history_forked", "divergent checkpoint_wait boundaries in active stretch", { session_id: sessionId, event_id: event.id });
      }
    } else if (rec.state === "running") {
      runningTimestamps.push(time);
      if (rec.waits.length > 0) runningHasWaits = true;
    }

    const finAct = event.payload?.result?.finished_action || null;
    const nextAct = rec.active_action;
    let chain;
    if (!nextAct && finAct) {
      chain = findOpenChain(finAct.id);
      if (!chain) {
        fail("session_time_unknown", "admitted action has no authenticated completion boundary", { session_id: sessionId });
      }
    } else if (nextAct && findOpenChain(nextAct.id)) {
      chain = findOpenChain(nextAct.id);
    } else {
      const current = mainChains.at(-1);
      const isBranchSafeWithoutAction = event.type === "session.continued"
        || event.type === "session.reconciled"
        || (event.type === "session.updated" && typeof event.payload?.result?.enrolled_goal === "string")
        || rec.state === "checkpoint_wait"
        || rec.state === "recovery_wait";
      const needsNewBranch = mainChains.length === 0
        || (current.previous !== null && time < current.previous)
        || (current.active !== null && (nextAct !== null || isBranchSafeWithoutAction));
      if (needsNewBranch) {
        mainChains.push({ previous: stretchStartMs, active: null, seenCheckpointWait: false });
      }
      chain = mainChains.at(-1);
    }
    if (chain.previous !== null && time < chain.previous) fail("session_time_unknown", "action history has regressed timing", { session_id: sessionId });
    if (chain.seenCheckpointWait && rec.state === "running") {
      fail("session_history_forked", "running event cannot follow checkpoint_wait in the same monotonic chain", { session_id: sessionId, event_id: event.id });
    }
    if (rec.state === "checkpoint_wait") {
      if (chain.active !== null) {
        fail("session_history_forked", "open active action cannot coexist with checkpoint_wait", { session_id: sessionId, event_id: event.id });
      }
      chain.seenCheckpointWait = true;
    }
    let next;
    try { next = actionBoundary(chain.active, event); }
    catch (error) {
      if (error.code === "session_time_unknown" && !error.details?.session_id) error.details = { ...(error.details || {}), session_id: sessionId };
      throw error;
    }
    if (chain.active && !next) spans.push({ started_at: chain.active.started_at, ended_at: event.timestamp });
    chain.active = next;
    chain.previous = time;
  }

  if (sawRecoveryWait && (mainChains.length > 1 || targetStretchHasReplay || recoveryWaitClosed)) {
    fail("session_history_forked", "recovery_wait cannot appear in a forked or non-terminal stretch", { session_id: sessionId });
  }
  if ((mainChains.length > 1 || targetStretchHasReplay) && runningHasWaits) {
    fail("session_history_forked", "running events cannot carry waits across forked branches", { session_id: sessionId });
  }
  const openChains = mainChains.filter((chain) => chain.active !== null);
  if (openChains.length > 1) {
    fail("session_history_forked", "multiple branches hold open active actions", { session_id: sessionId });
  }
  if (checkpointWaitTuple !== null) {
    if (openChains.length > 0) {
      fail("session_history_forked", "open active action cannot coexist with checkpoint_wait", { session_id: sessionId });
    }
    if (runningTimestamps.some((time) => time > checkpointWaitTuple.waitTime)) {
      fail("session_history_forked", "running event occurred after checkpoint_wait", { session_id: sessionId });
    }
    if (spans.some((span) => readTimestamp(span.started_at) > checkpointWaitTuple.waitTime || (span.ended_at !== null && readTimestamp(span.ended_at) > checkpointWaitTuple.waitTime))) {
      fail("session_history_forked", "action span occurred after checkpoint_wait", { session_id: sessionId });
    }
  }
  for (const chain of openChains) {
    spans.push({ started_at: chain.active.started_at, ended_at: null });
  }

  const lastRec = stretchEntries.at(-1).event.payload.record;
  const terminalRecovery = sawRecoveryWait;
  const state = terminalRecovery ? "recovery_wait" : checkpointWaitTuple ? "checkpoint_wait" : "running";
  const waits = terminalRecovery
    ? lastRec.waits
    : checkpointWaitTuple
      ? checkpointWaitTuple.waits
      : (mainChains.length === 1 && !targetStretchHasReplay ? lastRec.waits : []);
  const startedAt = terminalRecovery ? null : baseRecord.started_at;
  const activeAction = openChains.length === 1 ? openChains[0].active : null;
  const derived = {
    ...baseRecord,
    goal_ids: goalIds,
    recorded_at: latestTimestamp,
    state,
    waits,
    active_action: activeAction,
    started_at: startedAt,
  };
  validRecord(context, "session.schema.json", derived);
  return { record: derived, spans };
}

// governs: B-da39e2e2, B-ebfa5577, B-382b77b1, B-87942c6b, B-fc03ce58
export function readSession(context, fragment) {
  const ids = sessionIds(context).filter((id) => id.includes(fragment));
  if (!ids.length) fail("no_such_session", `no session matches ${fragment}`, { session: fragment });
  if (ids.length > 1) fail("ambiguous_id", `more than one session matches ${fragment}`, { matches: ids });
  const id = ids[0];
  const path = paths.session(context.workspace, id);
  const recovery = `gdd session resume --session ${id} --approved-by WHO`;
  // F-0013: conflict-marked local session.json must always refuse state_file_conflicted.
  let diskReadError = null;
  let diskRecord = null;
  if (existsSync(path)) {
    try { diskRecord = validRecord(context, "session.schema.json", readJson(path)); }
    catch (error) {
      passConflicted(error);
      diskReadError = error;
    }
  }
  let events;
  try {
    events = readSessionEvents(context);
  } catch (error) {
    passConflicted(error);
    fail("session_time_unknown", "session timing boundary is unreadable", { session_id: id, path, reason: error.message, recovery, recoverable: false });
  }
  const liveIds = journalSessionIds(events);
  if (liveIds.length > 1) {
    fail("session_time_unknown", "The repository has ambiguous session boundaries", {
      session_ids: liveIds,
      session_id: id,
      path,
      recoverable: false,
      recovery: `gdd session reconcile --select ${id} --from HEAD --from MERGE_HEAD --approved-by WHO`,
    });
  }
  if (!liveIds.includes(id)) {
    const retired = events.some((event) => (event.payload?.result?.reconciliation?.retired_sessions || []).includes(id));
    const recoverable = existsSync(paths.sessionEvents(context.workspace)) && !retired && liveIds.length === 0 && existsSync(path);
    fail("session_time_unknown", "session timing has no active boundary in journal", {
      session_id: id,
      path,
      recoverable,
      ...(recoverable ? { recovery } : {}),
    });
  }
  const projected = projectActiveStretch(context, events, id);
  if (!projected?.record) {
    fail("session_time_unknown", "session timing boundary is unreadable", { session_id: id, path, recovery, recoverable: false });
  }
  if (diskReadError) {
    fail("session_time_unknown", "session timing is unreadable", { session_id: id, path, reason: diskReadError.message, recovery, recoverable: true });
  }
  if (diskRecord) {
    if (diskRecord.id !== id) fail("session_time_unknown", "session snapshot identity does not match its directory", { session_id: id, path, recovery, recoverable: true });
    if (diskRecord.state !== "recovery_wait" && diskRecord.started_at === null) {
      fail("session_time_unknown", "session snapshot has lost its start boundary", { session_id: id, path, recovery, recoverable: true });
    }
  }
  return projected.record;
}

/** Union human waits clipped to this stretch. Workers never multiply wall time. */
// governs: B-da39e2e2
export function sessionTiming(record, now, additionalWaits = [], actions = []) {
  const start = readTimestamp(record.started_at);
  const end = readTimestamp(now);
  const recorded = readTimestamp(record.recorded_at);
  const unknown = { timing: "unknown", elapsed_working_ms: null, human_wait_ms: null, remaining_ms: null, checkpoint_due: null, reason: "session_time_unknown" };
  if (record.state === "recovery_wait" || start === null || end === null || recorded === null || end < start || end < recorded || !Number.isSafeInteger(record.interval_ms) || record.interval_ms <= 0) return unknown;
  let humanWait;
  try { humanWait = humanWaitDuration(start, end, [...record.waits, ...additionalWaits], actions); }
  catch (error) { if (error.code === "session_time_unknown") return unknown; throw error; }
  const elapsed = end - start - humanWait;
  return { timing: "known", elapsed_working_ms: elapsed, human_wait_ms: humanWait, remaining_ms: Math.max(0, record.interval_ms - elapsed), checkpoint_due: elapsed >= record.interval_ms };
}

/** Sweep both unions: an admitted action takes precedence over every wait. */
// governs: B-da39e2e2
function humanWaitDuration(start, end, waits, actions) {
  const boundaries = [];
  for (const [kind, spans] of [[0, waits], [1, actions]]) {
    for (const span of spans) {
      const from = readTimestamp(span.started_at);
      const until = span.ended_at === null ? end : readTimestamp(span.ended_at);
      if (from === null || until === null || until < from || from > end || until > end) fail("session_time_unknown", "timing span is unreadable or regressed");
      boundaries.push([Math.max(start, from), kind, 1], [Math.max(start, until), kind, -1]);
    }
  }
  boundaries.sort((a, b) => a[0] - b[0]);
  const counts = [0, 0];
  let previous = start;
  let duration = 0;
  for (const [time, kind, delta] of boundaries) {
    if (counts[0] > 0 && counts[1] === 0) duration += time - previous;
    counts[kind] += delta;
    previous = time;
  }
  return duration;
}

/** Admission and cleanup snapshots retain work even when its result failed. */
// governs: B-da39e2e2, B-ebfa5577, B-382b77b1, B-87942c6b, B-fc03ce58
function sessionActionSpans(context, record) {
  let history;
  try { history = readSessionEvents(context); }
  catch (error) { passConflicted(error); fail("session_time_unknown", "action timing history is unreadable", { reason: error.message }); }
  const projected = projectActiveStretch(context, history, record.id, { stretch: record.stretch });
  return projected ? projected.spans : [];
}

/** An event apart from its position in a journal: a replay changes only its id. */
// governs: B-700d3fde
function eventIdentity({ id: _id, ...rest }) {
  return fingerprint(rest);
}

/**
 * Walks every reconciliation from the last back. One this journal wrote names its replayed
 * events by this journal's ids; a copy another reconciliation replayed names them by its
 * source journal's ids, which only the replaying reconciliation's original_id translates.
 * Each replayed event is keyed to the chain of the innermost replay that brought it, so a
 * side that itself held a replay keeps that replay's events off its own clock. A copy that a
 * later copy also replayed is visited only through that copy, whose ids are its own. Returns the
 * copies' ids and, for strictSession, each replayed index's chain; a reconciliation of
 * strictSession that names an event this history lacks refuses.
 */
// governs: B-da39e2e2, B-700d3fde
function replayWalk(history, strictSession) {
  const copied = new Set();
  const chains = new Map();
  const originalIds = new Map();
  const positions = new Map(history.map((event, index) => [event.id, index]));
  const visit = (event, index, resolve, prefix, strict) => {
    const replayed = event.payload.result?.reconciliation?.replayed_events;
    if (!Array.isArray(replayed)) return;
    const bySource = new Map();
    const nested = [];
    for (const item of replayed) {
      const at = typeof item?.id === "string" ? resolve(item.id) : undefined;
      // A copy names events the replaying side already held, which were not replayed again: they have no place here.
      if (at === undefined || at >= index || typeof item.source !== "string") {
        if (strict) fail("session_time_unknown", "a replayed event is not in the history before its reconciliation", { event_id: event.id });
        continue;
      }
      const key = prefix + ":" + item.source;
      chains.set(at, key);
      if (!bySource.has(item.source)) bySource.set(item.source, new Map());
      if (typeof item.original_id === "string") {
        bySource.get(item.source).set(item.original_id, at);
        originalIds.set(at, item.original_id);
      }
      if (history[at].type === "session.reconciled") nested.push({ at, key, source: item.source });
    }
    // A copy's ids mean something only in the journal that wrote it. One that a later copy
    // here also replayed is read through that copy alone, never with this level's ids.
    nested.sort((left, right) => right.at - left.at);
    for (const { at, key, source } of nested) {
      if (copied.has(history[at].id)) continue;
      copied.add(history[at].id);
      const ids = bySource.get(source);
      visit(history[at], at, (id) => ids.get(id), key + ">" + at, false);
    }
  };
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const event = history[index];
    if (event.type !== "session.reconciled" || copied.has(event.id)) continue;
    visit(event, index, (id) => positions.get(id), String(index), strictSession !== null && event.session_id === strictSession);
  }
  return { copied, chains, originalIds };
}

/** Ids of reconciliations a later reconciliation replayed from another journal, at any depth. */
// governs: B-da39e2e2, B-700d3fde
function copiedReconciliations(history) {
  return replayWalk(history, null).copied;
}

/**
 * Maps each journal index a same-session reconciliation replayed, and that precedes it,
 * to a chain naming that reconciliation and the side the event came from — nested under
 * the copy that brought it when that side's own journal held the replay.
 */
// governs: B-da39e2e2, B-700d3fde
function replayedChains(history, sessionId) {
  return replayWalk(history, sessionId).chains;
}

// governs: B-da39e2e2, B-ebfa5577
function actionBoundary(active, event) {
  const next = event.payload.record.active_action;
  if (active && next?.id !== active.id) {
    if (next || fingerprint(event.payload.result.finished_action || null) !== fingerprint(active)) fail("session_time_unknown", "admitted action has no authenticated completion boundary");
  }
  if (next) {
    const start = readTimestamp(next.started_at);
    const expectedStart = readTimestamp(active?.started_at || event.timestamp);
    if (start === null || start > readTimestamp(event.timestamp)
      || expectedStart === null || start !== expectedStart) fail("session_time_unknown", "admitted action start is unreadable");
  }
  return next;
}

/**
 * A recorded assessment is re-derived by the validator its payload names. A payload that names none predates
 * validator identities: its recorded disposition is admitted once its shape is closed, because the validator
 * that produced it is unknown and the working tree's may judge it differently. A named identity this build
 * lacks is unreadable, never inferred.
 */
// governs: B-da39e2e2
// governs: B-f4c57de0
function assessmentDisposition(context, payload, request, reviewer, previous) {
  if (!Object.hasOwn(payload, "validator")) {
    if ((payload.code !== null && typeof payload.code !== "string") || typeof payload.positive !== "boolean"
      || !Array.isArray(payload.retained) || payload.retained.some((value) => typeof value !== "string")) fail("session_time_unknown", "assessment wait disposition is unreadable");
    // A basis that changed during review returns work to assessment whatever the validator found: the writer records review_stale, never positive, and keeps whatever was retained, with or without a reviewer.
    if (payload.code === "review_stale") {
      if (payload.positive !== false || payload.retained.some((value) => !PROPOSAL_EFFECTS.includes(value))) fail("session_time_unknown", "assessment wait disposition is unreadable");
      return;
    }
    // With no independent reviewer no validator ever produced a retained wait; that payload was assessment_required.
    if (!reviewer && (payload.code !== "assessment_required" || payload.positive !== false || payload.retained.length > 0)) fail("session_time_unknown", "assessment wait disposition is unreadable");
    // Every validator build returns positive only with no code and nothing retained, human_decision_required exactly when something is retained, and retained entries drawn from PROPOSAL_EFFECTS.
    if (payload.positive !== (payload.code === null && payload.retained.length === 0)
      || (payload.code === "human_decision_required") !== (payload.retained.length > 0)
      || payload.retained.some((value) => !PROPOSAL_EFFECTS.includes(value))) fail("session_time_unknown", "assessment wait disposition is unreadable");
    return;
  }
  const validate = typeof payload.validator === "string" ? PROPOSAL_ASSESSMENT_VALIDATORS.get(payload.validator) : null;
  if (!validate) fail("session_time_unknown", "assessment names a validator this controller does not know", { validator: payload.validator });
  const result = reviewer ? validate(context.processRoot, payload.stdout, request, previous)
    : { code: "assessment_required", positive: false, retained: [] };
  if (fingerprint(result.report || previous?.report || null) !== fingerprint(payload.report)) fail("session_time_unknown", "assessment report differs from its recorded source");
  // A changed semantic basis returns work to assessment, regardless of the raw report.
  // A spent advisor ladder records its last unreadable report (assessment_invalid) as no_eligible_assessor.
  const rederived = result.code === "assessment_invalid" && payload.code === "no_eligible_assessor" ? payload.code : (result.code || null);
  if (payload.code !== "review_stale" && (rederived !== payload.code
    || Boolean(result.positive) !== payload.positive
    || fingerprint(result.retained || []) !== fingerprint(payload.retained))) fail("session_time_unknown", "assessment wait disposition is unreadable");
}

/** Reconstruct the disposition from the controller's bound independent report. */
// governs: B-da39e2e2
function assessmentWaitBoundary(context, payload, proposals, assessments) {
  const request = assessmentRecordForm(payload?.request) ? payload.request : null;
  const proposal = proposals.get(payload?.proposal_id);
  if (!request || !proposal || request.protocol !== "gdd-proposal-assessment-request/1"
    || request.proposal_id !== payload.proposal_id || request.decision_id !== proposal.decision_id
    || request.proposal_revision !== proposal.revision || request.proposal_digest !== proposal.digest
    || fingerprint(request.payload) !== fingerprint(proposal.payload)
    || !proposal.producer?.run_id || fingerprint(request.producer) !== fingerprint(proposal.producer)
    || fingerprint(payload.provenance?.producer) !== fingerprint(proposal.producer)
    || typeof payload.stdout !== "string" || payload.stdout_fingerprint !== fingerprint(payload.stdout)) fail("session_time_unknown", "assessment wait boundary is unauthenticated");
  const reviewer = payload.provenance?.reviewer;
  if (reviewer && (!reviewer.run_id || reviewer.run_id === proposal.producer.run_id || reviewer.role !== "advisor"
    || !reviewer.rung?.provider || !reviewer.rung?.model)) fail("session_time_unknown", "assessment reviewer boundary is unreadable");
  const previous = request.correction ? assessments.get(payload.proposal_id) : null;
  assessmentDisposition(context, payload, request, reviewer, previous);
  assessments.set(payload.proposal_id, payload);
  return { decisionId: request.decision_id, retained: payload.code === "human_decision_required" };
}

/** Unknown boundary forms never supply a decision identity or a clock value. */
// governs: B-da39e2e2
function decisionWaitBoundary(context, event, proposals, assessments) {
  const assessment = event.type === "proposal.assessed" ? assessmentWaitBoundary(context, event.payload, proposals, assessments) : null;
  const decisionId = assessment?.decisionId || (event.type === "decision.proposed" ? event.payload?.proposal?.decision_id : event.payload?.node_id);
  if (typeof decisionId !== "string" || !/^DEC-[0-9]{4,}$/.test(decisionId) || readTimestamp(event.timestamp) === null) fail("session_time_unknown", "decision wait boundary is unreadable", { event_id: event.id, type: event.type });
  if (event.type === "decision.proposed") proposals.set(event.payload.proposal_id, event.payload.proposal);
  return { decisionId, startsWait: (event.type === "decision.requested" && requestWaitsOnPerson(event)) || assessment?.retained };
}

/**
 * A request routed to assessment is agent work, not a wait; one routed to a person,
 * or recorded before routing existed, is. Any other routing value is unreadable.
 */
// governs: B-da39e2e2
function requestWaitsOnPerson(event) {
  const routing = event.payload?.routing;
  if (routing === undefined || routing === "person") return true;
  if (routing === "assessment") return false;
  fail("session_time_unknown", "decision request routing is unreadable", { event_id: event.id, routing });
}

/** Person-routed and legacy requests and authenticated retained assessments are durable waits. */
// governs: B-da39e2e2
function humanDecisionWaits(context, events) {
  const waits = [];
  const pending = new Map();
  const proposals = new Map();
  const assessments = new Map();
  for (const event of events) {
    if (!["decision.requested", "decision.answered", "decision.resolved", "decision.proposed", "proposal.assessed"].includes(event.type)) continue;
    // Proposal production ends human waiting; independent assessment is work.
    const { decisionId, startsWait } = decisionWaitBoundary(context, event, proposals, assessments);
    if (startsWait) {
      if (!pending.has(decisionId)) pending.set(decisionId, event.timestamp);
    }
    else if (pending.has(decisionId)) {
      waits.push({ started_at: pending.get(decisionId), ended_at: event.timestamp });
      pending.delete(decisionId);
    }
  }
  for (const [decision_id, started_at] of pending) waits.push({ started_at, ended_at: null, decision_id });
  return waits;
}

// governs: B-da39e2e2, B-382b77b1
export function decisionWaits(context, record) {
  return record.goal_ids.flatMap((goalId) => {
    const path = paths.goalEvents(context.workspace, goalId);
    const unreadable = (message, details) => fail("session_time_unknown", message, { path, goal_journal: relative(context.workspace, path).split(sep).join("/"), ...details });
    if (!existsSync(path)) unreadable("goal timing history is missing");
    let loaded;
    try { loaded = loadEvents(path); }
    catch (error) { passConflicted(error); unreadable("goal timing history is unreadable", { reason: error.message }); }
    if (loaded.errors.length) unreadable("goal timing history is unreadable", { errors: loaded.errors });
    try { return humanDecisionWaits(context, loaded.events); }
    catch (error) { passConflicted(error); unreadable("goal timing history is unreadable", { reason: error.message }); }
  });
}

/** Unknown timing keeps its code and names the cause and the goal journal that produced it. */
// governs: B-da39e2e2
// governs: B-f4c57de0
function unknownTiming(error) {
  const { goal_journal, reason, errors } = error.details || {};
  return { timing: "unknown", elapsed_working_ms: null, human_wait_ms: null, remaining_ms: null, checkpoint_due: null, reason: error.code,
    cause: reason || (errors?.length ? JSON.stringify(errors) : error.message), ...(goal_journal ? { goal_journal } : {}) };
}

/** EPERM still means alive; a missing owner is retained historical timing. */
// governs: B-ebfa5577
// governs: B-b65aa9ac
function activeActionAlive(record) {
  if (!record.active_action?.owner_pid) return null;
  try { process.kill(record.active_action.owner_pid, 0); return true; }
  catch (error) { if (error.code === "ESRCH") return false; if (error.code === "EPERM") return true; throw error; }
}

// governs: B-da39e2e2
export function sessionStatus(context, record) {
  let timing;
  try { timing = sessionTiming(activeActionAlive(record) === false ? { ...record, state: "recovery_wait" } : record, context.now, decisionWaits(context, record), sessionActionSpans(context, record)); }
  catch (error) {
    if (error.code !== "session_time_unknown") throw error;
    timing = unknownTiming(error);
  }
  return { session_id: record.id, goal_ids: record.goal_ids, stretch: record.stretch, interval_ms: record.interval_ms, interval_source: record.interval_source, approved_by: record.approved_by, agreed_at: record.agreed_at, started_at: record.started_at, state: record.state, active_action: record.active_action, ...timing, wait_reason: timing.timing === "unknown" ? "session_time_unknown" : record.state === "checkpoint_wait" ? "checkpoint_waiting" : timing.checkpoint_due ? "checkpoint_due" : record.waits.some((wait) => wait.ended_at === null) ? "human_wait" : null, full_record: ".gdd/sessions/events.jsonl" };
}

// governs: B-44f4bf1c, B-6bf0f408
export const SESSION_LOCK_WAIT_MS = 5000;

/** A lock written by an older controller (a bare pid, no newline) is judged only once it is this old. */
// governs: B-44f4bf1c, B-6bf0f408
export const LEGACY_LOCK_SETTLE_MS = 1000;

/**
 * Remove the staging files `<lock>.<pid>.<12 hex>.tmp` beside the lock at `path` whose writer has exited: one that
 * died between linking its record into place and removing the staging file left it behind. Only that exact form is
 * judged, and only ESRCH proves the writer gone, so a live or unprovable writer's staging file stays.
 */
// governs: B-992e7c48
function removeDeadStaging(path) {
  const prefix = `${basename(path)}.`;
  for (const name of readdirSync(dirname(path))) {
    if (!name.startsWith(prefix)) continue;
    const match = /^([1-9][0-9]*)\.[0-9a-f]{12}\.tmp$/.exec(name.slice(prefix.length));
    if (!match || ownerAlive(Number(match[1]))) continue;
    rmSync(join(dirname(path), name), { force: true });
  }
}

/**
 * Create the lock at `path` already holding its owner record, `<pid>\n` unless `text` gives another: the record is written and
 * flushed to a private file first, then linked into place, so no reader ever sees the lock empty or
 * part-written. Refuses EEXIST, like openSync "wx", when the lock is already held. Returns an open fd.
 * Each attempt first removes staging files beside the lock left by writers that have exited.
 */
// governs: B-44f4bf1c, B-6bf0f408, B-4062f738, B-992e7c48, B-e66944f0
function resolveLockOptions(options, hookName, caller) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    fail("invalid_value", "platform adapter options must be an object", { options });
  }
  const { [hookName]: hook, ...adapterOptions } = options;
  if (Object.hasOwn(options, hookName) && typeof hook !== "function") {
    fail("invalid_value", `${caller} ${hookName} hook must be a function`, { [hookName]: hook });
  }
  return { adapter: resolveAdapterOption(adapterOptions), hook };
}

// governs: B-44f4bf1c, B-6bf0f408, B-4062f738, B-992e7c48, B-e66944f0
export function publishLock(path, text = `${process.pid}\n`, options = {}) {
  const { adapter, hook: link } = resolveLockOptions(options, "link", "publishLock");
  const doLink = link ?? linkSync;
  removeDeadStaging(path);
  const staged = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const fd = openSync(staged, "wx+");
  try {
    writeSync(fd, text);
    fsyncSync(fd);
    try {
      doLink(staged, path);
    } catch (error) {
      // On Windows NTFS, linking onto a delete-pending lock file fails with EPERM/EBUSY rather than EEXIST.
      if (adapter.retriesDirRenameLocks && (error.code === "EPERM" || error.code === "EBUSY")) {
        throw Object.assign(new Error(error.message), { code: "EEXIST", cause: error });
      }
      throw error;
    }
  } catch (error) {
    closeSync(fd);
    rmSync(staged, { force: true });
    throw error;
  }
  rmSync(staged, { force: true });
  return fd;
}

/**
 * Who owns the lock at `path`, from the one form each controller writes: "<pid>\n" (published whole), a bare
 * "<pid>" from an older controller once it is LEGACY_LOCK_SETTLE_MS old, or nothing yet. A bare pid younger than
 * that may still be mid-write, and an empty file is an older writer between create and write, so both are
 * "unwritten" and never judged. Any other text refuses unreadable.
 */
// governs: B-44f4bf1c, B-6bf0f408, B-e66944f0
export function readLockOwner(path, now = Date.now(), options = {}) {
  const { adapter, hook: open } = resolveLockOptions(options, "open", "readLockOwner");
  const doOpen = open ?? openSync;
  let fd;
  try { fd = doOpen(path, "r"); }
  catch (error) {
    if (error.code === "ENOENT") return { state: "released" };
    if (adapter.retriesDirRenameLocks && (error.code === "EPERM" || error.code === "EBUSY")) return { state: "unwritten" };
    throw error;
  }
  try {
    const before = fstatSync(fd);
    const text = readFileSync(fd, "utf8");
    const after = fstatSync(fd);
    const identity = { dev: after.dev, ino: after.ino, text };
    if (/^[1-9][0-9]*\n$/.test(text)) return { state: "owned", pid: Number(text.trim()), ...identity };
    if (text === "") return { state: "unwritten", ...identity };
    if (!/^[1-9][0-9]*$/.test(text)) return { state: "unreadable", ...identity };
    const settled = before.mtimeMs === after.mtimeMs && before.size === after.size && now - after.mtimeMs >= LEGACY_LOCK_SETTLE_MS;
    return settled ? { state: "owned", pid: Number(text), legacy: true, ...identity } : { state: "unwritten", ...identity };
  } finally { closeSync(fd); }
}

/** EPERM is a live process this user cannot signal; only ESRCH proves the owner gone. */
// governs: B-44f4bf1c, B-6bf0f408
function ownerAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === "ESRCH") return false; if (error.code === "EPERM") return true; throw error; }
}

/**
 * Whether the lock at `path` can be taken now. A lock whose owner has exited is removed only by the one process
 * holding `<path>.reclaim`, and only when the file still at `path` is the same file with the same owner it judged:
 * nothing but the reclaim holder removes another process's lock, so a live writer's new lock is never removed for
 * an old owner's death. "released" (gone or removed), "held" (live owner, or another reclaim in progress or
 * abandoned), "unwritten" (no owner yet), or a refusal for unreadable owner text.
 */
// governs: B-44f4bf1c, B-6bf0f408
export function reclaimLock(path) {
  const judged = readLockOwner(path);
  if (judged.state === "released" || judged.state === "unwritten") return judged.state;
  if (judged.state === "unreadable") fail("session_busy", "lock owner is unreadable", { path });
  if (ownerAlive(judged.pid)) return "held";
  const guard = `${path}.reclaim`;
  let fd;
  try { fd = publishLock(guard); }
  catch (error) { if (error.code === "EEXIST") return "held"; throw error; }
  try {
    const current = readLockOwner(path);
    if (current.state !== "owned" || current.dev !== judged.dev || current.ino !== judged.ino || current.text !== judged.text) return current.state === "released" ? "released" : "held";
    if (ownerAlive(current.pid)) return "held";
    rmSync(path, { force: true });
    return "released";
  } finally {
    try { closeSync(fd); } finally { rmSync(guard, { force: true }); }
  }
}

/** A reclaim guard left by a process that died while holding it is never taken over; a refusal names it for a person to delete. */
// governs: B-44f4bf1c, B-6bf0f408
export function reclaimGuardDetails(path) {
  const guard = `${path}.reclaim`;
  return existsSync(guard) ? { reclaim_guard: guard } : {};
}

/**
 * Take the lock at `path`, published whole with this process's record. A reclaiming caller waits up to `waitMs`
 * for a live holder and takes over a lock whose owner has exited; `reclaim: false` callers refuse at once and keep
 * their own deadlines.
 */
// governs: B-ebfa5577, B-44f4bf1c
export function acquireSessionLock(path, { reclaim = true, waitMs = SESSION_LOCK_WAIT_MS } = {}) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try { return publishLock(path); }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (!reclaim) fail("session_busy", "another writer holds the lock", { path });
    }
    const owner = reclaimLock(path);
    if (owner === "released") continue;
    if (Date.now() >= deadline) fail("session_busy", owner === "unwritten" ? "session lock owner is unreadable" : "another timing writer holds the session lock", { path, ...reclaimGuardDetails(path) });
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
}

/** The machine's user-level folder: GDD_HOME, or ~/.gdd when it is unset. Anything but an absolute path refuses. */
// governs: B-4062f738
export function gddHome() {
  const value = process.env.GDD_HOME;
  if (value === undefined) return join(homedir(), ".gdd");
  if (!isAbsolute(value)) fail("invalid_value", "GDD_HOME must be an absolute path", { variable: "GDD_HOME", value });
  return value;
}

/** A positive whole number of seconds, or 7200 when GDD_SUITE_WAIT_SECONDS is unset. */
// governs: B-4062f738
function suiteWaitMs() {
  const value = process.env.GDD_SUITE_WAIT_SECONDS;
  if (value === undefined) return 7200 * 1000;
  if (!/^[1-9][0-9]*$/.test(value)) fail("invalid_value", "GDD_SUITE_WAIT_SECONDS must be a positive whole number of seconds", { variable: "GDD_SUITE_WAIT_SECONDS", value });
  return Number(value) * 1000;
}

// governs: B-4062f738
const SUITE_LOCK_KEYS = ["host", "pid", "workspace", "goal_id", "run_id", "command", "started_at"];

/** The one holder form the controller writes; any other key, type or text is not a holder. */
// governs: B-4062f738
function suiteHolderForm(holder) {
  if (holder === null || typeof holder !== "object" || Array.isArray(holder)) return false;
  const keys = Object.keys(holder);
  if (keys.length !== SUITE_LOCK_KEYS.length || !SUITE_LOCK_KEYS.every((key) => keys.includes(key))) return false;
  return typeof holder.host === "string" && Number.isSafeInteger(holder.pid) && holder.pid > 0
    && typeof holder.workspace === "string" && typeof holder.command === "string"
    && [holder.goal_id, holder.run_id].every((value) => value === null || typeof value === "string")
    && readTimestamp(holder.started_at) !== null;
}

/** "released" when no lock is there, or the holder with the file identity it was read from; unparseable text refuses. */
// governs: B-4062f738
export function readSuiteLock(path) {
  let fd;
  try { fd = openSync(path, "r"); }
  catch (error) { if (error.code === "ENOENT") return { state: "released" }; throw error; }
  try {
    const { dev, ino } = fstatSync(fd);
    const text = readFileSync(fd, "utf8");
    let holder = null;
    try { holder = JSON.parse(text); } catch { holder = null; }
    if (!suiteHolderForm(holder)) fail("suite_lock_unreadable", `the suite lock at ${path} is not a holder record this controller writes; it is never taken over, so a person must check and remove it`, { path });
    return { state: "owned", holder, dev, ino, text };
  } finally { closeSync(fd); }
}

/**
 * Remove a lock whose holder on this host has exited, holding `<path>.reclaim` as reclaimLock does, and only when
 * the file still at `path` is the one judged: "reclaimed", "released" when its holder removed it first, or "held".
 */
// governs: B-4062f738
function reclaimSuiteLock(path, judged) {
  const guard = `${path}.reclaim`;
  let fd;
  try { fd = publishLock(guard); }
  catch (error) { if (error.code === "EEXIST") return "held"; throw error; }
  try {
    const current = readSuiteLock(path);
    if (current.state === "released") return "released";
    if (current.dev !== judged.dev || current.ino !== judged.ino || current.text !== judged.text) return "held";
    rmSync(path, { force: true });
    return "reclaimed";
  } finally {
    try { closeSync(fd); } finally { rmSync(guard, { force: true }); }
  }
}

/**
 * Take the machine's suite lock at `$GDD_HOME/suite.lock`, published whole with its holder record. A live holder,
 * or one on another host, is waited for up to GDD_SUITE_WAIT_SECONDS, telling `onWait` once; `noWait` or the
 * limit refuses suite_busy with the holder. A holder on this host whose pid is gone is reclaimed and reported.
 * A run started beneath the holder (GDD_SUITE_LOCK_HELD names this lock) is part of that run and takes nothing.
 */
// governs: B-4062f738
export function acquireSuiteLock({ workspace, goalId = null, runId = null, command, noWait = false, onWait = () => {} }) {
  const home = gddHome();
  const path = join(home, "suite.lock");
  if (process.env.GDD_SUITE_LOCK_HELD === path) return { path, nested: true, queued_ms: 0, reclaimed: null, release() {} };
  const waitMs = suiteWaitMs();
  try { mkdirSync(home, { recursive: true }); }
  catch (error) { fail("invalid_value", `GDD_HOME ${home} is not a folder the controller can create: ${error.message}`, { variable: "GDD_HOME", path: home }); }
  const requestedMs = Date.now();
  let reclaimed = null;
  let told = false;
  for (;;) {
    const holder = { host: hostname(), pid: process.pid, workspace, goal_id: goalId, run_id: runId, command, started_at: new Date().toISOString() };
    const text = JSON.stringify(holder) + "\n";
    try { closeSync(publishLock(path, text)); }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      const judged = readSuiteLock(path);
      if (judged.state === "released") continue;
      const local = judged.holder.host === hostname();
      if (local && !ownerAlive(judged.holder.pid)) {
        const outcome = reclaimSuiteLock(path, judged);
        if (outcome === "reclaimed") reclaimed = { holder: judged.holder, at: new Date().toISOString() };
        if (outcome !== "held") continue;
      }
      if (noWait || Date.now() - requestedMs >= waitMs) {
        fail("suite_busy", `another whole-suite run holds the suite lock: ${judged.holder.command} (pid ${judged.holder.pid} on ${judged.holder.host}, ${judged.holder.workspace})${local ? "" : "; a lock from another host is never reclaimed automatically"}`,
          { path, holder: judged.holder, waited_ms: Date.now() - requestedMs, ...reclaimGuardDetails(path) });
      }
      if (!told) { onWait(judged.holder, path); told = true; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
      continue;
    }
    return { path, nested: false, holder, queued_ms: Date.now() - requestedMs, reclaimed, release() {
      let current;
      try { current = readSuiteLock(path); } catch (error) { if (error.code === "suite_lock_unreadable") return; throw error; }
      if (current.state === "owned" && current.text === text) rmSync(path, { force: true });
    } };
  }
}

/**
 * Run `action` with GDD_SUITE_LOCK_HELD naming the held lock, so the commands it starts run as part of this run
 * rather than queueing behind it. The variable is restored afterwards, before the run snapshots its inputs again.
 */
// governs: B-4062f738
export function beneathSuiteLock(lock, action) {
  if (!lock || lock.nested) return action();
  const previous = process.env.GDD_SUITE_LOCK_HELD;
  process.env.GDD_SUITE_LOCK_HELD = lock.path;
  try { return action(); }
  finally { if (previous === undefined) delete process.env.GDD_SUITE_LOCK_HELD; else process.env.GDD_SUITE_LOCK_HELD = previous; }
}

/** Serialize timing writers. Reads and dry runs never create a lock or directory. */
// governs: B-ebfa5577
const sessionWriters = new Set();

// governs: B-ebfa5577, B-44f4bf1c
export function withSessionWrite(context, action) {
  if (context.dryRun || sessionWriters.has(context.workspace)) return action();
  const root = join(context.workspace, ".gdd");
  mkdirSync(root, { recursive: true });
  const path = join(root, ".sessions.lock");
  const fd = acquireSessionLock(path);
  try { sessionWriters.add(context.workspace); return action(); }
  finally { sessionWriters.delete(context.workspace); try { closeSync(fd); } finally { rmSync(path, { force: true }); } }
}

// governs: B-ebfa5577, B-382b77b1, B-87942c6b
function readSessionEvents(context) {
  const path = paths.sessionEvents(context.workspace);
  if (!existsSync(path)) return [];
  const loaded = loadEvents(path);
  if (loaded.errors.length) {
    refuseConflictedState(path, readText(path), loaded.errors.join("; "));
    fail("invalid_value", "session events are corrupt", { path, errors: loaded.errors });
  }
  return validSessionEvents(context, loaded.events);
}

/**
 * Rethrows a state_file_conflicted refusal, which the session readers would
 * otherwise rewrap as unknown timing and so report as an answer rather than
 * as the unfinished merge it is.
 */
// governs: B-382b77b1, B-87942c6b
function passConflicted(error) {
  if (error.code === "state_file_conflicted") throw error;
}

// governs: B-ebfa5577
// governs: B-fc03ce58
const LEGACY_SESSION_EVENT_ID = /^EVT-[0-9]{6}$/;
// governs: B-fc03ce58
const HASH_SESSION_EVENT_ID = /^EVT-h[0-9a-f]{16}$/;

/**
 * Derive a deterministic content-addressed session event identifier so parallel
 * branches append without sequential ID collisions (B-fc03ce58). Disambiguates
 * only when the derived identifier already appears in existingIds.
 */
// governs: B-fc03ce58
export function sessionEventId(body, existingIds = []) {
  const used = existingIds instanceof Set ? existingIds : new Set(existingIds);
  let candidate = `EVT-h${fingerprint(body).slice(0, 16)}`;
  let attempt = 1;
  while (used.has(candidate)) {
    candidate = `EVT-h${fingerprint({ body, attempt }).slice(0, 16)}`;
    attempt += 1;
  }
  return candidate;
}

// governs: B-ebfa5577, B-fc03ce58
function sessionEventValidationErrors(processRoot, events) {
  const errors = [];
  const seenIds = new Set();
  let seenHashId = false;
  for (const [index, event] of events.entries()) {
    const label = event?.id || `index ${index}`;
    const eventErrors = validateAgainst(processRoot, "session-event.schema.json", event, `session event ${label}`);
    if (eventErrors.length) {
      errors.push({ code: "invalid_value", message: "invalid session-event.schema.json", details: { errors: eventErrors }, report: eventErrors.join("; ") });
      continue;
    }
    if (seenIds.has(event.id)) {
      errors.push({ code: "invalid_value", message: "session event history has duplicate event identifiers", details: { id: event.id }, report: `session event ${event.id}: duplicate identifier` });
    }
    seenIds.add(event.id);
    if (LEGACY_SESSION_EVENT_ID.test(event.id)) {
      if (seenHashId) {
        errors.push({ code: "invalid_value", message: "session event history has an inconsistent boundary", details: { id: event.id }, report: `session event ${event.id}: legacy identifier cannot follow a content-derived identifier` });
      } else if (event.id !== `EVT-${String(index + 1).padStart(6, "0")}`) {
        errors.push({ code: "invalid_value", message: "session event history has an inconsistent boundary", details: { id: event.id, expected: `EVT-${String(index + 1).padStart(6, "0")}` }, report: `session event ${event.id}: legacy identifier breaks contiguous prefix sequence` });
      }
    } else if (HASH_SESSION_EVENT_ID.test(event.id)) {
      seenHashId = true;
    } else {
      errors.push({ code: "invalid_value", message: "session event history has an unrecognized event identifier", details: { id: event?.id }, report: `session event ${label}: unrecognized identifier` });
    }
    if (event.timestamp !== event.payload.record.recorded_at) {
      errors.push({ code: "invalid_value", message: "session event history has an inconsistent boundary", details: { id: event.id }, report: `session event ${event.id}: timestamp does not match record recorded_at` });
    }
    const configuration = event.type === "checkpoint.configured";
    const schema = configuration ? "checkpoint.schema.json" : "session.schema.json";
    const recordErrors = validateAgainst(processRoot, schema, event.payload.record, `session event ${event.id} record`);
    if (recordErrors.length) {
      errors.push({ code: "invalid_value", message: `invalid ${schema}`, details: { errors: recordErrors }, report: recordErrors.join("; ") });
      continue;
    }
    if (event.payload.record.interval_ms !== undefined && !Number.isSafeInteger(event.payload.record.interval_ms)) {
      errors.push({ code: "invalid_value", message: "interval milliseconds must be a safe integer", details: { id: event.id }, report: `session event ${event.id}: interval milliseconds must be a safe integer` });
    }
    if (event.session_id !== (configuration ? null : event.payload.record.id)) {
      errors.push({ code: "invalid_value", message: "session event identity does not match its record", details: { id: event.id }, report: `session event ${event.id}: identity does not match its record` });
    }
  }
  return errors;
}

// governs: B-7aaef650, B-ebfa5577, B-fc03ce58
function validSessionEvents(context, events) {
  const issues = sessionEventValidationErrors(context.processRoot, events);
  if (issues.length) fail(issues[0].code, issues[0].message, issues[0].details);
  return events;
}

/**
 * Validates `.gdd/sessions/events.jsonl` for CI and `gdd audit` consumers:
 * rejects malformed JSON/conflict lines, invalid schemas, duplicate IDs,
 * broken legacy prefixes, or legacy IDs appended after content-derived IDs.
 */
// governs: B-fc03ce58, B-ebfa5577
export function validateSessions(processRoot, workspace) {
  const path = paths.sessionEvents(workspace);
  if (!existsSync(path)) return [];
  const loaded = loadEvents(path);
  const errors = loaded.errors.map((error) => `sessions events.jsonl: ${error}`);
  for (const issue of sessionEventValidationErrors(processRoot, loaded.events)) errors.push(issue.report);
  return errors;
}

// governs: B-ebfa5577
function timingOperationId(context, base) {
  return context.explicitOperationId || deriveOperationId(context.intent, { base: base || "EVT-000000" });
}

// governs: B-ebfa5577
function priorSessionOperation(context, events) {
  if (context.explicitOperationId) return events.find((event) => event.operation_id === context.explicitOperationId);
  if (events.at(-1)?.operation_id === timingOperationId(context, events.at(-2)?.id)) return events.at(-1);
  return null;
}

/** Append-only timing stream uses the same state-relative intent discipline. */
// governs: B-ebfa5577
export function sessionReplay(context) {
  const events = readSessionEvents(context);
  if (context.explicitOperationId && (typeof context.explicitOperationId !== "string" || context.explicitOperationId.length < 8)) fail("invalid_value", "--operation-id must be at least eight characters");
  const prior = priorSessionOperation(context, events);
  if (prior && prior.payload.intent !== context.intent) fail("invalid_value", "operation id belongs to a different timing command intent");
  if (prior) return { events, replayed: true, operation_id: prior.operation_id, result: prior.payload.result };
  return { events, replayed: false, operation_id: timingOperationId(context, events.at(-1)?.id) };
}

/**
 * What the session log keeps of a report: everything but the goal views and
 * records, which live in the goals' own files, and how many it left out.
 */
// governs: B-3f609048
export function boundedReportResult(result, goalIds) {
  const { goals, records, ...kept } = result;
  return { ...kept, goal_ids: goalIds, omitted: { goals: Array.isArray(goals) ? goals.length : 0, records: Array.isArray(records) ? records.length : 0 } };
}

/** A stored session report result that still carries goal views or records. */
// governs: B-3f609048
function oversizedReport(event) {
  const result = event.payload.result;
  return event.type === "session.updated" && /^session report(?: |$)/.test(event.payload.intent)
    && (Array.isArray(result.goals) || Array.isArray(result.records));
}

/**
 * Rewrite the session log with every stored report result in the bounded
 * form, recording the size and sha256 of what each one lost. Every other
 * event is written back exactly as it was read.
 */
// governs: B-3f609048
export function compactSessionLog(context) {
  return withSessionWrite(context, () => {
    const path = paths.sessionEvents(context.workspace);
    const events = readSessionEvents(context);
    const changed = [];
    const lines = events.map(event => {
      const line = JSON.stringify(event);
      if (!oversizedReport(event)) return line;
      const { goals, records } = event.payload.result;
      const removed = JSON.stringify({ goals, records });
      const result = boundedReportResult(event.payload.result, event.payload.record.goal_ids);
      result.omitted = { ...result.omitted, bytes: Buffer.byteLength(removed), sha256: createHash("sha256").update(removed).digest("hex") };
      const compact = JSON.stringify({ ...event, payload: { ...event.payload, result } });
      changed.push({ id: event.id, bytes_before: Buffer.byteLength(line), bytes_after: Buffer.byteLength(compact) });
      return compact;
    });
    const before = existsSync(path) ? readFileSync(path).length : 0;
    const text = lines.length ? lines.join("\n") + "\n" : "";
    const summary = { ok: true, command: context.command, applied: !context.dryRun && changed.length > 0, ...(context.dryRun ? { dry_run: true } : {}),
      path: ".gdd/sessions/events.jsonl", events: events.length, changed, bytes_before: before, bytes_after: changed.length ? Buffer.byteLength(text) : before };
    if (context.dryRun || !changed.length) return summary;
    writeTextAtomic(path, text);
    readSessionEvents(context);
    return summary;
  });
}

/** Snapshot and event append roll back together on a failed write. */
// governs: B-ebfa5577, B-53f5909b, B-fc03ce58
export function prepareSessionCommit(context, replay, { type, record, path, sessionId = null, result }) {
  const schema = type === "checkpoint.configured" ? "checkpoint.schema.json" : "session.schema.json";
  validRecord(context, schema, record);
  const body = { schema_version: "1.0", type, timestamp: context.now, actor: context.actor, operation_id: replay.operation_id, session_id: sessionId, payload: { intent: context.intent, result, record } };
  const event = validRecord(context, "session-event.schema.json", { ...body, id: sessionEventId(body, replay.events.map((item) => item.id)) });
  const eventPath = paths.sessionEvents(context.workspace);
  const writes = [{ path, text: `${JSON.stringify(record, null, 2)}\n` }, { path: eventPath, text: `${replay.events.map((item) => JSON.stringify(item)).join("\n")}${replay.events.length ? "\n" : ""}${JSON.stringify(event)}\n` }].map((item) => ({ ...item, before: existsSync(item.path) ? readFileSync(item.path, "utf8") : null }));
  return { writes, result: { ok: true, command: context.command, applied: !context.dryRun, ...(context.dryRun ? { dry_run: true } : {}), ...result, event } };
}

// governs: B-ebfa5577
export function commitSession(context, replay, change) {
  const prepared = prepareSessionCommit(context, replay, change);
  if (!context.dryRun) writeAllOrNone({ records: prepared.writes, paths: prepared.writes.map(item => item.path), write: item => writeTextAtomic(item.path, item.text), restore: item => item.before === null ? rmSync(item.path, { force: true }) : writeTextAtomic(item.path, item.before) });
  return prepared.result;
}

/** Enrollment records coordination, without granting time or admitting work.
 * The caller holds the session lock and commits these writes with its own state.
 */
// governs: B-da39e2e2, B-ae66fe4b, B-ebfa5577
// governs: B-43b04114
export function goalSessionWrites(context, goalId) {
  if (context.dryRun) return [];
  const ids = sessionIds(context);
  if (!ids.length) return [];
  if (ids.length !== 1) fail("session_time_unknown", "The repository has ambiguous session boundaries", { session_ids: ids });
  const record = readSession(context, ids[0]);
  if (record.goal_ids.includes(goalId)) return [];
  if (readTimestamp(context.now) === null || readTimestamp(context.now) < readTimestamp(record.recorded_at)) fail("session_time_unknown", "Goal enrollment cannot regress the recorded session boundary");
  const enrollment = { ...context, explicitOperationId: null, intent: `${context.intent} enroll ${goalId}` };
  const joined = { ...record, goal_ids: [...record.goal_ids, goalId], recorded_at: context.now };
  return prepareSessionCommit(enrollment, sessionReplay(enrollment), {
    type: "session.updated", record: joined, path: paths.session(context.workspace, record.id), sessionId: record.id,
    result: { enrolled_goal: goalId },
  }).writes;
}

/** A safety answer's fresh timing agreement is separate from its decision. */
// governs: B-ebfa5577, B-da39e2e2, B-b65aa9ac, B-7aaef650, B-53f5909b
export function safetyAnswerTiming(context, goalId, decisionId, approver, override) {
  checkpointInterval(context, override);
  const ids = sessionIds(context);
  if (!ids.length) fail("session_required", "Start a human-agreed session before restarting its interval");
  if (ids.length !== 1) fail("session_time_unknown", "The repository has ambiguous session boundaries");
  const record = readSession(context, ids[0]);
  const status = sessionStatus(context, record);
  if (status.timing !== "known") fail("session_time_unknown", "Recover unknown timing with session resume before restarting");
  if (record.active_action) fail("session_busy", "Finish the admitted action before restarting its interval", { active_action: record.active_action });
  if (record.state === "checkpoint_wait") fail("checkpoint_waiting", "Continue the outstanding checkpoint with session resume");
  if (status.checkpoint_due) fail("checkpoint_due", "Continue the due checkpoint with session resume");
  const replay = sessionReplay(context);
  const interval = override === null ? { interval_ms: record.interval_ms, interval_source: record.interval_source } : checkpointInterval(context, override);
  const resumed = { ...record, ...interval, goal_ids: [...new Set([...record.goal_ids, goalId])], stretch: record.stretch + 1, approved_by: approver, agreed_at: context.now, started_at: context.now, recorded_at: context.now, state: "running", waits: [], authorization_operation: replay.operation_id };
  const authorization = { goal_id: goalId, decision_id: decisionId, approved_by: approver, agreed_at: context.now, previous_stretch: record.stretch, stretch: resumed.stretch, ...interval };
  return { ...prepareSessionCommit(context, replay, { type: "session.resumed", record: resumed, path: paths.session(context.workspace, record.id), sessionId: record.id, result: { timing_authorization: authorization } }), authorization };
}

// governs: B-7aaef650, B-ebfa5577
// governs: B-8c1a97fd
export function startSession(context, goalId, approver, override) {
  const interval = checkpointInterval(context, override);
  const replay = sessionReplay(context);
  if (replay.replayed) return { ok: true, command: context.command, applied: false, replayed: true, ...replay.result };
  for (const id of sessionIds(context, { allowInvalidJournal: true })) {
    const file = paths.session(context.workspace, id);
    if (existsSync(file)) {
      try { readJson(file); }
      catch (error) { passConflicted(error); }
    }
  }
  for (const id of journalSessionIds(replay.events)) {
    const existing = readSession(context, id);
    const status = sessionStatus(context, existing);
    const details = { session_id: id, recovery: `gdd session resume --session ${id} --approved-by WHO`, read: `gdd session status --session ${id}` };
    if (status.timing === "unknown") fail("session_time_unknown", "recover the existing repository session", details);
    if (existing.state === "checkpoint_wait") fail("checkpoint_waiting", "continue the waiting repository session", details);
    if (status.checkpoint_due) fail("checkpoint_due", "continue the due repository session", details);
    fail("session_exists", "use the running repository session rather than replacing its clock", details);
  }
  const id = `SESSION-${fingerprint({ workspace: context.workspace, operation: replay.operation_id }).slice(0, 24)}`;
  const record = { schema_version: "1.0", id, goal_ids: goalId === null ? [] : [goalId], stretch: 1, ...interval, approved_by: approver, agreed_at: context.now, started_at: context.now, recorded_at: context.now, state: "running", waits: [], active_action: null, authorization_operation: replay.operation_id };
  return commitSession(context, replay, { type: "session.started", record, path: paths.session(context.workspace, id), sessionId: id, result: { session: sessionStatus(context, record) } });
}

/** A new stretch keeps a session-sourced interval and otherwise takes the current repository setting. */
// governs: B-db2faf51
function stretchInterval(context, record, override) {
  return override === null && record.interval_source === "session" ? { interval_ms: record.interval_ms, interval_source: record.interval_source } : checkpointInterval(context, override);
}

// governs: B-7aaef650, B-ebfa5577
// governs: B-b65aa9ac
export function resumeSession(context, fragment, approver, override) {
  checkpointInterval(context, override); // Corrupt defaults refuse even when a stretch retains its setting.
  const replay = sessionReplay(context);
  if (replay.replayed) return { ok: true, command: context.command, applied: false, replayed: true, ...replay.result };
  let record;
  try { record = readSession(context, fragment); }
  catch (error) {
    if (error.code !== "session_time_unknown" || error.details?.recoverable === false) throw error;
    // Explicit human recovery can reconstruct the last intact controller event;
    // a read never performs this repair or starts a stretch.
    const id = error.details?.session_id;
    if (!id) throw error;
    let projected = null;
    try { projected = projectActiveStretch(context, replay.events, id)?.record || null; } catch {}
    const prior = replay.events.findLast((event) => event.session_id === id);
    const hasEmptyJournal = existsSync(paths.sessionEvents(context.workspace)) && replay.events.length === 0;
    const saved = projected || prior?.payload?.record || (hasEmptyJournal ? readJson(paths.session(context.workspace, id)) : null);
    if (!saved) throw error;
    record = validRecord(context, "session.schema.json", saved);
    if (record.id !== id) throw error;
    record = { ...record, state: "recovery_wait", started_at: null };
  }
  if (record.active_action) {
    if (activeActionAlive(record) !== false) fail("session_busy", "finish the admitted action before resuming", { active_action: record.active_action });
    record = { ...record, active_action: null, state: "recovery_wait", started_at: null };
  }
  const interval = stretchInterval(context, record, override);
  const { continuation: _staleContinuation, ...kept } = record; // A human resume ends any unattended continuation.
  const resumed = { ...kept, ...interval, stretch: record.stretch + 1, approved_by: approver, agreed_at: context.now, started_at: context.now, recorded_at: context.now, state: "running", waits: [], authorization_operation: replay.operation_id };
  return commitSession(context, replay, { type: "session.resumed", record: resumed, path: paths.session(context.workspace, record.id), sessionId: record.id, result: { session: sessionStatus(context, resumed), previous_stretch: record.stretch } });
}

/**
 * True when the goal can still take work: not cancelled, accepted, migrated or satisfied.
 * A satisfied or accepted goal whose landing is still owed counts as live under the
 * standing merge grant, because landing is then work an agent may do alone.
 */
// governs: B-db2faf51, B-6ea99994
export function liveGoal(context, goalId) {
  try {
    const goal = readJson(paths.goal(context.workspace, goalId));
    if (!["cancelled", "accepted", "migrated", "satisfied"].includes(goal.status)) return true;
    return ["satisfied", "accepted"].includes(goal.status) && goalLandingAuthorized(context.workspace, goal).authorized && goalNeedsLanding(context.workspace, goal);
  } catch { return true; }
}

/** Live goals of the session and which of them wait on a person's decision; `all` is true when every live goal waits. */
// governs: B-db2faf51, B-a10f3dfd
export function personWaitingGoals(context, record, needsPerson = null) {
  const live = record.goal_ids.filter((goalId) => liveGoal(context, goalId));
  // `needsPerson` is the queue's eligibility rule: it covers decisions, person-owned findings and exhausted retries, and spares a goal whose scoped decision leaves other work. Without it, any open decision wait holds the goal.
  const waiting = live.filter((goalId) => needsPerson ? needsPerson(context, goalId) : decisionWaits(context, { goal_ids: [goalId] }).some((wait) => wait.ended_at === null));
  const decisions = waiting.flatMap((goalId) => decisionWaits(context, { goal_ids: [goalId] }).filter((wait) => wait.ended_at === null && wait.decision_id).map((wait) => wait.decision_id));
  return { live, waiting, decisions, all: waiting.length > 0 && waiting.length === live.length };
}

/**
 * At its interval, with the continuation report written and something still
 * free of a person's wait, a session starts its next stretch with no approver.
 */
// governs: B-c058c646
export function continueSession(context, fragment, actor, needsPerson = null) {
  checkpointInterval(context);
  const replay = sessionReplay(context);
  if (replay.replayed) return { ok: true, command: context.command, applied: false, replayed: true, ...replay.result };
  const record = readSession(context, fragment);
  const status = sessionStatus(context, record);
  const details = { session_id: record.id, read: `gdd session status --session ${record.id}` };
  if (status.timing !== "known") fail("session_time_unknown", "Recover the session timing with session resume before continuing", details);
  if (record.active_action) fail("session_busy", "Finish the admitted action before continuing", { ...details, active_action: record.active_action });
  const safety = record.waits.filter((wait) => wait.reason === "safety" && wait.ended_at === null);
  if (safety.length) fail("person_waiting", "A safety stop waits on a person", { ...details, waits: safety });
  const reportCommand = `gdd session report --session ${record.id}`;
  if (record.state !== "checkpoint_wait") fail("report_required", status.checkpoint_due ? "Write the continuation report with session report before continuing" : "The interval has not ended; there is nothing to continue", { ...details, report: reportCommand });
  const { chains: replayedChain } = replayWalk(replay.events, record.id);
  const report = replay.events.findLast((event, index) => !replayedChain.has(index) && event.session_id === record.id && event.type === "session.updated" && event.payload?.record?.state === "checkpoint_wait" && event.payload.record.stretch === record.stretch);
  if (!report) fail("report_required", "The continuation report for this stretch is not recorded", { ...details, report: reportCommand });
  // A long-running session's goal_ids keep goals it already finished; only goals that can still take work count.
  const { waiting, all } = personWaitingGoals(context, record, needsPerson);
  if (all) fail("person_waiting", "Every goal in the session waits on a person", { ...details, waiting_goals: waiting });
  const continuation = { actor, report_event: report.id, report_reference: `${record.id}:${record.stretch}` };
  const continued = { ...record, ...stretchInterval(context, record, null), started_at: context.now, agreed_at: context.now, recorded_at: context.now, stretch: record.stretch + 1, approved_by: null, state: "running", waits: [], authorization_operation: replay.operation_id, continuation };
  return commitSession(context, replay, { type: "session.resumed", record: continued, path: paths.session(context.workspace, record.id), sessionId: record.id,
    result: { session: sessionStatus(context, continued), previous_stretch: record.stretch, continuation, waiting_goals: waiting } });
}

/** Timing retains millisecond boundaries even though goal events use seconds. */
// governs: B-da39e2e2
// governs: B-b65aa9ac
function actionClockContext(context) {
  const supplied = context.flags?.get("now")?.[0];
  const origin = supplied === undefined ? context.nowReadMs : readTimestamp(supplied);
  if (!Number.isSafeInteger(origin)) fail("invalid_value", "Action time must be a valid instant");
  return { ...context, now: new Date(origin + Math.max(0, Date.now() - context.nowReadMs)).toISOString() };
}

/** Resolve the repository clock, never initialize authority from a dispatch. */
// governs: B-ebfa5577, B-da39e2e2
// governs: B-b65aa9ac
// governs: B-8c1a97fd
export function admissionSession(context, goalId) {
  context = actionClockContext(context);
  checkpointInterval(context);
  const ids = sessionIds(context);
  if (!ids.length) fail("session_required", "A named human agreement is required before dispatch", { recovery: `gdd session start${goalId === null ? "" : ` --goal ${goalId}`} --approved-by WHO` });
  if (ids.length !== 1) fail("session_time_unknown", "The repository has ambiguous session boundaries", { session_ids: ids });
  const record = readSession(context, ids[0]);
  const status = sessionStatus(context, record);
  if (activeActionAlive(record) === false) fail("session_time_unknown", "The admitted action owner exited without recording its boundary", { session_id: record.id, recovery: `gdd session resume --session ${record.id} --approved-by WHO` });
  const details = { session_id: record.id, read: `gdd session status --session ${record.id}`, recovery: `gdd session resume --session ${record.id} --approved-by WHO` };
  if (status.timing === "unknown") fail("session_time_unknown", "Recover the repository timing boundary before dispatch", { ...details, ...(status.cause ? { cause: status.cause } : {}), ...(status.goal_journal ? { goal_journal: status.goal_journal } : {}) });
  return { record, status, details };
}

/** Registration, including the deadline check, is one serialized timing write. */
// governs: B-ebfa5577, B-da39e2e2
// governs: B-b65aa9ac
function registerSessionAction(context, goalId, action) {
  return withSessionWrite(context, () => {
    const { record, status, details } = admissionSession(context, goalId);
    const active = record.active_action;
    const inherited = process.env.GDD_SESSION_ID === record.id && process.env.GDD_SESSION_ACTION === active?.id;
    // Exact supported result applications belong to the inherited coder action;
    // they drain its admission rather than registering another worker.
    const resultApplication = inherited && active.command === "run" && active.role === "coder"
      && active.goal_id === goalId && ["work waive", "finding waive", "behavior remove"].includes(action.command);
    if (resultApplication) return { record, delegated: true, dryRun: context.dryRun };
    // Only the reviewer assigned by a certifier run is part of that admitted
    // invocation. Inherited identity is never permission for another worker.
    const delegated = inherited && action.command === "certify run" && active.command === "run" && active.role === "certifier"
      && active.goal_id === goalId && active.subject === action.subject && (!active.delegated || active.delegated_pid === process.pid);
    if (!delegated) {
      if (record.state === "checkpoint_wait") fail("checkpoint_waiting", "The checkpoint is reported; run session continue unless a person is awaited", { ...details, continue: `gdd session continue --session ${record.id} --actor WHO` });
      if (status.checkpoint_due) fail("checkpoint_due", "Finish the admitted action, report the checkpoint and await continuation", details);
      if (active) fail("session_busy", "Another bounded action is already admitted", { ...details, active_action: active });
    }
    if (context.dryRun) return { record, delegated, dryRun: true };
    const replay = sessionReplay({ ...context, explicitOperationId: null, intent: `${context.intent} admission ${fingerprint({ time: context.now, pid: process.pid, sequence: record.recorded_at })}` });
    const admitted = { ...record, recorded_at: context.now,
      goal_ids: goalId === null ? record.goal_ids : [...new Set([...record.goal_ids, goalId])],
      active_action: delegated ? { ...active, delegated: true, delegated_pid: process.pid } : { id: `ACTION-${replay.operation_id}`, goal_id: goalId, started_at: context.now, owner_pid: process.pid, ...action, delegated: false } };
    commitSession({ ...context, intent: `${context.intent} admit ${replay.operation_id}` }, replay, { type: "session.updated", record: admitted, path: paths.session(context.workspace, record.id), sessionId: record.id, result: { active_action: admitted.active_action } });
    return { record: admitted, delegated };
  });
}

/** Cleanup records the end even when the bounded action throws or overruns. */
// governs: B-ebfa5577, B-da39e2e2
// governs: B-b65aa9ac
function finishSessionAction(context, admission) {
  if (admission.dryRun || admission.delegated) return;
  withSessionWrite(context, () => {
      const finishedContext = { ...context, now: actionClockContext(context).now, explicitOperationId: null,
        intent: `${context.intent} finish ${admission.record.active_action.id}` };
      const record = readSession(finishedContext, admission.record.id);
      if (record.active_action?.id !== admission.record.active_action.id) fail("session_time_unknown", "The admitted action lost its timing boundary");
      const replay = sessionReplay(finishedContext);
      const finished = { ...record, recorded_at: finishedContext.now, active_action: null };
      commitSession(finishedContext, replay, { type: "session.updated", record: finished, path: paths.session(context.workspace, record.id), sessionId: record.id, result: { finished_action: record.active_action } });
  });
}

/** One bounded invocation owns its clock registration through result recording. */
// governs: B-ebfa5577, B-da39e2e2
// governs: B-b65aa9ac
export function withSessionAction(context, goalId, action, invoke) {
  context = actionClockContext(context);
  const admission = registerSessionAction(context, goalId, action);
  const env = { ...process.env, GDD_SESSION_ID: admission.record.id, GDD_SESSION_ACTION: admission.record.active_action?.id || "" };
  try { return invoke(env); }
  finally { finishSessionAction(context, admission); }
}


// governs: B-700d3fde
const RECONCILED_ROOT = ".gdd/sessions/reconciled";
// governs: B-700d3fde
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** Sessions a journal still answers for: a reconciliation's retired sessions keep their events but no snapshot. */
// governs: B-700d3fde
export function journalSessionIds(events) {
  const retired = new Set(
    events
      .filter((event) => event?.type === "session.reconciled")
      .flatMap((event) => event?.payload?.result?.reconciliation?.retired_sessions || []),
  );
  return [...new Set(
    events
      .map((event) => event?.session_id)
      .filter((id) => typeof id === "string" && /^SESSION-[a-f0-9]{24}$/.test(id) && !retired.has(id)),
  )];
}

/**
 * Inspect committed session histories across git refs (e.g. `HEAD`, `MERGE_HEAD`).
 * Returns how many refs hold session files and the sorted unique live session IDs across them.
 */
// governs: B-700d3fde, B-4a415a3b
export function listCommitSessionIds(context, refs = ["HEAD", "MERGE_HEAD"]) {
  const foundIds = new Set();
  let refsWithSessions = 0;
  for (const ref of refs) {
    const resolved = gitBytes(context, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
    if (resolved.status !== 0) continue;
    const commit = resolved.stdout.toString().trim();
    const hasJournal = gitBytes(context, "cat-file", "-e", `${commit}:.gdd/sessions/events.jsonl`).status === 0;
    const tree = gitBytes(context, "ls-tree", "--name-only", `${commit}:.gdd/sessions`);
    const snapshotIds = tree.status === 0
      ? tree.stdout.toString().split("\n").filter((name) => /^SESSION-[a-f0-9]{24}$/.test(name))
      : [];
    if (!hasJournal && !snapshotIds.length) continue;
    refsWithSessions += 1;
    for (const id of snapshotIds) foundIds.add(id);
    if (hasJournal) {
      const shown = gitBytes(context, "cat-file", "--filters", `${commit}:.gdd/sessions/events.jsonl`);
      if (shown.status === 0) {
        const source = readJournalSource(context, ref, shown.stdout);
        for (const id of journalSessionIds(source.events)) foundIds.add(id);
      }
    }
  }
  return {
    refsWithSessions,
    sessionIds: [...foundIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  };
}

// governs: B-700d3fde
function gitBytes(context, ...args) {
  return spawnSync("git", ["-C", context.workspace, "-c", "core.autocrlf=false", "-c", "core.longpaths=true", ...args], { maxBuffer: 2 ** 31 - 1, env: gitProcessEnv() });
}

/** One journal's exact text and validated events; anything else refuses and names where it came from. */
// governs: B-700d3fde
function readJournalSource(context, label, bytes) {
  const malformed = (reason) => fail("session_journal_malformed", "A session history cannot be reconciled until it reads whole", { source: label, reason });
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) malformed("the journal is not valid UTF-8");
  if (text !== "" && !text.endsWith("\n")) malformed("the journal's last line is incomplete");
  const lines = text === "" ? [] : text.slice(0, -1).split("\n");
  let events;
  try { events = validSessionEvents(context, lines.map((line) => JSON.parse(line))); }
  catch (error) { malformed(error.details?.errors ? JSON.stringify(error.details.errors) : error.message); }
  return { label, text, lines, events, digest: sha256(text) };
}

/** Latest record of each session the journal names, which its own snapshot must match when it has one. */
// governs: B-700d3fde
function checkSnapshots(source) {
  for (const id of new Set(source.events.map((event) => event.session_id).filter(Boolean))) {
    const snapshot = source.snapshots.find((item) => item.id === id);
    if (!snapshot) continue;
    let same = false;
    try { same = fingerprint(JSON.parse(snapshot.text)) === fingerprint(source.events.findLast((event) => event.session_id === id).payload.record); } catch { same = false; }
    if (!same) fail("session_journal_malformed", "A session snapshot does not match its journal", { source: source.label, session_id: id });
  }
}

/**
 * A snapshot is archived under the digest of its bytes, so it must read whole
 * before anything is written: text git left with conflict markers, or any
 * other unparseable snapshot, would otherwise become a permanent canonical
 * record no edit can repair.
 */
// governs: B-700d3fde
function readSnapshotSource(label, id, bytes, recovery = null) {
  const malformed = (reason) => fail("session_journal_malformed", "A session snapshot cannot be reconciled until it reads whole", { source: label, session_id: id, reason, ...(recovery ?? {}) });
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) malformed("the snapshot is not valid UTF-8");
  let record;
  try { record = JSON.parse(text); } catch (error) { malformed(/^(<{7}|={7}|>{7})/m.test(text) ? "the snapshot holds git conflict markers" : error.message); }
  if (record === null || typeof record !== "object" || Array.isArray(record)) malformed("the snapshot is not a session record");
  return { id, text };
}

// governs: B-700d3fde
function refSource(context, ref) {
  if (typeof ref !== "string" || ref.startsWith("-")) fail("invalid_value", "--from must name a git commit", { from: ref });
  const resolved = gitBytes(context, "rev-parse", "--verify", "--quiet", ref + "^{commit}");
  if (resolved.status !== 0) fail("session_source_unreadable", "--from must name a commit this repository has", { from: ref });
  const commit = resolved.stdout.toString().trim();
  const show = (path) => gitBytes(context, "cat-file", "--filters", commit + ":" + path);
  const journal = gitBytes(context, "cat-file", "-e", commit + ":.gdd/sessions/events.jsonl").status === 0 ? show(".gdd/sessions/events.jsonl") : null;
  if (journal && journal.status !== 0) fail("session_source_unreadable", "git could not read the journal at this commit", { from: ref, commit, reason: journal.stderr.toString() });
  const source = { ...readJournalSource(context, ref, journal ? journal.stdout : Buffer.alloc(0)), ref, commit, snapshots: [] };
  const tree = gitBytes(context, "ls-tree", "--name-only", commit + ":.gdd/sessions");
  for (const id of tree.status === 0 ? tree.stdout.toString().split("\n").filter((name) => /^SESSION-[a-f0-9]{24}$/.test(name)) : []) {
    const snapshot = show(".gdd/sessions/" + id + "/session.json");
    if (snapshot.status !== 0) fail("session_source_unreadable", "git could not read a session snapshot at this commit", { from: ref, commit, session_id: id });
    source.snapshots.push(readSnapshotSource(ref, id, snapshot.stdout));
  }
  checkSnapshots(source);
  return source;
}

/** The working tree counts too: it may hold events no commit has, and a conflicted journal is kept as raw bytes. */
// governs: B-700d3fde, B-fc03ce58
function workingSource(context, sources = []) {
  const path = paths.sessionEvents(context.workspace);
  const snapshots = [];
  // Mid-merge, the recovery names every conflicted session file at once: checking out either side's
  // copies of them all lets a rerun complete, because each side's history is read from its commit.
  const listed = gitBytes(context, "ls-files", "--unmerged", "--", ".gdd/sessions").stdout?.toString() ?? "";
  const conflictedPaths = new Set(listed.split("\n").filter(Boolean).map((line) => line.slice(line.indexOf("\t") + 1)));
  const isUnmerged = (relative) => conflictedPaths.has(relative);
  const sessionFiles = (relative) => [...(isUnmerged(".gdd/sessions/events.jsonl") ? [".gdd/sessions/events.jsonl"] : []),
    ...[...conflictedPaths].filter((item) => /^\.gdd\/sessions\/SESSION-[a-f0-9]{24}\/session\.json$/.test(item) && item !== relative).sort(), relative];
  const recovery = (relative) => ({ recovery: `git checkout HEAD -- ${sessionFiles(relative).join(" ")}`,
    recovery_alternative: `git checkout MERGE_HEAD -- ${sessionFiles(relative).join(" ")}`,
    recovery_reason: "either side's session files let a rerun complete: every side's history is read from its commit and the selected snapshot is rewritten from the journal" });
  const sourceIds = sources.flatMap((source) => [
    ...source.events.map((event) => event.session_id),
    ...source.snapshots.map((item) => item.id),
  ]);
  const workingIds = [...new Set([...sessionIds(context, { allowInvalidJournal: true }), ...sourceIds])].filter(Boolean).sort();
  for (const id of workingIds) {
    const dir = join(paths.sessionsRoot(context.workspace), id);
    if (!existsSync(dir)) continue;
    const extra = readdirSync(dir).filter((name) => name !== "session.json");
    if (extra.length) fail("session_journal_malformed", "A session directory holds files reconciliation would not keep", { session_id: id, files: extra });
    const file = join(dir, "session.json");
    if (existsSync(file)) {
      const relative = ".gdd/sessions/" + id + "/session.json";
      snapshots.push(readSnapshotSource("working tree", id, readFileSync(file), isUnmerged(relative) ? recovery(relative) : null));
    }
  }
  const bytes = existsSync(path) ? readFileSync(path) : null;
  const unmerged = isUnmerged(".gdd/sessions/events.jsonl");
  if (bytes === null) return { journal: null, raw: null, snapshots };
  if (unmerged) {
    // A reconciliation already wrote this still-unmerged path: read it so a rerun finishes that one, not a second.
    let written = null;
    try { written = readJournalSource(context, "working tree", bytes); } catch { written = null; }
    if (written?.events.at(-1)?.type === "session.reconciled") return { journal: { ...written, ref: null, commit: null, snapshots: [] }, raw: null, snapshots };
    return { journal: null, raw: bytes.toString("utf8"), snapshots };
  }
  try {
    const journal = { ...readJournalSource(context, "working tree", bytes), ref: null, commit: null, snapshots: [] };
    return { journal, raw: null, snapshots };
  } catch (error) {
    if (error?.code === "session_journal_malformed" && sources.length) {
      const text = bytes.toString("utf8");
      const validUtf8 = Buffer.from(text, "utf8").equals(bytes);
      const sourceLines = new Set(sources.flatMap((source) => source.lines));
      const normalized = text.replace(/\r\n/g, "\n");
      const lines = normalized === "" ? [] : normalized.endsWith("\n") ? normalized.slice(0, -1).split("\n") : null;
      if (validUtf8 && lines !== null && lines.length > 0 && lines.every((line) => sourceLines.has(line))) {
        return { journal: null, raw: text, snapshots };
      }
    }
    throw error;
  }
}

/** Pick the one journal that holds the selected session's whole history, or say that a person has to. */
// governs: B-700d3fde
function selectedJournal(sources, sessionId, selectFrom) {
  const history = (source) => source.lines.filter((_, index) => source.events[index].session_id === sessionId);
  const holding = sources.filter((source) => history(source).length);
  if (!holding.length) fail("no_such_session", "No source journal records this session, so nothing authorizes it", { session: sessionId });
  if (selectFrom !== null) {
    const chosen = holding.find((source) => source.ref === selectFrom || source.commit === selectFrom);
    if (!chosen) fail("session_source_unreadable", "--select-from must be one of the --from commits that records this session", { select_from: selectFrom, session: sessionId });
    return chosen;
  }
  const longest = holding.reduce((best, source) => history(source).length > history(best).length ? source : best);
  const best = history(longest);
  const forked = holding.filter((source) => history(source).some((line, index) => line !== best[index]));
  if (forked.length) fail("session_history_forked", "This session continued differently on more than one side; name the side whose history is authorized with --select-from", { session: sessionId, sources: holding.map((source) => source.label) });
  return longest;
}

/** Build the shared common-prefix baseline across all `holding` sources from unfiltered `source.events`. */
// governs: B-700d3fde, B-da39e2e2, B-fc03ce58
function commonSessionAnchor(holding, sessionId) {
  const keyed = holding.map((source) => source.events.map((event) => ({ event, key: eventIdentity(event) })));
  const minLen = Math.min(...keyed.map((items) => items.length));
  let prefixLen = 0;
  while (prefixLen < minLen && keyed.every((items) => items[prefixLen].key === keyed[0][prefixLen].key)) {
    prefixLen += 1;
  }
  if (prefixLen === 0) return null;
  const prefix = holding[0].events.slice(0, prefixLen);
  if (!prefix.some((event) => event.session_id === sessionId)) return null;

  let walkedPrefix;
  try { walkedPrefix = replayWalk(prefix, sessionId); }
  catch { return null; }
  const { chains: replayedChain, originalIds } = walkedPrefix;

  const unreplayedAnchors = new Map();
  const unreplayedReportsById = new Map();
  let stretch = 0;
  let auth = null;
  let intervalMs = null;
  let intervalSource = null;
  let startedAtMs = null;
  let lastTime = null;
  let active = null;
  let seenCheckpointWait = false;
  let lastState = null;

  for (const [index, event] of prefix.entries()) {
    if (event.session_id !== sessionId || replayedChain.has(index)) continue;
    const rec = event.payload?.record;
    if (!rec) return null;
    if (!["running", "checkpoint_wait", "recovery_wait"].includes(rec.state)) return null;
    const time = readTimestamp(event.timestamp);
    if (time === null) return null;
    if (rec.state === "recovery_wait") {
      lastState = "recovery_wait";
      lastTime = time;
      continue;
    }
    lastState = rec.state;
    const sStart = readTimestamp(rec.started_at);
    if (sStart === null) return null;
    if (rec.stretch !== stretch) seenCheckpointWait = false;
    stretch = rec.stretch;
    auth = stretchAuth(rec);
    intervalMs = rec.interval_ms;
    intervalSource = rec.interval_source;
    startedAtMs = sStart;
    lastTime = time;
    if (!unreplayedAnchors.has(stretch)) {
      unreplayedAnchors.set(stretch, { stretch, auth, startedAtMs: sStart, intervalMs, intervalSource });
    }
    if (rec.state === "checkpoint_wait") {
      if (!isValidCheckpointWaits(rec.waits)) return null;
      seenCheckpointWait = true;
      if (event.type === "session.updated") unreplayedReportsById.set(event.id, event);
    }
    try { active = actionBoundary(active, event); }
    catch { return null; }
  }
  if (stretch <= 0 || auth === null || lastState === "recovery_wait" || active !== null) return null;

  const prefixReplayState = {
    replayChains: new Map(),
    chainAnchorsByKey: new Map(),
    unreplayedAnchors,
    reportsOrigByKey: new Map(),
    reportsIdByKey: new Map(),
    unreplayedReportsById,
    originalIds,
    sameStretchReplaySpans: [],
  };
  if (replayedChain.size > 0) {
    try {
      for (const [index, event] of prefix.entries()) {
        if (event.session_id !== sessionId) continue;
        const replayKey = replayedChain.get(index);
        if (replayKey !== undefined) {
          stepReplayedChainEvent(prefixReplayState, { event, index, replayKey, sessionId, targetStretch: stretch, baseAuth: auth });
        } else if (event.type === "session.reconciled") {
          const reconTime = readTimestamp(event.timestamp);
          if (reconTime === null) return null;
          assertDirectReplayedChildrenClosed(prefixReplayState.replayChains, `${index}:`, reconTime, sessionId);
        }
      }
    } catch {
      return null;
    }
  }
  const prefixReplayAnchors = [...prefixReplayState.chainAnchorsByKey.values()].reverse();
  const prefixReplayReports = [];
  for (const key of [...prefixReplayState.reportsIdByKey.keys()].reverse()) {
    prefixReplayReports.push(prefixReplayState.reportsOrigByKey.get(key), prefixReplayState.reportsIdByKey.get(key));
  }

  return {
    prefixLen,
    stretch,
    auth,
    intervalMs,
    intervalSource,
    startedAtMs,
    lastTime,
    active,
    seenCheckpointWait,
    unreplayedAnchors,
    unreplayedReportsById,
    prefixReplayAnchors,
    prefixReplayReports,
  };
}

/** Validate one post-prefix tail or nested replayed chain event under strict autonomous continuation rules. */
// governs: B-700d3fde, B-da39e2e2, B-fc03ce58
function verifyAutonomousTailStep(state, event, origId, {
  commonAnchor,
  sessionId,
  lookupReport,
  lookupAnchor,
  assertChildrenClosed,
}) {
  const rec = event.payload?.record;
  if (!rec || rec.id !== sessionId || event.timestamp !== rec.recorded_at) return false;
  const time = readTimestamp(event.timestamp);
  if (time === null) return false;
  if (rec.state !== "running" && rec.state !== "checkpoint_wait") return false;
  if (rec.interval_ms !== commonAnchor.intervalMs || rec.interval_source !== commonAnchor.intervalSource) return false;

  if (event.type === "session.resumed") {
    if (state.initialized) {
      if (state.active !== null || rec.stretch !== state.stretch + 1 || time < state.lastTime) return false;
    }
    if (rec.approved_by !== null || rec.state !== "running" || !Array.isArray(rec.waits) || rec.waits.length > 0 || rec.active_action !== null) {
      return false;
    }
    const reportEvent = isAutonomousContinuationObject(rec.continuation, sessionId, rec.stretch - 1, lookupReport);
    if (!reportEvent) return false;
    const repRec = reportEvent.payload.record;
    if (repRec.interval_ms !== commonAnchor.intervalMs || repRec.interval_source !== commonAnchor.intervalSource) return false;
    const repMs = readTimestamp(reportEvent.timestamp);
    const startMs = readTimestamp(rec.started_at);
    if (repMs === null || startMs === null || startMs < repMs || time < startMs) return false;
    if (state.initialized && startMs < state.lastTime) return false;
    state.initialized = true;
    state.stretch = rec.stretch;
    state.auth = stretchAuth(rec);
    state.startedAtMs = startMs;
    state.lastTime = time;
    state.active = null;
    state.seenCheckpointWait = false;
    state.didContinue = true;
    recordChainAnchor(state.anchors, rec.stretch, { stretch: rec.stretch, auth: state.auth, startedAtMs: startMs, intervalMs: rec.interval_ms, intervalSource: rec.interval_source, seenCheckpointWait: false });
    return true;
  }

  if (event.type !== "session.updated" && event.type !== "session.reconciled") return false;
  if (!state.initialized) {
    const anchor = lookupAnchor(rec.stretch, stretchAuth(rec));
    if (!anchor || anchor.auth === null || stretchAuth(rec) !== anchor.auth) return false;
    state.initialized = true;
    state.stretch = rec.stretch;
    state.auth = anchor.auth;
    state.startedAtMs = anchor.startedAtMs;
    state.lastTime = anchor.startedAtMs;
    state.active = null;
    state.seenCheckpointWait = Boolean(anchor.seenCheckpointWait);
    recordChainAnchor(state.anchors, rec.stretch, { ...anchor, seenCheckpointWait: Boolean(anchor.seenCheckpointWait) });
  } else if (rec.stretch !== state.stretch || stretchAuth(rec) !== state.auth) {
    return false;
  }

  if (state.lastTime === null || time < state.lastTime) return false;
  if (state.seenCheckpointWait && rec.state === "running") return false;
  if (rec.state === "checkpoint_wait") {
    if (rec.active_action !== null || !isValidCheckpointWaits(rec.waits)) return false;
    state.seenCheckpointWait = true;
    const stretchAnchor = state.anchors.get(rec.stretch);
    if (stretchAnchor) stretchAnchor.seenCheckpointWait = true;
    state.reportsById.set(event.id, event);
    if (origId) state.reportsByOrigId.set(origId, event);
  } else if (!Array.isArray(rec.waits) || rec.waits.length > 0) {
    return false;
  }

  if (event.type === "session.reconciled") {
    if (state.active !== null) return false;
    const recon = event.payload?.result?.reconciliation;
    if (!recon || recon.approved_by !== null || !Array.isArray(recon.replayed_events)) return false;
    if (!Array.isArray(recon.retired_sessions) || recon.retired_sessions.length > 0) return false;
    if (!assertChildrenClosed(time)) return false;
  }

  if (!state.active && !rec.active_action && event.payload?.result?.finished_action) return false;
  try {
    state.active = actionBoundary(state.active, event);
  } catch {
    return false;
  }
  state.lastTime = time;
  return true;
}

/** Verify one source's unfiltered post-prefix tail using `replayWalk` to partition unreplayed vs replayed chains. */
// governs: B-700d3fde, B-da39e2e2, B-fc03ce58
function verifyAutonomousSourceTail(source, commonAnchor, sessionId) {
  let walked;
  try { walked = replayWalk(source.events, sessionId); }
  catch { return null; }
  const { chains: replayedChain, originalIds } = walked;
  const mainState = {
    initialized: true,
    stretch: commonAnchor.stretch,
    auth: commonAnchor.auth,
    startedAtMs: commonAnchor.startedAtMs,
    lastTime: commonAnchor.lastTime,
    active: commonAnchor.active,
    seenCheckpointWait: commonAnchor.seenCheckpointWait,
    didContinue: false,
    anchors: new Map(commonAnchor.unreplayedAnchors),
    reportsById: new Map(),
    reportsByOrigId: new Map(),
  };
  const replayedStates = new Map();
  const childrenClosed = (prefix, reconTime) => {
    for (const [key, seg] of replayedStates) {
      if (!key.startsWith(prefix) || key.slice(prefix.length).includes(">")) continue;
      if (seg.lastTime > reconTime || seg.active !== null) return false;
    }
    return true;
  };
  const chainAncestors = (replayKey) => {
    const keys = [];
    let cursor = replayKey;
    while (cursor) {
      const gt = cursor.lastIndexOf(">");
      if (gt === -1) break;
      cursor = cursor.slice(0, gt);
      keys.push(cursor);
    }
    return keys;
  };

  for (let index = commonAnchor.prefixLen; index < source.events.length; index += 1) {
    const event = source.events[index];
    if (event.session_id !== sessionId) return null;
    const replayKey = replayedChain.get(index);
    if (replayKey !== undefined) {
      if (!replayedStates.has(replayKey)) {
        replayedStates.set(replayKey, {
          initialized: false,
          stretch: 0,
          auth: null,
          startedAtMs: null,
          lastTime: null,
          active: null,
          seenCheckpointWait: false,
          didContinue: false,
          anchors: new Map(),
          reportsById: new Map(),
          reportsByOrigId: new Map(),
        });
      }
      const seg = replayedStates.get(replayKey);
      const ancestors = chainAncestors(replayKey);
      const skipKeys = new Set([replayKey, ...ancestors]);
      const siblingEntries = [];
      for (const [k, otherSeg] of replayedStates) {
        if (!skipKeys.has(k)) siblingEntries.push(otherSeg);
      }
      siblingEntries.reverse();
      const ok = verifyAutonomousTailStep(seg, event, originalIds.get(index) ?? null, {
        commonAnchor,
        sessionId,
        lookupReport: (id) => resolvePriorityReport(id, [
          seg.reportsByOrigId,
          seg.reportsById,
          ...ancestors.flatMap((k) => [replayedStates.get(k)?.reportsByOrigId, replayedStates.get(k)?.reportsById]),
          mainState.reportsById,
          commonAnchor.unreplayedReportsById,
          ...siblingEntries.flatMap((otherSeg) => [otherSeg.reportsByOrigId, otherSeg.reportsById]),
          ...commonAnchor.prefixReplayReports,
        ]),
        lookupAnchor: (stretchNum, expectedAuth) => matchAnchorFromMaps([
          ...ancestors.map((k) => replayedStates.get(k)?.anchors),
          mainState.anchors,
          commonAnchor.unreplayedAnchors,
          ...siblingEntries.map((otherSeg) => otherSeg.anchors),
          ...commonAnchor.prefixReplayAnchors,
        ], stretchNum, expectedAuth),
        assertChildrenClosed: (reconTime) => childrenClosed(`${replayKey}>${index}:`, reconTime),
      });
      if (!ok) return null;
    } else {
      const ok = verifyAutonomousTailStep(mainState, event, null, {
        commonAnchor,
        sessionId,
        lookupReport: (id) => resolvePriorityReport(id, [mainState.reportsById, commonAnchor.unreplayedReportsById]),
        lookupAnchor: (stretchNum, expectedAuth) => matchAnchorFromMaps([mainState.anchors, commonAnchor.unreplayedAnchors], stretchNum, expectedAuth),
        assertChildrenClosed: (reconTime) => childrenClosed(`${index}:`, reconTime),
      });
      if (!ok) return null;
    }
  }

  if (mainState.active !== null) return null;
  for (const seg of replayedStates.values()) {
    if (seg.active !== null) return null;
  }
  const nonReplayedCount = source.events.filter((event, idx) => event.session_id === sessionId && !replayedChain.has(idx)).length;
  return {
    source,
    didContinue: mainState.didContinue,
    stretch: mainState.stretch,
    startedAtMs: mainState.startedAtMs,
    nonReplayedCount,
  };
}

/**
 * Auto-reconcile parallel branches of one session that diverged only via verified autonomous
 * `session report` / `session continue` stretches, choosing the clock-conservative base.
 */
// governs: B-700d3fde, B-da39e2e2, B-fc03ce58
function autonomousContinuationReplay(holding, sessionId) {
  const commonAnchor = commonSessionAnchor(holding, sessionId);
  if (!commonAnchor) return null;
  const verified = holding.map((source) => verifyAutonomousSourceTail(source, commonAnchor, sessionId));
  if (verified.some((entry) => entry === null)) return null;
  if (!verified.some((entry) => entry.didContinue)) return null;

  const sorted = [...verified].sort((left, right) => {
    if (right.stretch !== left.stretch) return right.stretch - left.stretch;
    if (left.startedAtMs !== right.startedAtMs) return left.startedAtMs - right.startedAtMs;
    if (right.nonReplayedCount !== left.nonReplayedCount) return right.nonReplayedCount - left.nonReplayedCount;
    return left.source.digest < right.source.digest ? -1 : left.source.digest > right.source.digest ? 1 : 0;
  });
  const base = sorted[0].source;
  const seen = new Set(base.events.map((event) => eventIdentity(event)));
  const replayed = [];
  for (const source of holding) {
    if (source === base) continue;
    for (const event of source.events) {
      if (event.session_id !== sessionId) continue;
      const key = eventIdentity(event);
      if (seen.has(key)) continue;
      seen.add(key);
      replayed.push({ event, key, label: source.label });
    }
  }
  return { base, replayed };
}

/**
 * One session continued on more than one side replays with no person when one
 * side already holds every authorization the others recorded: each event the
 * others hold that it lacks — matched by content apart from the id, so a copy an
 * earlier reconciliation renumbered is the same event — only enrolled goals,
 * admitted and finished an action, or recorded an earlier reconciliation, under a
 * stretch, wait, interval and approval that side has recorded. Appending them
 * after its history grants and chooses nothing. Returns that side and the events
 * to replay once each, in source order, or null when no side qualifies.
 */
// governs: B-700d3fde
function sameSessionReplay(sources, sessionId) {
  const holding = sources.filter((source) => source.events.some((event) => event.session_id === sessionId));
  if (holding.length < 2) return null;
  const granted = ({ goal_ids, recorded_at, active_action, ...rest }) => fingerprint(rest);
  const keyed = new Map(holding.map((source) => [source, source.events.map((event) => ({ event, key: eventIdentity(event), label: source.label }))]));
  // Past what the base already holds, by identity rather than position, a side may only enroll, admit and finish,
  // or record an earlier reconciliation, each under an authorization the base has already recorded.
  const laterOf = (base, keys, records, source) => {
    const items = keyed.get(source);
    if (!items.some(({ event, key }) => event.session_id === sessionId && keys.has(key))) return null;
    const later = items.filter(({ key }) => !keys.has(key));
    const replayable = later.every(({ event }) => (event.type === "session.updated" || event.type === "session.reconciled") && event.session_id === sessionId
      && records.some((record) => granted(record) === granted(event.payload.record) && record.goal_ids.every((goal) => event.payload.record.goal_ids.includes(goal))));
    if (!replayable || (later.length && later.at(-1).event.payload.record.active_action !== null)) return null;
    return later;
  };
  const candidates = [...holding].sort((a, b) => b.lines.length - a.lines.length);
  for (const base of candidates) {
    const keys = new Set(keyed.get(base).map(({ key }) => key));
    const records = base.events.filter((event) => event.session_id === sessionId).map((event) => event.payload.record);
    if (records.at(-1)?.active_action !== null) continue;
    const laters = holding.filter((source) => source !== base).map((source) => laterOf(base, keys, records, source));
    if (laters.some((later) => later === null)) continue;
    const seen = new Set();
    const replayed = laters.flat().filter(({ key }) => !seen.has(key) && seen.add(key));
    return { base, replayed };
  }
  return autonomousContinuationReplay(holding, sessionId);
}

// governs: B-700d3fde
function writeArchived(path, text) {
  if (existsSync(path)) {
    if (readFileSync(path, "utf8") !== text) fail("session_journal_malformed", "An archived session history differs from its digest", { path });
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeTextAtomic(path, text);
}

// governs: B-700d3fde, B-ce803824
const SESSION_ID_RE = /^SESSION-[a-f0-9]{24}$/;

/** Whether `candidatePath` resolves strictly inside `rootDir`. */
// governs: B-700d3fde, B-ce803824
function isWithinDirectory(rootDir, candidatePath) {
  const rootAbs = resolve(rootDir);
  const targetAbs = resolve(candidatePath);
  const rel = relative(rootAbs, targetAbs);
  const parts = rel.split(/[\\/]/);
  return Boolean(rel) && parts[0] !== ".." && !isAbsolute(rel);
}

/** Refuse any path that escapes `rootDir` or traverses an existing symlink beneath `rootDir`. */
// governs: B-700d3fde, B-ce803824
function assertNoSymlinkInside(rootDir, targetPath, details) {
  const rootAbs = resolve(rootDir);
  const targetAbs = resolve(targetPath);
  if (!isWithinDirectory(rootAbs, targetAbs)) {
    fail("session_journal_malformed", "A session reconciliation path escapes its containment root", { ...details, path: targetPath });
  }
  let cur = rootAbs;
  for (const segment of relative(rootAbs, targetAbs).split(/[\\/]/).filter(Boolean)) {
    cur = join(cur, segment);
    try {
      if (lstatSync(cur).isSymbolicLink()) {
        fail("session_journal_malformed", "A session reconciliation path traverses a symbolic link", { ...details, path: cur });
      }
    } catch (error) {
      if (error?.code === "ENOENT") break;
      throw error;
    }
  }
}

/** Validate `reconciliation.archive` is a workspace-relative non-traversing directory without symlinks. */
// governs: B-700d3fde, B-ce803824
function validateReconciliationArchive(workspace, archive, reconciliationId) {
  const details = { reconciliation: reconciliationId ?? null, archive };
  if (
    typeof archive !== "string"
    || archive.length === 0
    || archive.includes("\0")
    || archive.startsWith("/")
    || archive.startsWith("\\")
    || /^[A-Za-z]:/.test(archive)
    || isAbsolute(archive)
  ) {
    fail("session_journal_malformed", "A session reconciliation archive path must stay relative inside the workspace", details);
  }
  const segments = archive.split(/[\\/]/);
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    fail("session_journal_malformed", "A session reconciliation archive path contains invalid traversal segments", details);
  }
  const archiveRoot = resolve(workspace, ...segments);
  assertNoSymlinkInside(workspace, archiveRoot, details);
  return archiveRoot;
}

/** After the journal commits: finish the snapshot and drop retired directories, only where the archive holds their bytes. */
// governs: B-700d3fde, B-ce803824
export function finishReconciliation(context, event) {
  const reconciliation = event?.payload?.result?.reconciliation;
  const reconciliationId = reconciliation?.id ?? null;
  if (typeof event?.session_id !== "string" || !SESSION_ID_RE.test(event.session_id)) {
    fail("session_journal_malformed", "A reconciliation event carries an invalid session_id", { session_id: event?.session_id ?? null, reconciliation: reconciliationId });
  }
  if (!reconciliation || typeof reconciliation !== "object" || Array.isArray(reconciliation)) {
    fail("session_journal_malformed", "A reconciliation event is missing reconciliation metadata", { session_id: event.session_id });
  }
  if (!Array.isArray(reconciliation.retired_sessions)) {
    fail("session_journal_malformed", "A reconciliation retired_sessions list must be an array", { session_id: event.session_id, reconciliation: reconciliationId });
  }
  for (const id of reconciliation.retired_sessions) {
    if (typeof id !== "string" || !SESSION_ID_RE.test(id)) {
      fail("session_journal_malformed", "A retired session identifier is malformed", { session_id: id ?? null, reconciliation: reconciliationId });
    }
  }
  const sessionsRoot = paths.sessionsRoot(context.workspace);
  const archiveRoot = validateReconciliationArchive(context.workspace, reconciliation.archive, reconciliationId);
  assertNoSymlinkInside(context.workspace, sessionsRoot, { session_id: event.session_id, reconciliation: reconciliationId });
  const snapshot = paths.session(context.workspace, event.session_id);
  assertNoSymlinkInside(sessionsRoot, snapshot, { session_id: event.session_id, reconciliation: reconciliationId });

  const finished = [];
  const text = JSON.stringify(event.payload.record, null, 2) + "\n";
  const toRemove = [];
  for (const id of reconciliation.retired_sessions) {
    const dir = resolve(sessionsRoot, id);
    assertNoSymlinkInside(sessionsRoot, dir, { session_id: id, reconciliation: reconciliationId });
    let dirStat;
    try {
      dirStat = lstatSync(dir);
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      throw error;
    }
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      fail("session_journal_malformed", "A retired session entry is not a real directory", { session_id: id, reconciliation: reconciliationId });
    }
    const file = join(dir, "session.json");
    let fileStat;
    try {
      fileStat = lstatSync(file);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      if (readdirSync(dir).length === 0) {
        toRemove.push({ id, dir });
        continue;
      }
      fail("session_journal_malformed", "A retired session directory has files the archive does not hold", { session_id: id, reconciliation: reconciliationId });
    }
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
      fail("session_journal_malformed", "A retired session snapshot file is not a regular file", { session_id: id, reconciliation: reconciliationId });
    }
    const snapshotDir = resolve(archiveRoot, "snapshots", id);
    const archived = resolve(snapshotDir, sha256(readFileSync(file, "utf8")) + ".json");
    assertNoSymlinkInside(archiveRoot, snapshotDir, { session_id: id, reconciliation: reconciliationId });
    assertNoSymlinkInside(snapshotDir, archived, { session_id: id, reconciliation: reconciliationId });
    let archivedStat;
    try {
      archivedStat = lstatSync(archived);
    } catch (error) {
      if (error?.code === "ENOENT") {
        fail("session_journal_malformed", "A retired session directory has bytes the archive does not hold", { session_id: id, reconciliation: reconciliationId });
      }
      throw error;
    }
    if (archivedStat.isSymbolicLink() || !archivedStat.isFile()) {
      fail("session_journal_malformed", "An archived session snapshot is not a regular file", { session_id: id, reconciliation: reconciliationId });
    }
    toRemove.push({ id, dir });
  }
  if (!existsSync(snapshot) || readFileSync(snapshot, "utf8") !== text) {
    mkdirSync(dirname(snapshot), { recursive: true });
    writeTextAtomic(snapshot, text);
    finished.push("snapshot");
  }
  for (const entry of toRemove) {
    rmSync(entry.dir, { recursive: true });
    finished.push(entry.id);
  }
  return finished;
}

/**
 * Bring a merge's independent session histories back to one session. When
 * every source holds only that session and one side already holds every
 * authorization the others recorded, the events it lacks — enrollments, finished
 * actions and earlier reconciliations — are replayed once each after its history
 * with no person; different sessions, --select-from, or two sides that each
 * resumed, waited or reconfigured need the person who chose. Every source is archived byte for
 * byte first; the journal write is the commit point, so a rerun finishes an
 * interrupted reconciliation. The selected record changes only its recorded_at
 * and, on a replay, the union of enrolled goals: no stretch, start, interval,
 * wait, action or authorization is granted, renewed or inferred.
 */
// governs: B-700d3fde, B-fc03ce58
export function reconcileSessions(context, { select, from, selectFrom, approver, approve }) {
  if (from.length < 1) fail("missing_argument", "--from names a commit holding a session history");
  const sources = [...new Set(from)].map((ref) => refSource(context, ref));
  const working = workingSource(context, sources);
  const copied = copiedReconciliations(working.journal?.events ?? []);
  const prior = working.journal?.events.filter((event) => event.type === "session.reconciled" && !copied.has(event.id)).findLast((event) => sources.every((source) => event.payload.result.reconciliation.sources.some((item) => item.sha256 === source.digest)));
  if (prior) {
    if (!prior.session_id.includes(select)) fail("session_already_reconciled", "These histories were already reconciled to another session", { session_id: prior.session_id, reconciliation: prior.payload.result.reconciliation.id });
    const last = working.journal.events.at(-1) === prior;
    const finished = last && !context.dryRun ? finishReconciliation(context, prior) : [];
    return { ok: true, command: context.command, applied: finished.length > 0, replayed: true, finished, session_id: prior.session_id, reconciliation: prior.payload.result.reconciliation };
  }
  const sourceEventKeys = new Set(sources.flatMap((source) => source.events.map((event) => eventIdentity(event))));
  // Skip a clean working journal when all of its events come from --from refs (e.g. git merge=union).
  const workingHasUncommitted = working.journal !== null && working.journal.events.some((event) => !sourceEventKeys.has(eventIdentity(event)));
  const all = [...sources];
  if (workingHasUncommitted && !all.some((source) => source.digest === working.journal.digest)) all.push(working.journal);
  const unique = all.filter((source, index) => all.findIndex((other) => other.digest === source.digest) === index);
  const named = [...new Set([...unique.flatMap((source) => source.events.map((event) => event.session_id)), ...unique.flatMap((source) => source.snapshots.map((item) => item.id)), ...working.snapshots.map((item) => item.id)])].filter(Boolean).sort();
  const matches = named.filter((id) => id.includes(select));
  if (!matches.length) fail("no_such_session", "No source history names this session", { session: select, sessions: named });
  if (matches.length > 1) fail("ambiguous_id", "More than one session matches --select", { matches });
  const sessionId = matches[0];
  const others = named.filter((id) => id !== sessionId);
  const lastOf = (source, id) => {
    try {
      const projected = projectActiveStretch(context, source.events, id)?.record;
      if (projected) return projected;
    } catch {}
    return source.events.findLast((event) => event.session_id === id)?.payload.record;
  };
  const openActionsOf = (source, id) => {
    try {
      const projected = projectActiveStretch(context, source.events, id)?.record;
      if (projected) return projected.active_action ? [projected.active_action] : [];
    } catch {}
    const evs = source.events.filter((event) => event.session_id === id);
    if (!evs.length) return [];
    const maxStretch = evs.reduce((best, ev) => Math.max(best, ev.payload.record.stretch), 0);
    const open = new Map();
    for (const ev of evs) {
      if (ev.payload.record.stretch !== maxStretch) continue;
      const act = ev.payload.record.active_action;
      const fin = ev.payload?.result?.finished_action;
      if (act?.id) open.set(act.id, act);
      if (fin?.id) open.delete(fin.id);
    }
    return [...open.values()];
  };
  const known = unique.flatMap((source) => named.map((id) => lastOf(source, id)).filter(Boolean));
  const live = unique.flatMap((source) => named.flatMap((id) => openActionsOf(source, id).filter((act) => activeActionAlive({ active_action: act }) !== false).map((act) => ({ id, active_action: act }))));
  if (live.length) fail("session_busy", "An admitted action may still be running; finish it before reconciling", { actions: live.map((item) => ({ session_id: item.id, active_action: item.active_action })) });
  const replay = selectFrom === null && !others.length ? sameSessionReplay(unique, sessionId) : null;
  const base = replay ? replay.base : selectedJournal(unique, sessionId, selectFrom);
  const record = lastOf(base, sessionId);
  const forkedSelf = unique.some((source) => lastOf(source, sessionId) && fingerprint(lastOf(source, sessionId)) !== fingerprint(record) && source !== base);
  if (!others.length && !forkedSelf) fail("session_reconcile_not_needed", "Only one session history is present", { session_id: sessionId });
  // Only a replay of one session chooses nothing; every other path is a person's selection.
  const authorizer = replay ? approver : approver ?? approve();
  const replayed = replay ? replay.replayed : [];
  const boundary = [record.recorded_at, ...replayed.map(({ event }) => event.timestamp)].reduce((latest, at) => readTimestamp(at) > readTimestamp(latest) ? at : latest);
  if (readTimestamp(context.now) === null || readTimestamp(context.now) < readTimestamp(boundary)) fail("session_time_unknown", "Reconciliation cannot regress the selected session's recorded boundary", { session_id: sessionId, recorded_at: boundary });
  const id = "RECON-" + fingerprint({ session: sessionId, base: base.digest, sources: unique.map((source) => source.digest).sort() }).slice(0, 24);
  const archive = RECONCILED_ROOT + "/" + id;
  const snapshots = [...unique.flatMap((source) => source.snapshots), ...working.snapshots];
  const summarize = (item) => ({ session_id: item.id, goal_ids: item.goal_ids, stretch: item.stretch, interval_ms: item.interval_ms, interval_source: item.interval_source, approved_by: item.approved_by, agreed_at: item.agreed_at, started_at: item.started_at, recorded_at: item.recorded_at, state: item.state, waits: item.waits, active_action: item.active_action, authorization_operation: item.authorization_operation });
  const unfinishedActions = unique.flatMap((source) => named.flatMap((name) => openActionsOf(source, name).map((act) => ({ session_id: name, action_id: act.id }))));
  const reconciliation = { id, archive, selected_session: sessionId, retired_sessions: others,
    sources: unique.map((source) => ({ label: source.label, commit: source.commit, sha256: source.digest, events: source.events.length, sessions: named.filter((name) => lastOf(source, name)).map((name) => summarize(lastOf(source, name))) })),
    unfinished_actions: unfinishedActions,
    ...(working.raw !== null ? { conflicted_working_journal: sha256(working.raw) } : {}) };
  if (context.dryRun) return { ok: true, command: context.command, applied: false, dry_run: true, session_id: sessionId, reconciliation };
  const usedIds = new Set(base.events.map((item) => item.id));
  const appended = replayed.map(({ event }) => {
    const { id: _priorId, ...body } = event;
    const id = HASH_SESSION_EVENT_ID.test(event.id) && !usedIds.has(event.id) ? event.id : sessionEventId(body, usedIds);
    usedIds.add(id);
    return validRecord(context, "session-event.schema.json", { ...event, id });
  });
  const operation = context.explicitOperationId || deriveOperationId(context.intent, { base: appended.at(-1)?.id || base.events.at(-1)?.id || "EVT-000000" });
  const goalIds = [...new Set([...record.goal_ids, ...replayed.flatMap(({ event }) => event.payload.record.goal_ids)])];
  const selected = validRecord(context, "session.schema.json", { ...record, goal_ids: goalIds, recorded_at: context.now });
  const replayedIds = replayed.map(({ event, label }, index) => ({ source: label, original_id: event.id, id: appended[index].id }));
  const reconcileBody = { schema_version: "1.0", type: "session.reconciled", timestamp: context.now, actor: context.actor, operation_id: operation, session_id: sessionId,
    payload: { intent: context.intent, result: { reconciliation: { ...reconciliation, ...(replay ? { replayed_events: replayedIds } : {}), approved_by: authorizer, reconciled_at: context.now } }, record: selected } };
  const event = validRecord(context, "session-event.schema.json", { ...reconcileBody, id: sessionEventId(reconcileBody, usedIds) });
  // Validate the projected post-reconcile journal in memory before mutating archive, journal, or snapshot files.
  const candidateEvents = [...base.events, ...appended, event];
  try {
    projectActiveStretch(context, candidateEvents, sessionId, { stretch: selected.stretch });
    if (authorizer === null) projectActiveStretch(context, candidateEvents, sessionId);
  } catch (error) {
    if (error.code !== "session_time_unknown") throw error;
  }
  const root = join(context.workspace, archive);
  for (const source of unique) writeArchived(join(root, "journals", source.digest + ".jsonl"), source.text);
  if (working.raw !== null) writeArchived(join(root, "journals", sha256(working.raw) + ".conflicted"), working.raw);
  for (const item of snapshots) writeArchived(join(root, "snapshots", item.id, sha256(item.text) + ".json"), item.text);
  writeTextAtomic(join(root, "manifest.json"), JSON.stringify(event.payload.result.reconciliation, null, 2) + "\n");
  writeTextAtomic(paths.sessionEvents(context.workspace), base.text + appended.map((item) => JSON.stringify(item) + "\n").join("") + JSON.stringify(event) + "\n");
  finishReconciliation(context, event);
  return { ok: true, command: context.command, applied: true, session_id: sessionId, session: sessionStatus(context, selected), reconciliation: event.payload.result.reconciliation, event };
}

/** Read checkpoint data without initializing or extending authority. */
// governs: B-ae66fe4b
export function goalOversight(context, goal, graph) {
  let timing;
  try { timing = admissionSession(context, goal.id).status; }
  catch (error) {
    if (!["session_required", "session_time_unknown", "session_history_forked", "invalid_value"].includes(error.code)) throw error;
    timing = { timing: "unknown", wait_reason: error.code, ...error.details };
  }
  const loaded = loadEvents(paths.goalEvents(context.workspace, goal.id));
  const digest = checkpointDigest(goal, graph, loaded.events, timing.started_at || null);
  if (loaded.errors.length) digest.unreadable = loaded.errors;
  return { checkpoint: timing, decision_digest: digest, acceptance_available: goal.status === "satisfied" };
}
