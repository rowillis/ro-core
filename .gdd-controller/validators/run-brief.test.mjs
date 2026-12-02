// Process designer: Rodney Willis
import "./fixture-temp.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { excerpt } from "../lib/audit.mjs";
import { roleInstructions, runBrief, runRole } from "../lib/run.mjs";

// verifies: B-9eb0f797, B-7dde0833
test("long selected tasks retain every role obligation and exact command below the brief byte limit", () => {
  const processRoot = fileURLToPath(new URL("../", import.meta.url));
  const goal = {
    id: "GOAL-2026-10-targeted-test-runs-targeted-runs-and-the",
    title: "Targeted Test Runs: targeted runs and the close gate",
    outcome: "A goal's test run executes only the new tests and the tests that verify behaviors its changed code governs.",
  };
  const node = { id: "WORK-0113", type: "work_item", title: "Preserve every obligation. ".repeat(85), status: "verified", attributes: { kind: "defect", capability: "implement", paths: ["source.mjs", "tests.mjs"] } };
  const criteria = [{ id: "SC-0002", title: "界😀".repeat(100) }];
  for (const role of ["tasker", "coder", "planner", "advisor", "certifier"]) {
    const instructions = roleInstructions(processRoot, role);
    const brief = runBrief({ goal, node, role, instructions, criteria, round: 3 });
    assert.ok(Buffer.byteLength(brief) < 6144);
    for (const text of [goal.id, goal.title, goal.outcome, node.id, node.title, instructions.trimEnd(), "round 3", "source.mjs, tests.mjs", "satisfies SC-0002:", `./gdd status --goal ${goal.id} --full before acting`, `Records: .gdd/goals/${goal.id}/: graph.json, events.jsonl.`, `./gdd next --goal ${goal.id}; ./gdd help.`, `./gdd decide request --goal ${goal.id}`]) assert.ok(brief.includes(text), `${role}: missing ${text}`);
    assert.ok(brief.includes(`./gdd evidence record --goal ${goal.id} --subject ${node.id} --kind test --verdict`));
    if (role === "advisor" || role === "certifier") {
      assert.ok(brief.includes(`Check the claim ${node.id}`));
      assert.ok(brief.includes(`./gdd finding add --goal ${goal.id}`));
    } else {
      assert.ok(brief.includes(`1. ./gdd work start --goal ${goal.id} --node ${node.id}`));
      assert.ok(brief.includes(`3. ./gdd work done --goal ${goal.id} --node ${node.id} --changed <path>`));
      assert.ok(brief.includes("--reused <path>:<declaration>"));
    }
    for (const input of [{ node: { ...node, title: "界😀".repeat(1500) }, instructions }, { node, instructions: "required instructions ".repeat(1000) }]) {
      const expanded = runBrief({ goal, role, criteria, ...input });
      assert.ok(Buffer.byteLength(expanded) >= 6144 && Buffer.byteLength(expanded) < 65536, `${role}: ${Buffer.byteLength(expanded)}`);
      assert.ok(expanded.includes(`\n${input.node.title}\n`) && expanded.includes(input.instructions.trimEnd()), `${role}: required text lost`);
    }
  }
});

const PROCESS_ROOT = fileURLToPath(new URL("../", import.meta.url));
const ROLES = ["tasker", "coder", "planner", "advisor", "certifier"];
const GOAL = { id: "GOAL-2026-10-long-task-review-without-losing-context", title: "Long Task Review Without Losing Context", outcome: "Configured reviewers receive complete selected tasks even when the task exceeds the previous brief limit." };
// The observed blocked finding was about 3,008 bytes; this one is longer and multi-byte.
const FINDING_TITLE = `External file protection: ${"a save that overwrites a file changed outside the editor must stop, show both versions — “mine” and “theirs” — and keep every byte, ünïcödé 界😀 included. ".repeat(20)}`;

// The brief each criterion would yield at another excerpt length: the same
// text with every `satisfies` line's excerpt swapped.
function atExcerpt(brief, criteria, from, to) {
  let out = brief;
  for (const item of criteria) {
    const line = `- satisfies ${item.id}: ${excerpt(item.title, from)}\n`;
    assert.ok(out.includes(line), `${item.id} is not at excerpt length ${from}`);
    out = out.replace(line, `- satisfies ${item.id}: ${excerpt(item.title, to)}\n`);
  }
  return out;
}

function assertComplete(brief, { role, node, instructions, criteria, contextLines = [] }) {
  for (const text of [GOAL.id, GOAL.title, GOAL.outcome, `## Your task: ${node.id}`, `\n${node.title}\n`, instructions.trimEnd(), ...contextLines,
    `./gdd evidence record --goal ${GOAL.id} --subject ${node.id}`, `./gdd decide request --goal ${GOAL.id}`, `./gdd status --goal ${GOAL.id} --full before acting.`,
    `Records: .gdd/goals/${GOAL.id}/: graph.json, events.jsonl.`, `./gdd next --goal ${GOAL.id}; ./gdd help.`]) assert.ok(brief.includes(text), `${role}: missing ${text.slice(0, 80)}`);
  for (const item of criteria) assert.ok(brief.includes(`- satisfies ${item.id}: `), `${role}: missing ${item.id}`);
}

