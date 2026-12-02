// Process designer: Rodney Willis
//
// Coverage for `gdd report`: one Markdown report, nine section CSV files and
// metrics.csv for a goal, built only from committed records, read-only for .gdd.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { REPORT_SECTIONS, csvCell, csvText } from "../lib/report.mjs";

delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const NOW = "2026-10-24T12:00:00Z";
const CLOSED = "GOAL-2026-10-report-fixture-closed";
const OLDER = "GOAL-2026-09-report-fixture-older";

function gdd(workspace, args, { cwd = workspace, timeout = undefined } = {}) {
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", NOW, ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8", cwd, timeout });
  return { stdout: result.stdout, stderr: result.stderr, status: result.status, json: (() => { try { return JSON.parse(result.stdout); } catch { return null; } })() };
}

function git(root, ...args) {
  return spawnSync("git", ["-C", root, ...args], { encoding: "utf8" }).stdout;
}

const event = (goalId, n, type, timestamp, payload, actor = "controller") =>
  JSON.stringify({ schema_version: "1.0", id: `EVT-${String(n).padStart(6, "0")}`, goal_id: goalId, type, timestamp, actor, operation_id: `op-${n}`, payload });

function writeJson(path, value) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function behavior(root, id, statement, extra = {}) {
  writeJson(join(root, ".gdd/behaviors", `${id}.json`), {
    schema_version: "1.0", id, statement, status: "active", group: [], applies_to: ["src/app.js"],
    source: { captured_by: "implementation", goal_id: "GOAL-2026-01-somewhere-else" },
    created_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-01T00:00:00Z", ...extra,
  });
}

/**
 * A workspace holding two goals written as committed records: one closed with
 * a preserved behavior, a waiver, a finding, a decision, certification,
 * evidence and close-attempt records; one closed before close-attempt
 * records existed.
 */
