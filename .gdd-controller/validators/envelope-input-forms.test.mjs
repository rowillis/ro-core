// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { controller, processRoot, gdd, text, git, workspace, capture, START, defectGoal, goalJson, writeInputForms, draftedPlan, section, reviewer, promptFor } from "./envelope-fixture.mjs";
import { repoKind } from "../lib/bundle.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

// ---------------------------------------------------------------------------
// Unknown input is refused, never guessed
// (GOAL-2026-09-unknown-input-is-refused-never-guessed): the Input forms
// subsection of a plan, carried onto the goal and into the brief, and the
// reviewer's scope gaps held for a person.

const INPUT_ROWS = [
  "### Input forms",
  "",
  "- **Probe clock** — a system clock reading — accepts: any time the host reports — because: the probe prints what it reads — otherwise: prints `unknown`",
  "- **`--zone` flag** — a flag value — accepts: `UTC` or an IANA zone name — because: those are what the formatter knows — otherwise: refused `invalid_value`",
  "",
  "**Departs from the obvious**",
  "- `--zone`: an offset such as `+02:00` is refused, where a person might expect it to work — the formatter reads names only.",
  "",
].join("\n");


// verifies: B-4d82bf85, B-cb38097d
test("plan new writes an Input forms stub; plan specify reports it stub, then authored with its rows and departures, and succeeds both times", () => {
  const root = workspace();
  const plan = draftedPlan(root, "forms", "", { stub: true });
  const document = readFileSync(plan.path, "utf8");
  const at = document.indexOf("### Input forms");
  assert.ok(at > document.indexOf("## Specifications"), "under Specifications");
  assert.ok(at < document.indexOf("### Behavior delta"), "before the behavior delta");
  const stub = gdd(root, ["plan", "specify", "--plan", plan.file]);
  assert.equal(stub.ok, true, JSON.stringify(stub));
  assert.deepEqual(stub.input_forms, { state: "stub", count: 0, departures: 0, problems: [] });
  writeInputForms(plan.path, INPUT_ROWS);
  const authored = gdd(root, ["plan", "specify", "--plan", plan.file]);
  assert.equal(authored.ok, true, JSON.stringify(authored));
  assert.deepEqual(authored.input_forms, { state: "authored", count: 2, departures: 1, problems: [] });

  const idea = gdd(root, ["idea", "capture", "--title", "Probe", "--need", "a person needs to read the time from the probe"]);
  const fromIdea = gdd(root, ["idea", "to-plan", "--idea", idea.idea_id]);
  assert.equal(fromIdea.ok, true, JSON.stringify(fromIdea));
  assert.match(readFileSync(join(root, fromIdea.plan), "utf8"), /^### Input forms$/m);
});

// verifies: B-16404322, B-cb38097d
test("a goal from a plan carries its Input forms rows and the brief prints them after the Operating envelope; with none the brief says none stated", () => {
  const root = workspace();
  const plan = draftedPlan(root, "carried");
  writeInputForms(plan.path, INPUT_ROWS);
  const converted = gdd(root, ["plan", "to-goal", "--plan", plan.file, ...START.slice(2)]);
  assert.equal(converted.ok, true, JSON.stringify(converted));
  assert.deepEqual(goalJson(root, converted.goal_id).input_forms, [
    { input: "Probe clock", usage: "a system clock reading", accepts: "any time the host reports", because: "the probe prints what it reads", otherwise: "prints `unknown`" },
    { input: "`--zone` flag", usage: "a flag value", accepts: "`UTC` or an IANA zone name", because: "those are what the formatter knows", otherwise: "refused `invalid_value`" },
  ]);
  const brief = text(root, ["certify", "brief", "--goal", converted.goal_id]).split("\n");
  const at = brief.indexOf("Input forms:");
  assert.ok(at > brief.findIndex((line) => line.startsWith("Operating envelope")), "after the envelope");
  assert.ok(at < brief.indexOf("Changed paths:"), "before Changed paths");
  assert.equal(brief[at + 1], INPUT_ROWS.split("\n")[2]);
  assert.equal(brief[at + 2], INPUT_ROWS.split("\n")[3]);

  const stream = draftedPlan(root, "streamed");
  writeInputForms(stream.path, INPUT_ROWS);
  const emitted = gdd(root, ["plan", "emit", "--plan", stream.file, ...START.slice(2)]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  assert.equal(goalJson(root, emitted.goal_id).input_forms.length, 2);

  const plain = gdd(root, ["goal", "start", ...START, "--slug", "bare", "--legacy-source", "work finished elsewhere", "--approved-by", "Test Approver"]);
  assert.equal(plain.ok, true, JSON.stringify(plain));
  assert.equal(goalJson(root, plain.goal_id).input_forms, undefined);
  assert.match(text(root, ["certify", "brief", "--goal", plain.goal_id]), /^Input forms: none stated$/m);
});

// verifies: B-cb38097d
test("an Input forms row in any other form refuses input_forms_unreadable with its line on every conversion route, and no goal is created", () => {
  const root = workspace();
  const rows = [
    "- **Probe clock** — a clock — accepts: any time — because: it prints it",
    "- **Probe clock** - a clock - accepts: any time - because: x - otherwise: y",
    "- Probe clock — a clock — accepts: any time — because: x — otherwise: y",
    "* **Probe clock** — a clock — accepts: any time — because: x — otherwise: y",
    "1. **Probe clock** — a clock — accepts: any time — because: x — otherwise: y",
    "- **Probe clock** — a clock — because: x — accepts: any time — otherwise: y",
  ];
  rows.forEach((row, index) => {
    const routes = [
      (plan) => ["goal", "start", "--from-plan", plan.file, ...START, "--slug", `forms-start-${index}`],
      (plan) => ["plan", "to-goal", "--plan", plan.file, ...START.slice(2), "--slug", `forms-convert-${index}`],
      (plan) => ["plan", "emit", "--plan", plan.file, ...START.slice(2), "--slug", `forms-emit-${index}`],
    ];
    routes.forEach((route, which) => {
      const plan = draftedPlan(root, `forms-${index}-${which}`);
      writeInputForms(plan.path, `### Input forms\n\nWhat the probe reads.\n\n${row}\n`);
      const line = readFileSync(plan.path, "utf8").split("\n").indexOf(row) + 1;
      assert.equal(gdd(root, ["plan", "specify", "--plan", plan.file]).ok, true, "plan specify refuses on none of it");
      const refused = gdd(root, route(plan));
      assert.equal(refused.code, "input_forms_unreadable", `${row}: ${JSON.stringify(refused)}`);
      assert.ok(refused.message.includes(`line ${line}: ${row}`), refused.message);
      assert.ok(!existsSync(join(root, ".gdd/goals", `GOAL-2026-09-${route(plan).at(-1)}`)), "no goal was created");
    });
  });
});

// verifies: B-16404322, B-cb38097d
test("goal start --from-defect carries --input-form values; a value not of five non-empty parts refuses invalid_value", () => {
  const root = workspace();
  const made = defectGoal(root, "flagged", ["--input-form", "Probe clock|a clock reading|any time|it prints it|prints unknown"]);
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.deepEqual(goalJson(root, made.goal_id).input_forms, [
    { input: "Probe clock", usage: "a clock reading", accepts: "any time", because: "it prints it", otherwise: "prints unknown" },
  ]);
  assert.match(text(root, ["certify", "brief", "--goal", made.goal_id]), /^Input forms:\n- \*\*Probe clock\*\* — a clock reading — accepts: any time — because: it prints it — otherwise: prints unknown$/m);
  for (const value of ["a|b|c|d", "a|b|c|d|e|f", "a|b||d|e", "a|b|c|d| "]) {
    assert.equal(defectGoal(root, `bad-${value.length}-${value.split("|").length}`, ["--input-form", value]).code, "invalid_value", value);
  }
});

const SCOPED_REVIEW = [
  "SC-0001: MET",
  "Out of envelope (non-blocking)",
  "- ENV-node: node 18 is outside",
  "**Scope gaps (for decision)**",
  "- a plan file written with CRLF line endings, as an adopter's Windows checkout would hold",
  "- a zone given as an offset, which the goal's outcome describes users typing",
  "## Notes (non-blocking)",
  "- the message could be clearer",
  "VERDICT: PASS",
  "",
].join("\n");

// verifies: B-81af7f1c, B-1f2cb8d1, B-6b8902cc
test("recognized reviewer headings end the section before them with no blank line, so each line is read under its own heading only", () => {
  const root = workspace();
  const goalId = defectGoal(root, "adjacent").goal_id;
  reviewer(root, SCOPED_REVIEW);
  const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  assert.equal(run.ok, true, JSON.stringify(run));
  const receipt = JSON.parse(readFileSync(join(root, ".gdd/.certify-receipts.json"), "utf8"))[`${goalId}:${goalId}`];
  assert.deepEqual(receipt.out_of_envelope, [{ entry_id: "ENV-node", text: "ENV-node: node 18 is outside" }]);
  assert.deepEqual(receipt.scope_gaps, [
    "a plan file written with CRLF line endings, as an adopter's Windows checkout would hold",
    "a zone given as an offset, which the goal's outcome describes users typing",
  ]);
});

// verifies: B-1f2cb8d1, B-47475e64
test("scope gaps on a passing review raise one pending decision each; goal close refuses until each is answered that the scope stands", () => {
  const root = workspace();
  const goalId = defectGoal(root, "gapped").goal_id;
  const goal = goalJson(root, goalId);
  gdd(root, ["work", "add", "--goal", goalId, "--title", "print it", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "the probe printed the time"]);
  gdd(root, ["behavior", "amend", "--behavior", goal.origin.defect_behavior_id, "--resolves-defect", "--statement", "The probe prints the time."]);
  reviewer(root, SCOPED_REVIEW);
  const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  assert.equal(run.ok, true, JSON.stringify(run));
  const recorded = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
    "--basis", "verified", "--producer", "agent", "--certifier", "fixture", "--transcript-fingerprint", run.transcript_fingerprint,
    "--summary", "the reviewer passed it"]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  const graph = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8"));
  const evidence = graph.nodes.find((node) => node.type === "evidence" && node.attributes.kind === "certification");
  assert.equal(evidence.attributes.verdict, "pass");
  assert.equal(evidence.attributes.scope_gaps.length, 2);
  const decisions = graph.nodes.filter((node) => node.type === "decision" && node.status === "pending");
  assert.equal(decisions.length, 2);
  assert.deepEqual(decisions.map((node) => node.attributes.scope_gap), evidence.attributes.scope_gaps);
  assert.deepEqual(decisions[0].attributes.options, ["The scope stands as stated", "Widen the scope", "File it for later"]);
  assert.deepEqual(decisions.map((node) => node.attributes.routing), ["assessment", "assessment"]);
  assert.equal(goalJson(root, goalId).status, "active");
  const next = gdd(root, ["next", "--goal", goalId]);
  assert.equal(next.action, "correct_decision_proposal", JSON.stringify(next));
  assert.match(next.propose, /^decide propose --node DEC-/);
  const refused = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.match(JSON.stringify(refused), /pending decision/);
  for (const node of decisions) {
    const answered = gdd(root, ["decide", "answer", "--goal", goalId, "--node", node.id, "--choice", "The scope stands as stated",
      "--rationale", "the goal's outcome does not reach it", "--approved-by", "Rodney Willis"]);
    assert.equal(answered.ok, true, JSON.stringify(answered));
  }
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-1f2cb8d1, B-6b8902cc
test("a review with no Scope gaps heading raises no decision, and --attr scope_gaps is refused", () => {
  const root = workspace();
  const goalId = defectGoal(root, "ungapped").goal_id;
  reviewer(root, "SC-0001: MET\nScope gap: a misspelled heading is not read\n- nor this line\nVERDICT: PASS\n");
  const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  const receipt = JSON.parse(readFileSync(join(root, ".gdd/.certify-receipts.json"), "utf8"))[`${goalId}:${goalId}`];
  assert.deepEqual(receipt.scope_gaps, []);
  const recorded = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
    "--basis", "verified", "--producer", "agent", "--certifier", "fixture", "--transcript-fingerprint", run.transcript_fingerprint,
    "--summary", "the reviewer passed it"]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  const graph = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8"));
  assert.equal(graph.nodes.filter((node) => node.type === "decision").length, 0);
  assert.equal(graph.nodes.find((node) => node.attributes?.kind === "certification").attributes.scope_gaps, undefined);
  for (const key of ["scope_gaps", "minor_findings", "notes", "not_met", "wording_corrections"]) {
    const attr = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "test", "--verdict", "pass", "--summary", "x", "--attr", `${key}=[]`]);
    assert.equal(attr.code, "reserved_attribute", key);
  }
});

