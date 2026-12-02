// Process designer: Rodney Willis
// A conflict is a property of TWO catalog records -- a contradiction or a
// duplicate between two behaviors -- never of one goal's graph. Both records
// carry an entry naming the other, and every resolution moves the pair from
// `conflicts` to `resolved_conflicts` on both sides. See .gdd/plans/2026-09-
// every-behavior-anchored-and-consistent-and-close.md, section "S9 --
// Conflicts between behaviors".
//
// Pure over the records handed to it: this module never reads or writes the
// workspace itself. The one thing here that touches storage -- the two-record
// write that must land on both files or on neither -- takes the writer and
// the restorer as arguments, so gdd.mjs supplies the real ones and a test can
// supply one that fails on the second write and check that the first is put
// back. That is the only honest way to exercise the restore path: from
// outside the process a file cannot be readable when the command loads it and
// unwritable a moment later when it writes.
import { ControllerError } from "./core.mjs";
import { compareTimestamps } from "./timestamp.mjs";

// governs: B-b245d03c
export const CONFLICT_KINDS = ["contradiction", "duplicate"];
// governs: B-19479a64
export const CONFLICT_RESOLUTIONS = ["amended", "defect_reported", "retired"];
/** `report` on a conflict entry must be at least this long -- the same floor a waiver reason and a file-grain reason carry. */
// governs: B-b245d03c
export const CONFLICT_REPORT_MINIMUM = 20;

/**
 * The open conflict entry on `record` naming `otherId`, or `null`. A pair is
 * open when either side carries the entry; `report-conflict` checks both so
 * a half-written pair (which the both-or-neither write below should make
 * impossible) still refuses `already_in_conflict` rather than doubling up.
 */
// governs: B-b245d03c
export function openConflictWith(record, otherId) {
  return (record.conflicts || []).find((entry) => entry.with === otherId) || null;
}

/**
 * `record` with a new open conflict entry naming `otherId`. The entry is the
 * same on both sides except for `with`, so the caller builds `fields` once
 * (`kind`, `report`, `reported_by`, `at`, `goal_id`) and applies this to each
 * record with the other's id.
 */
// governs: B-b245d03c
export function withConflict(record, otherId, fields, now) {
  return { ...record, updated_at: now, conflicts: [...(record.conflicts || []), { with: otherId, ...fields }] };
}

/**
 * `record` with its open conflict naming `otherId` moved to
 * `resolved_conflicts`, stamped with how it was resolved, by which goal, and
 * when. Returns `null` when no such open conflict exists, so a caller can
 * tell "nothing to resolve" from "resolved". An emptied `conflicts` array is
 * deleted rather than left as `[]`: the listing omits the field when empty,
 * and the record should read the same way.
 */
// governs: B-19479a64
export function withConflictResolved(record, otherId, { resolution, goalId, now }) {
  const open = openConflictWith(record, otherId);
  if (!open) return null;
  const remaining = (record.conflicts || []).filter((entry) => entry !== open);
  const { conflicts: _conflicts, ...rest } = record;
  return {
    ...rest,
    updated_at: now,
    ...(remaining.length ? { conflicts: remaining } : {}),
    resolved_conflicts: [
      ...(record.resolved_conflicts || []),
      { ...open, resolution, resolved_by_goal: goalId, resolved_at: now },
    ],
  };
}

/**
 * `record` with its open conflict naming `otherId` REMOVED -- not resolved,
 * dropped. This is what `goal cancel` does to the counterpart of a behavior
 * it retires: the refused goal's behavior is gone, so the pair is gone, the
 * same way the retired record's own `conflicts` is dropped with its `defect`
 * (B-78a4ecc5). Returns the record unchanged (same reference) when no such
 * entry exists, so a caller can skip a write it does not need.
 */
// governs: B-19479a64
export function withoutConflictWith(record, otherId, now) {
  const open = openConflictWith(record, otherId);
  if (!open) return record;
  const remaining = (record.conflicts || []).filter((entry) => entry !== open);
  const { conflicts: _conflicts, ...rest } = record;
  return { ...rest, updated_at: now, ...(remaining.length ? { conflicts: remaining } : {}) };
}

/**
 * The n-record form of `writeBothOrNeither`: writes each of `records` in
 * order and, if any write throws, restores every record written so far (in
 * reverse) and refuses `conflict_write_incomplete` naming every file. Used
 * where one command changes more than two records at once -- `behavior
 * remove` resolving every open conflict the retired behavior had. `restore`
 * is called with each written record; the caller decides what "restore"
 * means (writing the original bytes back). Restore failures are named, never
 * hidden: the refusal lists what was written and what could not be put back.
 */
// governs: B-19479a64
export function writeAllOrNone({ records, write, restore, paths }) {
  const written = [];
  for (let i = 0; i < records.length; i++) {
    try {
      write(records[i]);
      written.push(i);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const restoreFailed = [];
      for (const j of [...written].reverse()) {
        try { restore(records[j]); } catch (restoreError) {
          restoreFailed.push({ path: paths[j], error: restoreError instanceof Error ? restoreError.message : String(restoreError) });
        }
      }
      const failedPaths = restoreFailed.map((item) => item.path);
      throw new ControllerError(
        "conflict_write_incomplete",
        restoreFailed.length
          ? `${paths[i]} could not be written (${reason}) and ${failedPaths.join(", ")} could not be restored; those files carry the change alone`
          : `${paths[i]} could not be written (${reason}); ${written.map((j) => paths[j]).join(", ") || "nothing"} ${written.length === 1 ? "was" : "were"} restored and no record carries the change`,
        { files: paths, written: failedPaths, error: reason, ...(restoreFailed.length ? { restore_failed: restoreFailed } : {}) },
      );
    }
  }
}

