// Process designer: Rodney Willis
// Outcome and area records: storage, readers, and the behavior-link helpers
// every outcome-aware command and listing shares.
//
// An outcome states what the product does for its users; an area is the
// person-confirmed functional grouping it is filed under. Both are catalog
// records like behaviors: one working-tree file each, written atomically,
// committed with the code, and never deleted. Git is their history; the
// record's own `history` and `approvals` arrays say who did what.
import { readFileSync, rmSync } from "node:fs";
import { existsSync, fail, hashId, paths, readJson, readText, readdirSync, refuseConflictedState, relative, slug, writeTextAtomic } from "./core.mjs";
import { validateAgainst } from "./schema.mjs";

// governs: none
export const OUTCOME_ID_PATTERN = /^O-[0-9a-f]{8}$/;
// governs: none
export const AREA_ID_PATTERN = /^AREA-[a-z0-9][a-z0-9-]*$/;
/** Plumbing and reclassification reasons, like file-grain reasons, need at least this many characters. */
// governs: B-5e88eb74
export const LINK_REASON_MINIMUM = 20;

/**
 * An outcome id is derived from the thing itself, exactly as a behavior id
 * is: SHA-256 over the trimmed statement as first given, the instant the
 * controller stamped, and the actor, first eight hex digits. Two branches
 * proposing different statements mint different ids and never renumber at
 * merge; the same three inputs mint the same id, which `outcome propose`
 * refuses as a duplicate and `outcome seed` relies on to mint the same ids
 * from the same seed file on every branch.
 */
// governs: B-47de81c7
export function outcomeIdFor(statement, createdAt, actor) {
  return hashId("O", String(statement).trim(), createdAt, actor);
}

/**
 * An area id is `AREA-<slug>`, derived once from `--slug` or the name the
 * way goal slugs are: lowercase ASCII, runs of anything else to one `-`,
 * trimmed, at most 40 characters. Areas are few and read by people, so a
 * readable id beats a hash; the id never changes on rename.
 */
// governs: B-ac250e12
export function areaIdFor(text) {
  return `AREA-${slug(text, 40)}`;
}

// governs: none
function listIds(root, pattern) {
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((name) => name.endsWith(".json") && pattern.test(name.slice(0, -5)))
    .map((name) => name.slice(0, -5))
    .sort();
}

// governs: none
export const listOutcomeIds = (workspace) => listIds(paths.outcomesRoot(workspace), OUTCOME_ID_PATTERN);
// governs: none
export const listAreaIds = (workspace) => listIds(paths.areasRoot(workspace), AREA_ID_PATTERN);
// governs: none
export const readOutcome = (workspace, outcomeId) => readJson(paths.outcome(workspace, outcomeId));
// governs: none
export const readArea = (workspace, areaId) => readJson(paths.area(workspace, areaId));

/**
 * Every record that parses, and each one that did not with its path and the
 * parse error. Readers (`outcomes`, `areas`, `behaviors`) report the skipped
 * files and carry on; a command that decides something calls
 * `decidingRecords` instead, which refuses on the first unreadable file.
 */
// governs: B-67b1770b
function readable(workspace, ids, pathOf, key) {
  const records = [];
  const unreadable = [];
  for (const id of ids) {
    const path = pathOf(workspace, id);
    try {
      records.push(JSON.parse(readText(path)));
    } catch (error) {
      unreadable.push({ [key]: id, path: relative(workspace, path), error: error.message });
    }
  }
  return { records, unreadable };
}

// governs: B-67b1770b
export const readableOutcomes = (workspace) => readable(workspace, listOutcomeIds(workspace), paths.outcome, "outcome_id");
// governs: B-67b1770b
export const readableAreas = (workspace) => readable(workspace, listAreaIds(workspace), paths.area, "area_id");

/**
 * The whole outcome catalog for a command that decides: an unreadable file
 * refuses `outcome_state_unreadable` naming it, because a decision made over
 * a catalog quietly short of a record could link, retire or seed wrongly.
 */
