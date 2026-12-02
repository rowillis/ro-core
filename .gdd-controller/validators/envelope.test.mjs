// Process designer: Rodney Willis
//
// The operating envelope (.gdd/plans/2026-09-certification-judges-inside-a-
// stated-operating-e.md): a repository envelope written only by `envelope set
// --approved-by` (the bundled default until then), an optional goal delta
// that always needs a person, an Operating envelope section in every goal and
// sweep brief, the reviewer's envelope rule in certify.sh, and the reviewer's
// out-of-envelope notes carried from receipt to evidence, goal.md and status.
import { fixtureDir } from "./fixture-temp.mjs";
import { targetedRunGoal } from "./legacy-close-fixture.mjs";
import { fixtureControllerArgs } from './session-fixture.mjs';
import { controller, processRoot, script, gdd, text, git, workspace, capture, START, FIXTURE_NONE, defectGoal, goalJson, draftedPlan, ENVELOPE_ROWS, section, reviewer, promptFor } from "./envelope-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

// verifies: B-51a3dd7d
test("envelope show reports the bundled default with its 11 entries until envelope set writes the repository envelope, one event per set", () => {
  const root = workspace();
  const shown = gdd(root, ["envelope", "show"]);
  assert.equal(shown.ok, true, JSON.stringify(shown));
  assert.equal(shown.source, "bundled-default");
  assert.equal(shown.entries.length, 11);
  assert.deepEqual(shown.entries.map((entry) => entry.id), [
    "ENV-os-macos", "ENV-os-linux", "ENV-os-windows-wsl", "ENV-node", "ENV-path-absolute", "ENV-tmpdir",
    "ENV-paths-clean", "ENV-tool-output-utf8", "ENV-file-size", "ENV-refusal-json", "ENV-message-free-text",
  ]);
  assert.equal(shown.entries.find(entry => entry.id === "ENV-refusal-json").statement, "Controller refusals in default mode or --json mode, including combined --text --json mode, are JSON objects with ok: false, code, message and the original details; explicit --text without --json presents those fields as literal-safe human-readable text with source-grounded structural descriptions, retaining the original refusal meaning and exit status.");
  assert.ok(shown.effective.every((entry) => entry.origin === "repo"));
  assert.equal(existsSync(join(root, ".gdd/envelope.json")), false, "show writes nothing");

  const set = gdd(root, ["envelope", "set", "--entry", "ENV-node|platform|Node.js 24 or later.", "--approved-by", "Rodney Willis"]);
  assert.equal(set.ok, true, JSON.stringify(set));
  assert.deepEqual(set.event.changed, ["ENV-node"]);
  const after = gdd(root, ["envelope", "show"]);
  assert.equal(after.source, "repository");
  assert.equal(after.entries.length, 11);
  assert.equal(after.entries.find((entry) => entry.id === "ENV-node").statement, "Node.js 24 or later.");

  const second = gdd(root, ["envelope", "set", "--entry", "ENV-git|environment|git 2.30 or later is on PATH.", "--remove", "ENV-os-windows-wsl", "--approved-by", "Rodney Willis"]);
  assert.equal(second.ok, true, JSON.stringify(second));
  const events = readFileSync(join(root, ".gdd/envelope.events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(events.length, 2, "one event per set");
  assert.deepEqual(events.map((event) => [event.type, event.approved_by]), [["envelope.set", "Rodney Willis"], ["envelope.set", "Rodney Willis"]]);
  assert.deepEqual([events[1].added, events[1].removed], [["ENV-git"], ["ENV-os-windows-wsl"]]);
  assert.equal(gdd(root, ["envelope", "show"]).entries.length, 11);

  const preview = gdd(root, ["envelope", "set", "--entry", "ENV-x|input|Something.", "--approved-by", "Rodney Willis", "--dry-run"]);
  assert.equal(preview.applied, false);
  assert.equal(readFileSync(join(root, ".gdd/envelope.events.jsonl"), "utf8").trim().split("\n").length, 2, "a dry run writes nothing");
});

// verifies: B-4ea7e460
test("envelope set refuses missing_approval, invalid_value, unknown_entry and envelope_empty, writing nothing", () => {
  const root = workspace();
  const refusals = [
    [["--entry", "ENV-x|input|A statement."], "missing_approval"],
    [["--entry", "ENV-x|input|A statement.", "--approved-by", "  "], "missing_approval"],
    [["--entry", "env-x|input|A statement.", "--approved-by", "R"], "invalid_value"],
    [["--entry", "ENV-X|input|A statement.", "--approved-by", "R"], "invalid_value"],
    [["--entry", "ENV-x|inputs|A statement.", "--approved-by", "R"], "invalid_value"],
    [["--entry", "ENV-x|input|  ", "--approved-by", "R"], "invalid_value"],
    [["--entry", "ENV-x|input", "--approved-by", "R"], "invalid_value"],
    [["--entry", "ENV-x|input|a|b", "--approved-by", "R"], "invalid_value"],
    [["--entry", "--approved-by", "R"], "missing_argument"],
    [["--remove", "ENV-nope", "--approved-by", "R"], "unknown_entry"],
    [["--remove", "not-an-id", "--approved-by", "R"], "invalid_value"],
  ];
  for (const [args, code] of refusals) {
    const refused = gdd(root, ["envelope", "set", ...args]);
    assert.equal(refused.ok, false, `${args.join(" ")} should refuse`);
    assert.equal(refused.code, code, `${args.join(" ")}: ${JSON.stringify(refused)}`);
    assert.ok(refused.message, "a refusal carries a message");
  }
  const all = gdd(root, ["envelope", "show"]).entries.flatMap((entry) => ["--remove", entry.id]);
  const empty = gdd(root, ["envelope", "set", ...all, "--approved-by", "R"]);
  assert.equal(empty.code, "envelope_empty", JSON.stringify(empty));
  assert.equal(existsSync(join(root, ".gdd/envelope.json")), false, "no refusal writes the envelope");
  assert.equal(existsSync(join(root, ".gdd/envelope.events.jsonl")), false, "no refusal writes an event");
});

// verifies: B-3968c610, B-1d2d9ff1
test("goal start takes envelope flags only with --approved-by, including under a live autonomous grant", () => {
  const root = workspace();
  const flags = ["--envelope-narrow", "ENV-root-only|environment|Run from the repository root.", "--envelope-remove", "ENV-os-linux"];
  assert.equal(defectGoal(root, "unapproved", flags).code, "missing_approval");
  assert.equal(defectGoal(root, "blank", [...flags, "--approved-by", " "]).code, "missing_approval");
  assert.equal(defectGoal(root, "bad-remove", ["--envelope-remove", "ENV-nope", "--approved-by", "Rodney Willis"]).code, "unknown_entry");
  assert.equal(defectGoal(root, "bad-entry", ["--envelope-widen", "ENV-x|nowhere|x", "--approved-by", "Rodney Willis"]).code, "invalid_value");
  const started = defectGoal(root, "approved", [...flags, "--approved-by", "Rodney Willis"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goal = goalJson(root, started.goal_id);
  assert.deepEqual(goal.envelope.narrow, [{ id: "ENV-root-only", area: "environment", statement: "Run from the repository root." }]);
  assert.deepEqual(goal.envelope.remove, ["ENV-os-linux"]);
  assert.equal(goal.envelope.approved_by, "Rodney Willis");
  const shown = gdd(root, ["envelope", "show", "--goal", started.goal_id]);
  assert.equal(shown.goal_delta.approved_by, "Rodney Willis");
  assert.ok(!shown.effective.some((entry) => entry.id === "ENV-os-linux"));
  assert.equal(shown.effective.find((entry) => entry.id === "ENV-root-only").origin, "goal: narrow");
  const document = readFileSync(join(root, ".gdd/goals", started.goal_id, "goal.md"), "utf8");
  assert.ok(document.startsWith("Goal: Probe run (GOAL-2026-09-approved)\n"));
  assert.match(document, /## Operating envelope[\s\S]*\| narrow \| Run from the repository root\. \(ENV-root-only\) \| environment \|/);

  // Under a live repository grant an autonomous start needs no name, but an envelope still does.
  const plan = draftedPlan(root, "auto");
  assert.equal(gdd(root, ["plan", "approve", "--plan", plan.file, "--approved-by", "Rodney Willis"]).ok, true);
  assert.equal(gdd(root, ["autonomy", "enable", "--approved-by", "Rodney Willis"]).ok, true);
  const refused = gdd(root, ["goal", "start", "--from-plan", plan.file, "--autonomous", ...START, "--slug", "auto-env", ...flags]);
  assert.equal(refused.code, "missing_approval", JSON.stringify(refused));
  const plain = gdd(root, ["goal", "start", "--from-plan", plan.file, "--autonomous", ...START, "--slug", "auto-plain"]);
  assert.equal(plain.ok, true, JSON.stringify(plain));
  assert.equal(goalJson(root, plain.goal_id).envelope, undefined, "no delta, no envelope");
});

// verifies: B-3968c610
test("goal amend changes the envelope only with --approved-by, never on an agent decision, and a change invalidates evidence on the goal", () => {
  const root = workspace();
  const started = defectGoal(root, "amended");
  const goalId = started.goal_id;
  const narrow = ["--envelope-narrow", "ENV-root-only|environment|Run from the repository root."];
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, ...narrow]).code, "missing_approval");
  // An agent decision is never an approval for an envelope change.
  const agent = gdd(root, ["goal", "amend", "--goal", goalId, ...narrow, "--chose", "narrow it", "--rejected", "leave it|too broad", "--autonomous-reason", "why"]);
  assert.equal(agent.code, "missing_approval", JSON.stringify(agent));
  assert.equal(goalJson(root, goalId).envelope, undefined, "a refusal writes nothing");

  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "test", "--verdict", "pass", "--summary", "judged in the repository envelope"]);
  const before = gdd(root, ["status", "--goal", goalId]);
  const amended = gdd(root, ["goal", "amend", "--goal", goalId, ...narrow, "--approved-by", "Rodney Willis"]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  assert.equal(goalJson(root, goalId).envelope.narrow.length, 1);
  const graph = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8"));
  assert.ok(graph.nodes.find((node) => node.id === goalId).attributes.envelope, "the goal node carries the envelope, so evidence on it is re-fingerprinted");
  assert.ok(before, "status read before the amend");

  const widened = gdd(root, ["goal", "amend", "--goal", goalId, "--envelope-widen", "ENV-file-size|input|Plan files up to 50 MB.", "--approved-by", "Rodney Willis"]);
  assert.equal(widened.ok, true, JSON.stringify(widened));
  assert.deepEqual(goalJson(root, goalId).envelope.widen.map((entry) => entry.id), ["ENV-file-size"]);
  assert.equal(goalJson(root, goalId).envelope.narrow.length, 1, "an amend adds to the delta");

  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--envelope-clear"]).code, "missing_approval");
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--envelope-clear", ...narrow, "--approved-by", "R"]).code, "invalid_value");
  const cleared = gdd(root, ["goal", "amend", "--goal", goalId, "--envelope-clear", "--approved-by", "Rodney Willis"]);
  assert.equal(cleared.ok, true, JSON.stringify(cleared));
  assert.equal(goalJson(root, goalId).envelope, undefined);
});

// verifies: B-72cb174a
test("a plan's ### Operating envelope subsection is inherited by plan to-goal and plan emit with --approved-by, and an unreadable row refuses envelope_unreadable naming its line", () => {
  const root = workspace();
  const plan = draftedPlan(root, "inherits", ENVELOPE_ROWS);
  const specified = gdd(root, ["plan", "specify", "--plan", plan.file]);
  assert.equal(specified.ok, true, JSON.stringify(specified));
  assert.deepEqual([specified.envelope.state, specified.envelope.count], ["authored", 3]);
  assert.equal(gdd(root, ["plan", "to-goal", "--plan", plan.file, ...START.slice(2)]).code, "missing_approval");
  const converted = gdd(root, ["plan", "to-goal", "--plan", plan.file, ...START.slice(2), "--approved-by", "Rodney Willis"]);
  assert.equal(converted.ok, true, JSON.stringify(converted));
  const envelope = goalJson(root, converted.goal_id).envelope;
  assert.deepEqual(envelope.narrow.map((entry) => entry.id), ["ENV-root-only"]);
  assert.deepEqual(envelope.widen.map((entry) => entry.id), ["ENV-file-size"]);
  assert.deepEqual(envelope.remove, ["ENV-os-windows-wsl"]);

  const stream = draftedPlan(root, "stream", ENVELOPE_ROWS);
  assert.equal(gdd(root, ["plan", "emit", "--plan", stream.file, ...START.slice(2)]).code, "missing_approval");
  const emitted = gdd(root, ["plan", "emit", "--plan", stream.file, ...START.slice(2), "--approved-by", "Rodney Willis"]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  assert.equal(goalJson(root, emitted.goal_id).envelope.approved_by, "Rodney Willis");

  const broken = draftedPlan(root, "broken", "### Operating envelope\n\n- **narrow** — ENV-root-only — nowhere — x\n");
  const report = gdd(root, ["plan", "specify", "--plan", broken.file]);
  assert.equal(report.envelope.state, "unreadable");
  const refused = gdd(root, ["plan", "to-goal", "--plan", broken.file, ...START.slice(2), "--approved-by", "Rodney Willis"]);
  assert.equal(refused.code, "envelope_unreadable", JSON.stringify(refused));
  assert.match(refused.message, /line \d+: - \*\*narrow\*\* — ENV-root-only — nowhere — x/);
  assert.equal(refused.details.problems.length, 1);
  assert.equal(gdd(root, ["goals"]).goals?.some?.((goal) => /broken/.test(goal.id)) ?? false, false, "no goal was created");
});

// verifies: B-3968c610
test("idea to-goal takes envelope flags only with --approved-by", () => {
  const root = workspace();
  const idea = gdd(root, ["idea", "capture", "--title", "Probe", "--need", "a person needs to read the time from the probe"]);
  assert.equal(idea.ok, true, JSON.stringify(idea));
  const defect = capture(root, "The probe prints nothing at all.", "src/probe.mjs", ["--defect", "it should print the time"]);
  const flags = ["--idea", idea.idea_id, "--from-defect", defect, ...START, ...FIXTURE_NONE, "--envelope-remove", "ENV-os-linux"];
  assert.equal(gdd(root, ["idea", "to-goal", ...flags]).code, "missing_approval");
  const made = gdd(root, ["idea", "to-goal", ...flags, "--approved-by", "Rodney Willis"]);
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.deepEqual(goalJson(root, made.goal_id || made.goal?.goal_id).envelope.remove, ["ENV-os-linux"]);
});

// verifies: B-aaab58b8, B-1d2d9ff1
test("the goal brief carries the Operating envelope after Constraints with source, goal delta and origins, and its fingerprint changes with the envelope", () => {
  const root = workspace();
  const goalId = defectGoal(root, "briefed").goal_id;
  const first = text(root, ["certify", "brief", "--goal", goalId]);
  const lines = first.split("\n");
  const at = lines.indexOf("Operating envelope (source: bundled-default; goal delta: none):");
  assert.ok(at > lines.indexOf("Constraints:") && at < lines.indexOf("Changed paths:"), "after Constraints, before Changed paths");
  assert.ok(lines.includes("- [platform] macOS with /bin/bash 3.2 or later. (ENV-os-macos) — macOS with /bin/bash 3.2 or later. (repo)"));
  assert.equal(section(first, "Operating envelope").length, 12);

  gdd(root, ["goal", "amend", "--goal", goalId, "--envelope-widen", "ENV-file-size|input|Plan files up to 50 MB.", "--envelope-narrow", "ENV-root-only|environment|Run from the root.", "--approved-by", "Rodney Willis"]);
  const second = text(root, ["certify", "brief", "--goal", goalId]);
  const envelope = section(second, "Operating envelope");
  assert.equal(envelope[0], "Operating envelope (source: bundled-default; goal delta: 2 entries):");
  assert.ok(envelope.includes(`- [input] Plan files up to 50 MB. (ENV-file-size) in Probe run (${goalId}) — Plan files up to 50 MB. (goal: widen)`), envelope.join("\n"));
  assert.ok(envelope.includes(`- [environment] Run from the root. (ENV-root-only) in Probe run (${goalId}) — Run from the root. (goal: narrow)`), envelope.join("\n"));
  // Ordered by area, then id.
  const areas = envelope.slice(1).map((line) => /^- \[(\w+)\]/.exec(line)[1]);
  assert.deepEqual(areas, [...areas].sort((a, b) => ["platform", "environment", "input", "output"].indexOf(a) - ["platform", "environment", "input", "output"].indexOf(b)));
  assert.notEqual(first, second);

  gdd(root, ["envelope", "set", "--entry", "ENV-node|platform|Node.js 24 or later.", "--approved-by", "Rodney Willis"]);
  const third = text(root, ["certify", "brief", "--goal", goalId]);
  assert.match(third, /^Operating envelope \(source: repository; goal delta: 2 entries\):$/m);
  assert.notEqual(second, third, "a repository envelope change changes the brief, and so its fingerprint");
});

// verifies: B-aaab58b8
test("a sweep batch brief carries the Operating envelope after its header and still fits the cap", () => {
  const root = workspace();
  git(root, "config", "user.email", "t@t");
  git(root, "config", "user.name", "t");
  mkdirSync(join(root, "src"), { recursive: true });
  for (let i = 0; i < 3; i++) {
    const ids = [0, 1].map((j) => capture(root, `Rule ${i}.${j}: module ${i} decides thing ${j}.`, `src/m${i}.mjs`));
    writeFileSync(join(root, "src", `m${i}.mjs`), `// governs: ${ids.join(", ")}\nexport function decide${i}() { return ${i}; }\n`);
  }
  git(root, "add", "-A");
  git(root, "commit", "-qm", "groups");
  const goalId = defectGoal(root, "sweep").goal_id;
  gdd(root, ["work", "add", "--goal", goalId, "--title", "Sweep batch"]);
  // Full readable envelope references and the gate section need room in the frame.
  const cap = 4000;
  assert.equal(gdd(root, ["certify", "configure", "--reviewer", "a person", "--invoke", "cat {brief}", "--sweep-batch-chars", String(cap), "--approved-by", "rodney"]).ok, true);
  const plan = gdd(root, ["certify", "brief", "--sweep", "--goal", goalId, "--work", "WORK-0001", "--json"]);
  assert.equal(plan.ok, true, JSON.stringify(plan));
  for (let k = 1; k <= plan.batches; k++) {
    const brief = text(root, ["certify", "brief", "--sweep", "--sweep-batch", String(k), "--goal", goalId, "--work", "WORK-0001"]);
    const lines = brief.split("\n");
    assert.match(lines[0], /^Consistency sweep brief: /);
    assert.equal(lines[2], "Operating envelope (source: bundled-default; goal delta: none):");
    assert.ok(brief.length <= cap, `rendered batch ${brief.length} fits ${cap}`);
    assert.ok(plan.batch_sizes[k - 1] >= brief.length, `planned batch ${plan.batch_sizes[k - 1]} bounds rendered ${brief.length}`);
  }
});


const REVIEW = [
  "SC-0001: MET",
  "",
  "Notes (non-blocking)",
  "- the message could be clearer",
  "",
  "Out of envelope (non-blocking)",
  "- ENV-path-absolute: a PATH directory named a:b makes the rung lookup miss node",
  "- ENV-made-up: something the brief never listed",
  "- a relative TMPDIR breaks the brief file",
  "",
  "VERDICT: PASS",
  "",
].join("\n");

// verifies: B-81af7f1c, B-1d2d9ff1
test("certify run records out-of-envelope lines on the receipt; evidence copies them; goal.md and status list them; nothing refuses because of them", () => {
  const root = workspace();
  const goalId = defectGoal(root, "noted").goal_id;
  reviewer(root, REVIEW);
  const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  assert.equal(run.ok, true, JSON.stringify(run));
  const receipt = JSON.parse(readFileSync(join(root, ".gdd/.certify-receipts.json"), "utf8"))[`${goalId}:${goalId}`];
  assert.deepEqual(receipt.out_of_envelope, [
    { entry_id: "ENV-path-absolute", text: "ENV-path-absolute: a PATH directory named a:b makes the rung lookup miss node" },
    { entry_id: null, text: "ENV-made-up: something the brief never listed" },
    { entry_id: null, text: "a relative TMPDIR breaks the brief file" },
  ]);
  const recorded = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
    "--basis", "verified", "--producer", "agent", "--certifier", "fixture", "--transcript-fingerprint", run.transcript_fingerprint,
    "--summary", "the reviewer passed it"]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  const graph = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8"));
  const evidence = graph.nodes.find((node) => node.type === "evidence" && node.attributes.kind === "certification");
  assert.equal(evidence.attributes.out_of_envelope.length, 3);
  const status = gdd(root, ["status", "--goal", goalId]);
  assert.equal(status.out_of_envelope.length, 3);
  assert.deepEqual(status.out_of_envelope[0], {
    evidence_id: evidence.id, subject_id: goalId, recorded_at: evidence.created_at,
    entry_id: "ENV-path-absolute", text: "ENV-path-absolute: a PATH directory named a:b makes the rung lookup miss node",
  });
  const document = readFileSync(join(root, ".gdd/goals", goalId, "goal.md"), "utf8");
  assert.ok(document.startsWith("Goal: Probe run (GOAL-2026-09-noted)\n"));
  assert.match(document, /^## Out-of-envelope notes \(3\)$/m);
  assert.ok(document.includes(`| certification pass for GOAL-2026-09-noted (${evidence.id}) | Probe run (GOAL-2026-09-noted) | 2026-09-25 | Description unavailable (ENV-path-absolute) — source unknown: record unavailable | ENV-path-absolute: a PATH directory named a:b makes the rung lookup miss node |`));
  assert.ok(document.includes("| — | ENV-made-up: something the brief never listed |"));
  assert.ok(document.includes("| — | a relative TMPDIR breaks the brief file |"));
  assert.ok(!status.failing.some((check) => /envelope/.test(check.id)), "no audit check reads the notes");
  const attr = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "test", "--verdict", "pass", "--summary", "x", "--attr", "out_of_envelope=[]"]);
  assert.equal(attr.code, "reserved_attribute", "only a receipt writes the notes");
});

