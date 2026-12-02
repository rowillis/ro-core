// Process designer: Rodney Willis
// The operator-facing write surface. The server mechanism is proven in
// writes.test.mjs; this is the other half of SC-0001 and SC-0005 — that a
// person can actually see the argv before it runs, and that a refusal reaches
// them as an answer rather than vanishing.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { activityScreen, approvalCard, argvBlock, outcomePanel } from "../client/write-surface.js";
import { goalDetailScreen } from "../client/goal-detail.js";

const heldCard = {
  id: "CARD-1",
  command: "goal accept",
  tier: "T2-controller",
  gate: "the controller refuses this command without --approved-by naming a person",
  spawn_argv: ["/w/.gdd-controller/gdd.mjs", "--workspace", "/w", "goal", "accept", "--goal", "GOAL-x"],
};

// verifies: B-3654a219
test("the argv is shown one argument per line, so a space inside one is visible", () => {
  // Joined into a string, an argument containing a space is indistinguishable
  // from two arguments — and "the exact argv" is the claim being made.
  const block = argvBlock(["goal", "amend", "--outcome", "two words"]);
  assert.equal((block.match(/<li>/g) || []).length, 4, "the argv was not rendered one argument per line");
  assert.ok(block.includes("two words"));
});

// verifies: B-fb3f721a
test("a held T2 card asks for a name and does not claim to show the whole line", () => {
  const html = approvalCard(heldCard);
  assert.ok(html.includes("card-approver"), "no name field on a T2 card");
  assert.ok(html.includes("card-approve"), "no authorize button on a T2 card");
  assert.equal(html.includes("card-run"), false, "a card with no name offered to run");
  // Honest about being a prefix rather than quietly showing one. Checked
  // against the ARGV block specifically: the gate sentence legitimately names
  // `--approved-by` as the flag the controller requires, which is prose about
  // the command rather than a claim about what will run.
  assert.equal(argvBlock(heldCard.spawn_argv).includes("--approved-by"), false,
    "the card claims a name nobody gave");
  assert.ok(html.includes("your name is appended"), "the card does not say the line is incomplete");
  assert.ok(html.includes(heldCard.gate), "the card does not name the authority stopping the caller");
});

// verifies: B-fb3f721a
test("a named card shows the complete argv and offers only to run it", () => {
  const named = {
    ...heldCard,
    approved_by: "Rodney Willis",
    spawn_argv: [...heldCard.spawn_argv, "--approved-by", "Rodney Willis"],
  };
  const html = approvalCard(named, { awaitingConfirmation: true });
  assert.ok(html.includes("card-run"), "a named card does not offer to run");
  assert.equal(html.includes("card-approver"), false, "a named card still asks for a name");
  assert.ok(html.includes("--approved-by"), "the completed argv omits the approval flag");
  assert.ok(html.includes("Rodney Willis"), "the completed argv omits the name");
  assert.ok(html.includes("nothing has run yet"), "the card does not say it has not run");
});

// verifies: B-fb3f721a
test("a T1 card confirms without asking for a name", () => {
  const html = approvalCard({ id: "C", command: "work start", tier: "T1", gate: null, spawn_argv: ["/g", "work", "start"] });
  assert.ok(html.includes("card-run"), "a T1 card does not offer to run");
  assert.equal(html.includes("card-approver"), false, "a T1 card asks for a name it does not need");
  assert.ok(html.includes("this changes state"), "a T1 card does not say it changes state");
});

// verifies: B-a99cd19c
test("a controller refusal is rendered as an answer, carrying its code", () => {
  // SC-0005: an ordinary outcome, not a crash and not a silent failure.
  const html = outcomePanel({ ok: false, code: "goal_not_satisfied", message: "GOAL-x is active, not satisfied" });
  assert.ok(html.includes("goal_not_satisfied"), "the refusal code is not shown");
  assert.ok(html.includes("GOAL-x is active, not satisfied"), "the refusal message is not shown");
  assert.ok(html.includes("nothing changed"), "the refusal does not say nothing changed");
  assert.ok(html.includes("outcome-ack"), "a refusal cannot be acknowledged");
});

// verifies: B-a99cd19c
test("a success is rendered as a result the operator can acknowledge", () => {
  const html = outcomePanel({ ok: true, command: "goal accept", goal_id: "GOAL-x" });
  assert.ok(html.includes("outcome-good"), "a success is not marked as one");
  assert.ok(html.includes("GOAL-x"));
  assert.ok(html.includes("outcome-ack"));
});