function workspace() {
  const root = fixtureDir("gdd-report-");
  git(root, "init", "--quiet");
  git(root, "config", "user.email", "t@example.com");
  git(root, "config", "user.name", "tester");
  const init = gdd(root, ["init"]);
  assert.equal(init.status, 0, init.stdout + init.stderr);
  const goalDir = join(root, ".gdd/goals", CLOSED);
  writeJson(join(goalDir, "goal.json"), {
    schema_version: "1.0", id: CLOSED, title: "Report fixture closed goal", outcome: "A fixture goal the report reads.",
    status: "satisfied", branch: `goal/${CLOSED.toLowerCase()}`, base_commit: null,
    created_at: "2026-10-20T10:00:00Z", updated_at: "2026-10-21T10:00:00Z",
    outcomes: ["O-0000000a"],
    constraints: [{ id: "CON-0001", statement: "Preserved fixture rule", behavior_id: "B-0000000a" }],
    retires: ["B-0000000c"], resolves: ["B-0000000d"],
  });
  writeJson(join(goalDir, "graph.json"), {
    schema_version: "1.0", goal_id: CLOSED, next_sequences: {},
    edges: [],
    nodes: [
      { id: CLOSED, type: "goal", title: "Report fixture closed goal", status: "satisfied", attributes: {} },
      { id: "CON-0001", type: "constraint", title: "Preserved fixture rule", status: "verified", attributes: { statement: "Preserved fixture rule", behavior_id: "B-0000000a" } },
      { id: "EVD-0001", type: "evidence", title: "test pass for CON-0001", status: "verified", created_at: "2026-10-21T09:00:00Z",
        attributes: { kind: "test", verdict: "pass", subject_id: "CON-0001", summary: "=SUM(A1) preserved rule test passes", admissible: true } },
      { id: "EVD-0002", type: "evidence", title: "Coarse whole-suite test run pass", status: "verified", created_at: "2026-10-21T09:30:00Z",
        attributes: { kind: "test_run", mode: "coarse", verdict: "pass", subject_id: CLOSED, commit: "abc123", run_id: "RUN-1", selected_tests: 4, total_tests: 10, passed_behaviors: ["B-0000000a"] } },
      { id: "FIND-0001", type: "finding", title: "A fixture finding, with a comma", status: "resolved", attributes: { classification: "defect", blocking: true } },
      { id: "DEC-0001", type: "decision", title: "Which way?", status: "resolved", attributes: { question: "Which way?" } },
    ],
  });
  writeFileSync(join(goalDir, "events.jsonl"), [
    event(CLOSED, 1, "goal.created", "2026-10-20T10:00:00Z", { title: "Report fixture closed goal", branch: `goal/${CLOSED.toLowerCase()}` }, "tester"),
    event(CLOSED, 2, "finding.recorded", "2026-10-20T11:00:00Z", { node_id: "FIND-0001", classification: "defect", blocking: true }),
    event(CLOSED, 3, "finding.resolved", "2026-10-20T12:00:00Z", { node_id: "FIND-0001", resolution: "fixed in the fixture" }),
    event(CLOSED, 4, "decision.requested", "2026-10-20T13:00:00Z", { node_id: "DEC-0001", trigger: "ambiguity", options: ["left", "right"] }),
    event(CLOSED, 5, "decision.answered", "2026-10-20T14:00:00Z", { node_id: "DEC-0001", choice: "left", answered_by: "Rodney Willis" }),
    event(CLOSED, 6, "evidence.recorded", "2026-10-21T09:00:00Z", { node_id: "EVD-0001", subject_id: "CON-0001", kind: "test", verdict: "pass" }),
    event(CLOSED, 7, "evidence.recorded", "2026-10-21T09:30:00Z", { node_id: "EVD-0002", subject_id: CLOSED, kind: "test_run", verdict: "pass" }),
    event(CLOSED, 8, "certify.started", "2026-10-21T09:40:00Z", { subject_id: CLOSED, round: 1, rung_planned: { provider: "claude", model: "m", reasoning: "low" } }),
    event(CLOSED, 9, "certification.answered", "2026-10-21T09:50:00Z", { subject_id: CLOSED, round: 1, verdict: "PASS", head_commit: "abc123", not_met: [], minor_finding_ids: [], rung: { provider: "claude", model: "m", reasoning: "low" } }),
    event(CLOSED, 10, "goal.satisfied", "2026-10-21T10:00:00Z", {
      head_commit: "abc123", verified_behaviors: ["B-0000000a"], changed: ["src/app.js"],
      unaffected: [{ behavior_id: "B-0000000b", why: "the change touched a different function in that file" }],
      controller_unaffected: ["B-00000011"],
    }),
  ].join("\n") + "\n");
  behavior(root, "B-00000011", "The app keeps a rule whose anchored code is unchanged.");
  behavior(root, "B-0000000a", "The app preserves the fixture rule.");
  behavior(root, "B-0000000b", "The app keeps a waived rule.");
  behavior(root, "B-0000000c", "The app had a retired rule.", { status: "retired", retired: { reason: "gone", at: "2026-10-21T10:00:00Z" } });
  behavior(root, "B-0000000d", "The app now does the fixed thing.");
  behavior(root, "B-0000000e", "The app established a rule here.", { source: { captured_by: "implementation", goal_id: CLOSED } });
  writeJson(join(root, ".gdd/outcomes/O-0000000a.json"), {
    schema_version: "1.0", id: "O-0000000a", statement: "People get the fixture outcome.", area_id: "AREA-fixture", status: "confirmed", kind: "standing",
    source: { goal_ids: [CLOSED], idea_ids: [], plans: [] }, proposed_by: { actor: "tester", goal_id: null, at: "2026-10-01T00:00:00Z" },
  });
  for (const [id, at, outcome, code] of [["20261021T095500000Z-0000000a", "2026-10-21T09:55:00Z", "refused", "behavior_overlap_unaddressed"],
    ["20261021T100000000Z-0000000b", "2026-10-21T10:00:00Z", "permitted", null]]) {
    writeJson(join(root, ".gdd/close-attempts", `${id}.json`), {
      schema_version: "1.0", attempt_id: id, operation_id: `op-${id}`, goal_id: CLOSED, at, source: "cli", dry_run: false,
      head_commit: "abc123", dirty: false, active_behaviors: 5, overlap_size: 2, overlap_ids: ["B-0000000a", "B-0000000b"],
      outcome, code, undisposed: code ? { "B-0000000b": "absent" } : {},
      test_run_id: "RUN-1", selected_tests: 4, total_tests: 10, total_from_run: "RUN-1",
    });
  }
  const olderDir = join(root, ".gdd/goals", OLDER);
  writeJson(join(olderDir, "goal.json"), {
    schema_version: "1.0", id: OLDER, title: "Report fixture older goal", outcome: "Closed before close attempts were recorded.",
    status: "satisfied", branch: `goal/${OLDER.toLowerCase()}`, created_at: "2026-09-01T10:00:00Z", updated_at: "2026-09-02T10:00:00Z",
    technical: { reason: "fixture goal with no user-facing outcome" }, constraints: [],
  });
  writeJson(join(olderDir, "graph.json"), { schema_version: "1.0", goal_id: OLDER, next_sequences: {}, edges: [], nodes: [{ id: OLDER, type: "goal", title: "Report fixture older goal", status: "satisfied", attributes: {} }] });
  writeFileSync(join(olderDir, "events.jsonl"), [
    event(OLDER, 1, "goal.created", "2026-09-01T10:00:00Z", { title: "Report fixture older goal" }, "tester"),
    event(OLDER, 2, "goal.satisfied", "2026-09-02T10:00:00Z", { head_commit: "def456", verified_behaviors: [], unaffected: [] }),
  ].join("\n") + "\n");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "fixture");
  return root;
}

const out = (root) => {
  const dir = join(root, "..", `out-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  return realpathSync(dir);
};

/** Rows of a CSV the report wrote, parsed under RFC 4180 quoting. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  const [header, ...body] = rows;
  return body.map((values) => Object.fromEntries(header.map((name, index) => [name, values[index]])));
}

const csv = (dir, stem, section) => parseCsv(readFileSync(join(dir, `${stem}-${section}.csv`), "utf8"));

// verifies: B-634468c7
test("report --goal writes the Markdown and nine CSVs to the current directory, prints their paths, and leaves .gdd unchanged", () => {
  const root = workspace();
  const dir = out(root);
  const before = git(root, "status", "--porcelain", "--", ".gdd");
  const result = gdd(root, ["report", "--goal", "fixture-closed"], { cwd: dir });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.json.command, "report");
  assert.deepEqual(result.json.subject, { kind: "goal", id: CLOSED });
  const stem = `report-${CLOSED}`;
  const expected = [`${stem}.md`, ...REPORT_SECTIONS.map((section) => `${stem}-${section}.csv`), `${stem}-metrics.csv`];
  assert.equal(expected.length, 11);
  assert.deepEqual(result.json.files.map((file) => file.path), expected.map((name) => join(dir, name)));
  assert.deepEqual(readdirSync(dir).sort(), [...expected].sort());
  assert.equal(git(root, "status", "--porcelain", "--", ".gdd"), before);
  const markdown = readFileSync(join(dir, `${stem}.md`), "utf8");
  assert.match(markdown, /^# Report fixture closed goal \(GOAL-2026-10-report-fixture-closed\)/);
  for (const heading of ["Goals", "Behaviors", "Outcomes", "Close attempts", "Certification", "Findings", "Decisions", "Evidence", "Usage", "Metrics", "Sources"]) {
    assert.match(markdown, new RegExp(`^## ${heading}$`, "m"), heading);
  }
  const goals = csv(dir, stem, "goals");
  assert.equal(goals.length, 1);
  assert.equal(goals[0].goal_id, CLOSED);
  assert.equal(goals[0].text, "Report fixture closed goal");
  assert.equal(goals[0].satisfied_at, "2026-10-21T10:00:00Z");
  assert.equal(goals[0].outcome_ids, "O-0000000a");
  const findings = csv(dir, stem, "findings");
  assert.equal(findings[0].resolution, "resolved");
  assert.equal(findings[0].text, "A fixture finding, with a comma");
  const decisions = csv(dir, stem, "decisions");
  assert.equal(decisions[0].authority, "human");
  assert.equal(decisions[0].answered_by, "Rodney Willis");
  assert.equal(decisions[0].options, "left; right");
  const evidence = csv(dir, stem, "evidence");
  assert.equal(evidence.find((row) => row.id === "EVD-0001").text, "'=SUM(A1) preserved rule test passes");
  assert.equal(evidence.find((row) => row.id === "EVD-0002").total_tests, "10");
  const certification = csv(dir, stem, "certification");
  assert.deepEqual(certification.map((row) => row.event), ["certify.started", "certification.answered"]);
  assert.equal(certification[1].verdict, "PASS");
  const outcomes = csv(dir, stem, "outcomes");
  assert.deepEqual(outcomes.map((row) => [row.id, row.relation, row.outcome_status]), [["O-0000000a", "delivered", "confirmed"]]);
});