/**
 * Every behavior in open conflict with `id`, read from WHICHEVER side carries
 * the entry: `id`'s own `conflicts`, and every other record whose `conflicts`
 * names `id`. `report-conflict` writes both sides together, so the two
 * readings agree on a healthy catalog; they diverge only on a hand-edited half
 * pair, and a gate that read one side alone would then let the pair through.
 * Each counterpart is returned once with the entry's fields (`kind`,
 * `report`, `reported_by`, `at`, `goal_id`) and `with` set to the counterpart.
 */
// governs: B-b53a0244, B-0a21398b
export function openConflictCounterparts(records, id) {
  const seen = new Map();
  const own = records.find((record) => record.id === id);
  for (const entry of own?.conflicts || []) if (!seen.has(entry.with)) seen.set(entry.with, entry);
  for (const record of records) {
    if (record.id === id) continue;
    const back = openConflictWith(record, id);
    if (back && !seen.has(record.id)) seen.set(record.id, { ...back, with: record.id });
  }
  return [...seen.values()];
}

/**
 * Both records of an open pair with the pair resolved: each side's open
 * entry naming the other moved to `resolved_conflicts` and stamped with the
 * resolution, the goal and the time. The pair is read from WHICHEVER side
 * carries the entry; a side that carries none (a hand-edited half pair) still
 * gets a resolved entry, synthesized from the side that does, so the
 * resolution lands on both records as S9 requires rather than on one. Returns
 * `null` when neither side names the other -- nothing to resolve.
 */
// governs: B-19479a64
export function resolvePair(a, b, { resolution, goalId, now }) {
  const fromA = openConflictWith(a, b.id);
  const fromB = openConflictWith(b, a.id);
  if (!fromA && !fromB) return null;
  const fields = fromA || fromB;
  const side = (record, otherId) => withConflictResolved(record, otherId, { resolution, goalId, now }) || {
    ...record,
    updated_at: now,
    resolved_conflicts: [
      ...(record.resolved_conflicts || []),
      { ...fields, with: otherId, resolution, resolved_by_goal: goalId, resolved_at: now },
    ],
  };
  return [side(a, b.id), side(b, a.id)];
}

/**
 * Every open conflict pair across `records`, each pair once, newest first.
 * A pair is keyed by its two ids in sorted order so the entry on A and the
 * entry on B collapse to one row; the row's `behaviors` keeps the order the
 * conflict was reported in (the record carrying `reported_by`'s first entry is
 * not distinguishable, so the sorted order is used for both key and row).
 */
// governs: B-0a21398b, B-26dbc5fd
export function openConflictPairs(records) {
  const seen = new Set();
  const rows = [];
  for (const record of records) {
    for (const entry of record.conflicts || []) {
      const pair = [record.id, entry.with].sort();
      const key = pair.join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({
        behaviors: pair, kind: entry.kind, report: entry.report,
        reported_by: entry.reported_by, at: entry.at, goal_id: entry.goal_id,
      });
    }
  }
  // Newest first by the instant each at names, not how its text sorts: two
  // valid timestamps carrying different offsets can sort backwards as
  // strings. A value that does not parse orders as the oldest, and the text
  // breaks a tie (compareTimestamps, lib/timestamp.mjs).
  return rows.sort((a, b) => compareTimestamps(b.at, a.at) || a.behaviors[0].localeCompare(b.behaviors[0]));
}

/**
 * Writes `first` then `second`; if the second write throws, puts the first
 * back through `restore` and refuses `conflict_write_incomplete` naming both
 * files. `write(record)` and `restore(record)` are supplied by the caller:
 * gdd.mjs passes its real `writeBehavior` and a restorer that writes the
 * ORIGINAL bytes of the first file back (not a re-serialization of the
 * original record, so a file that was hand-formatted comes back byte for
 * byte). When the restore itself fails, the refusal says so and names what
 * is left on disk, rather than claiming a clean rollback it cannot vouch for.
 *
 * `paths` are the two files as the refusal should name them --
 * workspace-relative, since a refusal message can end up in a committed
 * `goal.md` and an absolute path there is noise from one machine.
 */
// governs: B-b245d03c
export function writeBothOrNeither({ first, second, write, restore, paths }) {
  write(first);
  try {
    write(second);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    try {
      restore(first);
    } catch (restoreError) {
      const restoreReason = restoreError instanceof Error ? restoreError.message : String(restoreError);
      throw new ControllerError(
        "conflict_write_incomplete",
        `${paths[1]} could not be written (${reason}) and ${paths[0]} could not be restored (${restoreReason}); ${paths[0]} now carries the conflict entry alone`,
        { files: paths, written: [paths[0]], restore_failed: paths[0], error: reason, restore_error: restoreReason },
      );
    }
    throw new ControllerError(
      "conflict_write_incomplete",
      `${paths[1]} could not be written (${reason}); ${paths[0]} was restored and neither record carries the conflict`,
      { files: paths, written: [], error: reason },
    );
  }
}
