// Process designer: Rodney Willis
// `gdd report`: one Markdown report and one CSV per section for a set of
// goals, assembled only from committed records. Reads; writes nothing itself.
// The sessions log is never read: cost rows arrive from the caller already
// computed without oversight timing.
import { spawnSync } from "node:child_process";
import { sep } from "node:path";
import { fingerprint, loadEvents, paths, readJson } from "./core.mjs";
import { gitProcessEnv } from "./refstore.mjs";
import { listBehaviors, listGoals, listReleases, readBehavior } from "./audit.mjs";
import { CLOSE_PHASES, closeAttemptRow } from "./close-attempts.mjs";
import { costTotals } from "./cost.mjs";
import { readableOutcomes } from "./outcomes.mjs";
import { readRegistry, registryCredit, registryForRender } from "./test-registry.mjs";
import { TOKEN_TYPES, priceInForce, usageRecordName, usageRecordPath } from "./usage.mjs";
import { readTimestamp } from "./timestamp.mjs";
import { classifyWaivers } from "./waiver-classify.mjs";

/** The CSV subjects, in the order the files are written and the Markdown sections appear. */
// governs: B-634468c7
export const REPORT_SECTIONS = Object.freeze(["goals", "behaviors", "outcomes", "close-attempts", "certification", "findings", "decisions", "evidence", "usage"]);

// governs: B-f02539cf
const COMMON = ["goal_id", "goal_title", "id", "text", "at", "actor", "recorded_in", "head_commit"];

/** Every CSV's columns: the common ones, then its own. */
// governs: B-f02539cf
export const REPORT_COLUMNS = Object.freeze({
  goals: [...COMMON, "status", "created_at", "satisfied_at", "accepted_at", "accepted_by", "cancelled_at", "landing", "landed_at",
    "branch", "integration_branch", "release_ids", "outcome_ids", "technical", "in_window", "milestone_at_until",
    "registry_revision", "registry_digest", "registry_entries", "registry_pass", "registry_exit_only"],
  behaviors: [...COMMON, "disposition", "evidence_ids", "grading", "waiver_reason", "waiver_flag", "waiver_flag_at"],
  outcomes: [...COMMON, "area_id", "relation", "outcome_status"],
  "close-attempts": [...COMMON, "attempt_id", "source", "dry_run", "outcome", "code", "dirty", "overlap_size", "undisposed", "test_run_id",
    "selected_tests", "total_tests", "total_from_run", ...CLOSE_PHASES.map((phase) => `ms_${phase}`), ...CLOSE_PHASES.map((phase) => `cpu_us_${phase}`),
    "unverified_waivers"],
  certification: [...COMMON, "round", "event", "verdict", "rung", "not_met", "minor_finding_ids", "finding_ids", "receipt_fingerprint"],
  findings: [...COMMON, "finding_id", "classification", "blocking", "resolution", "resolved_at", "resolution_text", "decision_id", "carried_to"],
  decisions: [...COMMON, "decision_id", "question", "trigger", "options", "choice", "authority", "answered_by", "resolved_at"],
  evidence: [...COMMON, "evidence_id", "subject_id", "kind", "verdict", "admissible", "rejected", "commit", "run_id", "mode", "selected_tests",
    "total_tests", "passed_behaviors"],
  usage: [...COMMON, "role", "rung", "provider", "model", "elapsed_ms", "human_wait_ms", "reviewer_wait_ms", ...TOKEN_TYPES, "dollars", "currency", "unknown"],
  metrics: [...COMMON, "metric", "dimension", "period", "value", "numerator", "denominator", "not_recorded"],
});

/** Columns written as numbers; every other column is text. */
// governs: B-f02539cf
const NUMBER_COLUMNS = new Set(["overlap_size", "selected_tests", "total_tests", "registry_revision", "registry_entries", "registry_pass", "registry_exit_only", ...CLOSE_PHASES.map((phase) => `ms_${phase}`),
  ...CLOSE_PHASES.map((phase) => `cpu_us_${phase}`), "round", "elapsed_ms", "human_wait_ms", "reviewer_wait_ms", ...TOKEN_TYPES, "dollars",
  "numerator", "denominator", "not_recorded"]);

// governs: B-f02539cf
const columnType = (column) => (NUMBER_COLUMNS.has(column) ? "number" : "text");

/** The eleven file names for a report stem: the Markdown, one CSV per section, then the metrics CSV. */
// governs: B-634468c7
export const reportFileNames = (stem) => [`${stem}.md`, ...REPORT_SECTIONS.map((section) => `${stem}-${section}.csv`), `${stem}-metrics.csv`];

/**
 * One CSV cell. Null is empty; a list joins its items with `; `; a number in
 * a number column is plain JavaScript number text; text beginning with `=`,
 * `+`, `-` or `@` is prefixed with `'` so a spreadsheet does not evaluate it,
 * then quoted under RFC 4180 when it holds a comma, quote, CR or LF. Any other
 * value, or a column type other than text or number, throws.
 */
// governs: B-f02539cf
export function csvCell(value, type) {
  if (type !== "text" && type !== "number") throw new Error(`unknown CSV column type: ${type}`);
  if (value === null || value === undefined) return "";
  if (type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`cannot write ${JSON.stringify(value)} into a number CSV cell`);
    return String(value);
  }
  let text;
  if (Array.isArray(value)) text = value.map(listItem).join("; ");
  else if (typeof value === "string") text = value;
  else if (typeof value === "number" || typeof value === "boolean") text = String(value);
  else throw new Error(`cannot write ${JSON.stringify(value)} into a CSV cell`);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** A list item as cell text: a string or number as itself, anything else as its JSON. */
// governs: B-f02539cf
const listItem = (item) => (typeof item === "string" || typeof item === "number" ? String(item) : JSON.stringify(item));

/** A whole CSV file: one header row, then one line per row, each ending `\n`. */
// governs: B-f02539cf
export function csvText(columns, rows, types = Object.fromEntries(columns.map((column) => [column, columnType(column)]))) {
  const line = (values) => `${values.join(",")}\n`;
  return line(columns.map((column) => csvCell(column, "text"))) + rows.map((row) => line(columns.map((column) => csvCell(row[column] ?? null, types[column])))).join("");
}

/* ------------------------------------------------------------ reading */

/** Strings of a recorded list, an absent or non-list value as empty. */
// governs: none
const strings = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);

/** `provider model reasoning` from a recorded rung, a string as itself, anything else null. */
// governs: none
function rungText(rung) {
  if (typeof rung === "string") return rung;
  if (!rung || typeof rung !== "object") return null;
  return [rung.provider, rung.model, rung.reasoning].filter((part) => typeof part === "string" && part).join(" ") || null;
}

/** The newest event of `type`, or null. */
// governs: none
const latest = (events, type) => events.filter((event) => event.type === type).at(-1) || null;

/** The first event of `type` naming `nodeId` in its payload, or null. */
// governs: none
const firstFor = (events, type, nodeId) => events.find((event) => event.type === type && event.payload?.node_id === nodeId) || null;

/**
 * Every behavior record, and every behavior file that could not be read,
 * each named with its reason, so a missing statement is a coverage gap
 * rather than a failed report.
 */
// governs: B-9e9fd8e0
export function readBehaviorCatalog(workspace) {
  const records = new Map();
  const unreadable = [];
  for (const id of listBehaviors(workspace)) {
    try { records.set(id, readBehavior(workspace, id)); } catch (error) { unreadable.push({ path: `.gdd/behaviors/${id}.json`, reason: error.message }); }
  }
  return { records, unreadable };
}

/** Every outcome record by id, and the files that could not be read. */
// governs: B-9e9fd8e0
export function readOutcomeCatalog(workspace) {
  const { records, unreadable } = readableOutcomes(workspace);
  return { records: new Map(records.map((record) => [record.id, record])), unreadable };
}

/** Each release's id and its goal ids, in its order; an unreadable release file is named. */
// governs: B-9e9fd8e0
export function readReleaseCatalog(workspace) {
  const releases = [];
  const unreadable = [];
  for (const id of listReleases(workspace)) {
    try { releases.push({ id, goal_ids: strings(readJson(paths.release(workspace, id)).goal_ids) }); } catch (error) { unreadable.push({ path: `.gdd/releases/${id}.json`, reason: error.message }); }
  }
  return { releases, unreadable };
}

/**
 * A goal's three committed records, with the event lines that could not be
 * parsed, where each record first entered git history (`readGoalCommits`),
 * and the workspace whose history the waiver flag reads.
 */
// governs: B-9e9fd8e0, B-5888e86e
export function readGoalRecords(workspace, goalId) {
  const goal = readJson(paths.goal(workspace, goalId));
  const graph = readJson(paths.graph(workspace, goalId));
  const { events, errors } = loadEvents(paths.goalEvents(workspace, goalId));
  return { goal, graph, events, eventErrors: errors, commits: readGoalCommits(workspace, goalId), workspace };
}

