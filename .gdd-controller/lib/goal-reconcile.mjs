// Process designer: Rodney Willis
// Shared goal event-journal conflict splitting and reconciliation helpers.
import { readFileSync } from "node:fs";
import { fail, fingerprint, lf, nextEventId, paths, relative, slashPath, writeTextAtomic } from "./core.mjs";
import { readBytesIfPresent, restoreBytes } from "./goal-snapshot.mjs";
import { mergeGit } from "./releases.mjs";
import { validateAgainst } from "./schema.mjs";

/** A conflict marker git writes into a line-merged file; the text after an opening or closing one labels its side. */
// governs: B-930548bf
export const MERGE_MARKER = /^(<{7}|\|{7}|={7}|>{7})(?: (.*))?$/;

/**
 * Split a goal journal git left conflicted into the two histories it merged. Every line is a conflict marker
 * in its expected order or one of this goal's event objects with an EVT id; any other line refuses
 * goal_journal_malformed naming it. A diff3 base section is neither side's history and is not kept.
 */
// governs: B-930548bf, B-e5cfcea3
export function forkedGoalJournal(text, path, goalId) {
  const sides = { ours: [], theirs: [] };
  const labels = { ours: null, theirs: null };
  const order = { "<<<<<<<": [["common"], "ours"], "|||||||": [["ours"], "base"], "=======": [["ours", "base"], "theirs"], ">>>>>>>": [["theirs"], "common"] };
  let region = "common";
  let conflicted = false;
  const lines = lf(text).split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const [index, line] of lines.entries()) {
    const malformed = (why) => fail("goal_journal_malformed", `line ${index + 1} of the goal journal ${why}; nothing was written`, { path, line: index + 1, text: line });
    const marker = MERGE_MARKER.exec(line);
    if (marker) {
      const [from, to] = order[marker[1]];
      if (!from.includes(region)) malformed("is a conflict marker out of order");
      if (to === "ours") { conflicted = true; labels.ours ??= marker[2] ?? null; }
      if (marker[1] === ">>>>>>>") labels.theirs ??= marker[2] ?? null;
      region = to;
      continue;
    }
    let event;
    try { event = JSON.parse(line); } catch { malformed("is neither a conflict marker nor an event"); }
    if (!event || typeof event !== "object" || Array.isArray(event) || typeof event.id !== "string" || !/^EVT-[0-9]{6,}$/.test(event.id)) malformed("is not an event object carrying an EVT id");
    if (event.goal_id !== goalId) malformed(`records an event of another goal than ${goalId}`);
    const row = { event, text: line };
    if (region === "common" || region === "ours") sides.ours.push(row);
    if (region === "common" || region === "theirs") sides.theirs.push(row);
  }
  if (region !== "common") fail("goal_journal_malformed", "the goal journal ends inside a conflict; nothing was written", { path, line: lines.length });
  return { conflicted, sides, labels };
}

