// Process designer: Rodney Willis
// Pure behavior close-gate evaluators: catalog readability, anchor & pair checks,
// narrowed overlap & statement readings, conflict/retire/delta enforcement, and
// changed-set/digest utilities shared across goal close, work done, and preflight.
import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { ControllerError, existsSync, fail, loadEvents, paths, readJson } from "./core.mjs";
import {
  behaviorReadFailure, pathMatches, preservationCredited, preservationDigestForm, readBehavior,
  readableBehaviors, storedPreservationDigest, undisposedReason,
} from "./audit.mjs";
import {
  anchorReferenceRowsFromSplits, baseSplitOf, behaviorAnchorPairGap, behaviorReferenceSites,
  behaviorUnanchoredViolations, changedDeclarations, changedJsTsSplits, classifyAppliesToEntry,
  declarationsDigest, declarationsSubject, DIGEST_FORMS, digestFormOf, EXEMPT_DECLARATION_KINDS, fileAnchorIds, goalFromNarrowingBase, headerAnchorRowsFromSplits,
  listRepositoryFiles, listTrackedOrUnignoredFiles, malformedRowsFromSplits,
  repoAnchorReferenceRows, scanTestFile, splitRepoJsTsFiles, testFileMatcher, textAnchorIds,
} from "./anchors.mjs";
import { isDistributionPath, repoKind } from "./bundle.mjs";
import { changedPathProblem } from "./certification-report.mjs";
import {
  attemptNotes, behaviorsAmendedBy, behaviorsEstablishedBy, capturePreflightGate,
  committedPathProblem, enforcePassAfterBudget, enterClosePhase, newestGoalRunEvidence,
  registryAuthState, registryRunAuthenticated,
} from "./close-gates.mjs";
import { enforcePlanDivergence } from "./plan-helpers.mjs";
import { openConflictCounterparts, openConflictPairs } from "./conflicts.mjs";
import {
  changedAnchors, changedNamelessPieces, cleanMergedParentExclusions, declarationGrain, filesAtCommit,
  narrowBehaviorOverlap, narrowedFromFields, narrowingBase, oldFileAt, pathsDifferingFromHead,
  prefetchBaseVersions, pullingDeclarations, unchangedAnchoredInChanged,
} from "./narrowing.mjs";
import { behaviorLink, decidingOutcomes, outcomeEnabled, reviewCommands } from "./outcomes.mjs";
import { validateAgainst } from "./schema.mjs";
import { gitProcessEnv, runGit } from "./refstore.mjs";
import { currentHead, overlappingBehaviors, sourceChangePaths } from "./staleness.mjs";
import { isDirectoryPath, isTreeAtCommit, readRegistry, registryCredit } from "./test-registry.mjs";

/**
 * Every caller of `validChangedPath` trims before validating, so a shell's
 * trailing newline or a copy-pasted leading space doesn't turn an honest path
 * into a refusal. `String.prototype.trim()` is the wrong tool for that: its
 * WhiteSpace production also strips U+00A0 and U+FEFF, both of which
 * `validChangedPath` exists to refuse. Trimming with it first meant
 * `src/a.mjs﻿` was stripped to `src/a.mjs` before the check ever saw the
 * character it was supposed to catch — the validator was correct and never
 * ran against the bytes that mattered. Only the four ASCII whitespace
 * characters a shell or an editor plausibly pads a value with are stripped
 * here; an ordinary U+0020 space elsewhere in the path is untouched, and every
 * other Unicode "space" reaches `validChangedPath` exactly as given.
 */
// governs: B-82843dda
export function trimAsciiWhitespace(value) {
  return String(value).replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
}

/**
 * A recorded path is the *subject* of behaviour-overlap matching, never the
 * pattern — `applies_to` holds the patterns. So a wildcard here matches nothing
 * rather than everything, and someone recording `lib/**` would believe they had
 * covered a directory while overlap silently found nothing. Refused rather than
 * normalised away, because rewriting someone's path is a worse surprise than
 * telling them.
 *
 * Brackets are deliberately allowed: they are literal in a subject, and real
 * filenames contain them.
 */
// governs: B-82843dda
export function validChangedPath(rawPath, source = "--changed") {
  // macOS hands back NFD for a name a repository stores as NFC. Both spellings
  // are honest and name one file, so they must compare equal.
  const path = String(rawPath).normalize("NFC");
  const why = changedPathProblem(path);
  if (why) fail("invalid_value", `${source} ${path}: ${why}`, { path, source });
  return path;
}

/**
 * The `--unaffected` and `--deviation` remedies earlier `work done` calls
 * recorded on this goal, in log order: waivers in the `<behavior>|<why>` form
 * `parseUnaffected` reads, deviation lines as written. A recorded entry of any
 * other shape is not read, so it answers nothing and the rule it would have
 * answered still refuses.
 */
// governs: B-263666c3
export function recordedRemedies(tx) {
  const unaffected = [];
  const deviation = [];
  const statementReads = [];
  for (const event of tx.events) {
    if (event.type !== "work.completed") continue;
    const payload = event.payload || {};
    for (const item of Array.isArray(payload.statement_reads) ? payload.statement_reads : []) {
      if (typeof item?.behavior_id === "string" && typeof item.judgement === "string") statementReads.push({ behavior_id: item.behavior_id, judgement: item.judgement });
    }
    for (const item of Array.isArray(payload.unaffected) ? payload.unaffected : []) {
      if (typeof item?.behavior_id === "string" && typeof item.why === "string") unaffected.push(`${item.behavior_id}|${item.why}`);
    }
    for (const line of Array.isArray(payload.deviation) ? payload.deviation : []) {
      if (typeof line === "string") deviation.push(line);
    }
  }
  return { unaffected, deviation, statementReads };
}

/**
 * `declarationsDigest` for one behavior over the working tree: the files git
 * tracks or would not ignore that its `applies_to` matches, read as they stand
 * now, since that is the code the evidence being recorded was observed
 * against. New evidence is always stored under the `normalized` form
 * (`sha256+lf:`), so a later line-ending or BOM conversion alone leaves it
 * current. A listed path with nothing readable there (deleted, or a
 * submodule) contributes nothing, and with no matched file readable there is
 * no subject: the result is null. A workspace that is not a git repository
 * has no tracked files and no commit to bind the evidence to, so it gets no
 * digest at all (undefined); either way the evidence never counts as current
 * at close. Any other git failure propagates.
 */
// governs: B-951317f9, B-27287810, B-2c90608e
export function workingTreeDeclarationsDigest(workspace, behavior, form = "normalized") {
  if (typeof form !== "string" || !Object.hasOwn(DIGEST_FORMS, form)) {
    fail("digest_form_unknown", `Digest form ${JSON.stringify(form)} is not one of ${Object.keys(DIGEST_FORMS).join(", ")}.`, { form });
  }
  const code = workingTreeDeclarationsCode(workspace, behavior);
  // Outside git there is no digest at all (undefined), which is not the
  // null "no subject" digest a git workspace with no matched file gets.
  return code ? declarationsDigest(behavior.id, code.files, code.read, form) : undefined;
}

/**
 * The `{ files, read }` `workingTreeDeclarationsDigest` hashes, or null in a
 * workspace that is not a git repository. `listed` is the tracked-or-unignored
 * listing when the caller already holds it.
 */
// governs: B-951317f9, B-d3f53dd7
export function workingTreeDeclarationsCode(workspace, behavior, listed = undefined) {
  if (listed === undefined) listed = workingTreeListing(workspace);
  if (!listed) return null;
  const files = listed.filter((path) => (behavior.applies_to || []).some((pattern) => pathMatches(pattern, path)));
  return {
    files,
    read: (path) => {
      const absolute = join(workspace, path);
      return existsSync(absolute) && statSync(absolute).isFile() ? readFileSync(absolute, "utf8") : null;
    },
  };
}

/** The files git tracks or would not ignore, or null when the workspace is not a git repository; any other git failure propagates. */
// governs: B-951317f9
export function workingTreeListing(workspace) {
  try {
    return listTrackedOrUnignoredFiles(workspace);
  } catch (error) {
    if (/not a git repository/i.test(String(error.stderr || error.message || ""))) return null;
    throw error;
  }
}

/**
 * What each `behavior_overlap_unaddressed` entry carries beside its reason,
 * so whoever acts on the refusal need not re-derive it: `head_commit` (null
 * outside git); `stored_digest`, the digest on the newest evidence of the
 * goal's preservation constraint for the behavior (null when that evidence
 * has none, the key absent when there is none); `current_digest` and
 * `subject` by B-951317f9's rule over the code being judged -- the committed
 * HEAD at close, the working tree at `work done` -- null where there is no
 * such code to read; and `pulled_by`, from `narrowedOverlap`.
 */
// governs: B-d3f53dd7
export function overlapEntryFacts(context, tx, pulledBy, source) {
  const { workspace } = context;
  const head = currentHead(workspace) || null;
  let headFiles = null;
  let listed;
  const codeOf = (behavior) => {
    if (source === "head") return head ? headDeclarationsCode(workspace, behavior, head, headFiles ??= filesAtCommit(workspace, head)) : null;
    if (listed === undefined) listed = workingTreeListing(workspace);
    return workingTreeDeclarationsCode(workspace, behavior, listed);
  };
  return (behavior) => {
    const constraint = (tx.goal.constraints || []).find((item) => item.behavior_id === behavior.id);
    const stored = constraint ? storedPreservationDigest(constraint.id, tx.graph.nodes) : undefined;
    const code = codeOf(behavior);
    return {
      head_commit: head,
      ...(stored === undefined ? {} : { stored_digest: stored }),
      current_digest: code ? declarationsDigest(behavior.id, code.files, code.read, (typeof stored === "string" && digestFormOf(stored)) || "normalized") : null,
      subject: code ? declarationsSubject(behavior.id, code.files, code.read) : null,
      pulled_by: pulledBy(behavior),
    };
  };
}

/**
 * `declarationsDigest` for one behavior at commit `head`, over the files
 * that commit holds which its `applies_to` matches, read from the commit:
 * close compares preservation evidence with the code it judges, not with the
 * working tree. `files` is `filesAtCommit(head)`, passed in so one close
 * lists the tree once. `form` is the `DIGEST_FORMS` key the stored evidence
 * was computed under, so a legacy `sha256:` record is compared with the
 * legacy computation and a `sha256+lf:` one with the normalized one. Null
 * when HEAD holds no matched file with text: there is no subject to compare.
 */
// governs: B-32f943f0, B-951317f9, B-27287810
export function headDeclarationsDigest(workspace, behavior, head, files, form) {
  const code = headDeclarationsCode(workspace, behavior, head, files);
  return declarationsDigest(behavior.id, code.files, code.read, form);
}

/** The `{ files, read }` `headDeclarationsDigest` hashes: the matched files at `head`, read from that commit. */
// governs: B-32f943f0, B-d3f53dd7
export function headDeclarationsCode(workspace, behavior, head, files) {
  const matched = files.filter((path) => (behavior.applies_to || []).some((pattern) => pathMatches(pattern, path)));
  prefetchBaseVersions(workspace, head, matched);
  return {
    files: matched,
    read: (path) => {
      const version = oldFileAt(workspace, head, path);
      return version.exists ? version.text : null;
    },
  };
}

