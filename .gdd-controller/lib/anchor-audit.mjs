// Process designer: Rodney Willis
// Repository anchor audit and pure git-tree base-relative multiset anchor delta
// orchestrator. Shared by `gdd audit --anchors [--base REV]` and `gdd preflight
// --goal` (`mode === "close"`), keeping module layering strictly inside `lib/`
// without circular imports (B-aad41fb0, B-8cc01a0e).
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ControllerError, fail, paths, readText, refuseConflictedState } from "./core.mjs";
import { splitDeclarations } from "./declarations.mjs";
import { runGit } from "./refstore.mjs";
import { isDistributionPath, repoKind } from "./bundle.mjs";
import { readableBehaviors } from "./audit.mjs";
import { narrowingBase } from "./narrowing.mjs";
import {
  JS_TS_EXTENSIONS, anchorReferenceRowsFromSplits, behaviorStatusFromRecord,
  behaviorUnanchoredViolations, danglingAnchorRows, extensionOf, hasS8Form, isGlobPattern,
  listTrackedFiles, malformedRowsFromSplits, normalizePathPrefixes, pathUnderPrefixes,
  readJsFallbackAnchorRows, readNonJsAnchorRows, repoAnchorReferenceRows, scanTestFile,
  splitRepoJsTsFiles, testFileMatcher, testFileMatcherFromText, testRegistrationAuditRows,
  unclassifiedDeclarationRows, untrackedInWorkingTree,
} from "./anchors.mjs";

/** The 8 actionable/blocking anchor-debt categories summed into totals. */
// governs: B-f43ba032, B-473384e9
export const DEBT_CATEGORIES = Object.freeze([
  "unclassified",
  "unanchored",
  "malformed",
  "dangling",
  "unsplittable",
  "test_unverified",
  "governs_in_test_file",
  "test_file_unscannable",
]);

/** All 9 categories tracked in anchor audits (`test_verifies_none` kept apart from debt sums). */
// governs: B-f43ba032, B-ce4255b0
export const ALL_DELTA_CATEGORIES = Object.freeze([
  "unclassified",
  "unanchored",
  "malformed",
  "dangling",
  "unsplittable",
  "test_unverified",
  "test_verifies_none",
  "governs_in_test_file",
  "test_file_unscannable",
]);

// governs: none
function cmpAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// governs: none
function rowTiebreak(row) {
  return `${row.path ?? ""}\0${row.behavior_id ?? ""}\0${row.name ?? ""}\0${row.text ?? ""}\0${row.construct ?? ""}\0${row.needs ?? ""}\0${row.why ?? ""}\0${row.reason ?? ""}`;
}

// governs: none
function compareDeltaRows(a, b) {
  return cmpAscii(a.path ?? "", b.path ?? "")
    || ((a.line ?? 0) - (b.line ?? 0))
    || cmpAscii(a.behavior_id ?? a.name ?? a.text ?? a.construct ?? "", b.behavior_id ?? b.name ?? b.text ?? b.construct ?? "")
    || cmpAscii(a.needs ?? a.why ?? a.reason ?? "", b.needs ?? b.why ?? b.reason ?? "");
}

// governs: none
function compareSampleRows(a, b) {
  return cmpAscii(a.category ?? "", b.category ?? "")
    || cmpAscii(a.path ?? "", b.path ?? "")
    || ((a.line ?? 0) - (b.line ?? 0))
    || cmpAscii(a.behavior_id ?? a.name ?? a.text ?? a.construct ?? "", b.behavior_id ?? b.name ?? b.text ?? b.construct ?? "")
    || cmpAscii(a.needs ?? a.why ?? "", b.needs ?? b.why ?? "");
}

// governs: none
const CATEGORY_KEY_FNS = Object.freeze({
  unclassified: (row) => JSON.stringify([row.path, row.name]),
  unanchored: (row) => JSON.stringify([row.behavior_id, row.path, row.needs]),
  malformed: (row) => JSON.stringify([row.path, row.text]),
  dangling: (row) => JSON.stringify([row.behavior_id, row.path, row.why]),
  unsplittable: (row) => JSON.stringify([row.path, row.reason]),
  test_unverified: (row) => JSON.stringify([row.path, row.name]),
  test_verifies_none: (row) => JSON.stringify([row.path, row.name, row.reason]),
  governs_in_test_file: (row) => JSON.stringify([row.path, row.text]),
  test_file_unscannable: (row) => JSON.stringify([row.path, row.construct]),
});

