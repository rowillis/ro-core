// Process designer: Rodney Willis
//
// Reads other GDD workspaces on this machine and reports what their records
// show, as shapes and counts. Writes nothing, anywhere — not in a surveyed
// workspace, not here. Never executes a surveyed workspace's controller: it is
// inspected as a file, never imported and never spawned, because running
// foreign code would let the thing being inspected decide what the inspection
// reports. No other module in this controller is read here except node:fs,
// node:path and node:crypto — a survey that shelled out to git, for instance,
// could write refs into the workspace it was reading.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Every capability probe: a literal fragment of executable source, never a
 * bare word a comment or a doc string could contain. `final_acceptance ===`
 * matched a comment in this very file before the literal was narrowed to the
 * comparison itself — verified against real installs, not assumed. A literal
 * that reads as safe can stop being safe the moment unrelated code starts
 * writing it out: `clear-preserves` was built only as a template expression
 * (`` `clear-${flag}` ``, gdd.mjs's own `plan specify`/`goal start --from-plan`/
 * `plan emit` handling) until `gdd.mjs`'s `BOOLEAN_FLAGS` set started writing
 * the literal itself, for an unrelated reason — so confirm a probe's literal
 * against the current source before trusting it, not from memory of an
 * earlier verification.
 */
// governs: B-9d66e1a0
export const PROBES = Object.freeze([
  { id: "accept_or_refuse", file: "lib/audit.mjs", literals: ["accept_or_refuse"], gates: ["goals.acceptance_queue"] },
  { id: "final_acceptance_gate", file: "gdd.mjs", literals: ["final_acceptance ==="], gates: [], marker: "anti_capability" },
  { id: "source_change_recording", file: "gdd.mjs", literals: ["function recordSourceChange"], gates: ["node_types.source_change"] },
  { id: "refusal_reversal", file: "gdd.mjs", also: ["lib/reversal.mjs"], literals: ["function reversalPlan", "function canonicalTarget"], gates: [] },
  { id: "changed_path_recording", file: "gdd.mjs", also: ["lib/reversal.mjs"], literals: ["partitionRecordedPaths"], gates: [] },
  { id: "behavior_defect_channel", file: "gdd.mjs", literals: ["behavior report-defect"], gates: ["behaviors.carrying_defect"] },
  { id: "behavior_staleness", file: "lib/staleness.mjs", literals: ["export function staleFlag"], gates: ["behaviors.acknowledged"] },
  { id: "idea_ref_storage", file: "lib/ideastore.mjs", literals: ["refs/gdd/ideas/"], gates: ["ideas.ref_backed"] },
  { id: "plan_behavior_callouts", file: "gdd.mjs", literals: ["function bindBehaviorCallouts"], gates: [] },
  { id: "per_slice_promises", file: "gdd.mjs", literals: ["without-constraint"], gates: [] },
  { id: "plan_stream_emit", file: "gdd.mjs", literals: ["define(\"plan emit\""], gates: ["plans.emitting_multiple_goals"] },
]);

/**
 * A reading whose meaning depends on the surveyed controller's own status
 * vocabulary. Never aggregated across workspaces whose controller fingerprints
 * differ — a status can mean something else without any constant changing, as
 * `goal accept` gating on `authority.final_acceptance` proves.
 */
// governs: B-03ed35d2
export const VERSION_DEPENDENT = Object.freeze([
  "goals.terminal", "goals.acceptance_queue",
  "findings.open", "findings.blocking_open",
  "findings.open_on_terminal_goals", "findings.blocking_open_on_terminal_goals",
]);

// governs: none
export const INDEPENDENT_EVIDENCE_KINDS = Object.freeze([
  "independent_review", "specialist_review", "security_review", "privacy_review",
]);

// governs: none
const GOAL_ID = /^GOAL-(?:[0-9]{4,}|[0-9]{4}-[0-9]{2}-[a-z0-9][a-z0-9-]*)$/;
// governs: none
const IDEA_ID = /^IDEA-(?:[0-9]{4,}|[0-9]{4}-[0-9]{2}-[a-z0-9][a-z0-9-]*)$/;

// governs: none
function tryReadJson(path) {
  try { return { ok: true, value: JSON.parse(readFileSync(path, "utf8")) }; }
  catch { return { ok: false, value: null }; }
}

// governs: none
function tryReadText(path) {
  try { return readFileSync(path, "utf8"); }
  catch { return null; }
}

// governs: none
function listDirs(root, pattern) {
  let entries = [];
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return []; }
  return entries.filter((entry) => entry.isDirectory() && pattern.test(entry.name)).map((entry) => entry.name).sort();
}