/**
 * Every working-tree file whose text names `behaviorId`: git-tracked files
 * plus untracked ones git would not ignore, read by `git grep` so only the
 * few files that mention the id are split; every file outside `.git` when
 * the workspace is not a git checkout. In an adopter a distribution-installed
 * file anchors to the process-source catalog, so it is left out, as close
 * leaves it out.
 */
// governs: B-f7b0ea14
export function filesNamingBehavior(context, behaviorId) {
  const { workspace } = context;
  const found = runGit(workspace, ["grep", "-l", "-z", "-I", "-F", "--untracked", "-e", behaviorId], { trim: false });
  let files;
  if (found.ok) files = found.stdout.split("\0").filter(Boolean);
  else if (found.status === 1) files = [];
  else if (/not a git repository/i.test(found.stderr)) {
    files = readdirSync(workspace, { recursive: true })
      .map((path) => String(path).split(sep).join("/"))
      .filter((path) => !/^\.git(\/|$)/.test(path) && statSync(join(workspace, path)).isFile()
        && readFileSync(join(workspace, path), "utf8").includes(behaviorId));
  } else {
    fail("git_command_failed", `git grep for ${behaviorId} failed: ${found.stderr.trim()}`, { behavior_id: behaviorId });
  }
  const isAdopter = repoKind(workspace).kind !== "process_source";
  return files.filter((path) => !(isAdopter && isDistributionPath(path, context.processRoot))).sort();
}

// governs: B-86942264, B-fe63d168
export function recordedNamedChangedSet(tx) {
  return [...new Set(
    sourceChangePaths(tx.graph).map((value) => validChangedPath(trimAsciiWhitespace(value), "recorded source change"))
  )];
}

/**
 * Every workspace-relative path outside `.gdd/` a commit in the goal's range
 * changed: `git diff --no-renames --name-only -z <from>..HEAD`, where `from`
 * is the commit close narrows from (`narrowingBase`, B-18abff70) -- the merge
 * base with the integration branch, so a merge of that branch does not hand
 * the goal another goal's paths, else `base_commit`. A rename is a deletion
 * and an addition, so both paths are asked about. A goal with no
 * `base_commit` (outside git, or older than the field) has no range and
 * derives nothing. A range git cannot read -- including one whose base commit
 * this repository no longer holds, because it was fetched shallowly, pruned, or
 * rewritten away -- or an entry that is not a repository-relative path
 * (`committedPathProblem`), refuses `changed_set_underivable` naming the range,
 * rather than being read as no committed change.
 */
// governs: B-86942264, B-889a1033
export function committedChangedPaths(context, tx) {
  const base = narrowingBase(context.workspace, tx.goal);
  if (!base.commit) return [];
  const range = `${base.commit}..HEAD`;
  const underivable = (reason) => fail("changed_set_underivable", `${tx.goalId} cannot list the paths its commits changed in ${range} (${reason}), so the changed set would be narrower than what the goal committed`, {
    goal_id: tx.goalId, range, base_commit: tx.goal.base_commit, narrowed_from: base.from, reason,
  });
  let listed;
  try {
    listed = execFileSync("git", ["-C", context.workspace, "diff", "--relative", "--no-renames", "--name-only", "-z", range, "--"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024, env: gitProcessEnv(),
    });
  } catch (error) {
    return underivable(String(error.stderr || error.message || "git failed").trim().split("\n")[0] || "git failed");
  }
  if (listed && !listed.endsWith("\0")) return underivable("git's path list did not end with a NUL");
  const excluded = cleanMergedParentExclusions(context.workspace, tx.goal, base.commit);
  const changedPaths = listed.split("\0").filter(Boolean).map((path) => path.normalize("NFC"));
  const source = changedPaths.filter((path) => path !== ".gdd" && !path.startsWith(".gdd/") && !excluded.has(path));
  for (const path of source) {
    const why = committedPathProblem(path);
    if (why) underivable(`${JSON.stringify(path)}: ${why}`);
  }
  return source;
}

// governs: B-86942264, B-fe63d168
export function recordedGoalChangedSet(context, tx) {
  return [...new Set([...recordedNamedChangedSet(tx), ...committedChangedPaths(context, tx)])];
}

/**
 * Close judges the committed HEAD. Once the changed-path list exists, a path
 * outside `.gdd/` that differs from HEAD — content, mode, deletion, or an
 * untracked or ignored add — refuses `head_not_committed` and names each
 * path. The refusal lists no behaviors. Controller state under `.gdd/` is
 * excluded because the controller writes it during the close. This runs
 * before the targeted-run check.
 */
// governs: none
export function enforceHeadCommitted(context, goalId, changed) {
  const compared = changed.filter((path) => path !== ".gdd" && !path.startsWith(".gdd/"));
  if (!compared.length) return;
  const differing = pathsDifferingFromHead(context.workspace, compared);
  if (!differing.length) return;
  fail("head_not_committed", `${goalId} cannot close while these changed paths differ from HEAD: ${differing.join(", ")}. Commit them before closing`, {
    goal_id: goalId,
    paths: differing,
  });
}

/**
 * Both catalog gates below ask the same question of the whole catalog — what
 * does it say about the paths this goal changed — and neither can answer over
 * a record that will not parse. Refusing is right: an unreadable record is not
 * a record known to govern nothing, and closing past it would let a bad merge
 * wave a goal through the overlap check it exists to fail.
 *
 * What was wrong was the shape of the refusal. `readBehavior` threw
 * `unreadable_state` from inside the gate, so a close over a corrupt sibling
 * record read as the workspace being broken rather than as this goal having
 * one file to repair first. Same answer, named file, and — unlike the
 * projections, which skip and report — still a refusal.
 *
 * An empty changed set skips it, because both gates skip it: a goal that
 * recorded no diff asks the catalog nothing.
 *
 * A `.gdd/behaviors/*.json` file whose name is not a behavior id is exactly
 * as unreadable as one that fails to parse under its own id — `listBehaviors`
 * filters it out before either gate below ever sees it, which is why
 * `readableBehaviors`' `misnamed` field is folded in here rather than left to
 * a caller that has no id to find it by.
 */
// governs: B-73358733, B-11c2cd37
export function enforceReadableCatalog(context, tx, changed) {
  if (!changed.length) return;
  const catalog = readableBehaviors(context.workspace);
  const behaviors = catalog.unreadable
    .map((behaviorId) => behaviorReadFailure(context.workspace, behaviorId))
    .filter(Boolean)
    .concat(catalog.misnamed);
  if (!behaviors.length) return;
  fail("behavior_state_unreadable",
    `${tx.goalId} changed ${changed.join(", ")}, and ${behaviors.map((item) => item.path).join(", ")} could not be read, `
    + "so whether a behavior governing those paths is still unaddressed is unknown; repair the file and close again",
    { goal_id: tx.goalId, changed, behaviors });
}

/**
 * Every `{ path, line, text }` malformed-comment row, and every `{ path,
 * line, behavior_id }` governs/verifies reference, across a map of path ->
 * split (as `changedJsTsSplits` returns). One row per occurrence, not
 * deduplicated: a reference repeated on two declarations is two things to
 * fix, and folding them into one would understate what the refusal names.
 * A governs:/verifies: comment in a file's header, above every declaration,
 * anchors nothing, so it is a malformed row too, marked `where: "header"`.
 */
// governs: B-825d86ac
export function anchorRowsFromSplits(splits, isTest) {
  return {
    malformed: [...malformedRowsFromSplits(splits, isTest), ...headerAnchorRowsFromSplits(splits)],
    references: anchorReferenceRowsFromSplits(splits),
  };
}

/**
 * The anchors S5 checks in every file a behavior this goal promised to
 * retire (`tx.goal.retires`) still `applies_to`, once that behavior already
 * reads `retired` -- `behavior remove` runs before this close, not as part
 * of it. Each such JS/TS or S8-language file is read whole, whether or not
 * it is on `--changed`, and every anchor in it is checked, not only the
 * retired id's own: `unknown` holds the `{ path, line, behavior_id }` rows
 * naming no behavior record, `retired` the rows naming a retired one. A
 * directory, glob, `.json` or unknown-extension entry is skipped: none of
 * those carries an anchor at all, per S8.
 */
// governs: B-825d86ac, B-154c1b4f
export function retirePromiseAnchorRows(context, tx) {
  const isAdopter = repoKind(context.workspace).kind !== "process_source";
  const files = new Set();
  for (const id of tx.goal.retires || []) {
    if (!existsSync(paths.behavior(context.workspace, id))) continue;
    // An unreadable record here is `enforceRetires`' refusal to make, not this
    // one's: it runs right after this and reads the same file the same way
    // `enforceReadableCatalog` does, so a corrupt record still refuses
    // `behavior_state_unreadable` rather than a raw `unreadable_state` thrown
    // out of a gate that never expected to be the one holding the bad news.
    if (behaviorReadFailure(context.workspace, id)) continue;
    const record = readBehavior(context.workspace, id);
    if (record.status !== "retired") continue;
    for (const entry of record.applies_to || []) {
      const kind = classifyAppliesToEntry(context.workspace, entry);
      if (kind !== "jsts" && kind !== "s8") continue;
      // An adopter never edits a file the distribution installs -- the next
      // `gdd install` overwrites it -- so a dangling anchor left there by the
      // process-source catalog is not this repository's to fix.
      if (isAdopter && isDistributionPath(entry, context.processRoot)) continue;
      if (!existsSync(join(context.workspace, entry))) continue;
      files.add(entry);
    }
  }
  const unknown = [];
  const retired = [];
  if (!files.size) return { unknown, retired };
  const list = [...files];
  const { splits } = splitRepoJsTsFiles(context.workspace, list);
  for (const ref of repoAnchorReferenceRows(context.workspace, list, splits)) {
    if (!existsSync(paths.behavior(context.workspace, ref.behavior_id))) unknown.push(ref);
    else if (!behaviorReadFailure(context.workspace, ref.behavior_id)
      && readBehavior(context.workspace, ref.behavior_id).status === "retired") retired.push(ref);
  }
  return { unknown, retired };
}

