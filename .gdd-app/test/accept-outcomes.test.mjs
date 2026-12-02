// Process designer: Rodney Willis
// Batch accept over a goal whose proposed outcomes a person has not reviewed:
// the controller refuses it outcome_unreviewed, and the result names the
// outcomes still waiting beside the refusal.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { batchResultPanel, runBatch } from "../client/accept.js";
import { satisfiedWithEntries } from "../../.gdd-controller/test-support/acceptance-fixture.mjs";
import { invoke } from "../lib/commands.mjs";
import { rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const GOALS = [
  { id: "GOAL-a", title: "A", status: "satisfied" },
  { id: "GOAL-c", title: "C", status: "satisfied" },
];

function fakeServer(decide) {
  const cards = new Map();
  let next = 0;
  return async (path, body) => {
    if (path === "/api/invoke") {
      const id = `card-${next += 1}`;
      cards.set(id, { goal: body.flags.goal });
      return { ok: true, card: { id, command: body.command } };
    }
    if (path === "/api/approvals/approve") {
      const held = cards.get(body.card);
      const id = `card-${next += 1}`;
      cards.set(id, held);
      return { ok: true, card: { id, spawn_argv: ["node", "gdd.mjs", "goal", "accept", "--goal", held.goal, "--approved-by", body.approved_by] } };
    }
    if (path === "/api/approvals/run") return decide(cards.get(body.card).goal);
    throw new Error(`unexpected ${path}`);
  };
}

// verifies: B-64de1e1a, B-df19dd19
test("a goal refused outcome_unreviewed is a refused row naming the outcomes awaiting review, and the rest of the batch still runs", async () => {
  const post = fakeServer((goal) => (goal === "GOAL-a"
    ? {
      ok: false, code: "outcome_unreviewed", message: "GOAL-a proposed or names O-7d21e0a4, still proposed",
      details: { goal_id: "GOAL-a", outcomes: [{ outcome_id: "O-7d21e0a4", statement: "People see it." }] }, answered_by: "controller",
    }
    : { ok: true, command: "goal accept", goal_id: goal, goal: { id: goal, status: "accepted" } }));
  const result = await runBatch({ post, goals: GOALS, goalIds: ["GOAL-a", "GOAL-c"], approvedBy: "Rodney Willis", from: "list" });
  assert.deepEqual(result.refused, [{
    goal_id: "GOAL-a", code: "outcome_unreviewed", message: "GOAL-a proposed or names O-7d21e0a4, still proposed", outcomes: ["O-7d21e0a4"], outcome_statements: { "O-7d21e0a4": "People see it." },
  }]);
  assert.deepEqual(result.succeeded, [{ goal_id: "GOAL-c", moved_to: "accepted" }]);
  const html = batchResultPanel(result);
  assert.match(html, /<code class="refusal-code">outcome_unreviewed<\/code>/);
  assert.match(html, /data-unreviewed-outcomes="1">Awaiting your review: <span>People see it.<\/span> \(<code>O-7d21e0a4<\/code>\)/);
  // Any other refusal carries no outcome list.
  const other = await runBatch({
    post: fakeServer(() => ({ ok: false, code: "not_satisfied", message: "no", details: { outcomes: [{ outcome_id: "O-1" }] }, answered_by: "controller" })),
    goals: GOALS, goalIds: ["GOAL-a"], approvedBy: "Rodney Willis", from: "detail",
  });
  assert.equal(other.refused[0].outcomes, undefined);
});

// verifies: B-df19dd19, B-64de1e1a, B-ca00cb4d
test("refused outcomes retain supplied statements and source-qualified gaps without interpreting malformed metadata", async () => {
  for (const statement of [undefined, null, "", "   ", 42, { text: "Do not infer" }, ["Do not infer"], "O-probe", '<img onerror="evil()"> & literal']) {
    const answer = { ok: false, answered_by: "controller", code: "outcome_unreviewed", message: "Original refusal", details: { outcomes: [{ outcome_id: "O-probe", statement }, null, { outcome_id: 42 }, { unknown: "Do not infer" }] } };
    const result = await runBatch({ post: fakeServer(() => answer), goals: GOALS, goalIds: ["GOAL-a"], approvedBy: "Fixture reviewer", from: "list" });
    assert.equal(result.refused.length, 1);
    assert.equal(result.refused[0].code, answer.code);
    assert.equal(result.refused[0].message, answer.message);
    assert.deepEqual(result.refused[0].outcomes, ["O-probe"]);
    assert.deepEqual(result.invocations, [["node", "gdd.mjs", "goal", "accept", "--goal", "GOAL-a", "--approved-by", "Fixture reviewer"]]);
    const html = batchResultPanel(result);
    const reference = html.match(/data-unreviewed-outcomes="1">([^]*?)<\/p>/)[1];
    if (typeof statement === "string" && statement.trim()) {
      assert.ok(reference.indexOf("</span>") < reference.indexOf("<code>O-probe</code>"));
      assert.ok(!reference.includes("Description unavailable"));
      if (statement === "O-probe") assert.match(reference, /<span>O-probe<\/span> \(<code>O-probe<\/code>\)/);
      if (statement.startsWith("<img")) assert.ok(reference.includes("&lt;img"));
    } else assert.match(reference, /Description unavailable[^]*O-probe[^]*goal accept refusal details.outcomes.statement: no usable description/);
    assert.ok(!html.includes("<img"));
    assert.ok(!reference.includes("Do not infer"));
  }
  for (const details of [undefined, null, { outcomes: {} }, { outcomes: [null, 42, "O-unrecognized", { statement: "No identity" }] }]) {
    const result = await runBatch({ post: fakeServer(() => ({ ok: false, answered_by: "controller", code: "outcome_unreviewed", message: "Original refusal", details })), goals: GOALS, goalIds: ["GOAL-a"], approvedBy: "Fixture reviewer" });
    assert.equal(result.refused[0].outcomes, undefined);
    assert.ok(!batchResultPanel(result).includes("data-unreviewed-outcomes"));
  }
  const legacy = { approved_by: "Fixture reviewer", from: "list", invocations: [], succeeded: [], skipped: [], unsent: [], unknown: [], refused: [{ goal_id: "GOAL-a", code: "outcome_unreviewed", message: "Original refusal", outcomes: ["O-only-id"] }] };
  assert.match(batchResultPanel(legacy), /Description unavailable[^]*O-only-id[^]*goal accept refusal details.outcomes.statement/);
});

// verifies: B-df19dd19, B-64de1e1a, B-ca00cb4d
test("an actual disposable controller refusal supplies the outcome statement through the batch result", async (t) => {
  const fixture = satisfiedWithEntries();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const controller = (...args) => {
    const result = spawnSync(process.execPath, [join(fixture.root, ".gdd-controller/gdd.mjs"), "--workspace", fixture.root, ...args], { encoding: "utf8" });
    return JSON.parse(result.stdout);
  };
  const area = controller("area", "propose", "--name", "Fixture presentation");
  assert.equal(area.ok, true, JSON.stringify(area));
  assert.equal(controller("area", "confirm", "--area", area.area_id, "--approved-by", "Fixture human").ok, true);
  const statement = 'People read <img onerror="evil()"> as literal text.';
  const proposed = controller("outcome", "propose", "--statement", statement, "--area", area.area_id, "--goal", fixture.goalId);
  assert.equal(proposed.ok, true, JSON.stringify(proposed));
  const response = controller("goal", "accept", "--goal", fixture.goalId, "--approved-by", "Fixture human", "--reviewed", fixture.status.before_you_accept.digest);
  assert.equal(response.ok, false, JSON.stringify(response));
  assert.equal(response.code, "outcome_unreviewed");
  assert.equal(response.details.outcomes[0].statement, statement);
  // The real controller answer above is transported by the stand-in card API;
  // this is controller/schema proof, not a browser or real HTTP submission.
  const result = await runBatch({ post: fakeServer(() => ({ ...response, answered_by: "controller" })), goals: [{ id: fixture.goalId, title: "Probe", status: "satisfied" }], goalIds: [fixture.goalId], approvedBy: "Fixture human", from: "list" });
  assert.equal(result.refused[0].message, response.message);
  assert.deepEqual(result.refused[0].outcomes, [proposed.outcome_id]);
  assert.equal(result.succeeded.length, 0);
  const reference = batchResultPanel(result).match(/data-unreviewed-outcomes="1">([^]*?)<\/p>/)[1];
  assert.ok(reference.includes('People read &lt;img onerror=&quot;evil()&quot;&gt; as literal text.</span> (<code>' + proposed.outcome_id));
  assert.equal(invoke(fixture.root, "status", ["--goal", fixture.goalId]).status, "satisfied");
});