/** The full object id `rev` names in the workspace, or null when git cannot resolve it to a commit. */
// governs: none
function resolveCommit(workspace, rev) {
  const result = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`], { cwd: workspace, encoding: "utf8", env: gitProcessEnv() });
  return result.status === 0 ? result.stdout.trim() : null;
}

/**
 * How the goal's own diff relates to each waived behavior's anchors. The
 * range is `base_commit` to the closing commit: the `head_commit` of the
 * newest permitted, non-dry-run close-attempt record, or without one the
 * first parent of the commit that recorded the latest `goal.satisfied`.
 * Answers `{ ok: true, byBehavior }` from `classifyWaivers`, or
 * `{ ok: false, reason }` when either end is missing or git cannot read it.
 */
// governs: B-349f665d
function waiverFlags({ workspace, goal, closeAttempts, satisfied, commits, behaviorIds }) {
  if (typeof workspace !== "string") return { ok: false, reason: "git history was not read" };
  if (typeof goal.base_commit !== "string" || !goal.base_commit) return { ok: false, reason: "the goal records no base_commit" };
  const attempt = closeAttempts.filter((record) => record.outcome === "permitted" && record.dry_run === false && typeof record.head_commit === "string").at(-1);
  let head = attempt?.head_commit ?? null;
  if (!head) {
    const recorded = commits.events.get(satisfied.id);
    if (!recorded) return { ok: false, reason: "no permitted close attempt names a head commit and goal.satisfied is in no commit" };
    head = resolveCommit(workspace, `${recorded}^1`);
    if (!head) return { ok: false, reason: `commit ${recorded}, which recorded goal.satisfied, has no first parent in this clone` };
  }
  try {
    return classifyWaivers(workspace, { base: goal.base_commit, head, behaviorIds });
  } catch (error) {
    return { ok: false, reason: `git could not read ${goal.base_commit}..${head}: ${error.message.split("\n")[0]}` };
  }
}

/**
 * A goal's landing: `recorded` when `goal.landed` or `landed_at` says so;
 * otherwise `derived_merged` when the commit that recorded the latest
 * `goal.satisfied` is an ancestor of the integration branch (`main` when the
 * goal names none), `derived_not_merged` when it is not, and `unknown` when
 * there is no such commit or git cannot find it or the branch in this clone.
 * When the named integration branch is gone from the clone (a deleted release
 * branch) but the commit is an ancestor of `main`, it is
 * `derived_merged_via_main`; not on `main` either stays `unknown`.
 */
// governs: B-5fe7781b
function goalLanding({ workspace, landedAt, satisfied, commits, integrationBranch }) {
  if (landedAt) return "recorded";
  const recorded = satisfied ? commits.events.get(satisfied.id) : null;
  if (!recorded || typeof workspace !== "string") return "unknown";
  const isAncestor = (branch) => spawnSync("git", ["merge-base", "--is-ancestor", recorded, branch], { cwd: workspace, encoding: "utf8", env: gitProcessEnv() }).status;
  const branch = resolveCommit(workspace, integrationBranch || "main");
  if (!branch) {
    const main = integrationBranch && integrationBranch !== "main" ? resolveCommit(workspace, "main") : null;
    return main && isAncestor(main) === 0 ? "derived_merged_via_main" : "unknown";
  }
  const status = isAncestor(branch);
  if (status === 0) return "derived_merged";
  if (status === 1) return "derived_not_merged";
  return "unknown";
}

/** `git log` output in the workspace, or the reason it could not be read. */
// governs: none
function gitLog(workspace, args) {
  const result = spawnSync("git", ["log", "--reverse", "--no-color", "--no-renames", "--format=commit %H", ...args], {
    cwd: workspace, encoding: "utf8", env: gitProcessEnv(), maxBuffer: 1024 * 1024 * 1024,
  });
  if (result.error) return { ok: false, reason: result.error.message };
  if (result.status !== 0) return { ok: false, reason: result.stderr.trim() || `git log exited ${result.status}` };
  return { ok: true, lines: result.stdout.split("\n") };
}

/**
 * Where a goal's records first entered this clone's history: `events` maps
 * each event id to the first commit whose diff of the goal's events.jsonl
 * adds its line, and `files` maps each close-attempt and goal usage record
 * path, relative to the workspace, to the first commit adding that file. A
 * record in neither map is uncommitted. When git history cannot be read both
 * maps are empty and `error` says why.
 */
// governs: B-5888e86e
export function readGoalCommits(workspace, goalId) {
  const events = new Map();
  const files = new Map();
  const eventLog = gitLog(workspace, ["-p", "-U0", "--no-ext-diff", "--", `.gdd/goals/${goalId}/events.jsonl`]);
  if (!eventLog.ok) return { events, files, error: eventLog.reason };
  let commit = null;
  for (const line of eventLog.lines) {
    if (line.startsWith("commit ")) { commit = line.slice(7); continue; }
    if (!commit || !line.startsWith("+") || line.startsWith("+++")) continue;
    let id = null;
    try { id = JSON.parse(line.slice(1))?.id; } catch { continue; }
    if (typeof id === "string" && !events.has(id)) events.set(id, commit);
  }
  const fileLog = gitLog(workspace, ["--diff-filter=A", "--name-only", "--relative", "--", ".gdd/close-attempts", `.gdd/usage/goal/${goalId}`]);
  if (!fileLog.ok) return { events, files, error: fileLog.reason };
  commit = null;
  for (const line of fileLog.lines) {
    if (line.startsWith("commit ")) commit = line.slice(7);
    else if (commit && line && !files.has(line)) files.set(line, commit);
  }
  return { events, files, error: null };
}

/**
 * Where every goal's records first entered this clone's history, in one
 * pass: `events` maps `<goal id> NUL <event id>` to the first commit adding
 * that line to the goal's events.jsonl, `files` maps each close-attempt
 * record path to the first commit adding the file, and `times` gives each
 * commit's commit time in seconds. When git history cannot be read every
 * map is empty and `error` says why.
 */
// governs: B-7a0a7689, B-5888e86e
export function readWorkspaceCommits(workspace) {
  const events = new Map();
  const files = new Map();
  const times = new Map();
  const log = gitLog(workspace, ["--format=commit %H %ct", "-p", "-U0", "--no-ext-diff", "--relative", "--", ":(glob).gdd/goals/*/events.jsonl", ".gdd/close-attempts"]);
  if (!log.ok) return { events, files, times, error: log.reason };
  let commit = null;
  let path = null;
  let created = false;
  for (const line of log.lines) {
    if (line.startsWith("commit ")) {
      const [sha, seconds] = line.slice(7).split(" ");
      commit = sha;
      times.set(sha, Number(seconds));
      path = null;
      continue;
    }
    if (line.startsWith("--- ")) { created = line === "--- /dev/null"; continue; }
    if (line.startsWith("+++ ")) {
      path = line.startsWith("+++ b/") ? line.slice(6) : null;
      if (path?.startsWith(".gdd/close-attempts/") && created && !files.has(path)) files.set(path, commit);
      continue;
    }
    const goalId = commit && path && line.startsWith("+") ? /^\.gdd\/goals\/([^/]+)\/events\.jsonl$/.exec(path)?.[1] : null;
    if (!goalId) continue;
    let id = null;
    try { id = JSON.parse(line.slice(1))?.id; } catch { continue; }
    if (typeof id === "string" && !events.has(`${goalId}\0${id}`)) events.set(`${goalId}\0${id}`, commit);
  }
  return { events, files, times, error: null };
}

/**
 * Every goal directory in the workspace as the metrics read it: its events,
 * the event lines that could not be parsed, and its graph nodes. A graph
 * that cannot be read leaves the goal with no nodes and is named in
 * `unreadable`.
 */
// governs: B-7a0a7689
export function readMetricGoals(workspace) {
  const goals = [];
  const unreadable = [];
  for (const goalId of listGoals(workspace)) {
    const { events, errors } = loadEvents(paths.goalEvents(workspace, goalId));
    let nodes = [];
    try {
      const graph = readJson(paths.graph(workspace, goalId));
      nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
    } catch (error) {
      unreadable.push({ path: `.gdd/goals/${goalId}/graph.json`, reason: error.message });
    }
    goals.push({ goal_id: goalId, events, nodes, eventErrors: errors });
  }
  return { goals, unreadable };
}

/* ---------------------------------------------------------- selection */

/** True when `ms` lies in the window's `[sinceMs, untilMs)`. */
// governs: B-a7d64cb9
const inWindow = (ms, window) => ms !== null && ms >= window.sinceMs && ms < window.untilMs;

/**
 * The goals a period selects, in goal id order: by default each with a
 * `goal.satisfied` event in the window, under `allEvents` each with any
 * event there. An event whose timestamp does not parse places nothing.
 */
// governs: B-a7d64cb9
export function selectPeriodGoals(workspace, window) {
  return listGoals(workspace).filter((goalId) => loadEvents(paths.goalEvents(workspace, goalId)).events
    .some((event) => (window.allEvents || event.type === "goal.satisfied") && inWindow(readTimestamp(event.timestamp), window)));
}

/** The closed map of events that mark a goal milestone; `node.invalidated` counts only when it names the goal. */
// governs: B-a7d64cb9
const MILESTONES = { "goal.created": "created", "goal.satisfied": "satisfied", "goal.accepted": "accepted", "goal.cancelled": "cancelled",
  "goal.paused": "paused", "goal.resumed": "resumed", "goal.landed": "landed", "node.invalidated": "reopened" };

/**
 * A goal's activity in a window: `in_window`, each event type seen there as
 * `type:count` in type order, and `milestone_at_until`, the latest milestone
 * at or before the window's end, or null when none is.
 */
// governs: B-a7d64cb9
function windowActivity(goalId, events, window) {
  const counted = new Map();
  let milestone = null;
  for (const event of events) {
    const ms = readTimestamp(event.timestamp);
    if (inWindow(ms, window)) counted.set(event.type, (counted.get(event.type) || 0) + 1);
    const name = MILESTONES[event.type];
    if (!name || ms === null || ms > window.untilMs || (event.type === "node.invalidated" && event.payload?.node_id !== goalId)) continue;
    if (!milestone || ms >= milestone.ms) milestone = { ms, name };
  }
  return { in_window: [...counted].sort(([a], [b]) => a.localeCompare(b)).map(([type, count]) => `${type}:${count}`), milestone_at_until: milestone?.name ?? null };
}

/**
 * The collected goals cut to a window: every section but the goal summary
 * keeps only rows whose `at` lies in the window. A row with no readable time
 * is left out and counted in `left_out` by section.
 */
// governs: B-a7d64cb9
export function withinWindow(collected, window) {
  return collected.map((goal) => {
    const rows = { ...goal.rows };
    const leftOut = {};
    for (const section of REPORT_SECTIONS.filter((name) => name !== "goals")) {
      const undated = rows[section].filter((row) => readTimestamp(row.at) === null).length;
      if (undated) leftOut[section] = undated;
      rows[section] = rows[section].filter((row) => inWindow(readTimestamp(row.at), window));
    }
    return { ...goal, rows, left_out: leftOut };
  });
}

/* --------------------------------------------------------- collection */

/** True for an evidence node that still counts: not rejected or invalidated, and not marked inadmissible. */
// governs: B-349f665d
const counts = (node) => node.attributes?.admissible !== false && !["rejected", "invalidated", "retired"].includes(node.status);

/**
 * Whether the goal's committed records vouch for the run a PASS cites: its
 * admissible test_run evidence with the controller's receipt, or for a person's
 * whole-suite run the registry event that scored it. Run files are local and may
 * be pruned, so like close-check this reads none of them.
 */
// governs: B-349f665d
function passHasReceipt(goalId, graph, events, entry) {
  const ref = entry.history.at(-1).run;
  if (!ref) return false;
  if (ref.evidence_id === null) return events.some((event) => event.type === "registry.updated" && event.payload?.run_id === ref.run_id && typeof event.payload.run_fingerprint === "string");
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  const evidence = nodes.find((node) => node.id === ref.evidence_id);
  const attributes = evidence?.attributes;
  if (!attributes || evidence.type !== "evidence" || evidence.status !== "verified" || attributes.admissible === false || attributes.kind !== "test_run"
    || attributes.subject_id !== goalId || attributes.run_id !== ref.run_id || attributes.commit !== ref.commit || attributes.dirty !== ref.dirty
    || !edges.some((edge) => edge.source === evidence.id && edge.target === goalId && edge.relation === "verifies")) return false;
  const receipt = events.find((event) => event.type === "evidence.recorded" && event.payload?.node_id === evidence.id && event.payload.kind === "test_run" && event.payload.subject_id === goalId)?.payload;
  return receipt?.evidence_fingerprint === fingerprint({ ...attributes, admissible: true });
}

/**
 * What a registry goal's behaviors are graded from: every standing PASS with a
 * receipt whose inputs still match, whichever run it passed in, judged at the
 * closing commit once the goal is closed and at HEAD while it is open.
 */
// governs: B-349f665d
function registryGrading({ workspace, processRoot, goal, graph, events, satisfied }) {
  const goalId = goal.id;
  const none = (reason) => ({ passed: new Set(), gap: `${goalId}'s test registry cannot grade its behaviors: ${reason}` });
  const read = readRegistry(workspace, processRoot, goalId, events);
  if (read.state === "missing") return none("the goal has no registry");
  if (read.state !== "available") return none(read.reason);
  const closed = ["satisfied", "accepted"].includes(goal.status);
  const rev = closed ? satisfied?.payload?.head_commit : "HEAD";
  const commit = typeof rev === "string" && rev ? resolveCommit(workspace, rev) : null;
  if (!commit) return none(closed ? `this clone does not hold the closing commit ${rev ?? "(none recorded)"}` : "the repository has no commit to compare with");
  return { passed: registryCredit(workspace, read.registry, commit, (entry) => passHasReceipt(goalId, graph, events, entry)).passed, gap: null };
}

