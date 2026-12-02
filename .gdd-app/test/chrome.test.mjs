// Process designer: Rodney Willis
// WORK-0007: the top bar. The countdown is the part worth the most tests —
// drawn from the controller's deadline rather than a local timer, it has to be
// right when a render comes late, and it has to say so rather than guess when
// the controller cannot state the timing.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  NAV, ALL_WORK, navLinks, unfinishedGoals, releaseOptions, selectedOption,
  releaseChip, checkpointDeadline, clockText, countdown, freshness,
  freshnessLabel, runningChip, learnToggle, topBar,
} from "../client/chrome.js";
import { HELP } from "../client/help.js";

const RELEASES = {
  ok: true,
  releases: [
    { id: "REL-a", title: "Alpha", status: "planned", members: 3, rollup: { accepted: 0, satisfied: 1, active: 2 } },
    { id: "REL-b", title: "Beta", status: "ready", members: 4, rollup: { accepted: 4 } },
    { id: "REL-c", title: "Gamma", status: "deployed", members: 2, rollup: { accepted: 1 } },
    { id: "REL-d", title: "Delta", status: "verified", members: 1, rollup: { accepted: 0, satisfied: 1 } },
  ],
};

test("the bar offers the prototype's four destinations and marks the current one", () => {
  // verifies: none — Checks top-bar navigation layout (NAV/navLinks), which carries governs: none.
  assert.deepEqual(NAV.map((item) => item.label), ["Pipeline", "Defects", "Outcomes", "Cost"]);
  const markup = navLinks("defects");
  for (const item of NAV) assert.equal(markup.includes(`href="#/${item.path}"`), true, item.path);
  assert.equal(markup.includes(`class="nav current" aria-current="page">Defects`), true);
  assert.equal((markup.match(/aria-current="page"/g) || []).length, 1);
});

test("the release filter lists only releases with work left on them", () => {
  // verifies: B-3bec4bbf
  const options = releaseOptions(RELEASES);
  assert.deepEqual(options.map((option) => option.id), [ALL_WORK, "REL-a", "REL-d"]);
  // Beta's goals are all accepted; Gamma is deployed. Neither is somewhere to
  // scope the pipeline to.
  assert.equal(options[1].goals, 3);
  assert.equal(options[1].status, "planned");
  assert.equal(options[0].label, "All work");
});

test("a satisfied goal counts as work left, because it is waiting for a person", () => {
  // verifies: B-3bec4bbf
  assert.equal(unfinishedGoals({ members: 3, rollup: { accepted: 0, satisfied: 3 } }), 3);
  assert.equal(unfinishedGoals({ members: 3, rollup: { accepted: 3 } }), 0);
  // No rollup, no members, a rollup that is not an object: a count, not a throw.
  assert.equal(unfinishedGoals({ goals: ["G-1", "G-2"] }), 2);
  assert.equal(unfinishedGoals({ members: 2, rollup: null }), 2);
  assert.equal(unfinishedGoals(null), 0);
});

test("a refused or malformed releases read narrows the filter instead of taking the bar down", () => {
  // verifies: B-3bec4bbf
  for (const read of [null, undefined, { ok: false, code: "nope" }, { ok: true }, { ok: true, releases: "no" }, { ok: true, releases: [{ status: "planned" }] }]) {
    assert.deepEqual(releaseOptions(read).map((option) => option.id), [ALL_WORK], JSON.stringify(read));
  }
});

test("the chip falls back to All work when the remembered release is gone", () => {
  // verifies: B-3bec4bbf
  const options = releaseOptions(RELEASES);
  assert.equal(selectedOption(options, "REL-vanished").id, ALL_WORK);
  assert.equal(selectedOption(options, "REL-d").label, "Delta");
  const markup = releaseChip(options, "REL-d");
  assert.equal(markup.includes(`value="REL-d" selected`), true);
  assert.equal(markup.includes("verified, 1 goal left"), true);
  assert.equal(markup.includes("planned, 3 goals left"), true);
});

test("the countdown is computed from the controller's deadline, not a local timer", () => {
  // verifies: B-3bdd4d02
  const checkpoint = { remaining_ms: 2 * 60 * 60 * 1000, stretch: 82, state: "running" };
  const readAt = 1_000_000;
  const deadline = checkpointDeadline(checkpoint, readAt);
  assert.equal(deadline, readAt + checkpoint.remaining_ms);
  // A render an hour after the read shows an hour less, with no timer kept.
  assert.equal(countdown(deadline, readAt + 3_600_000).text, "1:00:00");
  assert.equal(countdown(deadline, readAt).text, "2:00:00");
});

test("the countdown turns orange under thirty minutes and red when it is due", () => {
  // verifies: B-3bdd4d02
  const now = 1_000_000;
  assert.equal(countdown(now + 31 * 60_000, now).tone, "ample");
  assert.equal(countdown(now + 29 * 60_000, now).tone, "soon");
  const due = countdown(now - 1, now);
  assert.equal(due.tone, "due");
  assert.equal(due.due, true);
  assert.equal(due.text, "0:00:00");
});