// governs: B-67b1770b
export function decidingOutcomes(workspace) {
  const { records, unreadable } = readableOutcomes(workspace);
  const areas = readableAreas(workspace);
  const broken = [...unreadable, ...areas.unreadable];
  if (broken.length) {
    fail("outcome_state_unreadable", `cannot read ${broken[0].path}: ${broken[0].error}`, { unreadable: broken });
  }
  return { outcomes: records, areas: areas.records };
}

/**
 * A repository is outcome-enabled once `.gdd/outcomes/` holds at least one
 * confirmed outcome. Before that, link flags are accepted but not required,
 * so an adopter that upgrades the bundle is refused nothing until it seeds.
 * `strict` refuses on an unreadable record (a deciding write); otherwise the
 * readable records alone decide.
 */
// governs: B-5e88eb74
export function outcomeEnabled(workspace, { strict = false } = {}) {
  const records = strict ? decidingOutcomes(workspace).outcomes : readableOutcomes(workspace).records;
  return records.some((record) => record.status === "confirmed");
}

/**
 * A record's JSON with the named keys on one line each. Git merges these
 * files line by line; an id list expanded over several lines lets two
 * branches each narrowing it merge silently into a value neither wrote. On
 * one line the two edits conflict and a person decides, as for a behavior's
 * `applies_to`.
 */
// governs: B-41c35603
export function recordText(record, oneLineKeys, kind = "record") {
  const keys = Object.keys(record).filter((key) => record[key] !== undefined);
  const fields = keys.map((key, index) => {
    const comma = index < keys.length - 1 ? "," : "";
    const value = oneLineKeys.includes(key)
      ? JSON.stringify(record[key])
      : JSON.stringify(record[key], null, 2).replaceAll("\n", "\n  ");
    return `  ${JSON.stringify(key)}: ${value}${comma}`;
  });
  const body = `{\n${fields.join("\n")}\n}\n`;
  try {
    JSON.parse(body);
  } catch (error) {
    fail("unreadable_state", `${kind} ${record.id} would not serialize as JSON: ${error.message}`, { [`${kind}_id`]: record.id });
  }
  return body;
}

// governs: none
export const outcomeText = (outcome) => recordText(outcome, ["source", "amended_by"], "outcome");
// governs: none
export const areaText = (area) => recordText(area, [], "area");
/**
 * `group` (deprecated, preserved as found), `applies_to` and `supports` on one
 * line each: see `recordText`.
 */
// governs: B-41c35603
export const behaviorText = (behavior) => recordText(behavior, ["group", "applies_to", "supports"], "behavior");

/**
 * Several catalog files written together or not at all. Each file's previous
 * bytes (or its absence) are read first; if any write fails, every file
 * already written is put back, and the refusal names what could not be
 * restored rather than claiming a clean rollback it cannot guarantee.
 */
// governs: B-67b1770b
export function writeCatalogFiles(workspace, entries) {
  const previous = entries.map(({ path }) => (existsSync(path) ? readFileSync(path) : null));
  const written = [];
  for (let index = 0; index < entries.length; index += 1) {
    try {
      writeTextAtomic(entries[index].path, entries[index].text);
      written.push(index);
    } catch (error) {
      const restoreFailed = [];
      for (const done of [...written].reverse()) {
        try {
          if (previous[done] === null) rmSync(entries[done].path, { force: true });
          else writeTextAtomic(entries[done].path, previous[done].toString("utf8"));
        } catch (restoreError) {
          restoreFailed.push({ path: relative(workspace, entries[done].path), error: restoreError.message });
        }
      }
      fail("catalog_write_incomplete", `${relative(workspace, entries[index].path)} could not be written (${error.message})${restoreFailed.length ? "; some files could not be restored" : "; every file already written was restored"}`, {
        files: entries.map(({ path }) => relative(workspace, path)),
        ...(restoreFailed.length ? { restore_failed: restoreFailed } : {}),
      });
    }
  }
}