/** `rows` with each `{ path, line, behavior_id }` kept once, first occurrence first. */
// governs: B-825d86ac
export function distinctAnchorRows(rows) {
  const seen = new Set();
  return rows.filter((row) => {
    const key = `${row.path}\u0000${row.line}\u0000${row.behavior_id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// governs: B-b8f18de9
export function declarationsChangedFromBase(context, tx, path, afterSplit) {
  return changedDeclarations(baseSplitOf(context, tx, path), afterSplit);
}

// governs: B-b8f18de9, B-eb11db28
export function declarationsRequiringClassification(context, tx, path, afterSplit) {
  const decision = declarationGrain(context.workspace, tx.goal.base_commit, path);
  if (decision.grain === "declaration") {
    const namedAfter = afterSplit.declarations.filter((decl) => decl.name !== null);
    const afterNames = new Set(namedAfter.map((decl) => decl.name));
    const changedNamed = namedAfter.filter((decl) => decision.changed.includes(decl.name) && afterNames.has(decl.name));
    // A narrowed file's nameless pieces are no longer identical between
    // versions -- a changed one narrows now instead of sending the path to
    // file grain -- so each one this comparison names is demanded, the same
    // way a changed named declaration is. Compared against the decision's
    // own base split so the demand reads the split being classified rather
    // than trusting its nameless pieces to sit at the same positions.
    const changedNameless = changedNamelessPieces(decision.before, afterSplit).changed.map((piece) => piece.declaration);
    return [...changedNamed, ...changedNameless];
  }
  if (decision.reason === "no_base_commit" || decision.reason === "base_commit_unreachable") return [];
  if (
    decision.reason === "header_changed"
    || decision.reason === "nameless_declaration_changed"
    || decision.reason === "declarations_reordered"
    || decision.reason === "declarations_hidden"
  ) {
    return declarationsChangedFromBase(context, tx, path, afterSplit);
  }
  // added_file, an "*_at_base" split failure, or any other reason not listed
  // above: every declaration of the new version, named or not.
  return afterSplit.declarations;
}

/**
 * Every changed declaration this goal must classify, exempting `import`,
 * `reexport`, `exports` and TypeScript `type`/`interface` declarations (see
 * `unclassifiedDeclarationRows`). Close and `work done` both call this, so
 * what `work done` lets past is never refused at close.
 */
// governs: B-b8f18de9, B-b6b0b8a2
export function declarationClassificationGaps(context, tx, splits) {
  const gaps = [];
  const comparison = splits.size ? { goal: goalFromNarrowingBase(context, tx.goal) } : tx;
  for (const [path, split] of splits) {
    const targets = declarationsRequiringClassification(context, comparison, path, split);
    for (const decl of targets) {
      if (EXEMPT_DECLARATION_KINDS.has(decl.kind)) continue;
      const classified = decl.governs !== null || decl.verifies.length > 0;
      if (!classified) gaps.push({ path, line: decl.start_line, name: decl.name === null ? "(nameless)" : decl.name });
    }
  }
  return gaps;
}

/** Every active behavior this goal captured or amended, ordered by id. */
// governs: B-ac492e48
export function behaviorsToAnchor(context, tx) {
  return readableBehaviors(context.workspace).records.filter((record) =>
    record.status === "active"
    && (record.source?.goal_id === tx.goalId || (record.amended_by || []).includes(tx.goalId)))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Any conflict this goal reported that is still open refuses
 * `conflict_unresolved`. Runs right after `enforceAnchors`, and
 * before `enforceRetires`, so an unresolved pair is named before any
 * disposition is weighed; reads through `readableBehaviors`, which
 * `enforceReadableCatalog` has already found legible for this close. Not
 * scoped to `changed`: the conflict is on the catalog, not on a path.
 */
// governs: B-b53a0244
export function enforceConflicts(context, tx) {
  const catalog = readableBehaviors(context.workspace);
  // A conflict is on the catalog, not on a changed path, so this gate cannot
  // take `enforceReadableCatalog`'s empty-changed-set exemption: a pair whose
  // records will not parse would otherwise vanish from the scan below and a
  // goal that recorded it would close. The reads that decide still refuse
  // over an unparseable record (B-73358733), and this decides.
  const unreadable = catalog.unreadable
    .map((behaviorId) => behaviorReadFailure(context.workspace, behaviorId))
    .filter(Boolean)
    .concat(catalog.misnamed);
  if (unreadable.length) {
    fail("behavior_state_unreadable",
      `${unreadable.map((item) => item.path).join(", ")} could not be read, so whether a conflict recorded under ${tx.goalId} is still open is unknown; repair the file and close again`,
      { goal_id: tx.goalId, behaviors: unreadable });
  }
  const open = openConflictPairs(catalog.records)
    .filter((pair) => pair.goal_id === tx.goalId);
  if (!open.length) return;
  fail("conflict_unresolved", `${tx.goalId} recorded ${open.length} conflict${open.length === 1 ? "" : "s"} still open: ${open.map((pair) => pair.behaviors.join(" / ")).join("; ")}`, {
    goal_id: tx.goalId,
    conflicts: open.map((pair) => ({ behaviors: pair.behaviors, kind: pair.kind })),
  });
}

// governs: B-825d86ac, B-ac492e48, B-b8f18de9, B-154c1b4f, B-647ba0be, B-473384e9
export function enforceAnchors(context, tx, changed, { collectBlockers = null } = {}) {
  const runGate = (fn) => (collectBlockers ? capturePreflightGate(collectBlockers, "behavior_gates", fn) : fn());
  const isAdopter = repoKind(context.workspace).kind !== "process_source";
  // A distribution-installed file (`.gdd-controller/`, `.gdd-app/`, the
  // rendered client surfaces) anchors to the process-source behavior catalog.
  // An adopter cannot edit it and the next `gdd install` overwrites it
  // regardless, so its anchors, classification, and coverage are that
  // repository's concern, never this one's.
  const relevantChanged = isAdopter ? changed.filter((path) => !isDistributionPath(path, context.processRoot)) : changed;
  // A test checks a rule and never decides one (plan §7): a changed test file
  // carries no `governs:` comment of any form, and its helpers are never
  // asked for a classification.
  let isTest = () => false;
  if (relevantChanged.length) {
    const okMatcher = runGate(() => { isTest = testFileMatcher(context); });
    if (collectBlockers && !okMatcher) return;
  }
  const governsInTests = [];
  const unscannable = [];
  for (const path of relevantChanged.filter(isTest)) {
    const absolute = join(context.workspace, path);
    if (!existsSync(absolute) || lstatSync(absolute).isDirectory()) continue;
    const scan = scanTestFile(readFileSync(absolute, "utf8"), path);
    for (const row of scan.rows) governsInTests.push({ path, ...row });
    if (scan.unscannable) unscannable.push({ path, ...scan.unscannable });
  }
  // The scanner fails closed (lib/comments.mjs rule 6): a test file whose
  // comments it cannot decide is refused, never assumed clean.
  runGate(() => {
    if (unscannable.length) {
      fail("test_file_unscannable", `${tx.goalId} changed test files whose comments cannot be scanned: ${unscannable.map((row) => `${row.path}:${row.line} ${row.construct}`).join("; ")}`, {
        goal_id: tx.goalId, files: unscannable,
      });
    }
  });
  runGate(() => {
    if (governsInTests.length) {
      fail("governs_in_test_file", `${tx.goalId} changed test files that carry governs: comments; a test case carries // verifies: and a helper carries nothing`, {
        goal_id: tx.goalId, comments: governsInTests,
      });
    }
  });
  const splits = relevantChanged.length ? changedJsTsSplits(context.workspace, relevantChanged) : new Map();
  const found = anchorRowsFromSplits(splits, isTest);
  const malformed = [...found.malformed];
  const references = found.references;
  // An explained exemption belongs on a test. The same comment in a file
  // that is not a test is not that form.
  for (const [path, split] of splits) {
    if (isTest(path)) continue;
    for (const decl of split.declarations) {
      if (!decl.verifies_none) continue;
      malformed.push({ path, line: decl.start_line, text: `// verifies: none — ${decl.verifies_none}` });
    }
  }
  runGate(() => {
    if (malformed.length) {
      const inHeader = malformed.some((row) => row.where === "header");
      // `// governs: none` is well formed on its own, so a malformed row
      // carrying exactly that text is the none-beside-ids conflict -- most
      // often per-member comments inside one class, which is one declaration.
      const noneBesideIds = malformed.some((row) => row.where !== "header" && /^\/\/\s*governs:\s*none\s*$/.test(row.text));
      const reasons = [
        inHeader ? "; a governs: or verifies: comment above every declaration anchors nothing, so move it onto the declaration it describes" : "",
        noneBesideIds ? "; a governs: none beside governs ids on the same declaration contradicts them -- a class and its members are one declaration whose governs is the union of every governs: comment in it, so classify the class once, with the ids its members decide" : "",
      ].join("");
      fail("anchor_malformed", `${tx.goalId} carries malformed anchor comments${reasons}`, {
        goal_id: tx.goalId, anchors: malformed,
      });
    }
  });

  const promised = retirePromiseAnchorRows(context, tx);
  const unknown = distinctAnchorRows([
    ...references.filter((ref) => !existsSync(paths.behavior(context.workspace, ref.behavior_id))),
    ...promised.unknown,
  ]);
  runGate(() => {
    if (unknown.length) {
      fail("anchor_unknown_behavior", `${tx.goalId} anchors name a behavior that does not exist`, {
        goal_id: tx.goalId, anchors: unknown,
      });
    }
  });

  const retiredFromChanged = references.filter((ref) => existsSync(paths.behavior(context.workspace, ref.behavior_id))
    && readBehavior(context.workspace, ref.behavior_id).status === "retired");
  const retired = distinctAnchorRows([...retiredFromChanged, ...promised.retired]);
  runGate(() => {
    if (retired.length) {
      fail("anchor_retired_behavior", `${tx.goalId} anchors name a retired behavior`, {
        goal_id: tx.goalId, anchors: retired,
      });
    }
  });

  const declarations = declarationClassificationGaps(context, tx, new Map([...splits].filter(([path]) => !isTest(path))));
  runGate(() => {
    if (declarations.length) {
      fail("declaration_unclassified", `${tx.goalId} changed declarations that state no governs or verifies`, {
        goal_id: tx.goalId, declarations,
      });
    }
  });

  runGate(() => enforceSubjectsKept(context, tx, changed));
  runGate(() => enforceCapturedAnchored(context, tx));
  runGate(() => enforceAnchorPair(context, tx));
}

/**
 * `behavior_subject_lost`: an active behavior that a `governs:` anchor outside
 * tests named, at the goal's `base_commit`, in one of the changed paths, and
 * that no `governs:` anchor outside tests names anywhere in the working tree
 * now. Its code is gone and only the tests that verify it remain, so it cannot
 * be preserved: it is re-anchored on the declaration that now decides it, or
 * retired. A behavior with no such anchor at the base -- file grain, or never
 * anchored -- has nothing to lose and is never asked. Without a base commit,
 * or in a workspace that is not a git checkout, there is no base to read, and
 * an unreachable base reads as holding no file at all.
 */