// verifies: B-9e9fd8e0
test("the close-attempts CSV has one row per record with the values gdd close-attempts prints; an older goal says not recorded", () => {
  const root = workspace();
  const dir = out(root);
  assert.equal(gdd(root, ["report", "--goal", "fixture-closed"], { cwd: dir }).status, 0);
  const rows = csv(dir, `report-${CLOSED}`, "close-attempts");
  const listed = gdd(root, ["close-attempts", "--goal", CLOSED]).json.rows;
  assert.equal(rows.length, listed.length);
  assert.equal(rows.length, 2);
  for (const [index, row] of rows.entries()) {
    const expected = listed[index];
    for (const name of ["attempt_id", "source", "outcome", "test_run_id"]) assert.equal(row[name], expected[name] ?? "", name);
    for (const name of ["dry_run", "dirty"]) assert.equal(row[name], String(expected[name]), name);
    for (const name of ["overlap_size", "selected_tests", "total_tests"]) assert.equal(row[name], String(expected[name]), name);
    assert.equal(row.code, expected.code ?? "");
    assert.equal(row.at, expected.at);
    assert.equal(row.head_commit, expected.head_commit);
    assert.equal(row.undisposed, Object.entries(expected.undisposed).map(([id, reason]) => `${id}:${reason}`).join("; "));
  }
  const older = out(root);
  assert.equal(gdd(root, ["report", "--goal", "fixture-older"], { cwd: older }).status, 0);
  const markdown = readFileSync(join(older, `report-${OLDER}.md`), "utf8");
  const section = markdown.split("## Close attempts")[1].split("\n## ")[0];
  assert.match(section, /Coverage: not recorded — no close-attempt record names this goal/);
  assert.equal(csv(older, `report-${OLDER}`, "close-attempts").length, 0);
});

// verifies: B-349f665d
test("the behaviors CSV lists each waiver with its reason and each verified behavior as preserved, graded from passed_behaviors", () => {
  const root = workspace();
  const dir = out(root);
  assert.equal(gdd(root, ["report", "--goal", "fixture-closed"], { cwd: dir }).status, 0);
  const rows = csv(dir, `report-${CLOSED}`, "behaviors");
  const find = (id, disposition) => rows.find((row) => row.id === id && row.disposition === disposition);
  const preserved = find("B-0000000a", "preserved");
  assert.ok(preserved, JSON.stringify(rows));
  assert.equal(preserved.grading, "independent");
  assert.equal(preserved.evidence_ids, "EVD-0001");
  assert.equal(preserved.text, "The app preserves the fixture rule.");
  const waived = find("B-0000000b", "waived");
  assert.equal(waived.waiver_reason, "the change touched a different function in that file");
  assert.equal(waived.grading, "none");
  const controller = find("B-00000011", "controller_unaffected");
  assert.ok(controller, JSON.stringify(rows));
  assert.equal(controller.waiver_reason, "");
  assert.equal(find("B-00000011", "waived"), undefined);
  assert.ok(find("B-0000000c", "retired"));
  assert.ok(find("B-0000000d", "defect_resolved"));
  assert.ok(find("B-0000000e", "established"));
  assert.equal(rows.filter((row) => row.disposition === "promised").length, 0);
});