/**
 * How a behavior is linked: `supports` (the outcomes it supports), `plumbing`
 * (the one outcome it protects), or unlinked. The schema forbids both.
 */
// governs: B-5e88eb74
export function behaviorLink(record) {
  if (Array.isArray(record.supports) && record.supports.length) return { kind: "supports", ids: [...record.supports] };
  if (record.plumbing && record.plumbing.protects) return { kind: "plumbing", ids: [record.plumbing.protects] };
  return { kind: null, ids: [] };
}

/** Active behaviors that support or protect an outcome, by id. */
// governs: B-d27634fd
export function outcomeSupport(behaviorRecords, outcomeId) {
  const supporting = [];
  const plumbing = [];
  for (const record of behaviorRecords) {
    if (record.status !== "active") continue;
    if ((record.supports || []).includes(outcomeId)) supporting.push(record.id);
    else if (record.plumbing && record.plumbing.protects === outcomeId) plumbing.push(record.id);
  }
  return { supporting: supporting.sort(), plumbing: plumbing.sort() };
}

/**
 * A behavior's links with one outcome replaced by another, for `outcome
 * retire --reassign-to`: a `supports` entry is rewritten in place (and
 * de-duplicated), a plumbing mark's `protects` moves. Returns null when the
 * behavior never named the outcome.
 */
// governs: B-d27634fd
export function relinkBehavior(record, fromId, toId) {
  if ((record.supports || []).includes(fromId)) {
    return { ...record, supports: [...new Set(record.supports.map((id) => (id === fromId ? toId : id)))] };
  }
  if (record.plumbing && record.plumbing.protects === fromId) {
    return { ...record, plumbing: { ...record.plumbing, protects: toId } };
  }
  return null;
}

/**
 * An outcome's status as a person reading a goal's report needs it: a
 * proposal confirmed with a person's rewording (`outcome confirm --statement`)
 * reads `restated`, a proposal a person rejected (`outcome reject`) reads
 * `rejected`; otherwise the record's own status.
 */
// governs: B-da91c53b
export function reportedStatus(outcome) {
  const history = outcome.history || [];
  if (outcome.status === "confirmed" && history.some((entry) => entry.action === "confirm" && entry.from !== undefined)) return "restated";
  if (outcome.status === "retired" && history.some((entry) => entry.action === "reject")) return "rejected";
  return outcome.status;
}

/**
 * The outcomes a person reviews for one goal: every outcome the goal names in
 * `outcomes`, and every outcome proposed from it (`proposed_by.goal_id`),
 * proposed ones first. Each row carries the statement, the area and its name,
 * the reported status, whether the goal `changed` the outcome (an `outcome
 * amend --goal` naming it reworded the statement) or `delivered` it, every
 * active behavior supporting or protecting it (`supporting`), and those the
 * goal itself established, amended or preserved (`goal_behaviors`, each with
 * `how`). A technical goal answers `{ technical }` instead. `awaiting_review`
 * lists the outcomes still `proposed`, which `goal accept` refuses over.
 * `loadBehaviors` returns the behavior records, read only when there is an
 * outcome to report. Unreadable outcome files are skipped and named, as every reader does; a
 * goal from before outcomes existed answers null.
 */