// governs: none
function isDirectory(path) {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

// governs: B-03ed35d2
export function fingerprintController(controllerRoot) {
  const gddBytes = (() => { try { return readFileSync(join(controllerRoot, "gdd.mjs")); } catch { return null; } })();
  if (gddBytes === null) return null;
  const commandsDir = join(controllerRoot, "commands");
  if (!isDirectory(commandsDir)) {
    return { fingerprint: createHash("sha256").update(gddBytes).digest("hex"), bytes: gddBytes.length };
  }
  let entries;
  try { entries = readdirSync(commandsDir); } catch { return null; }
  const commandFiles = entries.filter((name) => name.endsWith(".mjs")).sort();
  if (!commandFiles.length) {
    return { fingerprint: createHash("sha256").update(gddBytes).digest("hex"), bytes: gddBytes.length };
  }
  const hash = createHash("sha256");
  hash.update("gdd.mjs\0").update(gddBytes).update("\n");
  let totalBytes = gddBytes.length;
  for (const name of commandFiles) {
    const fileBytes = (() => { try { return readFileSync(join(commandsDir, name)); } catch { return null; } })();
    if (fileBytes === null) return null;
    hash.update(`commands/${name}\0`).update(fileBytes).update("\n");
    totalBytes += fileBytes.length;
  }
  return { fingerprint: hash.digest("hex"), bytes: totalBytes };
}

/**
 * Every list constant this survey needs, read as text and never imported.
 * `null` for a constant that cannot be parsed, so a caller can withhold rather
 * than guess: a survey that fell back to its own vocabulary when a foreign
 * one could not be read would silently apply this repository's meaning to
 * someone else's records, which is the exact error this module exists to
 * prevent.
 */
// governs: B-0d53ce6a
function extractStringList(text, constantName) {
  const declared = new RegExp(`${constantName}\\s*=\\s*\\[([^\\]]*)\\]`).exec(text);
  if (!declared) return null;
  const items = declared[1].split(",").map((item) => item.trim()).filter(Boolean);
  const values = [];
  for (const item of items) {
    const quoted = /^"([a-zA-Z0-9_]+)"$/.exec(item) || /^'([a-zA-Z0-9_]+)'$/.exec(item);
    if (!quoted) return null;
    values.push(quoted[1]);
  }
  return values;
}

// governs: B-0d53ce6a, B-e5cfcea3
function extractNodeKindKeys(text) {
  const body = /NODE_KINDS\s*=\s*\{([\s\S]*?)\r?\n\};/.exec(text);
  if (!body) return null;
  const keys = [...body[1].matchAll(/^\s{2}([a-zA-Z_]+):/gm)].map((match) => match[1]);
  return keys.length ? keys : null;
}

// governs: B-0d53ce6a, B-963b5460
export function extractDefinitions(controllerRoot) {
  const text = tryReadText(join(controllerRoot, "lib/transitions.mjs"));
  if (text === null) return { source: "lib/transitions.mjs", readable: false };
  return {
    source: "lib/transitions.mjs",
    readable: true,
    goal_terminal: extractStringList(text, "GOAL_TERMINAL"),
    finding_closed: extractStringList(text, "FINDING_CLOSED"),
    node_types_declared: extractNodeKindKeys(text),
    evidence_kinds_declared: extractStringList(text, "EVIDENCE_KINDS"),
  };
}

// governs: B-9d66e1a0
export function runProbes(controllerRoot) {
  const cache = new Map();
  const read = (file, also = []) => {
    const key = [file, ...also].join("\0");
    if (cache.has(key)) return cache.get(key);
    let text = tryReadText(join(controllerRoot, file));
    if (text !== null) {
      const parts = [text];
      if (file === "gdd.mjs") {
        const commandsDir = join(controllerRoot, "commands");
        if (isDirectory(commandsDir)) {
          let entries = [];
          try { entries = readdirSync(commandsDir); } catch { entries = []; }
          for (const name of entries.filter((entry) => entry.endsWith(".mjs")).sort()) {
            const cmdText = tryReadText(join(commandsDir, name));
            if (cmdText !== null) parts.push(cmdText);
          }
        }
      }
      for (const extra of also) {
        const extraText = tryReadText(join(controllerRoot, extra));
        if (extraText !== null) parts.push(extraText);
      }
      text = parts.join("\n");
    }
    cache.set(key, text);
    return text;
  };
  const results = {};
  for (const probe of PROBES) {
    const text = read(probe.file, probe.also);
    if (text === null) {
      results[probe.id] = { found: false, file_absent: true, file: probe.file, literals: probe.literals, gates: probe.gates };
      continue;
    }
    results[probe.id] = {
      found: probe.literals.every((literal) => text.includes(literal)),
      file: probe.file, literals: probe.literals, gates: probe.gates,
      ...(probe.marker ? { marker: probe.marker } : {}),
    };
  }
  return results;
}

/** The probe id gating a reading path, if that probe is absent — else null. */
// governs: B-9d66e1a0
function gateFor(probes, readingPath) {
  for (const [id, probe] of Object.entries(probes)) {
    if (probe.gates.includes(readingPath) && !probe.found) return id;
  }
  return null;
}

// governs: B-9d66e1a0
const unavailable = (probeId) => ({ unavailable: true, reason: `lacks ${probeId}`, probe: probeId });
// governs: B-9d66e1a0
const UNAVAILABLE_NO_CONTROLLER = Object.freeze({ unavailable: true, reason: "controller absent" });

/**
 * A probe-gated reading, resolved once. `gateFor` against an empty probe set
 * finds nothing to gate on and returns null — which, before this existed, let
 * `goals.acceptance_queue` and the behaviour readings fall through to a real
 * count whenever the surveyed controller was absent entirely, rather than the
 * "unavailable" every other absent capability produces. Absence of the whole
 * controller is absence of every capability it might have had, not absence of
 * none.
 */
// governs: B-9d66e1a0
function gatedReading(controllerPresent, probes, readingPath, compute) {
  if (!controllerPresent) return UNAVAILABLE_NO_CONTROLLER;
  const gate = gateFor(probes, readingPath);
  return gate ? unavailable(gate) : compute();
}

/**
 * Ref-backed ideas, without a subprocess. `git for-each-ref` would work, but a
 * survey does not spawn anything in a workspace it is reading — and the
 * ref-listing helper this controller already has fetches before it lists,
 * which would write into the surveyed `.git`. Loose and packed refs are read
 * as text instead.
 */
// governs: B-0d53ce6a
function readGitRefIdeas(workspaceRoot) {
  const dotGit = join(workspaceRoot, ".git");
  let gitDir = null;
  if (isDirectory(dotGit)) {
    gitDir = dotGit;
  } else {
    const pointer = tryReadText(dotGit);
    const match = pointer && /^gitdir:\s*(.+)$/m.exec(pointer.trim());
    if (match) gitDir = resolve(workspaceRoot, match[1].trim());
  }
  if (!gitDir) return null;
  const commondirText = tryReadText(join(gitDir, "commondir"));
  const refRoot = commondirText ? resolve(gitDir, commondirText.trim()) : gitDir;
  const ids = new Set();
  const looseRoot = join(refRoot, "refs/gdd/ideas");
  const walkLoose = (dir, prefix) => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walkLoose(full, `${prefix}${entry.name}/`);
      else if (entry.isFile()) ids.add(`${prefix}${entry.name}`);
    }
  };
  walkLoose(looseRoot, "");
  const packed = tryReadText(join(refRoot, "packed-refs"));
  if (packed) {
    for (const line of packed.split("\n")) {
      if (!line || line.startsWith("#") || line.startsWith("^")) continue;
      const match = /^[0-9a-f]{40,64} refs\/gdd\/ideas\/(\S+)$/.exec(line);
      if (match) ids.add(match[1]);
    }
  }
  return ids;
}