/**
 * One goal's rows for every section, from its records and the catalogs.
 * `input` carries the goal's records (`readGoalRecords`), the behavior,
 * outcome and release catalogs, the goal's close-attempt records, its usage
 * records and the price entries, and for a period under `--all-events` the
 * window, which fills the goal row's `in_window` and `milestone_at_until`.
 * Returns `{ rows, gaps, summary }`: `gaps`
 * names, per section, what this goal's records could not show.
 */
// governs: B-349f665d, B-9e9fd8e0, B-5888e86e, B-a7d64cb9, B-5fe7781b, B-59b7515c
export function collectGoal(input) {
  const { goal, graph, events, eventErrors, behaviors, outcomes, releases, closeAttempts, usage, prices } = input;
  const commits = input.commits ?? { events: new Map(), files: new Map(), error: null };
  const goalId = goal.id;
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const byType = (type) => nodes.filter((node) => node.type === type);
  const recordedIn = (map, key) => map.get(key) ?? "uncommitted";
  const base = (source) => ({
    goal_id: goalId, goal_title: goal.title, at: source?.timestamp ?? null, actor: source?.actor ?? null,
    recorded_in: source ? recordedIn(commits.events, source.id) : null, head_commit: null,
  });
  const gaps = Object.fromEntries(REPORT_SECTIONS.map((section) => [section, []]));
  if (commits.error) gaps.goals.push(`${goalId}: recorded_in is uncommitted throughout because git history could not be read: ${commits.error}`);
  for (const error of eventErrors || []) gaps.goals.push(`${goalId} events: ${error}`);

  const created = events.find((event) => event.type === "goal.created") || null;
  const satisfied = latest(events, "goal.satisfied");
  const accepted = latest(events, "goal.accepted");
  const cancelled = latest(events, "goal.cancelled");
  const landed = latest(events, "goal.landed");

  // Goals.
  const landedAt = landed?.timestamp ?? (typeof goal.landed_at === "string" ? goal.landed_at : null);
  const integrationBranch = landed?.payload?.integration_branch ?? goal.integration_branch ?? null;
  // What the close recorded, else the registry as it stands: counts only, never entries.
  const rendered = satisfied?.payload?.tests ? null : registryForRender(input.workspace, goalId);
  if (rendered?.state === "unreadable") gaps.goals.push(`${goalId}'s test registry is unreadable: ${rendered.reason}`);
  const registry = satisfied?.payload?.tests ?? (rendered?.state === "available" ? rendered : null);
  const goalRow = {
    ...base(created), id: goalId, text: goal.title,
    status: goal.status ?? null, created_at: created?.timestamp ?? goal.created_at ?? null, satisfied_at: satisfied?.timestamp ?? null,
    accepted_at: accepted?.timestamp ?? null, accepted_by: accepted?.payload?.approved_by ?? null, cancelled_at: cancelled?.timestamp ?? null,
    landing: goalLanding({ workspace: input.workspace, landedAt, satisfied, commits, integrationBranch: typeof integrationBranch === "string" ? integrationBranch : null }),
    landed_at: landedAt, branch: landed?.payload?.branch ?? goal.branch ?? null, integration_branch: integrationBranch,
    release_ids: releases.filter((release) => release.goal_ids.includes(goalId)).map((release) => release.id),
    outcome_ids: strings(goal.outcomes), technical: goal.technical?.reason ?? null, in_window: null, milestone_at_until: null,
    registry_revision: registry?.revision ?? null, registry_digest: registry?.digest ?? null, registry_entries: registry?.entries ?? null,
    registry_pass: registry?.pass ?? null, registry_exit_only: registry?.exit_only ?? null,
    ...(input.window?.allEvents ? windowActivity(goalId, events, input.window) : {}),
  };

  // Behaviors.
  const behaviorRows = [];
  const statement = (id) => {
    const record = behaviors.records.get(id);
    if (!record) gaps.behaviors.push(`${id} has no readable behavior record`);
    return record?.statement ?? null;
  };
  const evidenceNodes = byType("evidence");
  const testRuns = evidenceNodes.filter((node) => node.attributes?.kind === "test_run" && counts(node))
    .sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")) || a.id.localeCompare(b.id));
  const newestRun = testRuns.at(-1) || null;
  const registryGraded = goal.test_registry_required === true ? registryGrading({ workspace: input.workspace, processRoot: input.processRoot, goal, graph, events, satisfied }) : null;
  const passed = registryGraded ? registryGraded.passed : Array.isArray(newestRun?.attributes?.passed_behaviors) ? new Set(strings(newestRun.attributes.passed_behaviors)) : null;
  if (registryGraded?.gap) gaps.behaviors.push(registryGraded.gap);
  if (!registryGraded && newestRun && !passed) gaps.behaviors.push(`${goalId}: test_run evidence ${newestRun.id} predates passed_behaviors, so grading shows none`);
  const dispositionSource = satisfied || created;
  const constraints = (Array.isArray(goal.constraints) ? goal.constraints : []).filter((item) => typeof item?.behavior_id === "string");
  const addBehavior = (id, disposition, extra = {}) => {
    const evidenceIds = extra.evidence_ids ?? [];
    const grading = passed?.has(id) ? "independent" : disposition === "preserved" && evidenceIds.length ? "self_graded" : "none";
    behaviorRows.push({
      ...base(dispositionSource), id, text: extra.text ?? statement(id), head_commit: satisfied?.payload?.head_commit ?? null,
      disposition, evidence_ids: evidenceIds, grading, waiver_reason: extra.waiver_reason ?? null, waiver_flag: null, waiver_flag_at: null,
    });
  };
  for (const [id, record] of behaviors.records) {
    if (record.source?.goal_id === goalId) addBehavior(id, "established");
    if (strings(record.amended_by).includes(goalId)) addBehavior(id, "amended");
  }
  const retires = strings(goal.retires);
  const resolves = strings(goal.resolves);
  if (satisfied) {
    const verified = new Set(strings(satisfied.payload?.verified_behaviors));
    for (const constraint of constraints) {
      if (!verified.has(constraint.behavior_id)) continue;
      const evidence = evidenceNodes.filter((node) => node.attributes?.subject_id === constraint.id && node.attributes?.verdict === "pass" && counts(node)).map((node) => node.id);
      addBehavior(constraint.behavior_id, "preserved", { evidence_ids: evidence });
    }
    for (const entry of Array.isArray(satisfied.payload?.unaffected) ? satisfied.payload.unaffected : []) {
      // Two recognised forms: {behavior_id, why} and the older plain behavior-id string.
      if (typeof entry === "string") { addBehavior(entry, "waived"); continue; }
      if (typeof entry?.behavior_id !== "string") { gaps.behaviors.push(`${goalId}: a goal.satisfied waiver of an unrecognised form was left out`); continue; }
      addBehavior(entry.behavior_id, "waived", { waiver_reason: typeof entry.why === "string" ? entry.why : null });
    }
    for (const id of strings(satisfied.payload?.controller_unaffected)) addBehavior(id, "controller_unaffected");
    for (const id of resolves) addBehavior(id, "defect_resolved");
    const waived = behaviorRows.filter((row) => row.disposition === "waived");
    if (waived.length) {
      const flags = waiverFlags({ workspace: input.workspace, goal, closeAttempts, satisfied, commits, behaviorIds: [...new Set(waived.map((row) => row.id))] });
      if (!flags.ok) gaps.behaviors.push(`${goalId}: waiver flags not evaluated: ${flags.reason}`);
      for (const row of waived) {
        const flag = flags.ok ? flags.byBehavior.get(row.id) : null;
        row.waiver_flag = flag?.kind ?? "not_evaluated";
        row.waiver_flag_at = flag?.kind === "edited" ? `${flag.edited.path}:${flag.edited.line}` : null;
      }
    }
  } else {
    const promise = (kind, id) => addBehavior(id, "promised", { text: `promised to ${kind}: ${statement(id) ?? id}` });
    for (const constraint of constraints) promise("preserve", constraint.behavior_id);
    for (const id of retires) if (behaviors.records.get(id)?.status !== "retired") promise("retire", id);
    for (const id of resolves) promise("resolve the defect in", id);
  }
  for (const [id, record] of behaviors.records) {
    const retired = record.retired || {};
    if (retired.decision?.goal_id === goalId || retired.proposal_action?.goal_id === goalId || (retires.includes(id) && record.status === "retired")) addBehavior(id, "retired");
  }

  // Outcomes.
  const named = strings(goal.outcomes);
  const proposedHere = [...outcomes.records.values()].filter((record) => record.proposed_by?.goal_id === goalId).map((record) => record.id);
  const outcomeSource = (id) => events.filter((event) => ["goal.created", "goal.amended"].includes(event.type) && strings(event.payload?.outcomes_set?.outcomes).includes(id)).at(-1) || null;
  const outcomeRows = [];
  for (const id of [...new Set([...named, ...proposedHere])]) {
    const record = outcomes.records.get(id);
    if (!record) gaps.outcomes.push(`${id} has no readable outcome record`);
    const source = outcomeSource(id);
    outcomeRows.push({
      ...base(source), ...(source ? {} : { at: record?.proposed_by?.at ?? null, actor: record?.proposed_by?.actor ?? null }),
      id, text: record?.statement ?? null, area_id: record?.area_id ?? null,
      relation: strings(record?.amended_by).includes(goalId) ? "changed" : named.includes(id) ? "delivered" : "proposed",
      outcome_status: record?.status ?? null,
    });
  }
  if (!named.length && !goal.technical) gaps.outcomes.push(`${goalId} names no outcome and does not declare itself technical`);

  // Close attempts.
  const attemptRows = closeAttempts.map((record) => {
    const row = closeAttemptRow(record);
    return {
      goal_id: goalId, goal_title: goal.title, id: row.attempt_id,
      text: `${row.outcome}${row.code ? ` ${row.code}` : ""}${row.dry_run ? " (dry run)" : ""}`,
      at: row.at, actor: null, recorded_in: recordedIn(commits.files, `.gdd/close-attempts/${row.attempt_id}.json`), head_commit: row.head_commit,
      attempt_id: row.attempt_id, source: row.source, dry_run: row.dry_run, outcome: row.outcome, code: row.code, dirty: row.dirty,
      overlap_size: row.overlap_size, undisposed: Object.entries(row.undisposed || {}).map(([id, reason]) => `${id}:${reason}`),
      test_run_id: row.test_run_id, selected_tests: row.selected_tests, total_tests: row.total_tests, total_from_run: row.total_from_run,
      ...Object.fromEntries(CLOSE_PHASES.map((phase) => [`ms_${phase}`, row.phases_ms?.[phase] ?? null])),
      ...Object.fromEntries(CLOSE_PHASES.map((phase) => [`cpu_us_${phase}`, row.cpu_us?.[phase] ?? null])),
      unverified_waivers: Array.isArray(record.unverified_waivers) ? strings(record.unverified_waivers) : null,
    };
  });
  if (!closeAttempts.length) gaps["close-attempts"].push(goalId);

  // Certification.
  const certificationRows = events.filter((event) => /^(certify|certification)\./.test(event.type)).map((event) => {
    const payload = event.payload || {};
    const verdict = payload.verdict ?? payload.provenance?.effective_verdict ?? null;
    return {
      ...base(event), id: event.id, text: `${event.type}${typeof verdict === "string" ? ` ${verdict}` : ""}`, head_commit: payload.head_commit ?? null,
      round: Number.isInteger(payload.round) ? payload.round : null, event: event.type, verdict: typeof verdict === "string" ? verdict : null,
      rung: rungText(payload.rung ?? payload.rung_planned), not_met: Array.isArray(payload.not_met) ? payload.not_met : [],
      minor_finding_ids: strings(payload.minor_finding_ids), finding_ids: strings(payload.finding_ids), receipt_fingerprint: payload.receipt_fingerprint ?? null,
    };
  });

  // Findings.
  const RESOLUTIONS = { "finding.resolved": "resolved", "finding.waived": "waived", "finding.ignored": "ignored", "finding.carried": "carried" };
  const findingRows = byType("finding").map((node) => {
    const recorded = firstFor(events, "finding.recorded", node.id);
    const closing = events.filter((event) => event.type in RESOLUTIONS && event.payload?.node_id === node.id).at(-1) || null;
    const payload = closing?.payload || {};
    const resolutionText = [payload.resolution, payload.reason, payload.decision].find((value) => typeof value === "string") ?? null;
    return {
      ...base(recorded), id: node.id, text: node.title ?? null,
      finding_id: node.id, classification: recorded?.payload?.classification ?? node.attributes?.classification ?? null,
      blocking: recorded?.payload?.blocking ?? node.attributes?.blocking ?? null,
      resolution: closing ? RESOLUTIONS[closing.type] : "open", resolved_at: closing?.timestamp ?? null, resolution_text: resolutionText,
      decision_id: typeof payload.decision_id === "string" ? payload.decision_id : null, carried_to: typeof payload.to === "string" ? payload.to : null,
    };
  });

  // Decisions.
  const decisionRows = byType("decision").map((node) => {
    const requested = firstFor(events, "decision.requested", node.id);
    const answered = events.filter((event) => event.type === "decision.answered" && event.payload?.node_id === node.id).at(-1) || null;
    const resolved = events.filter((event) => event.type === "decision.resolved" && event.payload?.node_id === node.id).at(-1) || null;
    const question = node.attributes?.question ?? node.title ?? null;
    const answeredBy = typeof answered?.payload?.answered_by === "string" ? answered.payload.answered_by : null;
    const resolution = resolved?.payload?.resolution;
    return {
      ...base(requested), id: node.id, text: question,
      decision_id: node.id, question, trigger: requested?.payload?.trigger ?? null, options: strings(requested?.payload?.options),
      choice: answered?.payload?.choice ?? (typeof resolution === "string" ? resolution : resolution?.choice ?? null),
      authority: answeredBy ? "human" : resolved ? "agent" : null, answered_by: answeredBy,
      resolved_at: (answeredBy ? answered : resolved)?.timestamp ?? null,
    };
  });

  // Evidence.
  const evidenceRows = evidenceNodes.map((node) => {
    const attributes = node.attributes || {};
    const recorded = firstFor(events, "evidence.recorded", node.id);
    const rejected = events.filter((event) => event.type === "evidence.rejected" && event.payload?.node_id === node.id).at(-1) || null;
    return {
      ...base(recorded), id: node.id, text: attributes.summary ?? node.title ?? null, head_commit: attributes.commit ?? null,
      evidence_id: node.id, subject_id: attributes.subject_id ?? null, kind: attributes.kind ?? null, verdict: attributes.verdict ?? null,
      admissible: typeof attributes.admissible === "boolean" ? attributes.admissible : null,
      rejected: rejected ? (typeof rejected.payload?.reason === "string" ? rejected.payload.reason : "rejected") : null,
      commit: attributes.commit ?? null, run_id: attributes.run_id ?? null, mode: attributes.mode ?? null,
      selected_tests: Number.isInteger(attributes.selected_tests) ? attributes.selected_tests : null,
      total_tests: Number.isInteger(attributes.total_tests) ? attributes.total_tests : null,
      passed_behaviors: Array.isArray(attributes.passed_behaviors) ? strings(attributes.passed_behaviors) : null,
    };
  });

  // Usage.
  const usageRows = usage.map((record) => ({ ...usageRow(record, prices, base), recorded_in: recordedIn(commits.files, usageRecordPath("", record).split(sep).join("/")) }));
  if (!usage.length) gaps.usage.push(`${goalId} has no usage records`);
  const unpriced = usageRows.filter((row) => row.unknown.length);
  if (unpriced.length) {
    const why = [...new Set(unpriced.flatMap((row) => row.unknown))].sort().join(", ");
    gaps.usage.push(`${goalId}: ${unpriced.length} of ${usageRows.length} usage records have no dollars (${why})`);
  }

  return {
    goal_id: goalId,
    summary: goalRow,
    gaps,
    rows: {
      goals: [goalRow], behaviors: behaviorRows, outcomes: outcomeRows, "close-attempts": attemptRows, certification: certificationRows,
      findings: findingRows, decisions: decisionRows, evidence: evidenceRows, usage: usageRows,
    },
  };
}