// verifies: B-b0786803
test("the activity screen shows what this checkout ran, newest first", () => {
  const html = activityScreen({
    ok: true,
    entries: [
      { at: "2026-09-22T10:00:00.000Z", command: "goals", tier: "T1", ok: true, provenance: {} },
      { at: "2026-09-22T11:00:00.000Z", command: "goal accept", tier: "T2-controller", ok: false, code: "goal_not_satisfied", provenance: { approved_by: "Rodney Willis" } },
    ],
  });
  assert.ok(html.indexOf("goal accept") < html.indexOf("goals"), "the log is not newest first");
  assert.ok(html.includes("goal_not_satisfied"), "a refused entry does not carry its code");
  assert.ok(html.includes("Rodney Willis"), "an approved entry does not name its approver");
  assert.ok(html.includes("2 invocations"));
});

// verifies: B-b0786803
test("an invocation that ran unrecorded says so, above its own outcome", () => {
  // "This happened and nothing wrote it down" is the more urgent fact: the
  // activity log is the only record that it ran at all. Shown on a success and
  // on a refusal alike, because both executed.
  for (const outcome of [
    { ok: true, command: "goal accept", activity_logged: false, activity_error: "the log was replaced" },
    { ok: false, code: "denied", message: "no", activity_logged: false, activity_error: "the log was replaced" },
  ]) {
    const html = outcomePanel(outcome);
    assert.match(html, /NOT recorded in the activity log/, "an unrecorded invocation was rendered as ordinary");
    assert.ok(html.includes("the log was replaced"), "the reason it went unrecorded is not shown");
  }
  // An ordinary outcome says nothing about logging, because nothing is wrong.
  assert.equal(/NOT recorded/.test(outcomePanel({ ok: true, command: "goal accept" })), false);
});

// verifies: B-b0786803
test("an empty activity log is an ordinary state, not a refusal", () => {
  const html = activityScreen({ ok: true, entries: [] });
  assert.ok(html.includes("Nothing has been run"), "an empty log is not described");
  assert.equal(html.includes("refusal"), false, "an empty log is rendered as a refusal");
});

// verifies: B-3654a219
test("Accept is offered regardless of status — eligibility is the controller's to decide", () => {
  // Showing the button only on `satisfied` put the controller's eligibility
  // rule in the renderer. That is a second copy of a rule the app does not
  // own, and it goes wrong silently when the controller's changes. Asking and
  // being refused carries the real reason; a hidden button carries none.
  for (const status of ["satisfied", "active", "accepted", "cancelled", "draft"]) {
    const html = goalDetailScreen({ ok: true, goal_id: "GOAL-x", title: "T", status });
    assert.ok(html.includes('data-accept-goal="GOAL-x"'), `${status} hid Accept, deciding eligibility in the client`);
    assert.ok(html.includes(`data-status="${status}"`), "the batch of one is not handed the status it was read with");
  }
});

// verifies: B-fb3f721a, B-f6516d05
test("a held T2 card prefills the last name this browser used, and still asks", () => {
  // Prefilling is not asserting. The name is in the field so a person running
  // a row of cards types it once; the argv shown is still the prefix, and the
  // button still says Authorize.
  const html = approvalCard(heldCard, { lastApprover: "Rodney Willis" });
  assert.ok(html.includes('value="Rodney Willis"'), "the field was not prefilled");
  assert.ok(html.includes("card-approve"), "a prefilled card offered to run without being authorized");
  assert.equal(html.includes("card-run"), false, "a prefilled name was treated as an authorization");
  assert.equal(argvBlock(heldCard.spawn_argv).includes("Rodney Willis"), false,
    "a prefilled name reached the argv before anyone pressed Authorize");
  assert.ok(html.includes(heldCard.gate), "the prefilled card dropped the gate sentence");
});

// verifies: B-fb3f721a, B-f6516d05
test("a prefilled name is escaped, and no name leaves the field empty", () => {
  const nasty = approvalCard(heldCard, { lastApprover: 'R" onfocus="x' });
  assert.equal(nasty.includes('onfocus="x"'), false, "a stored name was written into the markup unescaped");
  assert.ok(nasty.includes("&quot;"), "the stored name was not escaped");
  const bare = approvalCard(heldCard, { lastApprover: "" });
  assert.ok(bare.includes("card-approver"), "no name field when nothing is remembered");
  assert.equal(bare.includes("value="), false, "an empty name became an empty value attribute");
});

// verifies: B-fb3f721a, B-f6516d05
test("a T1 card never asks for a name, prefilled or not", () => {
  const html = approvalCard(
    { id: "C", command: "work start", tier: "T1", gate: null, spawn_argv: ["/g", "work", "start"] },
    { lastApprover: "Rodney Willis" },
  );
  assert.equal(html.includes("card-approver"), false, "a T1 card asked for an approver");
  assert.ok(html.includes("card-run"), "a T1 card does not offer to run");
});