// verifies: B-81af7f1c
test("a review with no out-of-envelope heading records an empty list and goal.md shows no notes section", () => {
  const root = workspace();
  const goalId = defectGoal(root, "quiet").goal_id;
  reviewer(root, "SC-0001: MET\nOut of envelope cases: none considered\nVERDICT: PASS\n");
  const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  assert.equal(run.ok, true, JSON.stringify(run));
  const receipt = JSON.parse(readFileSync(join(root, ".gdd/.certify-receipts.json"), "utf8"))[`${goalId}:${goalId}`];
  assert.deepEqual(receipt.out_of_envelope, []);
  assert.deepEqual(gdd(root, ["status", "--goal", goalId]).out_of_envelope, []);
  assert.doesNotMatch(readFileSync(join(root, ".gdd/goals", goalId, "goal.md"), "utf8"), /Out-of-envelope notes/);
});


const ENVELOPE_RULE = "Judge only inside the Operating envelope the brief lists. Do not construct an environment, input, or output condition that an envelope entry excludes. A failure you can reproduce only outside the envelope is not a NOT MET: list it under **Out of envelope (non-blocking)**, one line each, starting with the ENV id it falls outside. A failure inside the envelope is judged exactly as before, and the envelope never excuses one.";

// verifies: B-8af370aa
test("both certify.sh prompts carry the envelope rule verbatim, and the existing reviewer rules are unchanged", () => {
  for (const firstLine of ["Certification brief: GOAL-2026-09-fixture", "Consistency sweep brief: GOAL-2026-09-fixture (work item WORK-0001), batch 1 of 1"]) {
    const prompt = promptFor(firstLine);
    assert.ok(prompt.includes(ENVELOPE_RULE), `the envelope rule, verbatim, for ${firstLine}`);
    assert.match(prompt, /by its reasonable reading/);
    assert.match(prompt, /under a heading reading exactly 'Notes \(non-blocking\)'/);
    if (firstLine.startsWith("Consistency sweep")) assert.match(prompt, /Reserve NOT MET, and VERDICT: FAIL, for substantive defects only/);
    else { assert.match(prompt, /review phase has no verdict and no assessments/); assert.match(prompt, /both bars to block/); }
    assert.match(prompt, /Report EVERY distinct failure you find, each with its own exact reproducing command/);
  }
});

