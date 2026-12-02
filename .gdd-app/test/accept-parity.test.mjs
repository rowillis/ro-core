// Process designer: Rodney Willis
// Parity between the built Accept screens and this plan's own prototype,
// .gdd/plans/2026-09-accepting-satisfied-goals-in-the-ui.prototype.html, for
// the same fixture. The prototype is a React tree this app may not run (no
// browser, no jsdom), so parity is asserted the way parity.test.mjs asserts
// it for the control-surface screens: over content. The fixture is the
// prototype's own twelve seed goals, read out of its source; the built
// screens must split them as the prototype's eligibility rule does, and must
// say what the prototype says in each place the plan names — the selection
// bar, the form, the three buckets, and the headline for each result shape.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { acceptForm, batchResultPanel, planBatch, resultHeadline } from "../client/accept.js";
import { repoKind } from "../../.gdd-controller/lib/bundle.mjs";

// The prototype is this repository's own plan document, which the package does not ship, so an adopter skips the parity cases.
const SOURCE = repoKind(fileURLToPath(new URL("../..", import.meta.url)).replace(/[\\/]$/, "")).kind === "process_source";
const ADOPTER_SKIP = SOURCE ? false : "the accept prototype is a process-source plan document, and this checkout has no .gdd-source.json";
const PROTOTYPE = SOURCE ? readFileSync(new URL("../../.gdd/plans/2026-09-accepting-satisfied-goals-in-the-ui.prototype.html", import.meta.url), "utf8") : "";

/** The prototype's CORE_SEEDS, as goals: slug, title and status of each. */
function seedGoals() {
  const start = PROTOTYPE.indexOf("const CORE_SEEDS: Seed[] = [");
  assert.ok(start !== -1, "the prototype no longer declares CORE_SEEDS");
  const block = PROTOTYPE.slice(start, PROTOTYPE.indexOf("];", start));
  const goals = [...block.matchAll(/slug: "([^"]+)", title: "([^"]+)",.*?status: "([a-z_]+)"/g)]
    .map(([, slug, title, status]) => ({ id: `GOAL-${slug}`, title, status }));
  assert.equal(goals.length, 12, "the seed fixture changed shape");
  return goals;
}

// The select-all bar this once also checked belonged to the Goals list, which
// the Pipeline replaced; the predicate it split on is still the prototype's.
// verifies: B-d12c8443, B-6f653b9a
test("parity: eligibility is the prototype's one predicate, and a batch over its fixture splits as it does", { skip: ADOPTER_SKIP }, () => {
  assert.match(PROTOTYPE, /function isEligible\(g: Goal\): boolean \{ return g\.status === ACCEPTABLE; \}/);
  assert.match(PROTOTYPE, /const ACCEPTABLE: GoalStatus = "satisfied";/);
  const goals = seedGoals();
  const ids = goals.map((goal) => goal.id);
  const plan = planBatch(goals, ids);
  const satisfied = goals.filter((goal) => goal.status === "satisfied");
  assert.deepEqual(plan.eligible, satisfied.map((goal) => goal.id));
  assert.deepEqual(plan.skipped.map((row) => row.because), goals.filter((goal) => goal.status !== "satisfied").map((goal) => goal.status));
});

// verifies: B-d12c8443, B-6f653b9a
test("parity: the form says what the prototype's form says", { skip: ADOPTER_SKIP }, () => {
  const goals = seedGoals();
  const html = acceptForm({ goals, goalIds: goals.map((goal) => goal.id), from: "list", name: "Rodney Willis" });
  for (const text of [
    "goal accept is tier 2: the controller refuses it without --approved-by naming the person who accepted.",
    "Who is accepting these outcomes?",
    "Cancel stops the action and writes nothing. The controller is never called.",
    "the same command with a different --goal. A refusal on one does not stop the rest.",
    "Nothing in this selection is satisfied. Submitting sends no command and returns a result whose skipped",
  ]) {
    assert.ok(PROTOTYPE.includes(text), `the prototype no longer says: ${text}`);
    assert.ok(html.includes(text) || acceptForm({ goals, goalIds: [goals[6].id], from: "detail" }).includes(text), `the built form does not say: ${text}`);
  }
  assert.match(html, /Authorize and accept 6 goals/);
  assert.match(PROTOTYPE, /`Authorize and accept \$\{plan\.eligible\.length\} goals`/);
});

// verifies: B-ca00cb4d, B-6f653b9a
test("parity: the result carries the prototype's three buckets, their reasons, and its headline for every shape", { skip: ADOPTER_SKIP }, () => {
  const result = {
    approved_by: "Rodney Willis", from: "list", invocations: [["a"], ["b"]],
    succeeded: [{ goal_id: "GOAL-x", moved_to: "accepted" }],
    skipped: [{ goal_id: "GOAL-y", because: "active" }],
    refused: [{ goal_id: "GOAL-z", code: "not_satisfied", message: "m" }],
  };
  const html = batchResultPanel(result);
  for (const why of [
    "The controller accepted these. Each moved to the status named beside it.",
    "What this screen decided not to send, because the status it had read was not satisfied. No command ran for these.",
    "Nothing in this bucket for this batch.",
  ]) {
    assert.ok(PROTOTYPE.includes(why), `the prototype no longer says: ${why}`);
  }
  assert.ok(html.includes("The controller accepted these. Each moved to the status named beside it."));
  assert.ok(html.includes("What this screen decided not to send, because the status it had read was not satisfied. No command ran for these."));
  for (const bucket of ["succeeded", "skipped", "refused"]) {
    assert.ok(PROTOTYPE.includes(`data-bucket="${bucket}"`));
    assert.ok(html.includes(`data-bucket="${bucket}"`));
  }

  // Every headline template the prototype draws, and the built one for the same counts.
  const cases = [
    [{ succeeded: 2, skipped: 0, refused: 0 }, "2 of 2 accepted", "`${r.succeeded.length} of ${n} accepted`"],
    [{ succeeded: 1, skipped: 1, refused: 1 }, "1 of 3 accepted — the rest did not run or were refused", "`${r.succeeded.length} of ${n} accepted — the rest did not run or were refused`"],
    [{ succeeded: 0, skipped: 0, refused: 2 }, "Nothing was accepted — 2 refused", "`Nothing was accepted — ${r.refused.length} refused`"],
    [{ succeeded: 0, skipped: 3, refused: 0 }, "Nothing was sent — 3 skipped", "`Nothing was sent — ${r.skipped.length} skipped`"],
    [{ succeeded: 0, skipped: 1, refused: 1 }, "Nothing was accepted — 1 skipped, 1 refused", "`Nothing was accepted — ${r.skipped.length} skipped, ${r.refused.length} refused`"],
  ];
  const rows = (n) => Array.from({ length: n }, (_, i) => ({ goal_id: `GOAL-${i}` }));
  for (const [counts, built, template] of cases) {
    assert.ok(PROTOTYPE.includes(template), `the prototype no longer draws ${template}`);
    assert.equal(resultHeadline({ succeeded: rows(counts.succeeded), skipped: rows(counts.skipped), refused: rows(counts.refused) }), built);
  }
});
