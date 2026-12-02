// Process designer: Rodney Willis
// Behavior catalog query, capture, amend, remove, defect, conflict, and acknowledge handlers.
import { extname, join, resolve, sep } from "node:path";
import { lstatSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import {
  ControllerError, conflictMarkerLine, existsSync, fail, hashId, loadEvents, paths, readJson, readText, relative, slashPath, stable, withinRoot, writeTextAtomic,
} from "../lib/core.mjs";
import { compareTimestamps } from "../lib/timestamp.mjs";
import { validateAgainst } from "../lib/schema.mjs";
import { runGit } from "../lib/refstore.mjs";
import {
  behaviorCatalog, behaviorReadFailure, goalsAffectedByBehavior, goalsPreservingBehavior, listGoals, pathMatches, readBehavior, readBehaviorVerifications, readableBehaviors, regressionFindingsAgainst,
} from "../lib/audit.mjs";
import { currentHead, staleFlag } from "../lib/staleness.mjs";
import { splitDeclarations } from "../lib/declarations.mjs";
import {
  LINK_REASON_MINIMUM, behaviorLink, decidingOutcomes, firstLine, outcomeEnabled, readableAreas, readableOutcomes,
} from "../lib/outcomes.mjs";
import {
  CONFLICT_KINDS, CONFLICT_REPORT_MINIMUM, openConflictCounterparts, openConflictWith, resolvePair, withConflict, writeAllOrNone, writeBothOrNeither,
} from "../lib/conflicts.mjs";
import { unreadableGoals } from "../lib/goal-snapshot.mjs";
import {
  DRY_RUN_APPROVER, GoalTx, applyScopedProposal, approvalExcusedByDryRun, approvalOrAgentDecision, bool, carryingSourcesOrRefuse, commands, deduplicateUnreadableGoals, define, getGoalWriteLock, linkableOutcome, many, one, oneOf, optionalValue, refreshGoalDocuments, required, requiredBehaviorId, resolveBehavior, resolveGoal, resolveGoalId, resolveOutcomeId, rewriteAffectedGoalDocuments, writeBehavior, writeCarriedSources,
} from "./_runtime.mjs";
import { planRecordReconcile, recordReconcilePayload } from "../lib/reconcile-records.mjs";
import {
  filesNamingBehavior, loadBehavior, validBehavior, workingTreeDeclarationsDigest,
} from "../lib/behavior-gates.mjs";
import {
  JS_TS_EXTENSIONS, appliesToEntryForm, behaviorReferenceSites, behaviorUnanchoredViolations, fileAnchorIds, listTrackedOrUnignoredFiles, literalRelocatePath, normalizeStoredLiteralPath, readTestPaths, resolveAppliesTo, testPathMatcher,
} from "../lib/anchors.mjs";
import { isDistributionPath, repoKind } from "../lib/bundle.mjs";
import { readRegistry } from "../lib/test-registry.mjs";
import { readTestsConfig, repositoryRevision } from "../lib/testruns.mjs";

/**
 * `--approved-by` on a conflict command is refused (CON-0002): a person's
 * authorization cannot stand in for a resolution, and a disagreement about
 * what the application should do goes through `decide request`. Called by
 * `report-conflict` and by the `--resolves-conflict` doors of `amend` and
 * `report-defect`; `behavior remove` keeps its own `--approved-by`, which
 * authorizes the RETIREMENT and never the resolution, which still needs `--goal`.
 */
// governs: B-19479a64, B-b245d03c
function refuseApprovalAsResolution(context, command) {
  if (!context.flags.has("approved-by")) return;
  fail("approval_not_a_resolution", `${command} does not accept --approved-by: a conflict is resolved by amending the wrong record, reporting a defect against the code, or retiring the duplicate, each under --goal; a disagreement about intent goes through decide request`, { flag: "approved-by", command });
}

/**
 * `--group` is deprecated (plan Decision 5): outcome links replace behavior
 * groups, so no command writes or filters by one. Refused by name, pointing
 * at what replaced it, rather than silently ignored.
 */
// governs: B-22b90412
function refuseGroupFlag(context, command) {
  if (!context.flags.has("group")) return;
  const replacement = command === "behaviors" ? "--outcome" : "--supports or --plumbing-protects";
  fail("group_deprecated", `--group is deprecated: behaviors are grouped by the outcomes they support; use ${replacement}`, {
    flag: "--group", replacement,
  });
}

/**
 * The outcome link a capture or amend names: `--supports O…` (repeatable), or
 * `--plumbing-protects O --plumbing-reason R` together. Returns null when
 * neither was given, otherwise `{ kind, fields }` ready to merge onto the
 * record. Both forms at once refuse `supports_and_plumbing`; one plumbing flag
 * without the other refuses `plumbing_incomplete`; a plumbing reason under
 * twenty characters refuses `invalid_value`.
 */
// governs: B-5e88eb74
function outcomeLinkFlags(context) {
  const supportsGiven = many(context.flags, "supports");
  const protectsGiven = optionalValue(context.flags, "plumbing-protects");
  const reasonGiven = optionalValue(context.flags, "plumbing-reason");
  const plumbingGiven = protectsGiven !== null || reasonGiven !== null;
  if (supportsGiven.length && plumbingGiven) {
    fail("supports_and_plumbing", "a behavior either supports outcomes or is plumbing protecting one, never both", {
      flags: ["--supports", "--plumbing-protects", "--plumbing-reason"],
    });
  }
  if (plumbingGiven && (protectsGiven === null || reasonGiven === null)) {
    fail("plumbing_incomplete", "plumbing names both the outcome it protects (--plumbing-protects) and why (--plumbing-reason)", {
      missing: protectsGiven === null ? "--plumbing-protects" : "--plumbing-reason",
    });
  }
  // A write that resolves an outcome id decides against the whole catalog:
  // an unreadable outcome or area file refuses rather than being skipped.
  if (supportsGiven.length || plumbingGiven) decidingOutcomes(context.workspace);
  if (supportsGiven.length) {
    return { kind: "supports", fields: { supports: [...new Set(supportsGiven.map((given) => linkableOutcome(context, String(given))))] } };
  }
  if (!plumbingGiven) return null;
  const reason = String(reasonGiven).trim();
  if (reason.length < LINK_REASON_MINIMUM) {
    fail("invalid_value", `--plumbing-reason must be at least ${LINK_REASON_MINIMUM} characters`, { flag: "--plumbing-reason", minimum: LINK_REASON_MINIMUM });
  }
  return { kind: "plumbing", fields: { plumbing: { protects: linkableOutcome(context, String(protectsGiven)), reason } } };
}


/** `file_grain`'s `why` has to be a sentence, the same bar `--unaffected` sets. */
// governs: B-cb8717b7
const FILE_GRAIN_REASON_MINIMUM = 20;

/**
 * `--file-grain '<path>|<why>'` (S8), parsed the same way `--unaffected` is:
 * the first `|` splits path from reason, and the reason must survive trimming
 * at `FILE_GRAIN_REASON_MINIMUM` characters. Unlike `--unaffected`, a missing
 * `|` or a short `why` both refuse `invalid_value` — this records a fact about
 * a file, not a waiver of a behavior reference `resolveBehavior` might also
 * have something to say about.
 */
// governs: B-cb8717b7
function parseFileGrainFlag(context) {
  return many(context.flags, "file-grain").map((given) => {
    const raw = String(given);
    const separator = raw.indexOf("|");
    if (separator === -1) {
      fail("invalid_value", `--file-grain ${raw} names a path and no reason; pass "<path>|<why>"`, {
        given: raw, minimum: FILE_GRAIN_REASON_MINIMUM,
      });
    }
    const path = raw.slice(0, separator).trim();
    if (!path) {
      fail("invalid_value", `--file-grain ${raw} states no path before the "|"`, { given: raw });
    }
    const why = raw.slice(separator + 1).trim();
    if (why.length < FILE_GRAIN_REASON_MINIMUM) {
      fail("invalid_value", `--file-grain ${path} states ${why.length} characters of reason; at least ${FILE_GRAIN_REASON_MINIMUM} are needed`, {
        path, why, minimum: FILE_GRAIN_REASON_MINIMUM,
      });
    }
    return { path, why };
  });
}

/**
 * The behavior-side mirror of `commitOrRollbackSources`: the receiving write
 * here is a behavior file, not a GoalTx commit, but the guarantee is the
 * same -- if it fails after `writeCarriedSources` already resolved every
 * finding carried to this behavior, those resolutions are rolled back too,
 * so a defect that never actually closed does not leave findings permanently
 * ahead of it. Same honesty requirement as `commitOrRollbackSources`: a
 * rollback that cannot fully restore every source says so precisely,
 * instead of asserting an undo it cannot guarantee.
 */
// governs: B-df169aee, B-7a5f84b4
function writeBehaviorOrRollbackSources(context, behavior, sourcesWritten) {
  try {
    writeBehavior(context, behavior);
  } catch (error) {
    const rolledBack = sourcesWritten.rollback();
    if (rolledBack.unrestored.length) {
      fail("carried_rollback_incomplete", `${behavior.id} could not be written after resolving what it carried: ${error.message}; the rollback could not fully restore every source -- see details.unrestored`, {
        behavior_id: behavior.id, error: error.message, restored: rolledBack.restored, unrestored: rolledBack.unrestored,
      });
    }
    fail("carried_close_failed", `${behavior.id} could not be written after resolving what it carried: ${error.message}; every source has been rolled back`, {
      behavior_id: behavior.id, error: error.message, rolled_back: rolledBack.restored,
    });
  }
}

/**
 * `writeBehaviorOrRollbackSources` for a receiving behavior written together
 * with its conflict counterparts -- `behavior amend --resolves-conflict`
 * (`writeBothOrNeither`) and `behavior remove` (`writeAllOrNone`). The
 * counterpart writes follow the receiving write, so they sit inside the same
 * carried-source rollback: whatever `writeRecords` throws, the carried
 * findings follow the receiving record. When that record was restored (or
 * never written), its defect is still open, so every source
 * `writeCarriedSources` wrote is rolled back and the refusal keeps its own
 * code with `rolled_back` naming them; a rollback that cannot restore every
 * source refuses `carried_rollback_incomplete` instead, `cause` naming the
 * refusal it interrupted. When the receiving record itself could not be
 * restored it is on disk with its defect cleared (or retired), and the
 * findings it resolved stay resolved with it -- rolling them back would
 * strand them carried to a behavior no `--resolves-defect` can reach -- and
 * the refusal says so in `carried_kept`.
 */
// governs: B-df169aee
function writeBehaviorsOrRollbackSources(context, behavior, sourcesWritten, writeRecords) {
  try {
    writeRecords();
  } catch (error) {
    const ownPath = slashPath(relative(context.workspace, paths.behavior(context.workspace, behavior.id)));
    const coded = error instanceof ControllerError;
    if (coded && Array.isArray(error.details?.written) && error.details.written.includes(ownPath)) {
      throw new ControllerError(error.code, `${error.message}; the carried findings stay resolved, matching ${ownPath}`, {
        ...error.details, carried_kept: sourcesWritten.affected,
      });
    }
    const rolledBack = sourcesWritten.rollback();
    if (rolledBack.unrestored.length) {
      fail("carried_rollback_incomplete", `${behavior.id} could not be written with its conflict counterparts after resolving what it carried: ${error.message}; the rollback could not fully restore every source -- see details.unrestored`, {
        behavior_id: behavior.id, error: error.message, ...(coded ? { cause: error.code, cause_details: error.details } : {}),
        restored: rolledBack.restored, unrestored: rolledBack.unrestored,
      });
    }
    if (coded) {
      throw new ControllerError(error.code, `${error.message}; every carried source has been rolled back`, { ...error.details, rolled_back: rolledBack.restored });
    }
    fail("carried_close_failed", `${behavior.id} could not be written after resolving what it carried: ${error.message}; every source has been rolled back`, {
      behavior_id: behavior.id, error: error.message, rolled_back: rolledBack.restored,
    });
  }
}

/** Every behavior entry in a `behaviorCatalog` group tree, in listing order. */
// governs: none
function catalogEntries(groups) {
  return groups.flatMap(function walk(group) {
    return [...(group.behaviors || []), ...(group.children || []).flatMap(walk)];
  });
}

/**
 * A behavior record as a command result shows it: everything on disk except
 * the deprecated `group`, which is preserved in the file for the later
 * removal sweep but never shown. Every command that returns a record passes
 * it through here.
 */
// governs: B-22b90412
function shownBehavior(record) {
  if (!record || typeof record !== "object") return record;
  const { group: _group, ...shown } = record;
  return shown;
}

/** An entry's outcome link as a listing row carries it: `supports` or `plumbing`, omitted when unlinked. */
// governs: B-b36ebd5b
function linkFields(entry) {
  return {
    ...(entry.supports && entry.supports.length ? { supports: entry.supports } : {}),
    ...(entry.plumbing ? { plumbing: entry.plumbing } : {}),
  };
}

/**
 * The `--applies-to` answer regrouped by what the behaviors are for:
 * `by_outcome` lists each outcome some behavior supports, ordered by area
 * then statement, with every supporter's id (a behavior supporting two
 * outcomes is listed under both); `plumbing` lists each protected outcome
 * with its plumbing behaviors; `unlinked` holds the rest. Their union is
 * exactly the entries given.
 */
// governs: B-b36ebd5b
function entriesByOutcome(workspace, entries) {
  const outcomes = new Map(readableOutcomes(workspace).records.map((record) => [record.id, record]));
  const areas = new Map(readableAreas(workspace).records.map((record) => [record.id, record]));
  const supported = new Map();
  const protectedBy = new Map();
  const unlinked = [];
  for (const entry of entries) {
    const link = behaviorLink(entry);
    if (link.kind === "supports") {
      for (const outcomeId of link.ids) {
        if (!supported.has(outcomeId)) supported.set(outcomeId, []);
        supported.get(outcomeId).push(entry.id);
      }
    } else if (link.kind === "plumbing") {
      if (!protectedBy.has(link.ids[0])) protectedBy.set(link.ids[0], []);
      protectedBy.get(link.ids[0]).push(entry.id);
    } else {
      unlinked.push(entry.id);
    }
  }
  const byOutcome = [...supported.entries()].map(([outcomeId, behaviorIds]) => {
    const record = outcomes.get(outcomeId);
    return {
      outcome_id: outcomeId,
      statement: record ? record.statement : null,
      status: record ? record.status : null,
      area_id: record ? record.area_id : null,
      behavior_ids: behaviorIds,
    };
  });
  const areaName = (row) => (row.area_id ? (areas.get(row.area_id)?.name || row.area_id) : "￿");
  byOutcome.sort((a, b) => areaName(a).localeCompare(areaName(b)) || String(a.statement ?? a.outcome_id).localeCompare(String(b.statement ?? b.outcome_id)));
  return {
    by_outcome: byOutcome,
    plumbing: [...protectedBy.entries()].map(([protects, behaviorIds]) => ({ protects, behavior_ids: behaviorIds })),
    unlinked,
  };
}

/**
 * The newest run that scored each registry test, across every goal holding a
 * readable registry, keyed `file\ttitle`: `{ verdict, at, goal_id }`, where
 * `verdict` is the PASS or FAIL a run transition recorded. A transition with
 * no run, or one a run left PENDING, scored nothing. A registry the goal's
 * own events do not vouch for is skipped, never trusted.
 */
// governs: B-f7b0ea14, B-947c5e1e
/**
 * Candidate lookup names in `lastScoredRuns` for a registry entry's `identity`:
 * title, source line, or runner `listed_id` (Playwright `file:line`, pytest
 * `file::[Class::]fn[param]`, or Vitest `file::[Suite > ]title`).
 */
// governs: B-f7b0ea14, B-947c5e1e
export function registryEntryRunNames(identity, testsEntries) {
  if (typeof identity.title === "string") return [identity.title];
  const raw = typeof identity.listed_id === "string" ? identity.listed_id.trim() : "";
  if (raw) {
    const file = identity.file;
    if (raw.startsWith(`${file}:`) && !raw.includes("::")) {
      const line = raw.slice(file.length + 1);
      return /^\d+$/.test(line) ? [`#${line}`] : [];
    }
    if (raw.startsWith(`${file}::`)) {
      const rest = raw.slice(file.length + 2);
      const format = testsEntries.find((cfg) => cfg.list_format && pathMatches(cfg.pattern, file))?.list_format
        ?? (extname(file).toLowerCase() === ".py" ? "pytest-collect" : null);
      if (format === "pytest-collect") {
        const name = rest.replace(/\[.*$/s, "").split("::").at(-1).trim();
        return name ? [name] : [];
      }
      const names = rest ? [rest] : [];
      if (rest.includes(" > ")) {
        const leaf = rest.split(" > ").at(-1).trim();
        if (leaf && !names.includes(leaf)) names.push(leaf);
      }
      return names;
    }
    return [];
  }
  return typeof identity.line === "number" ? [`#${identity.line}`] : [];
}

/**
 * The newest recorded PASS or FAIL from any goal's test registry, keyed by
 * `file\tname` and `file\t#line`. `FAIL` wins exact-timestamp ties (such as a
 * parametrized test with passing and failing cases in the same run).
 */
// governs: B-f7b0ea14, B-947c5e1e
function lastScoredRuns(context) {
  const newest = new Map();
  let testsEntries = [];
  try { testsEntries = readTestsConfig(context.workspace, context.processRoot).entries; } catch { testsEntries = []; }
  for (const goalId of listGoals(context.workspace)) {
    if (!existsSync(paths.registry(context.workspace, goalId))) continue;
    const loaded = loadEvents(paths.goalEvents(context.workspace, goalId));
    if (loaded.errors.length) continue;
    const read = readRegistry(context.workspace, context.processRoot, goalId, loaded.events);
    if (read.state !== "available") continue;
    for (const entry of [...read.registry.entries, ...read.registry.removed]) {
      if (entry.identity.kind !== "test") continue;
      const names = registryEntryRunNames(entry.identity, testsEntries);
      if (!names.length) continue;
      const scored = entry.history.findLast((item) => item.run && (item.to === "PASS" || item.to === "FAIL"));
      if (!scored) continue;
      for (const name of names) {
        const key = `${entry.identity.file}\t${name}`;
        const held = newest.get(key);
        const cmp = held ? compareTimestamps(scored.at, held.at) : 1;
        if (!held || cmp > 0 || (cmp === 0 && scored.to === "FAIL" && held.verdict === "PASS")) {
          newest.set(key, { verdict: scored.to, at: scored.at, goal_id: goalId });
        }
      }
    }
  }
  return newest;
}

/**
 * One behavior's recorded changes, oldest first, read from every version of
 * its record git holds plus the working tree's when it differs from the
 * last commit (only the working tree's outside a git checkout). Each version
 * is compared with the one before it, and each difference is one entry
 * `{ event, at, goal_id, commit }`: `captured` (with `statement`), `amended`
 * (with the fields it `changed`, and `statement` when that was one),
 * `defect_reported`, `defect_report_corrected`, `defect_resolved`,
 * `verified`, `acknowledged`, `conflict_reported`, `conflict_resolved`,
 * `reclassified` and `retired`. `at` is the time the record itself stamped
 * the change, or the commit's time when it stamped none; `goal_id` is the
 * goal the record names for it, or null. A version that does not parse is
 * passed over rather than refused.
 */
// governs: B-f7b0ea14
function behaviorHistory(context, behaviorId) {
  const { workspace } = context;
  const path = slashPath(relative(workspace, paths.behavior(workspace, behaviorId)));
  const versions = [];
  const log = runGit(workspace, ["log", "--reverse", "--format=%H %cI", "--", path]);
  if (log.ok) {
    for (const line of log.stdout.split("\n").filter(Boolean)) {
      const [commit, committedAt] = line.split(" ");
      const shown = runGit(workspace, ["show", `${commit}:./${path}`], { trim: false });
      if (shown.ok) versions.push({ commit, committed_at: committedAt, text: shown.stdout });
    }
  }
  const current = existsSync(paths.behavior(workspace, behaviorId)) ? readFileSync(paths.behavior(workspace, behaviorId), "utf8") : null;
  if (current !== null && (!versions.length || versions.at(-1).text !== current)) versions.push({ commit: null, committed_at: null, text: current });
  const history = [];
  let before = null;
  for (const version of versions) {
    let record;
    try { record = JSON.parse(version.text); } catch { continue; }
    if (!record || typeof record !== "object" || Array.isArray(record)) continue;
    history.push(...recordChanges(before, record).map((change) => ({
      event: change.event, at: change.at ?? version.committed_at, goal_id: change.goal_id ?? null,
      ...(change.statement !== undefined ? { statement: change.statement } : {}),
      ...(change.changed ? { changed: change.changed } : {}),
      commit: version.commit,
    })));
    before = record;
  }
  const verificationEvents = (readBehaviorVerifications(workspace, { processRoot: context.processRoot }).byBehavior.get(behaviorId) ?? [])
    .map((entry) => ({
      event: "verified",
      at: entry.at,
      goal_id: entry.goal_id,
      commit: entry.commit,
    }));
  history.push(...verificationEvents);
  history.sort((a, b) => compareTimestamps(a.at, b.at));
  return history;
}

/**
 * `behaviors --behavior B --full`'s three detail keys, each omitted when it
 * has nothing to report: `anchors` and `verified_by` from the working tree's
 * `governs:` and `verifies:` comments, each test with the verdict and time of
 * the run that last scored it (`last_run`, null when none has), and
 * `history` from the record's versions.
 */
// governs: B-f7b0ea14
function behaviorDetail(context, behaviorId) {
  const testPaths = readTestPaths(context.workspace);
  const isTest = testPathMatcher(testPaths.error ? [] : testPaths.patterns);
  const sites = behaviorReferenceSites(context.workspace, filesNamingBehavior(context, behaviorId), behaviorId, { isTest });
  const runs = sites.verified_by.length ? lastScoredRuns(context) : new Map();
  const verifiedBy = sites.verified_by.map((site) => ({ ...site, last_run: runs.get(`${site.path}\t${site.test}`) ?? runs.get(`${site.path}\t#${site.line}`) ?? null }));
  const history = behaviorHistory(context, behaviorId);
  return {
    ...(sites.anchors.length ? { anchors: sites.anchors } : {}),
    ...(verifiedBy.length ? { verified_by: verifiedBy } : {}),
    ...(history.length ? { history } : {}),
  };
}

/** The fields an amend corrects, as `behaviorHistory` names them in `changed`. */
// governs: B-f7b0ea14
const AMENDED_FIELDS = ["statement", "applies_to", "supports", "plumbing", "file_grain", "superseded_by"];

/** What changed between two versions of one behavior record; see `behaviorHistory`. */
// governs: B-f7b0ea14
function recordChanges(before, after) {
  const same = (a, b) => stable(a ?? null) === stable(b ?? null);
  const list = (record, key) => (Array.isArray(record?.[key]) ? record[key] : []);
  const added = (key) => list(after, key).filter((item) => !list(before, key).some((old) => same(old, item)));
  // A record an amend stamped names its goal in `last_amended`; one written
  // before that stamp existed names it only when it was newly added to `amended_by`.
  const amendingGoal = after.last_amended && !same(before?.last_amended, after.last_amended)
    ? (typeof after.last_amended.goal_id === "string" ? after.last_amended.goal_id : null)
    : (added("amended_by").find((id) => typeof id === "string") ?? null);
  if (!before) {
    return [
      { event: "captured", at: after.created_at, goal_id: after.source?.goal_id, statement: after.statement },
      ...recordChanges({ created_at: after.created_at, source: after.source, statement: after.statement, applies_to: after.applies_to,
        supports: after.supports, plumbing: after.plumbing, file_grain: after.file_grain, amended_by: after.amended_by,
        last_amended: after.last_amended }, after),
    ];
  }
  const changes = [];
  const changed = AMENDED_FIELDS.filter((key) => !same(before[key], after[key]));
  if (changed.length || amendingGoal) {
    changes.push({ event: "amended", at: after.updated_at, goal_id: amendingGoal, changed,
      ...(changed.includes("statement") ? { statement: after.statement } : {}) });
  }
  if (after.defect && !before.defect) changes.push({ event: "defect_reported", at: after.defect.at, goal_id: after.defect.goal_id });
  else if (after.defect && !same(before.defect, after.defect)) changes.push({ event: "defect_report_corrected", at: after.updated_at, goal_id: amendingGoal ?? after.defect.goal_id });
  else if (!after.defect && before.defect) changes.push({ event: "defect_resolved", at: after.updated_at, goal_id: amendingGoal });
  if (after.verified && !same(before.verified, after.verified)) changes.push({ event: "verified", at: after.verified.at, goal_id: after.verified.goal_id });
  if (after.acknowledged && !same(before.acknowledged, after.acknowledged)) changes.push({ event: "acknowledged", at: after.acknowledged.at, goal_id: null });
  for (const conflict of added("conflicts")) changes.push({ event: "conflict_reported", at: conflict.at, goal_id: conflict.goal_id });
  for (const resolved of added("resolved_conflicts")) changes.push({ event: "conflict_resolved", at: resolved.resolved_at, goal_id: resolved.resolved_by_goal });
  for (const moved of added("reclassified")) changes.push({ event: "reclassified", at: moved.at, goal_id: moved.goal_id });
  if (after.retired && !before.retired) changes.push({ event: "retired", at: after.retired.at, goal_id: null });
  return changes;
}

// governs: B-8295f54f
// governs: B-b28141a2, B-5e5d2b32, B-11c2cd37, B-b36ebd5b
// governs: B-22b90412, B-f7b0ea14, B-0d1811d8
define("behaviors", (context) => {
  const behavior = one(context.flags, "behavior");
  const status = one(context.flags, "status");
  const appliesTo = one(context.flags, "applies-to");
  const goal = one(context.flags, "goal");
  refuseGroupFlag(context, "behaviors");
  const outcomeGiven = optionalValue(context.flags, "outcome");
  const appliesToPath = appliesTo && appliesTo !== true ? String(appliesTo) : null;
  // The ids a `// governs:` anchor in that file names: answered in full by
  // default, and admitted to the catalog whether or not their glob reaches
  // the path, so the anchor decides what the file's reader is told.
  const anchoredIds = appliesToPath ? fileAnchorIds(context.workspace, appliesToPath) : new Set();
  const catalog = behaviorCatalog(context.workspace, {
    // Supporters and protectors of one outcome, intersected with the other
    // filters like --goal.
    outcome: outcomeGiven === null ? null : resolveOutcomeId(context, outcomeGiven),
    appliesTo: appliesToPath,
    anchoredIds,
    status: status && status !== true ? oneOf(String(status), ["active", "retired"], "--status") : null,
    behavior: behavior && behavior !== true ? resolveBehavior(context, behavior) : null,
    // Resolved rather than defaulted: a listing must never silently narrow to
    // whichever goal happens to be active, so the flag is the only way in.
    goal: goal && goal !== true ? resolveGoal(context, String(goal)) : null,
    skipUnreadable: true,
  });
  const unreadable = catalog.unreadable
    .map((behaviorId) => behaviorReadFailure(context.workspace, behaviorId))
    .filter(Boolean)
    // A misnamed file has no id `behaviorReadFailure` could look up, so
    // `behaviorCatalog` hands its rows back finished rather than as ids.
    .concat(catalog.misnamed);
  // Only on a single-behavior lookup: the reverse index scans every goal, a
  // cost worth paying for the one behavior a detail screen asks about, not
  // for every behavior in a full listing.
  const singleBehavior = behavior && behavior !== true ? resolveBehavior(context, behavior) : null;
  // Where the one behavior is declared, which tests check it and how its
  // record changed: asked for only with --full, and never on a listing, for
  // the same cost reason.
  const detail = singleBehavior && bool(context.flags, "full") ? behaviorDetail(context, singleBehavior) : {};
  const verificationsByBehavior = readBehaviorVerifications(context.workspace, { processRoot: context.processRoot }).byBehavior;
  const annotateGroup = (group) => ({
    ...group,
    children: (group.children || []).map(annotateGroup),
    behaviors: (group.behaviors || []).map((entry) => {
      const record = readBehavior(context.workspace, entry.id);
      const stale = staleFlag(context.workspace, record, verificationsByBehavior.get(entry.id) ?? []);
      const preserving = singleBehavior && entry.id === singleBehavior ? goalsPreservingBehavior(context.workspace, entry.id) : null;
      const regressions = singleBehavior && entry.id === singleBehavior ? regressionFindingsAgainst(context.workspace, entry.id) : null;
      return {
        ...entry, ...(stale ? { stale } : {}),
        ...(preserving && preserving.length ? { preserving_goals: preserving } : {}),
        ...(regressions && regressions.length ? { regression_findings: regressions } : {}),
        ...(entry.id === singleBehavior ? detail : {}),
      };
    }),
  });
  const groups = catalog.groups.map(annotateGroup);
  const unreadableField = {
    ...(unreadable.length ? { unreadable_behaviors: unreadable } : {}),
    ...(catalog.unreadableOutcomes.length ? { unreadable_outcomes: catalog.unreadableOutcomes } : {}),
  };
  // --behavior and --goal already answer with statements and keep the
  // grouped shape, as does --full; the two default listings below answer by
  // id and first line, because a whole catalog of statements is the wrong
  // size for the question "what governs the path I am about to change".
  const full = bool(context.flags, "full") || singleBehavior || (goal && goal !== true);
  if (!full && appliesToPath) {
    // Anchored in full: a `// governs:` in that file names the behavior, so it
    // is the rule a reader of the file is about to change. The rest reach the
    // path by glob only and answer with an id and a first line.
    const entries = catalogEntries(groups);
    const anchoredEntries = entries.filter((entry) => anchoredIds.has(entry.id));
    // Active only, unless --status asked for retired ones: a retired rule
    // that merely reaches by glob is not one the file's reader has to keep.
    const reachingEntries = entries.filter((entry) => !anchoredIds.has(entry.id) && (status && status !== true ? true : entry.status === "active"));
    const reaching = reachingEntries.map((entry) => ({ id: entry.id, first_line: firstLine(entry.statement) }));
    return {
      ok: true,
      command: "behaviors",
      count: anchoredEntries.length + reaching.length,
      anchored: anchoredEntries,
      reaching,
      // The same set, answered by what it is for (Journey 3).
      ...entriesByOutcome(context.workspace, [...anchoredEntries, ...reachingEntries]),
      ...unreadableField,
    };
  }
  if (!full) {
    return {
      ok: true,
      command: "behaviors",
      count: catalog.count,
      behaviors: catalogEntries(groups).map((entry) => ({
        id: entry.id, ...linkFields(entry), status: entry.status, first_line: firstLine(entry.statement),
        ...(entry.defect ? { defect: true } : {}),
      })),
      ...unreadableField,
    };
  }
  return {
    ok: true,
    command: "behaviors",
    count: catalog.count,
    groups,
    // Named, never silent: a listing quietly short of a record reads as a path
    // nothing governs, which is the one wrong answer this command can give.
    ...unreadableField,
  };
});

/**
 * `behavior capture --applies-to`, resolved against the current tree before
 * anything is written: the files git tracks or would not ignore that the
 * working tree still holds -- a tracked file deleted from it does not
 * resolve -- (every file
 * under the workspace, outside `.git`, when it is not a git repository). A
 * path, directory, or glob must match at least one of them; a
 * `<path>:<name>` entry must name a declaration the splitter finds in that
 * file, and stores the path alone. Every entry matching no form refuses
 * `invalid_value`; every entry that does not resolve is named, with its
 * reason, in one `applies_to_unresolved`. A behavior is a fact about code
 * that exists, so a rule about a file or declaration that is not there is
 * not one yet. Returns `{ paths, declarations }`: the paths to store, and
 * each `<path>:<name>` entry checked, deduplicated in order.
 */
// governs: B-07f77b10, B-ac492e48
function resolvedAppliesTo(context) {
  const { workspace } = context;
  const entries = many(context.flags, "applies-to").map(String);
  if (!entries.length) return { paths: [], declarations: [] };
  let files;
  try {
    // The index still lists a tracked file deleted from the working tree;
    // only a file the tree holds now resolves.
    files = listTrackedOrUnignoredFiles(workspace).filter((path) => {
      const absolute = join(workspace, path);
      return existsSync(absolute) && statSync(absolute).isFile();
    });
  } catch (error) {
    if (!/not a git repository/i.test(String(error.stderr || error.message || ""))) throw error;
    files = readdirSync(workspace, { recursive: true })
      .map((path) => String(path).split(sep).join("/"))
      .filter((path) => !/^\.git(\/|$)/.test(path) && statSync(join(workspace, path)).isFile());
  }
  const result = resolveAppliesTo(entries, files, {
    matches: pathMatches,
    split: (path) => {
      if (!JS_TS_EXTENSIONS.has(extname(path).toLowerCase())) return null;
      const absolute = join(workspace, path);
      return existsSync(absolute) && statSync(absolute).isFile() ? splitDeclarations(readFileSync(absolute, "utf8"), path) : null;
    },
  });
  if (result.malformed.length) {
    fail("invalid_value", "--applies-to takes a path, a directory below the repository root, a glob, or <path>:<name> naming one declaration in that file", { applies_to: result.malformed });
  }
  if (result.unresolved.length) {
    fail("applies_to_unresolved", `--applies-to names what the current tree does not hold: ${result.unresolved.map((row) => `${row.entry} (${row.reason})`).join(", ")}`, { unresolved: result.unresolved });
  }
  const declarations = [];
  for (const entry of entries) {
    const form = appliesToEntryForm(entry);
    const checked = form.name === undefined ? null : `${form.path}:${form.name}`;
    if (checked && !declarations.includes(checked)) declarations.push(checked);
  }
  return { paths: result.paths, declarations };
}

/**
 * The creation evidence `behavior capture` records: when, the commit HEAD
 * named (null with none, or outside git), whether the working tree held
 * changes beyond controller bookkeeping and the locks this command holds
 * (null with no commit to compare with), the same `declarationsDigest`
 * preservation evidence carries, over the working tree (null outside git),
 * and each `<path>:<name>` entry the capture checked. A record without it
 * (captured before it existed) reads exactly as before.
 */
// governs: B-ac492e48
function captureCreation(context, behavior, declarations, goalId) {
  const head = currentHead(context.workspace) || null;
  const owned = { ...(goalId ? { ...getGoalWriteLock(goalId), goalId } : {}), carry: context.ownedCarryLock };
  return {
    at: context.now,
    head_commit: head,
    dirty: head ? repositoryRevision(context.workspace, true, owned).dirty : null,
    declarations_digest: workingTreeDeclarationsDigest(context.workspace, behavior) ?? null,
    declarations,
  };
}

// governs: B-cb8717b7
// governs: B-11c2cd37
// governs: B-5e88eb74, B-22b90412, B-8c16086b, B-f885ac6a, B-07f77b10
define("behavior capture", (context) => {
  const { workspace } = context;
  const statement = String(required(context.flags, "statement"));
  const goalGiven = one(context.flags, "goal");
  const goalId = goalGiven && goalGiven !== true ? resolveGoal(context, goalGiven) : null;
  const backfill = bool(context.flags, "backfill");
  /**
   * `--defect` captures a rule the application really does follow and should
   * not. The statement stays a present-tense fact — that is what makes it
   * filable — and the mark is what stops the next agent reading it as a rule to
   * protect. It is set here rather than only by `report-defect` because the
   * catalog is read by agents who never see the bug: a capture that is undesired
   * for one command's duration is still an instruction to defend the bug.
   *
   * `defect.goal_id` is not filled from `--goal`. That flag names the goal doing
   * the capturing; `defect.goal_id` names the goal that takes the fix, which
   * usually does not exist yet.
   */
  const reported = one(context.flags, "defect");
  const report = reported && reported !== true ? String(reported).trim() : "";
  if (reported === true) fail("invalid_value", "--defect requires the report text");
  const fileGrain = parseFileGrainFlag(context);
  refuseGroupFlag(context, "behavior capture");
  const link = outcomeLinkFlags(context);
  // In an outcome-enabled repository every new behavior supports an outcome
  // or is plumbing naming the one it protects; before enablement a capture
  // with neither is accepted, so an upgraded adopter is refused nothing
  // until it seeds.
  if (!link && outcomeEnabled(workspace, { strict: true })) {
    fail("outcome_link_required", "this repository is outcome-enabled: name the outcome the behavior supports with --supports O-…, or mark it plumbing with --plumbing-protects O-… --plumbing-reason R", {
      flags: ["--supports", "--plumbing-protects", "--plumbing-reason"],
    });
  }
  const behaviorId = hashId("B", statement, context.now, context.actor);
  if (existsSync(paths.behavior(workspace, behaviorId))) {
    fail("duplicate_behavior", `behavior already exists: ${behaviorId}`, { behavior_id: behaviorId });
  }
  const { paths: appliesTo, declarations } = resolvedAppliesTo(context);
  const behavior = validBehavior(context, {
    schema_version: "1.0",
    id: behaviorId,
    statement,
    status: "active",
    applies_to: appliesTo,
    creation: captureCreation(context, { id: behaviorId, applies_to: appliesTo }, declarations, goalId),
    ...(link ? link.fields : {}),
    source: {
      captured_by: backfill ? "backfill" : goalId ? "implementation" : "manual",
      ...(goalId ? { goal_id: goalId } : {}),
    },
    ...(report ? { defect: { report, reported_by: context.actor, at: context.now } } : {}),
    ...(fileGrain.length ? { file_grain: fileGrain } : {}),
    created_at: context.now,
    updated_at: context.now,
  }, "new");
  /**
   * The other live rules over the same code, returned at the one moment the
   * capturing agent can act on them. Two behaviors governing one path are often
   * fine and sometimes contradict each other; deciding which is a judgment no
   * validator can make, so this puts the neighbours in front of the judge
   * rather than guessing. Costs nothing when there are none.
   */
  const neighbours = readableBehaviors(workspace);
  const alsoGoverning = neighbours.records
    .filter((record) => record.status === "active"
      && (record.applies_to || []).some((pattern) => behavior.applies_to.some((path) => pathMatches(pattern, path))))
    .map((record) => ({ id: record.id, statement: record.statement }));
  /**
   * Swept through `readableBehaviors` rather than `behaviorCatalog` because
   * this list is advice, and `gdd next` sends an agent here at exactly the
   * stage FIND-0004 is about: one unparseable record elsewhere in the catalog
   * would otherwise refuse the very action the loop just named. What the sweep
   * skipped is reported, in the same shape `status` and `next` report it.
   */
  const unreadableNeighbours = neighbours.unreadable
    .map((id) => behaviorReadFailure(workspace, id))
    .filter(Boolean)
    .concat(neighbours.misnamed);

  const changes = [`+behavior ${behaviorId}`];
  const skipped = unreadableNeighbours.length ? { unreadable_behaviors: unreadableNeighbours } : {};
  if (context.dryRun) return { ok: true, command: "behavior capture", behavior_id: behaviorId, applied: false, dry_run: true, changes, behavior, also_governing: alsoGoverning, ...skipped };
  writeBehavior(context, behavior);
  const unrewritten = rewriteAffectedGoalDocuments(context.workspace, behaviorId);
  return { ok: true, command: "behavior capture", behavior_id: behaviorId, applied: true, changes, behavior, also_governing: alsoGoverning, ...skipped, ...unreadableGoals(unrewritten) };
});

/**
 * Amend corrects the *record*, not the application: the sentence was wrong, or
 * filed in the wrong place, and the code never changed. It is deliberately
 * cheap for that reason. To change what the application does, start a goal and
 * capture or retire the behavior once the change has actually landed — see
 * `behavior-amend`, which walks that fork before choosing.
 */
// governs: B-693bdb19, B-75a12817, B-7c86483b, B-bfd25dc3, B-c45eaee4, B-c743b374, B-cb8717b7, B-19479a64
// governs: B-5e88eb74, B-c7a1031a, B-22b90412, B-f2c0ffa8, B-8918baba, B-8d4fc5be
define("behavior amend", (context) => {
  const behaviorId = requiredBehaviorId(context);
  const current = loadBehavior(context, behaviorId);
  if (current.status === "retired") {
    fail("behavior_retired", `${behaviorId} is retired; its statement records what the application used to do and is not corrected in place`, { behavior_id: behaviorId });
  }
  const statement = one(context.flags, "statement");
  refuseGroupFlag(context, "behavior amend");
  const link = outcomeLinkFlags(context);
  const reclassifyGiven = optionalValue(context.flags, "reclassify-reason");
  const appliesTo = many(context.flags, "applies-to");
  const resolvesDefect = bool(context.flags, "resolves-defect");
  const defectReport = one(context.flags, "defect-report");
  const addFileGrain = parseFileGrainFlag(context);
  const clearFileGrain = many(context.flags, "clear-file-grain").map((value) => String(value).trim());
  // Optional, matching `report-defect`'s existing `--goal`: the goal doing
  // the amending, not a change in its own right. Naming one with no other
  // flag would claim a correction that never happened, so it still needs one
  // of the flags below to ride along.
  const goalGiven = one(context.flags, "goal");
  const goalId = goalGiven && goalGiven !== true ? resolveGoal(context, goalGiven) : null;
  if ((!statement || statement === true) && !link && !appliesTo.length && !resolvesDefect
    && (!defectReport || defectReport === true) && !addFileGrain.length && !clearFileGrain.length) {
    fail("no_change", "behavior amend requires --statement, --supports, --plumbing-protects with --plumbing-reason, --applies-to, --resolves-defect, --defect-report, --file-grain, or --clear-file-grain");
  }
  /**
   * Moving a behavior from supporting an outcome to plumbing says the rule no
   * longer counts as user-facing, which is exactly the move the plumbing
   * guard watches: it needs its own recorded reason, separate from what the
   * plumbing protects. Plumbing to supporting needs none.
   */
  const linkBefore = behaviorLink(current).kind;
  const reclassifying = link && linkBefore && linkBefore !== link.kind;
  if (reclassifyGiven !== null && !(link && link.kind === "plumbing")) {
    fail("invalid_value", "--reclassify-reason rides only with --plumbing-protects and --plumbing-reason, moving a supporting behavior to plumbing", { flag: "--reclassify-reason" });
  }
  let reclassifyReason = null;
  if (reclassifying && link.kind === "plumbing") {
    if (reclassifyGiven === null) {
      fail("reclassify_reason_required", `${behaviorId} supports ${current.supports.join(", ")}; moving it to plumbing needs --reclassify-reason saying why the rule is no longer user-facing`, { behavior_id: behaviorId, supports: current.supports });
    }
    reclassifyReason = String(reclassifyGiven).trim();
    if (reclassifyReason.length < LINK_REASON_MINIMUM) {
      fail("invalid_value", `--reclassify-reason must be at least ${LINK_REASON_MINIMUM} characters`, { flag: "--reclassify-reason", minimum: LINK_REASON_MINIMUM });
    }
  }
  /**
   * `--resolves-conflict B` says this record was the wrong side of an open
   * conflict with B and the correction riding along here fixes it. It is not
   * a change in its own right (the no_change check above does not count it),
   * and it must ride with `--statement` or `--applies-to` -- the two fields
   * a contradiction or duplicate can live in; a `--group` move or a
   * file-grain note corrects nothing the other behavior could disagree with.
   * `--goal` is required: the resolution is recorded on both records with
   * the goal that made it (S9), and `conflict_unresolved` at that goal's
   * close is what this clears.
   */
  const resolvesConflictGiven = one(context.flags, "resolves-conflict");
  const resolvesConflict = resolvesConflictGiven && resolvesConflictGiven !== true ? resolveBehavior(context, String(resolvesConflictGiven)) : null;
  if (resolvesConflictGiven === true) fail("missing_argument", "--resolves-conflict names the other behavior of the open conflict", { flag: "resolves-conflict" });
  if (resolvesConflict) {
    if ((!statement || statement === true) && !appliesTo.length) {
      fail("no_change", `--resolves-conflict ${resolvesConflict} must ride with --statement or --applies-to: resolving a conflict by amendment means this record was wrong, so say what it should read`, { behavior_id: behaviorId, resolves_conflict: resolvesConflict });
    }
    if (!goalId) fail("missing_argument", "--goal is required with --resolves-conflict: the resolution is recorded on both records with the goal that made it", { flag: "goal" });
    refuseApprovalAsResolution(context, "behavior amend --resolves-conflict");
    if (!inOpenConflict(context, behaviorId, resolvesConflict)) {
      fail("no_conflict", `${behaviorId} carries no open conflict with ${resolvesConflict}`, { behavior_id: behaviorId, with: resolvesConflict });
    }
  }
  if (resolvesDefect && !current.defect) {
    fail("no_defect", `${behaviorId} carries no defect to resolve`, { behavior_id: behaviorId });
  }
  if (defectReport && defectReport !== true && !current.defect) {
    fail("no_defect", `${behaviorId} carries no defect to correct`, { behavior_id: behaviorId });
  }
  /**
   * Every finding carried to this behavior closes when the defect it points
   * at is answered, the mirror of what accepting a goal resolves for a
   * finding carried to it. Computed before anything is written, so an
   * unreadable goal anywhere refuses the whole resolution with nothing
   * changed -- see carryingSourcesOrRefuse for the accepted, named cost of
   * that widened blast radius.
   */
  const carryingSources = resolvesDefect ? carryingSourcesOrRefuse(context, behaviorId) : [];
  const changes = [];
  const amended = { ...current, updated_at: context.now };
  /**
   * The corrected report is validated and written onto `amended` in one step,
   * before any other field below is touched, so --resolves-defect further
   * down can still see it and delete it whole. The schema check here is
   * scoped to the report field alone -- filtering the errors down to the
   * "behavior.json.defect.report:" prefix -- so it is checked before
   * --resolves-defect below can delete the whole field (otherwise a report
   * too short for the schema would only ever be checked once it was already
   * gone, letting a value report-defect refuses land here silently whenever
   * --resolves-defect rides along in the same call) without also refusing
   * the call, mislabeled "corrected", for a --statement, --group or
   * --applies-to value this correction never touched: those still surface,
   * regardless of --resolves-defect, from the whole-record check that runs
   * separately below, labeled "amended". A pre-existing invalid reported_by,
   * at, or goal_id already sitting on the same defect object behaves
   * differently: that whole-record check catches it too, but only when
   * --resolves-defect is absent -- with --resolves-defect, the whole defect
   * field is deleted (below) before the whole-record check ever runs, so a
   * broken sibling is silently discarded rather than caught, surfacing from
   * nowhere at all.
   *
   * A report the schema rejects fails this whole call instead of being
   * silently discarded, which is one observable difference from
   * --resolves-defect alone. The other is smaller: once a correction does
   * pass, persisted state still ends exactly where --resolves-defect alone
   * would once the delete below runs -- the whole defect field, correction
   * included, is gone before the one write to disk -- but the *returned*
   * changes array still records this step having run.
   */
  if (defectReport && defectReport !== true) {
    const { release_run: _droppedReleaseRun, ...defectRest } = amended.defect;
    amended.defect = { ...defectRest, report: String(defectReport) };
    const defectErrors = validateAgainst(context.processRoot, "behavior.schema.json", amended, "behavior.json")
      .filter((error) => error.startsWith("behavior.json.defect.report:"));
    if (defectErrors.length) fail("schema_violation", "the corrected behavior would not conform to the schema", { errors: defectErrors });
    changes.push(`~behavior ${behaviorId} defect report corrected`);
  }
  if (statement && statement !== true) {
    amended.statement = String(statement);
    delete amended.verified;
    delete amended.acknowledged;
    changes.push(`~behavior ${behaviorId} statement corrected`);
  }
  if (link) {
    // One link replaces the other: --supports clears a plumbing mark and a
    // plumbing mark clears supports. `group`, if the record carries one, is
    // left exactly as it was.
    delete amended.supports;
    delete amended.plumbing;
    Object.assign(amended, link.fields);
    changes.push(link.kind === "supports"
      ? `~behavior ${behaviorId} supports -> ${link.fields.supports.join(", ")}`
      : `~behavior ${behaviorId} plumbing -> protects ${link.fields.plumbing.protects}`);
    if (reclassifying) {
      amended.reclassified = [...(current.reclassified || []), {
        at: context.now, actor: context.actor, from: linkBefore, to: link.kind,
        ...(reclassifyReason ? { reason: reclassifyReason } : {}),
        ...(goalId ? { goal_id: goalId } : {}),
      }];
      changes.push(`~behavior ${behaviorId} reclassified ${linkBefore} -> ${link.kind}`);
    }
  }
  if (appliesTo.length) {
    amended.applies_to = appliesTo;
    changes.push(`~behavior ${behaviorId} applies_to -> ${appliesTo.join(", ")}`);
  }
  /**
   * `file_grain` (S8) records why one `applies_to` entry cannot carry a
   * single-declaration anchor -- a directory, a glob, `.json`, or a JS/TS
   * file no one declaration owns. `--file-grain` adds or replaces an entry by
   * path (a repeat for the same path corrects the reason rather than growing
   * the array); `--clear-file-grain <path>` removes one. Both count as a
   * correction for the `no_change` check above.
   */
  if (addFileGrain.length || clearFileGrain.length) {
    const kept = (amended.file_grain || []).filter((entry) => !clearFileGrain.includes(entry.path)
      && !addFileGrain.some((added) => added.path === entry.path));
    const nextFileGrain = [...kept, ...addFileGrain];
    if (nextFileGrain.length) amended.file_grain = nextFileGrain;
    else delete amended.file_grain;
    if (addFileGrain.length) changes.push(`~behavior ${behaviorId} file_grain += ${addFileGrain.map((entry) => entry.path).join(", ")}`);
    if (clearFileGrain.length) changes.push(`~behavior ${behaviorId} file_grain -= ${clearFileGrain.join(", ")}`);
  }
  /**
   * Clearing is never implicit. An amend that fixes wording or re-files a group
   * must not silently close a bug, so the claim that the defect is gone is made
   * by naming it — the same reason amend refuses a no-op rather than guessing.
   */
  if (resolvesDefect) {
    delete amended.defect;
    changes.push(`~behavior ${behaviorId} defect resolved`);
  }
  /**
   * Append-only, not a single latest stamp like `verified`: two different
   * goals, in two different worktrees, can each genuinely amend the same
   * behavior at different times, and each must still be able to cite its own
   * amendment at its own close even if a later one follows. Idempotent on a
   * repeat call naming the same goal, so a retry never grows the array.
   */
  if (goalId && !(amended.amended_by || []).includes(goalId)) {
    amended.amended_by = [...(amended.amended_by || []), goalId];
    changes.push(`~behavior ${behaviorId} amended_by += ${goalId}`);
  }
  /**
   * `amended_by` names each goal once, so it cannot say who made a second
   * amendment by the same goal. `last_amended` names this one -- its goal,
   * or none when no --goal was given -- for the history `behaviors --full`
   * reads back.
   */
  amended.last_amended = { at: context.now, ...(goalId ? { goal_id: goalId } : {}) };
  /**
   * The conflict moves from `conflicts` to `resolved_conflicts` on BOTH
   * records -- this one here, the counterpart below -- with `resolution:
   * "amended"`, the resolving goal, and the time. The counterpart is read
   * now and written after this record, together or not at all.
   */
  let counterpartResolved = null;
  if (resolvesConflict) {
    // `amended` is mutated in place above, so the moved copy is folded back
    // into it: `conflicts` is deleted first because `Object.assign` cannot
    // remove a key, and the copy carries `conflicts` only when others remain.
    const counterpart = loadBehavior(context, resolvesConflict);
    const [moved, counterpartMoved] = resolvePair(amended, counterpart, { resolution: "amended", goalId, now: context.now });
    delete amended.conflicts;
    Object.assign(amended, moved);
    counterpartResolved = validBehavior(context, counterpartMoved, "counterpart");
    changes.push(`~behavior ${behaviorId} conflict with ${resolvesConflict} resolved (amended)`);
    changes.push(`~behavior ${resolvesConflict} conflict with ${behaviorId} resolved (amended)`);
  }
  validBehavior(context, amended, "amended");

  /**
   * A goal that preserved this behavior copied the sentence into one of its own
   * constraints. Amending means that sentence was wrong, so the copy is wrong
   * too — and the copy, not the behavior, is what `constraint_evidence` gates
   * on. Left alone the goal would close against a statement the catalog has
   * just retracted. Rewriting the constraint in place is exactly what
   * `goal amend --amend-constraint` does, and it lands in the same machinery:
   * the node's attributes change, so evidence fingerprinted against the old
   * wording stops counting and the amended claim legitimately needs fresh
   * evidence. See command-contract.md.
   */
  const preserving = statement && statement !== true ? goalsPreservingBehavior(context.workspace, behaviorId) : [];
  /**
   * A finished goal's constraint list is history, not an obligation, and an
   * event appended to it is numbered from that goal's own counter: two
   * branches amending the same behavior would mint the same ids with
   * different content in a goal neither is working on. Those goals get no
   * event, and the result names each one so the skip is visible.
   */
  const notNotified = statement && statement !== true
    ? goalsPreservingBehavior(context.workspace, behaviorId, { terminal: true })
      .map(({ goal_id: goalId, constraint_id: constraintId, status }) => ({ goal_id: goalId, constraint_id: constraintId, status }))
    : [];
  const reconciled = [];
  for (const { goal_id: goalId, constraint_id: constraintId } of preserving) {
    const tx = new GoalTx(context, goalId);
    const entry = tx.goal.constraints.find((item) => item.id === constraintId);
    if (!entry || entry.statement === amended.statement) continue;
    const node = tx.node(constraintId);
    entry.statement = amended.statement;
    node.title = amended.statement;
    node.attributes = { ...node.attributes, statement: amended.statement };
    node.updated_at = context.now;
    tx.changes.push(`~constraint ${constraintId} restated from ${behaviorId}`);
    if (!context.dryRun) tx.commit("goal.amended", { amended: [constraintId], behavior_id: behaviorId, source: "behavior amend" });
    reconciled.push({ goal_id: goalId, constraint_id: constraintId });
    changes.push(`~${goalId} ${constraintId} restated`);
  }

  /**
   * Findings resolve before the defect clears — the opposite order from
   * filing one on carry, and for the opposite reason: --resolves-defect
   * refuses no_defect once .defect is gone, so clearing first and then
   * failing this fan-out would leave findings stuck at carried with no
   * command that could ever close them. If writeBehavior then fails,
   * writeBehaviorOrRollbackSources undoes the fan-out it just ran: findings
   * return to carried, the defect stays open, and a re-run of this same
   * command does both writes again. Under --resolves-conflict the
   * counterpart write that follows is inside the same undo
   * (writeBehaviorsOrRollbackSources). That undo is itself guarded, not
   * assumed -- when it cannot fully restore every source, the refusal names
   * precisely which goals it could not write back to (goal, file, path,
   * error), rather than claiming a clean rollback it cannot guarantee.
   * Either way the residue is re-runnable: a defect that was never actually
   * cleared, and findings a retry can still reach.
   */
  // Read before the write, while the record still says which goals this
  // behavior governs today. --applies-to can move it off a path.
  const governedBefore = goalsAffectedByBehavior(context.workspace, behaviorId).goals;
  const carriedWrite = resolvesDefect
    ? writeCarriedSources(context, carryingSources, "finding.carry_resolved", (sourceTx, findingId) => {
      const node = sourceTx.node(findingId);
      node.attributes = { ...node.attributes, resolution: `carried to ${behaviorId}, defect resolved` };
      sourceTx.setStatus(findingId, "resolved");
    }, { targetIds: [behaviorId] })
    : null;
  if (context.dryRun) {
    return {
      ok: true, command: "behavior amend", behavior_id: behaviorId, applied: false, dry_run: true, changes, behavior: shownBehavior(amended), reconciled, not_notified: notNotified,
      ...(carriedWrite?.affected.length ? { closed_carried: carriedWrite.affected } : {}),
    };
  }
  if (counterpartResolved) {
    // The counterpart write follows the amended one, so both sit inside the
    // carried-source rollback: a counterpart that cannot be written restores
    // the amended record and, with it, the findings the fan-out resolved.
    const ownPath = paths.behavior(context.workspace, behaviorId);
    const ownBytes = readText(ownPath);
    const writePair = () => writeBothOrNeither({
      first: amended,
      second: counterpartResolved,
      write: (record) => writeBehavior(context, record),
      restore: () => writeTextAtomic(ownPath, ownBytes),
      paths: [slashPath(relative(context.workspace, ownPath)), slashPath(relative(context.workspace, paths.behavior(context.workspace, resolvesConflict)))],
    });
    if (carriedWrite) writeBehaviorsOrRollbackSources(context, amended, carriedWrite, writePair);
    else writePair();
  } else if (carriedWrite) {
    writeBehaviorOrRollbackSources(context, amended, carriedWrite);
  } else {
    writeBehavior(context, amended);
  }
  // Every amend, not only --resolves-defect: the statement and the paths it
  // applies to are both rendered, and both are what amend exists to change.
  const unrewritten = [
    ...rewriteAffectedGoalDocuments(context.workspace, behaviorId, governedBefore),
    ...(counterpartResolved ? rewriteAffectedGoalDocuments(context.workspace, resolvesConflict) : []),
  ];
  return {
    ok: true, command: "behavior amend", behavior_id: behaviorId, applied: true, changes, behavior: shownBehavior(amended), reconciled, not_notified: notNotified,
    ...(carriedWrite?.affected.length ? { closed_carried: carriedWrite.affected } : {}),
    ...(counterpartResolved ? { counterpart: shownBehavior(counterpartResolved) } : {}),
    ...unreadableGoals(unrewritten),
  };
});

/**
 * Retiring says the application no longer does this. That is a claim about the
 * running system, not a wish about it, so it carries the same human
 * authorization as the other commands that assert something consequential on a
 * person's behalf. The record is kept: the identifier is never freed, and
 * `--superseded-by` names the behavior that replaced this one when one did.
 */
// governs: B-19479a64, B-9af66546, B-576c70ca
// governs: B-b3fdbbf3
define("behavior remove", (context) => {
  const behaviorId = requiredBehaviorId(context);
  if (context.flags.has("decision") && !context.flags.has("approved-by") && !context.retirementAuthority) {
    const tx = new GoalTx(context,resolveGoalId(context));
    const current = loadBehavior(context,behaviorId);
    if (current.defect || carryingSourcesOrRefuse(context,behaviorId).length || openConflictCounterparts(readableBehaviors(context.workspace).records,behaviorId).length) {
      fail("resolution_incomplete","Retirement with unresolved defects, carries or conflicts requires its explicit delivery repair route");
    }
    const successor = one(context.flags,"superseded-by");
    const payload = {reason:String(required(context.flags,"reason")),superseded_by:successor ? resolveBehavior(context,successor) : null};
    return applyScopedProposal(context, tx, { command: "behavior remove", subject: behaviorId, payload }, authority => {
      const path = paths.behavior(context.workspace,behaviorId);
      const before = readFileSync(path);
      const result = commands["behavior remove"]({...context,retirementAuthority:{ ...authority, proposal_action: { ...authority.proposal_action, goal_id: tx.goalId } }});
      try { tx.commit("behavior.retirement-applied",{behavior_id:behaviorId,...authority}); }
      catch (error) { if (!context.dryRun) { writeFileSync(path,before);rewriteAffectedGoalDocuments(context.workspace,behaviorId); } throw error; }
      return result;
    });
  }
  const current = loadBehavior(context, behaviorId);
  if (current.status === "retired") fail("no_change", `${behaviorId} is already retired`);
  // A goal in flight is protecting this behavior. Retiring it under that goal
  // would leave the goal gated on a constraint the catalog now denies —
  // closable only by producing evidence for something untrue. Withdraw the
  // constraint deliberately with `goal amend --retire-constraint` first.
  const preserving = goalsPreservingBehavior(context.workspace, behaviorId);
  if (preserving.length) {
    fail("preserved_by_open_goal", `${behaviorId} is preserved by ${preserving.map((item) => item.goal_id).join(", ")}; retire those constraints first`, { behavior_id: behaviorId, preserved_by: preserving });
  }
  // Exact independently supported retirement uses the scoped route above.
  // Historical grants remain readable but supply no current authority.
  const removeGoalGiven = one(context.flags, "goal");
  const removeGoal = removeGoalGiven && removeGoalGiven !== true
    ? readJson(paths.goal(context.workspace, resolveGoal(context, String(removeGoalGiven)))) : null;
  const retirement = context.retirementAuthority || approvalOrAgentDecision(context, removeGoal, "retiring a recorded behavior");
  /**
   * Retiring ends the defect this behavior may carry, the same as resolving
   * it does, so every finding carried here closes with it -- the mirror of
   * `behavior amend --resolves-defect`, through the same `goalsCarryingTo` /
   * `writeCarriedSources` fan-out `goal accept` already uses. Computed
   * before anything is written, same reasoning as that command.
   */
  const carryingSources = carryingSourcesOrRefuse(context, behaviorId);
  const successor = one(context.flags, "superseded-by");
  // `defect` is dropped, not spread forward: the comment above already says
  // retiring ends the defect this behavior may carry, and the record now
  // matches it -- a retired behaviour keeps no live claim for `gdd bugs` to
  // keep listing once nothing can resolve it any more.
  const { defect: _defect, ...withoutDefect } = current;
  /**
   * Retiring resolves every open conflict this behavior had, as `retired`:
   * for a duplicate it is the prescribed resolution (the other record stays,
   * `--superseded-by` names it, and `anchor_retired_behavior` at the next
   * close moves the anchors over), and for a contradiction the record that
   * is gone can no longer disagree with anything. Each counterpart's entry
   * moves to its `resolved_conflicts` too, so `--goal` is required exactly
   * when there is an open conflict to record the resolution under (S9).
   */
  // Read from either side of the pair: a half pair whose entry sits on the
  // counterpart is still an open conflict this retirement resolves.
  const openConflicts = openConflictCounterparts(readableBehaviors(context.workspace).records, behaviorId);
  const goalGiven = one(context.flags, "goal");
  const goalId = goalGiven && goalGiven !== true ? resolveGoal(context, String(goalGiven)) : null;
  if (openConflicts.length && !goalId) {
    fail("missing_argument", `${behaviorId} carries ${openConflicts.length} open conflict${openConflicts.length === 1 ? "" : "s"} (with ${openConflicts.map((entry) => entry.with).join(", ")}); --goal names the goal under which retiring it resolves them`, { flag: "goal", conflicts: openConflicts.map((entry) => entry.with) });
  }
  let retired = {
    ...withoutDefect,
    status: "retired",
    updated_at: context.now,
    retired: { reason: String(required(context.flags, "reason")), ...retirement, at: context.now },
    ...(successor && successor !== true ? { superseded_by: resolveBehavior(context, successor) } : {}),
  };
  const counterparts = [];
  for (const entry of openConflicts) {
    const counterpart = loadBehavior(context, entry.with);
    const [retiredMoved, counterpartMoved] = resolvePair(retired, counterpart, { resolution: "retired", goalId, now: context.now });
    retired = retiredMoved;
    counterparts.push(validBehavior(context, counterpartMoved, "counterpart"));
  }
  validBehavior(context, retired, "retired");
  const changes = [
    `~behavior ${behaviorId} active -> retired`,
    ...openConflicts.flatMap((entry) => [
      `~behavior ${behaviorId} conflict with ${entry.with} resolved (retired)`,
      `~behavior ${entry.with} conflict with ${behaviorId} resolved (retired)`,
    ]),
  ];
  // Findings resolve before the behavior is written retired, same ordering
  // reason and the same guarded undo as `behavior amend --resolves-defect`:
  // if writing the behavior retired fails, writeBehaviorOrRollbackSources
  // returns the findings it just resolved to carried (or, if that undo
  // cannot fully complete, names precisely what it could not restore)
  // rather than leaving the behavior retired with nothing able to react to
  // findings still pointed at it. With open conflicts the counterpart
  // writes that follow are inside that same undo
  // (writeBehaviorsOrRollbackSources).
  const carriedWrite = writeCarriedSources(context, carryingSources, "finding.carry_resolved", (sourceTx, findingId) => {
    const node = sourceTx.node(findingId);
    node.attributes = { ...node.attributes, resolution: `carried to ${behaviorId}, behavior retired` };
    sourceTx.setStatus(findingId, "resolved");
  }, { targetIds: [behaviorId] });
  if (context.dryRun) {
    return {
      ok: true, command: "behavior remove", behavior_id: behaviorId, applied: false, dry_run: true, changes, behavior: shownBehavior(retired),
      ...(carriedWrite.affected.length ? { closed_carried: carriedWrite.affected } : {}),
    };
  }
  if (counterparts.length) {
    const records = [retired, ...counterparts];
    const recordPaths = records.map((record) => paths.behavior(context.workspace, record.id));
    const bytesBefore = recordPaths.map((path) => readText(path));
    // Every counterpart write follows the retired record's, so all of them
    // sit inside the carried-source rollback, not only the first.
    writeBehaviorsOrRollbackSources(context, retired, carriedWrite, () => writeAllOrNone({
      records,
      write: (record) => writeBehavior(context, record),
      restore: (record) => writeTextAtomic(recordPaths[records.indexOf(record)], bytesBefore[records.indexOf(record)]),
      paths: recordPaths.map((path) => slashPath(relative(context.workspace, path))),
    }));
  } else {
    writeBehaviorOrRollbackSources(context, retired, carriedWrite);
  }
  const unrewritten = [
    ...rewriteAffectedGoalDocuments(context.workspace, behaviorId),
    ...counterparts.flatMap((record) => rewriteAffectedGoalDocuments(context.workspace, record.id)),
  ];
  return {
    ok: true, command: "behavior remove", behavior_id: behaviorId, applied: true, changes, behavior: shownBehavior(retired),
    ...(carriedWrite.affected.length ? { closed_carried: carriedWrite.affected } : {}),
    ...(counterparts.length ? { counterparts: counterparts.map(shownBehavior) } : {}),
    ...unreadableGoals(unrewritten),
  };
});

/**
 * File a bug against a behavior that is already recorded. The target is the
 * behavior the report falsifies, never the goal that established it: goals
 * close, behaviors outlive them, and a defect found after a goal shipped has no
 * business reopening it or blocking its completion audit.
 *
 * Nothing under `.gdd/goals/` is touched here, including the goal named by
 * `source.goal_id`.
 */
// governs: B-75a12817, B-19479a64, B-8d4fc5be
define("behavior report-defect", (context) => {
  const behaviorId = requiredBehaviorId(context);
  const current = loadBehavior(context, behaviorId);
  if (current.defect) {
    fail("already_reported", `${behaviorId} already carries a defect reported at ${current.defect.at}`, { behavior_id: behaviorId, reported_at: current.defect.at });
  }
  // A retired behavior is not a rule the application still follows, so there is
  // nothing left for a report to falsify.
  if (current.status === "retired") {
    fail("behavior_retired", `${behaviorId} is retired; a retired behavior states nothing the application still does`, { behavior_id: behaviorId });
  }
  const goalGiven = one(context.flags, "goal");
  const goalId = goalGiven && goalGiven !== true ? resolveGoal(context, goalGiven) : null;
  /**
   * `--resolves-conflict B`: the code, not this record, is what is wrong. A
   * defect makes this behavior a description rather than a requirement, so
   * the pair no longer conflicts; the entry moves to `resolved_conflicts` on
   * both records as `defect_reported`, under the goal named by `--goal`,
   * which is required for this door only.
   */
  const resolvesConflictGiven = one(context.flags, "resolves-conflict");
  if (resolvesConflictGiven === true) fail("missing_argument", "--resolves-conflict names the other behavior of the open conflict", { flag: "resolves-conflict" });
  const resolvesConflict = resolvesConflictGiven ? resolveBehavior(context, String(resolvesConflictGiven)) : null;
  if (resolvesConflict) {
    if (!goalId) fail("missing_argument", "--goal is required with --resolves-conflict: the resolution is recorded on both records with the goal that made it", { flag: "goal" });
    refuseApprovalAsResolution(context, "behavior report-defect --resolves-conflict");
    if (!inOpenConflict(context, behaviorId, resolvesConflict)) {
      fail("no_conflict", `${behaviorId} carries no open conflict with ${resolvesConflict}`, { behavior_id: behaviorId, with: resolvesConflict });
    }
  }
  let reported = {
    ...current,
    updated_at: context.now,
    defect: {
      report: String(required(context.flags, "report")),
      reported_by: context.actor,
      at: context.now,
      ...(goalId ? { goal_id: goalId } : {}),
      ...(context.internalReleaseRunDefect ? { release_run: context.internalReleaseRunDefect } : {}),
    },
  };
  const changes = [`~behavior ${behaviorId} defect reported`];
  let counterpartResolved = null;
  if (resolvesConflict) {
    const counterpart = loadBehavior(context, resolvesConflict);
    const [reportedMoved, counterpartMoved] = resolvePair(reported, counterpart, { resolution: "defect_reported", goalId, now: context.now });
    reported = reportedMoved;
    counterpartResolved = validBehavior(context, counterpartMoved, "counterpart");
    changes.push(`~behavior ${behaviorId} conflict with ${resolvesConflict} resolved (defect_reported)`);
    changes.push(`~behavior ${resolvesConflict} conflict with ${behaviorId} resolved (defect_reported)`);
  }
  validBehavior(context, reported, "reported");
  if (context.dryRun) {
    return {
      ok: true, command: "behavior report-defect", behavior_id: behaviorId, applied: false, dry_run: true, changes, behavior: shownBehavior(reported),
      ...(counterpartResolved ? { counterpart: shownBehavior(counterpartResolved) } : {}),
    };
  }
  if (counterpartResolved) {
    const ownPath = paths.behavior(context.workspace, behaviorId);
    const ownBytes = readText(ownPath);
    writeBothOrNeither({
      first: reported,
      second: counterpartResolved,
      write: (record) => writeBehavior(context, record),
      restore: () => writeTextAtomic(ownPath, ownBytes),
      paths: [slashPath(relative(context.workspace, ownPath)), slashPath(relative(context.workspace, paths.behavior(context.workspace, resolvesConflict)))],
    });
  } else {
    writeBehavior(context, reported);
  }
  const unrewritten = [
    ...rewriteAffectedGoalDocuments(context.workspace, behaviorId),
    ...(counterpartResolved ? rewriteAffectedGoalDocuments(context.workspace, resolvesConflict) : []),
  ];
  return {
    ok: true, command: "behavior report-defect", behavior_id: behaviorId, applied: true, changes, behavior: shownBehavior(reported),
    ...(counterpartResolved ? { counterpart: shownBehavior(counterpartResolved) } : {}),
    ...unreadableGoals(unrewritten),
  };
});

/**
 * Whether `behaviorId` is in an open conflict with `otherId`, read from either
 * side of the pair over the readable catalog -- the reading every conflict
 * door shares, so a hand-edited half pair resolves the same way a whole one
 * does rather than slipping through whichever door happened to read the
 * empty side.
 */
// governs: B-19479a64
function inOpenConflict(context, behaviorId, otherId) {
  return openConflictCounterparts(readableBehaviors(context.workspace).records, behaviorId).some((entry) => entry.with === otherId);
}

/**
 * Record a contradiction or a duplicate between two behaviors. The conflict is
 * a property of the two catalog records, so both carry an entry naming the
 * other, written together or not at all -- see `writeBothOrNeither`. It is
 * recorded under the goal whose work found it (`--goal` is required), and that
 * goal cannot close while the pair is open (`conflict_unresolved`); any goal
 * preserving either side cannot close either (`preserved_behavior_conflicts`).
 * Resolving one always names the counterpart: `behavior amend
 * --resolves-conflict`, `behavior report-defect --resolves-conflict`, or
 * `behavior remove --superseded-by` with `--goal`. Nothing here accepts
 * `--approved-by`: a disagreement about intent goes through `decide request`.
 *
 * Refusals, in this order: `same_behavior`; `behavior_retired` for either
 * side; `already_in_conflict` for a pair already open; `missing_argument`
 * without `--goal`; `invalid_value` for a report under twenty characters.
 */
// governs: B-b245d03c
define("behavior report-conflict", (context) => {
  const behaviorId = requiredBehaviorId(context);
  const withGiven = required(context.flags, "with");
  const withId = resolveBehavior(context, String(withGiven));
  if (withId === behaviorId) {
    fail("same_behavior", `${behaviorId} cannot conflict with itself`, { behavior_id: behaviorId });
  }
  const first = loadBehavior(context, behaviorId);
  const second = loadBehavior(context, withId);
  for (const [id, record] of [[behaviorId, first], [withId, second]]) {
    if (record.status === "retired") {
      fail("behavior_retired", `${id} is retired; a retired behavior states nothing the application still does, so nothing conflicts with it`, { behavior_id: id });
    }
  }
  if (openConflictWith(first, withId) || openConflictWith(second, behaviorId)) {
    fail("already_in_conflict", `${behaviorId} and ${withId} already carry an open conflict`, { behaviors: [behaviorId, withId] });
  }
  const goalGiven = one(context.flags, "goal");
  if (!goalGiven || goalGiven === true) {
    fail("missing_argument", "--goal is required: a conflict is recorded under the goal whose work found it, and that goal stays open until the pair is resolved", { flag: "goal" });
  }
  const goalId = resolveGoal(context, String(goalGiven));
  refuseApprovalAsResolution(context, "behavior report-conflict");
  // The value checks come last, in the recorded order: what the pair IS is
  // settled before what was said about it is judged, so a caller fixing one
  // refusal at a time meets them in the order the surface lists.
  const kind = oneOf(String(required(context.flags, "kind")), CONFLICT_KINDS, "--kind");
  const report = String(required(context.flags, "report"));
  if (report.trim().length < CONFLICT_REPORT_MINIMUM) {
    fail("invalid_value", `--report must be at least ${CONFLICT_REPORT_MINIMUM} characters: say what contradicts or duplicates what`, { given: report, minimum: CONFLICT_REPORT_MINIMUM });
  }
  const fields = { kind, report, reported_by: context.actor, at: context.now, goal_id: goalId };
  const firstNext = validBehavior(context, withConflict(first, withId, fields, context.now), "reported");
  const secondNext = validBehavior(context, withConflict(second, behaviorId, fields, context.now), "reported");
  const changes = [
    `~behavior ${behaviorId} conflicts += ${withId} (${kind})`,
    `~behavior ${withId} conflicts += ${behaviorId} (${kind})`,
  ];
  const conflict = { behaviors: [behaviorId, withId], ...fields };
  if (context.dryRun) {
    return { ok: true, command: "behavior report-conflict", applied: false, dry_run: true, changes, conflict, behaviors: [firstNext, secondNext].map(shownBehavior) };
  }
  const firstPath = paths.behavior(context.workspace, behaviorId);
  const firstBytes = readText(firstPath);
  writeBothOrNeither({
    first: firstNext,
    second: secondNext,
    write: (record) => writeBehavior(context, record),
    restore: () => writeTextAtomic(firstPath, firstBytes),
    paths: [slashPath(relative(context.workspace, firstPath)), slashPath(relative(context.workspace, paths.behavior(context.workspace, withId)))],
  });
  const unrewritten = [
    ...rewriteAffectedGoalDocuments(context.workspace, behaviorId),
    ...rewriteAffectedGoalDocuments(context.workspace, withId),
  ];
  return {
    ok: true, command: "behavior report-conflict", applied: true, changes, conflict, behaviors: [firstNext, secondNext].map(shownBehavior),
    next: `resolve it under ${goalId}: behavior amend --resolves-conflict, behavior report-defect --resolves-conflict, or behavior remove --superseded-by --goal; a disagreement about intent goes through decide request`,
    ...unreadableGoals(unrewritten),
  };
});

/**
 * A person confirms the statement still holds after a later commit on the
 * path. Re-anchors the stale check. Does not change the sentence.
 */
// governs: none
define("behavior acknowledge", (context) => {
  const behaviorId = requiredBehaviorId(context);
  const current = loadBehavior(context, behaviorId);
  if (current.status === "retired") {
    fail("behavior_retired", `${behaviorId} is retired`, { behavior_id: behaviorId });
  }
  const stale = staleFlag(context.workspace, current);
  if (!stale) fail("not_stale", `${behaviorId} is not currently flagged stale`, { behavior_id: behaviorId });
  const commit = currentHead(context.workspace);
  if (!commit) fail("no_git_head", "behavior acknowledge needs a git HEAD to re-anchor to", { behavior_id: behaviorId });
  const acknowledged = {
    ...current,
    updated_at: context.now,
    acknowledged: { commit, at: context.now, by: context.actor },
  };
  validBehavior(context, acknowledged, "acknowledged");
  const changes = [`~behavior ${behaviorId} acknowledged at ${commit}`];
  if (context.dryRun) return { ok: true, command: "behavior acknowledge", behavior_id: behaviorId, applied: false, dry_run: true, changes, behavior: shownBehavior(acknowledged) };
  writeBehavior(context, acknowledged);
  return { ok: true, command: "behavior acknowledge", behavior_id: behaviorId, applied: true, changes, behavior: shownBehavior(acknowledged), stale_was: stale };
});

/**
 * Reconcile a git merge-conflicted behavior file. Auto-merges strictly additive
 * metadata arrays when substantive fields agree; substantive divergence refuses
 * `behavior_history_forked` without `--select-from` and requires human `--approved-by`.
 */
// governs: B-2d94f13b
define("behavior reconcile", (context) => {
  const behaviorId = requiredBehaviorId(context);
  const selectFrom = optionalValue(context.flags, "select-from");
  const approvedRaw = one(context.flags, "approved-by", null);
  const dryRunExcused = approvalExcusedByDryRun(context) ? DRY_RUN_APPROVER : null;
  const plan = planRecordReconcile(context, {
    kind: "behavior",
    targetId: behaviorId,
    selectFrom,
    approvedRaw,
    dryRunExcused,
  });

  if (plan.status === "not_needed") {
    fail("behavior_reconcile_not_needed", `${behaviorId} has no git conflict markers`, {
      behavior_id: behaviorId,
      path: plan.path,
    });
  }
  if (plan.status === "forked") {
    fail("behavior_history_forked", `${behaviorId} diverged substantively on ${plan.conflictingFields.join(", ")}; pass --select-from ours|theirs|LABEL and --approved-by WHO`, {
      behavior_id: behaviorId,
      path: plan.path,
      conflicting_fields: plan.conflictingFields,
      sides: plan.sides,
    });
  }

  const changes = [`~behavior ${behaviorId} reconciled (${plan.status} via ${plan.selectedSide})`];
  const baseResult = {
    ok: true,
    command: "behavior reconcile",
    ...recordReconcilePayload("behavior", behaviorId, plan, changes),
    behavior: shownBehavior(plan.record),
  };

  if (context.dryRun) {
    return { ...baseResult, applied: false, dry_run: true };
  }
  writeBehavior(context, plan.record);
  const unrewritten = rewriteAffectedGoalDocuments(context.workspace, behaviorId, plan.alsoGoalIds);
  return { ...baseResult, applied: true, ...unreadableGoals(unrewritten) };
});

// governs: B-b33e9fe3
const RELOCATE_BEHAVIOR_ID_RE = /^B-[0-9a-f]{8}$/;

/** Parse and validate one `--to` list for `behavior relocate`. */
// governs: B-b33e9fe3, B-e5cfcea3
function normalizedRelocateTargets(workspace, from, rawTargets, label) {
  const to = rawTargets.map((entry) => literalRelocatePath(entry, workspace));
  if (new Set(to).size !== to.length) {
    fail("invalid_value", `${label} contains duplicate normalized destination paths`, { from, to });
  }
  if (to.length === 1 && to[0] === from) {
    fail("invalid_value", `${label} matches source path ${from}; nothing would change`, { from, to });
  }
  return to;
}

/** Parse closed `--stdin-json` payload `{ mappings: [{ from, to, behavior_ids? }] }`. */
// governs: B-b33e9fe3, B-e5cfcea3
function parseRelocateStdinMappings(context) {
  const raw = readFileSync(0, "utf8");
  if (!raw.trim()) fail("invalid_value", "--stdin-json received empty input", { flag: "stdin-json" });
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch (error) {
    fail("invalid_value", `--stdin-json is not valid JSON: ${error.message}`, { flag: "stdin-json" });
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    fail("invalid_value", "--stdin-json payload must be a JSON object { mappings: [...] }", { flag: "stdin-json" });
  }
  const topKeys = Object.keys(payload);
  if (topKeys.length !== 1 || topKeys[0] !== "mappings") {
    fail("invalid_value", "--stdin-json payload accepts only top-level key 'mappings'", { flag: "stdin-json", keys: topKeys });
  }
  if (!Array.isArray(payload.mappings) || payload.mappings.length === 0) {
    fail("invalid_value", "--stdin-json mappings must be a non-empty array", { flag: "stdin-json" });
  }
  const allowedKeys = new Set(["from", "to", "behavior_ids"]);
  return payload.mappings.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      fail("invalid_value", `--stdin-json mappings[${index}] must be an object`, { index });
    }
    const keys = Object.keys(item);
    const extra = keys.filter((key) => !allowedKeys.has(key));
    if (extra.length) {
      fail("invalid_value", `--stdin-json mappings[${index}] has unsupported key(s): ${extra.join(", ")}`, { index, keys: extra });
    }
    if (typeof item.from !== "string") {
      fail("invalid_value", `--stdin-json mappings[${index}].from must be a string path`, { index });
    }
    const from = literalRelocatePath(item.from, context.workspace);
    let rawTo;
    if (typeof item.to === "string") rawTo = [item.to];
    else if (Array.isArray(item.to) && item.to.length > 0 && item.to.every((entry) => typeof entry === "string")) rawTo = item.to;
    else fail("invalid_value", `--stdin-json mappings[${index}].to must be a string or non-empty string array`, { index });
    const to = normalizedRelocateTargets(context.workspace, from, rawTo, `mappings[${index}].to`);
    let behaviorIds = null;
    if (Object.hasOwn(item, "behavior_ids")) {
      if (!Array.isArray(item.behavior_ids) || item.behavior_ids.length === 0
        || !item.behavior_ids.every((id) => typeof id === "string" && RELOCATE_BEHAVIOR_ID_RE.test(id))) {
        fail("invalid_value", `--stdin-json mappings[${index}].behavior_ids must be a non-empty array of B-xxxxxxxx ids`, { index });
      }
      if (new Set(item.behavior_ids).size !== item.behavior_ids.length) {
        fail("invalid_value", `--stdin-json mappings[${index}].behavior_ids contains duplicate ids`, { index });
      }
      behaviorIds = item.behavior_ids;
    }
    return { from, to, behaviorIds };
  });
}

