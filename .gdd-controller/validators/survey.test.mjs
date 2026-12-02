// Process designer: Rodney Willis
//
// Coverage for `gdd survey`. Every fixture workspace here is self-contained —
// no test depends on a sibling repository existing on the machine running it.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { repoKind } from "../lib/bundle.mjs";
import { fingerprintController, runProbes } from "../lib/survey.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function gdd(args) {
  const result = spawnSync(process.execPath, [controller, "--now", "2026-08-25T12:00:00Z", ...args], { encoding: "utf8" });
  return { ...JSON.parse(result.stdout), status: result.status };
}

function gddText(args) {
  return spawnSync(process.execPath, [controller, "--now", "2026-08-25T12:00:00Z", ...args], { encoding: "utf8" });
}

function write(path, content) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

/**
 * A minimal but real fixture: its own `.gdd` state and a controller file that
 * is just enough text for the capability probes to answer against, never
 * executed. `distinctiveToken` seeds every prose field with something that
 * would be unmistakable in output, for the CON-0002 boundary test.
 */
function fixtureWorkspace({ withControllerFeature = false, prose = "ZZPROSE" } = {}) {
  const root = fixtureDir("gdd-survey-fixture-");
  mkdirSync(join(root, ".gdd/goals/GOAL-2026-08-alpha"), { recursive: true });
  mkdirSync(join(root, ".gdd/behaviors"), { recursive: true });
  mkdirSync(join(root, ".gdd/plans"), { recursive: true });
  mkdirSync(join(root, ".gdd/ideas/IDEA-2026-08-beta"), { recursive: true });
  mkdirSync(join(root, ".gdd-controller/lib"), { recursive: true });

  write(join(root, ".gdd/goals/GOAL-2026-08-alpha/goal.json"), JSON.stringify({
    id: "GOAL-2026-08-alpha", status: "satisfied",
    outcome: `${prose}-OUTCOME never leaves this workspace`,
    created_at: "2026-08-01T00:00:00Z", updated_at: "2026-08-20T00:00:00Z",
  }));
  write(join(root, ".gdd/goals/GOAL-2026-08-alpha/graph.json"), JSON.stringify({
    nodes: [
      { id: "SC-0001", type: "success_criterion", status: "verified" },
      { id: "EVD-0001", type: "evidence", status: "verified", attributes: { kind: "test", summary: `${prose}-EVIDENCE` } },
      { id: "EVD-0002", type: "evidence", status: "verified", attributes: { kind: "independent_review" } },
      { id: "FIND-0001", type: "finding", status: "pending", attributes: { blocking: true, summary: `${prose}-FINDING` } },
      { id: "FIND-0002", type: "finding", status: "resolved", attributes: { blocking: false } },
    ],
  }));
  write(join(root, ".gdd/behaviors/B-aaaaaaaa.json"), JSON.stringify({
    id: "B-aaaaaaaa", status: "active", statement: `${prose}-STATEMENT`, group: ["Core"],
  }));
  write(join(root, ".gdd/behaviors/B-bbbbbbbb.json"), JSON.stringify({
    id: "B-bbbbbbbb", status: "active", statement: "irrelevant", group: ["Core"],
    defect: { report: `${prose}-DEFECT-REPORT` },
  }));
  write(join(root, ".gdd/plans/2026-08-thing.md"),
    `Plan: ${prose}-Thing\n===\n\n> Status: Converted\n> Goal: GOAL-2026-08-alpha\n\n## Concept\n${prose}-NEED\n`);
  write(join(root, ".gdd/ideas/IDEA-2026-08-beta/idea.json"), JSON.stringify({
    id: "IDEA-2026-08-beta", status: "open", need: `${prose}-IDEA-NEED`,
  }));

  const transitions = `
export const GOAL_TERMINAL = ["satisfied", "accepted", "cancelled", "migrated"];
export const FINDING_CLOSED = ["resolved", "waived", "superseded"];
export const NODE_KINDS = {
  goal: { prefix: null },
  success_criterion: { prefix: "SC" },
  constraint: { prefix: "CON" },
  finding: { prefix: "FIND" },
  evidence: { prefix: "EVD" },
  work_item: { prefix: "WORK" },
  source_change: { prefix: "SRC" },
  risk: { prefix: "RISK" },
};
`;
  write(join(root, ".gdd-controller/lib/transitions.mjs"), transitions);
  const gddSource = withControllerFeature
    ? 'function recordSourceChange() {}\nfunction reversalPlan() {}\nfunction canonicalTarget() {}\n'
      + 'function partitionRecordedPaths() {}\nfunction bindBehaviorCallouts() {}\n'
      + 'define("plan emit", () => {});\nconst x = "without-constraint";\nfunction behaviorReportDefect() { "behavior report-defect"; }\n'
    : '// stub controller with no advanced capabilities\n';
  write(join(root, ".gdd-controller/gdd.mjs"), gddSource);
  write(join(root, ".gdd-controller/lib/audit.mjs"), withControllerFeature ? "accept_or_refuse" : "// no queue here");
  write(join(root, ".gdd-controller/lib/staleness.mjs"), withControllerFeature ? "export function staleFlag() {}" : "// no staleFlag here");
  write(join(root, ".gdd-controller/lib/ideastore.mjs"), withControllerFeature ? "refs/gdd/ideas/" : "// filesystem only, no refs/gdd/ideas/ here");

  return root;
}