// governs: B-0d53ce6a, B-9705dd84
function readGoals(workspaceRoot, definitions) {
  const goalTerminal = definitions.goal_terminal;
  const ids = listDirs(join(workspaceRoot, ".gdd/goals"), GOAL_ID);
  const byStatus = {};
  let unreadable = 0;
  let terminal = goalTerminal ? 0 : null;
  let firstCreated = null;
  let lastUpdated = null;
  const readableGoals = [];
  for (const id of ids) {
    const goal = tryReadJson(join(workspaceRoot, ".gdd/goals", id, "goal.json"));
    const graph = tryReadJson(join(workspaceRoot, ".gdd/goals", id, "graph.json"));
    // Valid JSON is not the same as the shape this reads. `null`, an array, or
    // a graph whose `nodes` is not an array all parse without error and then
    // crashed every later workspace in the same run, because nothing here
    // guarded a field access on a value that was never checked to be an
    // object. A shape this cannot use is exactly as unreadable as JSON that
    // does not parse at all.
    const goalUsable = goal.ok && goal.value && typeof goal.value === "object" && !Array.isArray(goal.value);
    const graphUsable = graph.ok && graph.value && typeof graph.value === "object" && Array.isArray(graph.value.nodes);
    if (!goalUsable || !graphUsable) { unreadable += 1; continue; }
    readableGoals.push({ id, goal: goal.value, graph: graph.value });
    const status = String(goal.value.status || "unknown");
    byStatus[status] = (byStatus[status] || 0) + 1;
    if (goalTerminal && goalTerminal.includes(status)) terminal += 1;
    if (goal.value.created_at && (!firstCreated || goal.value.created_at < firstCreated)) firstCreated = goal.value.created_at;
    if (goal.value.updated_at && (!lastUpdated || goal.value.updated_at > lastUpdated)) lastUpdated = goal.value.updated_at;
  }
  return {
    readableGoals,
    readings: {
      total: ids.length, unreadable,
      by_status: byStatus,
      terminal,
      first_created_at: firstCreated ? firstCreated.slice(0, 10) : null,
      last_updated_at: lastUpdated ? lastUpdated.slice(0, 10) : null,
    },
  };
}

// governs: B-0d53ce6a
function readBehaviors(workspaceRoot) {
  let files = [];
  try { files = readdirSync(join(workspaceRoot, ".gdd/behaviors")).filter((name) => name.endsWith(".json")); } catch { files = []; }
  const verificationsByBehavior = new Map();
  const verificationsText = tryReadText(join(workspaceRoot, ".gdd/behaviors/verifications.jsonl"));
  if (verificationsText) {
    for (const line of verificationsText.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line);
        if (entry && typeof entry.behavior_id === "string") {
          let fps = verificationsByBehavior.get(entry.behavior_id);
          if (!fps) {
            fps = new Set();
            verificationsByBehavior.set(entry.behavior_id, fps);
          }
          if (typeof entry.statement_fingerprint === "string" && entry.statement_fingerprint) {
            fps.add(entry.statement_fingerprint);
          }
        }
      } catch { /* survey stays fail-open on unreadable lines */ }
    }
  }
  const byStatus = {};
  let unreadable = 0;
  let carryingDefect = 0;
  let verified = 0;
  let acknowledged = 0;
  const groups = new Set();
  let lastUpdated = null;
  for (const file of files) {
    const record = tryReadJson(join(workspaceRoot, ".gdd/behaviors", file));
    if (!record.ok) { unreadable += 1; continue; }
    const value = record.value;
    const status = String(value.status || "unknown");
    byStatus[status] = (byStatus[status] || 0) + 1;
    if (value.defect) carryingDefect += 1;
    const jsonlFps = typeof value.id === "string" ? verificationsByBehavior.get(value.id) : undefined;
    const stmtFp = typeof value.statement === "string"
      ? createHash("sha256").update(value.statement.replace(/\r\n/g, "\n"), "utf8").digest("hex")
      : null;
    const isVerified = jsonlFps
      ? (stmtFp !== null && jsonlFps.has(stmtFp))
      : Boolean(value.verified);
    if (isVerified) verified += 1;
    if (value.acknowledged) acknowledged += 1;
    for (const group of value.group || []) groups.add(String(group));
    if (value.updated_at && (!lastUpdated || value.updated_at > lastUpdated)) lastUpdated = value.updated_at;
  }
  return {
    total: files.length, unreadable,
    by_status: byStatus,
    carrying_defect: carryingDefect, verified, acknowledged,
    groups: groups.size,
    last_updated_at: lastUpdated ? lastUpdated.slice(0, 10) : null,
  };
}

