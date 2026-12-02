// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { canonicalDecisionKey, canonicalDecisionText } from "../lib/envelope.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const NOW = "2026-10-08T12:00:00Z";
delete process.env.GDD_CERTIFICATION_CONFIG;

function gdd(f, args, env = {}, now = NOW, json = true) {
  const argv = json
    ? [controller, "--workspace", f.root, "--now", now, "--json", ...args]
    : [controller, "--workspace", f.root, "--now", now, ...args];
  const result = spawnSync(process.execPath, fixtureControllerArgs(argv), {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, ...f.env, ...env },
  });
  if (!json) {
    assert.equal(result.status, 0, result.stderr + result.stdout);
    return result.stdout;
  }
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error(result.stderr + result.stdout);
  }
}

function good(res) {
  assert.equal(res.ok, true, JSON.stringify(res));
  return res;
}

function decisionFixture({
  amendment = true,
  criterion = "Old delivery check",
  reviewerText = "Coverage\n- SC-0001: MET\nVERDICT: PASS\n",
  effectPresent = false,
} = {}) {
  const root = fixtureDir("gdd-slice4-");
  spawnSync("git", ["init", "-q", root]);
  spawnSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-qm", "base"]);
  const f = { root, env: {} };
  const preload = join(root, "clock.mjs");
  writeFileSync(preload, `Date.now=()=>Date.parse(${JSON.stringify(NOW)});`);
  f.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS || ""} --import=${pathToFileURL(preload).href}`;
  good(gdd(f, ["init"]));
  spawnSync("git", ["-C", root, "add", "-A"]);
  spawnSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]);
  const cap = good(gdd(f, ["behavior", "capture", "--statement", "Delivery check rule holds.", "--applies-to", "src.mjs", "--defect", "Needs check"]));
  f.goal = good(gdd(f, [
    "goal", "start",
    "--title", "Slice 4 fixture",
    "--outcome", "Delivery remains mandatory",
    "--success", criterion,
    "--constraint", "Delivery cannot disappear",
    "--input-form", "none|fixture only tests controller routing",
    "--from-defect", cap.behavior_id,
  ])).goal_id;
  good(gdd(f, ["test", "registry", "init", "--goal", f.goal, "--empty", "--reason", "Fixture goal tests controller routing only"]));

  const bin = join(root, ".gdd", "test-bin");
  mkdirSync(bin, { recursive: true });
  const certScript = join(root, ".gdd", "certify-fixture.mjs");
  const auxFile = join(root, ".gdd", "certify-aux.txt");
  writeFileSync(auxFile, reviewerText);
  f.setReviewerAux = (text) => writeFileSync(auxFile, text);
  writeFileSync(certScript, `#!/usr/bin/env node
import { readFileSync } from "node:fs";
const brief = readFileSync(process.argv[2], "utf8");
const lines = brief.split("\\n");
const r = JSON.parse(lines[lines.indexOf("Report request:") + 1]);
const report = {
  protocol: r.protocol,
  request_id: r.request_id,
  subject_id: r.subject_id,
  phase: r.phase,
  corrects: r.corrects,
  complete: true,
  coverage: r.check_ids.map((check_id) => ({
    check_id,
    result: "met",
    finding_refs: [],
    rationale: "Verified by fixture",
    evidence: [{ kind: "command", reference: "node --test fixture", input_origin: "Fixture input", expected: "Pass", observed: "Pass" }],
  })),
  findings: [],
  assessments: [],
  proposed_verdict: r.phase === "certify" ? "PASS" : null,
};
const aux = readFileSync(${JSON.stringify(auxFile)}, "utf8");
process.stdout.write("GDD_REPORT_BEGIN\\n" + JSON.stringify(report) + "\\nGDD_REPORT_END\\n\\n" + aux);
`);
  chmodSync(certScript, 0o755);
  good(gdd(f, ["certify", "configure", "--reviewer", "fixture", "--invoke", `node ${certScript.replace(/\\/g, "/")} {brief}`, "--approved-by", "Fixture Person"]));

  const advisor = `#!/usr/bin/env node
const p = process.env.GDD_RUN_PROMPT;
const ref = JSON.parse(p.slice(p.lastIndexOf("Request reference: ") + 19).split("\\n")[0]);
const r = JSON.parse(require("node:fs").readFileSync(ref.request_file, "utf8"));
const judgment = { verdict: "preserved", rationale: "Checked delivery and obligations", evidence_refs: [] };
const absent = { verdict: "absent", rationale: "No retained stop", evidence_refs: [] };
const scopeEffect = process.env.EFFECT_PRESENT === "1" || ${effectPresent ? "true" : "false"}
  ? { verdict: "present", rationale: "Selected choice alters scope boundaries", evidence_refs: [] }
  : absent;