test("a checkpoint the controller cannot time says so rather than showing a clock", () => {
  // verifies: B-3bdd4d02
  for (const checkpoint of [null, {}, { remaining_ms: null }, { remaining_ms: "soon" }, { timing: "unknown" }]) {
    assert.equal(checkpointDeadline(checkpoint, 1_000), null, JSON.stringify(checkpoint));
  }
  assert.equal(checkpointDeadline({ remaining_ms: 10 }, null), null);
  const unknown = countdown(null, 1_000);
  assert.equal(unknown.known, false);
  assert.equal(unknown.tone, "unknown");
  assert.equal(unknown.text, "checkpoint time unknown");
});

test("the clock reads h:mm:ss and never counts below zero", () => {
  // verifies: B-3bdd4d02
  assert.equal(clockText(0), "0:00:00");
  assert.equal(clockText(-5000), "0:00:00");
  assert.equal(clockText(61_000), "0:01:01");
  assert.equal(clockText(36_000_000), "10:00:00");
});

test("the freshness label counts from the last successful read", () => {
  // verifies: none — Checks top-bar freshness formatting (freshness/freshnessLabel), which carries governs: none.
  const now = 1_000_000_000;
  assert.equal(freshness(now - 2_000, now), "Read 2s ago");
  assert.equal(freshness(now - 90_000, now), "Read 1m ago");
  assert.equal(freshness(now - 7_200_000, now), "Read 2h ago");
  assert.equal(freshness(now - 172_800_000, now), "Read 2d ago");
  // A clock that went backwards reads as this instant, not a negative age.
  assert.equal(freshness(now + 5_000, now), "Read 0s ago");
  assert.equal(freshness(null, now), "Not read yet");
  assert.equal(freshnessLabel(now - 2_000, now).includes("Read 2s ago"), true);
});

test("the running chip carries the session state, stretch and goal count, and opens the goal", () => {
  // verifies: B-3bdd4d02
  const checkpoint = { state: "running", stretch: 82, remaining_ms: 600_000 };
  const markup = runningChip({
    checkpoint, activeGoals: 1, runningGoal: "GOAL-2026-11-x",
    deadline: 1_600_000, now: 1_000_000,
  });
  assert.equal(markup.includes(`href="#/goal/GOAL-2026-11-x"`), true);
  assert.equal(markup.includes("running"), true);
  assert.equal(markup.includes("stretch 82"), true);
  assert.equal(markup.includes("1 goal<"), true);
  assert.equal(markup.includes("0:10:00"), true);
  assert.equal(markup.includes("tone-soon"), true);
});

test("with no session the chip says so instead of drawing a clock over nothing", () => {
  // verifies: B-3bdd4d02
  assert.equal(runningChip({}).includes("No session running"), true);
  assert.equal(runningChip({}).includes("countdown"), false);
  // A session with no goal to open is a span, not a dead link.
  const idle = runningChip({ checkpoint: { state: "paused", stretch: 3, remaining_ms: 0 }, deadline: 1, now: 2 });
  assert.equal(idle.startsWith("<span"), true);
  assert.equal(idle.includes("stretch 3"), true);
});

test("the Learn mode toggle reports whether it is on", () => {
  // verifies: none — Checks Learn mode toggle button markup (learnToggle), which carries governs: none.
  assert.equal(learnToggle(false).includes(`aria-pressed="false"`), true);
  assert.equal(learnToggle(true).includes(`aria-pressed="true"`), true);
  assert.equal(learnToggle(true).includes("current"), true);
});

test("every element in the bar that offers help has an entry in the table", () => {
  // verifies: B-4de1164e
  const markup = topBar({
    active: "cost", releases: RELEASES, selectedRelease: "REL-a",
    checkpoint: { state: "running", stretch: 82, remaining_ms: 600_000 },
    activeGoals: 2, runningGoal: "GOAL-x", readAt: 1_000_000, now: 1_002_000,
  });
  const keys = [...markup.matchAll(/data-help="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(keys)].sort(), ["learn", "nav", "read", "release", "running"]);
  for (const key of keys) assert.equal(Object.hasOwn(HELP, key), true, key);
});

test("the bar renders in the prototype's order", () => {
  // verifies: none — Checks top-bar section ordering in topBar, which carries governs: none.
  const markup = topBar({ releases: RELEASES, readAt: 1_000, now: 1_000 });
  const order = ["<nav", "release-chip", "running-chip", "freshness", "learn-toggle"];
  let at = -1;
  for (const token of order) {
    const found = markup.indexOf(token);
    assert.equal(found > at, true, `${token} out of order`);
    at = found;
  }
});