// governs: B-0d53ce6a
function readPlans(workspaceRoot, planStatuses) {
  let files = [];
  try { files = readdirSync(join(workspaceRoot, ".gdd/plans")).filter((name) => name.endsWith(".md")); } catch { files = []; }
  const byStatus = {};
  let statusUnparsed = 0;
  const byDisposition = { Parked: 0, Dropped: 0 };
  let dispositionUnparsed = 0;
  let linkedToGoal = 0;
  let emittingMultiple = 0;
  const knownStatuses = planStatuses || ["Planning", "Specifying", "Converted", "Closed"];
  for (const file of files) {
    const text = tryReadText(join(workspaceRoot, ".gdd/plans", file));
    if (text === null) { statusUnparsed += 1; continue; }
    const statusMatch = /^>\s*Status:\s*(.+)$/m.exec(text);
    const status = statusMatch ? statusMatch[1].trim() : null;
    if (status && knownStatuses.includes(status)) byStatus[status] = (byStatus[status] || 0) + 1;
    else statusUnparsed += 1;
    const dispositionMatch = /^>\s*Disposition:\s*(.+)$/m.exec(text);
    const disposition = dispositionMatch ? dispositionMatch[1].trim() : null;
    if (disposition === "Parked" || disposition === "Dropped") byDisposition[disposition] += 1;
    else if (disposition) dispositionUnparsed += 1;
    const goalsMatch = /^>\s*Goals?:\s*(.+)$/m.exec(text);
    if (goalsMatch) {
      linkedToGoal += 1;
      if (goalsMatch[1].split(",").map((part) => part.trim()).filter(Boolean).length >= 2) emittingMultiple += 1;
    }
  }
  return {
    total: files.length,
    by_status: byStatus, status_unparsed: statusUnparsed,
    by_disposition: byDisposition, disposition_unparsed: dispositionUnparsed,
    linked_to_goal: linkedToGoal, emitting_multiple_goals: emittingMultiple,
  };
}

// governs: B-0d53ce6a, B-9d66e1a0
function readIdeas(workspaceRoot, probes) {
  const storage = tryReadJson(join(workspaceRoot, ".gdd/storage.json"));
  const filesystemIds = listDirs(join(workspaceRoot, ".gdd/ideas"), IDEA_ID);
  let unreadable = 0;
  const byStatus = {};
  for (const id of filesystemIds) {
    const record = tryReadJson(join(workspaceRoot, ".gdd/ideas", id, "idea.json"));
    if (!record.ok) { unreadable += 1; continue; }
    const status = String(record.value.status || "unknown");
    byStatus[status] = (byStatus[status] || 0) + 1;
  }
  const refGate = gateFor(probes, "ideas.ref_backed");
  let refIds = null;
  let refBasis = null;
  if (!refGate) {
    try {
      refIds = readGitRefIdeas(workspaceRoot);
      refBasis = refIds ? "local_refs" : "unresolved";
    } catch { refIds = null; refBasis = "unresolved"; }
  }
  const refCount = refIds ? refIds.size : (refGate ? null : 0);
  const both = refIds ? filesystemIds.filter((id) => refIds.has(id)).length : 0;
  const storageMode = !storage.ok ? (filesystemIds.length || refCount ? "filesystem" : "unreadable") : (storage.value.mode || "filesystem");
  return {
    total: filesystemIds.length + (refIds ? refIds.size : 0) - both,
    storage_mode: storageMode,
    filesystem: filesystemIds.length,
    ref_backed: refGate ? unavailable(refGate) : refCount,
    ref_basis: refBasis,
    both, unreadable,
    by_status: refGate || !refIds || refIds.size === 0
      ? byStatus
      : { unavailable: true, reason: "ref-backed ideas are counted by ref name; their contents are not read without running git" },
  };
}