// verifies: B-5888e86e
test("recorded_in names the first commit adding each event line or record file, and uncommitted for one no commit holds", () => {
  const root = workspace();
  const first = git(root, "rev-parse", "HEAD").trim();
  const events = join(root, ".gdd/goals", CLOSED, "events.jsonl");
  writeFileSync(events, readFileSync(events, "utf8") +
    `${event(CLOSED, 11, "certify.started", "2026-10-21T11:00:00Z", { subject_id: CLOSED, round: 2 })}\n`);
  git(root, "commit", "--quiet", "-am", "second round");
  const second = git(root, "rev-parse", "HEAD").trim();
  writeFileSync(events, readFileSync(events, "utf8") +
    `${event(CLOSED, 12, "certify.started", "2026-10-21T12:00:00Z", { subject_id: CLOSED, round: 3 })}\n`);
  const late = "20261021T120000000Z-0000000c";
  writeJson(join(root, ".gdd/close-attempts", `${late}.json`), {
    schema_version: "1.0", attempt_id: late, operation_id: `op-${late}`, goal_id: CLOSED, at: "2026-10-21T12:00:00Z", source: "cli", dry_run: true,
    head_commit: "abc123", dirty: true, active_behaviors: 5, overlap_size: 0, overlap_ids: [], outcome: "permitted", code: null, undisposed: {},
    test_run_id: null, selected_tests: null, total_tests: null, total_from_run: null,
  });
  const dir = out(root);
  const result = gdd(root, ["report", "--goal", "fixture-closed"], { cwd: dir });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const stem = `report-${CLOSED}`;
  const recorded = (section) => Object.fromEntries(csv(dir, stem, section).map((row) => [row.id, row.recorded_in]));
  assert.deepEqual(recorded("certification"), { "EVT-000008": first, "EVT-000009": first, "EVT-000011": second, "EVT-000012": "uncommitted" });
  assert.deepEqual(recorded("goals"), { [CLOSED]: first });
  assert.equal(recorded("findings")["FIND-0001"], first);
  assert.ok(csv(dir, stem, "behaviors").every((row) => row.recorded_in === first));
  assert.deepEqual(recorded("close-attempts"), { "20261021T095500000Z-0000000a": first, "20261021T100000000Z-0000000b": first, [late]: "uncommitted" });
  assert.doesNotMatch(readFileSync(join(dir, `${stem}.md`), "utf8"), /recorded_in column is not computed/);
});

// verifies: B-5fe7781b
test("landing is recorded from goal.landed, else derived_merged or derived_not_merged from git ancestry of the satisfied commit, else unknown", () => {
  const root = workspace();
  git(root, "checkout", "--quiet", "-B", "main");
  const report = (args) => {
    const dir = out(root);
    const result = gdd(root, ["report", ...args], { cwd: dir });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const stem = readdirSync(dir).find((name) => name.endsWith(".md")).slice(0, -3);
    return { goals: Object.fromEntries(csv(dir, stem, "goals").map((row) => [row.id, row])), markdown: readFileSync(join(dir, `${stem}.md`), "utf8") };
  };
  const merged = report(["--goal", "fixture-closed"]);
  assert.equal(merged.goals[CLOSED].landing, "derived_merged");
  assert.equal(merged.goals[CLOSED].landed_at, "");

  // A later goal.satisfied committed only on a side branch is not on main.
  git(root, "checkout", "--quiet", "-b", "side");
  const olderEvents = join(root, ".gdd/goals", OLDER, "events.jsonl");
  writeFileSync(olderEvents, readFileSync(olderEvents, "utf8") + `${event(OLDER, 3, "goal.satisfied", "2026-09-03T10:00:00Z", { head_commit: "fed654", verified_behaviors: [], unaffected: [] })}\n`);
  git(root, "commit", "--quiet", "-am", "satisfied again on a side branch");
  // An integration branch absent from the clone falls back to main, labelled.
  const closedGoal = join(root, ".gdd/goals", CLOSED, "goal.json");
  writeJson(closedGoal, { ...JSON.parse(readFileSync(closedGoal, "utf8")), integration_branch: "release/absent" });
  const mixed = report(["--since", "2026-09-01", "--until", "2026-10-24"]);
  assert.equal(mixed.goals[OLDER].landing, "derived_not_merged");
  assert.equal(mixed.goals[CLOSED].landing, "derived_merged_via_main");
  assert.match(mixed.markdown, /landing recorded from goal\.landed for 0, derived_merged for 0, derived_merged_via_main for 1, derived_not_merged for 1, unknown for 0 of 2/);
  // An absent integration branch whose satisfied commit is not on main either gives unknown.
  const olderGoal = join(root, ".gdd/goals", OLDER, "goal.json");
  writeJson(olderGoal, { ...JSON.parse(readFileSync(olderGoal, "utf8")), integration_branch: "release/absent" });
  const absent = report(["--since", "2026-09-01", "--until", "2026-10-24"]);
  assert.equal(absent.goals[OLDER].landing, "unknown");
  assert.match(absent.markdown, /derived_merged_via_main for 1, derived_not_merged for 0, unknown for 1 of 2/);

  // goal.landed wins over derivation.
  const closedEvents = join(root, ".gdd/goals", CLOSED, "events.jsonl");
  writeFileSync(closedEvents, readFileSync(closedEvents, "utf8") + `${event(CLOSED, 11, "goal.landed", "2026-10-22T10:00:00Z", { branch: "goal/x", integration_branch: "main" })}\n`);
  const recorded = report(["--goal", "fixture-closed"]);
  assert.equal(recorded.goals[CLOSED].landing, "recorded");
  assert.equal(recorded.goals[CLOSED].landed_at, "2026-10-22T10:00:00Z");
});

