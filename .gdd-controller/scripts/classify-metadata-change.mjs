#!/usr/bin/env node
// Process designer: Rodney Willis
//
// node .gdd-controller/scripts/classify-metadata-change.mjs --staged
// node .gdd-controller/scripts/classify-metadata-change.mjs --ci
//
// Decides whether a change touches only GDD records, so its checks may stop at
// repository validation and the surfaces check, or whether the full suite runs.
// It prints one JSON report and exits 0 for either route. It runs no tests and
// changes nothing, except that --ci appends `route` and `reason` to the file
// $GITHUB_OUTPUT names.
//
// --staged compares the index with HEAD, and needs the working tree to match
// the index, because focused validation reads the working tree.
//
// --ci reads GitHub's GITHUB_EVENT_NAME, GITHUB_EVENT_PATH and GITHUB_SHA. A
// pull request compares the checked-out merge with its first parent. That merge
// must be GITHUB_SHA, its first parent exactly the event's base.sha, and its
// second parent exactly the event's head.sha, so a destination that moved after
// the event takes the full suite. A push to main compares the event's before and
// after, where after is GITHUB_SHA and the checkout, and before is one of its
// ancestors.
//
// The process-source marker is read from the comparison's starting commit, so
// an incoming change cannot opt itself in. Anything not recognized here takes
// the full-suite route with a reason.

import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SOURCE_MARKER } from "../lib/bundle.mjs";
import { isMetadataPath } from "../lib/metadata-paths.mjs";
import { gitProcessEnv } from "../lib/refstore.mjs";

export { isMetadataPath };

// The modes each status may carry for an ordinary record file.
// governs: B-149ac50f
const ALLOWED_MODES = {
  A: ["000000", "100644"],
  C: ["100644", "100644"],
  D: ["100644", "000000"],
  M: ["100644", "100644"],
  R: ["100644", "100644"],
};

// governs: none
const RAW_RECORD = /^:([0-9]{6}) ([0-9]{6}) [0-9a-f]{40,64} [0-9a-f]{40,64} ([A-Z])[0-9]{0,3}$/;
// governs: none
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// governs: none
const NO_COMMIT = /^0+$/;
// governs: none
const DIFF_FLAGS = ["--raw", "-z", "--no-abbrev", "--no-relative", "--ignore-submodules=none"];

/** Why a comparison cannot qualify. Thrown to reach the one place that reports it. */
// governs: none
class FullSuite extends Error {
  constructor(reason, detail) {
    super(detail);
    this.reason = reason;
  }
}

// governs: none
function git(cwd, args) {
  const run = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 28, env: gitProcessEnv() });
  if (run.status !== 0) throw new FullSuite("git_failed", `git ${args[0]}: ${run.error?.message ?? run.stderr.trim()}`);
  return run.stdout;
}

/** The records of `git diff --raw -z --no-abbrev`. Output in any other form throws. */
// governs: B-149ac50f
export function parseRawDiff(raw) {
  if (raw === "") return [];
  if (!raw.endsWith("\0")) throw new FullSuite("unrecognized_git_output", "Git output does not end in a record separator");
  const fields = raw.slice(0, -1).split("\0");
  const entries = [];
  for (let index = 0; index < fields.length;) {
    const record = RAW_RECORD.exec(fields[index]);
    if (!record) throw new FullSuite("unrecognized_git_output", `not a Git change record: ${fields[index]}`);
    const [, sourceMode, targetMode, status] = record;
    const count = status === "R" || status === "C" ? 2 : 1;
    const paths = fields.slice(index + 1, index + 1 + count);
    if (paths.length !== count || paths.includes("")) throw new FullSuite("unrecognized_git_output", `Git change record lacks its paths: ${fields[index]}`);
    entries.push({ sourceMode, targetMode, status, paths });
    index += 1 + count;
  }
  return entries;
}