/** Every file's bytes, keyed by relative path — proof that nothing changed. */
function snapshotTree(root) {
  const seen = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else seen.set(relative(root, full), readFileSync(full).toString("base64"));
    }
  };
  walk(root);
  return seen;
}

// verifies: B-9d66e1a0
test("a workspace is read: fingerprint and probes come back, matching a controller with the feature and one without", () => {
  const withFeature = fixtureWorkspace({ withControllerFeature: true });
  const withoutFeature = fixtureWorkspace({ withControllerFeature: false });
  try {
    const result = gdd(["survey", "--workspace", withFeature, "--json"]);
    assert.equal(result.ok, true, JSON.stringify(result));
    const entry = result.workspaces[0];
    assert.equal(entry.readable, true);
    assert.equal(typeof entry.controller.fingerprint, "string");
    assert.equal(entry.controller.fingerprint.length, 64);
    assert.equal(entry.probes.source_change_recording.found, true);
    assert.equal(entry.probes.accept_or_refuse.found, true);

    const bare = gdd(["survey", "--workspace", withoutFeature, "--json"]);
    const bareEntry = bare.workspaces[0];
    assert.equal(bareEntry.probes.source_change_recording.found, false);
    assert.equal(bareEntry.probes.accept_or_refuse.found, false);
    // Different controller bytes, different fingerprint.
    assert.notEqual(bareEntry.controller.fingerprint, entry.controller.fingerprint);
  } finally {
    rmSync(withFeature, { recursive: true, force: true });
    rmSync(withoutFeature, { recursive: true, force: true });
  }
});

