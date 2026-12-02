// Process designer: Rodney Willis
// Cross-platform git merge drivers (`gdd-behavior`, `gdd-outcome`, `gdd-events`)
// invoked via early internal `gdd merge-driver <kind> %O %A %B [%P]` dispatch.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fingerprint, lf, writeTextAtomic } from "./core.mjs";
import { behaviorText, outcomeText } from "./outcomes.mjs";
import { mergeBehavior3Way, mergeOutcome3Way } from "./reconcile-records.mjs";
import { gitProcessEnv } from "./refstore.mjs";
import { validateAgainst } from "./schema.mjs";

// governs: B-631fc0a0
const MERGE_DRIVER_KINDS = new Set(["behavior", "outcome", "events"]);

/** Read a UTF-8 merge-driver temp file, returning null if missing/unreadable or invalid UTF-8. */
// governs: B-631fc0a0
function readUtf8OrNull(filePath) {
  try {
    const bytes = readFileSync(filePath);
    const text = bytes.toString("utf8");
    if (!Buffer.from(text, "utf8").equals(bytes)) return null;
    return text;
  } catch {
    return null;
  }
}

/** Parse one JSON record side cleanly after LF normalization, returning null on parse failure. */
// governs: B-631fc0a0
function parseJsonOrNull(text) {
  if (typeof text !== "string") return null;
  try {
    const parsed = JSON.parse(lf(text));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Parse a goal `events.jsonl` file cleanly after LF normalization, returning null if any line is invalid. */
// governs: B-631fc0a0
function parseEventsJsonlOrNull(processRoot, text) {
  if (typeof text !== "string") return null;
  const normalized = lf(text);
  if (normalized === "") return [];
  const rawLines = normalized.endsWith("\n") ? normalized.slice(0, -1).split("\n") : normalized.split("\n");
  const events = [];
  for (const line of rawLines) {
    if (!line.trim()) return null;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      return null;
    }
    if (!event || typeof event !== "object" || Array.isArray(event)) return null;
    if (validateAgainst(processRoot, "event.schema.json", event, event.id || "event").length) return null;
    events.push(event);
  }
  return events;
}

/** Normalize a `%P` repository path passed by git (unwrapping git's `sq_quote_buf` single quotes if double-quoted). */
// governs: B-631fc0a0
function normalizeDriverPath(repoPath) {
  let trimmed = String(repoPath ?? "").trim();
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    trimmed = trimmed.slice(1, -1).replaceAll("'\\''", "'");
  }
  return trimmed.replaceAll("\\", "/");
}

/** Attempt semantic 3-way merge for `behavior` or `outcome` records. Returns merged LF text or null. */
// governs: B-631fc0a0
function tryMergeCatalogDriver(processRoot, kind, baseText, oursText, theirsText, repoPath) {
  const isBehavior = kind === "behavior";
  const schemaName = isBehavior ? "behavior.schema.json" : "outcome.schema.json";
  const base = parseJsonOrNull(baseText);
  const ours = parseJsonOrNull(oursText);
  const theirs = parseJsonOrNull(theirsText);
  if (!base || !ours || !theirs) return null;

  if (validateAgainst(processRoot, schemaName, base, "base").length) return null;
  if (validateAgainst(processRoot, schemaName, ours, "ours").length) return null;
  if (validateAgainst(processRoot, schemaName, theirs, "theirs").length) return null;

  if (typeof ours.id !== "string" || ours.id !== theirs.id || base.id !== ours.id) return null;

  const trimmedPath = normalizeDriverPath(repoPath);
  if (trimmedPath) {
    const file = basename(trimmedPath);
    if (file !== `${ours.id}.json`) return null;
  }

  const result = isBehavior ? mergeBehavior3Way(base, ours, theirs) : mergeOutcome3Way(base, ours, theirs);
  if (result.conflicts.length) return null;
  if (validateAgainst(processRoot, schemaName, result.merged, "merged").length) return null;

  try {
    return isBehavior ? behaviorText(result.merged) : outcomeText(result.merged);
  } catch {
    return null;
  }
}

/**
 * Attempt snapshot-safe merge for `.gdd/goals/<goalId>/events.jsonl`: only auto-merges when
 * both sides parse cleanly and hold the exact same semantic event sequence (e.g., LF vs CRLF).
 */