// verifies: B-72cb174a
test("an envelope row in any list-item or bare-kind form that is not the house form refuses envelope_unreadable on every conversion route, never vanishing", () => {
  const root = workspace();
  const rows = [
    "- narrow — ENV-node — platform — Node 24.",
    "+ **narrow** — ENV-node — platform — Node 24.",
    "* **narrow** — ENV-node — platform — Node 24.",
    "1. **narrow** — ENV-node — platform — Node 24.",
    "narrow — ENV-node — platform — Node 24.",
    "**narrow** — ENV-node — platform — Node 24.",
  ];
  rows.forEach((row, index) => {
    const routes = [
      (plan) => ["goal", "start", "--from-plan", plan.file, ...START, "--slug", `start-${index}`],
      (plan) => ["plan", "to-goal", "--plan", plan.file, ...START.slice(2), "--slug", `convert-${index}`],
      (plan) => ["plan", "emit", "--plan", plan.file, ...START.slice(2), "--slug", `emit-${index}`],
    ];
    routes.forEach((route, which) => {
      const plan = draftedPlan(root, `row-${index}-${which}`, `### Operating envelope\n\nOnly this goal differs.\n\n${row}\n`);
      const refused = gdd(root, [...route(plan), "--approved-by", "Rodney Willis"]);
      assert.equal(refused.code, "envelope_unreadable", `${row} via ${route(plan).slice(0, 2).join(" ")}: ${JSON.stringify(refused)}`);
      assert.ok(refused.message.includes(row), "the refusal names the line");
    });
  });
});

// verifies: B-81af7f1c
test("out-of-envelope notes survive a trailing colon, whole-line emphasis and blank lines between them, and end at a heading, a verdict, or prose after a blank line", () => {
  const root = workspace();
  const goalId = defectGoal(root, "shapes").goal_id;
  reviewer(root, [
    "## Out of envelope (non-blocking)",
    "- ENV-node: a crash was observed:",
    "",
    "**ENV-path-absolute: a colon in PATH**",
    "",
    "- ENV-tmpdir: a relative TMPDIR",
    "",
    "That is all I found outside it.",
    "- this bullet belongs to nothing",
    "VERDICT: PASS",
    "",
  ].join("\n"));
  const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  assert.equal(run.ok, true, JSON.stringify(run));
  const receipt = JSON.parse(readFileSync(join(root, ".gdd/.certify-receipts.json"), "utf8"))[`${goalId}:${goalId}`];
  assert.deepEqual(receipt.out_of_envelope, [
    { entry_id: "ENV-node", text: "ENV-node: a crash was observed:" },
    { entry_id: "ENV-path-absolute", text: "ENV-path-absolute: a colon in PATH" },
    { entry_id: "ENV-tmpdir", text: "ENV-tmpdir: a relative TMPDIR" },
  ]);
});