/** Parse CLI flags into closed `behavior relocate` mappings and optional `--why`. */
// governs: B-b33e9fe3, B-e5cfcea3
function parseRelocateInputs(context) {
  if (context.operands?.length) {
    fail("invalid_value", `behavior relocate takes no positional operands: ${context.operands.join(" ")}`, { operands: context.operands });
  }
  const whyGiven = optionalValue(context.flags, "why");
  let why = null;
  if (whyGiven !== null) {
    why = String(whyGiven).trim();
    if (why.length < FILE_GRAIN_REASON_MINIMUM) {
      fail("invalid_value", `--why must be at least ${FILE_GRAIN_REASON_MINIMUM} characters`, { flag: "why", minimum: FILE_GRAIN_REASON_MINIMUM });
    }
  }
  const stdinJson = bool(context.flags, "stdin-json");
  const fromGiven = one(context.flags, "from", null, true);
  const toGiven = many(context.flags, "to");
  if (stdinJson && (fromGiven !== null || toGiven.length > 0)) {
    fail("invalid_value", "--stdin-json cannot be combined with --from or --to", { flags: ["stdin-json", "from", "to"] });
  }
  if (stdinJson) {
    return { why, mappings: parseRelocateStdinMappings(context) };
  }
  if (fromGiven === true) fail("missing_argument", "--from requires a path", { flag: "from" });
  if (fromGiven === null && toGiven.length === 0) {
    fail("missing_argument", "behavior relocate requires --from and --to, or --stdin-json", { flags: ["from", "to", "stdin-json"] });
  }
  if (fromGiven === null) fail("missing_argument", "--from is required with --to", { flag: "from" });
  if (toGiven.length === 0) fail("missing_argument", "--to is required with --from", { flag: "to" });
  const from = literalRelocatePath(fromGiven, context.workspace);
  const to = normalizedRelocateTargets(context.workspace, from, toGiven, "--to");
  return { why, mappings: [{ from, to, behaviorIds: null }] };
}