/**
 * One usage record as a row: its time, its tokens by type, and its dollars
 * priced by the entry in force when it ended. A count with no price in force,
 * or two currencies, leaves dollars empty and is named under `unknown`; an
 * unknown is never added as zero.
 */
// governs: none
function usageRow(record, prices, base) {
  const unknown = [];
  const endedMs = readTimestamp(record.ended_at);
  const startedMs = readTimestamp(record.started_at);
  let amount = 0;
  const currencies = new Set();
  for (const type of TOKEN_TYPES) {
    const tokens = record.tokens?.[type];
    if (typeof tokens !== "number" || tokens === 0) continue;
    const entry = priceInForce(prices, { provider: record.provider, model: record.model, type, endedMs });
    if (!entry) { unknown.push(`${type} unpriced`); continue; }
    amount += (tokens * entry.per_million) / 1e6;
    currencies.add(entry.currency);
  }
  if (currencies.size > 1) unknown.push(`priced in ${[...currencies].sort().join(" and ")}`);
  const priced = !unknown.length;
  return {
    ...base(null), id: usageRecordName(record), text: `${record.provider} ${record.model}${record.node_id ? ` on ${record.node_id}` : ""}`,
    at: record.ended_at, actor: record.role ?? null,
    role: record.role ?? null, rung: rungText(record), provider: record.provider, model: record.model,
    elapsed_ms: startedMs !== null && endedMs !== null ? endedMs - startedMs : null,
    human_wait_ms: typeof record.time_ms?.awaiting_person === "number" ? record.time_ms.awaiting_person : null,
    reviewer_wait_ms: null,
    ...Object.fromEntries(TOKEN_TYPES.map((type) => [type, typeof record.tokens?.[type] === "number" ? record.tokens[type] : null])),
    dollars: priced && currencies.size ? amount : priced ? 0 : null, currency: priced && currencies.size ? [...currencies][0] : null,
    unknown,
  };
}