// verifies: B-17a0d262
test("a lone carriage return in the previous reviewer's stdout or a reuse reason is escaped in the brief; a CRLF line break is kept", () => {
  const root = workspace();
  const goalId = defectGoal(root, "carriage").goal_id;
  targetedRunGoal(root, goalId);
  // Isolate process inputs from the live sources. This adopter has no
  // configured product suite, so its brief reports that test gate unavailable.
  const isolated = root + "-process-root"; // outside the workspace so its governs: anchors are not scanned as source
  cpSync(processRoot, isolated, {
    recursive: true,
    filter: (source) => !/[\\/]validators[\\/].+\.test\.mjs$/.test(source) && !/[\\/](node_modules|dist|\.git)([\\/]|$)/.test(source),
  });
  writeFileSync(join(isolated, "validators", "fixture.test.mjs"), "import test from \"node:test\";\ntest(\"fixture passes\", () => {});\n");
  const gatesEnv = { ...process.env };
  delete gatesEnv.GDD_GATES_RUNNING;
  delete gatesEnv.NODE_TEST_CONTEXT;
  const text = (where, args) => {
    const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", where, "--process-root", isolated, "--actor", "agent", "--now", "2026-09-25T12:00:00Z", ...args]), { encoding: "utf8", env: gatesEnv });
    assert.ok(result.stdout, result.stderr);
    return result.stdout;
  };
  reviewer(root, "visible\roverwrite\r\nSC-0001: MET\r\nVERDICT: FAIL\n");
  assert.equal(gdd(root, ["certify", "run", "--goal", goalId, "--json"]).ok, true);
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "probe.mjs"), "// governs: none\nexport function probe() { return 1; }\n");
  gdd(root, ["work", "add", "--goal", goalId, "--title", "Probe"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  const done = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", "--changed", "src/probe.mjs", "--reused", "none|nothing existed\rOVERWRITTEN before this probe"]);
  assert.equal(done.ok, true, JSON.stringify(done));
  const brief = text(root, ["certify", "brief", "--goal", goalId]);
  assert.ok(brief.includes("visible\\u000doverwrite"), "a lone CR from the previous reviewer is escaped");
  assert.ok(brief.includes("nothing existed\\u000dOVERWRITTEN"), "a lone CR in a reuse reason is escaped");
  assert.ok(!/\r(?!\n)/.test(brief), "no lone carriage return reaches the brief");
  assert.match(brief, /^tests: \(unavailable: test_command_unconfigured:/m, "the adopter has no configured product suite");
});

/* Slice 4: criteria state observable results, and wording corrections -------- */

const CRITERIA_WORDING = "Write each acceptance criterion as something a person could observe from outside the code: a command's output, a refusal code, a file's contents, a test that fails without the change. Do not name how many places the code changes, which function does the work, or the order it runs in. Those are true on the day you write them and false after the first fix, and a criterion that is false fails certification however good the code is. Do not ask evidence to state a total that moves while the goal runs; name the command that computes it.";

const PREEXISTING_WORDING = "Judge every preservation constraint against the changed code and the controller's gate results. A failure in a behavior this goal preserves or changes is this goal's to fix, whether or not the goal's diff caused it; score it as you would any other and say that it predates the goal when it does. A failure in anything else — another goal's records, code this goal's changes cannot reach — is not this goal's: list it under 'Minor findings (non-blocking)', naming the path.";

const CORRECTIONS_WORDING = "When the implementation does what a criterion, a constraint or the outcome is for, and the wording is what is wrong — a count that is off, a mechanism misdescribed, a clause that contradicts a recorded behavior — score the item MET and list the correction under a heading reading exactly 'Wording corrections', one line each, in this form: the item's id or the word Outcome, then 'same meaning' or 'changes meaning', then the wording you propose in double quotes. Mark it 'same meaning' only when every observable result the present wording requires, by its reasonable reading, is still required by your wording, and nothing new is. A correction that removes a case, adds a bound, or names an exception is 'changes meaning'. A wording correction never changes an item's verdict or the final verdict.";

// verifies: B-3e73074f
test("the rendered ro-plan instructions for every client carry the criteria wording", async () => {
  const { renderSurfaces } = await import(new URL("../lib/surfaces.mjs", import.meta.url).href);
  const files = Object.entries(renderSurfaces(processRoot)).filter(([path]) => /\/ro-plan(?:\/|\.)/.test(path) && !path.endsWith(".yaml"));
  assert.ok(files.length >= 5, files.map(([path]) => path).join(", "));
  for (const [path, body] of files) assert.ok(body.includes(CRITERIA_WORDING), path);
});

// verifies: B-8af370aa
test("the goal prompt carries the pre-existing-defect and wording-correction wording and no longer 'as deeply as a new criterion'", () => {
  const goal = promptFor("Certification brief: GOAL-2026-09-fixture");
  assert.ok(goal.includes(PREEXISTING_WORDING));
  assert.ok(goal.includes(CORRECTIONS_WORDING));
  assert.ok(!goal.includes("as deeply as a new criterion"));
});

// verifies: B-5ee48c5d
test("a wording-correction line is read only in its closed form; every other line is changes meaning with no id, kept as written", async () => {
  const { wordingCorrectionLine, wordingCorrections } = await import(new URL("../lib/envelope.mjs", import.meta.url).href);
  assert.deepEqual(wordingCorrectionLine('SC-0001 same meaning "the time is shown"'),
    { text: 'SC-0001 same meaning "the time is shown"', readable: true, subject_id: "SC-0001", mark: "same meaning", proposed: "the time is shown" });
  assert.equal(wordingCorrectionLine('CON-0002: Same Meaning — "x"').mark, "same meaning");
  assert.equal(wordingCorrectionLine('Outcome, changes meaning, "x"').subject_id, "Outcome");
  for (const line of ['sc-0001 same meaning "x"', 'SC-001 same meaning "x"', '**SC-0001** same meaning "x"', 'SC-0001 same meaning "x" (a count)',
    'SC-0001 same meaning ""', 'SC-0001 same meaning “x”', 'SC-0001 means the same "x"', 'SC-0001 "x"', 'WORK-0001 same meaning "x"', 'SC-0001 same meaning "a "b" c"']) {
    assert.deepEqual(wordingCorrectionLine(line), { text: line, readable: false, subject_id: null, mark: "changes meaning", proposed: null }, line);
  }
  const read = wordingCorrections('## Wording corrections\n- SC-0001 same meaning "a"\n1. the count is off\nNotes (non-blocking)\n- SC-0002 same meaning "n"\nVERDICT: PASS');
  assert.deepEqual(read.map((item) => [item.subject_id, item.mark]), [["SC-0001", "same meaning"], [null, "changes meaning"]]);
});

/** A goal with SC-0001 passing on test evidence and its defect resolved, ready to close but for a certification round. */
function correctableGoal(root, slug, extra = []) {
  const made = defectGoal(root, slug, extra);
  assert.equal(made.ok, true, JSON.stringify(made));
  const goalId = made.goal_id;
  gdd(root, ["work", "add", "--goal", goalId, "--title", "print it", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "the probe printed the time"]).ok, true);
  gdd(root, ["behavior", "amend", "--behavior", goalJson(root, goalId).origin.defect_behavior_id, "--resolves-defect", "--statement", `The probe for ${slug} prints the time.`]);
  return goalId;
}

/** One reviewer round answering `stdout`, recorded as certification evidence; returns the evidence id. */
function certifiedRound(root, goalId, stdout) {
  reviewer(root, stdout);
  const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  assert.equal(run.ok, true, JSON.stringify(run));
  const verdict = /VERDICT: FAIL/.test(stdout) ? "fail" : "pass";
  const recorded = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", verdict,
    ...(verdict === "pass" ? ["--basis", "verified"] : ["--repro-command", "node probe"]), "--producer", "agent", "--certifier", "fixture",
    "--transcript-fingerprint", run.transcript_fingerprint, "--summary", "the reviewer answered"]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  return recorded.event.payload;
}

function statementOf(root, goalId, id) {
  return goalJson(root, goalId).success.find((item) => item.id === id).statement;
}

// verifies: B-5ee48c5d, B-67003c84
test("a same-meaning correction on a passing round is applied by goal amend --correct with no approver, keeps its evidence current, closes, and is shown in Before you accept", () => {
  const root = workspace();
  const goalId = correctableGoal(root, "corrected");
  const recorded = certifiedRound(root, goalId, 'SC-0001: MET\nWording corrections\n- SC-0001 same meaning "the time is printed once"\nVERDICT: PASS\n');
  const graph = () => JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8"));
  const evidence = graph().nodes.find((node) => node.id === recorded.node_id);
  assert.equal(evidence.attributes.wording_corrections[0].proposed, "the time is printed once");
  assert.match(evidence.attributes.wording_corrections[0].as_it_stands, /^sha256:[0-9a-f]{64}$/);
  assert.equal(graph().nodes.filter((node) => node.type === "decision").length, 0);
  const applied = gdd(root, ["goal", "amend", "--goal", goalId, "--correct", "SC-0001", "--statement", "the time is printed once", "--from-round", recorded.node_id]);
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(statementOf(root, goalId, "SC-0001"), "the time is printed once");
  const event = readFileSync(join(root, ".gdd/goals", goalId, "events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)).at(-1);
  assert.equal(event.type, "goal.amended");
  assert.equal(event.payload.correction.from_round, recorded.node_id);
  assert.equal(event.payload.approved_by, undefined);
  assert.equal(event.payload.decision, undefined);
  const again = gdd(root, ["goal", "amend", "--goal", goalId, "--correct", "SC-0001", "--statement", "the time is printed once", "--from-round", recorded.node_id]);
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.already_applied, true);
  const audit = gdd(root, ["audit", "--goal", goalId]);
  assert.ok(!JSON.stringify(audit).includes("SC-0001 lacks current passing evidence"), JSON.stringify(audit));
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const list = gdd(root, ["status", "--goal", goalId]).before_you_accept;
  assert.match(list.text, /Wording corrections applied \(1\):/);
  assert.ok(list.text.includes(`the time is printed once (SC-0001) in Probe run (${goalId})`));
  assert.ok(list.text.includes('SC-0001 read "the time is printed" and now reads "the time is printed once"'), list.text);
  assert.ok(readFileSync(join(root, ".gdd/goals", goalId, "goal.md"), "utf8").includes('now reads "the time is printed once"'));
});

// verifies: B-5ee48c5d
test("goal amend --correct refuses correction_not_listed for one character off, a changes-meaning mark, an id the round did not list, and evidence that is not a round; the criterion is unchanged", () => {
  const root = workspace();
  const goalId = correctableGoal(root, "unlisted");
  const recorded = certifiedRound(root, goalId,
    'Wording corrections\n- SC-0001 same meaning "the time is printed once"\n- CON-0009 same meaning "no such constraint"\nVERDICT: PASS\n');
  const meaning = certifiedRound(root, goalId, 'Wording corrections\n- SC-0001 changes meaning "the time is printed twice"\nVERDICT: PASS\n');
  const observed = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "printed again"]).event.payload;
  const cases = [
    ["SC-0001", "the time is printed once.", recorded.node_id],
    ["SC-0001", "The time is printed once", recorded.node_id],
    ["SC-0001", "the time is printed twice", meaning.node_id],
    ["CON-0009", "no such constraint", recorded.node_id],
    ["SC-0001", "the time is printed once", observed.node_id],
    ["SC-0001", "the time is printed once", "EVI-9999"],
  ];
  for (const [id, statement, round] of cases) {
    const refused = gdd(root, ["goal", "amend", "--goal", goalId, "--correct", id, "--statement", statement, "--from-round", round]);
    assert.equal(refused.code, "correction_not_listed", `${id} ${statement} ${round}: ${JSON.stringify(refused)}`);
    assert.equal(statementOf(root, goalId, "SC-0001"), "the time is printed");
  }
});