// verifies: B-634468c7
test("a second run refuses report_exists naming the files, --force replaces them, --stdout prints the Markdown and writes nothing", () => {
  const root = workspace();
  const dir = out(root);
  assert.equal(gdd(root, ["report", "--goal", "fixture-closed"], { cwd: dir }).status, 0);
  const again = gdd(root, ["report", "--goal", "fixture-closed"], { cwd: dir });
  assert.notEqual(again.status, 0);
  assert.equal(again.json.code, "report_exists");
  assert.equal(again.json.details.files.length, 11);
  assert.ok(again.json.details.files.every((path) => path.startsWith(dir)));
  writeFileSync(join(dir, `report-${CLOSED}.md`), "stale");
  const forced = gdd(root, ["report", "--goal", "fixture-closed", "--force"], { cwd: dir });
  assert.equal(forced.status, 0, forced.stdout);
  assert.notEqual(readFileSync(join(dir, `report-${CLOSED}.md`), "utf8"), "stale");
  const empty = out(root);
  const printed = gdd(root, ["report", "--goal", "fixture-closed", "--stdout"], { cwd: empty });
  assert.equal(printed.status, 0, printed.stdout);
  assert.match(printed.stdout, /^# Report fixture closed goal \(GOAL-2026-10-report-fixture-closed\)/);
  assert.deepEqual(readdirSync(empty), []);
  const named = join(empty, "nested", "reports");
  assert.equal(gdd(root, ["report", "--goal", "fixture-closed", "--out", named], { cwd: empty }).status, 0);
  assert.equal(readdirSync(named).length, 11);
  const dry = gdd(root, ["report", "--goal", "fixture-closed", "--dry-run"], { cwd: out(root) });
  assert.equal(dry.status, 0);
  assert.equal(dry.json.dry_run, true);
  assert.equal(dry.json.files.length, 11);
  assert.ok(dry.json.files.every((file) => !existsSync(file.path)));
});

// verifies: B-d172dac9
test("each unrecognised input form refuses with its code and writes no file", () => {
  const root = workspace();
  const dir = out(root);
  const cases = [
    [[], "invalid_value"],
    [["--goal", "fixture-closed", "--release", "REL-x"], "invalid_value"],
    [["--goal", "fixture-closed", "--since", "2026-10-01"], "invalid_value"],
    [["--goal", "fixture-closed", "--until", "2026-10-02"], "invalid_value"],
    [["--goal", "fixture-closed", "--all-events"], "invalid_value"],
    [["--goal", "fixture-closed", "--stdout", "--force"], "invalid_value"],
    [["--goal", "fixture-closed", "--stdout", "--out", dir], "invalid_value"],
    [["--goal", "fixture-closed", "--out", join(root, ".gdd/goals", CLOSED, "goal.json")], "invalid_value"],
    [["--goal", "no-goal-matches-this"], "no_such_goal"],
    [["--goal", "report-fixture"], "ambiguous_id"],
  ];
  for (const [args, code] of cases) {
    const result = gdd(root, ["report", ...args], { cwd: dir });
    assert.notEqual(result.status, 0, args.join(" "));
    assert.equal(result.json?.code, code, `${args.join(" ")}: ${result.stdout}`);
    assert.deepEqual(readdirSync(dir), [], args.join(" "));
  }
});

// verifies: B-d172dac9
test("--since and --until share the close-attempts parser: a bad instant or a backwards window refuses naming the flag", () => {
  const root = workspace();
  const dir = out(root);
  const cases = [
    [["--since", "yesterday"], ["since"]],
    [["--since", "2026-02-30"], ["since"]],
    [["--since", "2026-10-22T09:00:00"], ["since"]],
    [["--since", "2026-10-01", "--until", "tomorrow"], ["until"]],
    [["--since", "2026-10-01", "--until", "2026-10-01T09:00:00"], ["until"]],
    [["--since", "2026-10-02", "--until", "2026-10-01T23:59:59Z"], ["since", "until"]],
    [["--since", "2026-10-25"], ["since", "until"]],
  ];
  for (const [args, flags] of cases) {
    const result = gdd(root, ["report", ...args], { cwd: dir });
    assert.equal(result.json?.code, "invalid_value", `${args.join(" ")}: ${result.stdout}`);
    assert.deepEqual([result.json?.details?.flag ?? result.json?.details?.flags].flat(), flags, `${args.join(" ")}: ${result.stdout}`);
    assert.deepEqual(readdirSync(dir), [], args.join(" "));
  }
  for (const args of [["--since", "2026-10-01"], ["--since", "2026-10-01T00:00:00+02:00", "--until", "2026-10-02"], ["--since", "2026-10-01", "--until", "2026-10-01"]]) {
    const result = gdd(root, ["report", ...args], { cwd: dir });
    assert.ok(!["since", "until"].includes(result.json?.details?.flag), `${args.join(" ")}: ${result.stdout}`);
    assert.ok(!result.json?.details?.flags?.includes("until"), `${args.join(" ")}: ${result.stdout}`);
  }
});

/** Commits `files` (path to text) into the fixture repository. */
function commitFiles(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "fixture change");
}

/** The Markdown metrics table's total line, split into its cells. */
const totalLine = (markdown) => markdown.split("\n").find((line) => line.startsWith("| Total (")).split(" | ").slice(1, 4);

// verifies: B-d172dac9
test("report --release lists exactly the release's goals in order and its metric totals equal cost --release", () => {
  const root = workspace();
  const release = (id, goalIds) => [`.gdd/releases/${id}.json`, `${JSON.stringify({ schema_version: "1.0", id, name: id, goal_ids: goalIds, status: "planned", created_at: "2026-10-22T00:00:00Z" }, null, 2)}\n`];
  commitFiles(root, Object.fromEntries([release("REL-2026-10-report-fixture-one", [CLOSED, OLDER]), release("REL-2026-10-report-fixture-two", [OLDER])]));
  const dir = out(root);
  const result = gdd(root, ["report", "--release", "fixture-one"], { cwd: dir });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(result.json.subject, { kind: "release", id: "REL-2026-10-report-fixture-one" });
  assert.deepEqual(result.json.goals, [CLOSED, OLDER]);
  const stem = "report-REL-2026-10-report-fixture-one";
  assert.deepEqual(csv(dir, stem, "goals").map((row) => row.id), [CLOSED, OLDER]);
  assert.deepEqual(csv(dir, stem, "goals").map((row) => row.release_ids), ["REL-2026-10-report-fixture-one", "REL-2026-10-report-fixture-one; REL-2026-10-report-fixture-two"]);
  const cost = gdd(root, ["cost", "--release", "fixture-one"]).json;
  const column = (value) => `${value.total}${value.unknown ? ` (${value.unknown} unknown)` : ""}`;
  assert.deepEqual(totalLine(readFileSync(join(dir, `${stem}.md`), "utf8")),
    [column(cost.totals.elapsed_to_last_satisfied_ms), column(cost.totals.human_wait_ms), column(cost.totals.reviewer_wait_ms)]);
  for (const [args, code] of [[["--release", "no-release-matches"], "no_such_release"], [["--release", "report-fixture"], "ambiguous_id"]]) {
    const refused = gdd(root, ["report", ...args], { cwd: out(root) });
    assert.equal(refused.json?.code, code, `${args.join(" ")}: ${refused.stdout}`);
  }
});