/** One side's goal.json or graph.json: git's stage for that side while the file is unmerged, else that commit's tree when an active merge cleanly resolved or 3-way auto-merged it, else the working file. */
// governs: B-930548bf
export function goalSnapshotSide(context, file, side) {
  const rel = slashPath(relative(context.workspace, file));
  const gitFailure = (res) => (res.stderr ?? "").trim()
    || res.error?.message
    || (res.signal ? `git terminated by signal ${res.signal}` : `git exited with status ${res.status}`);
  const unmerged = mergeGit(context.workspace, "ls-files", "-u", "--", rel);
  if (unmerged.error || unmerged.status !== 0) {
    fail("goal_snapshot_unreadable", `cannot inspect merge state of ${rel}`, { path: rel, side, error: gitFailure(unmerged) });
  }
  let text;
  if (unmerged.stdout.trim()) {
    const shown = mergeGit(context.workspace, "show", `:${side === "ours" ? 2 : 3}:${rel}`);
    if (shown.error || shown.status !== 0) fail("goal_snapshot_unreadable", `git holds no ${side} side of ${rel}; run goal reconcile before the merge is committed`, { path: rel, side, error: gitFailure(shown) });
    text = shown.stdout;
  } else {
    text = readFileSync(file, "utf8");
    const mergeHead = mergeGit(context.workspace, "rev-parse", "--verify", "-q", "MERGE_HEAD");
    if (mergeHead.error || ![0, 1].includes(mergeHead.status)) {
      fail("goal_snapshot_unreadable", `cannot inspect merge state of ${rel}`, { path: rel, side, error: gitFailure(mergeHead) });
    }
    if (mergeHead.status === 0) {
      let parsesCleanly = false;
      try {
        JSON.parse(text);
        parsesCleanly = true;
      } catch {
        parsesCleanly = false;
      }
      if (parsesCleanly) {
        const ref = side === "ours" ? "HEAD" : "MERGE_HEAD";
        const chosen = mergeGit(context.workspace, "show", `${ref}:${rel}`);
        if (chosen.error || chosen.status !== 0) {
          fail("goal_snapshot_unreadable", `git holds no ${side} side of ${rel}; run goal reconcile before the merge is committed`, { path: rel, side, error: gitFailure(chosen) });
        }
        text = chosen.stdout;
      }
    }
  }
  try { return JSON.parse(text); }
  catch (error) { fail("goal_snapshot_unreadable", `${rel} does not parse on the ${side} side`, { path: rel, side, error: error.message }); }
}

/** The only event a forked tail may carry onto the other side: a catalog restatement, replayed from that side's snapshot. */
// governs: B-930548bf
export const replayableRestatement = (event) => event.type === "goal.amended" && event.payload?.source === "behavior amend"
  && Array.isArray(event.payload.amended) && event.payload.amended.every((id) => typeof id === "string");

/** Replace every string that is exactly a renumbered or dropped event id; prose mentioning one is left as written. */
// governs: B-930548bf
export function remapEventIds(value, remap) {
  if (typeof value === "string") return remap.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => remapEventIds(item, remap));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remapEventIds(item, remap)]));
  return value;
}

/**
 * Shared goal event-journal reconciler. `writeGoalSnapshot` and `operationIdFor`
 * are injected from `commands/` so `lib/` stays isolated from `commands/_runtime.mjs`
 * (B-8cc01a0e) and callers without `--approved-by` never reach `reconcileApprover`.
 */