/** Why `entries` cannot qualify, or null when every path at both ends is an ordinary record. */
// governs: B-149ac50f
export function classifyEntries(entries) {
  if (entries.length === 0) return { reason: "empty_comparison", detail: "the comparison holds no changes" };
  for (const { sourceMode, targetMode, status, paths } of entries) {
    const allowed = ALLOWED_MODES[status];
    if (!allowed && status !== "T") return { reason: "unrecognized_status", detail: `Git status ${status} on ${paths.join(" -> ")}` };
    if (!allowed || sourceMode !== allowed[0] || targetMode !== allowed[1]) {
      return { reason: "mode_or_type_change", detail: `${status} ${sourceMode} -> ${targetMode} on ${paths.join(" -> ")}` };
    }
    const outside = paths.find((path) => !isMetadataPath(path));
    if (outside !== undefined) return { reason: "non_metadata_path", detail: outside };
  }
  return null;
}

/** Refuses a starting commit that does not carry the process-source marker. */
// governs: B-149ac50f
function requireProcessSource(root, commit) {
  const read = spawnSync("git", ["cat-file", "blob", `${commit}:${SOURCE_MARKER}`], { cwd: root, encoding: "utf8", env: gitProcessEnv() });
  if (read.status !== 0) throw new FullSuite("marker_missing", `${commit} has no ${SOURCE_MARKER}`);
  let marker;
  try {
    marker = JSON.parse(read.stdout);
  } catch (error) {
    throw new FullSuite("marker_invalid", `${SOURCE_MARKER} at ${commit} is not JSON: ${error.message}`);
  }
  if (marker?.process_source !== ".gdd-controller" || marker?.process !== "goal-driven-development") {
    throw new FullSuite("marker_invalid", `${SOURCE_MARKER} at ${commit} does not name this process`);
  }
}