// governs: B-da91c53b, B-3723384b
export function goalOutcomeReport(workspace, goal, loadBehaviors) {
  if (goal.technical) return { technical: goal.technical.reason, outcomes: [], awaiting_review: [] };
  const named = goal.outcomes || [];
  const { records, unreadable } = readableOutcomes(workspace);
  const proposedHere = records.filter((record) => record.proposed_by?.goal_id === goal.id).map((record) => record.id);
  const ids = [...new Set([...named, ...proposedHere])];
  if (!ids.length && !unreadable.length) return null;
  const areas = new Map(readableAreas(workspace).records.map((area) => [area.id, area]));
  // Read only once the goal has an outcome to report: most commits touch none.
  const behaviorRecords = ids.length ? loadBehaviors() : [];
  const preserved = new Set((goal.constraints || []).map((item) => item.behavior_id).filter(Boolean));
  const how = (record) => ((record.source || {}).goal_id === goal.id ? "established"
    : (record.amended_by || []).includes(goal.id) ? "amended"
      : preserved.has(record.id) ? "preserved" : null);
  const rows = [];
  for (const id of ids) {
    const outcome = records.find((record) => record.id === id);
    if (!outcome) continue;
    const support = outcomeSupport(behaviorRecords, id);
    const linkedIds = new Set([...support.supporting, ...support.plumbing]);
    const linked = behaviorRecords.filter((record) => linkedIds.has(record.id));
    rows.push({
      id,
      statement: outcome.statement,
      area_id: outcome.area_id,
      area: areas.get(outcome.area_id)?.name || outcome.area_id,
      status: reportedStatus(outcome),
      relation: (outcome.amended_by || []).includes(goal.id) ? "changed" : "delivered",
      ...(outcome.proposed_by?.goal_id === goal.id ? { proposed_by_goal: true } : {}),
      supporting: [...linkedIds].sort(),
      goal_behaviors: linked.filter(how).map((record) => ({ behavior_id: record.id, how: how(record) }))
        .sort((a, b) => a.behavior_id.localeCompare(b.behavior_id)),
    });
  }
  const rank = (row) => (row.status === "proposed" ? 0 : 1);
  rows.sort((a, b) => rank(a) - rank(b) || String(a.area).localeCompare(String(b.area)) || a.statement.localeCompare(b.statement));
  const missing = ids.filter((id) => !rows.some((row) => row.id === id));
  return {
    outcomes: rows,
    awaiting_review: rows.filter((row) => row.status === "proposed").map((row) => row.id),
    ...(missing.length ? { missing_outcomes: missing } : {}),
    ...(unreadable.length ? { unreadable_outcomes: unreadable } : {}),
  };
}

/** The exact commands a person runs to review one proposed outcome. */
// governs: B-da91c53b
export function reviewCommands(outcomeId) {
  return {
    confirm: `gdd outcome confirm --outcome ${outcomeId} --approved-by "<your name>"`,
    restate: `gdd outcome confirm --outcome ${outcomeId} --statement "<your wording>" --approved-by "<your name>"`,
    reject: `gdd outcome reject --outcome ${outcomeId} --reason "<why it is not an outcome>" --approved-by "<your name>"`,
  };
}

/**
 * One outcome or area record for a command that decides something: a file
 * that will not parse refuses `outcome_state_unreadable` naming its path,
 * rather than a generic read failure, so the refusal says which catalog is
 * broken and that nothing was written.
 */
// governs: B-67b1770b
export function loadCatalogRecord(context, kind, id) {
  const path = kind === "outcome" ? paths.outcome(context.workspace, id) : paths.area(context.workspace, id);
  try {
    return JSON.parse(readText(path));
  } catch (error) {
    if (existsSync(path)) refuseConflictedState(path, readText(path), error.message);
    fail("outcome_state_unreadable", `cannot read ${relative(context.workspace, path)}: ${error.message}`, {
      unreadable: [{ [`${kind}_id`]: id, path: relative(context.workspace, path), error: error.message }],
    });
  }
}

/**
 * A statement's first line for a listing that answers by id: the text up to
 * its first period followed by a space, or its first 120 characters,
 * whichever is shorter. A statement with no such period and under 120
 * characters is returned whole.
 */
// governs: B-b36ebd5b
export function firstLine(statement) {
  const text = String(statement ?? "");
  const sentence = text.search(/\. /);
  const end = sentence === -1 ? text.length : sentence + 1;
  return text.slice(0, Math.min(end, 120));
}

// governs: none
export function validCatalogRecord(context, schema, record, label) {
  const errors = validateAgainst(context.processRoot, schema, record, label);
  if (errors.length) fail("schema_violation", `the ${label} would not conform to ${schema}`, { errors });
  return record;
}