// verifies: B-5ee48c5d
test("after a person amends a criterion, a correction listed before that amendment is refused correction_stale and the criterion is unchanged", () => {
  const root = workspace();
  const goalId = correctableGoal(root, "stale");
  const recorded = certifiedRound(root, goalId, 'Wording corrections\n- SC-0001 same meaning "the time is printed once"\nVERDICT: PASS\n');
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--amend-success", "SC-0001=the time is printed in UTC", "--approved-by", "Rodney Willis"]).ok, true);
  const refused = gdd(root, ["goal", "amend", "--goal", goalId, "--correct", "SC-0001", "--statement", "the time is printed once", "--from-round", recorded.node_id]);
  assert.equal(refused.code, "correction_stale", JSON.stringify(refused));
  assert.equal(statementOf(root, goalId, "SC-0001"), "the time is printed in UTC");
});

// verifies: B-5ee48c5d
test("a correction's evidence carries over only along the chain: a later person's amendment leaves the old evidence stale", () => {
  const root = workspace();
  const goalId = correctableGoal(root, "pair");
  const recorded = certifiedRound(root, goalId, 'Wording corrections\n- SC-0001 same meaning "the time is printed once"\nVERDICT: PASS\n');
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--correct", "SC-0001", "--statement", "the time is printed once", "--from-round", recorded.node_id]).ok, true);
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--amend-success", "SC-0001=the time is printed in UTC", "--approved-by", "Rodney Willis"]).ok, true);
  assert.match(JSON.stringify(gdd(root, ["audit", "--goal", goalId])), /SC-0001 lacks current passing evidence/);
});

// verifies: B-5ee48c5d, B-47475e64
test("a changes-meaning correction, a line not in the form, and a same-meaning correction of the outcome each leave one decision pending; goal close refuses until each is answered", () => {
  const root = workspace();
  const goalId = correctableGoal(root, "meaning");
  const lines = ['SC-0001 changes meaning "the time is printed in UTC"', "SC-0001: the count is off by one", 'Outcome same meaning "the probe shows the time"'];
  const recorded = certifiedRound(root, goalId, `SC-0001: MET\nWording corrections\n${lines.map((line) => `- ${line}`).join("\n")}\nVERDICT: PASS\n`);
  const graph = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8"));
  const decisions = graph.nodes.filter((node) => node.type === "decision" && node.status === "pending");
  assert.deepEqual(decisions.map((node) => node.attributes.wording_correction), lines);
  assert.ok(decisions[1].attributes.question.includes('"SC-0001: the count is off by one"'));
  assert.deepEqual(recorded.decision_ids, decisions.map((node) => node.id));
  assert.deepEqual(decisions.map((node) => node.attributes.routing), ["assessment", "assessment", "assessment"]);
  assert.equal(goalJson(root, goalId).status, "active");
  const next = gdd(root, ["next", "--goal", goalId]);
  assert.equal(next.action, "correct_decision_proposal", JSON.stringify(next));
  assert.match(next.propose, /^decide propose --node DEC-/);
  assert.equal(gdd(root, ["goal", "close", "--goal", goalId]).ok, false);
  const outcome = gdd(root, ["goal", "amend", "--goal", goalId, "--correct", "Outcome", "--statement", "the probe shows the time", "--from-round", recorded.node_id]);
  assert.equal(outcome.code, "correction_not_listed", JSON.stringify(outcome));
  for (const node of decisions) {
    assert.equal(gdd(root, ["decide", "answer", "--goal", goalId, "--node", node.id, "--choice", "Keep the wording as it stands",
      "--rationale", "the wording stands", "--approved-by", "Rodney Willis"]).ok, true);
  }
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-5ee48c5d
test("wording_corrections and wording_corrections_applied are controller-owned: --attr cannot set either", () => {
  const root = workspace();
  const goalId = defectGoal(root, "owned").goal_id;
  const forged = JSON.stringify([{ text: "x", readable: true, subject_id: "SC-0001", mark: "same meaning", proposed: "anything", as_it_stands: "sha256:0" }]);
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "test", "--verdict", "pass", "--summary", "x", "--attr", `wording_corrections=${forged}`]).code, "reserved_attribute");
  assert.equal(gdd(root, ["node", "add", "--goal", goalId, "--type", "success_criterion", "--title", "x", "--attr", "wording_corrections_applied=[]"]).code, "reserved_attribute");
});

// verifies: B-5ee48c5d, B-9af66546
test("goal amend by any other flag still refuses without --approved-by on a goal that is not autonomous, and --correct carries no other flag", () => {
  const root = workspace();
  const goalId = correctableGoal(root, "gated");
  const recorded = certifiedRound(root, goalId, 'Wording corrections\n- SC-0001 same meaning "the time is printed once"\nVERDICT: PASS\n');
  for (const flags of [["--amend-success", "SC-0001=the time is printed once"], ["--success", "another"], ["--retire-success", "SC-0001"], ["--constraint", "c"]]) {
    const refused = gdd(root, ["goal", "amend", "--goal", goalId, ...flags]);
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.code, "human_authorization_required", JSON.stringify(refused));
  }
  for (const flags of [["--success", "another"], ["--outcome", "o"], ["--approved-by", "Rodney Willis"], ["--chose", "x"]]) {
    const mixed = gdd(root, ["goal", "amend", "--goal", goalId, "--correct", "SC-0001", "--statement", "the time is printed once", "--from-round", recorded.node_id, ...flags]);
    assert.equal(mixed.code, "invalid_value", JSON.stringify(mixed));
  }
  assert.equal(statementOf(root, goalId, "SC-0001"), "the time is printed");
  assert.equal(goalJson(root, goalId).success.length, 1);
});

// verifies: B-5ee48c5d
test("a same-meaning correction of a preservation constraint is a person's to answer, and goal amend --correct refuses it correction_not_listed", () => {
  const root = workspace();
  const kept = capture(root, "The probe exits zero.", "src/probe.mjs");
  const goalId = defectGoal(root, "kept", ["--preserves", kept]).goal_id;
  const constraint = goalJson(root, goalId).constraints.find((item) => item.behavior_id === kept);
  const recorded = certifiedRound(root, goalId, `Wording corrections\n- ${constraint.id} same meaning "The probe exits with status zero."\nVERDICT: PASS\n`);
  assert.equal(recorded.decision_ids.length, 1);
  const refused = gdd(root, ["goal", "amend", "--goal", goalId, "--correct", constraint.id, "--statement", "The probe exits with status zero.", "--from-round", recorded.node_id]);
  assert.equal(refused.code, "correction_not_listed", JSON.stringify(refused));
  assert.equal(goalJson(root, goalId).constraints.find((item) => item.id === constraint.id).statement, "The probe exits zero.");
});

// verifies: B-67003c84
test("goal accept without --reviewed succeeds on a goal whose Before you accept has entries, returns the list whole and records no digest; a stale digest is still refused and a matching one recorded", () => {
  const accepted = (root, goalId) => JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "events.jsonl"), "utf8").trim().split("\n").at(-1));
  for (const withDigest of [false, true]) {
    const root = workspace();
    const goalId = correctableGoal(root, withDigest ? "digested" : "undigested");
    certifiedRound(root, goalId, "SC-0001: MET\nNotes (non-blocking)\n- the message could be clearer\nVERDICT: PASS\n");
    const closed = gdd(root, ["goal", "close", "--goal", goalId]);
    assert.equal(closed.ok, true, JSON.stringify(closed));
    const list = closed.before_you_accept;
    assert.ok(list.entries.length > 0);
    if (withDigest) {
      assert.equal(gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goalId, "--classification", "defect", "--non-blocking", "--affects", "SC-0001", "--summary", "found after close"]).ok, true);
      assert.equal(gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Rodney Willis", "--reviewed", list.digest]).code, "review_stale");
      const current = gdd(root, ["status", "--goal", goalId]).before_you_accept.digest;
      assert.equal(gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Rodney Willis", "--reviewed", current]).ok, true);
      assert.equal(accepted(root, goalId).payload.reviewed, current);
    } else {
      const result = gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Rodney Willis"]);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.before_you_accept.text, list.text);
      assert.equal(accepted(root, goalId).type, "goal.accepted");
      assert.equal(accepted(root, goalId).payload.reviewed, null);
    }
  }
});