/** Refuses a working tree or index that could hide what focused validation reads. */
// governs: B-149ac50f
function requireWorktreeMatchesIndex(root) {
  const differing = parseRawDiff(git(root, ["diff", ...DIFF_FLAGS, "--no-renames"]));
  if (differing.length) throw new FullSuite("worktree_differs", differing[0].paths[0]);
  const untracked = git(root, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (untracked) throw new FullSuite("untracked_input", untracked.split("\0")[0]);
  const flagged = git(root, ["ls-files", "-v", "-z"]).split("\0").find((row) => row && !row.startsWith("H "));
  if (flagged !== undefined) throw new FullSuite("index_hides_changes", flagged);
}

// governs: B-149ac50f
function compareStaged() {
  const root = git(process.cwd(), ["rev-parse", "--show-toplevel"]).replace(/\n$/, "");
  requireProcessSource(root, "HEAD");
  requireWorktreeMatchesIndex(root);
  const comparison = { kind: "staged", from: git(root, ["rev-parse", "HEAD"]).trim(), to: "index" };
  return { comparison, raw: git(root, ["diff", ...DIFF_FLAGS, "--find-renames", "--find-copies", "--cached", "HEAD"]) };
}

// governs: B-149ac50f
function requireCommits(root, ids) {
  for (const id of ids) {
    if (typeof id !== "string" || !COMMIT_ID.test(id)) throw new FullSuite("invalid_commit_id", `not a commit id: ${JSON.stringify(id)}`);
  }
  for (const id of ids) {
    if (spawnSync("git", ["cat-file", "-e", `${id}^{commit}`], { cwd: root, env: gitProcessEnv() }).status !== 0) {
      throw new FullSuite("unresolvable_commit", `${id} is not a commit in this checkout`);
    }
  }
}

// governs: B-149ac50f
function comparePullRequest(root, event, tested) {
  const base = event.pull_request?.base?.sha;
  const head = event.pull_request?.head?.sha;
  requireCommits(root, [base, head, tested]);
  const [merge, first, second, ...more] = git(root, ["rev-list", "--parents", "-n", "1", "HEAD"]).trim().split(" ");
  if (merge !== tested || second === undefined || more.length) {
    throw new FullSuite("not_a_merge_or_checkout_mismatch", `HEAD ${merge} is not the two-parent merge ${tested}`);
  }
  if (first !== base) throw new FullSuite("destination_mismatch", `merge first parent ${first} is not the event's base ${base}`);
  if (second !== head) throw new FullSuite("source_mismatch", `merge second parent ${second} is not the event's head ${head}`);
  requireProcessSource(root, base);
  return { comparison: { kind: "pull_request", from: base, to: tested }, raw: rangeDiff(root, base, tested) };
}

// governs: B-149ac50f
function comparePush(root, event, tested) {
  const { before, after } = event;
  if (typeof before === "string" && NO_COMMIT.test(before)) throw new FullSuite("no_baseline", "the push names no previous commit");
  requireCommits(root, [before, after, tested]);
  const head = git(root, ["rev-parse", "HEAD"]).trim();
  if (after !== tested || head !== tested) {
    throw new FullSuite("not_a_merge_or_checkout_mismatch", `HEAD ${head}, GITHUB_SHA ${tested} and the event's after ${after} are not one commit`);
  }
  if (spawnSync("git", ["merge-base", "--is-ancestor", before, after], { cwd: root, env: gitProcessEnv() }).status !== 0) {
    throw new FullSuite("history_rewritten", `${before} is not an ancestor of ${after}`);
  }
  requireProcessSource(root, before);
  return { comparison: { kind: "push", from: before, to: tested }, raw: rangeDiff(root, before, tested) };
}

// governs: none
function rangeDiff(root, from, to) {
  return git(root, ["diff", ...DIFF_FLAGS, "--find-renames", "--find-copies", from, to]);
}

// governs: B-149ac50f
function compareCi(env = process.env) {
  const root = git(process.cwd(), ["rev-parse", "--show-toplevel"]).replace(/\n$/, "");
  const compare = { pull_request: comparePullRequest, push: comparePush }[env.GITHUB_EVENT_NAME];
  if (!compare) throw new FullSuite("unrecognized_event", `event ${env.GITHUB_EVENT_NAME}`);
  let event;
  try {
    event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  } catch (error) {
    throw new FullSuite("event_unreadable", error.message);
  }
  return compare(root, event ?? {}, env.GITHUB_SHA);
}

// governs: none
function report(route, reason, detail, comparison, paths) {
  const suite = route !== "metadata-only";
  const message = suite
    ? `The full suite runs (${reason}): ${detail}`
    : "Metadata-only change: repository validation and surface checks run; the full suite does not run.";
  return { ok: true, command: "classify-metadata-change", route, reason, suite, detail, comparison, paths, message };
}

/** The report for `mode`: every failure to qualify becomes the full-suite route. */
// governs: B-149ac50f
function classify(mode) {
  let comparison = null;
  try {
    const compared = mode === "--staged" ? compareStaged() : compareCi();
    comparison = compared.comparison;
    const entries = parseRawDiff(compared.raw);
    const refused = classifyEntries(entries);
    if (refused) return report("full-suite", refused.reason, refused.detail, comparison, entries.length);
    return report("metadata-only", "only_recognized_records", `${entries.length} record files changed`, comparison, entries.length);
  } catch (error) {
    if (!(error instanceof FullSuite)) throw error;
    return report("full-suite", error.reason, error.message, comparison, null);
  }
}

// governs: B-149ac50f
function main(argv) {
  const known = argv.length === 1 && (argv[0] === "--staged" || argv[0] === "--ci");
  const result = known
    ? classify(argv[0])
    : report("full-suite", "unrecognized_invocation", `expected --staged or --ci, got: ${argv.join(" ") || "nothing"}`, null, null);
  if (argv[0] === "--ci" && process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `route=${result.route}\nreason=${result.reason}\n`);
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

// governs: none
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