/** Verify every unique destination path resolves inside `workspace` to an existing non-directory regular file. */
// governs: B-b33e9fe3, B-e5cfcea3
function verifyRelocateDestinations(workspace, mappings) {
  const root = resolve(workspace);
  const unique = [...new Set(mappings.flatMap((mapping) => mapping.to))];
  const unresolved = [];
  for (const dest of unique) {
    const absolute = resolve(root, dest);
    if (!withinRoot(root, absolute)) {
      unresolved.push({ entry: dest, reason: "no_file" });
      continue;
    }
    let stat;
    try {
      stat = lstatSync(absolute);
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") {
        unresolved.push({ entry: dest, reason: "no_file" });
        continue;
      }
      throw error;
    }
    if (stat.isDirectory()) unresolved.push({ entry: dest, reason: "is_directory" });
    else if (!stat.isFile()) unresolved.push({ entry: dest, reason: "no_file" });
  }
  if (unresolved.length) {
    fail("applies_to_unresolved", `relocate destination does not exist as a regular file: ${unresolved.map((row) => `${row.entry} (${row.reason})`).join(", ")}`, {
      unresolved, entry: unresolved[0].entry, reason: unresolved[0].reason,
    });
  }
}

/** Read behavior catalog and refuse `behavior_state_unreadable` on any unparseable, conflicted, or misnamed file. */
// governs: B-b33e9fe3, B-73358733
function enforceRelocateCatalogReadable(workspace) {
  const catalog = readableBehaviors(workspace);
  if (!catalog.unreadable.length && !catalog.misnamed.length) return catalog;
  const behaviors = catalog.unreadable
    .map((behaviorId) => {
      const failure = behaviorReadFailure(workspace, behaviorId);
      if (!failure) return null;
      const line = conflictMarkerLine(readText(paths.behavior(workspace, behaviorId)));
      return line === null ? failure : { ...failure, state_file_conflicted: true, conflict_line: line };
    })
    .filter(Boolean)
    .concat(catalog.misnamed);
  fail("behavior_state_unreadable", `cannot relocate while behavior state files are unreadable: ${behaviors.map((item) => item.path).join(", ")}`, {
    behaviors,
  });
}