const INPUT_FORMS_HUNT = "Hunt for input a user of this repository would plausibly supply, inside the scope the brief's Input forms state, that the implementation handles wrongly.";

const INPUT_FORMS_JUDGEMENT = "The brief's Input forms state what is in scope and what happens otherwise. Inside the stated scope, a wrong result is NOT MET. Outside it, check one thing: that the implementation refuses or falls back safely. A refusal or a safe fallback on out-of-scope input is MET and is not reported. A silent wrong answer on out-of-scope input is NOT MET: report it once, as the class of input the default branch lets through, with one reproducing command, and do not list further members of that class. If the stated scope leaves out input an ordinary user of this repository would supply, say so under a heading reading exactly 'Scope gaps (for decision)', one line each. Name where that input comes from: a file in this repository or an adopter's, or a usage the goal's outcome describes. Input you constructed to fall outside the scope is not a scope gap and is not reported. A scope gap never changes an item's verdict or the final verdict. When the brief states no input forms, judge by the reasonable reading and list the missing scope as one scope gap.";

// verifies: B-8af370aa, B-760e6a3f
test("the goal-brief prompt carries the Input forms hunt and judgement verbatim and no longer the wording-covers hunt; the brief's closing line keeps to the stated scope", () => {
  const prompt = promptFor("Certification brief: GOAL-2026-09-fixture");
  assert.ok(prompt.includes(INPUT_FORMS_HUNT), "the hunt, verbatim");
  assert.ok(prompt.includes(INPUT_FORMS_JUDGEMENT), "the judgement, verbatim");
  assert.ok(!prompt.includes("the case the wording covers but the implementation misses"));
  const root = workspace();
  const goalId = defectGoal(root, "closing").goal_id;
  const brief = text(root, ["certify", "brief", "--goal", goalId]);
  assert.match(brief, /Finish every requested check and report every distinct finding together, with no numeric cap\./);
  assert.doesNotMatch(brief, /up to ten/);
  assert.doesNotMatch(brief, /you can construct, up to ten/);
});