// governs: B-930548bf, B-8cc01a0e, B-4a415a3b
export function reconcileGoalCore(context, {
  goalId,
  selectFrom = null,
  approver = null,
  autoSelectReplayable = false,
  writeGoalSnapshot,
  operationIdFor,
}) {
  const { workspace } = context;
  const journalPath = paths.goalEvents(workspace, goalId);
  const { conflicted, sides, labels } = forkedGoalJournal(readFileSync(journalPath, "utf8"), slashPath(relative(workspace, journalPath)), goalId);
  if (!conflicted) {
    const last = sides.ours.at(-1)?.event;
    if (last?.type === "goal.reconciled") return { ok: true, command: context.command, goal_id: goalId, applied: false, replayed: true, changes: [], event: last };
    fail("goal_reconcile_not_needed", "the goal's event history holds no merge conflict", { goal_id: goalId });
  }
  let selected = null;
  if (selectFrom !== null) {
    selected = ["ours", "theirs"].find((side) => side === selectFrom) ?? ["ours", "theirs"].find((side) => labels[side] === selectFrom);
    if (!selected) fail("invalid_value", "--select-from must be ours, theirs, or the label git wrote on one side's conflict marker", { select_from: selectFrom, labels });
  }
  const ours = sides.ours.map((row) => row.event), theirs = sides.theirs.map((row) => row.event);
  let prefix = 0;
  while (prefix < ours.length && prefix < theirs.length && fingerprint(ours[prefix]) === fingerprint(theirs[prefix])) prefix += 1;
  const tails = { ours: sides.ours.slice(prefix), theirs: sides.theirs.slice(prefix) };
  const brief = (event) => ({ id: event.id, type: event.type, timestamp: event.timestamp, operation_id: event.operation_id });
  const named = { goal_id: goalId, common_prefix: prefix, tails: ["ours", "theirs"].map((side) => ({ side, label: labels[side], events: tails[side].map((row) => brief(row.event)) })) };
  if (prefix === 0 && !approver) fail("goal_history_forked", "the two sides share no common history, so neither can follow the other", named);
  const common = sides.ours.slice(0, prefix);
  const identity = (event) => fingerprint({ ...event, id: null });
  const isSideReplayable = (candidate) => {
    const otherSide = candidate === "ours" ? "theirs" : "ours";
    const winningRows = tails[candidate];
    const winningIdentities = new Set(winningRows.map((row) => identity(row.event)));
    const ops = new Set([...common, ...winningRows].map((row) => row.event.operation_id));
    for (const { event } of tails[otherSide]) {
      if (winningIdentities.has(identity(event))) continue;
      if (!replayableRestatement(event) || ops.has(event.operation_id)) return false;
    }
    return true;
  };
  const theirsById = new Map(tails.theirs.map((row) => [row.event.id, row.event]));
  const collided = tails.ours.filter((row) => theirsById.has(row.event.id)).map((row) => row.event.id);
  if (collided.length && selected === null && !autoSelectReplayable) {
    fail("goal_history_forked", "both sides recorded different events under the same ids; name the side whose ids stand with --select-from", { ...named, collided });
  }
  if (selected === null && autoSelectReplayable) {
    if (isSideReplayable("ours")) selected = "ours";
    else if (isSideReplayable("theirs")) selected = "theirs";
    else selected = "ours";
  }
  selected ??= tails.ours.length || !tails.theirs.length ? "ours" : "theirs";
  const other = selected === "ours" ? "theirs" : "ours";
  const winning = tails[selected];
  const twins = new Map(winning.map((row) => [identity(row.event), row.event.id]));
  const dropped = [], carried = [];
  for (const { event } of tails[other]) {
    const twin = twins.get(identity(event));
    if (twin) dropped.push({ side: other, id: event.id, type: event.type, operation_id: event.operation_id, duplicate_of: twin });
    else if (approver) dropped.push({ side: other, id: event.id, type: event.type, operation_id: event.operation_id, reason: "human_override" });
    else carried.push(event);
  }
  const operations = new Set([...common, ...winning].map((row) => row.event.operation_id));
  const unreplayable = carried.filter((event) => !replayableRestatement(event) || operations.has(event.operation_id));
  if (unreplayable.length) {
    fail("goal_history_forked", `the ${other} side changed the goal in ways that cannot be replayed after the ${selected} side; a person must choose between them`, { ...named, selected, unreplayable: unreplayable.map(brief) });
  }

  const goal = goalSnapshotSide(context, paths.goal(workspace, goalId), selected);
  const graph = goalSnapshotSide(context, paths.graph(workspace, goalId), selected);
  const restated = [...new Set(carried.flatMap((event) => event.payload.amended))];
  const changes = [];
  if (restated.length) {
    const otherGoal = goalSnapshotSide(context, paths.goal(workspace, goalId), other);
    const otherGraph = goalSnapshotSide(context, paths.graph(workspace, goalId), other);
    const restatedHere = new Set(winning.map((row) => row.event).filter(replayableRestatement).flatMap((event) => event.payload.amended));
    const conflicting = [];
    for (const id of restated) {
      const entry = goal.constraints?.find((item) => item.id === id), source = otherGoal.constraints?.find((item) => item.id === id);
      const node = graph.nodes?.find((item) => item.id === id), sourceNode = otherGraph.nodes?.find((item) => item.id === id);
      if (!entry || !source || !node || !sourceNode) { conflicting.push({ constraint_id: id, [selected]: entry?.statement ?? null, [other]: source?.statement ?? null }); continue; }
      if (entry.statement === source.statement) continue;
      if (restatedHere.has(id)) { conflicting.push({ constraint_id: id, [selected]: entry.statement, [other]: source.statement }); continue; }
      entry.statement = source.statement;
      Object.assign(node, { title: sourceNode.title, attributes: { ...node.attributes, statement: sourceNode.attributes?.statement }, updated_at: sourceNode.updated_at });
      changes.push(`~constraint ${id} restated from the ${other} side`);
    }
    if (conflicting.length) fail("goal_history_forked", "both sides restated the same constraint differently; a person must choose between them", { ...named, selected, conflicting });
  }
  goal.updated_at = context.now;

  const kept = winning.map((row) => ({ side: selected, id: row.event.id, type: row.event.type, operation_id: row.event.operation_id }));
  const head = [...common, ...winning].map((row) => row.event);
  let next = Number(nextEventId(head).slice(4));
  const remap = new Map(dropped.filter((row) => row.duplicate_of).map((row) => [row.id, row.duplicate_of]));
  const renumbered = [];
  for (const event of carried) {
    const id = `EVT-${String(next++).padStart(6, "0")}`;
    if (id !== event.id) renumbered.push({ side: other, from: event.id, to: id, operation_id: event.operation_id });
    remap.set(event.id, id);
  }
  const moved = carried.map((event) => ({ ...event, id: remap.get(event.id), payload: remapEventIds(event.payload, remap) }));
  kept.push(...moved.map((event) => ({ side: other, id: event.id, type: event.type, operation_id: event.operation_id })));
  changes.push(
    ...renumbered.map((row) => `~event ${row.from} -> ${row.to} from the ${other} side`),
    ...dropped.map((row) => (row.duplicate_of
      ? `-event ${row.id} from the ${other} side duplicates ${row.duplicate_of}`
      : `-event ${row.id} (${row.type}) from the ${other} side dropped by ${approver}`)),
  );
  const stream = [...head, ...moved];
  const event = {
    schema_version: "1.0", id: nextEventId(stream), goal_id: goalId, type: "goal.reconciled", timestamp: context.now, actor: context.actor,
    operation_id: operationIdFor(context, stream.at(-1)?.id || "EVT-000000"),
    payload: {
      selected: { side: selected, label: labels[selected] },
      common_prefix: prefix,
      tails: named.tails,
      kept,
      renumbered,
      dropped,
      restated,
      ...(approver ? { approved_by: approver, override: true } : {}),
    },
  };
  const errors = [
    ...validateAgainst(context.processRoot, "goal.schema.json", goal, "goal.json"),
    ...validateAgainst(context.processRoot, "graph.schema.json", graph, "graph.json"),
    ...[...stream, event].flatMap((item) => validateAgainst(context.processRoot, "event.schema.json", item, item.id)),
  ];
  if (errors.length) fail("schema_violation", "the reconciled goal records would not conform to the schemas", { errors });
  if (context.dryRun) return { ok: true, command: context.command, goal_id: goalId, applied: false, dry_run: true, changes, event };

  const lines = [...[...common, ...winning].map((row) => row.text), ...[...moved, event].map((item) => JSON.stringify(item))];
  const targets = [paths.goal(workspace, goalId), paths.graph(workspace, goalId), paths.goalDocument(workspace, goalId), journalPath];
  const previous = targets.map((path) => [path, readBytesIfPresent(path)]);
  try {
    // Write the reconciled journal before rendering so closed-goal snapshot readers
    // (unaffectedBehaviorIds, grainRows, snapshotBeforeYouAccept) never read conflict markers.
    writeTextAtomic(journalPath, lines.join("\n") + "\n");
    writeGoalSnapshot(workspace, goalId, goal, graph);
  } catch (error) {
    const unrestored = [];
    for (const [path, bytes] of previous) {
      try { restoreBytes(path, bytes); } catch (rollbackError) { unrestored.push({ path, error: rollbackError.message }); }
    }
    if (unrestored.length) fail("rollback_incomplete", `${goalId} failed to reconcile (${error.message}) and the rollback could not fully restore it`, { goal_id: goalId, write_error: error.message, unrestored });
    throw error;
  }
  return { ok: true, command: context.command, goal_id: goalId, applied: true, changes, event };
}