// verifies: B-a7d64cb9
test("report --since selects goals satisfied in the window; --all-events adds any goal with an event there, marked with its window activity", () => {
  const root = workspace();
  commitFiles(root, { [`.gdd/goals/${OLDER}/events.jsonl`]: [
    event(OLDER, 1, "goal.created", "2026-09-01T10:00:00Z", { title: "Report fixture older goal" }, "tester"),
    event(OLDER, 2, "goal.satisfied", "2026-09-02T10:00:00Z", { head_commit: "def456", verified_behaviors: [], unaffected: [] }),
    event(OLDER, 3, "goal.accepted", "2026-10-05T10:00:00Z", { approved_by: "Rodney Willis" }, "Rodney Willis"),
  ].join("\n") + "\n" });
  const dir = out(root);
  const satisfied = gdd(root, ["report", "--since", "2026-10-01", "--until", "2026-10-24"], { cwd: dir });
  assert.equal(satisfied.status, 0, satisfied.stdout + satisfied.stderr);
  assert.deepEqual(satisfied.json.subject, { kind: "period", id: "2026-10-01--2026-10-24" });
  assert.deepEqual(satisfied.json.goals, [CLOSED]);
  assert.deepEqual(csv(dir, "report-2026-10-01--2026-10-24", "goals").map((row) => [row.id, row.in_window, row.milestone_at_until]), [[CLOSED, "", ""]]);
  assert.deepEqual(gdd(root, ["report", "--since", "2026-09-01", "--until", "2026-10-01", "--dry-run"], { cwd: dir }).json.goals, [OLDER]);

  const all = gdd(root, ["report", "--since", "2026-10-01", "--until", "2026-10-24", "--all-events", "--force"], { cwd: dir });
  assert.equal(all.status, 0, all.stdout + all.stderr);
  assert.deepEqual(all.json.goals, [OLDER, CLOSED]);
  const goals = Object.fromEntries(csv(dir, "report-2026-10-01--2026-10-24", "goals").map((row) => [row.id, row]));
  assert.equal(goals[OLDER].in_window, "goal.accepted:1");
  assert.equal(goals[OLDER].milestone_at_until, "accepted");
  assert.equal(goals[OLDER].status, "satisfied");
  assert.equal(goals[CLOSED].milestone_at_until, "satisfied");
  assert.match(readFileSync(join(dir, "report-2026-10-01--2026-10-24.md"), "utf8"), /states between milestones \(blocked, awaiting a person\) are not reconstructed/);

  // Sections show only rows inside the window; the goal summary shows every selected goal.
  const narrow = gdd(root, ["report", "--since", "2026-10-20T12:30:00Z", "--until", "2026-10-21T09:45:00Z", "--all-events"], { cwd: dir });
  assert.equal(narrow.status, 0, narrow.stdout + narrow.stderr);
  const stem = "report-20261020T123000Z--20261021T094500Z";
  assert.deepEqual(narrow.json.goals, [CLOSED]);
  const closed = csv(dir, stem, "goals")[0];
  assert.equal(closed.in_window, "certify.started:1; decision.answered:1; decision.requested:1; evidence.recorded:2");
  assert.equal(closed.milestone_at_until, "created");
  assert.deepEqual(csv(dir, stem, "findings"), []);
  assert.deepEqual(csv(dir, stem, "decisions").map((row) => row.id), ["DEC-0001"]);
  assert.deepEqual(csv(dir, stem, "certification").map((row) => row.event), ["certify.started"]);
  assert.deepEqual(csv(dir, stem, "evidence").map((row) => row.id), ["EVD-0001", "EVD-0002"]);
  assert.deepEqual(csv(dir, stem, "close-attempts"), []);
});