/* ------------------------------------------------------------ metrics */

/** UTC month start and the next month's start for `ms`. */
// governs: B-7a0a7689
const monthOf = (ms) => {
  const date = new Date(ms);
  return [Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1), Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)];
};

/**
 * The periods a report's metrics are counted over, each `[startMs, endMs)`:
 * calendar months in UTC cut to the window, a cut month labelled
 * `YYYY-MM (partial)`, then `all`. A period report's window is `--since` to
 * `--until` or the report time; a goal or release report takes the whole
 * months its goals' events span, and its `all` runs from their earliest
 * event to the report time.
 */
// governs: B-7a0a7689
export function metricPeriods({ window, nowMs, spanMs }) {
  const start = window ? window.sinceMs : spanMs ? monthOf(spanMs.min)[0] : nowMs;
  const end = window ? window.untilMs : spanMs ? monthOf(spanMs.max)[1] : nowMs;
  const periods = [];
  for (let [month, next] = monthOf(start); month < end; [month, next] = monthOf(next)) {
    const from = Math.max(month, start);
    const to = Math.min(next, end);
    if (from >= to) continue;
    const label = new Date(month).toISOString().slice(0, 7);
    periods.push({ label: from === month && to === next ? label : `${label} (partial)`, startMs: from, endMs: to });
  }
  periods.push({ label: "all", startMs: window ? window.sinceMs : spanMs?.min ?? nowMs, endMs: window ? window.untilMs : nowMs });
  return periods;
}

// governs: B-7a0a7689
const METRIC_LABELS = {
  first_try_close_rate: "Goals whose first close attempt was permitted",
  close_attempts_per_goal: "Close attempts per goal",
  refusals: "Close refusals",
  clean_certification_rate: "Goals certified with no FAIL round",
  fail_rounds_per_goal: "FAIL rounds per goal",
  fail_reasons_recorded: "FAIL rounds with every reason recorded",
  repeat_cause_rounds: "Rounds that repeated a cause",
  decisions_per_goal: "Decisions per goal",
  decisions: "Decisions by who settled them",
  person_decisions_per_goal: "Decisions settled by a person per goal",
  person_decisions: "Person decisions by whether an outcome was touched",
  human_wait_hours_median: "Median hours a person decision waited",
  hours_to_satisfied: "Hours from a goal's first event to satisfied",
  in_flight: "Goals in flight at the period end",
  close_behaviors_answered_median: "Median behaviors per close an agent answered",
  close_behaviors_controller_median: "Median behaviors per close the controller recorded itself",
};

/** The closed `route` values; any other is `not_recorded`. */
// governs: B-7a0a7689
const ROUTES = new Set(["person", "agent"]);

/** The closed `outcome_touched` values; any other is counted as not recorded. */
// governs: B-7a0a7689
const TOUCHED = ["true", "false", "unknown"];

/** The nearest-rank `p` percentile of `values`, or null when there are none. */
// governs: B-7a0a7689
const percentile = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(1, Math.ceil(p * sorted.length)) - 1];
};

/**
 * True for `reasons` in the form `certification.answered` records: an object
 * mapping each id to a list of entries, each an object. Anything else is a
 * round whose reasons are not recorded.
 */
// governs: B-7a0a7689
const reasonsRecorded = (reasons) => Boolean(reasons) && typeof reasons === "object" && !Array.isArray(reasons)
  && Object.values(reasons).every((entries) => Array.isArray(entries) && entries.every((entry) => entry && typeof entry === "object"));

/**
 * One goal as the metrics count it: its latest `goal.satisfied`, its first
 * and cancelled times, its non-dry-run close attempts oldest first, its
 * answered certification rounds, its counted FAIL rounds and its decision
 * nodes. An event or attempt with no readable time places nothing.
 */