// governs: B-77b78409, B-bcddb8c8
export function enforceSubjectsKept(context, tx, changed) {
  const base = tx.goal.base_commit;
  if (!base || !changed.length || !existsSync(join(context.workspace, ".git"))) return;
  const isAdopter = repoKind(context.workspace).kind !== "process_source";
  const isTest = testFileMatcher(context);
  const outsideTests = (path) => !isTest(path) && !path.startsWith(".gdd/")
    && !(isAdopter && isDistributionPath(path, context.processRoot));
  const lostFrom = new Map();
  for (const path of changed.filter(outsideTests)) {
    const before = oldFileAt(context.workspace, base, path);
    if (!before.exists) continue;
    const was = textAnchorIds(before.text, path);
    if (!was.size) continue;
    const now = fileAnchorIds(context.workspace, path);
    for (const id of was) {
      if (now.has(id)) continue;
      if (!lostFrom.has(id)) lostFrom.set(id, []);
      lostFrom.get(id).push(path);
    }
  }
  const active = [...lostFrom.keys()].filter((id) => existsSync(paths.behavior(context.workspace, id))
    && !behaviorReadFailure(context.workspace, id)
    && readBehavior(context.workspace, id).status === "active");
  if (!active.length) return;
  const stillAnchored = new Set();
  for (const path of listRepositoryFiles(context.workspace).filter(outsideTests)) {
    const kind = classifyAppliesToEntry(context.workspace, path);
    if (kind !== "jsts" && kind !== "s8") continue;
    const absolute = join(context.workspace, path);
    if (!existsSync(absolute)) continue;
    const text = readFileSync(absolute, "utf8");
    const mentioned = active.filter((id) => !stillAnchored.has(id) && text.includes(id));
    if (!mentioned.length) continue;
    const ids = textAnchorIds(text, path);
    for (const id of mentioned) if (ids.has(id)) stillAnchored.add(id);
  }
  const lost = active.filter((id) => !stillAnchored.has(id)).sort();
  if (!lost.length) return;
  const named = lost.join(", ");
  fail("behavior_subject_lost", `${named} had a governs: anchor outside tests at ${base.slice(0, 12)} and has none now; only tests remain, so it cannot be preserved: re-anchor it with // governs: on the declaration that now decides it, or retire it with goal amend --retires and behavior remove`, {
    goal_id: tx.goalId,
    base_commit: base,
    behaviors: lost.map((id) => ({ behavior_id: id, statement: readBehavior(context.workspace, id).statement, lost_from: lostFrom.get(id).sort() })),
    remedies: [
      { remedy: "re-anchor", how: `put // governs: ${lost[0]} on the declaration outside tests that now decides it` },
      { remedy: "retire", how: `gdd goal amend --goal ${tx.goalId} --retires ${lost[0]}, then gdd behavior remove --behavior ${lost[0]}` },
    ],
  });
}

/**
 * A behavior this goal captured or amended carries an anchor over every path
 * it applies to, else `behavior_unanchored` naming each gap. The last of
 * close's anchor gates, and the one `work done` also runs.
 */
// governs: B-ac492e48, B-154c1b4f, B-7d152660
export function enforceCapturedAnchored(context, tx) {
  const isAdopter = repoKind(context.workspace).kind !== "process_source";
  const unanchoredBehaviors = [];
  for (const behavior of behaviorsToAnchor(context, tx)) {
    for (const violation of behaviorUnanchoredViolations(context.workspace, behavior)) {
      if (isAdopter && isDistributionPath(violation.path, context.processRoot)) continue;
      unanchoredBehaviors.push({ behavior_id: behavior.id, ...violation });
    }
  }
  if (unanchoredBehaviors.length) {
    fail("behavior_unanchored", `${tx.goalId} recorded a behavior with no anchor over one of its applies_to paths`, {
      goal_id: tx.goalId, behaviors: unanchoredBehaviors,
    });
  }
}

/**
 * A behavior this goal captured or amended carries both kinds of anchor: a
 * `governs:` anchor and a test case whose `verifies:` names it. Close refuses
 * `behavior_unverified` for the first without the second, and
 * `behavior_ungoverned` for the second without the first unless the record's
 * `file_grain` reasons say no single declaration decides the rule. Each row
 * names where the anchor it has was found and the files looked in for the
 * other. Close only: `work done` runs `enforceCapturedAnchored` alone, so a
 * test written after the code does not block recording the work.
 */
// governs: B-ac492e48
export function enforceAnchorPair(context, tx) {
  const isAdopter = repoKind(context.workspace).kind !== "process_source";
  const isTest = testFileMatcher(context);
  const gaps = [];
  for (const behavior of behaviorsToAnchor(context, tx)) {
    const appliesTo = behavior.applies_to || [];
    if (isAdopter && appliesTo.length && appliesTo.every((path) => isDistributionPath(path, context.processRoot))) continue;
    // Records, events and plans under .gdd/ name the id without anchoring it.
    const files = filesNamingBehavior(context, behavior.id).filter((path) => !path.startsWith(".gdd/"));
    const gap = behaviorAnchorPairGap(behavior, behaviorReferenceSites(context.workspace, files, behavior.id, { isTest }), files);
    if (gap) gaps.push(gap);
  }
  const named = (rows) => rows.map((row) => row.behavior_id).join(", ");
  const unverified = gaps.filter((gap) => gap.needs === "verifies");
  if (unverified.length) {
    fail("behavior_unverified", `${tx.goalId} recorded ${named(unverified)} with a governs: anchor and no test case with a verifies: naming it`, {
      goal_id: tx.goalId, behaviors: unverified,
    });
  }
  const ungoverned = gaps.filter((gap) => gap.needs === "governs");
  if (ungoverned.length) {
    fail("behavior_ungoverned", `${tx.goalId} recorded ${named(ungoverned)} with a test case verifying it and no governs: anchor, with no file_grain reason that no single declaration decides it`, {
      goal_id: tx.goalId, behaviors: ungoverned,
    });
  }
}

/**
 * `--retires` is a promise. Close refuses if any named behavior is still active.
 *
 * The read that decides is guarded like every other read on this path. It used
 * to be bare, which made the one record a `--retires` goal is guaranteed to
 * read the one that could still refuse as `unreadable_state` with an absolute
 * path — the workspace-is-broken shape `enforceReadableCatalog` was added to
 * replace. Running that check first covers the ordinary case; this covers the
 * rest, because a goal that recorded no diff takes the exemption there and
 * still owes an answer here.
 */
// governs: B-73358733, B-392ee308, B-a895b845
export function enforceRetires(context, tx) {
  const pending = [];
  const unreadable = [];
  for (const id of tx.goal.retires || []) {
    if (!existsSync(paths.behavior(context.workspace, id))) {
      pending.push({ behavior_id: id, reason: "missing" });
      continue;
    }
    const failure = behaviorReadFailure(context.workspace, id);
    if (failure) {
      unreadable.push(failure);
      continue;
    }
    const record = readBehavior(context.workspace, id);
    if (record.status === "active") pending.push({ behavior_id: id, reason: "still_active" });
  }
  if (unreadable.length) {
    fail("behavior_state_unreadable",
      `${tx.goalId} promised to retire ${unreadable.map((item) => item.behavior_id).join(", ")}, `
      + `and ${unreadable.map((item) => item.path).join(", ")} could not be read, `
      + "so whether the promise was kept is unknown; repair the file and close again",
      { goal_id: tx.goalId, behaviors: unreadable });
  }
  if (pending.length) {
    fail("retire_not_completed", `${tx.goalId} promised to retire ${pending.map((item) => item.behavior_id).join(", ")} and has not`, {
      goal_id: tx.goalId, pending,
    });
  }
}

/** A waiver's reason has to be a sentence, not a shrug. */
// governs: B-2610745a
export const UNAFFECTED_REASON_MINIMUM = 20;

/**
 * Pure parser for `--unaffected` `<behavior-ref>|<why>` entries using caller-supplied `resolveBehaviorFn`.
 */
// governs: B-2610745a, B-263666c3, B-7d152660
export function parseUnaffectedEntryList(context, entries, resolveBehaviorFn) {
  const waived = [];
  const tooShort = [];
  for (const raw of entries) {
    const separator = raw.indexOf("|");
    if (separator === -1) {
      fail("unaffected_unjustified", `--unaffected ${raw} names a behavior and no reason; pass "<behavior-ref>|<why>"`, {
        given: raw, minimum: UNAFFECTED_REASON_MINIMUM,
      });
    }
    const reference = raw.slice(0, separator).trim();
    if (!reference) {
      fail("missing_argument", `--unaffected ${raw} states no behavior before the "|"`, { flag: "--unaffected", given: raw });
    }
    const behaviorId = resolveBehaviorFn(context, reference);
    const why = raw.slice(separator + 1).trim();
    // A reason too short to say anything is not credited; the overlap check
    // names the behavior `waiver_too_short` beside every other one to fix.
    (why.length < UNAFFECTED_REASON_MINIMUM ? tooShort : waived).push({ behavior_id: behaviorId, why });
  }
  return { waived, tooShort };
}

/**
 * Pure parser for `--unaffected-outcome` `<outcome-ref>|<why>` entries using caller-supplied `resolveOutcomeIdFn`.
 */
// governs: B-67c7817e
export function parseUnaffectedOutcomeList(context, tx, entries, resolveOutcomeIdFn) {
  return entries.map((given) => {
    const raw = String(given);
    const separator = raw.indexOf("|");
    if (separator === -1) {
      fail("unaffected_unjustified", `--unaffected-outcome ${raw} names an outcome and no reason; pass "<outcome-ref>|<why>"`, {
        given: raw, minimum: UNAFFECTED_REASON_MINIMUM,
      });
    }
    const reference = raw.slice(0, separator).trim();
    if (!reference) {
      fail("missing_argument", `--unaffected-outcome ${raw} states no outcome before the "|"`, { flag: "--unaffected-outcome", given: raw });
    }
    const outcomeId = resolveOutcomeIdFn(context, reference);
    const why = raw.slice(separator + 1).trim();
    if (why.length < UNAFFECTED_REASON_MINIMUM) {
      fail("unaffected_unjustified", `--unaffected-outcome ${outcomeId} states ${why.length} characters of reason; at least ${UNAFFECTED_REASON_MINIMUM} are needed`, {
        outcome_id: outcomeId, why, minimum: UNAFFECTED_REASON_MINIMUM,
      });
    }
    if ((tx.goal.outcomes || []).includes(outcomeId)) {
      fail("outcome_waived_but_delivered", `${tx.goalId} names ${outcomeId} as an outcome it delivers or changes, so its behaviors cannot be waived as unaffected; answer each one`, {
        goal_id: tx.goalId, outcome_id: outcomeId,
      });
    }
    return { outcome_id: outcomeId, why };
  });
}

/**
 * In an outcome-enabled repository every behavior a goal captured or amended
 * names the outcome it supports or the one it protects as plumbing; a closing
 * goal whose own catalog writes left one unlinked refuses
 * `behavior_outcome_unlinked` naming each, with the command that links it.
 * Retired records are past linking and are not asked.
 */
// governs: B-12427ea6
export function enforceOutcomeLinks(context, tx) {
  if (!outcomeEnabled(context.workspace, { strict: true })) return;
  const touched = [...new Set([...behaviorsEstablishedBy(context, tx.goalId), ...behaviorsAmendedBy(context, tx.goalId)])].sort();
  const unlinked = touched.filter((id) => {
    const record = readBehavior(context.workspace, id);
    return record.status === "active" && !behaviorLink(record).kind;
  });
  if (unlinked.length) {
    fail("behavior_outcome_unlinked", `${tx.goalId} captured or amended ${unlinked.join(", ")} without naming the outcome ${unlinked.length === 1 ? "it supports" : "each supports"}; run behavior amend --behavior <id> --supports O-… (or --plumbing-protects O-… --plumbing-reason "…")`, {
      goal_id: tx.goalId, behaviors: unlinked,
    });
  }
}

/**
 * A goal that changed code says what the application now does differently. One
 * of three records is that statement: a behavior captured with `--goal`, one
 * amended with `--goal`, or one this goal promised to retire and has (checked
 * immediately above by `enforceRetires`, so every id still on `goal.retires`
 * here is genuinely retired). None of the three and the goal changed code
 * without touching the catalog, which is exactly how the catalog fell behind
 * the application: nothing ever asked.
 *
 * `--unaffected` is deliberately not a delta. A waiver is the absence of a
 * statement about what changed — it says this behavior was not involved — so
 * counting it would let a goal satisfy the rule by disclaiming every behavior
 * it touched, which is the opposite of the point.
 *
 * An empty changed set is unaffected by the rule, the same exemption
 * `enforceBehaviorOverlap` takes for the same reason: a goal that recorded no
 * diff made no claim to check, and refusing it would block whatever goal
 * shapes legitimately change nothing.
 *
 * No predicate can tell a real sentence from a vacuous one, and this one does
 * not try. What it buys is that the sentence exists and is short enough for a
 * person to read; whether it says anything is a judgement acceptance makes.
 */