// verifies: B-cb38097d
test("Input forms rows that are nearly right refuse with their line, and a row inside a fenced code block is an example, not a row", () => {
  const root = workspace();
  const good = "- **Probe clock** — a clock — accepts: any time — because: x — otherwise: y";
  const near = [
    good.replace("—", "–"),
    good.replace(" — otherwise: y", ""),
    "- **Probe clock** — a clock — accepts: any time — otherwise: y — because: x",
    good.replace("accepts:", "Accepts"),
  ];
  near.forEach((row, index) => {
    const plan = draftedPlan(root, `near-${index}`);
    writeInputForms(plan.path, `### Input forms\n\n${good}\n${row}\n`);
    const line = readFileSync(plan.path, "utf8").split("\n").indexOf(row) + 1;
    const refused = gdd(root, ["plan", "to-goal", "--plan", plan.file, ...START.slice(2), "--slug", `near-${index}`]);
    assert.equal(refused.code, "input_forms_unreadable", `${row}: ${JSON.stringify(refused)}`);
    assert.ok(refused.message.includes(`line ${line}: ${row}`), refused.message);
    assert.ok(!existsSync(join(root, ".gdd/goals", `GOAL-2026-09-near-${index}`)), "no goal was created");
  });
  const fenced = draftedPlan(root, "fenced");
  writeInputForms(fenced.path, ["### Input forms", "", "An example of a wrong row:", "", "```markdown", "- **Probe clock** - a clock - accepts: x", "```", "", good, ""].join("\n"));
  const converted = gdd(root, ["plan", "to-goal", "--plan", fenced.file, ...START.slice(2), "--slug", "fenced"]);
  assert.equal(converted.ok, true, JSON.stringify(converted));
  assert.deepEqual(goalJson(root, converted.goal_id).input_forms.map((row) => row.input), ["Probe clock"]);
});