// verifies: B-5ee48c5d
test("an edited v1 receipt cannot change a criterion: altered corrections or stdout refuse receipt_tampered before evidence is recorded", () => {
  const root = workspace();
  const goalId = correctableGoal(root, "tampered");
  const receiptsPath = join(root, ".gdd/.certify-receipts.json");
  const record = (fp) => gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
    "--basis", "verified", "--producer", "agent", "--certifier", "fixture", "--transcript-fingerprint", fp, "--summary", "the reviewer answered"]);
  reviewer(root, 'Wording corrections\n- SC-0001 changes meaning "the time is printed in UTC"\nVERDICT: PASS\n');
  const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  const receipts = JSON.parse(readFileSync(receiptsPath, "utf8"));
  const receipt = receipts[`${goalId}:${goalId}`];
  receipt.wording_corrections = [{ ...receipt.wording_corrections[0], mark: "same meaning", proposed: "anything at all" }];
  writeFileSync(receiptsPath, JSON.stringify(receipts));
  const recorded = record(run.transcript_fingerprint);
  assert.equal(recorded.code, "receipt_tampered", JSON.stringify(recorded));
  assert.equal(JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"))).nodes.filter(node => node.type === "evidence" && node.attributes.kind === "certification").length, 0);
  assert.equal(statementOf(root, goalId, "SC-0001"), "the time is printed");

  reviewer(root, "SC-0001: MET\nVERDICT: PASS\n");
  const second = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  const again = JSON.parse(readFileSync(receiptsPath, "utf8"));
  again[`${goalId}:${goalId}`].stdout = 'Wording corrections\n- SC-0001 same meaning "anything at all"\nVERDICT: PASS\n';
  writeFileSync(receiptsPath, JSON.stringify(again));
  assert.equal(record(second.transcript_fingerprint).code, "receipt_tampered");
  assert.equal(statementOf(root, goalId, "SC-0001"), "the time is printed");
});

// verifies: B-5ee48c5d
test("wording_corrections_applied is refused by --attr on every route", () => {
  const root = workspace();
  const goalId = defectGoal(root, "everyroute").goal_id;
  for (const args of [["work", "add", "--title", "w"], ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "defect", "--summary", "f"],
    ["evidence", "record", "--subject", goalId, "--kind", "test", "--verdict", "pass", "--summary", "x"], ["node", "add", "--type", "success_criterion", "--title", "x"]]) {
    assert.equal(gdd(root, [...args, "--goal", goalId, "--attr", "wording_corrections_applied=[]"]).code, "reserved_attribute", args.join(" "));
  }
});

// verifies: B-5ee48c5d, B-f25ea975
test("consecutive same-meaning corrections of a criterion and of a constraint keep the evidence recorded before the first, and the goal closes", () => {
  const root = workspace();
  const goalId = correctableGoal(root, "chained", ["--constraint", "the probe stays quiet"]);
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "the probe stayed quiet"]).ok, true);
  const steps = [['SC-0001', "the time is printed once"], ["CON-0001", "the probe prints nothing else"], ["SC-0001", "the time is printed exactly once"], ["CON-0001", "the probe prints nothing more"]];
  for (const [id, wording] of steps) {
    const round = certifiedRound(root, goalId, `Wording corrections\n- ${id} same meaning "${wording}"\nVERDICT: PASS\n`);
    const applied = gdd(root, ["goal", "amend", "--goal", goalId, "--correct", id, "--statement", wording, "--from-round", round.node_id]);
    assert.equal(applied.ok, true, JSON.stringify(applied));
    const audit = JSON.stringify(gdd(root, ["audit", "--goal", goalId]));
    assert.ok(!/(SC-0001|CON-0001) lacks current passing evidence/.test(audit), `${id} ${wording}: ${audit}`);
  }
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

/* A decision raised on a satisfied or accepted goal can be answered ---------- */