// governs: B-5c7e12da
export function enforceBehaviorDelta(context, tx, changed) {
  if (!changed.length) return;
  const established = behaviorsEstablishedBy(context, tx.goalId);
  const amended = behaviorsAmendedBy(context, tx.goalId);
  const retired = [...(tx.goal.retires || [])];
  if (established.length || amended.length || retired.length) return;
  fail("no_behavior_delta", `${tx.goalId} changed ${changed.join(", ")} and recorded no behavior delta: capture what the change established, amend a statement it made inaccurate, or retire a behavior it removed. A waiver is not a delta.`, {
    goal_id: tx.goalId, changed,
  });
}

/**
 * `narrowBehaviorOverlap`'s `(id) => record | null` for the
 * `verified_by_changed_test` addition: an id can name a behavior outside
 * every changed path's own F(p), so the addition needs its own lookup rather
 * than reusing the per-file candidate lists. Excludes what
 * `overlappingBehaviors` already excludes — missing, unreadable, not active,
 * or carrying a defect — so an addition can never resurrect a behavior
 * close's other gates have already set aside.
 */
// governs: B-18abff70
export function lookupActiveBehaviorForNarrowing(workspace, id) {
  if (!existsSync(paths.behavior(workspace, id))) return null;
  let record;
  try {
    record = readBehavior(workspace, id);
  } catch {
    return null;
  }
  if (record.status !== "active" || record.defect) return null;
  return record;
}

/** The refusal a `--unaffected` reason under the minimum has always carried. */
// governs: B-2610745a
export function refuseShortWaiver({ behavior_id: behaviorId, why }) {
  fail("unaffected_unjustified", `--unaffected ${behaviorId} states ${why.length} characters of reason; at least ${UNAFFECTED_REASON_MINIMUM} are needed`, {
    behavior_id: behaviorId, why, minimum: UNAFFECTED_REASON_MINIMUM,
  });
}

/**
 * The ids among `ids` that at least one tracked test file verifies: a
 * `// verifies:` anchor naming them, read the way `audit --anchors` reads one
 * (a split declaration, the fallback line for a file that will not split, or
 * another language's whole-line form). A test file carries no `governs:`, so
 * every reference row in one is a verifies. Close judges the committed HEAD,
 * so the test files are the ones HEAD holds, read as HEAD holds them: an
 * uncommitted edit changes nothing here. Only a file whose text mentions a
 * wanted id is read further, and a workspace that is not a git checkout, or
 * has no HEAD, has no committed tests and so no verifying ones.
 */
// governs: B-32f943f0, B-d3f53dd7
export function behaviorsWithVerifyingTest(context, ids) {
  const wanted = new Set(ids);
  if (!wanted.size || !existsSync(join(context.workspace, ".git"))) return new Set();
  const head = currentHead(context.workspace);
  if (!head) return new Set();
  const isTest = testFileMatcher(context);
  const isAdopter = repoKind(context.workspace).kind !== "process_source";
  const tests = filesAtCommit(context.workspace, head)
    .filter((path) => isTest(path) && !(isAdopter && isDistributionPath(path, context.processRoot)));
  prefetchBaseVersions(context.workspace, head, tests);
  const readHeadText = (path) => {
    const version = oldFileAt(context.workspace, head, path);
    return version.exists ? version.text : null;
  };
  const mentioning = tests.filter((path) => {
    const text = readHeadText(path);
    return text !== null && [...wanted].some((id) => text.includes(id));
  });
  const { splits } = splitRepoJsTsFiles(context.workspace, mentioning, { readText: readHeadText });
  return new Set(repoAnchorReferenceRows(context.workspace, mentioning, splits, readHeadText)
    .map((row) => row.behavior_id).filter((id) => wanted.has(id)));
}

/**
 * The behaviors a controller-run test result passed, from the newest
 * admissible `test_run` evidence of this goal: its `passed_behaviors`, counted
 * only when the run passed, was taken on a clean checkout, and ran at the
 * closing commit. Evidence recorded before the field existed names none.
 */
// governs: B-32f943f0, B-d3f53dd7, B-9a89b952
// governs: B-b7d67e23
export function controllerRunPassedBehaviors(context, tx) {
  if (tx.goal.test_registry_required === true) return registryPassedCredit(context, tx);
  const passed = (ids) => ({ passed: ids, exitOnly: new Set() });
  if (context.closeCheck) return passed(closeCheckPassedBehaviors(context, tx));
  const attributes = newestGoalRunEvidence(tx)?.attributes;
  if (!attributes || attributes.verdict !== "pass" || attributes.dirty !== false) return passed(new Set());
  const head = currentHead(context.workspace);
  if (!head || attributes.commit !== head || !Array.isArray(attributes.passed_behaviors)) return passed(new Set());
  return passed(new Set(attributes.passed_behaviors.filter((id) => typeof id === "string")));
}

/**
 * On a registry goal, the behaviors a standing PASS speaks for, whichever run
 * and commit each passed in. `close-check` judges the commit it was given and,
 * like its other gates, cannot authenticate run records local to another clone.
 */
// governs: B-b7d67e23
export function registryPassedCredit(context, tx) {
  const none = { passed: new Set(), exitOnly: new Set() };
  const read = readRegistry(context.workspace, context.processRoot, tx.goalId, tx.events);
  if (read.state !== "available") return none;
  const commit = context.closeCheck?.rev ?? currentHead(context.workspace);
  if (!commit) return none;
  const state = registryAuthState();
  return registryCredit(context.workspace, read.registry, commit, (entry) => registryRunAuthenticated(context, tx, entry, state));
}

/**
 * The same, for `close-check`: the newest admissible clean `test_run`
 * evidence whose commit has the tree being judged everywhere outside
 * `.gdd/goals/` and `.gdd/close-attempts/`, counted only when it passed. The
 * commit carrying a run into `graph.json` changes only goal state, so a run
 * taken just before it matches; any other change, `.gdd/tests.json` or the
 * catalog included, voids the match.
 */
// governs: B-9a89b952
export function closeCheckPassedBehaviors(context, tx) {
  const { rev, gitWorkspace } = context.closeCheck;
  const runs = tx.graph.nodes.filter(node => node.type === "evidence" && node.status === "verified"
    && node.attributes?.kind === "test_run" && node.attributes.subject_id === tx.goalId
    && node.attributes.admissible !== false
    && tx.graph.edges.some(edge => edge.source === node.id && edge.target === tx.goalId && edge.relation === "verifies"))
    .sort((a, b) => b.id.localeCompare(a.id, "en", { numeric: true }));
  const matching = runs.find(({ attributes }) => attributes.dirty === false && typeof attributes.commit === "string"
    && /^[0-9a-f]{40,64}$/.test(attributes.commit)
    && runGit(gitWorkspace, ["diff", "--quiet", attributes.commit, rev, "--", ".", ":!.gdd/goals", ":!.gdd/close-attempts"]).ok);
  const attributes = matching?.attributes;
  if (!attributes || attributes.verdict !== "pass" || !Array.isArray(attributes.passed_behaviors)) return new Set();
  return new Set(attributes.passed_behaviors.filter((id) => typeof id === "string"));
}

/**
 * Extract, deduplicate, and deterministically sort `declarations_hidden`
 * offending declaration spans across `grain` rows.
 */