// verifies: B-1f2cb8d1, B-81af7f1c
test("the scope-gap reader recognizes its heading in any case and markdown, ends at a VERDICT line or another heading, skips (none), and reads a misspelt heading as nothing", async () => {
  const { scopeGaps, outOfEnvelopeNotes } = await import(new URL("../lib/envelope.mjs", import.meta.url).href);
  assert.deepEqual(scopeGaps("## Scope gaps (for decision)\n- a\n- b\nVERDICT: PASS\n- c"), ["a", "b"]);
  assert.deepEqual(scopeGaps("`Scope gaps (for decision)`\n- a\n## Notes (non-blocking)\n- n"), ["a"]);
  assert.deepEqual(scopeGaps("> **scope GAPS (for decision)**:\n- a\n**Notes (non-blocking)**\n- n"), ["a"]);
  assert.deepEqual(scopeGaps("Scope gaps (for decision)\n(none)\nVERDICT: PASS"), []);
  assert.deepEqual(scopeGaps("Scope gap\n- a\nScope gaps\n- b\nVERDICT: PASS"), []);
  const both = "Scope gaps (for decision)\n- a\nOut of envelope (non-blocking)\n- ENV-x: q\nWording corrections\n- SC-0001 same meaning \"x\"";
  assert.deepEqual(scopeGaps(both), ["a"]);
  assert.deepEqual(outOfEnvelopeNotes(both, ["ENV-x"]), [{ entry_id: "ENV-x", text: "ENV-x: q" }]);
});

// verifies: B-1f2cb8d1
test("scope_gap cannot be set on a decision by --attr, and evidence cannot be made through node add", () => {
  const root = workspace();
  const goalId = defectGoal(root, "owned").goal_id;
  const decision = gdd(root, ["decide", "request", "--goal", goalId, "--question", "q?", "--trigger", "material_intent_change", "--option", "a", "--option", "b", "--attr", "scope_gap=x"]);
  assert.equal(decision.code, "reserved_attribute", JSON.stringify(decision));
  const node = gdd(root, ["node", "add", "--goal", goalId, "--type", "evidence", "--title", "e", "--attr", "scope_gaps=[\"x\"]"]);
  assert.equal(node.code, "wrong_command", JSON.stringify(node));
  const graph = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8"));
  assert.equal(graph.nodes.filter((entry) => entry.attributes?.scope_gaps || entry.attributes?.scope_gap).length, 0);
});

// verifies: B-8af370aa
test("constitution rule 14 and code-quality rule 17 read in the plan's wording, and the rendered client instructions state rule 17", () => {
  const constitution = readFileSync(join(processRoot, "constitution.md"), "utf8").replaceAll("\r\n", "\n");
  assert.ok(constitution.includes("14. **Unknown input is refused, never guessed.** Code that reads input it does not control recognizes a stated set of forms and refuses, or falls back safely on, everything else. A silent wrong answer is a defect. A refusal of an unrecognized form is not.\n"));
  const policy = readFileSync(join(processRoot, "controller/code-quality-policy.md"), "utf8").replaceAll("\r\n", "\n");
  assert.ok(policy.includes("17. **Recognize a closed set; refuse the rest.** A parser, reader, matcher, or classifier names the forms it accepts. Anything else reaches a default branch that refuses with a named code, or takes a fallback whose result is still correct. Never infer meaning from input that matched no form. Ship one test that feeds the default branch an unrecognized form and asserts the refusal or the fallback. When a second finding lands on the same reader, stop adding forms: tighten what is recognized, or replace the reader with a real parser. This is the code-level form of constitution #14.\n"));
  for (const surface of ["CLAUDE.md", "AGENTS.md", ".github/copilot-instructions.md"]) {
    const rendered = readFileSync(join(processRoot, "..", surface), "utf8");
    assert.match(rendered, /recognizes a closed set of forms and refuses the rest[^\n]*never infer meaning from input that matched no form[^\n]*\(rule 17\)/, surface);
  }
});

// verifies: B-8af370aa
test("the Input forms scope paragraph goes only with goal briefs; a sweep batch's prompt carries neither it nor the Input forms hunt", () => {
  const sweep = promptFor("Consistency sweep brief: GOAL-2026-09-fixture (work item WORK-0001), batch 1 of 1");
  assert.ok(!sweep.includes(INPUT_FORMS_JUDGEMENT), "no scope paragraph on a sweep");
  assert.ok(!/Input forms/.test(sweep), "no mention of Input forms on a sweep");
  assert.ok(!/Scope gaps \(for decision\)/.test(sweep));
  assert.ok(!sweep.includes("the case the wording covers but the implementation misses"));
  const goal = promptFor("Certification brief: GOAL-2026-09-fixture");
  assert.ok(goal.includes(INPUT_FORMS_JUDGEMENT) && goal.includes(INPUT_FORMS_HUNT));
});