/**
 * Count-preserving multiset (bag) difference for one category.
 * Pairs rows by `keyFn(row)` stably by `(line ASC, ASCII order)`, so line-number
 * shifts cancel cleanly while duplicate rows preserve exact multiplicity.
 */
// governs: B-f43ba032, B-ce4255b0
export function multisetDiffRows(baseRows, headRows, keyFn) {
  const group = (rows) => {
    const map = new Map();
    for (const row of rows) {
      const key = keyFn(row);
      let bucket = map.get(key);
      if (!bucket) { bucket = []; map.set(key, bucket); }
      bucket.push(row);
    }
    for (const bucket of map.values()) {
      bucket.sort((a, b) => ((a.line ?? 0) - (b.line ?? 0)) || cmpAscii(rowTiebreak(a), rowTiebreak(b)));
    }
    return map;
  };
  const baseBuckets = group(baseRows);
  const headBuckets = group(headRows);
  const introduced = [];
  const resolved = [];
  const allKeys = new Set([...baseBuckets.keys(), ...headBuckets.keys()]);
  for (const key of allKeys) {
    const baseBucket = baseBuckets.get(key) || [];
    const headBucket = headBuckets.get(key) || [];
    const paired = Math.min(baseBucket.length, headBucket.length);
    for (let i = paired; i < headBucket.length; i += 1) introduced.push(headBucket[i]);
    for (let i = paired; i < baseBucket.length; i += 1) resolved.push(baseBucket[i]);
  }
  introduced.sort(compareDeltaRows);
  resolved.sort(compareDeltaRows);
  return { introduced, resolved };
}

/** Refuses `state_file_conflicted` when an unreadable working-tree behavior record holds a conflict marker. */
// governs: B-382b77b1, B-f43ba032
function refuseConflictedBehavior(workspace, behaviorId) {
  const path = paths.behavior(workspace, behaviorId);
  if (!existsSync(path)) return;
  const text = readText(path);
  try { JSON.parse(text); } catch (error) { refuseConflictedState(path, text, error.message); }
}