// governs: B-d3f53dd7, B-473384e9, B-bf86bcf8
export function declarationsHiddenSources(grain) {
  if (!Array.isArray(grain)) return [];
  const asciiCmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const collected = [];
  for (const row of grain) {
    if (!row || typeof row !== "object") continue;
    if (row.grain !== "file" || row.reason !== "declarations_hidden") continue;
    if (typeof row.path !== "string" || !row.path.length || !Array.isArray(row.offending_lines)) continue;
    for (const entry of row.offending_lines) {
      if (!entry || typeof entry !== "object") continue;
      if (entry.side !== "base" && entry.side !== "head") continue;
      if (!Number.isInteger(entry.line) || entry.line < 1) continue;
      if (!Number.isInteger(entry.end_line) || entry.end_line < entry.line) continue;
      if (typeof entry.kind !== "string" || !entry.kind.length) continue;
      if (typeof entry.detail !== "string" || !entry.detail.length) continue;
      collected.push({
        path: row.path,
        side: entry.side,
        line: entry.line,
        end_line: entry.end_line,
        kind: entry.kind,
        detail: entry.detail,
      });
    }
  }
  collected.sort((a, b) => (
    asciiCmp(a.path, b.path)
    || a.line - b.line
    || a.end_line - b.end_line
    || (a.side === b.side ? 0 : a.side === "head" ? -1 : 1)
    || asciiCmp(a.kind, b.kind)
    || asciiCmp(a.detail, b.detail)
  ));
  const seen = new Set();
  const unique = [];
  for (const item of collected) {
    const key = `${item.path}\t${item.side}\t${item.line}\t${item.end_line}\t${item.kind}\t${item.detail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

/**
 * Concise text summary of `declarationsHiddenSources`, bounded to the first
 * `limit` `path:line-end_line` items plus `(+N more)`.
 */
// governs: B-d3f53dd7, B-473384e9, B-bf86bcf8
export function formatDeclarationsHiddenSources(sources, limit = 10) {
  if (!Array.isArray(sources) || !sources.length) return "";
  const cap = Number.isInteger(limit) && limit > 0 ? limit : 10;
  const shown = sources
    .slice(0, cap)
    .map((item) => `${item.path}:${item.line}-${item.end_line} (${item.side} ${item.kind}: ${item.detail})`);
  return sources.length > cap ? `${shown.join(", ")} (+${sources.length - cap} more)` : shown.join(", ");
}

/**
 * Every active clean behavior whose applies_to overlaps a path this goal
 * actually changed must be preserved (with evidence: `preservationCredited`,
 * the newest current observation passing with a `declarations_digest` equal
 * to the one recomputed at HEAD), retired, named as
 * `--unaffected`, or established or amended by this closing goal. Unaddressed
 * overlap refuses close. No changed paths means the check does not apply — a
 * goal that never recorded a diff is not silently failed.
 *
 * `waived` arrives already parsed and resolved by `parseUnaffected`, so the
 * behaviors this check honours as waived are exactly the ones the event records.
 *
 * The question is narrowed per S4 before any of this runs: `overlappingBehaviors`
 * still decides file-grain membership (`F(p)`), but `narrowBehaviorOverlap`
 * decides, path by path, whether the file's whole overlap applies or only the
 * behaviors reachable from what actually changed — see
 * `.gdd/plans/2026-09-every-behavior-anchored-and-consistent-and-close.md`.
 * Returns the `grain` rows so `goal close` can record them on the
 * `goal.satisfied` event even on the path where every behavior was addressed.
 */
// governs: B-18abff70, B-32f943f0
// governs: B-501953cd, B-f7406d38, B-67c7817e, B-d3f53dd7, B-0f43e7e5
// governs: B-b7d67e23, B-473384e9, B-bf86bcf8
export function enforceBehaviorOverlap(context, tx, changed, waived, waivedOutcomes = [], shortWaivers = [], statementReads = [], { collectBlockers = null } = {}) {
  const runGate = (fn) => (collectBlockers ? capturePreflightGate(collectBlockers, "behavior_gates", fn) : fn());
  // Each outcome waiver, with the behaviors it turned out to answer.
  const outcomeAnswers = waivedOutcomes.map((item) => ({ ...item, behavior_ids: [] }));
  // Read once, and only when a behavior is preserved by evidence or waived.
  let verifying = null;
  let passed = null;
  const hasVerifyingTest = (id) => (verifying ??= behaviorsWithVerifyingTest(context, [
    ...(tx.goal.constraints || []).map((item) => item.behavior_id).filter(Boolean),
    ...waived.map((item) => item.behavior_id),
  ])).has(id);
  // Each behavior an exit code alone vouched for, labelled where it is credited.
  const exitOnlyCredit = new Set();
  const passedByRun = (id) => {
    passed ??= controllerRunPassedBehaviors(context, tx);
    if (passed.exitOnly.has(id)) exitOnlyCredit.add(id);
    return passed.passed.has(id);
  };
  // Every waiver no controller-run result at HEAD passed: credited only where
  // no tracked test verifies the behavior, and marked so a reviewer sees it.
  const unverifiedWaivers = [...new Set(waived.map((item) => item.behavior_id))].filter((id) => !passedByRun(id)).sort();
  attemptNotes(context).unverifiedWaivers = unverifiedWaivers;
  attemptNotes(context).exitOnlyCredit = [...exitOnlyCredit];
  attemptNotes(context).reachedOnlyCredit = [];
  attemptNotes(context).controllerUnaffected = [];
  attemptNotes(context).statementReads = [];
  if (!changed.length) {
    attemptNotes(context).overlap = [];
    if (shortWaivers.length) runGate(() => refuseShortWaiver(shortWaivers[0]));
    return { grain: [], additions: [], unaffectedOutcomes: outcomeAnswers, selfGradedPreserved: [], unverifiedWaivers, exitOnlyCredit: [...exitOnlyCredit].sort(), reachedOnlyCredit: [], controllerUnaffected: [], statementReads: [], declarations_hidden_sources: [] };
  }
  const shortIds = new Set(shortWaivers.map((item) => item.behavior_id));
  // Behaviors preserved only by evidence the agent recorded, none of whose
  // verifying tests a controller run is needed to pass: the close says so.
  const agentGraded = [];
  // Preservation evidence counts only against the anchored code HEAD holds:
  // the digest is recomputed there, under the form the constraint's newest
  // current evidence was stored in (`preservationDigestForm`), and with no
  // HEAD, or a stored form no rule recognizes, nothing matches it.
  let head = null;
  let headFiles = null;
  const headDigestOf = (behavior, constraintId) => {
    const form = preservationDigestForm(constraintId, tx.graph.nodes, nodeMap, tx.graph.edges);
    if (form === null) return null;
    head ??= currentHead(context.workspace);
    if (!head) return null;
    return headDeclarationsDigest(context.workspace, behavior, head, headFiles ??= filesAtCommit(context.workspace, head), form);
  };
  const nodeMap = new Map(tx.graph.nodes.map((node) => [node.id, node]));
  const unaffected = new Set(waived.map((item) => item.behavior_id));
  const named = new Set(tx.goal.outcomes || []);
  // A behavior this goal established is addressed by definition: the goal is
  // what made it true. `gdd next` routes capture_behavior before close_goal, so
  // a goal's own captures always land on the paths it changed, and the only way
  // through would be `--unaffected` — asserting the change did not affect what
  // the change created. A behavior this goal amended is addressed the same
  // way: `behavior amend --goal` recorded that this goal is the one that
  // touched the record, whatever the correction actually changed, so
  // `--unaffected` — asserting the goal did not touch this behavior at all —
  // would be just as false there.
  const established = new Set(behaviorsEstablishedBy(context, tx.goalId));
  const amendedByGoal = new Set(behaviorsAmendedBy(context, tx.goalId));
  const { behaviors: candidates, grain, pulledBy, changedAnchorsOf, unchangedAnchored } = narrowedOverlap(context, tx, changed);
  const hiddenSources = declarationsHiddenSources(grain);
  // Each behavior's own changed anchors, read once: the waiver check below and
  // the refusal entries both ask for them.
  const anchorMemo = new Map();
  const anchorsOf = (behavior) => {
    if (!anchorMemo.has(behavior.id)) anchorMemo.set(behavior.id, changedAnchorsOf(behavior));
    return anchorMemo.get(behavior.id);
  };
  // Waivers credited on their written reason alone, because the change never
  // rewrote a declaration the behavior anchors: reached, not changed.
  const reachedOnlyCredit = [];
  attemptNotes(context).overlap = candidates.map((behavior) => behavior.id);
  const unaddressed = [];
  // Behaviors the controller recorded as unaffected itself: recomputed on
  // every call, never read from an earlier answer.
  const controllerUnaffected = [];
  for (const behavior of candidates) {
    // A waiver of a behavior a tracked test verifies is the agent's word
    // against a test that could check it: credited only once a controller
    // run at HEAD passed that behavior.
    // ... and only where the change rewrote a declaration the behavior itself
    // anchors. A behavior the change merely reached -- one declaration over in
    // the same file, pulled in by `reach` -- has no code of its own that the
    // run would speak to, so its waiver is credited on its reason.
    const waiverUndisposed = unaffected.has(behavior.id) && !passedByRun(behavior.id) && hasVerifyingTest(behavior.id);
    const waiverUnverified = waiverUndisposed && anchorsOf(behavior).length > 0;
    if (waiverUndisposed && !waiverUnverified) reachedOnlyCredit.push(behavior.id);
    if ((unaffected.has(behavior.id) && !waiverUnverified) || established.has(behavior.id) || amendedByGoal.has(behavior.id)) continue;
    if ((tx.goal.retires || []).includes(behavior.id)) continue;
    const constraint = (tx.goal.constraints || []).find((item) => item.behavior_id === behavior.id);
    let selfGraded = false;
    let headDigest = null;
    if (constraint) {
      headDigest = headDigestOf(behavior, constraint.id);
      if (preservationCredited(constraint.id, tx.graph.nodes, nodeMap, tx.graph.edges, headDigest)) {
        // Evidence the agent recorded preserves a behavior no test verifies.
        // One a test verifies is preserved only by a controller-run result
        // that passed that test; the agent's own word is not that.
        if (!hasVerifyingTest(behavior.id)) {
          agentGraded.push(behavior.id);
          continue;
        }
        if (passedByRun(behavior.id)) continue;
        selfGraded = true;
      }
    }
    const current = existsSync(paths.behavior(context.workspace, behavior.id))
      ? readBehavior(context.workspace, behavior.id) : behavior;
    if (current.status === "retired") continue;
    // Every declaration the behavior anchors in the changed files is
    // byte-identical to the base: the comparison is the answer, so the agent
    // is not asked. A behavior with a constraint still needs its own evidence.
    if (!constraint && !unaffected.has(behavior.id) && unchangedAnchored(behavior)) {
      controllerUnaffected.push(behavior.id);
      continue;
    }
    // Last of the dispositions, so a waiver is credited only with behaviors
    // nothing else answered: an outcome waiver covers a behavior supporting or
    // protecting that outcome, unless the behavior also supports an outcome
    // this goal names -- that one still needs its own answer.
    // An unverified per-behavior waiver is answered by its own run, not by an
    // outcome waiver over the same behavior.
    const link = behaviorLink(current);
    const answering = !waiverUnverified && link.kind && !(current.supports || []).some((id) => named.has(id))
      ? outcomeAnswers.find((item) => link.ids.includes(item.outcome_id)) : null;
    if (answering) {
      answering.behavior_ids.push(behavior.id);
      continue;
    }
    unaddressed.push({
      behavior_id: behavior.id, statement: behavior.statement, matched_path: behavior.matched_path,
      ...(behavior.added_by ? { added_by: behavior.added_by } : {}),
      reason: undisposedReason({
        behavior: current, shortWaiver: shortIds.has(behavior.id), waiverUnverified, selfGraded, evidence: tx.graph.nodes, headDigest,
        constraint: constraint ? tx.graph.nodes.find((node) => node.id === constraint.id) ?? null : null,
      }),
    });
  }
  // A waiver too short to credit that no undisposed behavior carries answers
  // nothing worth reporting beside the others, so it refuses as it always did.
  const unaddressedIds = new Set(unaddressed.map((item) => item.behavior_id));
  const stray = shortWaivers.find((item) => !unaddressedIds.has(item.behavior_id));
  if (stray) runGate(() => refuseShortWaiver(stray));
  attemptNotes(context).exitOnlyCredit = [...exitOnlyCredit];
  attemptNotes(context).reachedOnlyCredit = [...new Set(reachedOnlyCredit)].sort();
  attemptNotes(context).controllerUnaffected = [...new Set(controllerUnaffected)].sort();
  const additions = candidates.filter((behavior) => behavior.added_by)
    .map((behavior) => ({ behavior_id: behavior.id, added_by: behavior.added_by }));
  if (unaddressed.length) {
    // Only the rows that failed pay for the digests and subjects the refusal
    // carries; a passing close pays nothing.
    const facts = overlapEntryFacts(context, tx, pulledBy, "head");
    const byId = new Map(candidates.map((behavior) => [behavior.id, behavior]));
    for (const item of unaddressed) {
      const behavior = byId.get(item.behavior_id);
      Object.assign(item, facts(behavior), { changed_anchors: behavior ? anchorsOf(behavior) : [] });
    }
    const stale = unaddressed.filter((item) => item.reason === "stale").map((item) => item.behavior_id);
    // Repeating the previous command exactly is a replay (B-53633a7d), which
    // would keep the stale record, so the instruction asks for a new summary.
    const restate = stale.length
      ? `. Preservation evidence for ${stale.join(", ")} is stale: it was recorded before the anchored code last changed, while the behavior's paths matched no file, or without a declarations_digest. Re-record it against the committed HEAD with a new --summary`
      : "";
    const unverified = unaddressed.filter((item) => item.reason === "waiver_unverified").map((item) => item.behavior_id);
    const onRegistry = tx.goal.test_registry_required === true
      ? `a registry entry that verifies ${unverified.length === 1 ? "it" : "each"} passes: gdd test registry add --goal ${tx.goalId} one such test, then gdd test run --goal ${tx.goalId}`
      : `gdd test run --goal ${tx.goalId} at the committed HEAD passes ${unverified.length === 1 ? "it" : "them"}`;
    const rerun = unverified.length
      ? `. A tracked test verifies ${unverified.join(", ")}, so a waiver is credited only once ${onRegistry}`
      : "";
    const hiddenNote = hiddenSources.length
      ? `. Declaration narrowing fell back to file grain due to declarations_hidden: ${formatDeclarationsHiddenSources(hiddenSources)}`
      : "";
    runGate(() => {
      fail("behavior_overlap_unaddressed", `${tx.goalId} changed paths governed by ${unaddressed.map((item) => item.behavior_id).join(", ")} without preserving, retiring, waiving, or having established or amended them${restate}${rerun}${hiddenNote}`, {
        goal_id: tx.goalId, unaddressed, changed, grain,
        ...(hiddenSources.length ? { declarations_hidden_sources: hiddenSources } : {}),
      });
    });
  }
  const exempt = new Set([...established, ...amendedByGoal, ...(tx.goal.retires || [])]);
  let recordedStatementReads = [];
  runGate(() => {
    recordedStatementReads = enforceStatementReads(context, tx, candidates, anchorsOf, exempt, statementReads, changed);
  });
  return {
    grain, additions, unaffectedOutcomes: outcomeAnswers, selfGradedPreserved: agentGraded.sort(),
    unverifiedWaivers, exitOnlyCredit: [...exitOnlyCredit].sort(),
    reachedOnlyCredit: [...new Set(reachedOnlyCredit)].sort(),
    controllerUnaffected: [...new Set(controllerUnaffected)].sort(),
    statementReads: recordedStatementReads,
    declarations_hidden_sources: hiddenSources,
  };
}