// governs: B-0d53ce6a, B-963b5460
function readEvidenceAndFindings(readableGoals, goalTerminalList, findingClosedList, evidenceKindsDeclared) {
  let evidenceTotal = 0;
  const evidenceByKind = {};
  let missingKind = 0;
  let unknownKind = 0;
  let findingsTotal = 0;
  const findingsByStatus = {};
  let findingsOpen = findingClosedList ? 0 : null;
  let findingsBlockingOpen = findingClosedList ? 0 : null;
  let findingsOpenOnTerminal = (findingClosedList && goalTerminalList) ? 0 : null;
  let findingsBlockingOpenOnTerminal = (findingClosedList && goalTerminalList) ? 0 : null;
  const nodeTypeCounts = {};

  for (const { goal, graph } of readableGoals) {
    const isTerminal = goalTerminalList ? goalTerminalList.includes(String(goal.status)) : false;
    for (const node of graph.nodes || []) {
      if (!node || typeof node !== "object") continue;
      const type = node.type;
      if (type) nodeTypeCounts[type] = (nodeTypeCounts[type] || 0) + 1;
      if (type === "evidence") {
        evidenceTotal += 1;
        const kind = node.attributes && typeof node.attributes === "object" && node.attributes.kind;
        if (!kind) { missingKind += 1; continue; }
        evidenceByKind[kind] = (evidenceByKind[kind] || 0) + 1;
        if (evidenceKindsDeclared && !evidenceKindsDeclared.includes(kind)) unknownKind += 1;
      } else if (type === "finding") {
        findingsTotal += 1;
        const status = String(node.status || "unknown");
        findingsByStatus[status] = (findingsByStatus[status] || 0) + 1;
        if (!findingClosedList) continue;
        const open = !findingClosedList.includes(status);
        if (!open) continue;
        findingsOpen += 1;
        const blocking = Boolean(node.attributes && node.attributes.blocking);
        if (blocking) findingsBlockingOpen += 1;
        if (goalTerminalList && isTerminal) {
          findingsOpenOnTerminal += 1;
          if (blocking) findingsBlockingOpenOnTerminal += 1;
        }
      }
    }
  }
  const independent = INDEPENDENT_EVIDENCE_KINDS.reduce((sum, kind) => sum + (evidenceByKind[kind] || 0), 0);
  return {
    evidence: {
      total: evidenceTotal, by_kind: evidenceByKind, missing_kind: missingKind, unknown_kind: unknownKind,
      independent_kinds: [...INDEPENDENT_EVIDENCE_KINDS],
      independent, independent_share_pct: evidenceTotal ? Math.round((independent / evidenceTotal) * 100) : null,
    },
    findings: {
      total: findingsTotal, by_status: findingsByStatus,
      open: findingsOpen, blocking_open: findingsBlockingOpen,
      open_on_terminal_goals: findingsOpenOnTerminal, blocking_open_on_terminal_goals: findingsBlockingOpenOnTerminal,
    },
    nodeTypeCounts,
  };
}

// governs: B-0d53ce6a
function readNodeTypes(nodeTypeCounts, definitions, probes) {
  const declared = definitions.node_types_declared;
  const written = Object.keys(nodeTypeCounts).sort();
  const unavailableSlots = {};
  let neverWritten = null;
  if (declared) {
    const writtenSet = new Set(written);
    neverWritten = [];
    for (const type of declared) {
      if (writtenSet.has(type)) continue;
      const gate = gateFor(probes, `node_types.${type}`);
      if (gate) unavailableSlots[type] = `lacks ${gate}`;
      else neverWritten.push(type);
    }
  }
  return {
    declared: declared ? declared.length : null,
    declared_source: definitions.readable ? definitions.source : null,
    counts: nodeTypeCounts,
    written,
    never_written: neverWritten,
    unavailable_slots: unavailableSlots,
  };
}

/** Read one requested workspace and return an entry: readable, or not, and why. */
/** The identity a path dedupes on: its realpath where one exists, else the resolved string. */
// governs: B-0d53ce6a, B-622eaf46
export function dedupeKey(given) {
  const resolved = resolve(given);
  try { return realpathSync(resolved); } catch { return resolved; }
}

// governs: B-0d53ce6a, B-480872f6
export function surveyWorkspace(given) {
  const path = resolve(given);
  if (!isDirectory(path)) {
    const exists = (() => { try { statSync(path); return true; } catch { return false; } })();
    return { given, path, readable: false, reason: exists ? "not_a_directory" : "path_absent", detail: exists ? "path is a file" : "no such path" };
  }
  const gddDir = join(path, ".gdd");
  if (!isDirectory(gddDir)) {
    return { given, path, readable: false, reason: "no_gdd_directory", detail: "no .gdd directory" };
  }

  const controllerRoot = join(path, ".gdd-controller");
  const controllerFile = join(controllerRoot, "gdd.mjs");
  const controllerPresent = (() => { try { return statSync(controllerFile).isFile(); } catch { return false; } })();

  const controllerFp = controllerPresent ? fingerprintController(controllerRoot) : null;
  const controller = controllerPresent
    ? (controllerFp
      ? { present: true, path: ".gdd-controller/gdd.mjs", fingerprint: controllerFp.fingerprint, bytes: controllerFp.bytes }
      : { present: true, path: ".gdd-controller/gdd.mjs", fingerprint: null, bytes: null, reason: "controller_unreadable" })
    : { present: false, path: ".gdd-controller/gdd.mjs", fingerprint: null, reason: "controller_absent" };

  const probes = controllerPresent
    ? runProbes(controllerRoot)
    : { unavailable: true, reason: "no .gdd-controller/gdd.mjs to inspect" };
  const definitions = controllerPresent
    ? extractDefinitions(controllerRoot)
    : { source: "lib/transitions.mjs", readable: false, reason: "controller_absent" };

  const goalTerminalList = definitions.readable ? definitions.goal_terminal : null;
  const findingClosedList = definitions.readable ? definitions.finding_closed : null;
  const probesForGating = controllerPresent ? probes : {};

  const { readableGoals, readings: goalReadings } = readGoals(path, { goal_terminal: goalTerminalList });
  goalReadings.acceptance_queue = gatedReading(controllerPresent, probesForGating, "goals.acceptance_queue",
    () => goalReadings.by_status.satisfied || 0);

  const behaviors = readBehaviors(path);
  behaviors.carrying_defect = gatedReading(controllerPresent, probesForGating, "behaviors.carrying_defect", () => behaviors.carrying_defect);
  behaviors.acknowledged = gatedReading(controllerPresent, probesForGating, "behaviors.acknowledged", () => behaviors.acknowledged);

  const plans = readPlans(path, null);
  plans.emitting_multiple_goals = gatedReading(controllerPresent, probesForGating, "plans.emitting_multiple_goals", () => plans.emitting_multiple_goals);
  const ideas = readIdeas(path, probesForGating);
  // Same controller-absent / probe-absent gate as acceptance_queue and the
  // behaviour readings. readIdeas alone only gateFor's the probe set; when the
  // controller is gone survey passes {}, gateFor finds nothing, and ref_backed
  // would otherwise be a plain number (0 with no local idea refs).
  ideas.ref_backed = gatedReading(controllerPresent, probesForGating, "ideas.ref_backed", () => ideas.ref_backed);

  const { evidence, findings, nodeTypeCounts } = readEvidenceAndFindings(
    readableGoals, goalTerminalList, findingClosedList,
    definitions.readable ? definitions.evidence_kinds_declared : null,
  );
  const nodeTypes = readNodeTypes(nodeTypeCounts, definitions, probesForGating);

  return {
    given, path, readable: true,
    controller, probes, definitions,
    readings: { goals: goalReadings, behaviors, plans, ideas, evidence, findings, node_types: nodeTypes },
  };
}

