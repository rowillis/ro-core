// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { windowsGitBash } from "./fakegit-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isMetadataPath, classifyEntries, parseRawDiff } from "../scripts/classify-metadata-change.mjs";

const CONTROLLER = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../scripts/classify-metadata-change.mjs", import.meta.url));
const WORKFLOW = fileURLToPath(new URL("../../.github/workflows/gdd.yml", import.meta.url));
const MARKER = `${JSON.stringify({ process_source: ".gdd-controller", process: "goal-driven-development", version: "2.0.0" })}\n`;
const ZERO = "0".repeat(40);
const IDEA = ".gdd/ideas/IDEA-2026-11-sample/idea.json";
const PLAN = ".gdd/plans/2026-11-sample.md";
const JOURNAL = ".gdd/sessions/events.jsonl";
const BEHAVIOR = ".gdd/behaviors/B-00000001.json";

const gitEnv = () => {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[key];
  return env;
};

function git(root, ...args) {
  const run = spawnSync("git", args, { cwd: root, encoding: "utf8", env: gitEnv() });
  assert.equal(run.status, 0, `git ${args.join(" ")}: ${run.stderr}`);
  return run.stdout.trim();
}

function write(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function commitAll(root, message = "change") {
  git(root, "add", "-A");
  git(root, "commit", "-q", "--allow-empty", "-m", message);
  return git(root, "rev-parse", "HEAD");
}

/** A repository whose first commit carries `marker` (null for none) and one file of each kind. */
function repository({ marker = MARKER } = {}) {
  const root = fixtureDir("gdd-metadata-gates-");
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "fixture@example.invalid");
  git(root, "config", "user.name", "Fixture");
  if (process.platform === "win32") git(root, "config", "core.symlinks", "false");
  if (marker !== null) write(root, ".gdd-source.json", marker);
  for (const path of [IDEA, PLAN, JOURNAL, BEHAVIOR, "src/app.mjs", ".gdd/models.json"]) write(root, path, `${path}\n`);
  write(root, ".github/workflows/gdd.yml", "name: GDD Process\n");
  commitAll(root, "seed");
  return root;
}

function classify(root, args, env = {}) {
  const fixtureEnv = gitEnv();
  for (const key of Object.keys(fixtureEnv)) if (key.startsWith("GITHUB_")) delete fixtureEnv[key];
  const run = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: root, encoding: "utf8", env: { ...fixtureEnv, ...env } });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  return JSON.parse(run.stdout);
}

const staged = (root) => classify(root, ["--staged"]);

function assertFull(report, reason, label = reason) {
  assert.equal(report.route, "full-suite", `${label}: ${JSON.stringify(report)}`);
  assert.equal(report.reason, reason, `${label}: ${JSON.stringify(report)}`);
  assert.equal(report.suite, true, label);
}

function assertMetadata(report, label = "metadata") {
  assert.equal(report.route, "metadata-only", `${label}: ${JSON.stringify(report)}`);
  assert.equal(report.suite, false, label);
}

/** The environment GitHub gives a step for `eventName` carrying `payload` at commit `sha`. */
function ciEnv(root, eventName, payload, sha) {
  const path = join(fixtureDir("gdd-metadata-event-"), "event.json");
  writeFileSync(path, JSON.stringify(payload));
  return { GITHUB_EVENT_NAME: eventName, GITHUB_EVENT_PATH: path, GITHUB_SHA: sha };
}

const ci = (root, eventName, payload, sha) => classify(root, ["--ci"], ciEnv(root, eventName, payload, sha));

/**
 * A pull request as GitHub checks it out: a detached merge of `change`'s branch
 * into main, with the two parents the event names. `change` edits the branch.
 */
function pullRequest(root, change) {
  const base = git(root, "rev-parse", "main");
  git(root, "checkout", "-q", "-b", "topic");
  change(root);
  const head = commitAll(root, "topic");
  git(root, "checkout", "-q", "--detach", "main");
  git(root, "merge", "-q", "--no-ff", "-m", "merge", "topic");
  return { base, head, merge: git(root, "rev-parse", "HEAD") };
}

const prPayload = ({ base, head }) => ({ pull_request: { base: { sha: base }, head: { sha: head } } });