const report = {
  protocol: "gdd-proposal-assessment/1",
  request_id: r.request_id, goal_id: r.goal_id, decision_id: r.decision_id,
  proposal_id: r.proposal_id, proposal_revision: r.proposal_revision,
  proposal_digest: r.proposal_digest, reviewed_fingerprint: r.reviewed_fingerprint,
  complete: true, delivery: judgment, constraints: judgment,
  effects: { outcome_scope: scopeEffect, destructive_irreversible: absent, trust_regulated_data: absent, breaking: absent },
  amendments: (r.payload.amendment || []).map((op, index) => ({ index, target: op.target, before: op.before, after: op.after, judgment })),
};
console.log("GDD_REPORT_BEGIN\\n" + JSON.stringify(report) + "\\nGDD_REPORT_END");
`;
  if (process.platform === "win32") {
    const advisorCjs = join(bin, "claude.cjs");
    writeFileSync(advisorCjs, advisor);
    writeFileSync(join(bin, "claude"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath.replace(/\\/g, "/"))} ${JSON.stringify(advisorCjs.replace(/\\/g, "/"))} "$@"\n`);
  } else {
    writeFileSync(join(bin, "claude"), advisor);
  }
  chmodSync(join(bin, "claude"), 0o755);

  f.writeCoder = (decisionId, payload) => {
    const file = join(root, ".gdd", "proposal-input.json");
    writeFileSync(file, JSON.stringify(payload));
    const coder = `#!/usr/bin/env node
const { spawnSync } = require("node:child_process");
const r = spawnSync(process.execPath, [${JSON.stringify(controller)}, "--workspace", ${JSON.stringify(root)}, "decide", "propose", "--goal", ${JSON.stringify(f.goal)}, "--node", ${JSON.stringify(decisionId)}, "--proposal-file", ${JSON.stringify(file)}], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
process.stdout.write(r.stdout);
process.exitCode = r.status;
`;
    if (process.platform === "win32") {
      const coderCjs = join(bin, "codex.cjs");
      writeFileSync(coderCjs, coder);
      writeFileSync(join(bin, "codex"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath.replace(/\\/g, "/"))} ${JSON.stringify(coderCjs.replace(/\\/g, "/"))} "$@"\n`);
    } else {
      writeFileSync(join(bin, "codex"), coder);
    }
    chmodSync(join(bin, "codex"), 0o755);
  };

  f.env = { ...f.env, PATH: `${bin}${delimiter}${process.env.PATH}` };
  good(gdd(f, ["models", "set", "--role", "coder", "--rung", "codex draft high", "--approved-by", "Fixture Person"]));
  good(gdd(f, ["models", "set", "--role", "advisor", "--rung", "claude review high", "--approved-by", "Fixture Person"]));

  if (amendment) {
    f.decision = good(gdd(f, [
      "decide", "request", "--goal", f.goal,
      "--question", "How to check delivery?",
      "--trigger", "material_intent_change",
      "--option", "Better check",
      "--option", "Keep old check",
    ])).event.payload.node_id;
    const coverage = { delivered_behavior: "Same delivery", remaining_checks: ["Regression check"], removed_checks: [], removal_reason: "No checks removed" };
    const effect = { verdict: "absent", rationale: "No retained consequence", evidence_refs: [] };
    f.payload = {
      protocol: "gdd-decision-proposal/1",
      selected: "Better check",
      rejected: [{ option: "Keep old check", reason: "Less precise" }],
      rationale: "Preserves delivery with clearer criterion",
      outcome_ids: [],
      constraint_ids: ["CON-0001"],
      evidence_refs: [],
      coverage_before: coverage,
      coverage_after: coverage,
      effects: { outcome_scope: effect, destructive_irreversible: effect, trust_regulated_data: effect, breaking: effect, planned_break_authorization: null },
      amendment: [{ operation: "amend_success", target: "SC-0001", before: criterion, after: "Precise delivery check" }],
    };
    f.writeCoder(f.decision, f.payload);
  }
  return f;
}

function graphOf(f) {
  return JSON.parse(readFileSync(join(f.root, ".gdd/goals", f.goal, "graph.json"), "utf8"));
}

// verifies: B-7c72902f, B-b3fdbbf3
test("SC-0001: next emits apply_decision_amendment when support is current, assess_decision_proposal when expired or stale, and clears once applied", () => {
  const f = decisionFixture();
  good(gdd(f, ["run", "--goal", f.goal, "--role", "coder"]));
  const proposalId = graphOf(f).nodes.find((n) => n.attributes?.protocol === "gdd-bound-proposal/1").id;
  const assessed = good(gdd(f, ["proposal", "assess", "--goal", f.goal, "--proposal", proposalId]));

  let next = good(gdd(f, ["next", "--goal", f.goal]));
  assert.equal(next.action, "resolve_decision", JSON.stringify(next));
  assert.equal(next.human_authorization_required, false);

  good(gdd(f, [
    "decide", "resolve", "--goal", f.goal, "--node", f.decision,
    "--proposal", proposalId, "--assessment", assessed.assessment,
    "--chose", f.payload.selected,
    "--rejected", "Keep old check|Less precise",
    "--reason", f.payload.rationale,
  ]));

  // Current independent support -> apply_decision_amendment without pausing for a person.
  next = good(gdd(f, ["next", "--goal", f.goal]));
  assert.equal(next.action, "apply_decision_amendment", JSON.stringify(next));
  assert.equal(next.capability, "clarify");
  assert.equal(next.human_authorization_required, false);
  assert.deepEqual(next.node_ids, [f.decision]);
  assert.equal(next.run, `./gdd goal amend --goal ${f.goal} --decision ${f.decision} --proposal ${proposalId}`);

  // Expired support -> assess_decision_proposal without human stop.
  const expiredNext = good(gdd(f, ["next", "--goal", f.goal], {}, assessed.expires_at));
  assert.equal(expiredNext.action, "assess_decision_proposal", JSON.stringify(expiredNext));
  assert.equal(expiredNext.capability, "verify");
  assert.equal(expiredNext.human_authorization_required, false);
  assert.deepEqual(expiredNext.node_ids, [f.decision]);
  assert.equal(expiredNext.run, `./gdd proposal assess --goal ${f.goal} --proposal ${proposalId}`);

  // Semantic basis change (e.g., new evidence recorded) -> review_stale -> assess_decision_proposal, then renewed -> apply_decision_amendment.
  good(gdd(f, ["evidence", "record", "--goal", f.goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Unrelated test check passed"]));
  const staleNext = good(gdd(f, ["next", "--goal", f.goal]));
  assert.equal(staleNext.action, "assess_decision_proposal", JSON.stringify(staleNext));
  assert.equal(staleNext.run, `./gdd proposal assess --goal ${f.goal} --proposal ${proposalId}`);

  const renewed = good(gdd(f, ["proposal", "assess", "--goal", f.goal, "--proposal", proposalId]));
  assert.notEqual(renewed.assessment, assessed.assessment);
  const readyAgain = good(gdd(f, ["next", "--goal", f.goal]));
  assert.equal(readyAgain.action, "apply_decision_amendment", JSON.stringify(readyAgain));

  good(gdd(f, ["goal", "amend", "--goal", f.goal, "--decision", f.decision, "--proposal", proposalId]));
  const afterApply = good(gdd(f, ["next", "--goal", f.goal]));
  assert.notEqual(afterApply.action, "apply_decision_amendment");
  assert.notEqual(afterApply.action, "assess_decision_proposal");
});

// verifies: B-7c72902f, B-b3fdbbf3
test("SC-0001: next skips apply_decision_amendment when a resolved amendment is human-applied or superseded", () => {
  const f = decisionFixture();
  good(gdd(f, ["run", "--goal", f.goal, "--role", "coder"]));
  const proposalId = graphOf(f).nodes.find((n) => n.attributes?.protocol === "gdd-bound-proposal/1").id;
  const assessed = good(gdd(f, ["proposal", "assess", "--goal", f.goal, "--proposal", proposalId]));
  good(gdd(f, [
    "decide", "resolve", "--goal", f.goal, "--node", f.decision,
    "--proposal", proposalId, "--assessment", assessed.assessment,
    "--chose", f.payload.selected,
    "--rejected", "Keep old check|Less precise",
    "--reason", f.payload.rationale,
  ]));
  // Human supersedes SC-0001 directly with different text.
  good(gdd(f, ["goal", "amend", "--goal", f.goal, "--amend-success", "SC-0001=Human superseded delivery criterion", "--approved-by", "Fixture Person"]));
  const next = good(gdd(f, ["next", "--goal", f.goal]));
  assert.notEqual(next.action, "apply_decision_amendment");
  assert.notEqual(next.action, "assess_decision_proposal");
});

// verifies: B-1f2cb8d1, B-5ee48c5d
test("SC-0002 & Rule 17: canonicalDecisionKey suppresses canonicalized duplicates while preserving exact tokens, verbatim wordings, and closed kind validation", () => {
  // Canonicalized scope_gap equality: prose case, whitespace, trailing period.
  assert.equal(
    canonicalDecisionKey("scope_gap", "  Missing `FooBar` in src/Foo.ts for SC-0001 / O-2e1d1be2 / B-7c72902f with --DryRun. "),
    canonicalDecisionKey("scope_gap", "missing   `FooBar` in src/Foo.ts for   SC-0001 / O-2e1d1be2 / B-7c72902f with --DryRun"),
  );
  // Preserved tokens stay case/value distinct.
  assert.notEqual(canonicalDecisionKey("scope_gap", "missing `FooBar`"), canonicalDecisionKey("scope_gap", "missing `foobar`"));
  assert.notEqual(canonicalDecisionKey("scope_gap", "check src/Foo.ts"), canonicalDecisionKey("scope_gap", "check src/foo.ts"));
  assert.notEqual(canonicalDecisionKey("scope_gap", "pass --DryRun"), canonicalDecisionKey("scope_gap", "pass --dryrun"));
  assert.notEqual(canonicalDecisionKey("scope_gap", "fix SC-0001"), canonicalDecisionKey("scope_gap", "fix SC-0002"));
  assert.notEqual(canonicalDecisionKey("scope_gap", "check O-2e1d1be2"), canonicalDecisionKey("scope_gap", "check O-2e1d1be3"));
  assert.notEqual(canonicalDecisionText("timeout 10 ms"), canonicalDecisionText("timeout 20 ms"));

  // Verbatim (subject_id, proposed) deduplication on wording_correction.
  assert.equal(
    canonicalDecisionKey("wording_correction", { text: 'SC-0001 changes meaning "Print ISO time"', subject_id: "SC-0001", proposed: "Print ISO time" }),
    canonicalDecisionKey("wording_correction", { text: 'SC-0001:  CHANGES MEANING "Print ISO time"', subject_id: "SC-0001", proposed: "Print ISO time" }),
  );
  assert.notEqual(
    canonicalDecisionKey("wording_correction", { text: 'SC-0001 changes meaning "Print ISO time"', subject_id: "SC-0001", proposed: "Print ISO time" }),
    canonicalDecisionKey("wording_correction", { text: 'SC-0002 changes meaning "Print ISO time"', subject_id: "SC-0002", proposed: "Print ISO time" }),
  );
  assert.notEqual(
    canonicalDecisionKey("wording_correction", { text: 'SC-0001 changes meaning "Print ISO time"', subject_id: "SC-0001", proposed: "Print ISO time" }),
    canonicalDecisionKey("wording_correction", { text: 'SC-0001 changes meaning "print ISO time"', subject_id: "SC-0001", proposed: "print ISO time" }),
  );

  // Rule 17: closed kind set refuses unrecognized kind instead of inferring.
  assert.throws(() => canonicalDecisionKey("unknown_kind", "anything"), (err) => err?.code === "invalid_value");

  // End-to-end across certification rounds & brief display.
  const round1Text = [
    "Scope gaps (for decision)",
    "- Handle JSON errors in src/Foo.ts with --DryRun for `FooBar`.",
    "- Missing SC-0001 timeout bound.",
    "",
    "Wording corrections",
    '- SC-0001 changes meaning "Print ISO time"',
    "",
    "VERDICT: PASS",
    "",
  ].join("\n");
  const f = decisionFixture({ amendment: false, reviewerText: round1Text });
  let r1 = good(gdd(f, ["certify", "run", "--goal", f.goal]));
  if (!r1.verdict) r1 = good(gdd(f, ["certify", "run", "--goal", f.goal]));
  const e1 = good(gdd(f, [
    "evidence", "record", "--goal", f.goal, "--subject", f.goal,
    "--kind", "certification", "--verdict", "pass", "--basis", "verified",
    "--producer", "coder", "--certifier", "fixture",
    "--transcript-fingerprint", r1.transcript_fingerprint,
    "--summary", "Round 1 passed with gaps",
  ]));
  const e1Decisions = e1.event?.payload?.decision_ids || [];
  assert.equal(e1Decisions.length, 3, JSON.stringify(e1));

  // Resolve one scope gap (DEC-0002) and the wording correction (DEC-0003); leave DEC-0001 pending.
  good(gdd(f, ["decide", "answer", "--goal", f.goal, "--node", e1Decisions[1], "--choice", "The scope stands as stated", "--rationale", "Bounded cleanly", "--approved-by", "Fixture Person"]));
  good(gdd(f, ["decide", "answer", "--goal", f.goal, "--node", e1Decisions[2], "--choice", "Keep the wording as it stands", "--rationale", "Current phrasing is clear", "--approved-by", "Fixture Person"]));

  const brief = gdd(f, ["certify", "brief", "--goal", f.goal], {}, NOW, false);
  const heading = "Previously answered scope gaps & wording corrections:\n";
  const start = brief.indexOf(heading);
  assert.notEqual(start, -1, brief);
  const answeredSection = brief.slice(start + heading.length).split("\n\n")[0];
  assert.ok(answeredSection.includes("Missing SC-0001 timeout bound."), answeredSection);
  assert.ok(answeredSection.includes('SC-0001 changes meaning "Print ISO time"'), answeredSection);
  assert.ok(!answeredSection.includes("Handle JSON errors in src/Foo.ts with --DryRun for `FooBar`."), "pending scope gap stays out of answered section");

  // Round 2 repeats DEC-0001 (canonicalized), DEC-0002 (resolved canonicalized), DEC-0003 (verbatim subject_id+proposed), plus genuinely distinct cases.
  const round2Text = [
    "Scope gaps (for decision)",
    "-   handle   json errors in src/Foo.ts with --DryRun for `FooBar`  ",
    "- missing SC-0001 timeout bound",
    "-   handle json errors in src/foo.ts with --DryRun for `FooBar`",
    "",
    "Wording corrections",
    '- SC-0001: CHANGES MEANING "Print ISO time"',
    '- SC-0001 changes meaning "Print ISO time."',
    '- SC-0001 changes meaning "Alternative delivery phrasing"',
    "",
    "VERDICT: PASS",
    "",
  ].join("\n");
  f.setReviewerAux(round2Text);
  let r2 = good(gdd(f, ["certify", "run", "--goal", f.goal]));
  if (!r2.verdict) r2 = good(gdd(f, ["certify", "run", "--goal", f.goal]));
  const e2 = good(gdd(f, [
    "evidence", "record", "--goal", f.goal, "--subject", f.goal,
    "--kind", "certification", "--verdict", "pass", "--basis", "verified",
    "--producer", "coder", "--certifier", "fixture",
    "--transcript-fingerprint", r2.transcript_fingerprint,
    "--summary", "Round 2 repeats some and adds distinct cases",
  ]));
  // Only the 1 distinct path gap + 2 distinct wording proposals create new decisions (no duplicates of DEC-0001..0003).
  const e2Decisions = e2.event?.payload?.decision_ids || [];
  assert.equal(e2Decisions.length, 3, JSON.stringify(e2));
  const allDecisions = graphOf(f).nodes.filter((n) => n.type === "decision");
  assert.equal(allDecisions.length, 6);
});

// verifies: B-df5a75f5, B-7c72902f, B-a119f104
test("SC-0003: pending scope_gap and wording_correction decisions with routing=assessment drive propose -> assess -> resolve -> apply_decision_amendment automatically, stopping only on retained consequences", () => {
  const reviewText = [
    "Wording corrections",
    '- SC-0001 changes meaning "Clarified delivery check"',
    "",
    "Scope gaps (for decision)",
    "- Missing explicit empty input row",
    "",
    "VERDICT: PASS",
    "",
  ].join("\n");
  const f = decisionFixture({ amendment: false, reviewerText: reviewText });
  let round = good(gdd(f, ["certify", "run", "--goal", f.goal]));
  if (!round.verdict) round = good(gdd(f, ["certify", "run", "--goal", f.goal]));
  const rec = good(gdd(f, [
    "evidence", "record", "--goal", f.goal, "--subject", f.goal,
    "--kind", "certification", "--verdict", "pass", "--basis", "verified",
    "--producer", "coder", "--certifier", "fixture",
    "--transcript-fingerprint", round.transcript_fingerprint,
    "--summary", "Certification passed with wording and scope gap",
  ]));
  const [gapId, wordId] = rec.event?.payload?.decision_ids || [];
  assert.ok(gapId && wordId, JSON.stringify(rec));

  // Step 1: pending scope_gap proposes cleanly via next.
  let next = good(gdd(f, ["next", "--goal", f.goal]));
  assert.equal(next.action, "correct_decision_proposal", JSON.stringify(next));
  assert.equal(next.human_authorization_required, false);
  const coverage = { delivered_behavior: "Same delivery", remaining_checks: ["Regression check"], removed_checks: [], removal_reason: "No checks removed" };
  const absent = { verdict: "absent", rationale: "No retained stop", evidence_refs: [] };
  const effects = { outcome_scope: absent, destructive_irreversible: absent, trust_regulated_data: absent, breaking: absent, planned_break_authorization: null };

  // Propose keeping scope on gapId and assess/resolve without pausing for a person.
  f.writeCoder(gapId, {
    protocol: "gdd-decision-proposal/1",
    selected: "The scope stands as stated",
    rejected: [{ option: "Widen the scope", reason: "Not needed" }, { option: "File it for later", reason: "No follow-up needed" }],
    rationale: "Existing Input forms cover the bounded scope",
    outcome_ids: [], constraint_ids: ["CON-0001"], evidence_refs: [],
    coverage_before: coverage, coverage_after: coverage, effects,
  });
  good(gdd(f, ["run", "--goal", f.goal, "--role", "coder"]));
  next = good(gdd(f, ["next", "--goal", f.goal]));
  assert.equal(next.action, "assess_decision_proposal", JSON.stringify(next));
  assert.equal(next.human_authorization_required, false);
  const gapProp = graphOf(f).nodes.filter((n) => n.attributes?.protocol === "gdd-bound-proposal/1").at(-1).id;
  const gapAssessed = good(gdd(f, ["proposal", "assess", "--goal", f.goal, "--proposal", gapProp]));
  next = good(gdd(f, ["next", "--goal", f.goal]));
  assert.equal(next.action, "resolve_decision", JSON.stringify(next));
  assert.equal(next.human_authorization_required, false);
  good(gdd(f, [
    "decide", "resolve", "--goal", f.goal, "--node", gapId,
    "--proposal", gapProp, "--assessment", gapAssessed.assessment,
    "--chose", "The scope stands as stated",
    "--rejected", "Widen the scope|Not needed",
    "--rejected", "File it for later|No follow-up needed",
    "--reason", "Existing Input forms cover the bounded scope",
  ]));

  // Step 2: wording_correction proposes -> assesses -> resolves -> apply_decision_amendment -> amends SC-0001!
  next = good(gdd(f, ["next", "--goal", f.goal]));
  assert.equal(next.action, "correct_decision_proposal", JSON.stringify(next));
  assert.deepEqual(next.node_ids, [wordId]);
  assert.equal(next.human_authorization_required, false);

  f.writeCoder(wordId, {
    protocol: "gdd-decision-proposal/1",
    selected: "Change the wording as proposed",
    rejected: [{ option: "Keep the wording as it stands", reason: "Clarification is more accurate" }, { option: "Change the wording another way", reason: "Proposed text is exact" }],
    rationale: "Applies reviewer's exact wording without altering delivery",
    outcome_ids: [], constraint_ids: ["CON-0001"], evidence_refs: [],
    coverage_before: coverage, coverage_after: coverage, effects,
    amendment: [{ operation: "amend_success", target: "SC-0001", before: "Old delivery check", after: "Clarified delivery check" }],
  });
  good(gdd(f, ["run", "--goal", f.goal, "--role", "coder"]));
  next = good(gdd(f, ["next", "--goal", f.goal]));
  assert.equal(next.action, "assess_decision_proposal", JSON.stringify(next));
  assert.equal(next.human_authorization_required, false);
  const wordProp = graphOf(f).nodes.filter((n) => n.attributes?.protocol === "gdd-bound-proposal/1").at(-1).id;
  const wordAssessed = good(gdd(f, ["proposal", "assess", "--goal", f.goal, "--proposal", wordProp]));

  next = good(gdd(f, ["next", "--goal", f.goal]));
  assert.equal(next.action, "resolve_decision", JSON.stringify(next));
  assert.equal(next.human_authorization_required, false);
  good(gdd(f, [
    "decide", "resolve", "--goal", f.goal, "--node", wordId,
    "--proposal", wordProp, "--assessment", wordAssessed.assessment,
    "--chose", "Change the wording as proposed",
    "--rejected", "Keep the wording as it stands|Clarification is more accurate",
    "--rejected", "Change the wording another way|Proposed text is exact",
    "--reason", "Applies reviewer's exact wording without altering delivery",
  ]));

  next = good(gdd(f, ["next", "--goal", f.goal]));
  assert.equal(next.action, "apply_decision_amendment", JSON.stringify(next));
  assert.equal(next.human_authorization_required, false);
  assert.equal(next.run, `./gdd goal amend --goal ${f.goal} --decision ${wordId} --proposal ${wordProp}`);

  good(gdd(f, ["goal", "amend", "--goal", f.goal, "--decision", wordId, "--proposal", wordProp]));
  const updatedGoal = JSON.parse(readFileSync(join(f.root, ".gdd/goals", f.goal, "goal.json"), "utf8"));
  assert.equal(updatedGoal.success.find((s) => s.id === "SC-0001").statement, "Clarified delivery check");

  // Step 3: retained consequence stops set human_authorization_required: true.
  const retained = decisionFixture({ amendment: true, effectPresent: true });
  good(gdd(retained, ["run", "--goal", retained.goal, "--role", "coder"]));
  const retainedProp = graphOf(retained).nodes.find((n) => n.attributes?.protocol === "gdd-bound-proposal/1").id;
  const stopAssess = gdd(retained, ["proposal", "assess", "--goal", retained.goal, "--proposal", retainedProp]);
  assert.equal(stopAssess.code, "human_decision_required", JSON.stringify(stopAssess));
  const stoppedNext = good(gdd(retained, ["next", "--goal", retained.goal]));
  assert.equal(stoppedNext.action, "answer_decision");
  assert.equal(stoppedNext.human_authorization_required, true);
});

// verifies: B-7c72902f, B-b3fdbbf3
test("FIND-0001: resolvedAmendmentAction escalates without looping on assessment_rejected, retained stop, or assessment_mismatch", () => {
  // Case 1: reassessment returns assessment_rejected (positive: false, retained: [])
  const f = decisionFixture();
  good(gdd(f, ["run", "--goal", f.goal, "--role", "coder"]));
  const proposalId = graphOf(f).nodes.find((n) => n.attributes?.protocol === "gdd-bound-proposal/1").id;
  const assessed = good(gdd(f, ["proposal", "assess", "--goal", f.goal, "--proposal", proposalId]));
  good(gdd(f, [
    "decide", "resolve", "--goal", f.goal, "--node", f.decision,
    "--proposal", proposalId, "--assessment", assessed.assessment,
    "--chose", f.payload.selected,
    "--rejected", "Keep old check|Less precise",
    "--reason", f.payload.rationale,
  ]));
  good(gdd(f, ["evidence", "record", "--goal", f.goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Unrelated check"]));
  const rejectAdvisor = `#!/usr/bin/env node
const p = process.env.GDD_RUN_PROMPT;
const ref = JSON.parse(p.slice(p.lastIndexOf("Request reference: ") + 19).split("\\n")[0]);
const r = JSON.parse(require("node:fs").readFileSync(ref.request_file, "utf8"));
const ok = { verdict: "preserved", rationale: "Checked", evidence_refs: [] };
const bad = { verdict: "not_preserved", rationale: "Delivery altered", evidence_refs: [] };
const absent = { verdict: "absent", rationale: "No stop", evidence_refs: [] };
console.log("GDD_REPORT_BEGIN\\n" + JSON.stringify({
  protocol: "gdd-proposal-assessment/1",
  request_id: r.request_id, goal_id: r.goal_id, decision_id: r.decision_id,
  proposal_id: r.proposal_id, proposal_revision: r.proposal_revision,
  proposal_digest: r.proposal_digest, reviewed_fingerprint: r.reviewed_fingerprint,
  complete: true, delivery: bad, constraints: ok,
  effects: { outcome_scope: absent, destructive_irreversible: absent, trust_regulated_data: absent, breaking: absent },
  amendments: (r.payload.amendment || []).map((op, index) => ({ index, target: op.target, before: op.before, after: op.after, judgment: ok })),
}) + "\\nGDD_REPORT_END");
`;
  if (process.platform === "win32") {
    const rejectCjs = join(f.root, ".gdd/test-bin/claude.cjs");
    writeFileSync(rejectCjs, rejectAdvisor);
    writeFileSync(join(f.root, ".gdd/test-bin/claude"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath.replace(/\\/g, "/"))} ${JSON.stringify(rejectCjs.replace(/\\/g, "/"))} "$@"\n`);
  } else {
    writeFileSync(join(f.root, ".gdd/test-bin/claude"), rejectAdvisor);
  }
  const rejected = gdd(f, ["proposal", "assess", "--goal", f.goal, "--proposal", proposalId]);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, "assessment_rejected", JSON.stringify(rejected));
  const afterReject = good(gdd(f, ["next", "--goal", f.goal]));
  assert.equal(afterReject.action, "amend_goal", JSON.stringify(afterReject));
  assert.equal(afterReject.human_authorization_required, true);
  assert.match(afterReject.reason, /assessment_rejected/);

  // Case 2: corrupted positive evidence triggers assessment_mismatch -> pauses as amend_goal instead of looping assess
  const f2 = decisionFixture();
  good(gdd(f2, ["run", "--goal", f2.goal, "--role", "coder"]));
  const p2 = graphOf(f2).nodes.find((n) => n.attributes?.protocol === "gdd-bound-proposal/1").id;
  const a2 = good(gdd(f2, ["proposal", "assess", "--goal", f2.goal, "--proposal", p2]));
  good(gdd(f2, [
    "decide", "resolve", "--goal", f2.goal, "--node", f2.decision,
    "--proposal", p2, "--assessment", a2.assessment,
    "--chose", f2.payload.selected,
    "--rejected", "Keep old check|Less precise",
    "--reason", f2.payload.rationale,
  ]));
  const graphPath2 = join(f2.root, ".gdd/goals", f2.goal, "graph.json");
  const g2 = JSON.parse(readFileSync(graphPath2, "utf8"));
  g2.nodes.find((n) => n.id === a2.assessment).attributes.summary = "Tampered summary";
  writeFileSync(graphPath2, JSON.stringify(g2, null, 2) + "\n");
  const mismatchNext = good(gdd(f2, ["next", "--goal", f2.goal]));
  assert.equal(mismatchNext.action, "amend_goal", JSON.stringify(mismatchNext));
  assert.equal(mismatchNext.human_authorization_required, true);
  assert.match(mismatchNext.reason, /assessment_mismatch/);

  // Case 3: retained stop on reassessment of an already-resolved amendment emits amend_goal (not answer_decision)
  const f3 = decisionFixture();
  good(gdd(f3, ["run", "--goal", f3.goal, "--role", "coder"]));
  const p3 = graphOf(f3).nodes.find((n) => n.attributes?.protocol === "gdd-bound-proposal/1").id;
  const a3 = good(gdd(f3, ["proposal", "assess", "--goal", f3.goal, "--proposal", p3]));
  good(gdd(f3, [
    "decide", "resolve", "--goal", f3.goal, "--node", f3.decision,
    "--proposal", p3, "--assessment", a3.assessment,
    "--chose", f3.payload.selected,
    "--rejected", "Keep old check|Less precise",
    "--reason", f3.payload.rationale,
  ]));
  good(gdd(f3, ["evidence", "record", "--goal", f3.goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Stales basis"]));
  const retainedAssess = gdd(f3, ["proposal", "assess", "--goal", f3.goal, "--proposal", p3], { EFFECT_PRESENT: "1" });
  assert.equal(retainedAssess.code, "human_decision_required", JSON.stringify(retainedAssess));
  const retainedNext = good(gdd(f3, ["next", "--goal", f3.goal]));
  assert.equal(retainedNext.action, "amend_goal", JSON.stringify(retainedNext));
  assert.equal(retainedNext.human_authorization_required, true);
});

// verifies: B-7c72902f, B-b3fdbbf3
test("FIND-0002: resolvedAmendmentAction checks resolution digests, applicability, and before-values before emitting review_stale", () => {
  // Case 1: un-superseded multi-op amendment whose SC-0001 before-value changed immediately pauses without assess_decision_proposal
  const f = decisionFixture({ amendment: false });
  const dec = good(gdd(f, [
    "decide", "request", "--goal", f.goal,
    "--question", "How to expand delivery checks?",
    "--trigger", "material_intent_change",
    "--option", "Amend and add",
    "--option", "Keep old check",
  ])).event.payload.node_id;
  const coverage = { delivered_behavior: "Same delivery", remaining_checks: ["Regression check"], removed_checks: [], removal_reason: "No checks removed" };
  const effect = { verdict: "absent", rationale: "No retained consequence", evidence_refs: [] };
  const payload = {
    protocol: "gdd-decision-proposal/1",
    selected: "Amend and add",
    rejected: [{ option: "Keep old check", reason: "Incomplete" }],
    rationale: "Adds extra check while refining SC-0001",
    outcome_ids: [],
    constraint_ids: ["CON-0001"],
    evidence_refs: [],
    coverage_before: coverage,
    coverage_after: coverage,
    effects: { outcome_scope: effect, destructive_irreversible: effect, trust_regulated_data: effect, breaking: effect, planned_break_authorization: null },
    amendment: [
      { operation: "add_success", target: "SC-NEW", before: null, after: "Extra check" },
      { operation: "amend_success", target: "SC-0001", before: "Old delivery check", after: "Precise delivery check" },
    ],
  };
  f.writeCoder(dec, payload);
  good(gdd(f, ["run", "--goal", f.goal, "--role", "coder"]));
  const propId = graphOf(f).nodes.find((n) => n.attributes?.protocol === "gdd-bound-proposal/1").id;
  const assessed = good(gdd(f, ["proposal", "assess", "--goal", f.goal, "--proposal", propId]));
  good(gdd(f, [
    "decide", "resolve", "--goal", f.goal, "--node", dec,
    "--proposal", propId, "--assessment", assessed.assessment,
    "--chose", payload.selected,
    "--rejected", "Keep old check|Incomplete",
    "--reason", payload.rationale,
  ]));
  good(gdd(f, ["goal", "amend", "--goal", f.goal, "--amend-success", "SC-0001=Human revised check", "--approved-by", "Fixture Person"]));
  const immediatePause = good(gdd(f, ["next", "--goal", f.goal]));
  assert.equal(immediatePause.action, "amend_goal", JSON.stringify(immediatePause));
  assert.equal(immediatePause.human_authorization_required, true);
  assert.match(immediatePause.reason, /review_stale/);

  // Case 2: desynchronized resolution revision pauses immediately as amend_goal
  const f2 = decisionFixture();
  good(gdd(f2, ["run", "--goal", f2.goal, "--role", "coder"]));
  const p2 = graphOf(f2).nodes.find((n) => n.attributes?.protocol === "gdd-bound-proposal/1").id;
  const a2 = good(gdd(f2, ["proposal", "assess", "--goal", f2.goal, "--proposal", p2]));
  good(gdd(f2, [
    "decide", "resolve", "--goal", f2.goal, "--node", f2.decision,
    "--proposal", p2, "--assessment", a2.assessment,
    "--chose", f2.payload.selected,
    "--rejected", "Keep old check|Less precise",
    "--reason", f2.payload.rationale,
  ]));
  const gp2 = join(f2.root, ".gdd/goals", f2.goal, "graph.json");
  const graph2 = JSON.parse(readFileSync(gp2, "utf8"));
  graph2.nodes.find((n) => n.id === f2.decision).attributes.agent_resolution.revision = 999;
  writeFileSync(gp2, JSON.stringify(graph2, null, 2) + "\n");
  const revMismatch = good(gdd(f2, ["next", "--goal", f2.goal]));
  assert.equal(revMismatch.action, "amend_goal", JSON.stringify(revMismatch));
  assert.equal(revMismatch.human_authorization_required, true);
  assert.match(revMismatch.reason, /assessment_mismatch/);

  // Case 3: malformed proposal.assessed request pauses safely in selectNextAction without throwing
  const f3 = decisionFixture();
  good(gdd(f3, ["run", "--goal", f3.goal, "--role", "coder"]));
  const p3 = graphOf(f3).nodes.find((n) => n.attributes?.protocol === "gdd-bound-proposal/1").id;
  const a3 = good(gdd(f3, ["proposal", "assess", "--goal", f3.goal, "--proposal", p3]));
  good(gdd(f3, [
    "decide", "resolve", "--goal", f3.goal, "--node", f3.decision,
    "--proposal", p3, "--assessment", a3.assessment,
    "--chose", f3.payload.selected,
    "--rejected", "Keep old check|Less precise",
    "--reason", f3.payload.rationale,
  ]));
  const ep3 = join(f3.root, ".gdd/goals", f3.goal, "events.jsonl");
  const evLines3 = readFileSync(ep3, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  evLines3.findLast((e) => e.type === "proposal.assessed").payload.request.record_form = "unrecognized";
  writeFileSync(ep3, evLines3.map((e) => JSON.stringify(e)).join("\n") + "\n");
  rmSync(join(f3.root, ".gdd/sessions"), { recursive: true, force: true });
  const badReq = good(gdd(f3, ["next", "--goal", f3.goal]));
  assert.equal(badReq.action, "amend_goal", JSON.stringify(badReq));
  assert.equal(badReq.human_authorization_required, true);
});