/** Sum a version-independent numeric field across every readable entry, tracking which contributed. */
// governs: B-03ed35d2
function sumField(entries, getter) {
  let value = 0;
  const contributedBy = [];
  const excluded = [];
  for (const entry of entries) {
    const field = getter(entry);
    if (field && typeof field === "object" && field.unavailable) {
      excluded.push({ path: entry.path, reason: field.reason });
      continue;
    }
    value += Number(field) || 0;
    contributedBy.push(entry.path);
  }
  return { value, contributed_by: contributedBy.length, excluded };
}

// governs: B-03ed35d2
function mergeCounts(entries, getter) {
  const merged = {};
  for (const entry of entries) {
    const counts = getter(entry) || {};
    for (const [key, count] of Object.entries(counts)) merged[key] = (merged[key] || 0) + count;
  }
  return merged;
}

/**
 * Everything printed after the per-workspace blocks: the sums, and the
 * decision on whether version-dependent readings may be shown together at
 * all. Nothing here is a number that was not already printed once per
 * workspace above it.
 */
// governs: B-03ed35d2
export function aggregate(entries) {
  const readable = entries.filter((entry) => entry.readable);
  const fingerprints = [...new Set(readable.filter((entry) => entry.controller.fingerprint).map((entry) => entry.controller.fingerprint))];
  const oneFingerprint = fingerprints.length === 1;

  const versionIndependent = {
    goals: sumField(readable, (entry) => entry.readings.goals.total).value,
    goals_by_status: mergeCounts(readable, (entry) => entry.readings.goals.by_status),
    behaviors: sumField(readable, (entry) => entry.readings.behaviors.total).value,
    behaviors_by_status: mergeCounts(readable, (entry) => entry.readings.behaviors.by_status),
    plans: sumField(readable, (entry) => entry.readings.plans.total).value,
    ideas: sumField(readable, (entry) => entry.readings.ideas.total).value,
    behaviors_carrying_defect: sumField(readable, (entry) => entry.readings.behaviors.carrying_defect),
    evidence: (() => {
      const total = sumField(readable, (entry) => entry.readings.evidence.total).value;
      const byKind = mergeCounts(readable, (entry) => entry.readings.evidence.by_kind);
      const independent = INDEPENDENT_EVIDENCE_KINDS.reduce((sum, kind) => sum + (byKind[kind] || 0), 0);
      return { total, by_kind: byKind, independent, independent_share_pct: total ? Math.round((independent / total) * 100) : null };
    })(),
    node_types_never_written: (() => {
      const declaredSets = readable.map((entry) => entry.readings.node_types.declared_source && entry.readings.node_types.never_written);
      if (declaredSets.some((set) => set === null || set === undefined)) {
        return { value: null, basis: "declared set unreadable in at least one workspace" };
      }
      // A type withheld into unavailable_slots is still part of the declared set
      // for this comparison — dropping it made two workspaces on the identical
      // controller (cbfde144, markado and spamban) read as "declared sets
      // differ" purely because one of them had actually written a source_change
      // node and the other had not, which says nothing about what either
      // controller declares.
      const declaredLists = readable.map((entry) => JSON.stringify([
        ...(entry.readings.node_types.written || []),
        ...(entry.readings.node_types.never_written || []),
        ...Object.keys(entry.readings.node_types.unavailable_slots || {}),
      ].sort()));
      const allSameDeclared = new Set(declaredLists).size <= 1;
      if (!allSameDeclared) {
        return { value: null, basis: `declared sets differ across ${readable.length} workspaces; read them per workspace` };
      }
      const intersection = declaredSets.reduce((acc, set) => acc === null ? new Set(set) : new Set([...acc].filter((type) => set.includes(type))), null);
      return { value: [...(intersection || [])].sort(), basis: `intersection over ${readable.length} workspace${readable.length === 1 ? "" : "s"} with identical declared sets` };
    })(),
  };

  const withFingerprint = readable.filter((entry) => entry.controller.fingerprint);
  const noFingerprint = readable.filter((entry) => !entry.controller.fingerprint).map((entry) => entry.path);

  let versionDependent;
  if (withFingerprint.length === 0) {
    versionDependent = { aggregated: false, reason: "no readable workspace reported a controller fingerprint", withheld: [...VERSION_DEPENDENT] };
  } else if (!oneFingerprint) {
    const byFp = new Map();
    for (const entry of withFingerprint) {
      const fp = entry.controller.fingerprint;
      byFp.set(fp, (byFp.get(fp) || 0) + 1);
    }
    versionDependent = {
      aggregated: false,
      reason: `${byFp.size} controller fingerprints among ${withFingerprint.length} readable workspaces`,
      fingerprints: [...byFp.entries()].map(([fingerprint, count]) => ({ fingerprint, fingerprint_short: fingerprint.slice(0, 8), workspaces: count })),
      withheld: [...VERSION_DEPENDENT],
    };
  } else {
    const goalsTerminal = sumField(withFingerprint, (entry) => entry.readings.goals.terminal);
    const findingsOpen = sumField(withFingerprint, (entry) => entry.readings.findings.open);
    const findingsBlocking = sumField(withFingerprint, (entry) => entry.readings.findings.blocking_open);
    const findingsOpenTerminal = sumField(withFingerprint, (entry) => entry.readings.findings.open_on_terminal_goals);
    const findingsBlockingTerminal = sumField(withFingerprint, (entry) => entry.readings.findings.blocking_open_on_terminal_goals);
    const acceptanceQueue = sumField(withFingerprint, (entry) => entry.readings.goals.acceptance_queue);
    versionDependent = {
      aggregated: true,
      fingerprint: fingerprints[0],
      goals_terminal: goalsTerminal.value,
      findings_open: findingsOpen.value,
      findings_blocking_open: findingsBlocking.value,
      findings_open_on_terminal_goals: findingsOpenTerminal.value,
      findings_blocking_open_on_terminal_goals: findingsBlockingTerminal.value,
      acceptance_queue: acceptanceQueue.excluded.length === withFingerprint.length
        ? { unavailable: true, reason: `lacks accept_or_refuse in ${acceptanceQueue.excluded.length} of ${withFingerprint.length}` }
        : acceptanceQueue.value,
    };
  }
  if (noFingerprint.length) versionDependent.no_fingerprint = noFingerprint;

  return {
    workspaces_read: readable.length,
    controller_fingerprints: fingerprints,
    version_independent: versionIndependent,
    version_dependent: versionDependent,
    wrote_nothing: true,
  };
}