// verifies: B-9e9fd8e0
test("an unparseable event line and unreadable close-attempt, behavior, outcome and release files are named in their section's coverage line", () => {
  const root = workspace();
  const release = { schema_version: "1.0", id: "REL-2026-10-report-fixture-good", name: "good", goal_ids: [CLOSED], status: "planned", created_at: "2026-10-22T00:00:00Z" };
  const events = join(root, ".gdd/goals", CLOSED, "events.jsonl");
  commitFiles(root, {
    [`.gdd/goals/${CLOSED}/events.jsonl`]: `${readFileSync(events, "utf8")}{not json\n`,
    ".gdd/close-attempts/20261021T110000000Z-0000000f.json": "{not json",
    ".gdd/behaviors/B-000000ff.json": "{not json",
    ".gdd/outcomes/O-000000ff.json": "{not json",
    ".gdd/releases/REL-2026-10-report-fixture-good.json": `${JSON.stringify(release, null, 2)}\n`,
    ".gdd/releases/REL-2026-10-report-fixture-broken.json": "{not json",
  });
  const expected = {
    goals: [new RegExp(`${CLOSED} events: .+`), /\.gdd\/releases\/REL-2026-10-report-fixture-broken\.json: .+/],
    "close-attempts": [/\.gdd\/close-attempts\/20261021T110000000Z-0000000f\.json: not valid JSON/],
    behaviors: [/\.gdd\/behaviors\/B-000000ff\.json: .+/],
    outcomes: [/O-000000ff\.json: .+/],
  };
  for (const args of [["--goal", "fixture-closed"], ["--release", "fixture-good"], ["--since", "2026-10-01", "--until", "2026-10-24"]]) {
    const dir = out(root);
    const result = gdd(root, ["report", ...args], { cwd: dir });
    assert.equal(result.status, 0, `${args.join(" ")}: ${result.stdout}${result.stderr}`);
    assert.equal(readdirSync(dir).length, 11, args.join(" "));
    assert.deepEqual(result.json.goals, [CLOSED], args.join(" "));
    const markdown = readFileSync(join(dir, basename(result.json.files[0].path)), "utf8");
    for (const [section, patterns] of Object.entries(expected)) {
      const coverage = result.json.coverage.find((entry) => entry.section === section);
      assert.equal(coverage.state, "partial", `${args.join(" ")} ${section}`);
      for (const pattern of patterns) assert.match(coverage.reason, pattern, `${args.join(" ")} ${section}`);
      for (const other of Object.keys(expected).filter((name) => name !== section)) {
        for (const pattern of expected[other]) assert.doesNotMatch(coverage.reason, pattern, `${args.join(" ")} ${section} names ${other}'s gap`);
      }
      assert.ok(markdown.includes(`Coverage: partial — ${coverage.reason}`), `${args.join(" ")} ${section} Markdown coverage line`);
    }
  }
});

// verifies: B-a7d64cb9
test("an empty window writes the Markdown stating no goals matched and header-only CSVs", () => {
  const root = workspace();
  const dir = out(root);
  const result = gdd(root, ["report", "--since", "2026-08-01", "--until", "2026-08-02"], { cwd: dir });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(result.json.goals, []);
  assert.equal(result.json.files.length, 11);
  assert.match(readFileSync(join(dir, "report-2026-08-01--2026-08-02.md"), "utf8"), /No goals matched/);
  for (const section of REPORT_SECTIONS) {
    assert.equal(readFileSync(join(dir, `report-2026-08-01--2026-08-02-${section}.csv`), "utf8").split("\n").length, 2, section);
  }
});