/**
 * Pure parser for `--statement-read` `<behavior-ref>|<judgement>` entries using caller-supplied `resolveBehaviorFn`.
 */
// governs: B-862f9417
export function parseStatementReadList(context, entries, resolveBehaviorFn) {
  const reads = new Map();
  for (const given of entries) {
    const raw = String(given);
    const separator = raw.indexOf("|");
    if (separator === -1) {
      fail("statement_read_unjustified", `--statement-read ${raw} names a behavior and no judgement; pass "<behavior-ref>|<judgement>"`, {
        given: raw, minimum: UNAFFECTED_REASON_MINIMUM,
      });
    }
    const reference = raw.slice(0, separator).trim();
    if (!reference) {
      fail("missing_argument", `--statement-read ${raw} states no behavior before the "|"`, { flag: "--statement-read", given: raw });
    }
    const behaviorId = resolveBehaviorFn(context, reference);
    const judgement = raw.slice(separator + 1).trim();
    if (judgement.length < UNAFFECTED_REASON_MINIMUM) {
      fail("statement_read_unjustified", `--statement-read ${behaviorId} states ${judgement.length} characters of judgement; at least ${UNAFFECTED_REASON_MINIMUM} are needed`, {
        behavior_id: behaviorId, judgement, minimum: UNAFFECTED_REASON_MINIMUM,
      });
    }
    if (!reads.has(behaviorId)) reads.set(behaviorId, judgement);
  }
  return [...reads].map(([behavior_id, judgement]) => ({ behavior_id, judgement }));
}

/**
 * The readings `work done --statement-read` recorded, then the ones given now:
 * one per behavior, the later value winning. A recorded judgement shorter than
 * `UNAFFECTED_REASON_MINIMUM` is not read, so it answers nothing.
 */
// governs: B-862f9417
export function mergeStatementReads(recorded, given) {
  const merged = new Map();
  for (const item of [...recorded.filter((entry) => entry.judgement.length >= UNAFFECTED_REASON_MINIMUM), ...given]) merged.set(item.behavior_id, item);
  return [...merged.values()];
}

/**
 * The rows `enforceStatementReads` asks a judgement for: each behavior in the
 * close question, not captured, amended or retired by the goal, with the
 * declarations outside test files it anchors that the goal changed. A bare
 * path is a file-grain or unanchored reach: no declaration to read against.
 */
// governs: B-862f9417, B-79f99dc2
export function statementReadsOwed(context, candidates, anchorsOf, exempt) {
  const isTest = testFileMatcher(context);
  const owed = [];
  for (const behavior of candidates) {
    if (exempt.has(behavior.id)) continue;
    const declarations = anchorsOf(behavior).filter((anchor) => anchor.includes(":") && !isTest(anchor.slice(0, anchor.indexOf(":"))));
    if (declarations.length) owed.push({ behavior_id: behavior.id, statement: behavior.statement, declarations });
  }
  return owed;
}

/**
 * What `gdd next` says beside `close_goal`, before any close is tried: the
 * statement readings `goal close` will refuse `statement_unread` without,
 * judged over the goal's recorded and committed changed paths, so the close
 * can carry each `--statement-read` the first time. Read-only: it takes no
 * goal lock and writes nothing. Advisory: a path `goal close --changed` adds
 * later can owe more, and anything that stops the reading (an unreadable
 * catalog, an underivable changed set) leaves it unsaid, for close to judge.
 * A reading an earlier `work done --statement-read` recorded is honored at
 * close, so it is not owed again here.
 */
// governs: B-79f99dc2, B-862f9417
export function closeStatementReadsOwed(context, goalId) {
  try {
    const goal = readJson(paths.goal(context.workspace, goalId));
    const graph = readJson(paths.graph(context.workspace, goalId));
    const view = { goalId, goal, graph: { ...graph, nodes: graph.nodes || [], edges: graph.edges || [] } };
    const quiet = { ...context, flags: new Map() };
    const changed = [...new Set([...sourceChangePaths(graph).map((value) => trimAsciiWhitespace(value)).filter(Boolean), ...committedChangedPaths(quiet, view)])];
    if (!changed.length) return [];
    const { behaviors: candidates, changedAnchorsOf } = narrowedOverlap(quiet, view, changed);
    const exempt = new Set([...behaviorsEstablishedBy(quiet, goalId), ...behaviorsAmendedBy(quiet, goalId), ...(goal.retires || [])]);
    const recorded = new Set(mergeStatementReads(recordedRemedies({ events: loadEvents(paths.goalEvents(context.workspace, goalId)).events }).statementReads, [])
      .map((item) => item.behavior_id));
    return statementReadsOwed(quiet, candidates, changedAnchorsOf, exempt).filter((row) => !recorded.has(row.behavior_id));
  } catch (error) {
    if (error instanceof ControllerError) return null;
    throw error;
  }
}

/**
 * A behavior in the close question whose own `governs:` anchor sits on a
 * declaration the goal changed is owed a written judgement that its statement
 * still describes that declaration. The test result says the code passed; only
 * a reading says the sentence is still true of it. A declaration in a test
 * file is the verifying side and owes nothing here, a bare path (file grain,
 * or anchored nowhere in the file) names no declaration, and a behavior this goal
 * captured, amended or retires had its sentence written or ended by this goal.
 * Refuses `statement_unread`, naming each statement beside its declarations
 * (except under close-check, which only previews the gates), and returns the answered rows (behavior, statement, declarations,
 * judgement) for the close-attempt record and the `goal.satisfied` event.
 */
// governs: B-862f9417, B-79f99dc2
export function enforceStatementReads(context, tx, candidates, anchorsOf, exempt, given, changed) {
  const judgements = new Map(given.map((item) => [item.behavior_id, item.judgement]));
  const answered = [];
  const unread = [];
  for (const row of statementReadsOwed(context, candidates, anchorsOf, exempt)) {
    if (judgements.has(row.behavior_id)) answered.push({ ...row, judgement: judgements.get(row.behavior_id) });
    else unread.push(row);
  }
  attemptNotes(context).statementReads = answered;
  // close-check judges a tree before any close has been asked for, so no reading can exist yet; `goal close` is where it is owed.
  if (unread.length && !context.closeCheck) {
    fail("statement_unread", `${tx.goalId} changed declarations governed by ${unread.map((row) => row.behavior_id).join(", ")}, and no judgement says the statement still describes ${unread.length === 1 ? "it" : "them"}. Read each statement against its declarations and pass --statement-read '<behavior-ref>|<judgement>' for each`, {
      goal_id: tx.goalId, unread, changed,
    });
  }
  return answered;
}

/**
 * The behaviors close's grain rules put in the question for `changed`, with
 * the `grain` rows that say why: file-grain membership from
 * `overlappingBehaviors`, narrowed path by path by `narrowBehaviorOverlap`.
 * `goal close` and `work done` both ask it.
 */
// governs: B-18abff70, B-501953cd, B-7d152660, B-d3f53dd7
export function narrowedOverlap(context, tx, changed, headSource = "head", base = narrowingBase(context.workspace, tx.goal)) {
  const overlapping = overlappingBehaviors(context.workspace, changed);
  const perFileCandidates = (path) => overlapping.filter((behavior) =>
    (behavior.applies_to || []).some((pattern) => pathMatches(pattern, path)));
  // Open conflicts are read from either side of the pair, over the whole
  // readable catalog (`enforceReadableCatalog` has already found it legible
  // for a non-empty changed set at close), so a hand-edited half pair still
  // puts its counterpart in the question.
  const catalogRecords = readableBehaviors(context.workspace).records;
  // Narrowed from the merge base with the integration branch, so what a merge
  // of that branch brought in is not the goal's change; each grain row says
  // which commit it was narrowed from and, on a fallback, why.
  const narrowed = narrowBehaviorOverlap(
    context.workspace, base.commit, changed, perFileCandidates,
    (id) => lookupActiveBehaviorForNarrowing(context.workspace, id),
    (record) => openConflictCounterparts(catalogRecords, record.id),
    headSource,
  );
  // `pulledBy(behavior)`: the changed declarations that put it in the
  // question, paid for only when a refusal asks. An `in_conflict_with`
  // addition is pulled by whatever pulled its counterparts in.
  const memo = new Map();
  const asked = new Map(narrowed.behaviors.map((behavior) => [behavior.id, behavior]));
  const pulledBy = (behavior, seen = new Set()) => {
    seen.add(behavior.id);
    const own = pullingDeclarations(context.workspace, base.commit, changed, behavior, perFileCandidates, memo, headSource);
    if (behavior.added_by !== "in_conflict_with") return own;
    const via = openConflictCounterparts(catalogRecords, behavior.id).map((entry) => asked.get(entry.with))
      .filter((counterpart) => counterpart && !seen.has(counterpart.id)).flatMap((counterpart) => pulledBy(counterpart, seen));
    return [...new Set([...own, ...via])].sort();
  };
  // `changedAnchorsOf(behavior)`: the changed declarations the behavior's own
  // record anchors, narrower than `pulledBy` and asked only where a waiver's
  // credit or a refusal entry turns on it. Shares `memo` with `pulledBy`, so
  // each path's grain decision is read once per close.
  const changedAnchorsOf = (behavior) =>
    changedAnchors(context.workspace, base.commit, changed, behavior, perFileCandidates, memo, headSource);
  // Whether every declaration the behavior anchors in the changed files is
  // byte-identical to the base: the controller answers `unaffected` itself.
  const unchangedAnchored = (behavior) =>
    unchangedAnchoredInChanged(context.workspace, base.commit, changed, behavior, perFileCandidates, memo, headSource);
  return {
    behaviors: narrowed.behaviors,
    grain: narrowed.grain.map((row) => ({ ...row, ...narrowedFromFields(base) })),
    pulledBy, changedAnchorsOf, unchangedAnchored,
  };
}

/** One line stating what changed and why. Long enough to be a sentence. */
// governs: B-f2cef3bf
export const MIN_DEVIATION = 20;

/**
 * `--deviation` lines, validated whether or not anything diverged: a line
 * too short to say anything is a refusal at the flag, not something that
 * turns out to be acceptable because the sets happened to come back empty.
 * Repeatable, because one goal can differ from its plan in more than one way
 * and collapsing those into a single line loses which is which.
 *
 * `recorded` holds the lines `work done --deviation` wrote, validated the same
 * way and read after the flag's own.
 */
