// Process designer: Rodney Willis
// Git conflict marker parsing and schema-checked reconciliation for conflicted behavior and outcome JSON records.
import { goalsAffectedByBehavior } from "./audit.mjs";
import { existsSync, fail, paths, readText, relative, slashPath, stable } from "./core.mjs";
import { runGit } from "./refstore.mjs";
import { validateAgainst } from "./schema.mjs";
import { compareInstants } from "./timestamp.mjs";

// governs: B-2d94f13b
const OPEN_MARKER = /^<{7}(?: (.*))?$/;
// governs: B-2d94f13b
const BASE_MARKER = /^\|{7}(?: (.*))?$/;
// governs: B-2d94f13b
const MID_MARKER = /^={7}$/;
// governs: B-2d94f13b
const END_MARKER = /^>{7}(?: (.*))?$/;
// governs: B-2d94f13b
const NEAR_MARKER = /^(?:<{5,}|>{5,}|\|{5,}|={5,})/;

// governs: B-2d94f13b
export const BEHAVIOR_SUBSTANTIVE_FIELDS = Object.freeze([
  "schema_version", "id", "statement", "status", "source", "creation",
  "supports", "plumbing", "superseded_by", "defect", "acknowledged", "retired", "group", "created_at",
]);

// governs: B-2d94f13b
export const OUTCOME_SUBSTANTIVE_FIELDS = Object.freeze([
  "schema_version", "id", "statement", "area_id", "status", "kind",
  "seed_label", "seed", "proposed_by", "retired", "created_at",
]);

// governs: B-2d94f13b
const BEHAVIOR_GUARD1_SEMANTIC_FIELDS = Object.freeze([
  "statement", "defect", "applies_to", "supports", "plumbing", "acknowledged", "conflicts", "superseded_by",
]);

// governs: B-2d94f13b
const OUTCOME_GUARD1_SEMANTIC_FIELDS = Object.freeze(["statement", "area_id"]);