// governs: B-7a0a7689
function metricGoal(goal, attempts, countedFails) {
  const dated = goal.events.map((event) => ({ event, ms: readTimestamp(event.timestamp) })).filter((entry) => entry.ms !== null);
  const satisfied = dated.filter((entry) => entry.event.type === "goal.satisfied").at(-1) || null;
  const cancelled = dated.find((entry) => entry.event.type === "goal.cancelled") || null;
  const answered = dated.filter((entry) => entry.event.type === "certification.answered");
  return {
    id: goal.goal_id,
    dated,
    satisfied,
    firstMs: dated.length ? Math.min(...dated.map((entry) => entry.ms)) : null,
    firstSatisfiedMs: dated.find((entry) => entry.event.type === "goal.satisfied")?.ms ?? null,
    cancelledMs: cancelled?.ms ?? null,
    attempts: attempts.filter((record) => record.goal_id === goal.goal_id && record.dry_run === false)
      .map((record) => ({ record, ms: readTimestamp(record.at) })).filter((entry) => entry.ms !== null).sort((a, b) => a.ms - b.ms),
    answered,
    fails: answered.filter((entry) => entry.event.payload?.verdict === "FAIL"),
    counted: countedFails(goal.events, goal.nodes),
    decisions: goal.nodes.filter((node) => node.type === "decision"),
  };
}

/**
 * The metrics rows for a report: per period, how often goals close on the
 * first try, how often certification fails and why, and how many decisions
 * reached a person, over every goal directory in the workspace.
 *
 * Per-goal ratios count the cohort of goals whose latest `goal.satisfied`
 * falls in the period, with each cohort goal's records whatever their dates;
 * event counts are dated by their own event; `in_flight` counts goals with
 * an event before the period end and neither `goal.satisfied` nor
 * `goal.cancelled` before it. A zero denominator is `n/a`. Each row's
 * `recorded_in` is `aggregate:` and the newest commit by commit time among
 * the first commits adding the records it counted, `uncommitted` when any of
 * them is in none, and `none` when it counted none.
 *
 * `countedFails(events, nodes)` gives a goal's FAIL rounds still counted
 * after the contest rule. Returns `{ rows, coverage }`.
 */
// governs: B-7a0a7689, B-5888e86e
export function reportMetrics({ goals, unreadable = [], closeAttempts, closeAttemptsUnreadable = [], commits, window = null, now, head, selected, subjectGoal = null, countedFails }) {
  const nowMs = readTimestamp(now);
  const all = goals.map((goal) => metricGoal(goal, closeAttempts, countedFails));
  const selectedSet = new Set(selected);
  const spanTimes = all.filter((goal) => selectedSet.has(goal.id)).flatMap((goal) => goal.dated.map((entry) => entry.ms));
  const spanMs = spanTimes.length ? { min: Math.min(...spanTimes), max: Math.max(...spanTimes) } : null;
  const periods = metricPeriods({ window, nowMs, spanMs });

  const eventSource = (goalId, event) => ({ commit: commits.events.get(`${goalId}\0${event.id}`) ?? null });
  const attemptSource = (record) => ({ commit: commits.files.get(`.gdd/close-attempts/${record.attempt_id}.json`) ?? null });
  const nodeSources = (goal, node) => goal.dated.filter((entry) => entry.event.payload?.node_id === node.id).map((entry) => eventSource(goal.id, entry.event));
  const provenance = (sources) => {
    if (!sources.length) return "aggregate:none";
    let newest = null;
    for (const { commit } of sources) {
      if (!commit) return "aggregate:uncommitted";
      if (!newest || (commits.times.get(commit) ?? 0) >= (commits.times.get(newest) ?? 0)) newest = commit;
    }
    return `aggregate:${newest}`;
  };

  const rows = [];
  const add = (metric, dimension, period, { value, numerator = null, denominator = null, notRecorded = 0, sources }) => rows.push({
    goal_id: subjectGoal?.id ?? null, goal_title: subjectGoal?.title ?? null, id: `${metric}:${dimension}:${period.label}`,
    text: `${METRIC_LABELS[metric]}${dimension ? ` (${dimension})` : ""}, ${period.label}`, at: new Date(period.endMs).toISOString(), actor: "controller",
    recorded_in: provenance(sources), head_commit: head ?? null,
    metric, dimension, period: period.label, value: value ?? "n/a", numerator, denominator, not_recorded: notRecorded,
  });
  const ratio = (metric, dimension, period, numerator, denominator, sources, notRecorded = 0) =>
    add(metric, dimension, period, { value: denominator ? numerator / denominator : null, numerator, denominator, notRecorded, sources });
  const hours = (ms) => ms / 3_600_000;

  for (const period of periods) {
    const inPeriod = (ms) => ms !== null && ms >= period.startMs && ms < period.endMs;
    const cohort = all.filter((goal) => goal.satisfied && inPeriod(goal.satisfied.ms));
    const satisfiedSources = (list) => list.map((goal) => eventSource(goal.id, goal.satisfied.event));

    const attempted = cohort.filter((goal) => goal.attempts.length);
    const attemptSources = attempted.flatMap((goal) => goal.attempts.map((entry) => attemptSource(entry.record)));
    ratio("first_try_close_rate", "", period, attempted.filter((goal) => goal.attempts[0].record.outcome === "permitted").length, attempted.length,
      [...satisfiedSources(attempted), ...attemptSources]);
    ratio("close_attempts_per_goal", "", period, attempted.reduce((sum, goal) => sum + goal.attempts.length, 0), attempted.length,
      [...satisfiedSources(attempted), ...attemptSources]);
    const refusals = new Map();
    for (const entry of all.flatMap((goal) => goal.attempts).filter((entry) => entry.record.outcome === "refused" && inPeriod(entry.ms))) {
      const code = typeof entry.record.code === "string" && entry.record.code ? entry.record.code : "none";
      if (!refusals.has(code)) refusals.set(code, []);
      refusals.get(code).push(entry.record);
    }
    for (const [code, records] of [...refusals].sort(([a], [b]) => a.localeCompare(b))) {
      add("refusals", code, period, { value: records.length, sources: records.map(attemptSource) });
    }

    const certified = cohort.filter((goal) => goal.answered.length);
    const roundSources = (list, pick) => list.flatMap((goal) => goal[pick].map((entry) => eventSource(goal.id, entry.event)));
    ratio("clean_certification_rate", "", period, certified.filter((goal) => !goal.fails.length).length, certified.length,
      [...satisfiedSources(certified), ...roundSources(certified, "answered")]);
    const cohortSources = [...satisfiedSources(cohort), ...roundSources(cohort, "fails")];
    ratio("fail_rounds_per_goal", "raw", period, cohort.reduce((sum, goal) => sum + goal.fails.length, 0), cohort.length, cohortSources);
    ratio("fail_rounds_per_goal", "counted", period, cohort.reduce((sum, goal) => sum + goal.counted, 0), cohort.length, cohortSources);
    const datedFails = all.flatMap((goal) => goal.fails.filter((entry) => inPeriod(entry.ms)).map((entry) => ({ goal, entry })));
    const withReasons = datedFails.filter(({ entry }) => reasonsRecorded(entry.event.payload?.reasons));
    const complete = withReasons.filter(({ entry }) => Object.values(entry.event.payload.reasons).flat().every((reason) => reason.missing !== true));
    ratio("fail_reasons_recorded", "", period, complete.length, withReasons.length,
      datedFails.map(({ goal, entry }) => eventSource(goal.id, entry.event)), datedFails.length - withReasons.length);
    const repeats = all.flatMap((goal) => goal.answered.filter((entry) => inPeriod(entry.ms) && Array.isArray(entry.event.payload?.repeat_cause)
      && entry.event.payload.repeat_cause.length).map((entry) => eventSource(goal.id, entry.event)));
    add("repeat_cause_rounds", "", period, { value: repeats.length, sources: repeats });

    const decisions = cohort.flatMap((goal) => goal.decisions.map((node) => ({ goal, node, route: ROUTES.has(node.attributes?.route) ? node.attributes.route : "not_recorded" })));
    const decisionSources = (list) => list.flatMap(({ goal, node }) => nodeSources(goal, node));
    ratio("decisions_per_goal", "", period, decisions.length, cohort.length, [...satisfiedSources(cohort), ...decisionSources(decisions)]);
    for (const route of ["person", "agent", "not_recorded"]) {
      const matching = decisions.filter((decision) => decision.route === route);
      add("decisions", route, period, { value: matching.length, sources: decisionSources(matching) });
    }
    const known = cohort.filter((goal) => decisions.every((decision) => decision.goal !== goal || decision.route !== "not_recorded"));
    const person = decisions.filter((decision) => decision.route === "person");
    const knownPerson = person.filter((decision) => known.includes(decision.goal));
    ratio("person_decisions_per_goal", "", period, knownPerson.length, known.length,
      [...satisfiedSources(known), ...decisionSources(knownPerson)], cohort.length - known.length);
    const untouched = person.filter((decision) => !TOUCHED.includes(decision.node.attributes?.outcome_touched)).length;
    for (const touched of TOUCHED) {
      const matching = person.filter((decision) => decision.node.attributes?.outcome_touched === touched);
      add("person_decisions", touched, period, { value: matching.length, notRecorded: untouched, sources: decisionSources(matching) });
    }
    const waits = person.map((decision) => ({ decision, created: readTimestamp(decision.node.created_at), answered: readTimestamp(decision.node.attributes?.answered_at) }))
      .filter((wait) => wait.created !== null && wait.answered !== null && wait.answered >= wait.created);
    const median = percentile(waits.map((wait) => wait.answered - wait.created), 0.5);
    add("human_wait_hours_median", "", period, { value: median === null ? null : hours(median), notRecorded: person.length - waits.length,
      sources: decisionSources(waits.map((wait) => wait.decision)) });
    const timed = cohort.filter((goal) => goal.firstMs !== null);
    const durations = timed.map((goal) => goal.satisfied.ms - goal.firstMs);
    for (const [dimension, p] of [["median", 0.5], ["p90", 0.9]]) {
      const value = percentile(durations, p);
      add("hours_to_satisfied", dimension, period, { value: value === null ? null : hours(value), sources: satisfiedSources(timed) });
    }

    // Counts only the forms collectGoal recognises; an entry of any other form is not an answer.
    const controllerCounts = cohort.map((goal) => strings(goal.satisfied.event.payload?.controller_unaffected).length);
    // An agent answers a behavior with a per-behavior waiver or with an outcome waiver naming it.
    const answeredCounts = cohort.map((goal) => {
      const payload = goal.satisfied.event.payload;
      const ids = new Set();
      for (const entry of Array.isArray(payload?.unaffected) ? payload.unaffected : []) {
        if (typeof entry === "string") ids.add(entry);
        else if (typeof entry?.behavior_id === "string") ids.add(entry.behavior_id);
      }
      for (const entry of Array.isArray(payload?.unaffected_outcomes) ? payload.unaffected_outcomes : []) {
        for (const id of Array.isArray(entry?.behavior_ids) ? entry.behavior_ids : []) if (typeof id === "string") ids.add(id);
      }
      return ids.size;
    });
    add("close_behaviors_answered_median", "", period, { value: percentile(answeredCounts, 0.5), sources: satisfiedSources(cohort) });
    add("close_behaviors_controller_median", "", period, { value: percentile(controllerCounts, 0.5), sources: satisfiedSources(cohort) });

    const before = (ms) => ms !== null && ms < period.endMs;
    const flying = all.filter((goal) => before(goal.firstMs) && !before(goal.firstSatisfiedMs) && !before(goal.cancelledMs));
    add("in_flight", "", period, { value: flying.length,
      sources: flying.map((goal) => eventSource(goal.id, goal.dated.filter((entry) => entry.ms < period.endMs).at(-1).event)) });
  }

  const eventErrors = goals.filter((goal) => goal.eventErrors?.length).map((goal) => `.gdd/goals/${goal.goal_id}/events.jsonl: ${goal.eventErrors.length} line${goal.eventErrors.length === 1 ? "" : "s"} not parsed`);
  const gaps = [
    ...(commits.error ? [`recorded_in is aggregate:uncommitted throughout because git history could not be read: ${commits.error}`] : []),
    ...unreadable.map((entry) => `${entry.path}: ${entry.reason}`), ...eventErrors,
    ...closeAttemptsUnreadable.map((entry) => `${entry.path ?? entry.source}: ${entry.reason}`),
  ];
  const notRecorded = rows.filter((row) => row.not_recorded > 0).map((row) => row.id);
  const coverage = {
    section: "metrics",
    state: gaps.length || notRecorded.length ? "partial" : "complete",
    reason: [
      `every goal directory in the workspace (${goals.length}) and every close-attempt record; per-goal ratios count goals whose latest goal.satisfied falls in the period, event counts are dated by their own event, and in_flight leaves out cancelled goals`,
      "a decision with no recognised route counts as not_recorded; recorded_in is aggregate: and the newest commit adding a counted record, uncommitted when any is in none, none when nothing was counted",
      ...(notRecorded.length ? [`not_recorded is above zero on ${notRecorded.join(", ")}`] : []),
      ...gaps,
    ].join("; "),
  };
  return { rows, coverage };
}