// verifies: B-634468c7
// A named pipe in place of the log blocks any read of it, so a report that
// read the log would time out instead of finishing.
test("the report never reads the sessions log: an unreadable one changes nothing", { skip: process.platform === "win32" && "no named pipes" }, () => {
  const root = workspace();
  const first = out(root);
  assert.equal(gdd(root, ["report", "--goal", "fixture-closed"], { cwd: first }).status, 0);
  const sessions = join(root, ".gdd/sessions/events.jsonl");
  mkdirSync(join(root, ".gdd/sessions"), { recursive: true });
  rmSync(sessions, { force: true });
  assert.equal(spawnSync("mkfifo", [sessions]).status, 0);
  const second = out(root);
  const result = gdd(root, ["report", "--goal", "fixture-closed"], { cwd: second, timeout: 20000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  for (const name of readdirSync(first)) {
    const a = readFileSync(join(first, name), "utf8").replace(/^Generated .*$/m, "");
    const b = readFileSync(join(second, name), "utf8").replace(/^Generated .*$/m, "");
    assert.equal(b, a, name);
  }
});

// verifies: B-f02539cf
test("CSV cells quote commas, quotes and line ends, prefix formula text, and keep numbers plain", () => {
  assert.equal(csvCell(null, "text"), "");
  assert.equal(csvCell("a,b", "text"), '"a,b"');
  assert.equal(csvCell('say "hi"', "text"), '"say ""hi"""');
  assert.equal(csvCell("line\nbreak", "text"), '"line\nbreak"');
  assert.equal(csvCell("=1+1", "text"), "'=1+1");
  assert.equal(csvCell("-x", "text"), "'-x");
  assert.equal(csvCell(-5, "number"), "-5");
  assert.equal(csvCell(["a", "b"], "text"), "a; b");
  assert.equal(csvCell(true, "text"), "true");
  assert.equal(csvText(["a", "b"], [{ a: 1, b: "x" }], { a: "number", b: "text" }), "a,b\n1,x\n");
  assert.throws(() => csvCell({ nested: true }, "text"), /cannot write/);
  assert.throws(() => csvCell("1", "date"), /column type/);
});

/**
 * The fixture's closed goal with a real diff: `src/app.js` at the base anchors
 * two waived behaviors, the goal edits the declaration anchoring one of them,
 * a third waived behavior has no anchor there, and a permitted close attempt
 * names the edited commit as its head.
 */
function waiverWorkspace() {
  const root = workspace();
  const app = (one) => [
    "// governs: B-0000000b",
    "export function edited() {",
    `  return ${one};`,
    "}",
    "",
    "// governs: B-0000000f",
    "export function unedited() {",
    "  return 2;",
    "}",
    "",
  ].join("\n");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/app.js"), app(1));
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "base");
  const base = git(root, "rev-parse", "HEAD").trim();
  writeFileSync(join(root, "src/app.js"), app(10));
  git(root, "commit", "--quiet", "-am", "goal work");
  const head = git(root, "rev-parse", "HEAD").trim();
  const goalPath = join(root, ".gdd/goals", CLOSED, "goal.json");
  writeJson(goalPath, { ...JSON.parse(readFileSync(goalPath, "utf8")), base_commit: base });
  const events = join(root, ".gdd/goals", CLOSED, "events.jsonl");
  const lines = readFileSync(events, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const satisfied = lines.find((line) => line.type === "goal.satisfied");
  satisfied.payload.unaffected.push(
    { behavior_id: "B-0000000f", why: "anchored on a declaration the goal left alone" },
    { behavior_id: "B-00000010", why: "no anchor in any file the goal changed" });
  writeFileSync(events, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  const attempt = join(root, ".gdd/close-attempts/20261021T100000000Z-0000000b.json");
  writeJson(attempt, { ...JSON.parse(readFileSync(attempt, "utf8")), head_commit: head });
  behavior(root, "B-0000000f", "The app keeps an unedited waived rule.");
  behavior(root, "B-00000010", "The app keeps a rule anchored elsewhere.");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "records");
  return root;
}

// verifies: B-349f665d
test("a waiver on a declaration the goal's diff edited is flagged edited with path:line; unedited and path_only are not flagged", () => {
  const root = waiverWorkspace();
  const dir = out(root);
  const result = gdd(root, ["report", "--goal", "fixture-closed"], { cwd: dir });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const rows = csv(dir, `report-${CLOSED}`, "behaviors");
  const waived = Object.fromEntries(rows.filter((row) => row.disposition === "waived").map((row) => [row.id, row]));
  assert.equal(waived["B-0000000b"].waiver_flag, "edited");
  assert.equal(waived["B-0000000b"].waiver_flag_at, "src/app.js:1");
  assert.equal(waived["B-0000000f"].waiver_flag, "unedited");
  assert.equal(waived["B-0000000f"].waiver_flag_at, "");
  assert.equal(waived["B-00000010"].waiver_flag, "path_only");
  assert.equal(rows.find((row) => row.disposition === "preserved").waiver_flag, "");
  const markdown = readFileSync(join(dir, `report-${CLOSED}.md`), "utf8");
  const section = markdown.split("## Behaviors")[1].split("\n## ")[0];
  assert.match(section, /edited at src\/app\.js:1/);
  assert.equal((section.match(/edited at /g) || []).length, 1);
  assert.doesNotMatch(section, /not evaluated/);
});

// verifies: B-349f665d
test("a plain behavior-id string in goal.satisfied unaffected is a waived row and no gap", () => {
  const root = workspace();
  const events = join(root, ".gdd/goals", CLOSED, "events.jsonl");
  const lines = readFileSync(events, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  lines.find((line) => line.type === "goal.satisfied").payload.unaffected.push("B-00000011");
  writeFileSync(events, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  behavior(root, "B-00000011", "The app keeps a plainly waived rule.");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "plain waiver");
  const dir = out(root);
  const result = gdd(root, ["report", "--goal", "fixture-closed"], { cwd: dir });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const rows = csv(dir, `report-${CLOSED}`, "behaviors");
  assert.ok(rows.some((row) => row.id === "B-00000011" && row.disposition === "waived"));
  assert.doesNotMatch(readFileSync(join(dir, `report-${CLOSED}.md`), "utf8"), /unrecognised form/);
});

// verifies: B-349f665d
test("a goal whose base_commit is missing from the clone shows not_evaluated with the reason and the report still completes", () => {
  const root = waiverWorkspace();
  const goalPath = join(root, ".gdd/goals", CLOSED, "goal.json");
  writeJson(goalPath, { ...JSON.parse(readFileSync(goalPath, "utf8")), base_commit: "0123456789abcdef0123456789abcdef01234567" });
  git(root, "commit", "--quiet", "-am", "unknown base");
  const dir = out(root);
  const result = gdd(root, ["report", "--goal", "fixture-closed"], { cwd: dir });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const waived = csv(dir, `report-${CLOSED}`, "behaviors").filter((row) => row.disposition === "waived");
  assert.equal(waived.length, 3);
  for (const row of waived) assert.equal(row.waiver_flag, "not_evaluated", JSON.stringify(row));
  const coverage = result.json.coverage.find((entry) => entry.section === "behaviors");
  assert.equal(coverage.state, "partial");
  assert.match(coverage.reason, /waiver flags not evaluated: base commit 0123456789abcdef0123456789abcdef01234567 is not a commit in this clone/);

  writeJson(goalPath, { ...JSON.parse(readFileSync(goalPath, "utf8")), base_commit: null });
  const missing = gdd(root, ["report", "--goal", "fixture-closed"], { cwd: out(root) });
  assert.equal(missing.status, 0, missing.stdout + missing.stderr);
  assert.match(missing.json.coverage.find((entry) => entry.section === "behaviors").reason, /waiver flags not evaluated: the goal records no base_commit/);
});

const repo = fileURLToPath(new URL("../../", import.meta.url));

// verifies: none -- Checks the shipped /report surfaces and the help usage line in the process source; no behavior states them.
test("the /ro slash command is rendered for Claude, Codex and Copilot, runs ./gdd report, and gdd help lists every subject", { skip: !existsSync(join(repo, ".gdd-source.json")) && "surfaces are rendered only in the process source" }, () => {
  for (const surface of [".claude/commands/ro.md", ".claude/skills/ro/SKILL.md", ".codex/skills/ro/SKILL.md", ".github/prompts/ro.prompt.md"]) {
    const text = readFileSync(join(repo, surface), "utf8");
    assert.match(text, /\.\/gdd report --goal <fragment>/, surface);
    assert.match(text, /\.\/gdd report --since <T> \[--until <T>\] \[--all-events\]/, surface);
  }
  const check = spawnSync(process.execPath, [controller, "--workspace", repo, "surfaces", "check"], { encoding: "utf8" });
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.deepEqual(JSON.parse(check.stdout).drift, []);
  const help = spawnSync(process.execPath, [controller, "help", "report"], { encoding: "utf8" });
  const collapsed = help.stdout.replace(/\s+/g, " ");
  assert.match(collapsed, /report --goal G \| --release R \| --since T \[--until T\] \[--all-events\] \[--out DIR\] \[--stdout\] \[--force\]/);
});