/** Apply all matched `from -> to[]` substitutions simultaneously to one behavior record. */
// governs: B-b33e9fe3
function applyRelocateMappingsToRecord(record, appliedMappings, now) {
  const rawNextAppliesTo = [];
  for (const entry of record.applies_to || []) {
    const norm = normalizeStoredLiteralPath(entry);
    if (norm && appliedMappings.has(norm)) rawNextAppliesTo.push(...appliedMappings.get(norm));
    else rawNextAppliesTo.push(entry);
  }
  const nextAppliesTo = [];
  const seenAppliesTo = new Set();
  for (const entry of rawNextAppliesTo) {
    const key = normalizeStoredLiteralPath(entry) ?? entry;
    if (seenAppliesTo.has(key)) continue;
    seenAppliesTo.add(key);
    nextAppliesTo.push(entry);
  }
  let nextFileGrain;
  if (Array.isArray(record.file_grain) && record.file_grain.length > 0) {
    const retainedGrainPaths = new Set();
    for (const entry of record.file_grain) {
      const norm = normalizeStoredLiteralPath(entry?.path);
      if (!norm || !appliedMappings.has(norm)) {
        if (norm) retainedGrainPaths.add(norm);
      }
    }
    nextFileGrain = [];
    const emittedGrainPaths = new Set();
    for (const entry of record.file_grain) {
      const norm = normalizeStoredLiteralPath(entry?.path);
      if (norm && appliedMappings.has(norm)) {
        for (const target of appliedMappings.get(norm)) {
          if (retainedGrainPaths.has(target) || emittedGrainPaths.has(target)) continue;
          emittedGrainPaths.add(target);
          nextFileGrain.push({ path: target, why: entry.why });
        }
      } else {
        const key = norm ?? entry?.path;
        if (key && emittedGrainPaths.has(key)) continue;
        if (key) emittedGrainPaths.add(key);
        nextFileGrain.push(entry);
      }
    }
  }
  return {
    ...record,
    applies_to: nextAppliesTo,
    ...(nextFileGrain ? { file_grain: nextFileGrain } : {}),
    updated_at: now,
  };
}