/** Git object hash of raw working-tree bytes matching `ls-tree`'s SHA-1 or SHA-256 length. */
// governs: B-f43ba032
function gitBlobSha(bytes, hexLength = 40) {
  const algo = hexLength === 64 ? "sha256" : "sha1";
  return createHash(algo).update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/** Enumerate all tracked entries at `rev` using read-only `git ls-tree -r -z`. */
// governs: B-f43ba032
function readTreeMapAt(workspace, rev) {
  const listed = runGit(workspace, ["ls-tree", "-r", "-z", rev], { trim: false, maxBuffer: 512 * 1024 * 1024 });
  if (!listed.ok) {
    fail("git_command_failed", `git ls-tree -r -z ${rev} failed: ${listed.stderr.trim()}`, { rev });
  }
  const entries = new Map();
  const dirSet = new Set();
  for (const raw of listed.stdout.split("\0")) {
    if (!raw) continue;
    const tab = raw.indexOf("\t");
    if (tab < 0) continue;
    const meta = raw.slice(0, tab).split(" ");
    const filePath = raw.slice(tab + 1);
    if (meta.length < 3 || !filePath) continue;
    const [mode, type, sha] = meta;
    entries.set(filePath, { mode, type, sha, path: filePath });
    let slash = filePath.indexOf("/");
    while (slash >= 0) {
      dirSet.add(filePath.slice(0, slash));
      slash = filePath.indexOf("/", slash + 1);
    }
  }
  return { entries, dirSet };
}

/** Read a batch of git blob objects by OID via `git cat-file --batch`, returning a Map<sha, string|null> or null on batch failure. */
// governs: B-f43ba032, B-ce4255b0
function readTreeBlobsBatch(workspace, shas) {
  const unique = [...new Set(shas.filter(Boolean))];
  if (!unique.length) return new Map();
  const batch = runGit(workspace, ["cat-file", "--batch"], {
    input: `${unique.join("\n")}\n`,
    trim: false,
    encoding: null,
    maxBuffer: 128 * 1024 * 1024,
  });
  if (!batch.ok || !Buffer.isBuffer(batch.stdout)) return null;
  const buf = batch.stdout;
  const out = new Map();
  let offset = 0;
  for (const sha of unique) {
    const nl = buf.indexOf(0x0a, offset);
    if (nl === -1) return null;
    const header = buf.toString("utf8", offset, nl);
    offset = nl + 1;
    if (header === `${sha} missing` || header.endsWith(" missing")) {
      out.set(sha, null);
      continue;
    }
    const match = /^[0-9a-f]{4,64} (\S+) (\d+)$/.exec(header);
    if (!match) return null;
    const size = Number(match[2]);
    if (!Number.isInteger(size) || size < 0 || offset + size >= buf.length) return null;
    const text = match[1] === "blob" ? buf.toString("utf8", offset, offset + size) : null;
    offset += size;
    if (buf[offset] !== 0x0a) return null;
    offset += 1;
    out.set(sha, text);
  }
  return offset === buf.length ? out : null;
}

/** Read a single blob's UTF-8 text from `rev` using read-only `git show`, memoized per audit. */
// governs: B-f43ba032
function createTreeTextReader(workspace, rev, entries, { maxCacheEntries = 512 } = {}) {
  const cache = new Map();
  const memoize = (norm, value) => {
    if (cache.size < maxCacheEntries) cache.set(norm, value);
    return value;
  };
  return {
    read(rawPath) {
      const norm = normalizePathPrefixes([rawPath])[0];
      if (!norm) return null;
      if (cache.has(norm)) return cache.get(norm);
      const entry = entries.get(norm);
      if (!entry || entry.type !== "blob") return memoize(norm, null);
      const shown = runGit(workspace, ["show", `${rev}:${norm}`], { trim: false, maxBuffer: 512 * 1024 * 1024 });
      if (!shown.ok) {
        fail("git_command_failed", `git show ${rev}:${norm} failed: ${shown.stderr.trim()}`, { rev, path: norm });
      }
      return memoize(norm, shown.stdout);
    },
    prefetch(rawPaths) {
      const pending = [];
      for (const rawPath of rawPaths) {
        const norm = normalizePathPrefixes([rawPath])[0];
        if (!norm || cache.has(norm)) continue;
        const entry = entries.get(norm);
        if (!entry || entry.type !== "blob") {
          memoize(norm, null);
          continue;
        }
        pending.push({ norm, sha: entry.sha });
      }
      for (let i = 0; i < pending.length; i += 256) {
        const chunk = pending.slice(i, i + 256);
        const batch = readTreeBlobsBatch(workspace, chunk.map((item) => item.sha));
        if (!batch) continue;
        for (const item of chunk) {
          if (batch.has(item.sha)) memoize(item.norm, batch.get(item.sha));
        }
      }
    },
  };
}

/** Evaluate `repoKind` at `rev` solely from `REV`'s tracked `.gdd-source.json` blob. */
// governs: B-154c1b4f, B-f43ba032
function repoKindAtTree(entries, readTreeText) {
  const entry = entries.get(".gdd-source.json");
  if (!entry || entry.type !== "blob") return { kind: "adopter", marker: null, process_source: null };
  const text = readTreeText(".gdd-source.json");
  if (text === null) return { kind: "adopter", marker: null, process_source: null };
  try {
    const marker = JSON.parse(text);
    const source = typeof marker?.process_source === "string" ? marker.process_source.trim() : "";
    if (!source) return { kind: "adopter", marker: null, process_source: null };
    return { kind: "process_source", marker: ".gdd-source.json", process_source: source };
  } catch {
    return { kind: "adopter", marker: null, process_source: null };
  }
}

/**
 * Read all `.gdd/behaviors/B-*.json` blobs at `REV` in memory. Conflicted or
 * unparseable records at `REV` are recorded in `unreadable` (and `why: "unreadable"`
 * in `statuses`) rather than aborting current-HEAD audits.
 */
// governs: B-f43ba032
function listTreeBehaviorsAt(entries, readTreeText, workspace) {
  const behaviorEntries = [];
  for (const [filePath, entry] of entries) {
    const match = /^\.gdd\/behaviors\/(B-[0-9a-f]{8})\.json$/.exec(filePath);
    if (!match || entry.type !== "blob") continue;
    behaviorEntries.push({ behaviorId: match[1], path: filePath, sha: entry.sha });
  }
  behaviorEntries.sort((a, b) => cmpAscii(a.behaviorId, b.behaviorId));
  const records = [];
  const unreadable = [];
  const statuses = new Map();
  for (let i = 0; i < behaviorEntries.length; i += 256) {
    const chunk = behaviorEntries.slice(i, i + 256);
    const batch = readTreeBlobsBatch(workspace, chunk.map((item) => item.sha));
    for (const { behaviorId, path, sha } of chunk) {
      const text = batch && batch.has(sha) ? batch.get(sha) : readTreeText(path);
      if (text === null) {
        unreadable.push(behaviorId);
        statuses.set(behaviorId, "unreadable");
        continue;
      }
      try {
        const record = JSON.parse(text);
        records.push(record);
        statuses.set(behaviorId, behaviorStatusFromRecord(record));
      } catch {
        unreadable.push(behaviorId);
        statuses.set(behaviorId, "unreadable");
      }
    }
  }
  return { records, unreadable, statuses };
}

/**
 * Collect the full working-tree anchor audit plus per-path intermediates needed
 * to reuse unchanged blobs against a baseline commit.
 */
// governs: B-f43ba032, B-154c1b4f, B-f73707b0, B-647ba0be, B-382b77b1
function collectWorkingTreeAudit(context, prefixes = []) {
  const isAdopter = repoKind(context.workspace).kind !== "process_source";
  const tracked = listTrackedFiles(context.workspace, prefixes);
  const trackedSet = new Set(tracked);
  const files = isAdopter ? tracked.filter((path) => !isDistributionPath(path, context.processRoot)) : tracked;
  const distributionSkipped = tracked.length - files.length;
  const { splits, unsplittable } = splitRepoJsTsFiles(context.workspace, files, { reportMissing: true });
  const isTest = testFileMatcher(context);
  const testSplits = new Map([...splits].filter(([path]) => isTest(path)));
  const unclassified = unclassifiedDeclarationRows(new Map([...splits].filter(([path]) => !isTest(path))));
  const { testUnverified, testVerifiesNone } = testRegistrationAuditRows(testSplits);
  const governsInTests = [];
  const governsInTestsByPath = new Map();
  const testFileUnscannable = [];
  const testUnscannableByPath = new Map();
  for (const path of files.filter(isTest).filter((entry) => existsSync(join(context.workspace, entry)))) {
    const scan = scanTestFile(readFileSync(join(context.workspace, path), "utf8"), path);
    const fileRows = [];
    for (const row of scan.rows) {
      const fullRow = { path, ...row };
      governsInTests.push(fullRow);
      fileRows.push(fullRow);
    }
    if (fileRows.length) governsInTestsByPath.set(path, fileRows);
    if (scan.unscannable) {
      const fullUnscannable = { path, ...scan.unscannable };
      testFileUnscannable.push(fullUnscannable);
      testUnscannableByPath.set(path, fullUnscannable);
    }
  }
  const malformed = malformedRowsFromSplits(splits, isTest);
  const references = repoAnchorReferenceRows(context.workspace, files, splits);
  const fallbackRefsByPath = new Map();
  for (const ref of references) {
    if (splits.has(ref.path)) continue;
    let bucket = fallbackRefsByPath.get(ref.path);
    if (!bucket) { bucket = []; fallbackRefsByPath.set(ref.path, bucket); }
    bucket.push(ref);
  }
  const unsplittableByPath = new Map(unsplittable.map((row) => [row.path, row]));
  const catalog = readableBehaviors(context.workspace);
  for (const behaviorId of catalog.unreadable) refuseConflictedBehavior(context.workspace, behaviorId);
  const dangling = danglingAnchorRows(context.workspace, references);
  const unanchored = [];
  const s8AnchorIds = new Map();
  for (const behavior of catalog.records) {
    if (behavior?.status !== "active") continue;
    for (const violation of behaviorUnanchoredViolations(context.workspace, behavior, { splits, s8AnchorIds })) {
      if (!pathUnderPrefixes(violation.path, prefixes)) continue;
      if (untrackedInWorkingTree(context.workspace, violation.path, trackedSet)) continue;
      if (isAdopter && isDistributionPath(violation.path, context.processRoot)) continue;
      unanchored.push({ behavior_id: behavior.id, path: violation.path, needs: violation.needs });
    }
  }
  const groupSizes = new Map();
  for (const split of splits.values()) {
    for (const decl of split.declarations) {
      if (!Array.isArray(decl.governs) || decl.governs.length < 2) continue;
      const key = [...decl.governs].sort().join(",");
      groupSizes.set(key, (groupSizes.get(key) || 0) + 1);
    }
  }
  const largestGroupSize = groupSizes.size ? Math.max(...groupSizes.values()) : 0;
  const report = {
    unclassified, unanchored, malformed, dangling, unsplittable,
    test_unverified: testUnverified, test_verifies_none: testVerifiesNone,
    governs_in_test_file: governsInTests, test_file_unscannable: testFileUnscannable,
    distribution_skipped: distributionSkipped,
    ...(catalog.unreadable.length ? { unreadable_behaviors: catalog.unreadable } : {}),
    groups: { count: groupSizes.size, largest_group_size: largestGroupSize },
    counts: {
      unclassified: unclassified.length, unanchored: unanchored.length, malformed: malformed.length,
      dangling: dangling.length, unsplittable: unsplittable.length, distribution_skipped: distributionSkipped,
      test_unverified: testUnverified.length, test_verifies_none: testVerifiesNone.length,
      governs_in_test_file: governsInTests.length, test_file_unscannable: testFileUnscannable.length,
    },
  };
  return {
    report,
    headIsAdopter: isAdopter,
    headFileSet: new Set(files),
    headIsTest: isTest,
    headSplits: splits,
    headUnsplittableByPath: unsplittableByPath,
    headGovernsInTestsByPath: governsInTestsByPath,
    headTestUnscannableByPath: testUnscannableByPath,
    headFallbackRefsByPath: fallbackRefsByPath,
    headUnreadableBehaviors: catalog.unreadable,
  };
}

/**
 * Pure git-tree baseline anchor evaluation at `resolvedBaseSha` and count-preserving
 * multiset delta against `headState`. Reuses working-tree per-file parses only when
 * all 4 equivalence preconditions hold: tracked in both, regular file on disk with
 * matching git blob SHA, identical `isTest`, and identical `isDistributionPath`.
 */
// governs: B-f43ba032, B-ce4255b0
export function anchorAuditBaseDelta(context, resolvedBaseSha, headState, { prefixes = [], reuseUnchanged = true } = {}) {
  const { entries: revTreeMap, dirSet: revDirSet } = readTreeMapAt(context.workspace, resolvedBaseSha);
  const treeReader = createTreeTextReader(context.workspace, resolvedBaseSha, revTreeMap);
  const readTreeText = treeReader.read;
  const baseIsAdopter = repoKindAtTree(revTreeMap, readTreeText).kind !== "process_source";
  const baseIsTest = testFileMatcherFromText(readTreeText(".gdd/test-paths.json"));
  const baseTracked = [...revTreeMap.keys()].filter((path) => pathUnderPrefixes(path, prefixes));
  const baseFiles = baseIsAdopter ? baseTracked.filter((path) => !isDistributionPath(path, context.processRoot)) : baseTracked;

  const baseSplits = new Map();
  const baseUnsplittable = [];
  const baseGovernsInTests = [];
  const baseTestFileUnscannable = [];
  const baseFallbackRefs = [];
  const pendingFiles = [];

  for (const path of baseFiles) {
    const ext = extensionOf(path);
    const isJsTs = JS_TS_EXTENSIONS.has(ext);
    const isS8 = hasS8Form(ext);
    const isBaseTestFile = baseIsTest(path);
    if (!isJsTs && !isS8 && !isBaseTestFile) continue;

    const entry = revTreeMap.get(path);
    let canReuse = false;
    if (
      reuseUnchanged
      && entry
      && entry.type === "blob"
      && (entry.mode === "100644" || entry.mode === "100755")
      && headState.headFileSet.has(path)
      && isBaseTestFile === headState.headIsTest(path)
      && (baseIsAdopter && isDistributionPath(path, context.processRoot)) === (headState.headIsAdopter && isDistributionPath(path, context.processRoot))
    ) {
      const abs = join(context.workspace, path);
      if (existsSync(abs)) {
        try {
          const stat = lstatSync(abs);
          if (stat.isFile() && !stat.isSymbolicLink()) {
            const bytes = readFileSync(abs);
            if (gitBlobSha(bytes, entry.sha.length) === entry.sha) {
              canReuse = true;
            }
          }
        } catch {
          canReuse = false;
        }
      }
    }

    if (canReuse) {
      if (isJsTs) {
        if (headState.headSplits.has(path)) baseSplits.set(path, headState.headSplits.get(path));
        else {
          const unspl = headState.headUnsplittableByPath.get(path);
          if (unspl) baseUnsplittable.push(unspl);
          const fallback = headState.headFallbackRefsByPath.get(path);
          if (fallback) baseFallbackRefs.push(...fallback);
        }
      } else if (isS8) {
        const fallback = headState.headFallbackRefsByPath.get(path);
        if (fallback) baseFallbackRefs.push(...fallback);
      }
      if (isBaseTestFile) {
        const governsRows = headState.headGovernsInTestsByPath.get(path);
        if (governsRows) baseGovernsInTests.push(...governsRows);
        const unscannable = headState.headTestUnscannableByPath.get(path);
        if (unscannable) baseTestFileUnscannable.push(unscannable);
      }
      continue;
    }

    if (entry && entry.type === "blob") {
      pendingFiles.push({ path, sha: entry.sha, ext, isJsTs, isS8, isBaseTestFile });
    }
  }

  for (let i = 0; i < pendingFiles.length; i += 256) {
    const chunk = pendingFiles.slice(i, i + 256);
    const batch = readTreeBlobsBatch(context.workspace, chunk.map((item) => item.sha));
    for (const { path, sha, ext, isJsTs, isS8, isBaseTestFile } of chunk) {
      const text = batch && batch.has(sha) ? batch.get(sha) : readTreeText(path);
      if (text === null) continue;
      if (isJsTs) {
        const split = splitDeclarations(text, path);
        if (split.ok) {
          baseSplits.set(path, split);
        } else {
          baseUnsplittable.push({ path, reason: split.reason });
          for (const row of readJsFallbackAnchorRows(text)) baseFallbackRefs.push({ path, ...row });
        }
      } else if (isS8) {
        for (const row of readNonJsAnchorRows(text, ext)) baseFallbackRefs.push({ path, ...row });
      }
      if (isBaseTestFile) {
        const scan = scanTestFile(text, path);
        for (const row of scan.rows) baseGovernsInTests.push({ path, ...row });
        if (scan.unscannable) baseTestFileUnscannable.push({ path, ...scan.unscannable });
      }
    }
  }

  const baseTestSplits = new Map([...baseSplits].filter(([path]) => baseIsTest(path)));
  const baseUnclassified = unclassifiedDeclarationRows(new Map([...baseSplits].filter(([path]) => !baseIsTest(path))));
  const { testUnverified: baseTestUnverified, testVerifiesNone: baseTestVerifiesNone } = testRegistrationAuditRows(baseTestSplits);
  const baseMalformed = malformedRowsFromSplits(baseSplits, baseIsTest);
  const baseReferences = [...anchorReferenceRowsFromSplits(baseSplits), ...baseFallbackRefs];

  const baseCatalog = listTreeBehaviorsAt(revTreeMap, readTreeText, context.workspace);
  const baseDangling = danglingAnchorRows(context.workspace, baseReferences, {
    statusOf: (behaviorId) => (baseCatalog.statuses.has(behaviorId) ? baseCatalog.statuses.get(behaviorId) : null),
  });

  const appliesToPaths = [];
  for (const behavior of baseCatalog.records) {
    if (behavior?.status !== "active" || !Array.isArray(behavior.applies_to)) continue;
    for (const raw of behavior.applies_to) {
      if (typeof raw !== "string" || isGlobPattern(raw)) continue;
      const filePart = raw.split(":")[0].trim();
      const norm = filePart ? normalizePathPrefixes([filePart])[0] : null;
      if (norm && !baseSplits.has(norm)) appliesToPaths.push(norm);
    }
  }
  treeReader.prefetch(appliesToPaths);

  const hasFileAtRev = (rawPath) => {
    if (isGlobPattern(rawPath)) return false;
    const norm = normalizePathPrefixes([rawPath])[0];
    if (!norm) return false;
    const entry = revTreeMap.get(norm);
    return Boolean(entry && entry.type === "blob");
  };
  const isDirAtRev = (rawPath) => {
    if (isGlobPattern(rawPath)) return false;
    if (rawPath === "." || rawPath === "./") return revTreeMap.size > 0;
    const norm = normalizePathPrefixes([rawPath])[0];
    if (!norm) return revTreeMap.size > 0;
    return revDirSet.has(norm);
  };
  const baseUnanchored = [];
  const baseS8AnchorIds = new Map();
  for (const behavior of baseCatalog.records) {
    if (behavior?.status !== "active") continue;
    for (const violation of behaviorUnanchoredViolations(context.workspace, behavior, {
      hasFile: hasFileAtRev,
      isDir: isDirAtRev,
      readText: readTreeText,
      splits: baseSplits,
      s8AnchorIds: baseS8AnchorIds,
    })) {
      if (!pathUnderPrefixes(violation.path, prefixes)) continue;
      if (baseIsAdopter && isDistributionPath(violation.path, context.processRoot)) continue;
      baseUnanchored.push({ behavior_id: behavior.id, path: violation.path, needs: violation.needs });
    }
  }

  const baseRowsByCategory = {
    unclassified: baseUnclassified,
    unanchored: baseUnanchored,
    malformed: baseMalformed,
    dangling: baseDangling,
    unsplittable: baseUnsplittable,
    test_unverified: baseTestUnverified,
    test_verifies_none: baseTestVerifiesNone,
    governs_in_test_file: baseGovernsInTests,
    test_file_unscannable: baseTestFileUnscannable,
  };

  const baselineCounts = {};
  const introduced = {};
  const resolved = {};
  const deltaCounts = { introduced: {}, resolved: {}, net: {} };

  for (const category of ALL_DELTA_CATEGORIES) {
    const baseRows = baseRowsByCategory[category];
    const headRows = headState.report[category];
    baselineCounts[category] = baseRows.length;
    const diff = multisetDiffRows(baseRows, headRows, CATEGORY_KEY_FNS[category]);
    introduced[category] = diff.introduced;
    resolved[category] = diff.resolved;
    deltaCounts.introduced[category] = diff.introduced.length;
    deltaCounts.resolved[category] = diff.resolved.length;
    deltaCounts.net[category] = diff.introduced.length - diff.resolved.length;
  }

  deltaCounts.introduced.total = DEBT_CATEGORIES.reduce((sum, cat) => sum + deltaCounts.introduced[cat], 0);
  deltaCounts.resolved.total = DEBT_CATEGORIES.reduce((sum, cat) => sum + deltaCounts.resolved[cat], 0);
  deltaCounts.net.total = deltaCounts.introduced.total - deltaCounts.resolved.total;

  const baseUnreadableSet = new Set(baseCatalog.unreadable);
  const headUnreadableSet = new Set(headState.headUnreadableBehaviors);
  const unreadableBehaviorsDelta = {
    introduced: [...headUnreadableSet].filter((id) => !baseUnreadableSet.has(id)).sort(cmpAscii),
    resolved: [...baseUnreadableSet].filter((id) => !headUnreadableSet.has(id)).sort(cmpAscii),
  };

  return {
    base_commit: resolvedBaseSha,
    baseline_counts: baselineCounts,
    introduced,
    resolved,
    delta_counts: deltaCounts,
    unreadable_behaviors_delta: unreadableBehaviorsDelta,
  };
}

/**
 * Shared `gdd audit --anchors [--base REV]` orchestrator. Returns full repository
 * anchor audit fields unconditionally, attaching `base_delta` when `baseCommit`
 * is provided.
 */
// governs: B-f43ba032, B-154c1b4f, B-f73707b0, B-647ba0be, B-382b77b1, B-ce4255b0
export function anchorAuditReport(context, { baseCommit = null, prefixes = [], reuseUnchanged = true } = {}) {
  const headState = collectWorkingTreeAudit(context, prefixes);
  if (!baseCommit) return headState.report;
  const baseDelta = anchorAuditBaseDelta(context, baseCommit, headState, { prefixes, reuseUnchanged });
  return { ...headState.report, base_delta: baseDelta };
}

/**
 * Compute full-repository informational `anchor_delta` for `gdd preflight --goal`
 * (`mode === "close"` only). Returns `{ status: "skipped" }` when no base commit
 * exists, `{ status: "warn", code, message, details }` on non-conflicted errors,
 * or `{ status: "pass", anchor_delta }`. Rethrows `state_file_conflicted` /
 * `unreadable_state` so canonical corruption still aborts preflight.
 */
// governs: B-473384e9, B-86942264
export function collectPreflightAnchorDelta(context, goal) {
  if (!goal?.base_commit) return { status: "skipped" };
  let baseSha = goal.base_commit;
  try {
    baseSha = narrowingBase(context.workspace, goal).commit;
    if (!baseSha) return { status: "skipped" };
    const resolved = !String(baseSha).startsWith("-") && !String(baseSha).includes("\0")
      ? runGit(context.workspace, ["rev-parse", "--verify", "--quiet", `${baseSha}^{commit}`])
      : { ok: false, stdout: "" };
    if (!resolved.ok || !/^[0-9a-f]{40,64}$/.test(resolved.stdout)) {
      const reason = `baseline commit ${baseSha} is not available in this checkout`;
      return {
        status: "warn",
        code: "anchor_delta_base_unavailable",
        message: `Anchor delta skipped: ${reason}`,
        details: { base_commit: baseSha, reason },
      };
    }
    const resolvedSha = resolved.stdout;
    const report = anchorAuditReport(context, { baseCommit: resolvedSha, prefixes: [] });
    const baseDelta = report.base_delta;
    const introducedCounts = {};
    const resolvedCounts = {};
    const allIntroduced = [];
    let repoTotal = 0;
    for (const category of DEBT_CATEGORIES) {
      introducedCounts[category] = baseDelta.delta_counts.introduced[category];
      resolvedCounts[category] = baseDelta.delta_counts.resolved[category];
      repoTotal += report.counts[category];
      for (const row of baseDelta.introduced[category]) {
        allIntroduced.push({ category, ...row });
      }
    }
    allIntroduced.sort(compareSampleRows);
    const introducedTotal = baseDelta.delta_counts.introduced.total;
    return {
      status: "pass",
      anchor_delta: {
        base_commit: resolvedSha,
        introduced_total: introducedTotal,
        resolved_total: baseDelta.delta_counts.resolved.total,
        repo_total: repoTotal,
        introduced_counts: introducedCounts,
        resolved_counts: resolvedCounts,
        sample_truncated: introducedTotal > 10,
        introduced_sample: allIntroduced.slice(0, 10),
      },
    };
  } catch (error) {
    if (error instanceof ControllerError && ["state_file_conflicted", "unreadable_state"].includes(error.code)) {
      throw error;
    }
    return {
      status: "warn",
      code: "anchor_delta_unavailable",
      message: `Anchor delta unavailable: ${error.message}`,
      details: {
        base_commit: baseSha,
        reason: error.message,
        ...(error?.code ? { source_code: error.code } : {}),
      },
    };
  }
}