// verifies: B-9eb0f797, B-7dde0833
test("a long selected finding whose minimum brief exceeds 6 KiB reaches the reviewer whole, below 64 KiB", () => {
  const instructions = roleInstructions(PROCESS_ROOT, "advisor");
  assert.ok(Buffer.byteLength(FINDING_TITLE) >= 3008 && Buffer.byteLength(instructions) >= 2154);
  const node = { id: "FIND-0007", type: "finding", title: FINDING_TITLE, status: "open" };
  const criteria = [1, 2, 3, 4].map((n) => ({ id: `SC-000${n}`, title: `Criterion ${n}: ${"keep the full record — ünïcödé. ".repeat(12)}` }));
  const contextLines = ["## Gates at HEAD", "", "- whole suite: fail — 1 failing test", "", "## Producer claims", "", "- EVD-0003 pass: targeted tests ran", ""];
  const brief = runBrief({ goal: GOAL, node, role: "advisor", instructions, criteria, contextLines });
  assert.ok(Buffer.byteLength(atExcerpt(brief, criteria, 300, 1)) >= 6144, "the fixture must exceed the 6 KiB preferred target at maximum compaction");
  assert.ok(Buffer.byteLength(brief) < 65536);
  assertComplete(brief, { role: "advisor", node, instructions, criteria, contextLines });
  assert.ok(brief.includes(`1. Check the claim ${node.id} at HEAD.`) && brief.includes(`./gdd finding add --goal ${GOAL.id}`));
  // Room to spare: every criterion keeps its full 300-character excerpt.
  for (const item of criteria) assert.ok(brief.includes(`- satisfies ${item.id}: ${excerpt(item.title, 300)}\n`));
});

// verifies: B-9eb0f797, B-7dde0833
test("above the 6 KiB target the brief takes the longest criterion excerpt that fits below 64 KiB, keeping every criterion ID", () => {
  const node = { id: "WORK-0001", type: "work_item", title: FINDING_TITLE, status: "ready", attributes: { kind: "defect", capability: "implement" } };
  const criteria = Array.from({ length: 120 }, (_, i) => ({ id: `SC-${String(i + 1).padStart(4, "0")}`, title: "界😀é".repeat(200) }));
  for (const role of ROLES) {
    const instructions = roleInstructions(PROCESS_ROOT, role);
    const brief = runBrief({ goal: GOAL, node, role, instructions, criteria });
    assertComplete(brief, { role, node, instructions, criteria });
    const line = brief.split("\n").find((text) => text.startsWith("- satisfies SC-0001: ")).slice("- satisfies SC-0001: ".length);
    let limit = 0;
    for (let n = 1; n <= 300; n += 1) if (excerpt(criteria[0].title, n) === line) limit = n;
    assert.ok(limit > 1 && limit < 300, `${role}: excerpt length ${limit}`);
    assert.ok(Buffer.byteLength(brief) < 65536 && Buffer.byteLength(brief) >= 6144, `${role}: ${Buffer.byteLength(brief)}`);
    assert.ok(Buffer.byteLength(atExcerpt(brief, criteria, limit, limit + 1)) >= 65536, `${role}: excerpt ${limit + 1} would also fit`);
  }
});

// verifies: B-9eb0f797, B-7dde0833
test("a brief of 65,535 UTF-8 bytes after maximum compaction dispatches whole and one of 65,536 refuses with the limit and its size", () => {
  const criteria = [{ id: "SC-0001", title: "Long criterion. ".repeat(40) }, { id: "SC-0002", title: "界😀é".repeat(150) }];
  for (const role of ROLES) {
    const instructions = roleInstructions(PROCESS_ROOT, role);
    const node = { id: "WORK-0002", type: "work_item", title: "x", status: "ready", attributes: { kind: "defect", capability: "implement" } };
    // Padding derives from the rendered minimum brief: its one-character task title is replaced.
    const minimum = atExcerpt(runBrief({ goal: GOAL, node, role, instructions, criteria }), criteria, 300, 1);
    const spare = 65535 - Buffer.byteLength(minimum) + 1;
    const multibyte = "界😀".repeat(Math.floor((spare - 64) / 7));
    const title = `${multibyte}${"a".repeat(spare - Buffer.byteLength(multibyte))}`;
    assert.equal(Buffer.byteLength(title), spare);
    assert.ok(title.length < spare, "the title has fewer characters than bytes");
    const admitted = runBrief({ goal: GOAL, node: { ...node, title }, role, instructions, criteria });
    assert.equal(Buffer.byteLength(admitted), 65535, role);
    assertComplete(admitted, { role, node: { ...node, title }, instructions, criteria });
    for (const over of [`${title.slice(0, -1)}é`, `${title.slice(0, -3)}😀`, `${title}b`]) {
      assert.equal(Buffer.byteLength(over), spare + 1, role);
      assert.throws(() => runBrief({ goal: GOAL, node: { ...node, title: over }, role, instructions, criteria }), (error) => {
        assert.equal(error.code, "run_brief_too_long");
        assert.equal(error.details.limit_bytes, 65536);
        assert.equal(error.details.minimum_bytes, 65536);
        assert.equal(error.details.node_id, node.id);
        return true;
      });
    }
  }
});