/** Scan only relocated destination paths of `nextRecord` for missing anchors or file_grain reasons. */
// governs: B-b33e9fe3
function relocateMissingAnchorsAdvisory(context, nextRecord, destPaths) {
  const isAdopter = repoKind(context.workspace).kind !== "process_source";
  const scoped = { ...nextRecord, applies_to: [...destPaths] };
  return behaviorUnanchoredViolations(context.workspace, scoped)
    .filter((violation) => !(isAdopter && isDistributionPath(violation.path, context.processRoot)));
}

/**
 * Atomically relocate `applies_to` (and matching `file_grain`) paths across all
 * matching active behavior records in one Node process without attaching
 * `amended_by` or `last_amended` to any goal.
 */
// governs: B-b33e9fe3, B-19479a64, B-22b90412, B-73358733, B-e5cfcea3, B-419d989c
define("behavior relocate", (context) => {
  const { workspace } = context;
  const { why, mappings } = parseRelocateInputs(context);
  const catalog = enforceRelocateCatalogReadable(workspace);
  verifyRelocateDestinations(workspace, mappings);

  const byId = new Map(catalog.records.map((record) => [record.id, record]));
  const active = catalog.records
    .filter((record) => record.status === "active")
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  for (const mapping of mappings) {
    if (mapping.behaviorIds === null) continue;
    for (const id of mapping.behaviorIds) {
      const record = byId.get(id);
      if (!record) fail("unknown_behavior", `no such behavior: ${id}`, { behavior_id: id });
      if (record.status === "retired") {
        fail("behavior_retired", `${id} is retired and cannot be relocated`, { behavior_id: id });
      }
      const normalizedEntries = (record.applies_to || []).map((entry) => normalizeStoredLiteralPath(entry)).filter(Boolean);
      if (!normalizedEntries.includes(mapping.from)) {
        fail("invalid_value", `${id} applies_to does not include ${mapping.from}`, { behavior_id: id, from: mapping.from });
      }
    }
  }

  const mappingsByBehavior = new Map();
  const destsByBehavior = new Map();
  for (const mapping of mappings) {
    const matched = mapping.behaviorIds !== null
      ? mapping.behaviorIds.map((id) => byId.get(id))
      : active.filter((record) => (record.applies_to || []).some((entry) => normalizeStoredLiteralPath(entry) === mapping.from));
    if (!matched.length) {
      fail("no_change", `no active behavior matched applies_to path ${mapping.from}`, { from: mapping.from });
    }
    for (const record of matched) {
      if (!mappingsByBehavior.has(record.id)) {
        mappingsByBehavior.set(record.id, new Map());
        destsByBehavior.set(record.id, new Set());
      }
      const perBehavior = mappingsByBehavior.get(record.id);
      const existingTo = perBehavior.get(mapping.from);
      if (existingTo && stable(existingTo) !== stable(mapping.to)) {
        fail("invalid_value", `conflicting mappings for ${record.id} from ${mapping.from}`, {
          behavior_id: record.id, from: mapping.from, existing_to: existingTo, conflicting_to: mapping.to,
        });
      }
      perBehavior.set(mapping.from, mapping.to);
      for (const dest of mapping.to) destsByBehavior.get(record.id).add(dest);
    }
  }

  const targetIds = [...mappingsByBehavior.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const prepared = targetIds.map((id) => {
    const before = byId.get(id);
    const next = applyRelocateMappingsToRecord(before, mappingsByBehavior.get(id), context.now);
    if (stable(before.applies_to) === stable(next.applies_to)
      && stable(before.file_grain ?? null) === stable(next.file_grain ?? null)) {
      fail("no_change", `relocating ${id} produced no change to applies_to or file_grain`, { behavior_id: id });
    }
    validBehavior(context, next, "relocated");
    const relPath = slashPath(relative(workspace, paths.behavior(workspace, id)));
    return { before, next, relPath };
  });

  const beforeGoals = new Set();
  const beforeUnreadable = [];
  const missingAnchorsAdvisory = [];
  const relocated = prepared.map(({ before, next, relPath }) => {
    const affected = goalsAffectedByBehavior(workspace, before.id);
    for (const goalId of affected.goals) beforeGoals.add(goalId);
    beforeUnreadable.push(...affected.unreadable);
    const missing = relocateMissingAnchorsAdvisory(context, next, destsByBehavior.get(before.id));
    if (missing.length) {
      missingAnchorsAdvisory.push({ behavior_id: next.id, path: relPath, missing_anchors: missing });
    }
    return {
      behavior_id: next.id,
      path: relPath,
      before_applies_to: before.applies_to,
      after_applies_to: next.applies_to,
      behavior: shownBehavior(next),
    };
  });

  if (context.dryRun) {
    return {
      ok: true,
      command: "behavior relocate",
      applied: false,
      dry_run: true,
      ...(why ? { why } : {}),
      relocated_count: relocated.length,
      relocated,
      missing_anchors_advisory: missingAnchorsAdvisory,
      unreadable_goals: deduplicateUnreadableGoals(beforeUnreadable),
    };
  }

  const records = prepared.map((item) => item.next);
  const recordPaths = records.map((record) => paths.behavior(workspace, record.id));
  const bytesBefore = recordPaths.map((path) => readText(path));
  try {
    writeAllOrNone({
      records,
      write: (record) => writeBehavior(context, record),
      restore: (record) => writeTextAtomic(recordPaths[records.indexOf(record)], bytesBefore[records.indexOf(record)]),
      paths: recordPaths.map((path) => slashPath(relative(workspace, path))),
    });
  } catch (error) {
    if (error instanceof ControllerError && error.code === "conflict_write_incomplete") {
      fail("relocate_write_incomplete", error.message, error.details);
    }
    throw error;
  }

  const unionGoals = new Set(beforeGoals);
  const unionUnreadable = [...beforeUnreadable];
  for (const record of records) {
    const affected = goalsAffectedByBehavior(workspace, record.id);
    for (const goalId of affected.goals) unionGoals.add(goalId);
    unionUnreadable.push(...affected.unreadable);
  }
  const failedGoals = refreshGoalDocuments(workspace, unionGoals, unionUnreadable);

  return {
    ok: true,
    command: "behavior relocate",
    applied: true,
    ...(why ? { why } : {}),
    relocated_count: relocated.length,
    relocated,
    missing_anchors_advisory: missingAnchorsAdvisory,
    unreadable_goals: failedGoals,
  };
});