// verifies: B-0d53ce6a
test("counts match what the fixture actually holds", () => {
  const root = fixtureWorkspace({ withControllerFeature: true });
  try {
    const result = gdd(["survey", "--workspace", root, "--json"]);
    const r = result.workspaces[0].readings;
    assert.equal(r.goals.total, 1);
    assert.deepEqual(r.goals.by_status, { satisfied: 1 });
    assert.equal(r.goals.terminal, 1);
    assert.equal(r.behaviors.total, 2);
    assert.equal(r.behaviors.carrying_defect, 1);
    assert.equal(r.plans.total, 1);
    assert.deepEqual(r.plans.by_status, { Converted: 1 });
    assert.equal(r.ideas.total, 1);
    assert.equal(r.evidence.total, 2);
    assert.equal(r.evidence.independent, 1);
    assert.equal(r.findings.total, 2);
    assert.equal(r.findings.open, 1);
    assert.equal(r.findings.blocking_open, 1);
    assert.equal(r.findings.open_on_terminal_goals, 1);
    assert.equal(r.findings.blocking_open_on_terminal_goals, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// verifies: B-9d66e1a0
test("a missing capability reports unavailable, never a count", () => {
  const root = fixtureWorkspace({ withControllerFeature: false });
  try {
    const result = gdd(["survey", "--workspace", root, "--json"]);
    const r = result.workspaces[0].readings;
    assert.deepEqual(r.goals.acceptance_queue, { unavailable: true, reason: "lacks accept_or_refuse", probe: "accept_or_refuse" });
    assert.equal(r.node_types.unavailable_slots.source_change, "lacks source_change_recording");
    assert.equal(r.node_types.never_written.includes("source_change"), false);

    const text = gddText(["survey", "--workspace", root]).stdout;
    assert.match(text, /acceptance queue\s+n\/a \(lacks accept_or_refuse\)/);
    assert.doesNotMatch(text, /acceptance queue\s+0\b/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// verifies: B-03ed35d2
test("a version-dependent reading is never aggregated across differing controller fingerprints", () => {
  const a = fixtureWorkspace({ withControllerFeature: false });
  const b = fixtureWorkspace({ withControllerFeature: true });
  try {
    const result = gdd(["survey", "--workspace", a, "--workspace", b, "--json"]);
    assert.equal(result.portfolio.version_dependent.aggregated, false);
    assert.equal(result.portfolio.version_dependent.fingerprints.length, 2);
    for (const key of ["goals_terminal", "findings_open", "findings_blocking_open"]) {
      assert.equal(key in result.portfolio.version_dependent, false, `${key} must not appear when versions differ`);
    }
    assert.deepEqual(result.portfolio.version_dependent.withheld.sort(),
      ["findings.blocking_open_on_terminal_goals", "findings.blocking_open", "findings.open", "findings.open_on_terminal_goals", "goals.acceptance_queue", "goals.terminal"].sort());
    // Version-independent readings still sum, because they do not depend on
    // what a status means in either controller.
    assert.equal(result.portfolio.version_independent.goals, 2);
    assert.equal(result.portfolio.version_independent.behaviors, 4);
  } finally {
    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  }
});

// verifies: B-03ed35d2
test("two workspaces on the identical controller are aggregated, and node types never written is the true intersection", () => {
  const a = fixtureWorkspace({ withControllerFeature: false, prose: "AAA" });
  const b = fixtureWorkspace({ withControllerFeature: false, prose: "BBB" });
  try {
    const result = gdd(["survey", "--workspace", a, "--workspace", b, "--json"]);
    assert.equal(result.portfolio.version_dependent.aggregated, true);
    assert.equal(result.portfolio.version_dependent.goals_terminal, 2);
    assert.equal(result.portfolio.version_dependent.findings_open, 2);
    assert.equal(result.portfolio.version_independent.node_types_never_written.value.includes("risk"), true);
  } finally {
    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  }
});

// verifies: B-480872f6
test("a bad path is reported unreadable and the run continues; a run reading none refuses nothing_surveyed", () => {
  const good = fixtureWorkspace({ withControllerFeature: false });
  try {
    const mixed = gdd(["survey", "--workspace", good, "--workspace", "/no/such/path/at/all", "--json"]);
    assert.equal(mixed.ok, true, JSON.stringify(mixed));
    assert.equal(mixed.read, 1);
    assert.equal(mixed.unreadable, 1);
    const bad = mixed.workspaces.find((entry) => !entry.readable);
    assert.equal(bad.reason, "path_absent");

    const empty = fixtureDir("gdd-survey-empty-");
    const notGdd = gdd(["survey", "--workspace", empty, "--json"]);
    assert.equal(notGdd.ok, false, JSON.stringify(notGdd));
    assert.equal(notGdd.code, "nothing_surveyed");
    rmSync(empty, { recursive: true, force: true });

    const notDir = fixtureDir("gdd-survey-file-");
    const filePath = join(notDir, "plain.txt");
    writeFileSync(filePath, "hello");
    const fileResult = gdd(["survey", "--workspace", filePath, "--json"]);
    assert.equal(fileResult.code, "nothing_surveyed");
    assert.equal(fileResult.details.unreadable[0].reason, "not_a_directory");
    rmSync(notDir, { recursive: true, force: true });
  } finally {
    rmSync(good, { recursive: true, force: true });
  }
});

// verifies: B-0d53ce6a, B-9d66e1a0
test("a workspace with no controller still reports version-independent counts, with every probe and version-dependent reading withheld", () => {
  const root = fixtureWorkspace({ withControllerFeature: false });
  rmSync(join(root, ".gdd-controller"), { recursive: true, force: true });
  try {
    const result = gdd(["survey", "--workspace", root, "--json"]);
    const entry = result.workspaces[0];
    assert.equal(entry.readable, true);
    assert.equal(entry.controller.present, false);
    assert.equal(entry.readings.goals.total, 1);
    assert.deepEqual(entry.readings.goals.acceptance_queue, { unavailable: true, reason: "controller absent" });
    // ideas.ref_backed must use the same controller-absent gate as acceptance_queue
    // — not fall through gateFor(empty probes) to a plain numeric ref count.
    assert.deepEqual(entry.readings.ideas.ref_backed, { unavailable: true, reason: "controller absent" });
    assert.equal(entry.definitions.readable, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// verifies: B-9a0fa516
test("no title, need, outcome, statement, finding summary, or defect report from a surveyed workspace appears in the output, in either mode", () => {
  const root = fixtureWorkspace({ withControllerFeature: true, prose: "ZZPROSE7f3a" });
  try {
    const jsonOut = gddText(["survey", "--workspace", root, "--json"]).stdout;
    const textOut = gddText(["survey", "--workspace", root]).stdout;
    for (const forbidden of ["ZZPROSE7f3a-OUTCOME", "ZZPROSE7f3a-EVIDENCE", "ZZPROSE7f3a-FINDING", "ZZPROSE7f3a-STATEMENT", "ZZPROSE7f3a-DEFECT-REPORT", "ZZPROSE7f3a-NEED", "ZZPROSE7f3a-IDEA-NEED", "ZZPROSE7f3a-Thing"]) {
      assert.equal(jsonOut.includes(forbidden), false, `JSON output leaked: ${forbidden}`);
      assert.equal(textOut.includes(forbidden), false, `text output leaked: ${forbidden}`);
    }
    // The bare prose token itself must not appear either — catches a field
    // that only echoes half of a forbidden string.
    assert.equal(jsonOut.includes("ZZPROSE7f3a"), false);
    assert.equal(textOut.includes("ZZPROSE7f3a"), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// verifies: B-0d53ce6a
test("a survey writes nothing anywhere: the surveyed workspace and this repository are byte-identical before and after", () => {
  const root = fixtureWorkspace({ withControllerFeature: true });
  const controllerRoot = fileURLToPath(new URL("..", import.meta.url));
  try {
    const beforeFixture = snapshotTree(root);
    const beforeController = snapshotTree(controllerRoot);
    const result = gdd(["survey", "--workspace", root, "--json"]);
    assert.equal(result.ok, true, JSON.stringify(result));
    const afterFixture = snapshotTree(root);
    const afterController = snapshotTree(controllerRoot);
    assert.deepEqual(afterFixture, beforeFixture);
    assert.deepEqual(afterController, beforeController);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// verifies: B-0af3f1c9
test("in text mode, controller fingerprint and probes render before any reading, for every workspace block", () => {
  const root = fixtureWorkspace({ withControllerFeature: true });
  try {
    const text = gddText(["survey", "--workspace", root]).stdout;
    const ruleIndex = text.indexOf("─".repeat(10));
    assert.notEqual(ruleIndex, -1, "expected the rule separating probes from readings");
    const fingerprintIndex = text.indexOf("sha256");
    const probeIndex = text.indexOf("accept_or_refuse");
    const readingsIndex = text.indexOf("readings");
    assert.ok(fingerprintIndex < ruleIndex, "fingerprint must render before the rule");
    assert.ok(probeIndex < ruleIndex, "probes must render before the rule");
    assert.ok(readingsIndex > ruleIndex, "readings must render after the rule");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// verifies: B-622eaf46
test("duplicate workspace paths are deduped and reported, not surveyed twice", () => {
  const root = fixtureWorkspace({ withControllerFeature: false });
  try {
    const result = gdd(["survey", "--workspace", root, "--workspace", root, "--json"]);
    assert.equal(result.requested, 1);
    assert.equal(result.duplicates_ignored, 1);
    assert.equal(result.workspaces.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// verifies: B-0d53ce6a
test("survey never modifies the active workspace context despite --workspace also being the global flag", () => {
  const active = fixtureDir("gdd-survey-active-");
  const target = fixtureWorkspace({ withControllerFeature: false });
  try {
    // The global --workspace resolves to the LAST value (the survey target),
    // which is fine only because the handler never reads context.workspace.
    const result = spawnSync(process.execPath, [controller, "--now", "2026-08-25T12:00:00Z",
      "survey", "--workspace", active, "--workspace", target, "--json"], { encoding: "utf8" });
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.ok, true, result.stdout);
    // Nothing was created in the incidental "active" directory.
    assert.equal(readdirSync(active).length, 0);
  } finally {
    rmSync(active, { recursive: true, force: true });
    rmSync(target, { recursive: true, force: true });
  }
});

/**
 * Independent review (Grok) found four correctness gaps in what the tests
 * above did not exercise. Each is reproduced here against the implementation
 * it was found in, then closed.
 */

// verifies: B-9705dd84
test("a goal.json or graph.json that parses but is the wrong shape is unreadable, not a crash", () => {
  const root = fixtureWorkspace({ withControllerFeature: false });
  try {
    mkdirSync(join(root, ".gdd/goals/GOAL-2026-08-bad-null"), { recursive: true });
    write(join(root, ".gdd/goals/GOAL-2026-08-bad-null/goal.json"), "null");
    write(join(root, ".gdd/goals/GOAL-2026-08-bad-null/graph.json"), '{"nodes":{"x":1}}');
    const result = gdd(["survey", "--workspace", root, "--json"]);
    assert.equal(result.ok, true, JSON.stringify(result));
    const r = result.workspaces[0].readings;
    // The one good goal from the base fixture still reads; the malformed one
    // counts to unreadable rather than aborting the whole workspace.
    assert.equal(r.goals.total, 2);
    assert.equal(r.goals.unreadable, 1);
    assert.equal(r.goals.by_status.satisfied, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// verifies: B-622eaf46
test("--workspace values naming the same directory through different spellings are deduped", () => {
  // A machine-specific coincidence (/tmp being a symlink to /private/tmp) is
  // not something to depend on for this — the surrounding directory a real
  // symlink is built here, so the test proves the same thing deterministically
  // on any machine.
  const parent = fixtureDir("gdd-survey-dedup-");
  const real = join(parent, "real");
  const viaLink = join(parent, "alias");
  try {
    const fixture = fixtureWorkspace({ withControllerFeature: false });
    rmSync(parent, { recursive: true, force: true });
    mkdirSync(parent, { recursive: true });
    renameSync(fixture, real);
    symlinkSync(real, viaLink, process.platform === "win32" ? "junction" : "dir");

    const result = gdd(["survey", "--workspace", real, "--workspace", viaLink, "--json"]);
    assert.equal(result.requested, 1, `expected the two spellings to dedupe: ${JSON.stringify(result)}`);
    assert.equal(result.duplicates_ignored, 1);
    assert.equal(result.portfolio.version_independent.goals, 1);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

// verifies: B-963b5460
test("evidence kinds are read from the surveyed controller's own declaration", () => {
  const root = fixtureWorkspace({ withControllerFeature: false });
  try {
    write(join(root, ".gdd-controller/lib/transitions.mjs"),
      readFileSync(join(root, ".gdd-controller/lib/transitions.mjs"), "utf8")
        + '\nexport const EVIDENCE_KINDS = ["test", "independent_review"];\n');
    // The fixture's own graph.json records an evidence node of kind "test" and
    // one of kind "independent_review" — both declared — so unknown_kind stays
    // zero here; a kind outside the declared set is what would increment it.
    const result = gdd(["survey", "--workspace", root, "--json"]);
    const r = result.workspaces[0].readings.evidence;
    assert.equal(r.unknown_kind, 0);

    mkdirSync(join(root, ".gdd/goals/GOAL-2026-08-alpha"), { recursive: true });
    const graph = JSON.parse(readFileSync(join(root, ".gdd/goals/GOAL-2026-08-alpha/graph.json"), "utf8"));
    graph.nodes.push({ id: "EVD-0003", type: "evidence", status: "verified", attributes: { kind: "recovery" } });
    write(join(root, ".gdd/goals/GOAL-2026-08-alpha/graph.json"), JSON.stringify(graph));
    const withUnknown = gdd(["survey", "--workspace", root, "--json"]);
    assert.equal(withUnknown.workspaces[0].readings.evidence.unknown_kind, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// verifies: B-9d66e1a0
test("a probe-gated reading that was never wired is not silently dead: plans.emitting_multiple_goals honours its own gate", () => {
  const root = fixtureWorkspace({ withControllerFeature: false });
  try {
    write(join(root, ".gdd/plans/2026-08-two-goals.md"),
      "Plan: Two\n===\n\n> Status: Converted\n> Goals: GOAL-2026-08-a, GOAL-2026-08-b\n\n## Concept\nx\n");
    const bare = gdd(["survey", "--workspace", root, "--json"]);
    // plan_stream_emit is absent on the bare stub, so the reading it gates
    // must be withheld — not a real count computed from a probe that failed.
    assert.deepEqual(bare.workspaces[0].readings.plans.emitting_multiple_goals,
      { unavailable: true, reason: "lacks plan_stream_emit", probe: "plan_stream_emit" });

    const withFeature = fixtureWorkspace({ withControllerFeature: true });
    write(join(withFeature, ".gdd/plans/2026-08-two-goals.md"),
      "Plan: Two\n===\n\n> Status: Converted\n> Goals: GOAL-2026-08-a, GOAL-2026-08-b\n\n## Concept\nx\n");
    const full = gdd(["survey", "--workspace", withFeature, "--json"]);
    assert.equal(full.workspaces[0].readings.plans.emitting_multiple_goals, 1);
    rmSync(withFeature, { recursive: true, force: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// verifies: B-03ed35d2, B-9d66e1a0
test("survey supports legacy single-file, empty commands/, split commands/*.mjs, and broken command-file withholding", () => {
  const legacy = fixtureWorkspace({ withControllerFeature: true });
  const emptyCmds = fixtureWorkspace({ withControllerFeature: true });
  const split = fixtureWorkspace({ withControllerFeature: false });
  const broken = fixtureWorkspace({ withControllerFeature: true });
  try {
    // 1. Legacy single-file vs empty commands/ produces the bit-identical fingerprint.
    mkdirSync(join(emptyCmds, ".gdd-controller/commands"), { recursive: true });
    const legacyFp = fingerprintController(join(legacy, ".gdd-controller"));
    const emptyFp = fingerprintController(join(emptyCmds, ".gdd-controller"));
    assert.ok(legacyFp && emptyFp);
    assert.deepEqual(emptyFp, legacyFp);

    // 2. Split controller: probes naming gdd.mjs find literals in commands/*.mjs,
    //    and fingerprintController covers gdd.mjs + sorted commands/*.mjs.
    write(join(split, ".gdd/plans/2026-08-two-goals.md"),
      "Plan: Two\n===\n\n> Status: Converted\n> Goals: GOAL-2026-08-a, GOAL-2026-08-b\n\n## Concept\nx\n");
    write(join(split, ".gdd-controller/commands/plans.mjs"), 'define("plan emit", () => {});\nconst x = "without-constraint";\nfunction bindBehaviorCallouts() {}\n');
    write(join(split, ".gdd-controller/commands/behaviors.mjs"), 'function behaviorReportDefect() { "behavior report-defect"; }\nfunction partitionRecordedPaths() {}\n');
    write(join(split, ".gdd-controller/commands/goals.mjs"), 'function recordSourceChange() {}\nfunction reversalPlan() {}\nfunction canonicalTarget() {}\n');
    write(join(split, ".gdd-controller/lib/audit.mjs"), "accept_or_refuse");
    write(join(split, ".gdd-controller/lib/staleness.mjs"), "export function staleFlag() {}");
    write(join(split, ".gdd-controller/lib/ideastore.mjs"), "refs/gdd/ideas/");

    const splitFp = fingerprintController(join(split, ".gdd-controller"));
    assert.ok(splitFp);
    assert.notEqual(splitFp.fingerprint, legacyFp.fingerprint);
    assert.ok(splitFp.bytes > 0);
    const splitProbes = runProbes(join(split, ".gdd-controller"));
    assert.equal(splitProbes.plan_stream_emit.found, true);
    assert.equal(splitProbes.behavior_defect_channel.found, true);
    assert.equal(splitProbes.source_change_recording.found, true);

    const splitSurvey = gdd(["survey", "--workspace", split, "--json"]);
    assert.equal(splitSurvey.ok, true, JSON.stringify(splitSurvey));
    assert.equal(splitSurvey.workspaces[0].controller.fingerprint, splitFp.fingerprint);
    assert.equal(splitSurvey.workspaces[0].readings.plans.emitting_multiple_goals, 1);

    // 3. Unreadable commands/*.mjs: fingerprintController returns null (withholding aggregation),
    //    while runProbes skips the unreadable file cleanly and still evaluates readable ones.
    mkdirSync(join(broken, ".gdd-controller/commands"), { recursive: true });
    write(join(broken, ".gdd-controller/commands/ok.mjs"), "// ok\n");
    const linkType = process.platform === "win32" ? "junction" : undefined;
    symlinkSync(process.platform === "win32" ? join(broken, "no-such-unreadable-target") : "/no/such/unreadable/target.mjs", join(broken, ".gdd-controller/commands/broken.mjs"), linkType);
    assert.equal(fingerprintController(join(broken, ".gdd-controller")), null);
    const brokenProbes = runProbes(join(broken, ".gdd-controller"));
    assert.equal(brokenProbes.plan_stream_emit.found, true);

    const brokenSurvey = gdd(["survey", "--workspace", legacy, "--workspace", broken, "--json"]);
    assert.equal(brokenSurvey.ok, true, JSON.stringify(brokenSurvey));
    const brokenEntry = brokenSurvey.workspaces.find((w) => w.path === broken || w.given === broken);
    assert.equal(brokenEntry.controller.fingerprint, null);
    assert.equal(brokenSurvey.portfolio.version_dependent.no_fingerprint.length, 1);
  } finally {
    rmSync(legacy, { recursive: true, force: true });
    rmSync(emptyCmds, { recursive: true, force: true });
    rmSync(split, { recursive: true, force: true });
    rmSync(broken, { recursive: true, force: true });
  }
});

// verifies: B-9d66e1a0, B-03ed35d2
test("survey finds reversal probes moved into lib/reversal.mjs, skips broken lib/reversal.mjs, and matches process-source surveyor_fingerprint", () => {
  const splitLib = fixtureWorkspace({ withControllerFeature: false });
  const brokenLib = fixtureWorkspace({ withControllerFeature: false });
  try {
    write(join(splitLib, ".gdd-controller/lib/reversal.mjs"),
      "function reversalPlan() {}\nfunction canonicalTarget() {}\nfunction partitionRecordedPaths() {}\n");
    const splitProbes = runProbes(join(splitLib, ".gdd-controller"));
    assert.equal(splitProbes.refusal_reversal.found, true);
    assert.equal(splitProbes.changed_path_recording.found, true);

    const linkType = process.platform === "win32" ? "junction" : undefined;
    symlinkSync(process.platform === "win32" ? join(brokenLib, "no-such-unreadable-reversal") : "/no/such/unreadable/reversal.mjs", join(brokenLib, ".gdd-controller/lib/reversal.mjs"), linkType);
    const brokenProbes = runProbes(join(brokenLib, ".gdd-controller"));
    assert.equal(brokenProbes.refusal_reversal.found, false);
    assert.equal(brokenProbes.changed_path_recording.found, false);

    const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
    if (repoKind(repoRoot).kind === "process_source") {
      const live = gdd(["survey", "--workspace", repoRoot, "--json"]);
      assert.equal(live.ok, true, JSON.stringify(live));
      const self = live.workspaces[0];
      assert.equal(self.probes.refusal_reversal.found, true);
      assert.equal(self.probes.changed_path_recording.found, true);
      assert.equal(live.surveyor_fingerprint, self.controller.fingerprint.slice(0, 16));
    }
  } finally {
    rmSync(splitLib, { recursive: true, force: true });
    rmSync(brokenLib, { recursive: true, force: true });
  }
});
