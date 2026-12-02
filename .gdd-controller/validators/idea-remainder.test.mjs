// Process designer: Rodney Willis
// WORK-0009: the need and the remainder on the ideas read. What these hold is
// that a reader of the list gets the need the idea was captured for, and an
// honest count of what the idea still carries — answered questions, settled
// assumptions and weighed options leave nothing, and peeling a plan or a goal
// does not empty the remainder by itself.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ideaRemainder } from "../lib/audit.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const NOW = "2026-11-08T09:00:00Z";
const NEED = "a need long enough to validate here";

function gdd(workspace, args, { now = NOW } = {}) {
  const argv = ["--workspace", workspace, "--actor", "tester", ...args, "--now", now];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function workspace() {
  const root = fixtureDir("gdd-idea-remainder-");
  gdd(root, ["init"]);
  return root;
}

const row = (read, ideaId) => read.ideas.find((item) => item.id === ideaId);

// verifies: B-4ec15de4
test("the ideas list carries each idea's need, not only its title", () => {
  const root = workspace();
  const captured = gdd(root, ["idea", "capture", "--title", "Readable threads", "--need", NEED]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const listed = row(gdd(root, ["ideas"]), captured.idea_id);
  assert.equal(listed.need, NEED);
  assert.equal(listed.title, "Readable threads");
});

// verifies: B-4ec15de4
test("an idea with nothing open reads settled, with every count at zero", () => {
  const root = workspace();
  const captured = gdd(root, ["idea", "capture", "--title", "Nothing open", "--need", NEED]);
  const listed = row(gdd(root, ["ideas"]), captured.idea_id);
  assert.deepEqual(listed.remainder, {
    open_questions: 0,
    unsettled_assumptions: 0,
    unweighed_options: 0,
    constraints: 0,
    risks: 0,
    settled: true,
  });
});

// verifies: B-4ec15de4
test("open questions, uncertain assumptions, constraints and risks all count, and the idea is not settled", () => {
  const root = workspace();
  const captured = gdd(root, [
    "idea", "capture", "--title", "Plenty open", "--need", NEED,
    "--question", "Who reads this screen?",
    "--question", "What does it cost to read?",
    "--assumption", "People open the app daily|uncertain",
    "--assumption", "The read is fast enough|supported",
    "--constraint", "Reads only",
    "--risk", "The join is wrong",
  ]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const listed = row(gdd(root, ["ideas"]), captured.idea_id);
  assert.equal(listed.remainder.open_questions, 2);
  assert.equal(listed.remainder.unsettled_assumptions, 1);
  assert.equal(listed.remainder.constraints, 1);
  assert.equal(listed.remainder.risks, 1);
  assert.equal(listed.remainder.settled, false);
  // the older flat count stays, so a reader built against it still works
  assert.equal(listed.open_questions, 2);
});

// verifies: B-4ec15de4
test("answering a question takes it out of the remainder", () => {
  const root = workspace();
  const captured = gdd(root, ["idea", "capture", "--title", "One question", "--need", NEED, "--question", "Who reads this screen?"]);
  assert.equal(row(gdd(root, ["ideas"]), captured.idea_id).remainder.open_questions, 1);
  const answered = gdd(root, ["idea", "refine", "--idea", captured.idea_id, "--answer", "Q-0001|The person driving the release."]);
  assert.equal(answered.ok, true, JSON.stringify(answered));
  const listed = row(gdd(root, ["ideas"]), captured.idea_id);
  assert.equal(listed.remainder.open_questions, 0);
  assert.equal(listed.remainder.settled, true);
});

// verifies: B-4ec15de4
test("a contradicted assumption is unsettled, and an unassessed option is unweighed", () => {
  assert.deepEqual(ideaRemainder({
    assumptions: [{ assessment: "contradicted" }, { assessment: "supported" }],
    solution_options: [{ assessment: "unassessed" }, { assessment: "preferred" }, { assessment: "rejected" }],
  }), {
    open_questions: 0,
    unsettled_assumptions: 1,
    unweighed_options: 1,
    constraints: 0,
    risks: 0,
    settled: false,
  });
});

// verifies: B-4ec15de4
test("an idea record with no lists at all reads settled rather than failing", () => {
  assert.deepEqual(ideaRemainder({}), {
    open_questions: 0,
    unsettled_assumptions: 0,
    unweighed_options: 0,
    constraints: 0,
    risks: 0,
    settled: true,
  });
});
