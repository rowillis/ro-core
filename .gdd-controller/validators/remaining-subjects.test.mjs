// Process designer: Rodney Willis
// Synthetic authority and malformed records belong only to disposable fixtures.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import { literal, readableResult, references, workspaceReferences } from "../lib/presentation.mjs";
import { planRunBrief } from "../lib/run.mjs";
import { WORK_HEADING, WORK_STUB } from "../lib/plans.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
// A reviewer config inherited from the launching shell (GDD_CERTIFICATION_CONFIG) must not reach a disposable fixture.
function fixtureEnv() {
  const env = { ...process.env };
  delete env.GDD_CERTIFICATION_CONFIG;
  return env;
}
function call(root, args, flags = ["--json"]) {
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--now", "2026-10-10T01:00:00Z", ...args, ...flags]), { encoding: "utf8", maxBuffer: 40 * 1024 * 1024, env: fixtureEnv() });
  assert.equal(result.error, undefined);
  assert.ok([0, 1].includes(result.status), result.stderr);
  return { status: result.status, stdout: result.stdout };
}
function ok(root, args) {
  const result = call(root, args);
  assert.equal(result.status, 0, result.stdout);
  const answer = JSON.parse(result.stdout);
  if (answer.ok && answer.goal_id && ["goal start", "plan emit", "plan to-goal", "idea to-goal"].includes(args.slice(0, 2).join(" "))) {
    preTargetedCloseFixture(root, ["goal", "close", "--goal", answer.goal_id]);
  }
  return answer;
}
function fixture(t) {
  const root = fixtureDir("gdd-remaining-subjects-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  ok(root, ["init"]);
  return root;
}
// A close judges committed HEAD, so the disposable fixture is a repository with one commit.
function gitCommitFixture(root) {
  const git = (...args) => spawnSync("git", ["-C", root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], { encoding: "utf8" });
  git("init", "--quiet");
  git("add", "-A");
  git("commit", "--quiet", "-m", "fixture");
}
function snapshot(root, path = ".gdd") {
  return readdirSync(join(root, path), { withFileTypes: true }).flatMap(entry => {
    const file = `${path}/${entry.name}`;
    return entry.isDirectory() ? snapshot(root, file) : [[file, readFileSync(join(root, file)).toString("base64")]];
  });
}
// Each `goal close` call writes its own close-attempt record, so only that path differs between repeats.
const ATTEMPT_RECORD = /\.gdd\/close-attempts\/\d{8}T\d{9}Z-[0-9a-f]{8}\.json/g;
const anyAttempt = ({ status, stdout }) => ({ status, stdout: stdout.replace(ATTEMPT_RECORD, ".gdd/close-attempts/ATTEMPT.json") });
const withoutAttempts = root => snapshot(root).filter(([file]) => !file.startsWith(".gdd/close-attempts/"));
function refusal(root, args, code) {
  const before = withoutAttempts(root);
  const machine = call(root, args);
  assert.equal(machine.status, 1);
  const result = JSON.parse(machine.stdout);
  assert.equal(result.code, code, machine.stdout);
  const text = call(root, args, ["--text"]);
  assert.equal(text.status, 1);
  assert.deepEqual(anyAttempt(call(root, args)), anyAttempt(machine));
  assert.deepEqual(anyAttempt(call(root, args, ["--text", "--json"])), anyAttempt(machine));
  assert.deepEqual(anyAttempt(call(root, args, [])), anyAttempt(machine));
  assert.deepEqual(withoutAttempts(root), before, "all fixture snapshots, projections, events and history remain byte exact");
  assert.ok(text.stdout.includes(`message: ${literal(result.message)}`));
  return { result, text: text.stdout };
}
function draftedPlan(root, title, rows) {
  const made = ok(root, ["plan", "new", "--name", title, "--concept", "People understand plan progress"]);
  const path = join(root, made.plan);
  let text = readFileSync(path, "utf8").replace(/## Workflows\n\n_Not drafted yet[^\n]*\n/, "## Workflows\n\nFixture workflow.\n")
    .replace(/_Not drafted yet — formulas[^\n]*\n/, "Fixture specifications.\n");
  const at = text.indexOf(WORK_STUB);
  assert.notEqual(at, -1);
  text = text.slice(0, at) + `### ${WORK_HEADING}\n\n${rows.join("\n")}\n` + text.slice(at + WORK_STUB.length + 1);
  writeFileSync(path, text);
  ok(root, ["plan", "specify", "--plan", made.plan]);
  return { name: made.plan, path, title };
}

// verifies: B-1d2d9ff1, B-77407c06
test("actual overlap refusals describe every primary and sibling catalog row in producer order", t => {
  const root = fixture(t);
  gitCommitFixture(root);
  const statements = ["Primary rule keeps WORK-0001 and `./gdd goal close` literal.", "Sibling rule keeps quoted B-aaaaaaaa literal.", "Other file rule keeps reviewer errors literal."];
  const ids = statements.map((statement, index) => ok(root, ["behavior", "capture", "--statement", statement, "--applies-to", index === 2 ? "src/other.ts" : "src/limiter.ts"]).behavior_id);
  for (const title of ["First overlap owner", "Second overlap owner"]) {
    const goal = ok(root, ["goal", "start", "--title", title, "--outcome", "Readers understand affected rules", "--success", "A readable rule is shown", "--legacy-source", `Disposable overlap fixture ${title}`, "--approved-by", "Test Approver"]).goal_id;
    ok(root, ["evidence", "record", "--goal", goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Synthetic fixture observation"]);
    ok(root, ["evidence", "record", "--goal", goal, "--subject", goal, "--kind", "certification", "--verdict", "pass", "--producer", "Synthetic producer", "--certifier", "Synthetic reviewer", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--summary", "Synthetic fixture only"]);
    const { result, text } = refusal(root, ["goal", "close", "--goal", goal, "--changed", "src/limiter.ts", "--changed", "src/other.ts", "--dry-run"], "behavior_overlap_unaddressed");
    assert.ok(text.includes(`${title} (${goal})`));
    assert.deepEqual(new Set(result.details.unaddressed.map(row => row.behavior_id)), new Set(ids));
    const positions = result.details.unaddressed.map(row => {
      const label = `${literal(row.statement)} (${row.behavior_id})`;
      assert.ok(text.includes(label), text);
      assert.ok(text.includes(`statement: ${literal(row.statement)}`));
      assert.ok(text.includes(`matched path: ${row.matched_path}`));
      return text.indexOf(label);
    });
    assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
    assert.ok(!text.includes("Description unavailable (WORK-0001)"));
  }
});

// verifies: B-1d2d9ff1, B-77407c06
test("actual malformed and stale plan work refusals describe the plan and retain every diagnostic", t => {
  const root = fixture(t);
  const flags = ["--input-form", "none|Only disposable fixture input is used", "--outcome", "Readers understand plans", "--success", "Descriptions accompany identities"];
  const broken = draftedPlan(root, "Explain Malformed Work", ["- **Complete work** — implement", "- **Incomplete WORK-0001**", "- **Another incomplete row**"]);
  const first = refusal(root, ["plan", "to-goal", "--plan", broken.name, ...flags, "--dry-run"], "work_unreadable");
  assert.equal(first.result.details.problems.length, 2);
  const stream = draftedPlan(root, "Explain Stale Slice", ["- **First batch** — implement — slice 1", "- **Later batch** — implement — slice 2"]);
  const emitted = ok(root, ["plan", "emit", "--plan", stream.name, ...flags]);
  const body = readFileSync(stream.path, "utf8");
  assert.ok(body.includes(`${emitted.goal_id}/WORK-0001`));
  assert.ok(body.includes(`emitted ${emitted.goal_id}`));
  writeFileSync(stream.path, body.replace("### Outcome delta", "- **Late WORK-0001** — implement — slice 1\n- **Second late row** — implement — slice 1\n\n### Outcome delta"));
  const second = refusal(root, ["plan", "emit", "--plan", stream.name, "--title", "Third batch", ...flags, "--dry-run"], "work_unreadable");
  assert.equal(second.result.details.problems.length, 2);
  for (const [plan, observation] of [[broken, first], [stream, second]]) {
    assert.ok(observation.text.includes(`plan: ${plan.title} (${plan.name})`));
    for (const problem of observation.result.details.problems) for (const [field, value] of Object.entries(problem)) assert.ok(observation.text.includes(`${field}: ${literal(value)}`));
  }
});

// verifies: B-1d2d9ff1
test("closed overlap row forms use catalog descriptions while unknown fields and payload bodies stay literal", () => {
  const id = "B-aaaaaaaa", goal = "GOAL-2026-10-owner", statement = `Rule quotes ${goal}, ${id}, WORK-0001 and \`./gdd work done\`.`;
  const ref = references([{ item: { id, statement } }, { item: { id: goal, title: "Actual owner" } }, { item: { id: "WORK-0001", title: "Must not substitute" }, owner: { id: goal, title: "Actual owner" } }]);
  const row = { behavior_id: id, statement, matched_path: `src/${goal}/file.ts` };
  const result = { ok: false, code: "behavior_overlap_unaddressed", message: `Reviewer error ${id} WORK-0001`, details: { goal_id: goal, unaddressed: [row, { ...row, added_by: "verified_by_changed_test" }, { ...row, added_by: "in_conflict_with" }, { ...row, extension: "WORK-0001" }, { ...row, behavior_id: id + "extra" }, null, "WORK-0001"], changed: ["./gdd goal close"], grain: [], unknown: { behavior_id: id } } };
  const before = structuredClone(result);
  const text = readableResult(result, ref, goal);
  assert.equal(text.split(`${literal(statement)} (${id})`).length - 1, 3);
  assert.ok(text.includes(`message: ${literal(result.message)}`));
  assert.ok(!text.includes("Must not substitute"));
  assert.ok(text.includes("extension: WORK-0001"));
  assert.ok(text.includes(`unknown:\n      behavior id: ${id}`));
  assert.deepEqual(result, before);
  for (const malformed of [null, "WORK-0001", { behavior_id: id }, { unaddressed: row }, { unaddressed: [{ ...row, statement: null }] }, { unaddressed: [{ ...row, added_by: "unknown default" }] }, { unaddressed: [{ ...row, behavior_id: { id } }] }]) {
    const unsupported = readableResult({ ...result, details: malformed }, ref, goal);
    assert.ok(!unsupported.includes(`${literal(statement)} (${id})`));
  }
  for (const variant of [{ ...result, code: "other_refusal" }, { ...result, ok: true }, { command: "other", attributes: result.details }]) assert.ok(!readableResult(variant, ref, goal).includes(`${literal(statement)} (${id})`));
});

// verifies: B-1d2d9ff1
test("explicit plan refusals use populated missing unreadable and untitled sources without inventing owners", t => {
  const root = fixture(t), name = ".gdd/plans/2026-10-source.md", path = join(root, name);
  const details = { plan: name, problems: [{ line: 3, text: "WORK-0001 `./gdd plan emit`", expected: "B-aaaaaaaa" }], unknown: { plan: name } };
  const result = { ok: false, code: "work_unreadable", message: `Original error ${name}`, details };
  for (const [body, expected] of [[null, "record unavailable"], ["unreadable plan syntax", "a plan document opens"], ["Plan: \n=======\n", "no usable description recorded"], ["Plan: Source title WORK-0001\n=======\n", "Source title WORK-0001"]]) {
    if (body === null) rmSync(path, { force: true }); else writeFileSync(path, body);
    const before = snapshot(root);
    const text = readableResult(result, workspaceReferences(root));
    assert.ok(text.includes(body?.includes("Source title") ? `Source title WORK-0001 (${name})` : `Description unavailable (${name})`), text);
    assert.ok(text.includes(expected), text);
    assert.ok(text.includes(`unknown:\n      plan: ${name}`));
    assert.ok(text.includes("text: WORK-0001 \\`./gdd plan emit\\`"));
    assert.deepEqual(snapshot(root), before);
  }
  for (const plan of [name + "extra", { id: name }, [name], null]) assert.ok(!readableResult({ ...result, details: { ...details, plan } }, workspaceReferences(root)).includes(`Source title WORK-0001 (${name})`));
});

// verifies: B-1d2d9ff1
test("overlap subjects retain known catalog fallback sources", t => {
  const root = fixture(t), id = "B-aaaaaaaa", path = join(root, ".gdd/behaviors", `${id}.json`);
  const result = { ok: false, code: "behavior_overlap_unaddressed", message: "Unchanged error", details: { unaddressed: [{ behavior_id: id, statement: "Literal historical statement", matched_path: "src/file.ts" }] } };
  for (const body of [null, "unreadable JSON", JSON.stringify({ id, statement: "" }), JSON.stringify({ id, statement: "Current catalog statement" })]) {
    if (body === null) rmSync(path, { force: true }); else writeFileSync(path, body);
    const before = snapshot(root);
    const text = readableResult(result, workspaceReferences(root));
    assert.ok(text.includes(body?.includes("Current catalog") ? `Current catalog statement (${id})` : `Description unavailable (${id})`), text);
    if (!body?.includes("Current catalog")) assert.ok(text.includes(`.gdd/behaviors/${id}.json`));
    assert.ok(text.includes("statement: Literal historical statement"));
    assert.deepEqual(snapshot(root), before);
  }
});

// verifies: B-1d2d9ff1, B-e90af5b0, B-945a9ac6
test("real plan review brief describes only its heading and preserves protocol and source bodies", () => {
  const name = ".gdd/plans/2026-10-review.md", title = "Review WORK-0001 <literal> `./gdd plan emit`";
  const plan = { name, text: `Plan: ${title}\n=======\n\nOriginal WORK-0001 and B-aaaaaaaa body.\n` };
  const origin = { kind: "standalone", plan: name }, sources = { error: "Reviewer WORK-0001", command: "./gdd plan emit" }, context = { prior: "WORK-0001", repairs: [] }, rung = { provider: "fixture", model: "fixture", reasoning: "high" };
  const args = { plan, origin, sources, context, rung }, before = structuredClone(args);
  const brief = planRunBrief(args);
  assert.ok(brief.startsWith(`Run brief: advisor on plan ${literal(title)} (${name})\n`));
  assert.ok(brief.includes(`Subject: ${name}\nOrigin: ${JSON.stringify(origin)}\nReviewer identity: ${JSON.stringify(rung)}\n`));
  assert.ok(brief.includes(`Plan and selected scope:\n${plan.text}\n`));
  assert.ok(brief.includes(`Origin and catalog sources:\n${JSON.stringify(sources, null, 2)}\n`));
  assert.ok(brief.includes(`Prior report and repairs:\n${JSON.stringify(context, null, 2)}\n`));
  assert.ok(brief.includes("subject (exact path above)"));
  assert.deepEqual(args, before);
  for (const text of [undefined, "unrecognized body", "Plan: \n=======\n"]) {
    const fallback = planRunBrief({ ...args, plan: { name, text } });
    assert.ok(fallback.startsWith(`Run brief: advisor on plan Description unavailable (${name}) — ${name}: `));
    assert.ok(fallback.includes(`Subject: ${name}\n`));
  }
});

// verifies: B-1d2d9ff1, B-77407c06
test("actual sibling plan refusal subjects retain machine bytes and every literal diagnostic", t => {
  const root = fixture(t);
  const plan = draftedPlan(root, "Actual Sibling Plan WORK-0001", ["- **First batch** — implement — slice 1", "- **Later batch** — implement — slice 2"]);
  const clean = readFileSync(plan.path, "utf8");
  const flags = ["--input-form", "none|Only disposable fixture input is used", "--outcome", "Readers understand plans", "--success", "Descriptions accompany identities"];
  const emit = ["plan", "emit", "--plan", plan.name];
  const reason = "Keep WORK-0001 and ./gdd plan emit as literal diagnostic source";
  const observations = [];
  const observe = (args, code) => {
    const observation = refusal(root, args, code);
    assert.equal(observation.result.details.plan, plan.name);
    assert.ok(observation.text.includes(`plan: ${literal(plan.title)} (${plan.name})`), observation.text);
    // Closed structural companions change alongside the plan; diagnostics stay literal.
    const literalDetails = readableResult({ ...observation.result, code: "unknown_fixture_code" }, workspaceReferences(root));
    assert.equal(readableResult(observation.result, workspaceReferences(root)), literalDetails.replace("code: unknown\\_fixture\\_code", `code: ${literal(code)}`)
      .replace(`plan: ${plan.name}`, `plan: ${literal(plan.title)} (${plan.name})`)
      // Read the owning fixture snapshot independently of the resolver under test.
      .replace(/goal id: (GOAL-[A-Za-z0-9-]+)/g, (_, id) => `goal id: ${literal(JSON.parse(readFileSync(join(root, ".gdd/goals", id, "goal.json"), "utf8")).title)} (${id})`));
    observations.push({ args, ...observation });
  };
  observe([...emit, "--slice", "99", ...flags, "--dry-run"], "slice_unknown");
  observe(["plan", "slice", "--plan", plan.name, "--undrop", "1", "--reason", reason, "--dry-run"], "slice_not_dropped");
  ok(root, ["plan", "slice", "--plan", plan.name, "--drop", "2", "--reason", reason]);
  observe([...emit, "--slice", "2", ...flags, "--dry-run"], "slice_dropped");
  writeFileSync(plan.path, clean);
  const first = ok(root, [...emit, "--slice", "1", ...flags]);
  observe([...emit, "--slice", "1", ...flags, "--dry-run"], "slice_emitted");
  assert.ok(observations.at(-1).text.includes(first.goal_id));
  writeFileSync(plan.path, clean.replace(/^(> Status: .*)$/m, "$1\n> Slice 2: maybe WORK-0001"));
  observe([...emit, "--slice", "1", ...flags, "--dry-run"], "slice_ledger_unreadable");
  writeFileSync(plan.path, clean.replace(/^(> Status: .*)$/m, "$1\n> Slice 2: deferred first\n> Slice 2: deferred second"));
  observe([...emit, "--slice", "1", ...flags, "--dry-run"], "plan_callout_duplicate");
  writeFileSync(plan.path, clean.replace(/slice [12]/g, `slice ${Number.MAX_SAFE_INTEGER}`)
    .replace(/^(> Status: .*)$/m, `$1\n> Slice ${Number.MAX_SAFE_INTEGER}: deferred — ${reason}`));
  observe([...emit, ...flags, "--dry-run"], "invalid_value");
  const group = "### Acceptance criteria\n\n**Slice 1: primary**\n\nOutcome: Readers understand the primary.\n\n1. WORK-0001 stays literal.\n\n";
  writeFileSync(plan.path, clean.replace(`### ${WORK_HEADING}`, group + `### ${WORK_HEADING}`));
  observe([...emit, "--slice", "2", "--input-form", flags[1], "--dry-run"], "slice_contract_missing");
  observe([...emit, "--all", "--new-release", "missing siblings", "--input-form", flags[1], "--dry-run"], "slice_contract_missing");
  writeFileSync(plan.path, clean.replace(`### ${WORK_HEADING}`, group + group.replace("### Acceptance criteria\n\n", "") + `### ${WORK_HEADING}`));
  observe([...emit, "--slice", "2", ...flags, "--dry-run"], "slice_contract_unreadable");
  observe([...emit, "--all", "--new-release", "unreadable siblings", "--input-form", flags[1], "--dry-run"], "slice_contract_unreadable");
  writeFileSync(plan.path, clean.replace(`### ${WORK_HEADING}`, group.replace("1. WORK-0001", "Constraint: WORK-0001\n\n1. WORK-0001") + `### ${WORK_HEADING}`));
  observe([...emit, "--slice", "1", ...flags, "--dry-run"], "no_such_constraint");
  // Optional artifact destination belongs to this fixture invocation.
  if (process.env.GDD_SUBJECT_OBSERVATIONS) writeFileSync(process.env.GDD_SUBJECT_OBSERVATIONS, JSON.stringify(observations, null, 2) + "\n");
});

// verifies: B-1d2d9ff1, B-77407c06
test("actual linked idea constraint refusals describe the plan without substituting claim fragments", t => {
  const root = fixture(t);
  const idea = ok(root, ["idea", "capture", "--title", "Constraint Source Owner", "--need", "Readers understand plans", "--constraint", "First WORK-0001 limit", "--constraint", "Second WORK-0001 limit"]);
  const plan = draftedPlan(root, "Linked Constraint Plan", ["- **First batch** — implement — slice 1"]);
  const clean = readFileSync(plan.path, "utf8").replace(/^(> Status: .*)$/m, `$1\n> Idea: ${idea.idea_id}`);
  for (const [fragment, code] of [["unmatched WORK-0001", "no_such_constraint"], ["WORK-0001", "ambiguous_constraint"]]) {
    const group = `### Acceptance criteria\n\n**Slice 1: primary**\n\nOutcome: Readers understand plans.\n\nConstraint: ${fragment}\n\n1. Descriptions are shown.\n\n`;
    writeFileSync(plan.path, clean.replace(`### ${WORK_HEADING}`, group + `### ${WORK_HEADING}`));
    for (const selection of [["--slice", "1"], ["--all", "--new-release", "linked claims"]]) {
      const { result, text } = refusal(root, ["plan", "emit", "--plan", plan.name, ...selection, "--input-form", "none|Only disposable fixture input is used", "--dry-run"], code);
      assert.ok(text.includes(`plan: ${plan.title} (${plan.name})`), text);
      assert.ok(text.includes(`Constraint Source Owner (${idea.idea_id})`), text);
      assert.equal(result.details.fragment, fragment);
      assert.ok(text.includes(`fragment: ${fragment}`));
    }
  }
});

// verifies: B-1d2d9ff1
test("sibling plan refusal shape controls reject unknown codes extensions fragments and malformed forms", t => {
  const root = fixture(t), plan = draftedPlan(root, "Source Plan WORK-0001", ["- **First** — implement — slice 1"]);
  const ref = workspaceReferences(root);
  const goal = "GOAL-2026-10-other", idea = "IDEA-2026-10-other", behavior = "B-aaaaaaaa";
  const problem = { line: 4, text: `${plan.name} WORK-0001`, expected: "./gdd plan emit", key: "Slice 1", lines: [4, 5] };
  const forms = [
    ["unknown_plan", { plans_root: "/fixture/.gdd/plans" }], ["plan_outside_root", { plans_root: "/fixture/.gdd/plans" }],
    ["plan_unreadable", { code: "EISDIR" }], ["duplicate_plan", {}], ["plan_not_drafted", { section: "Workflows" }],
    ["workflows_not_drafted", {}], ["plan_converted", {}], ["plan_converted", { goal_id: goal }],
    ["plan_closed", { goals: [goal, goal] }], ["plan_emitting", { goals: [goal] }], ["plan_dropped", {}], ["plan_has_no_goals", {}],
    ["plan_status_unknown", { status: null, expected: ["Planning"] }], ["plan_terminal", { status: "Closed" }],
    ["plan_not_alive", { disposition: "Parked" }], ["both_roots_given", { behavior_id: behavior }],
    ["both_roots_given", { idea_id: idea, behavior_ids: [behavior] }], ["plan_not_on_idea", { idea_id: idea }],
    ["no_such_defect", { behavior_id: behavior }], ["duplicate_prototype", { prototype: ".gdd/plans/other.html" }],
    ["grant_mismatch", {}], ["grant_mismatch", { mismatches: ["--outcome WORK-0001"] }], ["grant_mismatch", { dropped: [{ behavior_id: behavior, callout: "preserves" }] }],
    ...["plan_callout_duplicate", "slice_ledger_unreadable", "slice_contract_unreadable", "envelope_unreadable", "input_forms_unreadable"].map(code => [code, { problems: [problem, problem] }]),
    ["slice_unknown", { slice: 99 }], ["slice_unknown", { slice: 99, emitting: [1, 2] }],
    ["slice_emitted", { slice: 1, goal_id: goal }], ["slice_dropped", { slice: 2, reason: "WORK-0001 ./gdd plan emit" }],
    ["slice_not_dropped", { slice: 1, state: "unemitted" }], ["slice_contract_missing", { slices: [{ slice: 1, lacks: ["outcome"] }] }],
    ["nothing_to_emit", { slices: [{ slice: 1, state: "dropped" }] }], ["invalid_value", { slice: Number.MAX_SAFE_INTEGER + 1 }], ["invalid_value", { slices: [1, 2] }],
    ["no_such_constraint", { slice: 1, line: 7, fragment: "WORK-0001" }],
    ["no_such_constraint", { idea_id: idea, slice: 1, line: 7, fragment: "WORK-0001" }],
    ["ambiguous_constraint", { idea_id: idea, slice: 1, line: 7, fragment: "WORK-0001", matched: ["WORK-0001 a", "WORK-0001 b"] }],
    ["outcome_delta_unreadable", { problems: ["WORK-0001"] }], ["outcome_delta_unproposed", { unproposed: ["WORK-0001"] }],
    ["outcome_or_technical_required", { flags: ["--outcome-id", "--technical"] }], ["plan_not_approved", { approval: { state: "missing" } }],
    ["input_forms_unauthored", { subsection: "Input forms" }],
  ];
  const label = `Source Plan WORK-0001 (${plan.name})`;
  for (const [code, fields] of forms) {
    const result = { ok: false, code, message: `Original ${plan.name} WORK-0001`, details: { plan: plan.name, ...fields } };
    const before = structuredClone(result);
    assert.ok(readableResult(result, ref).includes(label), code);
    assert.deepEqual(result, before);
    for (const variant of [
      { ...result, code: "unknown_code" }, { ...result, code: "toString" }, { ...result, ok: true },
      { ...result, details: { ...result.details, extension: plan.name } },
      ...["source", plan.name + "extra", [plan.name], null, { id: plan.name }].map(plan => ({ ...result, details: { ...result.details, plan } })),
      { ...result, details: { attributes: result.details } },
    ]) assert.ok(!readableResult(variant, ref).includes(label), JSON.stringify(variant));
  }
  for (const details of [{ plan: plan.name }, { plan: plan.name, slice: "1" }, { plan: plan.name, slice: 0 }, { plan: plan.name, slice: 1.5 }, { plan: plan.name, slice: 1, emitting: ["2"] }]) {
    assert.ok(!readableResult({ ok: false, code: "slice_unknown", details }, ref).includes(label));
  }
  for (const body of [null, "unreadable syntax", "Plan: \n=======\n"]) {
    if (body === null) rmSync(plan.path); else writeFileSync(plan.path, body);
    const rendered = readableResult({ ok: false, code: "slice_unknown", details: { plan: plan.name, slice: 99 } }, workspaceReferences(root));
    assert.ok(rendered.includes(`Description unavailable (${plan.name})`));
    assert.ok(rendered.includes(body === null ? "record unavailable" : body.startsWith("Plan:") ? "no usable description recorded" : "a plan document opens"));
    assert.ok(rendered.includes(plan.name));
  }
});

// verifies: B-1d2d9ff1, B-77407c06
test("actual plan array and spread-payload refusal producers describe their explicit subjects", t => {
  const root = fixture(t);
  const idea = ok(root, ["idea", "capture", "--title", "Plan Array Owner", "--need", "People understand linked plans"]);
  const plans = ["First Array Plan", "Second Array Plan"].map(title => ({ ...ok(root, ["idea", "to-plan", "--idea", idea.idea_id, "--name", title, "--concept", "Readers understand the plan"]), title }));
  const array = refusal(root, ["idea", "rename", "--idea", idea.idea_id, "--slug", "replacement-name"], "idea_peeled");
  assert.deepEqual(array.result.details.plan_ids, plans.map(p => p.plan));
  const positions = plans.map(p => {
    const label = `${p.title} (${p.plan})`;
    assert.ok(array.text.includes(label));
    return array.text.indexOf(label);
  });
  assert.ok(positions[0] < positions[1]);
  const malformed = { ...array.result, details: { ...array.result.details, plan_ids: [plans[0].plan, "fragment"] } };
  const ref = workspaceReferences(root);
  for (const variant of [malformed, { ...array.result, code: "unknown" }, { ...array.result, details: { ...array.result.details, extension: "unrecognized" } }]) {
    assert.ok(!readableResult(variant, ref).includes(`${plans[0].title} (${plans[0].plan})`));
  }
  const repeated = readableResult({ ...array.result, details: { ...array.result.details, plan_ids: [plans[0].plan, plans[0].plan] } }, ref);
  assert.equal(repeated.split(`${plans[0].title} (${plans[0].plan})`).length - 1, 2);
  const plan = draftedPlan(root, "Spread Payload Plan", []);
  const forecast = ok(root, ["behavior", "capture", "--statement", "A fixture forecast describes the first rule", "--applies-to", "src/forecast.mjs"]);
  const source = readFileSync(plan.path, "utf8");
  const authored = source.replace(/### Behavior delta\n[\s\S]*?(?=\n### |\n## |$)/, `### Behavior delta\n\n**Establish** — The forecast.\n\n- \`${forecast.behavior_id}\`\n`);
  assert.notEqual(authored, source, "the fixture authors an actual forecast rather than leaving a nonbinding stub");
  writeFileSync(plan.path, authored);
  const goal = ok(root, ["plan", "to-goal", "--plan", plan.name, "--outcome", "People understand plans", "--success", "Plan subjects are described", "--input-form", "none|Only disposable fixture input is used"]);
  ok(root, ["behavior", "capture", "--statement", "A fixture surprise keeps WORK-0001 literal", "--applies-to", "src/fixture.mjs", "--goal", goal.goal_id]);
  ok(root, ["evidence", "record", "--goal", goal.goal_id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Synthetic fixture observation"]);
  ok(root, ["evidence", "record", "--goal", goal.goal_id, "--subject", goal.goal_id, "--kind", "certification", "--verdict", "pass", "--producer", "Synthetic producer", "--certifier", "Synthetic reviewer", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--summary", "Synthetic fixture only"]);
  const closeArgs = ["goal", "close", "--goal", goal.goal_id, "--dry-run"];
  const closeProbe = call(root, closeArgs);
  assert.equal(closeProbe.status, 1, closeProbe.stdout);
  const divergence = refusal(root, closeArgs, "plan_divergence_unstated");
  assert.ok(divergence.text.includes(`${plan.title} (${plan.name})`), divergence.text);
  assert.equal(divergence.result.details.unforecast_established.length, 1);
  assert.ok(divergence.text.includes(`A fixture surprise keeps WORK-0001 literal (${divergence.result.details.unforecast_established[0]})`));
  const currentRef = workspaceReferences(root);
  for (const direction of ["unreadable", "unforecast_established", "unforecast_amended", "unforecast_retired", "forecast_unmet", "outcome_unreadable", "outcome_forecast_unmet"]) {
    const result = { ok: false, code: "plan_divergence_unstated", details: { goal_id: goal.goal_id, plan: plan.name, [direction]: direction === "outcome_forecast_unmet" ? ["O-aaaaaaaa", "O-aaaa"] : ["unreadable", "outcome_unreadable"].includes(direction) ? ["Literal WORK-0001", "Literal WORK-0001"] : ["B-aaaaaaaa", "B-aaaaaaaa"], noted_not_forecast: ["B-aaaaaaaa"] } };
    assert.ok(readableResult(result, currentRef).includes(`${plan.title} (${plan.name})`));
    for (const companion of [{ attempt_record: ".gdd/close-attempts/20261010T010000000Z-0123abcd.json" }, { attempt_record: "unwritten", attempt_record_reason: "Synthetic write failure" }]) {
      assert.ok(readableResult({ ...result, details: { ...result.details, ...companion } }, currentRef).includes(`${plan.title} (${plan.name})`));
    }
    for (const companion of [{ attempt_record: 7 }, { attempt_record: "unwritten" }, { attempt_record_reason: "Orphan reason" }, { attempt_record: ".gdd/close-attempts/20261010T010000000Z-0123abcd.json", attempt_record_reason: "Unexpected" }, { attempt_record: ".gdd/goals/other.json" }, { attempt_record: ".gdd/close-attempts/../plans/x.json" }]) {
      assert.ok(!readableResult({ ...result, details: { ...result.details, ...companion } }, currentRef).includes(`${plan.title} (${plan.name})`), JSON.stringify(companion));
    }
    for (const variant of [{ ...result, details: { ...result.details, extra: plan.name } }, { ...result, details: { ...result.details, [direction]: [] } }, { ...result, details: { ...result.details, [direction]: "malformed" } }]) assert.ok(!readableResult(variant, currentRef).includes(`${plan.title} (${plan.name})`));
  }
});

// verifies: B-1d2d9ff1, B-77407c06
test("actual plan and idea refusal companions describe emitted goals and retain every machine byte", t => {
  const root = fixture(t);
  const idea = ok(root, ["idea", "capture", "--title", "Understand emitted origin", "--need", "Readers follow emitted work"]);
  const plan = draftedPlan(root, "Understand emitted stream", ["- **First** — implement — slice 1", "- **Next** — implement — slice 2"]);
  writeFileSync(plan.path, readFileSync(plan.path, "utf8").replace(/^(> Status: .*)$/m, `$1\n> Idea: ${idea.idea_id}`));
  // Link through the controller; the plan's authored provenance alone is not a peel.
  const linked = ok(root, ["idea", "to-plan", "--idea", idea.idea_id, "--name", "Linked emitted stream", "--concept", "Readers follow work"]);
  const linkedPath = join(root, linked.plan);
  writeFileSync(linkedPath, readFileSync(plan.path, "utf8").replace("Plan: Understand Emitted Stream", "Plan: Linked Emitted Stream"));
  const emitted = ok(root, ["plan", "emit", "--plan", linked.plan, "--title", "Recognizable emitted goal", "--outcome", "Readers understand work", "--success", "Readable references", "--input-form", "none|Disposable fixture with no uncontrolled inputs"]);
  const expected = `Recognizable emitted goal (${emitted.goal_id})`;
  const emitting = refusal(root, ["plan", "to-goal", "--plan", linked.plan, "--dry-run"], "plan_emitting");
  assert.ok(emitting.text.includes(`item: ${expected}`), emitting.text);
  const peeled = refusal(root, ["idea", "rename", "--idea", idea.idea_id, "--slug", "changed-origin"], "idea_peeled");
  assert.ok(peeled.text.includes(`item: ${expected}`), peeled.text);
  assert.ok(peeled.text.includes(`idea id: Understand emitted origin (${idea.idea_id})`));
  ok(root, ["plan", "close", "--plan", linked.plan]);
  const closed = refusal(root, ["plan", "specify", "--plan", linked.plan], "plan_closed");
  assert.ok(closed.text.includes(`item: ${expected}`), closed.text);
  const ref = workspaceReferences(root);
  const missing = "GOAL-2026-10-unavailable-emitted";
  const repeated = readableResult({ ...emitting.result, details: { plan: linked.plan, goals: [emitted.goal_id, missing, emitted.goal_id] } }, ref);
  assert.equal(repeated.split(expected).length - 1, 2);
  assert.ok(repeated.includes(`Description unavailable (${missing}) — .gdd/goals/${missing}/goal.json: record unavailable`));
  const empty = readableResult({ ...emitting.result, details: { plan: linked.plan, goals: [] } }, ref);
  assert.ok(empty.includes("goals: 0"));
  for (const goals of [[emitted.goal_id, "fragment"], [emitted.goal_id + "/extra"], [null], [[emitted.goal_id]], [{ id: emitted.goal_id }], "not an array"]) {
    const out = readableResult({ ...emitting.result, details: { plan: linked.plan, goals } }, ref);
    assert.ok(!out.includes(expected));
    assert.ok(!out.includes(`Linked Emitted Stream (${linked.plan})`));
  }
  for (const details of [{ plan: linked.plan, goals: [emitted.goal_id], extension: emitted.goal_id }, { attributes: emitting.result.details }]) {
    assert.ok(!readableResult({ ...emitting.result, details }, ref).includes(expected));
  }
  const goalPath = join(root, `.gdd/goals/${emitted.goal_id}/goal.json`);
  for (const body of ["{broken", null]) {
    if (body === null) rmSync(goalPath); else writeFileSync(goalPath, body);
    const out = readableResult(emitting.result, workspaceReferences(root));
    assert.ok(out.includes(`Description unavailable (${emitted.goal_id})`));
    assert.ok(!out.includes(expected), "graph alone cannot invent the goal title");
  }
});

// verifies: B-1d2d9ff1
test("closed companion forms use canonical owners and keep matched statements and diagnostic islands literal", t => {
  const root = fixture(t), plan = draftedPlan(root, "Companion Source", ["- **First** — implement — slice 1"]);
  const goal = ok(root, ["goal", "start", "--title", "Collision title", "--outcome", "Fixture work", "--success", "Fixture check", "--legacy-source", "Disposable fixture", "--approved-by", "Test Approver"]);
  const other = ok(root, ["goal", "start", "--title", "Collision title", "--slug", "other-collision", "--outcome", "Other fixture work", "--success", "Other check", "--legacy-source", "Other disposable fixture", "--approved-by", "Test Approver"]);
  const idea = ok(root, ["idea", "capture", "--title", "Companion idea WORK-0001", "--need", "Readable sources", "--constraint", "WORK-0001 a", "--constraint", "WORK-0001 b"]);
  const behavior = ok(root, ["behavior", "capture", "--statement", "Companion rule WORK-0001", "--applies-to", "src/companion.mjs"]);
  const ref = workspaceReferences(root);
  const cases = [
    ["plan_converted", { goal_id: other.goal_id }], ["slice_emitted", { slice: 1, goal_id: other.goal_id }],
    ["plan_not_on_idea", { idea_id: idea.idea_id }], ["no_such_defect", { behavior_id: behavior.behavior_id }],
    ["both_roots_given", { behavior_id: behavior.behavior_id }],
    ["both_roots_given", { idea_id: idea.idea_id, behavior_ids: [behavior.behavior_id, behavior.behavior_id] }],
    ["grant_mismatch", { dropped: [{ behavior_id: behavior.behavior_id, callout: "preserves" }, { behavior_id: behavior.behavior_id, callout: "resolves", reason: "resolved" }] }],
    ["ambiguous_constraint", { idea_id: idea.idea_id, slice: 1, line: 8, fragment: "WORK-0001", matched: ["WORK-0001 a", "WORK-0001 b"] }],
  ];
  for (const [code, fields] of cases) {
    const result = { ok: false, code, message: `Literal ${other.goal_id} WORK-0001 ./gdd plan emit`, details: { plan: plan.name, ...fields } };
    const original = structuredClone(result);
    const text = readableResult(result, ref, goal.goal_id);
    assert.ok(text.includes(`message: ${literal(result.message)}`));
    assert.ok(text.includes(`Companion Source (${plan.name})`));
    if (fields.goal_id) assert.ok(text.includes(`goal id: Collision title (${other.goal_id})`));
    if (fields.idea_id) assert.ok(text.includes(`idea id: Companion idea WORK-0001 (${idea.idea_id})`));
    if (fields.behavior_id || fields.behavior_ids || fields.dropped) assert.ok(text.includes(`Companion rule WORK-0001 (${behavior.behavior_id})`));
    if (fields.matched) {
      assert.ok(text.includes("item: WORK-0001 a\n"));
      assert.ok(text.includes("item: WORK-0001 b\n"));
    }
    assert.ok(!text.includes(`Fixture check (SC-0001)`), "local IDs inside descriptions cannot resolve through the surrounding goal");
    assert.deepEqual(result, original);
    for (const details of [{ ...result.details, extension: fields }, { attributes: result.details }]) {
      assert.ok(!readableResult({ ...result, details }, ref).includes(`Companion Source (${plan.name})`));
    }
  }
  ok(root, ["plan", "specify", "--plan", plan.name, "--preserves", behavior.behavior_id]);
  ok(root, ["plan", "ready", "--plan", plan.name, "--outcome", "Readers follow promises", "--success", "Promised rules persist", "--approved-by", "Fixture human"]);
  ok(root, ["behavior", "remove", "--behavior", behavior.behavior_id, "--reason", "Disposable fixture intentionally retires a granted promise", "--approved-by", "Fixture human"]);
  const dropped = refusal(root, ["plan", "emit", "--plan", plan.name, "--input-form", "none|Disposable fixture without uncontrolled inputs"], "grant_mismatch");
  assert.ok(dropped.text.includes(`behavior id: Companion rule WORK-0001 (${behavior.behavior_id})`));
  assert.deepEqual(dropped.result.details.dropped, [{ behavior_id: behavior.behavior_id, callout: "preserves" }]);
  for (const row of [{ behavior_id: behavior.behavior_id }, { behavior_id: "fragment", callout: "preserves" }, { behavior_id: behavior.behavior_id, callout: "unknown" }, { behavior_id: behavior.behavior_id, callout: "resolves", reason: "unknown" }, { behavior_id: behavior.behavior_id, callout: "preserves", extension: "unknown" }]) {
    assert.ok(!readableResult({ ...dropped.result, details: { plan: plan.name, dropped: [row] } }, workspaceReferences(root)).includes(`Companion Source (${plan.name})`));
  }
  const source = join(root, `.gdd/ideas/${idea.idea_id}/idea.json`);
  for (const body of ["{broken", null]) {
    if (body === null) rmSync(source); else writeFileSync(source, body);
    const rendered = readableResult({ ok: false, code: "plan_not_on_idea", details: { plan: plan.name, idea_id: idea.idea_id } }, workspaceReferences(root));
    assert.ok(rendered.includes(`Description unavailable (${idea.idea_id})`));
    assert.ok(rendered.includes(`.gdd/ideas/${idea.idea_id}/idea.json`));
  }
  rmSync(join(root, `.gdd/ideas/${idea.idea_id}`), { recursive: true });
  const absent = readableResult({ ok: false, code: "plan_not_on_idea", details: { plan: plan.name, idea_id: idea.idea_id } }, workspaceReferences(root));
  assert.ok(absent.includes(`Description unavailable (${idea.idea_id}) — local idea storage (.gdd/storage.json or shared Git config/refs): record unavailable`));
});

// verifies: B-1d2d9ff1
test("divergence companion arrays distinguish catalog identities fragments and literal reasons", t => {
  const root = fixture(t), plan = draftedPlan(root, "Divergence companion source", []);
  const goal = "GOAL-2026-10-missing-owner", b = "B-aaaaaaaa";
  // Disposable canonical-shaped catalog records exercise a colliding fragment lookup.
  mkdirSync(join(root, ".gdd/outcomes"), { recursive: true });
  for (const id of ["O-aaaabbbb", "O-aaaacccc"]) writeFileSync(join(root, `.gdd/outcomes/${id}.json`), JSON.stringify({ id, statement: "Collision outcome" }));
  const ref = workspaceReferences(root);
  for (const field of ["unforecast_established", "unforecast_amended", "unforecast_retired", "forecast_unmet"]) {
    const result = { ok: false, code: "plan_divergence_unstated", details: { plan: plan.name, goal_id: goal, [field]: [b, b], noted_not_forecast: [b] } };
    const out = readableResult(result, ref);
    assert.equal(out.split(`Description unavailable (${b})`).length - 1, 3);
    for (const value of [["WORK-0001"], [b, "fragment"], [{ id: b }], [], null]) {
      assert.ok(!readableResult({ ...result, details: { ...result.details, [field]: value } }, ref).includes(`Divergence Companion Source (${plan.name})`));
    }
  }
  const details = { plan: plan.name, goal_id: goal, outcome_forecast_unmet: ["O-aaaabbbb", "O-aaaab", "O-aaaa", "O-dddd"], unreadable: ["B-aaaaaaaa WORK-0001"], outcome_unreadable: ["O-aaaabbbb ./gdd plan emit"] };
  const out = readableResult({ ok: false, code: "plan_divergence_unstated", details }, ref);
  assert.ok(out.includes("Collision outcome (O-aaaabbbb)"));
  assert.ok(out.includes("Collision outcome (O-aaaab)"));
  assert.ok(out.includes("Description unavailable (O-aaaa) — .gdd/outcomes: fragment matches multiple outcome records"));
  assert.ok(out.includes("Description unavailable (O-dddd) — .gdd/outcomes (outcome fragment): record unavailable"));
  assert.ok(out.includes("item: B-aaaaaaaa WORK-0001\n"));
  assert.ok(out.includes("item: O-aaaabbbb ./gdd plan emit"));
  const malformed = { ...details, outcome_forecast_unmet: ["O-aaaabbbb", "O-aaaabbbb/extra"] };
  assert.ok(!readableResult({ ok: false, code: "plan_divergence_unstated", details: malformed }, ref).includes("Collision outcome ("));
});