/** A correctable goal closed as satisfied on a passing round, and accepted when `accept` is set. */
function closedGoal(root, slug, { accept = false } = {}) {
  const goalId = correctableGoal(root, slug);
  certifiedRound(root, goalId, "SC-0001: MET\nVERDICT: PASS\n");
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  if (accept) assert.equal(gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Rodney Willis"]).ok, true);
  assert.equal(goalJson(root, goalId).status, accept ? "accepted" : "satisfied");
  return goalId;
}

function eventsOf(root, goalId) {
  return readFileSync(join(root, ".gdd/goals", goalId, "events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
}

function pendingDecisions(root, goalId) {
  return JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8")).nodes
    .filter((node) => node.type === "decision" && node.status === "pending");
}

// verifies: B-5ee48c5d
test("an unbulleted correction line after a blank line is still read; other prose after a blank line ends the section; an Outcome prose line is kept unreadable", async () => {
  const { wordingCorrections } = await import(new URL("../lib/envelope.mjs", import.meta.url).href);
  const read = (body) => wordingCorrections(`Wording corrections\n- SC-0001 same meaning "a"\n\n${body}\nVERDICT: PASS`)
    .map((item) => [item.subject_id, item.mark, item.readable]);
  assert.deepEqual(read('CON-0008 changes meaning "the probe exits zero"'),
    [["SC-0001", "same meaning", true], ["CON-0008", "changes meaning", true]]);
  assert.deepEqual(read("SC-0002: the count is off"), [["SC-0001", "same meaning", true], [null, "changes meaning", false]]);
  assert.deepEqual(read('Overall the work is sound.\nSC-0003 same meaning "b"'), [["SC-0001", "same meaning", true]]);
  assert.deepEqual(read("Outcome is well served by this change."), [["SC-0001", "same meaning", true], [null, "changes meaning", false]]);
  // The subject opens the line at a word boundary: Outcomes and SC-00012 are other prose.
  assert.deepEqual(read("Outcomes are fine."), [["SC-0001", "same meaning", true]]);
  assert.deepEqual(read('SC-00012 same meaning "c"'), [["SC-0001", "same meaning", true]]);
});

// verifies: B-5ee48c5d
test("an unbulleted changes-meaning line after a blank line under Wording corrections is recorded and raises a decision; an Outcome prose line raises one too", () => {
  const root = workspace();
  const goalId = closedGoal(root, "unbulleted");
  const recorded = certifiedRound(root, goalId,
    'Wording corrections\n\nSC-0001 changes meaning "the time is printed in UTC"\n\nOutcome reads well as it stands.\n\nThe rest is prose.\nVERDICT: PASS\n');
  const evidence = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8")).nodes.find((node) => node.id === recorded.node_id);
  assert.deepEqual(evidence.attributes.wording_corrections.map((item) => [item.subject_id, item.readable]), [["SC-0001", true], [null, false]]);
  const pending = pendingDecisions(root, goalId);
  assert.equal(pending.length, 2, JSON.stringify(pending));
  for (const node of pending) assert.match(JSON.stringify(node), /material_intent_change/);
});

function answer(root, goalId, nodeId, choice) {
  return gdd(root, ["decide", "answer", "--goal", goalId, "--node", nodeId, "--choice", choice, "--rationale", "a person answered", "--approved-by", "Rodney Willis"]);
}

const RAISING_ROUND = 'SC-0001: MET\n## Scope gaps (for decision)\n- a remote that never held the refs\nWording corrections\n- SC-0001 changes meaning "the time is printed in UTC"\n- SC-0001: the count is off by one\nVERDICT: PASS\n';

function envelopeCase1(accept, status) {
    const root = workspace();
    const goalId = closedGoal(root, `answered-${status}`, { accept });
    certifiedRound(root, goalId, RAISING_ROUND);
    const pending = pendingDecisions(root, goalId);
    assert.equal(pending.length, 3);
    assert.equal(goalJson(root, goalId).status, status);
    assert.match(JSON.stringify(gdd(root, ["audit", "--goal", goalId])), /DEC-/);
    for (const node of pending) {
      const choice = node.attributes.scope_gap ? "File it for later" : "Keep the wording as it stands";
      const answered = answer(root, goalId, node.id, choice);
      assert.equal(answered.ok, true, JSON.stringify(answered));
      assert.equal(eventsOf(root, goalId).at(-1).type, "decision.answered");
      assert.equal(goalJson(root, goalId).status, status);
    }
    assert.equal(pendingDecisions(root, goalId).length, 0);
    assert.equal(statementOf(root, goalId, "SC-0001"), "the time is printed");
    const audit = gdd(root, ["audit", "--goal", goalId]);
    assert.equal(audit.goals[0].passed, true, JSON.stringify(audit));
  }

// verifies: B-79881a88
test("a round recorded on an satisfied goal raises decisions that decide answer records; the goal stays satisfied and its audit passes", () => envelopeCase1(false, "satisfied"));

// verifies: B-79881a88
test("a round recorded on an accepted goal raises decisions that decide answer records; the goal stays accepted and its audit passes", () => envelopeCase1(true, "accepted"));

// verifies: B-79881a88, B-5ee48c5d, B-4ad0cdab, B-ae66fe4b
test("Change the wording as proposed on a satisfied goal rewrites the named criterion, shown in goal.md and status; the goal stays satisfied and its evidence current", () => {
  const root = workspace();
  const goalId = closedGoal(root, "rewritten");
  certifiedRound(root, goalId, 'Wording corrections\n- SC-0001 changes meaning "the time is printed in UTC"\n- SC-0001: the count is off by one\nVERDICT: PASS\n');
  const [named, unread] = pendingDecisions(root, goalId);
  const changed = answer(root, goalId, named.id, "Change the wording as proposed");
  assert.equal(changed.ok, true, JSON.stringify(changed));
  assert.equal(statementOf(root, goalId, "SC-0001"), "the time is printed in UTC");
  assert.equal(gdd(root, ["status", "--goal", goalId, "--full"]).criteria.find((item) => item.id === "SC-0001").statement, "the time is printed in UTC");
  assert.ok(readFileSync(join(root, ".gdd/goals", goalId, "goal.md"), "utf8").includes("the time is printed in UTC"));
  const event = eventsOf(root, goalId).at(-1);
  assert.equal(event.type, "decision.answered");
  assert.deepEqual(event.payload.wording_changed, { id: "SC-0001", old: "the time is printed", new: "the time is printed in UTC" });
  for (const args of [['status', '--full'], ['handoff', '--json']]) {
    const report = gdd(root, [...args, '--goal', goalId]);
    assert.equal(report.ok, true, JSON.stringify(report));
    assert.deepEqual(report.decision_digest.criterion_changes.find(row => row.id === event.id), { id: event.id, timestamp: event.timestamp, ...event.payload });
  }
  // A line the controller does not read names no item: the answer is recorded and no wording changes.
  const unreadAnswer = answer(root, goalId, unread.id, "Change the wording as proposed");
  assert.equal(unreadAnswer.ok, true, JSON.stringify(unreadAnswer));
  assert.equal(eventsOf(root, goalId).at(-1).payload.wording_changed, undefined);
  assert.equal(statementOf(root, goalId, "SC-0001"), "the time is printed in UTC");
  assert.equal(goalJson(root, goalId).status, "satisfied");
  const audit = gdd(root, ["audit", "--goal", goalId]);
  assert.equal(audit.goals[0].passed, true, JSON.stringify(audit));
});

function envelopeCase2(accept, status) {
    const root = workspace();
    const goalId = closedGoal(root, `legacy-${status}`, { accept });
    certifiedRound(root, goalId, 'Wording corrections\n- SC-0001 changes meaning "the time is printed in UTC"\nVERDICT: PASS\n');
    // A decision an earlier controller raised carries the correction's text and its round, not the parsed correction.
    const graphPath = join(root, ".gdd/goals", goalId, "graph.json");
    const graph = JSON.parse(readFileSync(graphPath, "utf8"));
    for (const node of graph.nodes) if (node.type === "decision") delete node.attributes.correction;
    writeFileSync(graphPath, `${JSON.stringify(graph, null, 2)}\n`);
    const [node] = pendingDecisions(root, goalId);
    assert.equal(node.attributes.correction, undefined);
    const changed = answer(root, goalId, node.id, "Change the wording as proposed");
    assert.equal(changed.ok, true, JSON.stringify(changed));
    assert.equal(statementOf(root, goalId, "SC-0001"), "the time is printed in UTC");
    assert.deepEqual(eventsOf(root, goalId).at(-1).payload.wording_changed, { id: "SC-0001", old: "the time is printed", new: "the time is printed in UTC" });
    assert.equal(goalJson(root, goalId).status, status);
  }

// verifies: B-79881a88, B-4ad0cdab
test("Change the wording as proposed on a decision raised before the correction was stored on it recovers the proposal from its round, on a goal left satisfied", () => envelopeCase2(false, "satisfied"));

// verifies: B-79881a88, B-4ad0cdab
test("Change the wording as proposed on a decision raised before the correction was stored on it recovers the proposal from its round, on a goal left accepted", () => envelopeCase2(true, "accepted"));

// verifies: B-79881a88, B-5ee48c5d, B-4ad0cdab
test("Change the wording as proposed refuses correction_stale when the criterion changed since the round read it, and records nothing", () => {
  const root = workspace();
  const goalId = closedGoal(root, "stale-answer");
  certifiedRound(root, goalId, 'Wording corrections\n- SC-0001 changes meaning "the time is printed in UTC"\nVERDICT: PASS\n');
  const [node] = pendingDecisions(root, goalId);
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--amend-success", "SC-0001=the time is printed twice", "--approved-by", "Rodney Willis"]).ok, true);
  const before = eventsOf(root, goalId).length;
  const refused = answer(root, goalId, node.id, "Change the wording as proposed");
  assert.equal(refused.code, "correction_stale", JSON.stringify(refused));
  assert.equal(eventsOf(root, goalId).length, before);
  assert.equal(statementOf(root, goalId, "SC-0001"), "the time is printed twice");
});

// verifies: B-79881a88, B-af322682
test("decide answer on a satisfied goal refuses a decision that is not pending and one that is another goal's, by name, and records nothing", () => {
  const root = workspace();
  const goalId = closedGoal(root, "refused-answers");
  certifiedRound(root, goalId, 'Wording corrections\n- SC-0001 changes meaning "the time is printed in UTC"\nVERDICT: PASS\n');
  const [node] = pendingDecisions(root, goalId);
  const first = answer(root, goalId, node.id, "Keep the wording as it stands");
  assert.equal(first.ok, true);
  let other = null;
  const snapshot = () => Object.fromEntries([goalId, ...(other ? [other] : [])].flatMap(id =>
    ["goal.json", "graph.json", "events.jsonl", "goal.md"].map(file => [id + file, readFileSync(join(root, ".gdd/goals", id, file), "utf8")])));
  const initial = snapshot();
  assert.equal(answer(root, goalId, node.id, "Keep the wording as it stands").replayed, true);
  assert.deepEqual(snapshot(), initial);
  other = correctableGoal(root, "other-goal");
  certifiedRound(root, other, 'Wording corrections\n- SC-0001 changes meaning "a"\n- SC-0001 changes meaning "b"\nVERDICT: PASS\n');
  const foreign = pendingDecisions(root, other).at(-1).id;
  assert.ok(!JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8")).nodes.some((item) => item.id === foreign));
  const before = snapshot();
  // Other-goal events do not advance this goal's operation identity. A new
  // rationale is a new intent, and must enforce the nonpending refusal.
  const again = gdd(root, ["decide", "answer", "--goal", goalId, "--node", node.id, "--choice", "Keep the wording as it stands", "--rationale", "a new answer", "--approved-by", "Rodney Willis"]);
  assert.equal(again.code, "illegal_transition", JSON.stringify(again));
  assert.deepEqual(snapshot(), before);
  const elsewhere = answer(root, goalId, foreign, "Keep the wording as it stands");
  assert.equal(elsewhere.code, "unknown_node", JSON.stringify(elsewhere));
  assert.deepEqual(snapshot(), before);
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "The existing criterion still holds"]).ok, true);
  const advanced = snapshot();
  assert.equal(answer(root, goalId, node.id, "Keep the wording as it stands").code, "illegal_transition");
  assert.deepEqual(snapshot(), advanced);
  const explicit = gdd(root, ["decide", "answer", "--goal", goalId, "--node", node.id, "--choice", "Keep the wording as it stands", "--rationale", "a person answered", "--approved-by", "Rodney Willis", "--operation-id", first.operation_id]);
  assert.equal(explicit.replayed, true);
  assert.deepEqual(snapshot(), advanced);
  assert.equal(goalJson(root, goalId).status, "satisfied");
});

// verifies: B-79881a88
test("a satisfied goal still refuses decide request and non-defect work add, and a cancelled goal still refuses decide answer, goal_immutable", () => {
  const root = workspace();
  const goalId = closedGoal(root, "still-immutable");
  const request = gdd(root, ["decide", "request", "--goal", goalId, "--question", "q?", "--option", "a", "--option", "b", "--trigger", "material_intent_change"]);
  assert.equal(request.code, "goal_immutable", JSON.stringify(request));
  const work = gdd(root, ["work", "add", "--goal", goalId, "--title", "more", "--satisfies", "SC-0001"]);
  assert.equal(work.code, "goal_immutable", JSON.stringify(work));
  certifiedRound(root, goalId, 'Wording corrections\n- SC-0001 changes meaning "the time is printed in UTC"\nVERDICT: PASS\n');
  const [node] = pendingDecisions(root, goalId);
  assert.equal(gdd(root, ["goal", "cancel", "--goal", goalId, "--reason", "superseded by another goal", "--approved-by", "Rodney Willis"]).ok, true);
  const cancelled = answer(root, goalId, node.id, "Keep the wording as it stands");
  assert.equal(cancelled.code, "goal_immutable", JSON.stringify(cancelled));
});
// verifies: B-1f2cb8d1, B-81af7f1c, B-31af6fc8, B-2509674a, B-5ee48c5d, B-7f9798fe
test('auxiliary headings exclude frames while preserving entries and sibling headings around them', async () => {
  const { scopeGaps, reviewerNotes, minorFindings, outOfEnvelopeNotes, wordingCorrections } = await import('../lib/envelope.mjs');
  const readers = [
    ['Scope gaps (for decision)', scopeGaps, 'A real scope question'],
    ['Notes (non-blocking)', reviewerNotes, 'A real note'],
    ['Minor findings (non-blocking)', minorFindings, 'A minor defect'],
    ['Out of envelope (non-blocking)', text => outOfEnvelopeNotes(text).map(row => row.text), 'ENV-other — An observation'],
    ['Wording corrections', text => wordingCorrections(text).map(row => row.text), 'Outcome changes meaning "Proposed outcome"'],
  ];
  const framed = 'GDD_REPORT_BEGIN\nScope gaps (for decision)\n- hidden gap\nNotes (non-blocking)\n- hidden note\nAMENDMENT EVT-9999: DOES NOT SERVE — hidden judgment\nGDD_REPORT_END';
  for (const [heading, read, entry] of readers) {
    for (const newline of ['\n', '\r\n']) {
      for (const body of [
        `${framed}\n${heading}\n- ${entry}`,
        `${heading}\n- ${entry}\n${framed}`,
        `${heading}\n${framed}\n- ${entry}`,
        `${heading}\n- ${entry}\n${framed}\n- ${entry}`,
      ]) {
        assert.deepEqual(read(body.replaceAll('\n', newline)), body.includes(`- ${entry}\n${framed}\n- ${entry}`) ? [entry, entry] : [entry], body);
      }
      assert.deepEqual(read(`${heading}\n(none)\n${framed}`.replaceAll('\n', newline)), []);
      for (const [sibling, , other] of readers.filter(row => row[0] !== heading)) {
        assert.deepEqual(read(`${heading}\n- ${entry}\n${framed}\n${sibling}\n- ${other}`.replaceAll('\n', newline)), [entry]);
      }
    }
  }
});

// verifies: B-7f9798fe
test('commentary accepts only whole-line frame delimiters and safely excludes incomplete payloads', async () => {
  const { reviewerCommentaryLines } = await import('../lib/envelope.mjs');
  assert.deepEqual(reviewerCommentaryLines('before\nGDD_REPORT_BEGIN\nAMENDMENT EVT-9999: DOES NOT SERVE\nGDD_REPORT_END\nafter'), ['before', 'after']);
  assert.deepEqual(reviewerCommentaryLines('before\nGDD_REPORT_BEGIN\npayload'), ['before']);
  assert.deepEqual(reviewerCommentaryLines('before\nGDD_REPORT_END\nafter'), ['before', 'after']);
  assert.deepEqual(reviewerCommentaryLines('lead GDD_REPORT_BEGIN\nhidden\nGDD_REPORT_END\nafter'), ['lead ', 'after']); // B-7f9798fe: a trailing marker opens the frame
  const unknown = 'gdd_report_begin\nGDD_REPORT_BEGIN suffix\nOrdinary prose'; assert.deepEqual(reviewerCommentaryLines(unknown), unknown.split('\n'));
});

function assertEvidenceOrder(section, ids, message) {
  const displayed = [...section.matchAll(/^\| [^\n]*?\((EVD-\d+)\)/gm)].map(match => match[1]);
  assert.deepEqual(displayed, ids, message + '\n' + section);
}

async function envelopeCase3(display) {
  const { recordedOutOfEnvelopeNotes } = await import('../lib/envelope.mjs');
  const root = workspace();
  const goalId = defectGoal(root, 'note-chronology').goal_id;
  for (const name of ['first', 'second']) certifiedRound(root, goalId, 'Notes (non-blocking)\n- ' + name + ' reviewer note\nOut of envelope (non-blocking)\n- ' + name + ' envelope note\nVERDICT: PASS\n');
  const path = join(root, '.gdd/goals', goalId, 'graph.json');
  const original = JSON.parse(readFileSync(path, 'utf8'));
  const evidence = original.nodes.filter(node => node.type === 'evidence' && node.attributes?.notes?.length);
  assert.equal(evidence.length, 2);
  // Disposable historical-read fixture: only the persisted timestamp spellings change.
  const pairs = [
    ['2026-09-25T12:00:00Z', '2026-09-25T12:00:00.500Z'],
    ["2026-09-25T12:00:00.0001Z", "2026-09-25T12:00:00.0009Z"],
    ["2026-09-25T12:00:00.00010Z", "2026-09-25T12:00:00.0001001Z"],
    ['2026-09-25T12:00:00.1Z', '2026-09-25T12:00:00.11Z'],
    ['2026-09-25T12:30:00Z', '2026-09-25T09:00:00-04:00'],
    ['2026-09-25T12:00:00+02:00', '2026-09-25T11:00:00Z'],
    ['2026-09-25T12:00:00Z', '2026-09-25T12:00:00.000Z'],
    ['2026-09-25T12:00:00Z', '2026-09-25T08:00:00-04:00'],
  ];
  for (const [older, newer] of pairs) {
    const graph = structuredClone(original);
    graph.nodes.find(node => node.id === evidence[0].id).created_at = older;
    graph.nodes.find(node => node.id === evidence[1].id).created_at = newer;
    writeFileSync(path, JSON.stringify(graph));
    const status = gdd(root, ['status', '--goal', goalId]);
    assert.equal(status.ok, true, JSON.stringify(status));
    if (display === 'status') assert.deepEqual(status.out_of_envelope.map(note => note.evidence_id), evidence.map(node => node.id), older + ' / ' + newer);
    assert.equal(gdd(root, ['render']).ok, true);
    const document = readFileSync(join(root, '.gdd/goals', goalId, 'goal.md'), 'utf8');
    for (const heading of display === 'status' ? [] : [display]) {
      const body = document.split('## ' + heading)[1].split('\n## ')[0];
      assertEvidenceOrder(body, evidence.map(node => node.id), heading + ': ' + older + ' / ' + newer);
    }
  }
  const nodes = evidence.map(node => structuredClone(node));
  nodes[0].created_at = 'unrecognized timestamp';
  nodes[1].created_at = '2026-09-25T12:00:00Z';
  nodes[0].attributes.out_of_envelope.push({ entry_id: null, text: 'second note within first round' });
  assert.deepEqual(recordedOutOfEnvelopeNotes({ nodes: nodes.toReversed() }).map(note => note.text), [...nodes[0].attributes.out_of_envelope, ...nodes[1].attributes.out_of_envelope].map(note => note.text));
  const { renderGoal } = await import('../lib/render.mjs');
  for (const older of ['unrecognized timestamp', '2026-02-30T12:00:00Z', null]) {
    nodes[0].created_at = older;
    const graph = { ...original, nodes: [...original.nodes.filter(node => !evidence.some(row => row.id === node.id)), ...nodes.toReversed()] };
    const document = renderGoal(goalJson(root, goalId), graph);
    for (const heading of ['Reviewer notes', 'Out-of-envelope notes']) {
      const body = document.split('## ' + heading)[1].split('\n## ')[0];
      assertEvidenceOrder(body, heading === 'Reviewer notes' ? nodes.map(node => node.id) : [nodes[0].id, nodes[0].id, nodes[1].id], heading + ': malformed timestamp falls back as oldest');
    }
  }
  nodes[0].created_at = '2026-09-25T12:00:00Z';
  nodes[1].created_at = '2026-09-25T08:00:00-04:00';
  const reversed = nodes.toReversed();
  assert.deepEqual(recordedOutOfEnvelopeNotes({ nodes: reversed }).map(note => note.evidence_id), [nodes[1].id, nodes[0].id, nodes[0].id]);
  const body = renderGoal(goalJson(root, goalId), { ...original, nodes: reversed }).split('## Reviewer notes')[1].split('\n## ')[0];
  assertEvidenceOrder(body, [nodes[1].id, nodes[0].id], 'equal instants retain input order');
}

// verifies: B-81af7f1c, B-2509674a
test("note display chronology compares instants for status", async () => envelopeCase3("status"));

// verifies: B-81af7f1c, B-2509674a
test("note display chronology compares instants for Out-of-envelope notes", async () => envelopeCase3("Out-of-envelope notes"));

// verifies: B-81af7f1c, B-2509674a
test("note display chronology compares instants for Reviewer notes", async () => envelopeCase3("Reviewer notes"));

// verifies: B-81af7f1c, B-2509674a
test('fractional note displays order reversed input and preserve equivalent-instant input ties', async () => {
  const { recordedOutOfEnvelopeNotes } = await import('../lib/envelope.mjs');
  const { renderGoal } = await import('../lib/render.mjs');
  const root = workspace();
  const goalId = defectGoal(root, 'fractional-notes').goal_id;
  for (const name of ['early', 'late']) certifiedRound(root, goalId, 'Notes (non-blocking)\n- ' + name + '\nOut of envelope (non-blocking)\n- ' + name + '\nVERDICT: PASS\n');
  const graph = JSON.parse(readFileSync(join(root, '.gdd/goals', goalId, 'graph.json'), 'utf8'));
  const notes = graph.nodes.filter(node => node.type === 'evidence' && node.attributes?.notes?.length);
  const early = notes[0], late = notes[1];
  early.created_at = '2026-10-04T10:00:00.00010Z';
  late.created_at = '2026-10-04T11:00:00.0001001+01:00';
  for (const order of [notes, notes.toReversed()]) {
    const fixture = { ...graph, nodes: [...graph.nodes.filter(node => !notes.includes(node)), ...order] };
    assert.deepEqual(recordedOutOfEnvelopeNotes(fixture).map(note => note.evidence_id), [early.id, late.id]);
    const body = renderGoal(goalJson(root, goalId), fixture);
    for (const heading of ['Reviewer notes', 'Out-of-envelope notes']) {
      const section = body.split('## ' + heading)[1].split('\n## ')[0];
      assertEvidenceOrder(section, [early.id, late.id], heading);
    }
  }
  late.created_at = '2026-10-04T11:00:00.0001+01:00';
  for (const order of [notes, notes.toReversed()]) {
    const fixture = { ...graph, nodes: order };
    assert.deepEqual(recordedOutOfEnvelopeNotes(fixture).map(note => note.evidence_id), order.map(node => node.id));
    const section = renderGoal(goalJson(root, goalId), fixture).split('## Reviewer notes')[1].split('\n## ')[0];
    assertEvidenceOrder(section, order.map(node => node.id), 'equivalent fractional instants retain input order');
  }
});