// governs: B-f2cef3bf, B-263666c3, B-7d152660
// governs: B-2a5b5e7a
export function validateDeviationLines(entries) {
  const given = [...new Set(entries.map((value) => String(value).trim()))];
  const tooShort = given.filter((line) => line.length < MIN_DEVIATION);
  if (tooShort.length) {
    fail("invalid_value", `--deviation states what changed and why, in at least ${MIN_DEVIATION} characters`, {
      flag: "--deviation", given: tooShort,
    });
  }
  return given;
}

/**
 * Every behavior gate of a close, in order: the readable catalog, anchors,
 * outcome links, conflicts, retires and pass-after-budget; then overlap with
 * its waivers; then the behavior delta and plan divergence. `goal close` runs
 * them on the workspace, and `close-check` on a temporary worktree at the
 * commit it judges. Each refuses as a close does.
 */
// governs: B-48bb2bf9
// governs: B-2fd009e5, B-d4cdeb49, B-d673d935, B-82843dda, B-67003c84
// governs: B-27cb7a86, B-947e5c4c, B-0213321a, B-501953cd, B-2a5b5e7a, B-918607a4, B-9af66546
// governs: B-99db7035, B-67c7817e, B-12427ea6, B-da91c53b, B-929d9a60, B-053e78d2, B-df3289b9
// governs: B-39c78501, B-a3849bce, B-263666c3
export function closeBehaviorGates(context, tx, changed, prepareInputsFn) {
  enterClosePhase(context, "catalog");
  enforceReadableCatalog(context, tx, changed);
  enforceAnchors(context, tx, changed);
  // Right after the anchor checks: a behavior this goal wrote names the
  // outcome it serves before any disposition is weighed against it.
  enforceOutcomeLinks(context, tx);
  enforceConflicts(context, tx);
  enforceRetires(context, tx);
  // The pass it asks for is what certification produces, so the gates that run ahead of certification leave it to close.
  if (!context.beforeCertification) enforcePassAfterBudget(tx);
  // Parsed once, before anything reads it, and handed to the overlap check —
  // the same rule `--changed` learned the hard way. Two independent readers of
  // one flag is two chances for the waiver the check honoured and the waiver
  // the event recorded to disagree.
  enterClosePhase(context, "overlap");
  const { unaffected, shortWaivers, waivedOutcomes, statementReads, deviations } = prepareInputsFn(context, tx);
  // Overlap first, because it is the more specific of the two and names the
  // behaviors to act on. `no_behavior_delta` is what is left once every
  // overlapping behavior is disposed of and none of the dispositions was a
  // statement about what changed — including the case overlap cannot see at
  // all, where no behavior governs the paths yet.
  const { grain, additions, unaffectedOutcomes, unverifiedWaivers, exitOnlyCredit, reachedOnlyCredit, controllerUnaffected, statementReads: mergedStatementReads } = enforceBehaviorOverlap(context, tx, changed, unaffected, waivedOutcomes, shortWaivers, statementReads);
  // A per-outcome waiver that answered no overlapping behavior is said, not
  // refused, and only the ones that answered something ride the event.
  const usedOutcomeWaivers = unaffectedOutcomes.filter((item) => item.behavior_ids.length);
  const unusedOutcomeWaivers = unaffectedOutcomes.filter((item) => !item.behavior_ids.length).map((item) => item.outcome_id);
  enterClosePhase(context, "delta");
  enforceBehaviorDelta(context, tx, changed);
  // Divergence last of the behavior gates: it compares what this goal actually
  // did against what the plan forecast, so it reads a catalog the gates above
  // have already found legible and disposed of.
  enterClosePhase(context, "divergence");
  const divergence = enforcePlanDivergence(context, tx, deviations);
  return { unaffected, grain, additions, unverifiedWaivers, exitOnlyCredit, reachedOnlyCredit, controllerUnaffected, statementReads: mergedStatementReads, usedOutcomeWaivers, unusedOutcomeWaivers, deviations, divergence };
}

/**
 * Acceptance reviews the outcomes a goal proposed (plan Decision 1, §12 Q4):
 * every outcome proposed from the goal or named in its `outcomes` must have
 * been confirmed -- as written or restated -- or rejected by a person first.
 * One still `proposed` refuses `outcome_unreviewed`, naming each with the
 * commands that review it. A rejected one refuses `outcome_unlinked_behaviors`
 * while any behavior that lost its link, read against the catalog now,
 * supports no confirmed outcome and is not plumbing. Accepting never confirms, restates or rejects an
 * outcome itself; an unreadable outcome file refuses rather than being skipped.
 */
// governs: B-c66eee6c
export function enforceOutcomesReviewed(context, goal) {
  const { outcomes } = decidingOutcomes(context.workspace);
  const mine = outcomes.filter((record) => record.proposed_by?.goal_id === goal.id || (goal.outcomes || []).includes(record.id));
  const unreviewed = mine.filter((record) => record.status === "proposed");
  if (unreviewed.length) {
    fail("outcome_unreviewed", `${goal.id} proposed or names ${unreviewed.map((record) => record.id).join(", ")}, still proposed; a person confirms (outcome confirm, with --statement to restate) or rejects (outcome reject) each before acceptance`, {
      goal_id: goal.id,
      outcomes: unreviewed.map((record) => ({ outcome_id: record.id, statement: record.statement, ...reviewCommands(record.id) })),
    });
  }
  const confirmedIds = new Set(outcomes.filter((record) => record.status === "confirmed").map((record) => record.id));
  const stranded = [];
  for (const record of mine.filter((item) => item.status === "retired" && item.retired?.unlinked_behaviors?.length)) {
    for (const behaviorId of record.retired.unlinked_behaviors) {
      if (!existsSync(paths.behavior(context.workspace, behaviorId))) continue;
      const behavior = readBehavior(context.workspace, behaviorId);
      if (behavior.status !== "active") continue;
      const link = behaviorLink(behavior);
      if (link.kind === "plumbing" || link.ids.some((id) => confirmedIds.has(id))) continue;
      stranded.push({ behavior_id: behaviorId, rejected_outcome: record.id });
    }
  }
  if (stranded.length) {
    fail("outcome_unlinked_behaviors", `${goal.id}'s rejected outcome left ${stranded.map((item) => item.behavior_id).join(", ")} supporting no confirmed outcome; relink each with behavior amend --supports O-… (or mark it plumbing) before acceptance`, {
      goal_id: goal.id, behaviors: stranded,
    });
  }
}

/** `--flag ID=text`; splits on the first `=` so the text may itself contain one. */

/**
 * Filters `changed` to non-directory paths, excluding directories on disk and
 * absent paths that were git trees at the narrowing base, HEAD, or `base_commit`.
 */
// governs: B-1d059360
export function nonDirectoryChangedPaths(context, tx, changed) {
  const commits = [...new Set([
    narrowingBase(context.workspace, tx.goal).commit,
    currentHead(context.workspace),
    tx.goal.base_commit ?? null,
  ].filter(Boolean))];
  return changed.filter((path) => {
    if (isDirectoryPath(context.workspace, path)) return false;
    if (!existsSync(join(context.workspace, path)) && commits.some((commit) => isTreeAtCommit(context.workspace, commit, path))) return false;
    return true;
  });
}

/**
 * For one run's commit, the behaviors a change since it reached, each with the path
 * that reached it: the goal's non-test, non-directory paths whose text differs from
 * that commit, at declaration or file grain; the narrowing's additions name
 * behaviors whose own code did not change.
 */
// governs: B-1d059360
export function registryReachSince(context, tx, changed) {
  const isTest = testFileMatcher(context);
  const reach = new Map();
  const differs = (commit, path) => {
    if (isDirectoryPath(context.workspace, path)) return false;
    let now = null;
    try {
      now = readFileSync(join(context.workspace, path), "utf8");
    } catch (error) {
      if (error.code === "EISDIR") return false;
      if (error.code !== "ENOENT") throw error;
    }
    if (now === null && isTreeAtCommit(context.workspace, commit, path)) return false;
    const then = oldFileAt(context.workspace, commit, path);
    return now !== (then.exists ? then.text : null);
  };
  return (commit) => {
    if (!reach.has(commit)) {
      const differing = changed.filter((path) => !isTest(path) && differs(commit, path));
      const { behaviors, grain } = narrowedOverlap(context, tx, differing, "worktree", { commit, from: "registry_run" });
      const reachable = new Set(grain.filter((row) => row.grain === "declaration" || row.grain === "file").map((row) => row.path));
      reach.set(commit, new Map(behaviors.filter((behavior) => !behavior.added_by && reachable.has(behavior.changed_path)).map((behavior) => [behavior.id, behavior.changed_path])));
    }
    return reach.get(commit);
  };
}

/** Before a registry run selects: results no change since their own run reached, returned without a rerun. */

/**
 * The split of `path` at the goal's `base_commit` and in the working tree,
 * as `{ before, after }`, either `null` when that version cannot be
 * compared declaration by declaration. The head side here is the working
 * tree, passed explicitly: `work done` records a change before it is
 * committed, and close refuses `head_not_committed` before it narrows, so a
 * close that proceeds is comparing the same bytes. The file-grain reasons
 * where both versions still split (a header, nameless, order, or
 * hidden-binding change) fall back to the same `baseSplitOf` /
 * `changedJsTsSplits` pair `declaration_unclassified` uses. A file added
 * since base has an empty `before`; one deleted since base has no `after`.
 * `structuralDebtBlocking` and `newDeclarationsSince` both read this rather
 * than each comparing the two versions their own way.
 */
// governs: B-40801069, B-b6b0b8a2
export function splitsAtBaseAndHead(context, tx, path) {
  const baseCommit = typeof tx === "string" ? tx : tx.goal.base_commit ?? null;
  const comparison = typeof tx === "string" ? { goal: { base_commit: baseCommit } } : tx;
  const decision = declarationGrain(context.workspace, baseCommit, path, "worktree");
  if (decision.grain === "declaration") return { before: decision.before, after: decision.after };
  if (decision.reason === "deleted_file") return { before: null, after: null, deleted: true };
  if (decision.reason === "added_file") {
    return { before: { declarations: [] }, after: changedJsTsSplits(context.workspace, [path]).get(path) || null };
  }
  if (["header_changed", "nameless_declaration_changed", "declarations_reordered", "declarations_hidden"].includes(decision.reason)) {
    return { before: baseSplitOf(context, comparison, path), after: changedJsTsSplits(context.workspace, [path]).get(path) || null };
  }
  return { before: null, after: null };
}

// governs: none
export function loadBehavior(context, behaviorId) {
  if (!existsSync(paths.behavior(context.workspace, behaviorId))) {
    fail("unknown_behavior", `no such behavior: ${behaviorId}`, { behavior_id: behaviorId });
  }
  return readBehavior(context.workspace, behaviorId);
}

// governs: none
export function validBehavior(context, behavior, label) {
  const errors = validateAgainst(context.processRoot, "behavior.schema.json", behavior, "behavior.json");
  if (errors.length) fail("schema_violation", `the ${label} behavior would not conform to the schema`, { errors });
  return behavior;
}