// verifies: B-149ac50f
test("classification fixtures isolate missing GitHub inputs and output files from the host workflow", () => {
  const root = repository();
  const sha = git(root, "rev-parse", "HEAD");
  const ambient = ciEnv(root, "push", { before: ZERO, after: sha }, sha);
  ambient.GITHUB_OUTPUT = join(fixtureDir("gdd-metadata-host-output-"), "output.txt");
  writeFileSync(ambient.GITHUB_OUTPUT, "host output stays unchanged\n");
  const saved = Object.fromEntries(Object.keys(ambient).map((key) => [key, process.env[key]]));
  try {
    Object.assign(process.env, ambient);
    assertFull(classify(root, ["--ci"], { GITHUB_EVENT_NAME: "pull_request", GITHUB_SHA: sha }), "event_unreadable");
    assertFull(classify(root, ["--ci"]), "unrecognized_event");
    assert.equal(readFileSync(ambient.GITHUB_OUTPUT, "utf8"), "host output stays unchanged\n");
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

// verifies: B-149ac50f
test("every record family qualifies only in its recognized filename and directory shape", () => {
  const qualifying = [
    ".gdd/areas/AREA-goal-lifecycle.json",
    ".gdd/behaviors/B-0020eda7.json",
    ".gdd/close-attempts/20261023T120904090Z-9c69846d.json",
    ".gdd/goals/GOAL-2026-11-sample/events.jsonl",
    ".gdd/goals/GOAL-2026-11-sample/goal.json",
    ".gdd/goals/GOAL-2026-11-sample/goal.md",
    ".gdd/goals/GOAL-2026-11-sample/graph.json",
    ".gdd/goals/GOAL-2026-11-sample/autonomy-report.md",
    ".gdd/ideas/IDEA-2026-11-sample/events.jsonl",
    ".gdd/ideas/IDEA-2026-11-sample/idea.json",
    ".gdd/ideas/IDEA-2026-11-sample/idea.md",
    ".gdd/outcomes/O-025e93f4.json",
    ".gdd/plans/2026-11-metadata-only-test-gates.md",
    ".gdd/releases/REL-2026-09-behaviors-prevent-regressions.json",
    ".gdd/sessions/SESSION-3e90c02eebf48e83ac58d06c/session.json",
    ".gdd/sessions/events.jsonl",
    ".gdd/test-runs/RUN-20261009T164251Z-86648479.json",
    `.gdd/usage/goal/GOAL-2026-11-sample/${"a".repeat(64)}.json`,
    `.gdd/usage/plan/2026-11-sample/${"b".repeat(64)}.json`,
    `.gdd/usage/overhead/overhead/${"c".repeat(64)}.json`,
    `.gdd/usage/unattributed/tool-call-without-result/${"d".repeat(64)}.json`,
  ];
  for (const path of qualifying) assert.equal(isMetadataPath(path), true, path);
  const refused = [
    ".gdd/models.json",
    ".gdd/prices.json",
    ".gdd/tests.json",
    ".gdd/test-inputs.json",
    ".gdd/test-inputs.events.jsonl",
    ".gdd/envelope.json",
    ".gdd/envelope.events.jsonl",
    ".gdd/context.json",
    ".gdd/runs/GOAL-2026-11-sample/attempt.json",
    ".gdd/notes.md",
    ".gdd/plans/nested/2026-11-sample.md",
    ".gdd/plans/2026-11-sample.mjs",
    ".gdd/behaviors/B-00000001.mjs",
    ".gdd/behaviors/notes.json",
    ".gdd/goals/GOAL-2026-11-sample/run.sh",
    ".gdd/goals/GOAL-2026-11-sample/reviews/brief.md",
    ".gdd/goals/GOAL-2026-11-sample/graph.json/extra",
    ".gdd/goals/../../src/graph.json",
    ".gdd/sessions/SESSION-3e90c02eebf48e83ac58d06c/notes.json",
    ".gdd/usage/goal/GOAL-2026-11-sample/short.json",
    "x/.gdd/behaviors/B-00000001.json",
    "src/app.mjs",
    ".github/workflows/gdd.yml",
    ".gdd-source.json",
    "",
  ];
  for (const path of refused) assert.equal(isMetadataPath(path), false, path);
});

// verifies: B-149ac50f
test("a raw Git record outside the recognized forms takes the full-suite route", () => {
  const sha = "a".repeat(40);
  const record = (status, ...paths) => `:100644 100644 ${sha} ${sha} ${status}\0${paths.join("\0")}\0`;
  for (const [label, raw] of [
    ["no trailing NUL", record("M", BEHAVIOR).slice(0, -1)],
    ["no header", `${BEHAVIOR}\0`],
    ["short header", `:100644 ${sha} M\0${BEHAVIOR}\0`],
    ["rename with one path", record("R100", BEHAVIOR)],
    ["record with no path", `:100644 100644 ${sha} ${sha} M\0`],
  ]) {
    assert.throws(() => parseRawDiff(raw), (error) => error.reason === "unrecognized_git_output", label);
  }
  const reasonFor = (raw) => classifyEntries(parseRawDiff(raw))?.reason;
  assert.equal(reasonFor(record("M", BEHAVIOR)), undefined);
  assert.equal(reasonFor(record("U", BEHAVIOR)), "unrecognized_status");
  assert.equal(reasonFor(record("X", BEHAVIOR)), "unrecognized_status");
  assert.equal(reasonFor(record("Q", BEHAVIOR)), "unrecognized_status");
  assert.equal(reasonFor(record("T", BEHAVIOR)), "mode_or_type_change");
  assert.equal(reasonFor(`:100755 100644 ${sha} ${sha} M\0${BEHAVIOR}\0`), "mode_or_type_change");
  assert.equal(reasonFor(`:000000 100644 ${sha} ${sha} M\0${BEHAVIOR}\0`), "mode_or_type_change");
  assert.equal(reasonFor(record("R100", BEHAVIOR, "src/app.mjs")), "non_metadata_path");
  assert.equal(reasonFor(record("C100", "src/app.mjs", BEHAVIOR)), "non_metadata_path");
  assert.equal(reasonFor(record("R100", BEHAVIOR, ".gdd/behaviors/B-00000002.json")), undefined);
  assert.equal(reasonFor(""), "empty_comparison");
});

// verifies: B-149ac50f
test("an unrecognized invocation takes the full-suite route", () => {
  const root = repository();
  assertFull(classify(root, []), "unrecognized_invocation", "no arguments");
  assertFull(classify(root, ["--whatever"]), "unrecognized_invocation", "unknown flag");
  assertFull(classify(root, ["--staged", "--ci"]), "unrecognized_invocation", "two modes");
});

// verifies: B-149ac50f
test("staged idea, plan and session journal changes report the metadata-only route", () => {
  const root = repository();
  write(root, IDEA, "{}\n");
  git(root, "add", "-A");
  assertMetadata(staged(root), "idea edit");
  commitAll(root);

  write(root, PLAN, "edited by hand\n");
  write(root, JOURNAL, "{}\n");
  git(root, "add", "-A");
  const report = staged(root);
  assertMetadata(report, "plan plus journal");
  assert.equal(report.paths, 2);
  assert.match(report.message, /validation and surface checks/i);
  commitAll(root);

  git(root, "rm", "-q", BEHAVIOR);
  assertMetadata(staged(root), "record deletion");
});

// verifies: B-149ac50f
test("staged mixed, configuration, renamed, moded and unknown changes keep the full suite", () => {
  const scenarios = [
    ["non_metadata_path", "code plus data", (root) => { write(root, IDEA, "{}\n"); write(root, "src/app.mjs", "x\n"); }],
    ["non_metadata_path", "configuration record", (root) => write(root, ".gdd/models.json", "{}\n")],
    ["non_metadata_path", "workflow", (root) => write(root, ".github/workflows/gdd.yml", "name: x\n")],
    ["non_metadata_path", "source marker", (root) => write(root, ".gdd-source.json", MARKER.replace("2.0.0", "2.0.1"))],
    ["non_metadata_path", "arbitrary path under .gdd", (root) => write(root, ".gdd/notes.txt", "x\n")],
    ["non_metadata_path", "run artifact", (root) => write(root, ".gdd/runs/log.json", "{}\n")],
    ["non_metadata_path", "rename out of the records", (root) => renameSync(join(root, BEHAVIOR), join(root, "src/behavior.json"))],
    ["non_metadata_path", "rename into the records", (root) => renameSync(join(root, "src/app.mjs"), join(root, ".gdd/behaviors/B-00000002.json"))],
    ["mode_or_type_change", "mode change on a record", (root) => {
      if (process.platform === "win32") return { afterAdd: () => git(root, "update-index", "--chmod=+x", BEHAVIOR) };
      chmodSync(join(root, BEHAVIOR), 0o755);
    }],
    ["mode_or_type_change", "new executable record", (root) => {
      write(root, ".gdd/behaviors/B-00000002.json", "{}\n");
      if (process.platform === "win32") return { afterAdd: () => git(root, "update-index", "--chmod=+x", ".gdd/behaviors/B-00000002.json") };
      chmodSync(join(root, ".gdd/behaviors/B-00000002.json"), 0o755);
    }],
    ["mode_or_type_change", "new symlink record", (root) => {
      if (process.platform === "win32") {
        write(root, ".gdd/behaviors/B-00000002.json", "../../src/app.mjs");
        const blob = spawnSync("git", ["hash-object", "-w", "--stdin"], { cwd: root, input: "../../src/app.mjs", encoding: "utf8", env: gitEnv() }).stdout.trim();
        return { afterAdd: () => git(root, "update-index", "--add", "--cacheinfo", `120000,${blob},.gdd/behaviors/B-00000002.json`) };
      }
      symlinkSync("../../src/app.mjs", join(root, ".gdd/behaviors/B-00000002.json"));
    }],
    ["mode_or_type_change", "record replaced by a symlink", (root) => {
      if (process.platform === "win32") {
        write(root, BEHAVIOR, "../../src/app.mjs");
        const blob = spawnSync("git", ["hash-object", "-w", "--stdin"], { cwd: root, input: "../../src/app.mjs", encoding: "utf8", env: gitEnv() }).stdout.trim();
        return { afterAdd: () => git(root, "update-index", "--add", "--cacheinfo", `120000,${blob},${BEHAVIOR}`) };
      }
      rmSync(join(root, BEHAVIOR));
      symlinkSync("../../src/app.mjs", join(root, BEHAVIOR));
    }],
  ];
  for (const [reason, label, change] of scenarios) {
    const root = repository();
    const hook = change(root);
    git(root, "add", "-A");
    hook?.afterAdd?.();
    assertFull(staged(root), reason, label);
  }
  const submodule = repository();
  git(submodule, "update-index", "--add", "--cacheinfo", `160000,${git(submodule, "rev-parse", "HEAD")},.gdd/behaviors/B-00000002.json`);
  mkdirSync(join(submodule, ".gdd/behaviors/B-00000002.json"));
  assertFull(staged(submodule), "mode_or_type_change", "submodule");
});

// verifies: B-149ac50f
test("local input that differs from the staged tree keeps the full suite", () => {
  const prepared = () => {
    const root = repository();
    write(root, IDEA, "{}\n");
    git(root, "add", "-A");
    return root;
  };
  const unstaged = prepared();
  write(unstaged, IDEA, "{\"later\":true}\n");
  assertFull(staged(unstaged), "worktree_differs", "unstaged edit of a staged record");

  const elsewhere = prepared();
  write(elsewhere, "src/app.mjs", "unstaged code\n");
  assertFull(staged(elsewhere), "worktree_differs", "unstaged edit of another file");

  const untracked = prepared();
  write(untracked, ".gdd/behaviors/B-00000002.json", "{}\n");
  assertFull(staged(untracked), "untracked_input", "untracked validation input");

  const assumed = prepared();
  git(assumed, "update-index", "--assume-unchanged", "src/app.mjs");
  write(assumed, "src/app.mjs", "hidden\n");
  assertFull(staged(assumed), "index_hides_changes", "assume-unchanged hides a difference");

  const skipped = prepared();
  git(skipped, "update-index", "--skip-worktree", "src/app.mjs");
  assertFull(staged(skipped), "index_hides_changes", "skip-worktree hides a difference");

  assertFull(staged(repository()), "empty_comparison", "nothing staged");
});

// verifies: B-149ac50f
test("a checkout without a verified process-source marker keeps the full suite", () => {
  const stageRecord = (root) => { write(root, IDEA, "{}\n"); git(root, "add", "-A"); return staged(root); };
  assertFull(stageRecord(repository({ marker: null })), "marker_missing", "adopter checkout");
  assertFull(stageRecord(repository({ marker: "{not json" })), "marker_invalid", "unreadable marker");
  assertFull(stageRecord(repository({ marker: "[]\n" })), "marker_invalid", "marker of the wrong type");
  assertFull(stageRecord(repository({ marker: "{\"process_source\":\"elsewhere\",\"process\":\"goal-driven-development\"}\n" })), "marker_invalid", "other process source");
  assertFull(stageRecord(repository({ marker: "{\"process_source\":\".gdd-controller\"}\n" })), "marker_invalid", "no process name");

  const unborn = fixtureDir("gdd-metadata-unborn-");
  git(unborn, "init", "-q", "-b", "main");
  write(unborn, IDEA, "{}\n");
  git(unborn, "add", "-A");
  assertFull(staged(unborn), "marker_missing", "no commit yet");

  const outside = fixtureDir("gdd-metadata-outside-");
  assertFull(staged(outside), "git_failed", "not a repository");
});

// verifies: B-149ac50f
test("a pull request merge limited to records reports the metadata-only route against its destination parent", () => {
  const root = repository();
  const pr = pullRequest(root, (repo) => { write(repo, PLAN, "edited\n"); write(repo, JOURNAL, "{}\n"); });
  const report = ci(root, "pull_request", prPayload(pr), pr.merge);
  assertMetadata(report, "pull request");
  assert.deepEqual(report.comparison, { kind: "pull_request", from: pr.base, to: pr.merge });
});

// verifies: B-149ac50f
test("a pull request that cannot be reconciled with its tested merge keeps the full suite", () => {
  const root = repository();
  const pr = pullRequest(root, (repo) => write(repo, PLAN, "edited\n"));
  const payload = prPayload(pr);

  assertFull(ci(root, "pull_request", payload, pr.head), "not_a_merge_or_checkout_mismatch", "GITHUB_SHA is not the checkout");

  // The merge's first parent must be exactly the destination the event names.
  // A destination that moved after the event no longer matches.
  git(root, "checkout", "-q", "main");
  write(root, "src/app.mjs", "moved\n");
  const moved = commitAll(root, "destination moved");
  git(root, "checkout", "-q", "--detach", moved);
  git(root, "merge", "-q", "--no-ff", "-m", "merge", "topic");
  const newer = git(root, "rev-parse", "HEAD");
  assertFull(ci(root, "pull_request", payload, newer), "destination_mismatch", "moved destination");

  git(root, "checkout", "-q", "--detach", pr.merge);
  assertFull(ci(root, "pull_request", prPayload({ base: moved, head: pr.head }), pr.merge), "destination_mismatch", "merge parent older than the event");
  assertFull(ci(root, "pull_request", prPayload({ base: pr.base, head: pr.base }), pr.merge), "source_mismatch", "second parent is not the head");

  git(root, "checkout", "-q", "--detach", pr.head);
  assertFull(ci(root, "pull_request", payload, pr.head), "not_a_merge_or_checkout_mismatch", "checkout is not a merge");

  git(root, "checkout", "-q", "--detach", pr.merge);
  assertFull(ci(root, "pull_request", {}, pr.merge), "invalid_commit_id", "payload without a pull request");
  assertFull(ci(root, "pull_request", prPayload({ base: "main", head: pr.head }), pr.merge), "invalid_commit_id", "a branch name instead of a commit id");
  assertFull(ci(root, "pull_request", prPayload({ base: "f".repeat(40), head: pr.head }), pr.merge), "unresolvable_commit", "unknown base commit");
  assertFull(classify(root, ["--ci"], { GITHUB_EVENT_NAME: "pull_request", GITHUB_SHA: pr.merge, GITHUB_EVENT_PATH: join(root, "absent.json") }), "event_unreadable", "event file missing");
  assertFull(classify(root, ["--ci"], { GITHUB_EVENT_NAME: "pull_request", GITHUB_SHA: pr.merge }), "event_unreadable", "event path unset");
  assertFull(ci(root, "workflow_dispatch", {}, pr.merge), "unrecognized_event", "other event");
});

// verifies: B-149ac50f
test("a pull request with mixed changes or an adopter destination keeps the full suite", () => {
  const mixed = repository();
  const mixedPr = pullRequest(mixed, (repo) => { write(repo, PLAN, "edited\n"); write(repo, "src/app.mjs", "code\n"); });
  assertFull(ci(mixed, "pull_request", prPayload(mixedPr), mixedPr.merge), "non_metadata_path", "mixed");

  const adopter = repository({ marker: null });
  const adopterPr = pullRequest(adopter, (repo) => write(repo, PLAN, "edited\n"));
  assertFull(ci(adopter, "pull_request", prPayload(adopterPr), adopterPr.merge), "marker_missing", "adopter");

  // An incoming change cannot opt itself in: the destination decides.
  const optIn = repository({ marker: null });
  const optInPr = pullRequest(optIn, (repo) => { write(repo, ".gdd-source.json", MARKER); write(repo, PLAN, "edited\n"); });
  assertFull(ci(optIn, "pull_request", prPayload(optInPr), optInPr.merge), "marker_missing", "incoming marker");
});

// verifies: B-149ac50f
test("a main push reports the metadata-only route only for a complete range of records at the checkout", () => {
  const root = repository();
  const before = git(root, "rev-parse", "HEAD");
  write(root, IDEA, "{}\n");
  commitAll(root);
  write(root, PLAN, "edited\n");
  const after_ = commitAll(root);
  const report = ci(root, "push", { before, after: after_ }, after_);
  assertMetadata(report, "multi-commit records");
  assert.equal(report.paths, 2);
  assert.deepEqual(report.comparison, { kind: "push", from: before, to: after_ });

  const emptyRange = ci(root, "push", { before: after_, after: after_ }, after_);
  assertFull(emptyRange, "empty_comparison", "no change");
});

// verifies: B-149ac50f
test("a main push with code in any commit, no baseline or a rewritten history keeps the full suite", () => {
  const multi = repository();
  const before = git(multi, "rev-parse", "HEAD");
  write(multi, "src/app.mjs", "code\n");
  commitAll(multi);
  write(multi, IDEA, "{}\n");
  const tip = commitAll(multi);
  assertFull(ci(multi, "push", { before, after: tip }, tip), "non_metadata_path", "code in an earlier commit of the push");

  // The tip alone touches only a record, so HEAD~1 would wrongly qualify it.
  assertFull(ci(multi, "push", { before: ZERO, after: tip }, tip), "no_baseline", "zero before");
  assertFull(ci(multi, "push", { after: tip }, tip), "invalid_commit_id", "absent before");
  assertFull(ci(multi, "push", { before: "e".repeat(40), after: tip }, tip), "unresolvable_commit", "before not in history");
  assertFull(ci(multi, "push", { before, after: before }, tip), "not_a_merge_or_checkout_mismatch", "after is not GITHUB_SHA");
  assertFull(ci(multi, "push", { before, after: tip }, before), "not_a_merge_or_checkout_mismatch", "GITHUB_SHA is not the checkout");

  const rewritten = repository();
  const seed = git(rewritten, "rev-parse", "HEAD");
  write(rewritten, IDEA, "{}\n");
  const abandoned = commitAll(rewritten);
  git(rewritten, "reset", "-q", "--hard", seed);
  write(rewritten, PLAN, "edited\n");
  const forced = commitAll(rewritten);
  assertFull(ci(rewritten, "push", { before: abandoned, after: forced }, forced), "history_rewritten", "forced push");

  const adopter = repository({ marker: null });
  const adopterBefore = git(adopter, "rev-parse", "HEAD");
  write(adopter, IDEA, "{}\n");
  const adopterTip = commitAll(adopter);
  assertFull(ci(adopter, "push", { before: adopterBefore, after: adopterTip }, adopterTip), "marker_missing", "adopter push");
});

// verifies: B-149ac50f
test("repository validation still fails an invalid record on the metadata-only route", () => {
  for (const broken of [".gdd/goals/GOAL-2026-11-broken/goal.json", ".gdd/behaviors/B-00000002.json"]) {
    const root = repository();
    // The shared seeds are not valid records, so they would fail validation with or without the change.
    git(root, "rm", "-q", BEHAVIOR, IDEA, JOURNAL, ".gdd/models.json", "src/app.mjs");
    commitAll(root, "only valid records");
    const validate = () => spawnSync(process.execPath, [join(CONTROLLER, "validators/validate.mjs"), "--process-root", CONTROLLER, "--workspace", root, "--ci", "--all", "--allow-empty"], { cwd: root, encoding: "utf8", env: gitEnv() });
    const baseline = validate();
    assert.equal(baseline.status, 0, `${broken}: the fixture must validate before the invalid record arrives: ${baseline.stdout}${baseline.stderr}`);
    write(root, broken, "{ not json\n");
    git(root, "add", "-A");
    assertMetadata(staged(root), `${broken} is still a record`);
    const run = validate();
    assert.notEqual(run.status, 0, `${broken}: ${run.stdout}${run.stderr}`);
    assert.ok(`${run.stdout}${run.stderr}`.replace(/\\/g, "/").includes(broken), `${broken} is not what failed: ${run.stdout}${run.stderr}`);
  }
});

/** Every step of the workflow with its `id`, `if`, and joined `run` text, in order. */
function workflowSteps() {
  const lines = readFileSync(WORKFLOW, "utf8").split(/\r?\n/);
  const steps = [];
  for (let index = 0; index < lines.length; index += 1) {
    const named = /^(\s*)- name: (.*)$/.exec(lines[index]);
    if (!named) continue;
    const indent = named[1].length + 2;
    const step = { name: named[2], run: "" };
    for (let at = index + 1; at < lines.length; at += 1) {
      const line = lines[at];
      if (line.trim() && line.length - line.trimStart().length < indent) break;
      const key = /^\s*(id|if|run): ?(.*)$/.exec(line);
      if (key && line.length - line.trimStart().length === indent) {
        if (key[1] !== "run") step[key[1]] = key[2];
        else if (key[2] !== "|") step.run = key[2];
      } else if (line.length - line.trimStart().length > indent && /^\s*run: \|$/.test(lines.slice(index + 1, at).findLast((row) => /^\s*\w[\w-]*:/.test(row) && row.length - row.trimStart().length === indent) ?? "")) {
        step.run += `${line.trim()}\n`;
      }
    }
    steps.push(step);
  }
  return steps;
}

const SCOPE_STEP = "Decide whether this change needs the full suite";
const SUITE_STEP = "Exercise the controller";

// verifies: B-149ac50f
test("the workflow keeps validation and surface checks unconditional and skips only the suite, and only on the metadata-only route", () => {
  const steps = workflowSteps();
  const named = (name) => {
    const step = steps.find((row) => row.name === name);
    assert.ok(step, `no step named ${name}`);
    return step;
  };
  const validate = named("Validate process and goal state");
  const surfaces = named("Surfaces must match the interface source");
  const scope = named(SCOPE_STEP);
  const suite = named(SUITE_STEP);
  assert.equal(validate.if, undefined);
  assert.equal(surfaces.if, undefined);
  assert.equal(scope.if, undefined);
  assert.match(validate.run, /validators\/validate\.mjs --process-root \.gdd-controller --workspace \. --ci --all --allow-empty/);
  assert.match(surfaces.run, /gdd\.mjs surfaces check/);
  assert.equal(scope.id, "scope");
  assert.match(scope.run, /scripts\/classify-metadata-change\.mjs --ci/);
  // Anything but the exact route, including no output at all, still runs the suite.
  assert.equal(suite.if, "${{ steps.scope.outputs.route != 'metadata-only' }}");
  assert.match(suite.run, /node --test \.gdd-controller\/validators\/\*\.test\.mjs/);
  const order = [validate, surfaces, scope, suite].map((step) => steps.indexOf(step));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

// verifies: B-d1267c0b
test("the required job, its permissions and the pull-request close-check are unchanged", () => {
  const text = readFileSync(WORKFLOW, "utf8").replace(/\r\n/g, "\n");
  assert.match(text, /^jobs:\n(?:\s*#.*\n)*  gdd-process:\n/m);
  assert.match(text, /^permissions:\n  contents: read\n/m);
  const close = workflowSteps().find((step) => step.name === "The goal on the branch must pass close-check");
  assert.equal(close.if, "${{ !cancelled() && github.event_name == 'pull_request' }}");
  assert.match(close.run, /close-check --head "\$HEAD_SHA" --branch "\$HEAD_REF" --source ci/);
  assert.match(close.run, /close-check --head "\$HEAD_SHA" --source ci/);
});

// verifies: B-149ac50f
test("the workflow step publishes the route for a metadata-only merge, a mixed merge and an adopter", () => {
  const scope = workflowSteps().find((step) => step.name === SCOPE_STEP);
  assert.ok(scope, `no step named ${SCOPE_STEP}`);
  const runStep = (root, pr) => {
    symlinkSync(CONTROLLER, join(root, ".gdd-controller"), process.platform === "win32" ? "junction" : "dir");
    const output = join(fixtureDir("gdd-metadata-output-"), "out");
    writeFileSync(output, "");
    const run = spawnSync(process.platform === "win32" ? windowsGitBash() : "bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", scope.run], {
      cwd: root,
      encoding: "utf8",
      env: { ...gitEnv(), ...ciEnv(root, "pull_request", prPayload(pr), pr.merge), GITHUB_OUTPUT: output },
    });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    return { report: JSON.parse(run.stdout), output: readFileSync(output, "utf8") };
  };
  const records = repository();
  const onlyRecords = runStep(records, pullRequest(records, (repo) => write(repo, PLAN, "edited\n")));
  assertMetadata(onlyRecords.report);
  assert.match(onlyRecords.output, /^route=metadata-only$/m);
  assert.match(onlyRecords.report.message, /full suite does not run/i);

  const mixed = repository();
  const mixedRun = runStep(mixed, pullRequest(mixed, (repo) => write(repo, "src/app.mjs", "code\n")));
  assertFull(mixedRun.report, "non_metadata_path");
  assert.match(mixedRun.output, /^route=full-suite$/m);
  assert.match(mixedRun.output, /^reason=non_metadata_path$/m);
  assert.match(mixedRun.report.message, /full suite runs/i);

  const adopter = repository({ marker: null });
  const adopterRun = runStep(adopter, pullRequest(adopter, (repo) => write(repo, PLAN, "edited\n")));
  assertFull(adopterRun.report, "marker_missing");
  assert.match(adopterRun.output, /^route=full-suite$/m);
});

// verifies: B-149ac50f
test("the history restore step passes where the bundle is absent and still imports or fails where it is present", () => {
  const restore = workflowSteps().find((step) => step.name === "Restore original certification commit identities");
  assert.ok(restore, "no step named Restore original certification commit identities");
  const bash = process.platform === "win32" ? windowsGitBash() : "bash";
  const BUNDLE = "docs/history/gdd-16-original-history.bundle";
  const runRestore = (root) => spawnSync(bash, ["--noprofile", "--norc", "-eo", "pipefail", "-c", restore.run], { cwd: root, encoding: "utf8", env: gitEnv() });
  const archived = (root) => spawnSync("git", ["rev-parse", "--verify", "--quiet", "refs/archive/gdd-16-original"], { cwd: root, encoding: "utf8", env: gitEnv() });

  const adopter = repository({ marker: null });
  const absent = runRestore(adopter);
  assert.equal(absent.status, 0, absent.stdout + absent.stderr);
  assert.notEqual(archived(adopter).status, 0, "nothing is restored without a bundle");

  const source = repository();
  const origin = git(source, "rev-parse", "HEAD");
  mkdirSync(dirname(join(source, BUNDLE)), { recursive: true });
  git(source, "bundle", "create", join(source, BUNDLE), "main");
  git(source, "update-ref", "-d", "refs/archive/gdd-16-original");
  const present = runRestore(source);
  assert.equal(present.status, 0, present.stdout + present.stderr);
  assert.equal(archived(source).stdout.trim(), origin);

  const corrupt = repository();
  write(corrupt, BUNDLE, "not a bundle\n");
  const refused = runRestore(corrupt);
  assert.notEqual(refused.status, 0, "a bundle that is present but unreadable still fails the job");
});

// verifies: B-7d9f2961
test("the process-source instructions keep the suite out of the checks before committing, and adopters keep their guidance", () => {
  const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const section = (text, from, to) => {
    const start = text.indexOf(from);
    assert.ok(start >= 0, `no section starting ${from}`);
    const end = text.indexOf(to, start);
    assert.ok(end > start, `no section end ${to}`);
    return text.slice(start, end);
  };
  const PROCESS_SOURCE = "**`process_source` —";
  const END = "This file is generated from";
  const source = read(".gdd-controller/interfaces/instructions.md");
  const local = section(source, PROCESS_SOURCE, END);
  const command = local.match(/Before committing[^]*?```bash\n([^]*?)```/)?.[1] ?? "";
  assert.match(command, /\.\/gdd surfaces check/);
  assert.match(command, /validators\/validate\.mjs --process-root \.gdd-controller --workspace \. --ci --all --allow-empty/);
  // A coding agent never starts the suite to commit, so it needs no route report; CI classifies for itself.
  assert.doesNotMatch(command, /classify-metadata-change/);
  assert.doesNotMatch(command, /node --test/);
  const after = local.slice(local.indexOf(command) + command.length);
  assert.doesNotMatch(after, /node --test/);
  assert.match(after, /CI may run its own checks independently/);
  const adopter = section(source, "**This is an `adopter` repository.**", PROCESS_SOURCE);
  assert.doesNotMatch(adopter, /classify-metadata-change|metadata-only/);
  for (const surface of ["CLAUDE.md", "AGENTS.md", ".github/copilot-instructions.md"]) {
    assert.ok(read(surface).includes(local), `${surface} does not carry the process-source section`);
  }
});

// verifies: B-149ac50f, B-e66944f0
test("the workflow defaults to bash for Windows runners and bounds Windows validator concurrency to 8", () => {
  const text = readFileSync(WORKFLOW, "utf8").replace(/\r\n/g, "\n");
  assert.match(text, /^  gdd-process:\n(?:[ \t]+#.*\n)*[ \t]+runs-on:.*\n[ \t]+defaults:\n[ \t]+run:\n[ \t]+shell: bash\n/m);
  const suite = workflowSteps().find((step) => step.name === SUITE_STEP);
  assert.ok(suite, `no step named ${SUITE_STEP}`);
  assert.equal(suite.if, "${{ steps.scope.outputs.route != 'metadata-only' }}");
  assert.match(suite.run, /if \[ "\$\{\{ runner\.os \}\}" = "Windows" \]; then\nnode --test --test-concurrency=8 \.gdd-controller\/validators\/\*\.test\.mjs\nelse\nnode --test \.gdd-controller\/validators\/\*\.test\.mjs\nfi/);
});
