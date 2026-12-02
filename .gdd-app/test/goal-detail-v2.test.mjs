// Process designer: Rodney Willis
// The V2 Goal screen: the three-step track, the checkpoint panel, and the five
// tabs. What these hold is that every number on the screen comes from a row the
// controller returned, and that a tab with no read behind it says so rather
// than drawing a plausible shape.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { goalDetailScreen } from "../client/goal-detail.js";
import { resetFormatting } from "./formatting-fakes.mjs";

test.afterEach(() => resetFormatting());

function status(overrides = {}) {
  return {
    ok: true, goal_id: "GOAL-2026-11-x", title: "Make the app the prototype", status: "active",
    risk: { level: "medium", triggers: [] }, branch: "main",
    criteria: [
      { id: "SC-0001", statement: "the screens are the prototype's", status: "verified" },
      { id: "SC-0002", statement: "every number has a read behind it", status: "pending" },
    ],
    constraints: [{ id: "CON-0001", statement: "no new dependency", status: "verified" }],
    work: [
      { id: "WORK-0001", title: "Admit the reads", status: "Verified", raw_status: "done", horizon: "Present" },
      { id: "WORK-0003", title: "The goal screen", status: "In Progress", raw_status: "active", horizon: "Present" },
    ],
    findings: [], pending_decisions: [],
    next: { action: "execute_work", reason: "work WORK-0003 is ready", node_ids: ["WORK-0003"], human_authorization_required: false },
    checkpoint: {
      session_id: "SESSION-abc", stretch: 82, interval_ms: 29549000, interval_source: "session",
      approved_by: "Rodney Willis", started_at: "2026-11-08T12:00:00.000Z", state: "running",
      elapsed_working_ms: 6763494, remaining_ms: 22786506, checkpoint_due: false, wait_reason: null,
      full_record: ".gdd/sessions/events.jsonl",
    },
    tests: { state: "available", entries: 209, pass: 0, pending: 209, fail: 0 },
    failing: [{ id: "work_terminal", applicable: true, passed: false, errors: ["work in flight"] }],
    ...overrides,
  };
}

// verifies: B-3851bd32
test("the track names its three steps and counts the controller's own rows", () => {
  const html = goalDetailScreen(status());
  assert.match(html, /data-step="running"/);
  assert.match(html, /data-step="satisfied"/);
  assert.match(html, /data-step="accepted"/);
  // One of two work items is done, one of two criteria is verified. Both are
  // checkable against the Progress tab on the same screen.
  assert.match(html, /1 of 2 work items done/);
  assert.match(html, /1 of 2 criteria verified/);
  assert.match(html, /not yet/);
});

// verifies: B-3851bd32
test("a satisfied goal's track says acceptance is the person's call", () => {
  const html = goalDetailScreen(status({ status: "satisfied" }));
  assert.match(html, /Your call/);
});

// verifies: B-3851bd32
test("a goal with no work and no criteria says so rather than dividing by nothing", () => {
  const html = goalDetailScreen(status({ work: [], criteria: [] }));
  assert.match(html, /no work items yet/);
  assert.match(html, /no criteria yet/);
  assert.doesNotMatch(html, /NaN/);
});

// verifies: B-2d4e71e2
test("a running stretch shows a checkpoint counting down from the read's own remaining time", () => {
  const html = goalDetailScreen(status());
  // 22786506ms is 6:19:46 left. The screen states the controller's number, not
  // a clock this app started.
  assert.match(html, /6:19:46/);
  assert.match(html, /data-checkpoint-tone="ample"/);
  assert.match(html, /SESSION-abc/);
  assert.match(html, /granted by Rodney Willis/);
  assert.match(html, /interval from session/);
});

// verifies: B-2d4e71e2
test("the checkpoint's extend control opens the session resume card and extends nothing itself", () => {
  const html = goalDetailScreen(status());
  assert.match(html, /data-write="session resume" data-session="SESSION-abc"/);
  // No interval is chosen here: session resume takes one optionally, and the
  // approval card is where a person names themselves.
  assert.doesNotMatch(html, /data-interval/);
});

// verifies: B-2d4e71e2
test("a stretch that is not running shows the run state instead of a dead clock", () => {
  const html = goalDetailScreen(status({ checkpoint: { session_id: "SESSION-abc", state: "checkpoint_waiting", wait_reason: "checkpoint_due" } }));
  assert.match(html, /data-help="run"/);
  assert.match(html, /checkpoint_due/);
  assert.doesNotMatch(html, /data-help="checkpoint"/);
});

// verifies: B-2d4e71e2
test("a goal with no session at all says that, rather than showing an empty panel", () => {
  const html = goalDetailScreen(status({ checkpoint: undefined }));
  assert.match(html, /no session is recorded against this goal/);
});

// verifies: B-76a22449
test("the screen's detail is the five named tabs", () => {
  const html = goalDetailScreen(status());
  for (const tab of ["progress", "catalog", "findings", "evidence", "cost"]) {
    assert.match(html, new RegExp(`data-tab="${tab}"`), tab);
  }
  assert.match(html, /Outcomes &amp; behaviors|Outcomes & behaviors/);
  assert.match(html, /Findings &amp; decisions|Findings & decisions/);
  assert.match(html, /Cost &amp; usage|Cost & usage/);
});