// verifies: B-9eb0f797, B-7dde0833
test("a brief that fits the 6 KiB target is unchanged: its criteria use the longest excerpt below 6 KiB, not 64 KiB", () => {
  const instructions = roleInstructions(PROCESS_ROOT, "coder");
  const node = { id: "WORK-0003", type: "work_item", title: "Keep small briefs short.", status: "ready", attributes: { kind: "defect", capability: "implement" } };
  const criteria = Array.from({ length: 25 }, (_, i) => ({ id: `SC-${String(i + 1).padStart(4, "0")}`, title: "界😀é ".repeat(100) }));
  const brief = runBrief({ goal: GOAL, node, role: "coder", instructions, criteria });
  assert.ok(Buffer.byteLength(brief) < 6144);
  assert.ok(!brief.includes(excerpt(criteria[0].title, 300)), "a small brief must not grow toward 64 KiB");
  assert.throws(() => runRole("nobody"), (error) => error.code === "unknown_role");
});

// verifies: B-9eb0f797, B-7dde0833, B-2ed4df47
test("decision briefs give planner proposal commands (or human answer notice on round_cap), advisor review/finding commands, and keep decide request in the navigation block", () => {
  const decision = { id: "DEC-0004", type: "decision", title: "Choose how to handle stale cache.", status: "pending", attributes: { routing: "assessment" } };
  const plannerInstr = roleInstructions(PROCESS_ROOT, "planner");
  const plannerBrief = runBrief({ goal: GOAL, node: decision, role: "planner", instructions: plannerInstr, criteria: [] });
  assert.ok(Buffer.byteLength(plannerBrief) < 6144);
  assert.match(plannerBrief, /1\. Read pending decision options and graph context via \.\/gdd status --goal .* --full --json and inspect \.gdd-controller\/schemas\/decision-proposal\.schema\.json\./);
  assert.match(plannerBrief, /2\. Submit an outcome-preserving proposal via \.\/gdd decide propose --goal .* --node DEC-0004 --proposal '<JSON>' \(also supporting --proposal-file FILE\|- or --proposal-base64 BASE64\), or withdraw a stale proposal with --withdraw <PROP-id>\./);
  assert.match(plannerBrief, /3\. Coordinator then runs \.\/gdd proposal assess --goal .* --proposal <PROP-id> .* and \.\/gdd decide resolve\./);
  assert.ok(plannerBrief.indexOf("Records: .gdd/goals/") < plannerBrief.indexOf(`Human-only question: ./gdd decide request --goal ${GOAL.id}`));

  const roundCap = { id: "DEC-0005", type: "decision", title: "Round cap reached.", status: "pending", attributes: { round_cap: { round: 3 } } };
  const capBrief = runBrief({ goal: GOAL, node: roundCap, role: "planner", instructions: plannerInstr, criteria: [] });
  assert.ok(Buffer.byteLength(capBrief) < 6144);
  assert.match(capBrief, /\.\/gdd decide answer --goal .* --node DEC-0005 --choice "<exact option>" \[--rounds <N>\] --approved-by "<person>"/);
  assert.match(capBrief, /must not invoke decide answer from inside/i);
  assert.doesNotMatch(capBrief.slice(capBrief.indexOf("## Your task:")), /decide propose/);

  const advisorInstr = roleInstructions(PROCESS_ROOT, "advisor");
  const advisorBrief = runBrief({ goal: GOAL, node: decision, role: "advisor", instructions: advisorInstr, criteria: [] });
  assert.ok(Buffer.byteLength(advisorBrief) < 6144);
  assert.match(advisorBrief, /\.\/gdd status --goal .* --full/);
  assert.match(advisorBrief, /\.\/gdd evidence record --goal .* --subject DEC-0004 --kind independent_review --verdict pass\|fail/);
  assert.match(advisorBrief, /\.\/gdd finding add --goal /);
  assert.match(advisorBrief, /coordinator-level \.\/gdd proposal assess --goal .* --proposal <PROP-id>/);
  assert.doesNotMatch(advisorBrief, /--kind test/);

  // Non-planner/non-advisor fallback retains existing check prompt
  const coderFallback = runBrief({ goal: GOAL, node: decision, role: "coder", instructions: roleInstructions(PROCESS_ROOT, "coder"), criteria: [] });
  assert.match(coderFallback, /Check the claim DEC-0004 at HEAD\./);
  assert.match(coderFallback, /--kind test --verdict pass\|fail/);
});