// governs: B-0d53ce6a
function fmtReading(value) {
  if (value && typeof value === "object" && value.unavailable) return `n/a (${value.reason})`;
  return String(value);
}

// governs: B-0d53ce6a
function fmtCounts(byStatus) {
  const keys = Object.keys(byStatus).sort();
  return keys.length ? keys.map((key) => `${key} ${byStatus[key]}`).join(" · ") : "none";
}

// governs: B-0d53ce6a, B-0af3f1c9
function renderWorkspaceBlock(entry) {
  const lines = [];
  lines.push(`${entry.given}   ${entry.path}`);
  if (!entry.readable) {
    lines.push(`  unreadable — ${entry.detail}`);
    return lines.join("\n");
  }
  lines.push("");
  if (!entry.controller.present) {
    lines.push("  controller    absent — .gdd-controller/gdd.mjs not found");
    lines.push("                every capability probe and version-dependent reading is withheld");
  } else if (!entry.controller.fingerprint) {
    lines.push(`  controller    ${entry.controller.path}   fingerprint unavailable (unreadable)`);
  } else {
    lines.push(`  controller    ${entry.controller.path}   sha256 ${entry.controller.fingerprint.slice(0, 8)}   ${entry.controller.bytes} bytes`);
  }
  if (entry.definitions.readable) {
    lines.push(`  definitions   ${entry.definitions.source}`);
    lines.push(`                GOAL_TERMINAL    ${entry.definitions.goal_terminal ? entry.definitions.goal_terminal.join(", ") : "unreadable"}`);
    lines.push(`                FINDING_CLOSED   ${entry.definitions.finding_closed ? entry.definitions.finding_closed.join(", ") : "unreadable"}`);
    lines.push(`                ${entry.definitions.node_types_declared ? entry.definitions.node_types_declared.length : "?"} node kinds declared`);
  }
  if (entry.controller.present) {
    lines.push("  capability probes");
    const probeEntries = Object.entries(entry.probes);
    const found = probeEntries.filter(([, p]) => p.found && p.marker !== "anti_capability").sort(([a], [b]) => a.localeCompare(b));
    const notFound = probeEntries.filter(([, p]) => !p.found && p.marker !== "anti_capability").sort(([a], [b]) => a.localeCompare(b));
    const markers = probeEntries.filter(([, p]) => p.marker === "anti_capability");
    for (const [id, p] of found) lines.push(`    yes   ${id.padEnd(26)} ${p.gates.length ? `gates ${p.gates.join(", ")}` : "—"}`);
    for (const [id, p] of notFound) lines.push(`    no    ${id.padEnd(26)} ${p.gates.length ? `gates ${p.gates.join(", ")}` : "—"}`);
    for (const [id, p] of markers) {
      if (p.found) lines.push(`    ·     ${id.padEnd(26)} present — a satisfied goal here may not be an acceptance queue`);
    }
  }
  lines.push("  " + "─".repeat(74));
  lines.push("  readings");
  const r = entry.readings;
  lines.push(`    goals               ${r.goals.total}    ${fmtCounts(r.goals.by_status)}`);
  lines.push(`                        terminal ${fmtReading(r.goals.terminal)} · unreadable ${r.goals.unreadable}`);
  lines.push(`    acceptance queue    ${fmtReading(r.goals.acceptance_queue)}`);
  lines.push(`    behaviours          ${r.behaviors.total}    ${fmtCounts(r.behaviors.by_status)}`);
  lines.push(`                        carrying a defect ${fmtReading(r.behaviors.carrying_defect)} · verified ${r.behaviors.verified} · acknowledged ${fmtReading(r.behaviors.acknowledged)}`);
  lines.push(`    plans               ${r.plans.total}    ${fmtCounts(r.plans.by_status)}`);
  lines.push(`    ideas               ${r.ideas.total}    storage ${r.ideas.storage_mode} · on disk ${r.ideas.filesystem} · ref-backed ${fmtReading(r.ideas.ref_backed)}`);
  lines.push(`    evidence            ${r.evidence.total}    ${fmtCounts(r.evidence.by_kind)}`);
  lines.push(`                        independent ${r.evidence.independent} of ${r.evidence.total}${r.evidence.independent_share_pct !== null ? ` (${r.evidence.independent_share_pct}%)` : ""}`);
  lines.push(`    findings            ${r.findings.total}    open ${fmtReading(r.findings.open)} · blocking ${fmtReading(r.findings.blocking_open)}`);
  lines.push(`                        open on terminal goals ${fmtReading(r.findings.open_on_terminal_goals)} · blocking ${fmtReading(r.findings.blocking_open_on_terminal_goals)}`);
  const nt = r.node_types;
  lines.push(`    node types      ${nt.written.length} of ${nt.declared === null ? "?" : nt.declared}   never written: ${nt.never_written === null ? "unreadable declared set" : (nt.never_written.join(", ") || "none")}`);
  for (const [type, reason] of Object.entries(nt.unavailable_slots)) {
    lines.push(`                    ${type}  n/a (${reason})`);
  }
  return lines.join("\n");
}