/* ---------------------------------------------------------- rendering */

/** Each section's coverage: complete, partial or not recorded, and why. */
// governs: B-9e9fd8e0, B-a7d64cb9, B-5fe7781b
export function reportCoverage(collected, { closeAttemptsUnreadable = [], usageUnreadable = [], catalogUnreadable = {}, window = null } = {}) {
  const gaps = (section) => collected.flatMap((goal) => goal.gaps[section]);
  const rows = (section) => collected.flatMap((goal) => goal.rows[section]);
  const named = (list) => list.map((entry) => `${entry.path ?? entry.source}: ${entry.reason}`);
  const line = (section, state, reasons) => ({ section, state, reason: reasons.join("; ") });
  const coverage = [];

  const goalGaps = [...gaps("goals"), ...named(catalogUnreadable.releases || [])];
  const landings = (kind) => rows("goals").filter((row) => row.landing === kind).length;
  const unknownLanding = landings("unknown");
  const landing = `landing recorded from goal.landed for ${landings("recorded")}, derived_merged for ${landings("derived_merged")}, ` +
    `derived_merged_via_main for ${landings("derived_merged_via_main")}, ` +
    `derived_not_merged for ${landings("derived_not_merged")}, unknown for ${unknownLanding} of ${rows("goals").length}; ` +
    "derived means the commit recording the latest goal.satisfied is or is not an ancestor of the integration branch, else main, in this clone at report time; " +
    "derived_merged_via_main means the named integration branch is absent from this clone and the commit is an ancestor of main";
  const milestones = window?.allEvents
    ? ["milestone_at_until is the latest milestone event at or before the window's end and status is current; states between milestones (blocked, awaiting a person) are not reconstructed"]
    : [];
  coverage.push(line("goals", goalGaps.length || unknownLanding || milestones.length ? "partial" : "complete", [landing, ...milestones, ...goalGaps]));

  const behaviorGaps = [...new Set([...gaps("behaviors"), ...named(catalogUnreadable.behaviors || [])])];
  coverage.push(line("behaviors", behaviorGaps.length ? "partial" : "complete", [
    "dispositions from goal.satisfied, the goal's promises and the behavior catalog; retirements outside any goal's retires are not attributed",
    "a waiver is flagged edited only when the goal's diff from base_commit to its closing commit changed a declaration anchoring it; prose reasons are not judged",
    ...behaviorGaps,
  ]));

  const outcomeGaps = [...gaps("outcomes"), ...named(catalogUnreadable.outcomes || [])];
  coverage.push(line("outcomes", outcomeGaps.length ? "partial" : "complete", ["from goal.json outcomes and the outcome catalog", ...outcomeGaps]));

  const missing = gaps("close-attempts");
  const attemptNotes = ["attempts made by close-check in CI are never committed, and hook attempts appear only once committed"];
  const missingText = collected.length === 1 ? "no close-attempt record names this goal" : `no close-attempt record names ${missing.join(", ")}`;
  const attemptReasons = [...(missing.length ? [`${missingText}: it closed before close-attempt records existed or has not attempted a close`] : []),
    ...attemptNotes, ...named(closeAttemptsUnreadable)];
  coverage.push(line("close-attempts", missing.length === collected.length && collected.length ? "not recorded" : missing.length || closeAttemptsUnreadable.length ? "partial" : "complete", attemptReasons));

  coverage.push(rows("certification").length
    ? line("certification", "partial", ["certification events only; raw reviewer output in .gdd/runs and .gdd/reviews is local and not read"])
    : line("certification", "complete", ["no certification events"]));
  coverage.push(line("findings", "complete", ["finding events and graph nodes"]));
  coverage.push(line("decisions", "complete", ["decision events and graph nodes; human is an answer with answered_by, agent a decision.resolved"]));
  const runs = rows("evidence").some((row) => row.kind === "test_run");
  coverage.push(line("evidence", runs ? "partial" : "complete", [runs
    ? "graph.json evidence only; test-run files under .gdd/test-runs are local and may be pruned, so they are not read"
    : "graph.json evidence"]));

  const usageGaps = [...gaps("usage"), ...named(usageUnreadable)];
  const noUsage = collected.length > 0 && rows("usage").length === 0;
  coverage.push(line("usage", noUsage ? "not recorded" : usageGaps.length ? "partial" : "complete", [
    ...usageGaps, "reviewer wait is not recorded per usage record; oversight timing is not read because it replays the sessions log",
  ]));
  for (const entry of coverage) {
    const undated = collected.reduce((sum, goal) => sum + (goal.left_out?.[entry.section] ?? 0), 0);
    if (!undated) continue;
    if (entry.state === "complete") entry.state = "partial";
    entry.reason += `; ${undated} row${undated === 1 ? "" : "s"} with no recorded time left out of the window`;
  }
  return coverage;
}

/** Markdown table cell text: pipes escaped, line ends folded. */
// governs: none
const md = (value) => {
  if (value === null || value === undefined || value === "") return "";
  const text = Array.isArray(value) ? value.map(listItem).join("; ") : String(value);
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
};