// verifies: B-76a22449
test("the catalog tab renders the behaviors read for the goal, grouped as the read grouped them", () => {
  const html = goalDetailScreen(status({
    catalog: {
      ok: true, count: 1, groups: [{
        name: "Control surface (.gdd-app)", area_id: "AREA-control-surface",
        children: [{
          name: "O-65e8b5fe — a person can read the whole process in a browser", outcome_id: "O-65e8b5fe", children: [],
          behaviors: [{ id: "B-3bdd4d02", statement: "the top bar states the checkpoint", status: "active", applies_to: [".gdd-app/client/chrome.js"] }],
        }],
        behaviors: [],
      }],
    },
  }));
  assert.match(html, /Control surface \(\.gdd-app\)/);
  assert.match(html, /B-3bdd4d02/);
  assert.match(html, /the top bar states the checkpoint/);
  assert.match(html, /\.gdd-app\/client\/chrome\.js/);
});

// verifies: B-76a22449
test("a behavior carrying a defect is drawn as an open defect, whatever its status says", () => {
  const html = goalDetailScreen(status({
    catalog: { ok: true, count: 1, groups: [{ name: "g", children: [], behaviors: [{ id: "B-1", statement: "it does the wrong thing", status: "active", defect: "it should not", applies_to: [] }] }] },
  }));
  assert.match(html, /defect: it should not/);
  assert.match(html, /sc-dot-defect/);
});

// verifies: B-76a22449
test("the catalog tab says the bucketing and the per-behavior tests are returned by no read", () => {
  const html = goalDetailScreen(status());
  assert.match(html, /Establish, Replace, Amend and Keep[^]*no admitted read returns them/);
  assert.match(html, /The behavior catalog was not read for this goal/);
});

// verifies: B-76a22449
test("a refused companion read is rendered as its own refusal, and the rest of the screen still renders", () => {
  const html = goalDetailScreen(status({
    catalog: { ok: false, code: "no_such_goal", message: "no goal matches x" },
    cost: { ok: false, code: "read_failed", message: "the fetch failed" },
  }));
  assert.match(html, /Behaviors could not be read: no_such_goal/);
  assert.match(html, /Cost could not be read: read_failed/);
  assert.match(html, /Make the app the prototype/);
});

// verifies: B-76a22449
test("the evidence tab shows the test registry and the failing completion checks, and says what it cannot show", () => {
  const html = goalDetailScreen(status());
  assert.match(html, /209/);
  assert.match(html, /work_terminal/);
  assert.match(html, /work in flight/);
  assert.match(html, /per-evidence list[^]*returned by no admitted read/);
});

// verifies: B-76a22449
test("an all-passing goal's evidence tab says every check passes rather than listing nothing", () => {
  const html = goalDetailScreen(status({ failing: [] }));
  assert.match(html, /Every completion check the controller applies is passing/);
});

// verifies: B-76a22449
test("the cost tab shows what was recorded, and names an unattributed spend as that rather than as zero", () => {
  const html = goalDetailScreen(status({
    cost: {
      ok: true, usage_recorded: 56, runs: { items: [], by_node: [], by_rung: [] },
      worker_tokens: {
        totals: { read: { input: 1200, output: 340 } },
        dollars: { amounts: { USD: 48.4 }, priced_lines: 6 },
        by_node: [{ node_id: null, tokens: { input: 1200 } }],
      },
      unknown: [{ measure: "reviewer_rounds", reason: "no certification round was recorded" }],
    },
  }));
  assert.match(html, /1200/);
  assert.match(html, /48\.4/);
  assert.match(html, /6 priced lines/);
  assert.match(html, /Nothing is attributed to a work item/);
  assert.match(html, /reviewer_rounds/);
  assert.match(html, /no certification round was recorded/);
});

// verifies: B-76a22449
test("a cost sheet with no price says so instead of showing a zero", () => {
  const html = goalDetailScreen(status({
    cost: { ok: true, usage_recorded: 2, worker_tokens: { totals: {}, dollars: { amounts: {} } }, unknown: [] },
  }));
  assert.match(html, /No priced line/);
  assert.match(html, /No token total was recorded/);
  assert.match(html, /Every measure the cost sheet reports has a source/);
});

// verifies: B-76a22449
test("the work item the next action names is marked as the one moving", () => {
  const html = goalDetailScreen(status());
  assert.match(html, /data-work="WORK-0003"[^]*?moving now/);
  assert.doesNotMatch(html, /data-work="WORK-0001"[^]*?moving now<\/span><\/li><li class="row work work-active"/);
});

// verifies: B-76a22449
test("no screen content is injected from a record's own text", () => {
  const html = goalDetailScreen(status({
    title: "<script>alert(1)</script>",
    catalog: { ok: true, count: 1, groups: [{ name: "<img src=x>", children: [], behaviors: [] }] },
  }));
  assert.doesNotMatch(html, /<script>alert/);
  assert.doesNotMatch(html, /<img src=x>/);
});