// governs: B-0d53ce6a
function renderPortfolio(portfolio) {
  const lines = [];
  const rule = "═".repeat(78);
  lines.push(rule);
  lines.push(`across ${portfolio.workspaces_read} workspace${portfolio.workspaces_read === 1 ? "" : "s"}`);
  lines.push("");
  const vi = portfolio.version_independent;
  lines.push("  summed — version-independent, comparable regardless of controller version");
  lines.push(`    goals              ${vi.goals}     ${fmtCounts(vi.goals_by_status)}`);
  lines.push(`    behaviours         ${vi.behaviors}     ${fmtCounts(vi.behaviors_by_status)}`);
  lines.push(`    plans              ${vi.plans}`);
  lines.push(`    ideas              ${vi.ideas}`);
  lines.push(`    behaviours carrying a defect   ${vi.behaviors_carrying_defect.value}   (from ${vi.behaviors_carrying_defect.contributed_by} of ${portfolio.workspaces_read})`);
  lines.push(`    evidence           ${vi.evidence.total}     independent ${vi.evidence.independent} of ${vi.evidence.total}${vi.evidence.independent_share_pct !== null ? ` (${vi.evidence.independent_share_pct}%)` : ""}`);
  if (vi.node_types_never_written.value !== null) {
    lines.push(`    node types never written in any     ${vi.node_types_never_written.value.join(", ") || "none"}`);
  } else {
    lines.push(`    node types never written             n/a (${vi.node_types_never_written.basis})`);
  }
  lines.push("");
  const vd = portfolio.version_dependent;
  if (vd.aggregated) {
    lines.push(`  version-dependent — one controller version across all readable workspaces, so summed`);
    lines.push(`    goals terminal              ${vd.goals_terminal}`);
    lines.push(`    findings open               ${vd.findings_open}    blocking ${vd.findings_blocking_open}`);
    lines.push(`    findings open on terminal   ${vd.findings_open_on_terminal_goals}    blocking ${vd.findings_blocking_open_on_terminal_goals}`);
    lines.push(`    acceptance queue            ${fmtReading(vd.acceptance_queue)}`);
  } else {
    lines.push(`  version-dependent — NOT aggregated: ${vd.reason}`);
    lines.push(`    a status means what its own controller says it means. Read these per workspace above:`);
    lines.push(`    ${vd.withheld.join(", ")}`);
  }
  lines.push("");
  lines.push("  Nothing was written in any surveyed workspace, or in this one.");
  lines.push("  A count is not a judgement. This narrows where to look; a person still has to look.");
  return lines.join("\n");
}

// governs: B-0d53ce6a
export function renderSurvey(result) {
  const lines = [];
  lines.push(`gdd survey · ${result.surveyed_at} · ${result.requested} given, ${result.read} read, ${result.unreadable} unreadable`);
  lines.push("");
  for (const entry of result.workspaces) {
    lines.push("═".repeat(78));
    lines.push(renderWorkspaceBlock(entry));
    lines.push("");
  }
  lines.push(renderPortfolio(result.portfolio));
  return `${lines.join("\n")}\n`;
}