/** Deduplicate string lists in primary-then-secondary order. */
// governs: B-2d94f13b
function uniqueStrings(primary = [], secondary = []) {
  const seen = new Set();
  const out = [];
  for (const item of [...primary, ...secondary]) {
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

/** Deduplicate object lists by a caller-supplied structural key in primary-then-secondary order. */
// governs: B-2d94f13b
function uniqueByKey(primary = [], secondary = [], keyFn = stable) {
  const seen = new Set();
  const out = [];
  for (const item of [...primary, ...secondary]) {
    const key = keyFn(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/** Pick whichever `{ at }` record is chronologically newer, breaking ties in favor of the primary side. */
// governs: B-2d94f13b
function newerStamped(primaryObj, secondaryObj) {
  if (!primaryObj) return secondaryObj;
  if (!secondaryObj) return primaryObj;
  const order = compareInstants(primaryObj.at, secondaryObj.at);
  return order !== null && order < 0 ? secondaryObj : primaryObj;
}

/**
 * Parse a JSON file that may contain one or more git merge conflict hunks (2-way or diff3).
 * Refuses malformed, out-of-order, nested, unclosed, near-miss, or label-mismatched markers.
 */
// governs: B-2d94f13b
export function parseConflictedRecordText(rawText, relPath) {
  const lines = String(rawText).replace(/\r\n/g, "\n").split("\n");
  const oursLines = [];
  const baseLines = [];
  const theirsLines = [];
  let region = "common";
  let hunkCount = 0;
  let baseHunkCount = 0;
  let hunkStartLine = 0;
  let seenOursLabel;
  let seenTheirsLabel;
  let currentOursLabel = "";

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineNo = index + 1;
    const openMatch = line.match(OPEN_MARKER);
    const baseMatch = line.match(BASE_MARKER);
    const midMatch = MID_MARKER.test(line);
    const endMatch = line.match(END_MARKER);

    if (!openMatch && !baseMatch && !midMatch && !endMatch && NEAR_MARKER.test(line)) {
      fail("state_file_conflicted", `${relPath} has a malformed git conflict marker at line ${lineNo}`, {
        path: relPath, line: lineNo, reason: "malformed_marker",
      });
    }

    if (openMatch) {
      if (region !== "common") {
        fail("state_file_conflicted", `${relPath} has a nested git conflict marker at line ${lineNo}`, {
          path: relPath, line: lineNo, reason: "nested_marker",
        });
      }
      region = "ours";
      hunkCount += 1;
      hunkStartLine = lineNo;
      currentOursLabel = (openMatch[1] ?? "").trim();
      continue;
    }

    if (baseMatch) {
      if (region !== "ours") {
        fail("state_file_conflicted", `${relPath} has an out-of-order diff3 base marker at line ${lineNo}`, {
          path: relPath, line: lineNo, reason: "out_of_order_marker",
        });
      }
      baseHunkCount += 1;
      region = "base";
      continue;
    }

    if (midMatch) {
      if (region !== "ours" && region !== "base") {
        fail("state_file_conflicted", `${relPath} has an unexpected ======= conflict marker at line ${lineNo}`, {
          path: relPath, line: lineNo, reason: "out_of_order_marker",
        });
      }
      region = "theirs";
      continue;
    }

    if (endMatch) {
      if (region !== "theirs") {
        fail("state_file_conflicted", `${relPath} has an unexpected >>>>>>> conflict marker at line ${lineNo}`, {
          path: relPath, line: lineNo, reason: "out_of_order_marker",
        });
      }
      const currentTheirsLabel = (endMatch[1] ?? "").trim();
      if (seenOursLabel === undefined) {
        seenOursLabel = currentOursLabel;
      } else if (seenOursLabel !== currentOursLabel) {
        fail("state_file_conflicted", `${relPath} has inconsistent ours conflict labels across hunks (${seenOursLabel || "(none)"} vs ${currentOursLabel || "(none)"})`, {
          path: relPath, line: lineNo, reason: "conflicting_hunk_labels",
        });
      }
      if (seenTheirsLabel === undefined) {
        seenTheirsLabel = currentTheirsLabel;
      } else if (seenTheirsLabel !== currentTheirsLabel) {
        fail("state_file_conflicted", `${relPath} has inconsistent theirs conflict labels across hunks (${seenTheirsLabel || "(none)"} vs ${currentTheirsLabel || "(none)"})`, {
          path: relPath, line: lineNo, reason: "conflicting_hunk_labels",
        });
      }
      region = "common";
      continue;
    }

    if (region === "common") {
      oursLines.push(line);
      baseLines.push(line);
      theirsLines.push(line);
    } else if (region === "ours") {
      oursLines.push(line);
    } else if (region === "base") {
      baseLines.push(line);
    } else if (region === "theirs") {
      theirsLines.push(line);
    }
  }

  if (region !== "common") {
    fail("state_file_conflicted", `${relPath} has an unclosed git conflict block starting at line ${hunkStartLine}`, {
      path: relPath, line: hunkStartLine, reason: "unclosed_conflict_block",
    });
  }

  return {
    conflicted: hunkCount > 0,
    hunks: hunkCount,
    labels: { ours: seenOursLabel || null, theirs: seenTheirsLabel || null },
    oursText: oursLines.join("\n"),
    theirsText: theirsLines.join("\n"),
    baseText: hunkCount > 0 && baseHunkCount === hunkCount ? baseLines.join("\n") : null,
  };
}

/** Validate `--approved-by` cleanly, rejecting blank values and self-approval even on `--dry-run`. */
// governs: B-2d94f13b
export function resolveReconcileApproval({ approvedRaw, actor, dryRunExcused, requireApproval }) {
  if (approvedRaw !== null) {
    if (approvedRaw === true || !String(approvedRaw).trim()) {
      fail("approval_required", "--approved-by requires a non-empty person name", { flag: "approved-by" });
    }
    const approver = String(approvedRaw).trim();
    const actorName = String(actor ?? "").trim();
    if (!actorName || approver.toLowerCase() === actorName.toLowerCase()) {
      fail("self_approval_refused", "the person authorizing reconciliation with --approved-by must be distinct from --actor", {
        actor: actor ?? null,
        approved_by: approver,
      });
    }
    return approver;
  }
  if (!requireApproval) return null;
  if (dryRunExcused) return dryRunExcused;
  fail("approval_required", "resolving substantive record conflicts requires --approved-by naming the person who authorized the choice", {
    flag: "approved-by",
  });
}

/** Resolve `--select-from ours|theirs|LABEL` against parsed marker labels, or refuse `invalid_value`. */
// governs: B-2d94f13b
export function resolveSideSelection(selectFrom, labels) {
  if (selectFrom === null || selectFrom === undefined) return null;
  const given = String(selectFrom).trim();
  if (!given) {
    fail("invalid_value", "--select-from cannot be blank; pass ours, theirs, or a conflict branch label", { flag: "select-from" });
  }
  if (given === "ours") return { side: "ours", label: labels.ours };
  if (given === "theirs") return { side: "theirs", label: labels.theirs };
  const matchesOurs = labels.ours !== null && given === labels.ours;
  const matchesTheirs = labels.theirs !== null && given === labels.theirs;
  if (matchesOurs && matchesTheirs) {
    fail("invalid_value", `--select-from ${given} matches both sides' conflict labels; pass ours or theirs instead`, {
      flag: "select-from", value: given, labels,
    });
  }
  if (matchesOurs) return { side: "ours", label: labels.ours };
  if (matchesTheirs) return { side: "theirs", label: labels.theirs };
  const allowed = ["ours", "theirs", ...(labels.ours ? [labels.ours] : []), ...(labels.theirs ? [labels.theirs] : [])];
  fail("invalid_value", `--select-from ${given} matched neither conflict side; pass ${allowed.join(", ")}`, {
    flag: "select-from", value: given, allowed, labels,
  });
}

/** Parse one reconstructed conflict side as JSON, refusing `state_file_conflicted` if malformed. */
// governs: B-2d94f13b
function parseConflictSideJson(text, side, label, relPath) {
  try {
    return JSON.parse(text);
  } catch (error) {
    fail("state_file_conflicted", `${relPath} (${side}${label ? `/${label}` : ""}) is not valid JSON after splitting conflict markers: ${error.message}`, {
      path: relPath, side, label: label ?? null, reason: "invalid_side_json", parser_message: error.message,
    });
  }
}

/** Validate a parsed record against its schema and confirm its stored id matches the target filename id. */
// governs: B-2d94f13b
export function validateRecordSide(processRoot, schemaName, record, targetId, label) {
  const errors = validateAgainst(processRoot, schemaName, record, label);
  if (errors.length) {
    fail("schema_violation", `${label} fails ${schemaName}: ${errors.join("; ")}`, {
      schema: schemaName, label, errors,
    });
  }
  if (record.id !== targetId) {
    fail("schema_violation", `${label} records id ${record.id}, expected ${targetId}`, {
      expected_id: targetId, actual_id: record.id, label,
    });
  }
}

/** Collect substantive field mismatches from a fixed list of scalar/structural keys. */
// governs: B-2d94f13b
export function findSubstantiveDiffs(ours, theirs, fields) {
  const diffs = [];
  for (const field of fields) {
    if (stable(ours[field] ?? null) !== stable(theirs[field] ?? null)) {
      diffs.push(field);
    }
  }
  return diffs;
}

/** Stable conflict identity key across open and resolved behavior conflicts. */
// governs: B-2d94f13b
function conflictIdentityKey(entry) {
  return stable({
    with: entry.with,
    kind: entry.kind,
    report: entry.report,
    reported_by: entry.reported_by,
    at: entry.at,
    goal_id: entry.goal_id,
  });
}

/** Check whether a value is a non-empty plain `verified` object for legacy timestamp resolution. */
// governs: B-2d94f13b
function isPlainVerified(entry) {
  return Boolean(entry)
    && typeof entry === "object"
    && !Array.isArray(entry)
    && typeof entry.fingerprint === "string"
    && entry.fingerprint.trim().length > 0;
}

/** Merge open and resolved behavior conflict arrays, flagging collisions or open-vs-resolved races. */
// governs: B-2d94f13b
function mergeBehaviorConflictArrays(primary, secondary) {
  const conflicts = [];
  const primaryOpen = primary.conflicts ?? [];
  const secondaryOpen = secondary.conflicts ?? [];
  const primaryResolved = primary.resolved_conflicts ?? [];
  const secondaryResolved = secondary.resolved_conflicts ?? [];
  const openKeysPrimary = new Set(primaryOpen.map(conflictIdentityKey));
  const openKeysSecondary = new Set(secondaryOpen.map(conflictIdentityKey));
  const openByWith = new Map();
  let openConflictCollision = false;
  for (const entry of [...primaryOpen, ...secondaryOpen]) {
    const existing = openByWith.get(entry.with);
    if (!existing) {
      openByWith.set(entry.with, entry);
    } else if (conflictIdentityKey(existing) !== conflictIdentityKey(entry)) {
      openConflictCollision = true;
      break;
    }
  }
  const resolvedByKey = new Map();
  let resolvedConflictMismatch = false;
  for (const entry of [...primaryResolved, ...secondaryResolved]) {
    const key = conflictIdentityKey(entry);
    const existing = resolvedByKey.get(key);
    if (!existing) {
      resolvedByKey.set(key, entry);
    } else if (stable(existing) !== stable(entry)) {
      resolvedConflictMismatch = true;
      break;
    }
  }
  const openVsResolved = [...resolvedByKey.keys()].some((key) => openKeysPrimary.has(key) || openKeysSecondary.has(key));
  if (resolvedConflictMismatch) conflicts.push("resolved_conflicts");
  if (openVsResolved || openConflictCollision) conflicts.push("conflicts");
  let nextConflicts;
  let hasConflicts = false;
  let nextResolved;
  let hasResolved = false;
  if (!openVsResolved && !openConflictCollision && !resolvedConflictMismatch) {
    if (primary.conflicts !== undefined || secondary.conflicts !== undefined) {
      const combinedOpen = uniqueByKey(primaryOpen, secondaryOpen, conflictIdentityKey);
      if (combinedOpen.length || primary.conflicts !== undefined) {
        nextConflicts = combinedOpen;
        hasConflicts = true;
      }
    }
    if (primary.resolved_conflicts !== undefined || secondary.resolved_conflicts !== undefined) {
      const combinedResolved = uniqueByKey(primaryResolved, secondaryResolved, conflictIdentityKey);
      if (combinedResolved.length || primary.resolved_conflicts !== undefined) {
        nextResolved = combinedResolved;
        hasResolved = true;
      }
    }
  }
  return { conflicts, nextConflicts, hasConflicts, nextResolved, hasResolved };
}

/** Try to merge non-conflicting additive behavior fields; return conflicting field names when incompatible. */
// governs: B-2d94f13b
export function tryMergeBehaviorAdditive(primary, secondary, now) {
  const conflicts = [];
  const merged = { ...primary, updated_at: now };
  const mergedFields = [];

  if (stable(primary.applies_to) !== stable(secondary.applies_to)) {
    merged.applies_to = uniqueStrings(primary.applies_to, secondary.applies_to);
    mergedFields.push("applies_to");
  }

  if (primary.amended_by !== undefined || secondary.amended_by !== undefined) {
    const combinedAmendedBy = uniqueStrings(primary.amended_by ?? [], secondary.amended_by ?? []);
    if (stable(primary.amended_by ?? []) !== stable(secondary.amended_by ?? [])) {
      mergedFields.push("amended_by");
    }
    if (combinedAmendedBy.length || primary.amended_by !== undefined) {
      merged.amended_by = combinedAmendedBy;
    }
  }

  if (primary.file_grain !== undefined || secondary.file_grain !== undefined) {
    const primaryGrain = primary.file_grain ?? [];
    const secondaryGrain = secondary.file_grain ?? [];
    const byPath = new Map(primaryGrain.map((entry) => [entry.path, entry.why]));
    const combinedGrain = [...primaryGrain];
    for (const entry of secondaryGrain) {
      if (!byPath.has(entry.path)) {
        byPath.set(entry.path, entry.why);
        combinedGrain.push(entry);
      } else if (byPath.get(entry.path) !== entry.why) {
        conflicts.push("file_grain");
        break;
      }
    }
    if (!conflicts.includes("file_grain") && (combinedGrain.length || primary.file_grain !== undefined)) {
      if (stable(primaryGrain) !== stable(secondaryGrain)) mergedFields.push("file_grain");
      merged.file_grain = combinedGrain;
    }
  }

  if (primary.reclassified !== undefined || secondary.reclassified !== undefined) {
    const primaryReclass = primary.reclassified ?? [];
    const secondaryReclass = secondary.reclassified ?? [];
    const combinedReclass = uniqueByKey(primaryReclass, secondaryReclass, stable);
    if (stable(primaryReclass) !== stable(secondaryReclass)) mergedFields.push("reclassified");
    if (combinedReclass.length || primary.reclassified !== undefined) merged.reclassified = combinedReclass;
  }

  const conflictMerge = mergeBehaviorConflictArrays(primary, secondary);
  conflicts.push(...conflictMerge.conflicts);
  if (!conflictMerge.conflicts.length) {
    if (conflictMerge.hasConflicts) {
      if (stable(primary.conflicts ?? []) !== stable(secondary.conflicts ?? [])) mergedFields.push("conflicts");
      merged.conflicts = conflictMerge.nextConflicts;
    }
    if (conflictMerge.hasResolved) {
      if (stable(primary.resolved_conflicts ?? []) !== stable(secondary.resolved_conflicts ?? [])) mergedFields.push("resolved_conflicts");
      merged.resolved_conflicts = conflictMerge.nextResolved;
    }
  }

  if (primary.last_amended !== undefined || secondary.last_amended !== undefined) {
    const chosenAmended = newerStamped(primary.last_amended, secondary.last_amended);
    if (stable(primary.last_amended ?? null) !== stable(secondary.last_amended ?? null)) {
      mergedFields.push("last_amended");
    }
    merged.last_amended = chosenAmended;
  }

  if (stable(primary.verified ?? null) !== stable(secondary.verified ?? null)) {
    const primaryVerified = primary.verified;
    const secondaryVerified = secondary.verified;
    const instantOrder = isPlainVerified(primaryVerified)
      && isPlainVerified(secondaryVerified)
      && primaryVerified.fingerprint === secondaryVerified.fingerprint
      ? compareInstants(primaryVerified.at, secondaryVerified.at)
      : null;
    if (instantOrder !== null) {
      merged.verified = instantOrder < 0 ? secondaryVerified : primaryVerified;
      mergedFields.push("verified");
    } else {
      conflicts.push("verified");
    }
  }

  if (primary.updated_at !== secondary.updated_at) mergedFields.push("updated_at");
  return { conflicts, merged, mergedFields };
}

/** Try to merge non-conflicting additive outcome provenance and history arrays. */
// governs: B-2d94f13b
export function tryMergeOutcomeAdditive(primary, secondary, now) {
  const mergedFields = [];
  const mergedSource = {
    goal_ids: uniqueStrings(primary.source.goal_ids, secondary.source.goal_ids),
    idea_ids: uniqueStrings(primary.source.idea_ids, secondary.source.idea_ids),
    plans: uniqueStrings(primary.source.plans, secondary.source.plans),
  };
  if (stable(primary.source) !== stable(secondary.source)) mergedFields.push("source");

  const mergedAmendedBy = uniqueStrings(primary.amended_by, secondary.amended_by);
  if (stable(primary.amended_by) !== stable(secondary.amended_by)) mergedFields.push("amended_by");

  const mergedApprovals = uniqueByKey(primary.approvals, secondary.approvals, stable);
  if (stable(primary.approvals) !== stable(secondary.approvals)) mergedFields.push("approvals");

  const mergedHistory = uniqueByKey(primary.history, secondary.history, stable);
  if (stable(primary.history) !== stable(secondary.history)) mergedFields.push("history");

  if (primary.updated_at !== secondary.updated_at) mergedFields.push("updated_at");

  const merged = {
    ...primary,
    source: mergedSource,
    amended_by: mergedAmendedBy,
    approvals: mergedApprovals,
    history: mergedHistory,
    updated_at: now,
  };
  return { conflicts: [], merged, mergedFields };
}

/** Build a short side summary for refusal details so humans/agents see what each side holds. */
// governs: B-2d94f13b
function sideSummary(record, label) {
  return {
    label: label ?? null,
    id: record.id,
    status: record.status,
    statement: record.statement,
    updated_at: record.updated_at,
  };
}

/** Collect all goal IDs named in a behavior snapshot so goal documents can be kept in sync. */
// governs: B-2d94f13b
function behaviorGoalIds(record) {
  return [
    ...(record.source?.goal_id ? [record.source.goal_id] : []),
    ...(record.defect?.goal_id ? [record.defect.goal_id] : []),
    ...(record.last_amended?.goal_id ? [record.last_amended.goal_id] : []),
    ...(record.amended_by ?? []),
    ...(record.conflicts ?? []).map((entry) => entry.goal_id).filter(Boolean),
    ...(record.resolved_conflicts ?? []).flatMap((entry) => [entry.goal_id, entry.resolved_by_goal]).filter(Boolean),
  ];
}

/**
 * Try to load a valid `%O` base record from reconstructed diff3 hunks or git index stage `:1:<relPath>`.
 * Returns null when no valid base is available (2-way fallback).
 */
// governs: B-2d94f13b, B-4a415a3b
function resolveMergeBase(context, { schemaName, targetId, relPath, parsedBaseText }) {
  const tryParseValid = (text) => {
    if (typeof text !== "string" || !text.trim()) return null;
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    if (parsed.id !== targetId) return null;
    if (validateAgainst(context.processRoot, schemaName, parsed, "base").length) return null;
    return parsed;
  };
  const fromHunks = tryParseValid(parsedBaseText);
  if (fromHunks) return fromHunks;
  const stageOne = runGit(context.workspace, ["show", `:1:./${relPath}`], { trim: false });
  if (stageOne.ok) return tryParseValid(stageOne.stdout);
  return null;
}

/**
 * Plan reconciliation for either a behavior or an outcome record file.
 * Uses true 3-way merge when diff3 base hunks or git stage `:1:` provide a valid `%O` base,
 * falling back to 2-way diffs when no base exists.
 */
// governs: B-2d94f13b, B-4a415a3b
export function planRecordReconcile(context, { kind, targetId, selectFrom, approvedRaw, dryRunExcused }) {
  const isBehavior = kind === "behavior";
  const schemaName = isBehavior ? "behavior.schema.json" : "outcome.schema.json";
  const filePath = isBehavior ? paths.behavior(context.workspace, targetId) : paths.outcome(context.workspace, targetId);
  if (!existsSync(filePath)) {
    fail("unreadable_state", `${targetId} file does not exist`, { id: targetId });
  }
  const relPath = slashPath(relative(context.workspace, filePath));
  const raw = readText(filePath);
  const parsed = parseConflictedRecordText(raw, relPath);

  if (!parsed.conflicted) {
    let single;
    try {
      single = JSON.parse(raw);
    } catch (error) {
      fail("unreadable_state", `${relPath} is not valid JSON and contains no git conflict markers: ${error.message}`, {
        path: relPath, parser_message: error.message,
      });
    }
    validateRecordSide(context.processRoot, schemaName, single, targetId, relPath);
    return { status: "not_needed", path: relPath, record: single };
  }

  const ours = parseConflictSideJson(parsed.oursText, "ours", parsed.labels.ours, relPath);
  const theirs = parseConflictSideJson(parsed.theirsText, "theirs", parsed.labels.theirs, relPath);
  validateRecordSide(context.processRoot, schemaName, ours, targetId, `${relPath} (ours)`);
  validateRecordSide(context.processRoot, schemaName, theirs, targetId, `${relPath} (theirs)`);
  const base = resolveMergeBase(context, { schemaName, targetId, relPath, parsedBaseText: parsed.baseText });
  const selection = resolveSideSelection(selectFrom, parsed.labels);
  const affectedByPaths = isBehavior
    ? goalsAffectedByBehavior(context.workspace, targetId, [...(ours.applies_to ?? []), ...(theirs.applies_to ?? [])]).goals
    : [];
  const alsoGoalIds = isBehavior
    ? uniqueStrings(uniqueStrings(behaviorGoalIds(ours), behaviorGoalIds(theirs)), affectedByPaths)
    : [];

  const primarySide = selection?.side ?? "ours";
  const primary = primarySide === "ours" ? ours : theirs;
  const secondary = primarySide === "ours" ? theirs : ours;

  let conflictingFields;
  let mergedFields;
  let mergedRecord;
  if (base) {
    const merged3Way = isBehavior
      ? mergeBehavior3Way(base, primary, secondary, { now: context.now })
      : mergeOutcome3Way(base, primary, secondary, { now: context.now });
    conflictingFields = merged3Way.conflicts;
    mergedFields = merged3Way.mergedFields;
    mergedRecord = merged3Way.merged;
  } else {
    const substantiveFields = isBehavior ? BEHAVIOR_SUBSTANTIVE_FIELDS : OUTCOME_SUBSTANTIVE_FIELDS;
    const substantiveDiffs = findSubstantiveDiffs(ours, theirs, substantiveFields);
    const additive = isBehavior
      ? tryMergeBehaviorAdditive(primary, secondary, context.now)
      : tryMergeOutcomeAdditive(primary, secondary, context.now);
    conflictingFields = [...new Set([...substantiveDiffs, ...additive.conflicts])];
    mergedFields = additive.mergedFields;
    mergedRecord = additive.merged;
  }

  if (conflictingFields.length === 0) {
    const approver = resolveReconcileApproval({
      approvedRaw,
      actor: context.actor,
      dryRunExcused,
      requireApproval: false,
    });
    validateRecordSide(context.processRoot, schemaName, mergedRecord, targetId, `${relPath} (merged)`);
    return {
      status: "auto_merged",
      path: relPath,
      labels: parsed.labels,
      selectedSide: primarySide,
      selectedLabel: selection ? selection.label : parsed.labels[primarySide],
      conflictingFields: [],
      mergedFields,
      approver,
      alsoGoalIds,
      record: mergedRecord,
    };
  }

  if (selection === null) {
    return {
      status: "forked",
      path: relPath,
      labels: parsed.labels,
      conflictingFields,
      sides: {
        ours: sideSummary(ours, parsed.labels.ours),
        theirs: sideSummary(theirs, parsed.labels.theirs),
      },
    };
  }

  const approver = resolveReconcileApproval({
    approvedRaw,
    actor: context.actor,
    dryRunExcused,
    requireApproval: true,
  });
  const chosen = { ...primary, updated_at: context.now };
  validateRecordSide(context.processRoot, schemaName, chosen, targetId, `${relPath} (${selection.side})`);
  return {
    status: "selected",
    path: relPath,
    labels: parsed.labels,
    selectedSide: selection.side,
    selectedLabel: selection.label,
    conflictingFields,
    mergedFields: [],
    approver,
    alsoGoalIds,
    record: chosen,
  };
}

/** Pick the newer of two RFC 3339 timestamps, breaking ties or unreadable values in favor of `primary`. */
// governs: B-2d94f13b, B-631fc0a0
function newerTimestamp(primary, secondary) {
  const order = compareInstants(primary, secondary);
  return order !== null && order < 0 ? secondary : primary;
}

/** 3-way set merge against `%O`: preserve deliberate removals relative to `base` and union disjoint additions. */
// governs: B-2d94f13b, B-631fc0a0
export function mergeSet3Way(baseList = [], oursList = [], theirsList = []) {
  const baseSet = new Set(baseList);
  const oursSet = new Set(oursList);
  const theirsSet = new Set(theirsList);
  const keptFromOurs = oursList.filter((item) => !(baseSet.has(item) && !theirsSet.has(item)));
  const addedFromTheirs = theirsList.filter((item) => !oursSet.has(item) && !baseSet.has(item));
  return uniqueStrings(keptFromOurs, addedFromTheirs);
}

/** 3-way merge for behavior `file_grain` keyed by `entry.path`, refusing remove-vs-edit and concurrent-edit conflicts. */
// governs: B-2d94f13b, B-631fc0a0
export function mergeFileGrain3Way(baseGrain, oursGrain, theirsGrain) {
  if (baseGrain === undefined && oursGrain === undefined && theirsGrain === undefined) {
    return { conflicts: [], file_grain: undefined };
  }
  const baseMap = new Map((baseGrain ?? []).map((entry) => [entry.path, entry.why]));
  const oursList = oursGrain ?? [];
  const theirsList = theirsGrain ?? [];
  const oursMap = new Map(oursList.map((entry) => [entry.path, entry.why]));
  const theirsMap = new Map(theirsList.map((entry) => [entry.path, entry.why]));
  const combined = [];
  const seen = new Set();

  for (const entry of oursList) {
    const { path, why: oWhy } = entry;
    seen.add(path);
    if (theirsMap.has(path)) {
      const tWhy = theirsMap.get(path);
      if (oWhy === tWhy) {
        combined.push({ path, why: oWhy });
      } else if (baseMap.has(path)) {
        const bWhy = baseMap.get(path);
        if (oWhy === bWhy) combined.push({ path, why: tWhy });
        else if (tWhy === bWhy) combined.push({ path, why: oWhy });
        else return { conflicts: ["file_grain"], file_grain: undefined };
      } else {
        return { conflicts: ["file_grain"], file_grain: undefined };
      }
    } else if (!baseMap.has(path)) {
      combined.push({ path, why: oWhy });
    } else if (oWhy !== baseMap.get(path)) {
      return { conflicts: ["file_grain"], file_grain: undefined };
    }
  }

  for (const entry of theirsList) {
    const { path, why: tWhy } = entry;
    if (seen.has(path)) continue;
    if (!baseMap.has(path)) {
      combined.push({ path, why: tWhy });
    } else if (tWhy !== baseMap.get(path)) {
      return { conflicts: ["file_grain"], file_grain: undefined };
    }
  }

  return { conflicts: [], file_grain: combined };
}

/** Whether `side[field]` differs from `base[field]` under canonical serialization. */
// governs: B-2d94f13b, B-631fc0a0
function fieldChangedFromBase(base, side, field) {
  return stable(side[field] ?? null) !== stable(base[field] ?? null);
}

/** Per-field 3-way resolution against `%O` (`base`) for substantive record fields. */
// governs: B-2d94f13b, B-631fc0a0
function resolveFields3Way(base, primary, secondary, fields) {
  const conflicts = [];
  const mergedFields = [];
  const resolved = {};
  for (const field of fields) {
    const pChanged = fieldChangedFromBase(base, primary, field);
    const sChanged = fieldChangedFromBase(base, secondary, field);
    if (!pChanged && !sChanged) {
      if (primary[field] !== undefined) resolved[field] = primary[field];
    } else if (!pChanged && sChanged) {
      if (secondary[field] !== undefined) resolved[field] = secondary[field];
      mergedFields.push(field);
    } else if (pChanged && !sChanged) {
      if (primary[field] !== undefined) resolved[field] = primary[field];
      mergedFields.push(field);
    } else if (stable(primary[field] ?? null) === stable(secondary[field] ?? null)) {
      if (primary[field] !== undefined) resolved[field] = primary[field];
    } else {
      conflicts.push(field);
    }
  }
  return { resolved, conflicts, mergedFields };
}

/** Enforce Guard 1: `status`/`retired` edits on one side cannot auto-merge with semantic edits on the other. */
// governs: B-2d94f13b, B-631fc0a0
function applyStatusSemanticGuard(base, primary, secondary, semanticFields, conflicts) {
  const check = (statusSide, otherSide) => {
    const statusEdited = fieldChangedFromBase(base, statusSide, "status") || fieldChangedFromBase(base, statusSide, "retired");
    if (!statusEdited) return;
    const otherSemantic = semanticFields.filter((field) => fieldChangedFromBase(base, otherSide, field));
    if (!otherSemantic.length) return;
    if (fieldChangedFromBase(base, statusSide, "status")) conflicts.add("status");
    if (fieldChangedFromBase(base, statusSide, "retired")) conflicts.add("retired");
    for (const field of otherSemantic) conflicts.add(field);
  };
  check(primary, secondary);
  check(secondary, primary);
}

/** Link kind of a behavior record (`supports`, `plumbing`, or `null` when unlinked). */
// governs: B-2d94f13b, B-631fc0a0
function behaviorLinkKind(record) {
  if (Array.isArray(record.supports) && record.supports.length > 0) return "supports";
  if (record.plumbing) return "plumbing";
  return null;
}

/**
 * True 3-way merge for behavior records against `%O` (`base`) with per-field deltas,
 * convergence when one branch strips legacy `verified`, and cross-field incompatibility guards.
 */
// governs: B-2d94f13b, B-631fc0a0
export function mergeBehavior3Way(base, primary, secondary, { now } = {}) {
  const resolveNow = now ?? newerTimestamp(primary.updated_at, secondary.updated_at);
  const merged = { ...primary, updated_at: resolveNow };
  const conflicts = new Set();
  const mergedFields = new Set();

  const sub = resolveFields3Way(base, primary, secondary, BEHAVIOR_SUBSTANTIVE_FIELDS);
  for (const field of BEHAVIOR_SUBSTANTIVE_FIELDS) {
    if (Object.hasOwn(sub.resolved, field)) merged[field] = sub.resolved[field];
    else delete merged[field];
  }
  for (const field of sub.conflicts) conflicts.add(field);
  for (const field of sub.mergedFields) mergedFields.add(field);

  const pVerChanged = fieldChangedFromBase(base, primary, "verified");
  const sVerChanged = fieldChangedFromBase(base, secondary, "verified");
  if (!pVerChanged && sVerChanged) {
    if (secondary.verified !== undefined) merged.verified = secondary.verified;
    else delete merged.verified;
    mergedFields.add("verified");
  } else if (pVerChanged && !sVerChanged) {
    if (primary.verified !== undefined) merged.verified = primary.verified;
    else delete merged.verified;
    mergedFields.add("verified");
  } else if (pVerChanged && sVerChanged && stable(primary.verified ?? null) !== stable(secondary.verified ?? null)) {
    const instantOrder = isPlainVerified(primary.verified)
      && isPlainVerified(secondary.verified)
      && primary.verified.fingerprint === secondary.verified.fingerprint
      ? compareInstants(primary.verified.at, secondary.verified.at)
      : null;
    if (instantOrder !== null) {
      merged.verified = instantOrder < 0 ? secondary.verified : primary.verified;
      mergedFields.add("verified");
    } else {
      conflicts.add("verified");
    }
  }

  const mergedAppliesTo = mergeSet3Way(base.applies_to ?? [], primary.applies_to ?? [], secondary.applies_to ?? []);
  merged.applies_to = mergedAppliesTo;
  if (stable(primary.applies_to ?? []) !== stable(secondary.applies_to ?? [])
    || stable(mergedAppliesTo) !== stable(primary.applies_to ?? [])) {
    mergedFields.add("applies_to");
  }

  if (base.amended_by !== undefined || primary.amended_by !== undefined || secondary.amended_by !== undefined) {
    const mergedAmendedBy = mergeSet3Way(base.amended_by ?? [], primary.amended_by ?? [], secondary.amended_by ?? []);
    if (stable(primary.amended_by ?? []) !== stable(secondary.amended_by ?? [])
      || stable(mergedAmendedBy) !== stable(primary.amended_by ?? [])) {
      mergedFields.add("amended_by");
    }
    if (mergedAmendedBy.length || primary.amended_by !== undefined || secondary.amended_by !== undefined) {
      merged.amended_by = mergedAmendedBy;
    } else {
      delete merged.amended_by;
    }
  }

  const grain = mergeFileGrain3Way(base.file_grain, primary.file_grain, secondary.file_grain);
  for (const field of grain.conflicts) conflicts.add(field);
  if (!grain.conflicts.length) {
    if (grain.file_grain !== undefined && grain.file_grain.length > 0) merged.file_grain = grain.file_grain;
    else delete merged.file_grain;
    if (stable(primary.file_grain ?? null) !== stable(secondary.file_grain ?? null)) mergedFields.add("file_grain");
  }

  if (base.reclassified !== undefined || primary.reclassified !== undefined || secondary.reclassified !== undefined) {
    const pRecChanged = fieldChangedFromBase(base, primary, "reclassified");
    const sRecChanged = fieldChangedFromBase(base, secondary, "reclassified");
    if (!pRecChanged && sRecChanged) {
      if (secondary.reclassified !== undefined) merged.reclassified = secondary.reclassified;
      else delete merged.reclassified;
    } else if (pRecChanged && !sRecChanged) {
      if (primary.reclassified !== undefined) merged.reclassified = primary.reclassified;
      else delete merged.reclassified;
    } else {
      const combinedReclass = uniqueByKey(primary.reclassified ?? [], secondary.reclassified ?? [], stable);
      if (combinedReclass.length || primary.reclassified !== undefined) merged.reclassified = combinedReclass;
      else delete merged.reclassified;
    }
    if (stable(primary.reclassified ?? null) !== stable(secondary.reclassified ?? null)) mergedFields.add("reclassified");
  }

  const pConfChanged = fieldChangedFromBase(base, primary, "conflicts") || fieldChangedFromBase(base, primary, "resolved_conflicts");
  const sConfChanged = fieldChangedFromBase(base, secondary, "conflicts") || fieldChangedFromBase(base, secondary, "resolved_conflicts");
  if (!pConfChanged && sConfChanged) {
    if (secondary.conflicts !== undefined) merged.conflicts = secondary.conflicts;
    else delete merged.conflicts;
    if (secondary.resolved_conflicts !== undefined) merged.resolved_conflicts = secondary.resolved_conflicts;
    else delete merged.resolved_conflicts;
  } else if (pConfChanged && !sConfChanged) {
    if (primary.conflicts !== undefined) merged.conflicts = primary.conflicts;
    else delete merged.conflicts;
    if (primary.resolved_conflicts !== undefined) merged.resolved_conflicts = primary.resolved_conflicts;
    else delete merged.resolved_conflicts;
  } else if (pConfChanged && sConfChanged) {
    const conflictMerge = mergeBehaviorConflictArrays(primary, secondary);
    for (const field of conflictMerge.conflicts) conflicts.add(field);
    if (!conflictMerge.conflicts.length) {
      if (conflictMerge.hasConflicts) merged.conflicts = conflictMerge.nextConflicts;
      else delete merged.conflicts;
      if (conflictMerge.hasResolved) merged.resolved_conflicts = conflictMerge.nextResolved;
      else delete merged.resolved_conflicts;
    }
  }
  if (stable(primary.conflicts ?? null) !== stable(secondary.conflicts ?? null)) mergedFields.add("conflicts");
  if (stable(primary.resolved_conflicts ?? null) !== stable(secondary.resolved_conflicts ?? null)) mergedFields.add("resolved_conflicts");

  if (primary.last_amended !== undefined || secondary.last_amended !== undefined) {
    const pLastChanged = fieldChangedFromBase(base, primary, "last_amended");
    const sLastChanged = fieldChangedFromBase(base, secondary, "last_amended");
    if (!pLastChanged && sLastChanged) {
      if (secondary.last_amended !== undefined) merged.last_amended = secondary.last_amended;
      else delete merged.last_amended;
    } else if (pLastChanged && !sLastChanged) {
      if (primary.last_amended !== undefined) merged.last_amended = primary.last_amended;
      else delete merged.last_amended;
    } else {
      merged.last_amended = newerStamped(primary.last_amended, secondary.last_amended);
    }
    if (stable(primary.last_amended ?? null) !== stable(secondary.last_amended ?? null)) mergedFields.add("last_amended");
  }

  if (primary.updated_at !== secondary.updated_at) mergedFields.add("updated_at");

  // Cross-field guard 1: status/retired vs semantic fields.
  applyStatusSemanticGuard(base, primary, secondary, BEHAVIOR_GUARD1_SEMANTIC_FIELDS, conflicts);
  // Cross-field guard 2: statement vs acknowledged/verified.
  const checkStatementAckGuard = (stmtSide, ackSide) => {
    if (!fieldChangedFromBase(base, stmtSide, "statement")) return;
    const ackEdited = fieldChangedFromBase(base, ackSide, "acknowledged") || fieldChangedFromBase(base, ackSide, "verified");
    if (!ackEdited) return;
    conflicts.add("statement");
    if (fieldChangedFromBase(base, ackSide, "acknowledged")) conflicts.add("acknowledged");
    if (fieldChangedFromBase(base, ackSide, "verified")) conflicts.add("verified");
  };
  checkStatementAckGuard(primary, secondary);
  checkStatementAckGuard(secondary, primary);
  // Cross-field guard 3: switching link kind (supports vs plumbing) vs modifying either link field.
  const bLink = behaviorLinkKind(base);
  const pSwitchedLink = behaviorLinkKind(primary) !== bLink;
  const sSwitchedLink = behaviorLinkKind(secondary) !== bLink;
  const pModLink = fieldChangedFromBase(base, primary, "supports") || fieldChangedFromBase(base, primary, "plumbing");
  const sModLink = fieldChangedFromBase(base, secondary, "supports") || fieldChangedFromBase(base, secondary, "plumbing");
  if ((pSwitchedLink && sModLink) || (sSwitchedLink && pModLink)) {
    if (fieldChangedFromBase(base, primary, "supports") || fieldChangedFromBase(base, secondary, "supports")) conflicts.add("supports");
    if (fieldChangedFromBase(base, primary, "plumbing") || fieldChangedFromBase(base, secondary, "plumbing")) conflicts.add("plumbing");
  }

  return { conflicts: [...conflicts], merged, mergedFields: [...mergedFields] };
}

/**
 * True 3-way merge for outcome records against `%O` (`base`) preserving deliberate removals
 * on set-based provenance arrays and enforcing status/retired vs semantic cross-field guards.
 */
// governs: B-2d94f13b, B-631fc0a0
export function mergeOutcome3Way(base, primary, secondary, { now } = {}) {
  const resolveNow = now ?? newerTimestamp(primary.updated_at, secondary.updated_at);
  const merged = { ...primary, updated_at: resolveNow };
  const conflicts = new Set();
  const mergedFields = new Set();

  const sub = resolveFields3Way(base, primary, secondary, OUTCOME_SUBSTANTIVE_FIELDS);
  for (const field of OUTCOME_SUBSTANTIVE_FIELDS) {
    if (Object.hasOwn(sub.resolved, field)) merged[field] = sub.resolved[field];
    else delete merged[field];
  }
  for (const field of sub.conflicts) conflicts.add(field);
  for (const field of sub.mergedFields) mergedFields.add(field);

  const mergedSource = {
    goal_ids: mergeSet3Way(base.source?.goal_ids ?? [], primary.source.goal_ids, secondary.source.goal_ids),
    idea_ids: mergeSet3Way(base.source?.idea_ids ?? [], primary.source.idea_ids, secondary.source.idea_ids),
    plans: mergeSet3Way(base.source?.plans ?? [], primary.source.plans, secondary.source.plans),
  };
  merged.source = mergedSource;
  if (stable(primary.source) !== stable(secondary.source) || stable(mergedSource) !== stable(primary.source)) {
    mergedFields.add("source");
  }

  const mergedAmendedBy = mergeSet3Way(base.amended_by ?? [], primary.amended_by, secondary.amended_by);
  merged.amended_by = mergedAmendedBy;
  if (stable(primary.amended_by) !== stable(secondary.amended_by) || stable(mergedAmendedBy) !== stable(primary.amended_by)) {
    mergedFields.add("amended_by");
  }

  const mergedApprovals = uniqueByKey(primary.approvals, secondary.approvals, stable);
  merged.approvals = mergedApprovals;
  if (stable(primary.approvals) !== stable(secondary.approvals)) mergedFields.add("approvals");

  const mergedHistory = uniqueByKey(primary.history, secondary.history, stable);
  merged.history = mergedHistory;
  if (stable(primary.history) !== stable(secondary.history)) mergedFields.add("history");

  if (primary.updated_at !== secondary.updated_at) mergedFields.add("updated_at");

  // Cross-field guard 1: status/retired vs statement/area_id.
  applyStatusSemanticGuard(base, primary, secondary, OUTCOME_GUARD1_SEMANTIC_FIELDS, conflicts);

  return { conflicts: [...conflicts], merged, mergedFields: [...mergedFields] };
}

/** Build the shared metadata payload fields returned by `behavior reconcile` and `outcome reconcile`. */
// governs: B-2d94f13b
export function recordReconcilePayload(kind, targetId, plan, changes) {
  return {
    [`${kind}_id`]: targetId,
    path: plan.path,
    resolution: plan.status,
    selected: plan.selectedSide,
    ...(plan.selectedLabel ? { selected_label: plan.selectedLabel } : {}),
    labels: plan.labels,
    conflicting_fields: plan.conflictingFields,
    merged_fields: plan.mergedFields,
    ...(plan.approver ? { approved_by: plan.approver } : {}),
    changes,
  };
}