// governs: B-631fc0a0
function tryMergeEventsDriver(processRoot, baseText, oursText, theirsText, repoPath) {
  if (typeof baseText !== "string") return null;
  const oursEvents = parseEventsJsonlOrNull(processRoot, oursText);
  const theirsEvents = parseEventsJsonlOrNull(processRoot, theirsText);
  if (!oursEvents || !theirsEvents) return null;
  if (oursEvents.length !== theirsEvents.length) return null;

  const trimmedPath = normalizeDriverPath(repoPath);
  const goalMatch = /(?:^|\/)\.gdd\/goals\/([^\/]+)\/events\.jsonl$/.exec(trimmedPath);
  const expectedGoalId = goalMatch ? goalMatch[1] : oursEvents[0]?.goal_id ?? null;

  for (let index = 0; index < oursEvents.length; index += 1) {
    const a = oursEvents[index];
    const b = theirsEvents[index];
    if (a.id !== b.id || fingerprint(a) !== fingerprint(b)) return null;
    if (expectedGoalId && a.goal_id !== expectedGoalId) return null;
  }

  return oursEvents.length ? `${oursEvents.map((event) => JSON.stringify(event)).join("\n")}\n` : "";
}

/** Ensure `text` ends with `\n` when non-empty for whole-file conflict blocks. */
// governs: B-631fc0a0
function withTrailingNewline(text) {
  const normalized = lf(text);
  return normalized.length && !normalized.endsWith("\n") ? `${normalized}\n` : normalized;
}

/** Detect `diff3` or `zdiff3` conflict style from git config in the invoking repository. */
// governs: B-631fc0a0
function usesDiff3ConflictStyle() {
  const result = spawnSync("git", ["config", "--get", "merge.conflictStyle"], { encoding: "utf8", env: gitProcessEnv() });
  if (result.error || result.status !== 0) return false;
  const style = result.stdout.trim();
  return style === "diff3" || style === "zdiff3";
}

/** Write conflict markers into `%A` (`oursPath`) via `git merge-file`, guaranteeing markers even on disjoint lines. */
// governs: B-631fc0a0
function writeConflictFallback(oursPath, basePath, theirsPath, baseRaw, oursRaw, theirsRaw) {
  const isDiff3 = usesDiff3ConflictStyle();
  const mergeFile = spawnSync(
    "git",
    ["merge-file", ...(isDiff3 ? ["--diff3"] : []), "-L", "ours", "-L", "base", "-L", "theirs", oursPath, basePath, theirsPath],
    { encoding: "utf8", env: gitProcessEnv() },
  );
  if (mergeFile.status === 1) return;
  if (typeof oursRaw === "string" && typeof theirsRaw === "string") {
    const oursBlock = withTrailingNewline(oursRaw);
    const theirsBlock = withTrailingNewline(theirsRaw);
    const baseSection = isDiff3 && typeof baseRaw === "string"
      ? `||||||| base\n${withTrailingNewline(baseRaw)}`
      : "";
    const wholeConflict = `<<<<<<< ours\n${oursBlock}${baseSection}=======\n${theirsBlock}>>>>>>> theirs\n`;
    try {
      writeTextAtomic(oursPath, wholeConflict);
    } catch {
      // If `%A` itself is unwritable, returning 1 still signals git to abort/conflict cleanly.
    }
  }
}

/**
 * Early internal git merge-driver entrypoint (`gdd merge-driver <kind> %O %A %B [%P]`).
 * Exits `2` on invalid args without modifying `%A`, `0` on safe merge, `1` with conflict markers on `%A`.
 */
// governs: B-631fc0a0
export function runMergeDriver(args, processRoot) {
  const [kind, basePath, oursPath, theirsPath, repoPath = ""] = args;
  if (args.length < 4 || !MERGE_DRIVER_KINDS.has(kind) || !basePath || !oursPath || !theirsPath) {
    process.stderr.write("Usage: gdd merge-driver <behavior|outcome|events> <base> <ours> <theirs> [path]\n");
    return 2;
  }

  const baseRaw = readUtf8OrNull(basePath);
  const oursRaw = readUtf8OrNull(oursPath);
  const theirsRaw = readUtf8OrNull(theirsPath);

  let mergedText = null;
  if (baseRaw !== null && oursRaw !== null && theirsRaw !== null) {
    mergedText = kind === "events"
      ? tryMergeEventsDriver(processRoot, baseRaw, oursRaw, theirsRaw, repoPath)
      : tryMergeCatalogDriver(processRoot, kind, baseRaw, oursRaw, theirsRaw, repoPath);
  }

  if (mergedText !== null) {
    try {
      writeTextAtomic(oursPath, mergedText);
      return 0;
    } catch {
      // Fall through to conflict exit 1 if writing `%A` fails.
    }
  }

  writeConflictFallback(oursPath, basePath, theirsPath, baseRaw, oursRaw, theirsRaw);
  return 1;
}