// verifies: B-1f2cb8d1
test("a sweep receipt that carries Scope gaps keeps the lines on the receipt and raises no decision", () => {
  const root = workspace();
  git(root, "config", "user.email", "t@t");
  git(root, "config", "user.name", "t");
  mkdirSync(join(root, "src"), { recursive: true });
  const ids = [0, 1].map((j) => capture(root, `Rule ${j}: the module decides thing ${j}.`, "src/m.mjs"));
  writeFileSync(join(root, "src", "m.mjs"), `// governs: ${ids.join(", ")}\nexport function decide() { return 1; }\n`);
  git(root, "add", "-A");
  git(root, "commit", "-qm", "groups");
  const goalId = defectGoal(root, "sweepgap").goal_id;
  gdd(root, ["work", "add", "--goal", goalId, "--title", "Sweep batch"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  const invoke = `node '${reviewer(root, "Scope gaps (for decision)\n- the brief states no input forms\nVERDICT: PASS\n").replaceAll("\\", "/")}' {brief}`;
  assert.equal(gdd(root, ["certify", "configure", "--reviewer", "fixture", "--invoke", invoke, "--sweep-batch-chars", "2600", "--approved-by", "Rodney Willis"]).ok, true);
  const run = gdd(root, ["certify", "run", "--sweep", "--sweep-batch", "1", "--goal", goalId, "--work", "WORK-0001", "--json"]);
  assert.equal(run.ok, true, JSON.stringify(run));
  const receipt = JSON.parse(readFileSync(join(root, ".gdd/.certify-receipts.json"), "utf8"))[`${goalId}:WORK-0001`];
  assert.deepEqual(receipt.scope_gaps, ["the brief states no input forms"]);
  const recorded = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "WORK-0001", "--kind", "certification", "--verdict", "pass",
    "--basis", "verified", "--producer", "agent", "--certifier", "fixture", "--transcript-fingerprint", run.transcript_fingerprint,
    "--summary", "the sweep batch passed"]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  const graph = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8"));
  assert.equal(graph.nodes.filter((node) => node.type === "decision").length, 0);
  assert.notEqual(goalJson(root, goalId).status, "awaiting_human");
});

// verifies: B-1f2cb8d1, B-81af7f1c
test("scope gaps written as prose, after blank lines, are all kept; an inline (none) after any heading is no entry", () => {
  const root = workspace();
  const goalId = defectGoal(root, "prosegaps").goal_id;
  reviewer(root, [
    "## Scope gaps (for decision)",
    "",
    "A plan written with CRLF line endings.",
    "",
    "- a zone given as an offset",
    "",
    "Input forms given in a table.",
    "Out of envelope (non-blocking): (none)",
    "VERDICT: PASS",
    "",
  ].join("\n"));
  const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  assert.equal(run.ok, true, JSON.stringify(run));
  const receipt = JSON.parse(readFileSync(join(root, ".gdd/.certify-receipts.json"), "utf8"))[`${goalId}:${goalId}`];
  assert.deepEqual(receipt.scope_gaps, ["A plan written with CRLF line endings.", "a zone given as an offset", "Input forms given in a table."]);
  assert.deepEqual(receipt.out_of_envelope, []);
  reviewer(root, "Scope gaps (for decision): (none)\nVERDICT: PASS\n");
  gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  const again = JSON.parse(readFileSync(join(root, ".gdd/.certify-receipts.json"), "utf8"))[`${goalId}:${goalId}`];
  assert.deepEqual(again.scope_gaps, []);
});

// verifies: B-cb38097d
test("an Input forms row with a whitespace-only part refuses input_forms_unreadable naming its line, and plan specify reports it", () => {
  const root = workspace();
  const rows = [
    "- ** ** — a clock — accepts: any — because: x — otherwise: y",
    "- **Clock** —   — accepts: any — because: x — otherwise: y",
    "- **Clock** — a clock — accepts:   — because: x — otherwise: y",
    "- **Clock** — a clock — accepts: any — because:   — otherwise: y",
    "- **Clock** — a clock — accepts: any — because: x — otherwise:   ",
  ];
  rows.forEach((row, index) => {
    const plan = draftedPlan(root, `blank-${index}`);
    writeInputForms(plan.path, `### Input forms\n\n${row}\n`);
    const line = readFileSync(plan.path, "utf8").split("\n").indexOf(row) + 1;
    const report = gdd(root, ["plan", "specify", "--plan", plan.file]);
    assert.equal(report.input_forms.problems.length, 1, `${row}: ${JSON.stringify(report.input_forms)}`);
    const refused = gdd(root, ["plan", "to-goal", "--plan", plan.file, ...START.slice(2), "--slug", `blank-${index}`]);
    assert.equal(refused.code, "input_forms_unreadable", JSON.stringify(refused));
    assert.ok(refused.message.includes(`line ${line}:`), refused.message);
  });
});

// verifies: B-1f2cb8d1, B-81af7f1c
test("text after a recognized heading on its own line keeps its markup, so distinct gaps stay distinct", () => {
  const root = workspace();
  const goalId = defectGoal(root, "inlinetext").goal_id;
  reviewer(root, [
    "**Scope gaps (for decision)**: a plan named foo_bar.md",
    "- a plan named foobar.md",
    "Notes (non-blocking): _private_ is kept",
    "## Out of envelope (non-blocking): Node.js > 22.13 with `foo_bar.md`",
    "VERDICT: PASS",
    "",
  ].join("\n"));
  const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  assert.equal(run.ok, true, JSON.stringify(run));
  const receipt = JSON.parse(readFileSync(join(root, ".gdd/.certify-receipts.json"), "utf8"))[`${goalId}:${goalId}`];
  assert.deepEqual(receipt.scope_gaps, ["a plan named foo_bar.md", "a plan named foobar.md"]);
  assert.deepEqual(receipt.out_of_envelope.map((note) => note.text), ["Node.js > 22.13 with `foo_bar.md`"]);
});

// verifies: B-1f2cb8d1, B-81af7f1c
test("emphasis over part of a reviewer heading still leaves the text after it as written", () => {
  const root = workspace();
  const goalId = defectGoal(root, "partialheading").goal_id;
  reviewer(root, [
    "**Scope gaps** (for decision): a plan named foo_bar.md",
    "Scope gaps (**for decision**): a plan named foobar.md",
    "- a plan named *starred*",
    "**Out of envelope** (non-blocking): Node.js > 22.13 with `foo_bar.md`",
    "VERDICT: PASS",
    "",
  ].join("\n"));
  const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  assert.equal(run.ok, true, JSON.stringify(run));
  const receipt = JSON.parse(readFileSync(join(root, ".gdd/.certify-receipts.json"), "utf8"))[`${goalId}:${goalId}`];
  assert.deepEqual(receipt.scope_gaps, ["a plan named foo_bar.md", "a plan named foobar.md", "a plan named *starred*"]);
  assert.deepEqual(receipt.out_of_envelope.map((note) => note.text), ["Node.js > 22.13 with `foo_bar.md`"]);
});

// verifies: B-cb38097d, B-beadb5aa
test("goal amend --input-form appends to existing rows under a person's approval, --clear-input-forms resets or drops them, and malformed values refuse cleanly", () => {
  const root = workspace();
  const goalId = defectGoal(root, "amendforms", ["--input-form", "Old|u|a|b|o"]).goal_id;
  const row = "Probe clock|a clock reading|any time|it prints it|prints unknown";
  const zone = "Zone|a flag|UTC|known|refused";
  const envRow = "Env|env var|UTC or local|read from host|default UTC";
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--input-form", row]).code, "human_authorization_required");
  const goalBeforeMalformed = JSON.stringify(goalJson(root, goalId));
  for (const [badArgs, expectedCode] of [
    [["--input-form", "a|b|c|d"], "invalid_value"],
    [["--input-form", "a|b|c|d|e|f"], "invalid_value"],
    [["--input-form", "a|b||d|e"], "invalid_value"],
    [["--input-form", ""], "invalid_value"],
    [["--input-form", "none"], "invalid_value"],
    [["--input-form", "none|"], "invalid_value"],
    [["--input-form", `None|${NONE_WHY}`], "invalid_value"],
    [["--input-form"], "missing_argument"],
    [["--clear-input-forms", "--input-form", `none|${NONE_WHY}`, "--input-form", row], "invalid_value"],
  ]) {
    const refused = gdd(root, ["goal", "amend", "--goal", goalId, ...badArgs, "--approved-by", "Rodney Willis"]);
    assert.equal(refused.code, expectedCode, `${badArgs.join(" ")}: ${JSON.stringify(refused)}`);
    assert.equal(JSON.stringify(goalJson(root, goalId)), goalBeforeMalformed, `refusal must not mutate goal.json: ${badArgs.join(" ")}`);
  }

  const amended = gdd(root, ["goal", "amend", "--goal", goalId, "--input-form", row, "--input-form", zone, "--approved-by", "Rodney Willis"]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  assert.deepEqual(goalJson(root, goalId).input_forms.map((item) => item.input), ["Old", "Probe clock", "Zone"]);
  assert.equal(goalJson(root, goalId).input_forms_none, undefined);

  const appendedAgain = gdd(root, ["goal", "amend", "--goal", goalId, "--input-form", envRow, "--approved-by", "Rodney Willis"]);
  assert.equal(appendedAgain.ok, true, JSON.stringify(appendedAgain));
  assert.deepEqual(goalJson(root, goalId).input_forms.map((item) => item.input), ["Old", "Probe clock", "Zone", "Env"]);
  const briefAfterAppend = text(root, ["certify", "brief", "--goal", goalId]);
  assert.match(briefAfterAppend, /^- \*\*Old\*\* — u — accepts: a — because: b — otherwise: o$/m);
  assert.match(briefAfterAppend, /^- \*\*Probe clock\*\* — a clock reading — accepts: any time — because: it prints it — otherwise: prints unknown$/m);
  assert.match(briefAfterAppend, /^- \*\*Env\*\* — env var — accepts: UTC or local — because: read from host — otherwise: default UTC$/m);

  const replaced = gdd(root, ["goal", "amend", "--goal", goalId, "--clear-input-forms", "--input-form", row, "--approved-by", "Rodney Willis"]);
  assert.equal(replaced.ok, true, JSON.stringify(replaced));
  assert.deepEqual(goalJson(root, goalId).input_forms.map((item) => item.input), ["Probe clock"]);
  assert.equal(goalJson(root, goalId).input_forms_none, undefined);

  const cleared = gdd(root, ["goal", "amend", "--goal", goalId, "--clear-input-forms", "--approved-by", "Rodney Willis"]);
  assert.equal(cleared.ok, true, JSON.stringify(cleared));
  assert.equal(goalJson(root, goalId).input_forms, undefined);
  assert.equal(goalJson(root, goalId).input_forms_none, undefined);
  assert.match(text(root, ["certify", "brief", "--goal", goalId]), /^Input forms: none stated$/m);
});

// ---------------------------------------------------------------------------
// A defect-rooted goal states its input forms
// (GOAL-2026-09-a-defect-rooted-goal-states-its-input): a stub subsection does
// not convert, --from-defect needs --input-form, and 'none|<why>' records an
// explicit none the brief prints.

const NONE_WHY = "the probe reads only its own goal record";

const NONE_LINE = "_None: every input follows its type's convention._";

// verifies: B-29c49d21
test("a fully drafted plan whose Input forms subsection is still the stub refuses input_forms_unauthored on every conversion route, and no goal is created", () => {
  const root = workspace();
  const routes = [
    (plan) => ["goal", "start", "--from-plan", plan.file, ...START, "--slug", "stub-start"],
    (plan) => ["plan", "to-goal", "--plan", plan.file, ...START.slice(2), "--slug", "stub-convert"],
    (plan) => ["plan", "emit", "--plan", plan.file, ...START.slice(2), "--slug", "stub-emit"],
  ];
  routes.forEach((route, which) => {
    const plan = draftedPlan(root, `stub-${which}`, "", { stub: true });
    const refused = gdd(root, route(plan));
    assert.equal(refused.code, "input_forms_unauthored", JSON.stringify(refused));
    assert.ok(refused.message.includes(plan.file), refused.message);
    assert.ok(refused.details.plan.endsWith(plan.file), refused.details.plan);
    assert.equal(refused.details.subsection, "Input forms");
    assert.ok(!existsSync(join(root, ".gdd/goals", `GOAL-2026-09-${route(plan).at(-1)}`)), "no goal was created");
  });
});

// verifies: B-2ad140d5, B-16404322
test("an authored Input forms subsection with no row records input_forms_none from its first departure, and the brief prints it", () => {
  const root = workspace();
  const plan = draftedPlan(root, "nothing-read");
  writeInputForms(plan.path, `### Input forms\n\n**Departs from the obvious**\n\n- ${NONE_LINE}\n`);
  const emitted = gdd(root, ["plan", "emit", "--plan", plan.file, ...START.slice(2)]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  const goal = goalJson(root, emitted.goal_id);
  assert.equal(goal.input_forms_none, "None: every input follows its type's convention.");
  assert.equal(goal.input_forms, undefined);
  assert.match(text(root, ["certify", "brief", "--goal", emitted.goal_id]), /^Input forms: none — None: every input follows its type's convention\.$/m);

  const bare = draftedPlan(root, "nothing-said");
  writeInputForms(bare.path, "### Input forms\n\nThis work reads nothing it does not control.\n");
  const converted = gdd(root, ["plan", "to-goal", "--plan", bare.file, ...START.slice(2)]);
  assert.equal(converted.ok, true, JSON.stringify(converted));
  assert.equal(goalJson(root, converted.goal_id).input_forms_none, "none stated in the plan");
});

// verifies: B-d5995473, B-16404322
test("goal start --from-defect and idea to-goal --from-defect with no --input-form refuse input_forms_required and write nothing; --legacy-source is exempt", () => {
  const root = workspace();
  const unstated = capture(root, "The probe for unstated prints nothing.", "src/probe.mjs", ["--defect", "it should print the time"]);
  const refused = gdd(root, ["goal", "start", ...START, "--slug", "unstated", "--from-defect", unstated]);
  assert.equal(refused.code, "input_forms_required", JSON.stringify(refused));
  assert.ok(Array.isArray(refused.details.forms) && refused.details.forms.length === 2, JSON.stringify(refused.details));
  assert.ok(!existsSync(join(root, ".gdd/goals/GOAL-2026-09-unstated")), "no goal was created");

  const idea = gdd(root, ["idea", "capture", "--title", "Probe", "--need", "a person needs to read the time from the probe"]);
  const before = JSON.stringify(gdd(root, ["ideas", "--history"]));
  const defect = capture(root, "The probe prints nothing at all.", "src/probe.mjs", ["--defect", "it should print the time"]);
  const viaIdea = gdd(root, ["idea", "to-goal", "--idea", idea.idea_id, "--from-defect", defect, ...START, "--slug", "via-idea"]);
  assert.equal(viaIdea.code, "input_forms_required", JSON.stringify(viaIdea));
  assert.equal(JSON.stringify(gdd(root, ["ideas", "--history"])), before, "the idea is unchanged");
  assert.ok(!existsSync(join(root, ".gdd/goals/GOAL-2026-09-via-idea")), "no goal was created");

  const legacy = gdd(root, ["goal", "start", ...START, "--slug", "legacy", "--legacy-source", "work finished elsewhere", "--approved-by", "Test Approver"]);
  assert.equal(legacy.ok, true, JSON.stringify(legacy));
  const record = goalJson(root, legacy.goal_id);
  assert.equal(record.input_forms, undefined);
  assert.equal(record.input_forms_none, undefined);
  assert.match(text(root, ["certify", "brief", "--goal", legacy.goal_id]), /^Input forms: none stated$/m);
});

// verifies: B-cc05b553, B-16404322
test("--input-form 'none|<why>' records input_forms_none; a short reason, none beside a row, and none twice refuse", () => {
  const root = workspace();
  const made = defectGoal(root, "nothing", ["--input-form", `none|  ${NONE_WHY}  `]);
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal(goalJson(root, made.goal_id).input_forms_none, NONE_WHY);
  assert.equal(goalJson(root, made.goal_id).input_forms, undefined);
  assert.match(text(root, ["certify", "brief", "--goal", made.goal_id]), new RegExp(`^Input forms: none — ${NONE_WHY}$`, "m"));

  assert.equal(defectGoal(root, "short", ["--input-form", "none|short"]).code, "input_forms_unjustified");
  const beside = defectGoal(root, "beside", ["--input-form", `none|${NONE_WHY}`, "--input-form", "Probe clock|a clock|any time|it prints it|unknown"]);
  assert.equal(beside.code, "invalid_value", JSON.stringify(beside));
  const twice = defectGoal(root, "twice", ["--input-form", `none|${NONE_WHY}`, "--input-form", `none|${NONE_WHY} again`]);
  assert.equal(twice.code, "invalid_value", JSON.stringify(twice));
  for (const slug of ["short", "beside", "twice"]) assert.ok(!existsSync(join(root, ".gdd/goals", `GOAL-2026-09-${slug}`)), slug);
});

// verifies: B-cc05b553
test("an --input-form value that is neither five parts nor none|<why> refuses invalid_value naming the value", () => {
  const root = workspace();
  ["none", "none|", "None|the probe reads only its own goal record", "NONE|the probe reads only its own goal record", "a|b|c|d|e|f", `none|${NONE_WHY}|extra`].forEach((value, index) => {
    const refused = defectGoal(root, `odd-${index}`, ["--input-form", value]);
    assert.equal(refused.code, "invalid_value", `${value}: ${JSON.stringify(refused)}`);
    assert.equal(refused.details.value, value);
    assert.ok(refused.message.includes(value), refused.message);
  });
});

// verifies: B-cc05b553, B-cb38097d
test("a five-part row whose input is named none is a row, not the explicit none", () => {
  const root = workspace();
  const row = "none|a mode selector|the literal none|it disables filtering|reject unknown modes";
  const made = defectGoal(root, "named-none", ["--input-form", row, "--input-form", "none|u|a|b|o"]);
  assert.equal(made.ok, true, JSON.stringify(made));
  const goal = goalJson(root, made.goal_id);
  assert.deepEqual(goal.input_forms.map((item) => item.input), ["none", "none"]);
  assert.equal(goal.input_forms_none, undefined);
});

// verifies: B-cb38097d, B-beadb5aa, B-16404322
test("goal amend --input-form 'none|<why>' refuses while input_forms exist without --clear-input-forms, succeeds with --clear-input-forms or empty rows, rows clear none, and carrying both fails audit", () => {
  const root = workspace();
  const goalId = defectGoal(root, "amendnone", ["--input-form", "Old|u|a|b|o"]).goal_id;
  const beforeNoneRefusal = JSON.stringify(goalJson(root, goalId));
  const refusedToNone = gdd(root, ["goal", "amend", "--goal", goalId, "--input-form", `none|${NONE_WHY}`, "--approved-by", "Rodney Willis"]);
  assert.equal(refusedToNone.code, "invalid_value", JSON.stringify(refusedToNone));
  assert.equal(JSON.stringify(goalJson(root, goalId)), beforeNoneRefusal, "refusal must not write input_forms_none or drop existing rows");

  const toNone = gdd(root, ["goal", "amend", "--goal", goalId, "--clear-input-forms", "--input-form", `none|${NONE_WHY}`, "--approved-by", "Rodney Willis"]);
  assert.equal(toNone.ok, true, JSON.stringify(toNone));
  assert.equal(goalJson(root, goalId).input_forms, undefined);
  assert.equal(goalJson(root, goalId).input_forms_none, NONE_WHY);

  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--input-form", "none|short", "--approved-by", "Rodney Willis"]).code, "input_forms_unjustified");
  assert.equal(goalJson(root, goalId).input_forms_none, NONE_WHY);

  const toRows = gdd(root, ["goal", "amend", "--goal", goalId, "--input-form", "Zone|a flag|UTC|known|refused", "--approved-by", "Rodney Willis"]);
  assert.equal(toRows.ok, true, JSON.stringify(toRows));
  assert.equal(goalJson(root, goalId).input_forms_none, undefined);
  assert.equal(goalJson(root, goalId).input_forms.length, 1);

  gdd(root, ["goal", "amend", "--goal", goalId, "--clear-input-forms", "--input-form", `none|${NONE_WHY}`, "--approved-by", "Rodney Willis"]);
  const cleared = gdd(root, ["goal", "amend", "--goal", goalId, "--clear-input-forms", "--approved-by", "Rodney Willis"]);
  assert.equal(cleared.ok, true, JSON.stringify(cleared));
  assert.equal(goalJson(root, goalId).input_forms, undefined);
  assert.equal(goalJson(root, goalId).input_forms_none, undefined);
  assert.match(text(root, ["certify", "brief", "--goal", goalId]), /^Input forms: none stated$/m);

  // On a goal with neither input_forms nor input_forms_none, setting 'none|<why>' succeeds without --clear-input-forms.
  const emptyToNone = gdd(root, ["goal", "amend", "--goal", goalId, "--input-form", `none|${NONE_WHY}`, "--approved-by", "Rodney Willis"]);
  assert.equal(emptyToNone.ok, true, JSON.stringify(emptyToNone));
  assert.equal(goalJson(root, goalId).input_forms, undefined);
  assert.equal(goalJson(root, goalId).input_forms_none, NONE_WHY);

  const path = join(root, ".gdd/goals", goalId, "goal.json");
  const both = { ...goalJson(root, goalId), input_forms: [{ input: "a", usage: "b", accepts: "c", because: "d", otherwise: "e" }], input_forms_none: NONE_WHY };
  writeFileSync(path, JSON.stringify(both, null, 2));
  const audit = gdd(root, ["audit", "--all"]);
  assert.equal(audit.ok, false, JSON.stringify(audit));
  assert.match(JSON.stringify(audit), /input_forms_none/);
});

// verifies: B-beadb5aa, B-a13b5c99
test("gdd goal amend --help and goal-amend skill surfaces document additive --input-form and --clear-input-forms reset semantics", () => {
  const help = spawnSync(process.execPath, [controller, "goal", "amend", "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0, help.stderr);
  const normalizedHelp = help.stdout.replace(/\s+/g, " ");
  assert.match(normalizedHelp, /--input-form appends rows to existing input_forms rather than replacing them/);
  assert.match(normalizedHelp, /--clear-input-forms/);
  assert.match(normalizedHelp, /'none\|<why>' refuses invalid_value when input_forms is non-empty/);
  for (const line of help.stdout.trimEnd().split("\n")) {
    assert.ok(line.length <= 100, `goal amend --help line >100 chars (${line.length}): ${line}`);
  }

  const repoRoot = join(processRoot, "..");
  const interfaceDoc = readFileSync(join(processRoot, "interfaces/commands/ro-goal.md"), "utf8");
  for (const text of [
    interfaceDoc,
    ...(repoKind(repoRoot).kind === "process_source"
      ? [
          ".agents/skills/ro-goal/SKILL.md",
          ".claude/skills/ro-goal/SKILL.md",
          ".claude/commands/ro-goal.md",
          ".codex/skills/ro-goal/SKILL.md",
          ".pi/skills/ro-goal/SKILL.md",
          ".github/prompts/ro-goal.prompt.md",
          ".grok/skills/ro-goal/SKILL.md",
        ].map((rel) => readFileSync(join(repoRoot, rel), "utf8"))
      : []),
  ]) {
    assert.match(text, /appends rows to the goal's existing `input_forms` rather than overwriting them/);
    assert.match(text, /--clear-input-forms` clears existing `input_forms` and `input_forms_none`/);
    assert.match(text, /Passing `'none\|<why>'` while `input_forms` is non-empty without `--clear-input-forms` refuses `invalid_value`/);
  }
});