/** `text (id)`, or the id alone when there is no text. */
// governs: none
const named = (text, id) => (text ? `${md(text)} (${md(id)})` : md(id));

// governs: none
function table(headers, rows) {
  if (!rows.length) return "_None._\n";
  return [`| ${headers.join(" | ")} |`, `| ${headers.map(() => "---").join(" | ")} |`, ...rows.map((row) => `| ${row.join(" | ")} |`)].join("\n") + "\n";
}

// governs: none
const TITLES = { goals: "Goals", behaviors: "Behaviors", outcomes: "Outcomes", "close-attempts": "Close attempts", certification: "Certification",
  findings: "Findings", decisions: "Decisions", evidence: "Evidence", usage: "Usage" };

/** A number of milliseconds, a token count or an amount, or `unknown`. */
// governs: none
const known = (value, render = String) => (value === null || value === undefined ? "unknown" : render(value));

/**
 * The report as Markdown: title, subject line, one section per CSV subject
 * with its coverage line, cost per goal and in total, the close,
 * certification and decision metrics with their coverage line, and the
 * sources. `costRows` are `costRow` rows in the goals' order; `metrics` is
 * `reportMetrics`.
 */
// governs: B-9e9fd8e0, B-7a0a7689
export function renderReport({ title, subject, window = null, now, head, collected, coverage, costRows, metrics = null }) {
  const rows = (section) => collected.flatMap((goal) => goal.rows[section]);
  const goalName = new Map(collected.map((goal) => [goal.goal_id, goal.summary.text]));
  const goalRef = (id) => named(goalName.get(id), id);
  const parts = [`# ${md(title)}\n`, `Subject: ${subject.kind} ${md(subject.id)}${window ? ` · Window: ${window.since} to ${window.until} (until exclusive)` : ""}\n`,
    `Generated ${now} at repository HEAD ${head ?? "unknown"}\n`];
  if (!collected.length) parts.push("No goals matched this subject.\n");
  const body = {
    goals: () => table(["Goal", "Status", "Satisfied", "Accepted by", "Landed", "Outcomes"], rows("goals").map((row) => [
      named(row.text, row.id), md(row.status), md(row.satisfied_at), md(row.accepted_by), md(row.landing === "recorded" ? row.landed_at : row.landing),
      md(row.outcome_ids.length ? row.outcome_ids : row.technical ? `technical: ${row.technical}` : "")])),
    behaviors: () => table(["Behavior", "Goal", "Disposition", "Grading", "Evidence", "Waiver reason", "Waiver flag"], rows("behaviors").map((row) => [
      named(row.text, row.id), goalRef(row.goal_id), md(row.disposition), md(row.grading), md(row.evidence_ids), md(row.waiver_reason),
      row.waiver_flag === "edited" ? `**edited at ${md(row.waiver_flag_at)}**` : ""])),
    outcomes: () => table(["Outcome", "Goal", "Relation", "Status"], rows("outcomes").map((row) => [
      named(row.text, row.id), goalRef(row.goal_id), md(row.relation), md(row.outcome_status)])),
    "close-attempts": () => table(["Attempt", "Goal", "At", "Outcome", "Code", "Undisposed", "Tests selected / total"], rows("close-attempts").map((row) => [
      md(row.attempt_id), goalRef(row.goal_id), md(row.at), md(`${row.outcome}${row.dry_run ? " (dry run)" : ""}`), md(row.code), md(row.undisposed),
      row.selected_tests === null && row.total_tests === null ? "" : `${known(row.selected_tests)} / ${known(row.total_tests)}`])),
    certification: () => table(["Goal", "At", "Event", "Round", "Verdict", "Rung"], rows("certification").map((row) => [
      goalRef(row.goal_id), md(row.at), md(row.event), md(row.round), md(row.verdict), md(row.rung)])),
    findings: () => table(["Finding", "Goal", "Classification", "Blocking", "Resolution", "How"], rows("findings").map((row) => [
      named(row.text, row.id), goalRef(row.goal_id), md(row.classification), md(row.blocking), md(row.resolution), md(row.resolution_text ?? row.carried_to ?? row.decision_id)])),
    decisions: () => table(["Decision", "Goal", "Choice", "Authority", "Answered by"], rows("decisions").map((row) => [
      named(row.question, row.id), goalRef(row.goal_id), md(row.choice), md(row.authority ?? "unanswered"), md(row.answered_by)])),
    evidence: () => table(["Evidence", "Goal", "Subject", "Kind", "Verdict", "Rejected"], rows("evidence").map((row) => [
      named(row.text, row.id), goalRef(row.goal_id), md(row.subject_id), md(row.kind), md(row.verdict), md(row.rejected)])),
    usage: () => table(["Goal", "Role", "Rung", "Elapsed ms", "Dollars"], rows("usage").map((row) => [
      goalRef(row.goal_id), md(row.role), md(row.rung), known(row.elapsed_ms), row.dollars === null ? "unknown" : `${row.dollars.toFixed(2)} ${row.currency ?? ""}`.trim()])),
  };
  for (const section of REPORT_SECTIONS) {
    const lineFor = coverage.find((entry) => entry.section === section);
    parts.push(`## ${TITLES[section]}\n`, body[section](), `Coverage: ${lineFor.state} — ${lineFor.reason}\n`);
  }
  parts.push("## Metrics\n", "### Cost\n", metricsTable(costRows, goalRef));
  if (metrics) {
    const value = (row) => (row.denominator === null ? md(row.value) : `${md(row.value)} (${row.numerator}/${row.denominator})`);
    parts.push("### Closes, certification and decisions\n", table(["Metric", "Dimension", "Period", "Value", "Not recorded"], metrics.rows.map((row) => [
      md(row.metric), md(row.dimension), md(row.period), value(row), row.not_recorded ? String(row.not_recorded) : ""])),
    `Coverage: ${metrics.coverage.state} — ${metrics.coverage.reason}\n`);
  }
  parts.push("## Sources\n", [
    "- Read: each goal's goal.json, graph.json, events.jsonl and registry.json; .gdd/behaviors; .gdd/outcomes; .gdd/releases; .gdd/close-attempts through the close-attempts reader; .gdd/usage priced by .gdd/prices.",
    "- Not read: .gdd/sessions/events.jsonl, .gdd/test-runs, .gdd/runs, .gdd/reviews and certification receipts, which are local or too large to read.",
    "- recorded_in: the first commit in this clone's git history adding the row's event line to the goal's events.jsonl, or adding its close-attempt or usage file; `uncommitted` when no commit holds it.",
    ...(metrics ? ["- metrics recorded_in: `aggregate:` and the newest of those commits among the records a metric counted over every goal directory; `aggregate:uncommitted` when any is in none, `aggregate:none` when it counted none."] : []),
  ].join("\n") + "\n");
  return parts.join("\n");
}

/** Per-goal metrics from `costRow`, then the totals from `costTotals`; an unknown prints `unknown`. */
// governs: none
function metricsTable(costRows, goalRef) {
  const tokens = (byType) => (byType ? Object.values(byType).reduce((sum, value) => sum + value, 0) : null);
  const dollars = (value) => (value && Object.keys(value.amounts).length
    ? Object.entries(value.amounts).map(([currency, amount]) => `${amount.toFixed(2)} ${currency}`).join(", ") + (value.unpriced_lines ? ` (${value.unpriced_lines} unpriced)` : "")
    : "unknown");
  const goalLines = costRows.map((row) => [goalRef(row.goal_id), known(row.elapsed_to_last_satisfied_ms), known(row.human_wait_ms), known(row.reviewer_wait_ms),
    known(tokens(row.tokens)), dollars(row.dollars)]);
  const totals = costTotals(costRows);
  const column = (value) => `${value.total}${value.unknown ? ` (${value.unknown} unknown)` : ""}`;
  const tokenTotal = Object.values(totals.tokens.by_type).reduce((sum, value) => sum + value.total, 0);
  const totalLine = [`Total (${totals.goals} goal${totals.goals === 1 ? "" : "s"})`, column(totals.elapsed_to_last_satisfied_ms), column(totals.human_wait_ms),
    column(totals.reviewer_wait_ms), `${tokenTotal}${totals.tokens.unknown ? ` (${totals.tokens.unknown} unknown)` : ""}`,
    Object.keys(totals.dollars.amounts).length ? `${dollars(totals.dollars)}${totals.dollars.unknown ? ` (${totals.dollars.unknown} unknown)` : ""}` : "unknown"];
  return table(["Goal", "Elapsed to last satisfied ms", "Human wait ms", "Reviewer wait ms", "Tokens", "Dollars"], [...goalLines, totalLine]);
}

/** Every CSV's text, by section, from the collected goals. */
// governs: B-f02539cf
export function reportCsvs(collected) {
  return Object.fromEntries(REPORT_SECTIONS.map((section) => [section, csvText(REPORT_COLUMNS[section], collected.flatMap((goal) => goal.rows[section]))]));
}

/** Rows per section over the collected goals. */
// governs: B-634468c7
export const sectionRows = (collected, section) => collected.reduce((sum, goal) => sum + goal.rows[section].length, 0);
