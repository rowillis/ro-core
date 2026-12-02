// Process designer: Rodney Willis
// A plan's `### Work` subsection lists the bounded pieces of work a stream
// needs, one row per line in a house form. `plan to-goal` and `plan emit`
// mint each in-scope row as a work item on the goal they create and stamp
// the row with the minted id, so the loop starts at the first `work start`
// rather than at `decompose_work`; a stub list mints nothing and conversion
// behaves as it did before the subsection existed; a list the controller
// cannot read refuses before any goal is created.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WORK_HEADING, WORK_STUB, parseWorkList, stampWorkRow, workListState } from "../lib/plans.mjs";
import { fileURLToPath } from "node:url";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|plan work fixtures emit goals only to read their minted work"];


const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function gdd(root, args, { now = "2026-09-17T12:00:00Z" } = {}) {
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", "--now", now, ...args], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

function workspace(t) {
  const root = fixtureDir("gdd-plan-work-");
  t.after(() => spawnSync("rm", ["-rf", root]));
  gdd(root, ["init"]);
  return root;
}

/** A plan with every section drafted, its delta stub left as it is, and the given work rows (null keeps the stub). */
function plan(root, name, rows) {
  const created = gdd(root, ["plan", "new", "--name", name, "--concept", "A stream worth converting."]);
  assert.equal(created.ok, true, JSON.stringify(created));
  const path = join(root, created.plan);
  let text = readFileSync(path, "utf8");
  text = text.replace(/## Workflows\n\n_Not drafted yet[^\n]*\n/, "## Workflows\n\nDrafted for the fixture.\n");
  text = text.replace(/_Not drafted yet — formulas[^\n]*\n/, "The specifications, in full.\n");
  if (rows !== null) {
    const at = text.indexOf(WORK_STUB);
    assert.notEqual(at, -1, `no work stub in:\n${text}`);
    text = text.slice(0, at) + `### ${WORK_HEADING}\n\n${rows.join("\n")}\n` + text.slice(at + WORK_STUB.length + 1);
  }
  writeFileSync(path, text);
  return { plan: created.plan, path };
}

function workItems(root, goalId) {
  const graph = JSON.parse(readFileSync(join(root, ".gdd", "goals", goalId, "graph.json"), "utf8"));
  return graph.nodes.filter((node) => node.type === "work_item");
}

const CRITERIA = ["--outcome", "The fixture outcome.", "--success", "The fixture criterion is met."];

/** The 1-based line a row stands on in the document as written. */
const rowLine = (text, needle) => text.split("\n").findIndex((line) => line.includes(needle)) + 1;

// verifies: B-80aec9c3
test("parseWorkList reads every row form and reports every problem form by line", () => {
  const body = [
    "The specs.", "", `### ${WORK_HEADING}`, "",
    "- **Build the parser** — implement — `lib/plans.mjs`, `validators/x.test.mjs`",
    "- **Certify the batch** -- verify -- slice 2",
    "- **Report it** — document — GOAL-2026-09-x/WORK-0007",
    "- **Plain row** — design",
    "- **Paths then slice** — implement — `src/a.ts`, `src/b.ts` — slice 3",
    "- **Path then stamp** — verify — `src/c.ts` — GOAL-2026-09-x/WORK-0009",
    "", "```", "- **Quoted example** — bogus", "```", "",
    "### Behavior delta", "", "**Keep** — _None yet._",
  ].join("\n");
  const list = parseWorkList(body);
  assert.equal(list.state, "authored");
  assert.deepEqual(list.items.map((item) => [item.title, item.capability, item.paths, item.slice, item.work_id, item.line]), [
    ["Build the parser", "implement", ["lib/plans.mjs", "validators/x.test.mjs"], null, null, 5],
    ["Certify the batch", "verify", [], 2, null, 6],
    ["Report it", "document", [], null, "WORK-0007", 7],
    ["Plain row", "design", [], null, null, 8],
    ["Paths then slice", "implement", ["src/a.ts", "src/b.ts"], 3, null, 9],
    ["Path then stamp", "verify", ["src/c.ts"], null, "WORK-0009", 10],
  ]);
  assert.equal(list.items[5].goal_id, "GOAL-2026-09-x");
  assert.deepEqual(list.problems, []);

  const problems = parseWorkList([`### ${WORK_HEADING}`, "",
    "- **No capability**",
    "- **Wrong word** — bogus",
    "- **Bad path** — implement — a/../b",
    "- **Slice zero** — verify — slice 0",
    "- **Slice minus** — verify — slice -1",
    "- **Slice word** — verify — slice two",
    "- ** ** — implement",
    "- **Two slices** — verify — slice 1 — slice 2",
    "- **Slice and stamp** — verify — slice 1 — GOAL-2026-09-x/WORK-0001",
    "- **Bare stamp** — verify — WORK-0001",
    "- **Two path segments** — verify — `a.ts` — `b.ts`",
    "- **Path after slice** — verify — slice 1 — `a.ts`",
    "- **Empty path entry** — verify — ,",
    "- **Empty path among paths** — verify — `a.ts`, , `b.ts`",
  ].join("\n"));
  assert.equal(problems.state, "unreadable");
  assert.deepEqual(problems.problems.map((problem) => [problem.line, problem.text]), [
    [3, "- **No capability**"], [4, "- **Wrong word** — bogus"], [5, "a/../b"], [6, "slice 0"], [7, "slice -1"], [8, "slice two"], [9, "- ** ** — implement"],
    [10, "slice 2"], [11, "GOAL-2026-09-x/WORK-0001"], [12, "WORK-0001"], [13, "`b.ts`"], [14, "`a.ts`"], [15, ","], [15, ","], [16, "`a.ts`, , `b.ts`"],
  ]);
  // A malformed row beside the placeholder is reported, not hidden by the stub exemption.
  const beside = parseWorkList(`${WORK_STUB}\n- **Half a row**\n`);
  assert.equal(beside.state, "unreadable");
  assert.equal(beside.problems.length, 1);
  for (const problem of problems.problems) assert.ok(problem.expected.length > 10, JSON.stringify(problem));

  const twice = parseWorkList(`### ${WORK_HEADING}\n\n- **A** — implement\n\n### ${WORK_HEADING}\n\n- **B** — verify\n`);
  assert.equal(twice.state, "unreadable");
  assert.equal(twice.problems[0].line, 5);
  // A second Specifications section holding a second list is two lists too.
  const twoSections = parseWorkList(`## Specifications\n\n### ${WORK_HEADING}\n\n- **First** — implement\n\n## Specifications\n\n### ${WORK_HEADING}\n\n- **Second** — verify\n`);
  assert.equal(twoSections.state, "unreadable");
  assert.equal(twoSections.problems[0].line, 9);

  assert.equal(workListState("The specs with no subsection at all."), "stub");
  assert.equal(workListState(WORK_STUB), "stub");
  assert.equal(workListState(`### ${WORK_HEADING}\n\n- **A** — implement\n`), "authored");
});

// verifies: B-09c5907e
test("stampWorkRow writes the minted id onto the row, replacing a slice segment or appending", () => {
  const text = `### ${WORK_HEADING}\n- **Certify** — verify — slice 2\n- **Build** — implement — \`src/x.ts\`\nb`;
  const once = stampWorkRow(text, 2, "GOAL-2026-09-a/WORK-0003");
  assert.equal(once.split("\n")[1], "- **Certify** — verify — GOAL-2026-09-a/WORK-0003");
  const twice = stampWorkRow(once, 3, "GOAL-2026-09-a/WORK-0004");
  assert.equal(twice.split("\n")[2], "- **Build** — implement — `src/x.ts` — GOAL-2026-09-a/WORK-0004");
  assert.equal(twice.split("\n").length, 4, "stamping keeps the line count");
  // A line the reader does not read as a Work row is refused, not stamped blind.
  assert.throws(() => stampWorkRow(text, 4, "GOAL-2026-09-a/WORK-0005"), (error) => error.code === "work_unreadable");
});

// verifies: B-80aec9c3, B-303286ea, B-4d82bf85
test("plan new renders the Work subsection above the behavior delta, and plan specify reports its state without refusing", (t) => {
  const root = workspace(t);
  const stub = plan(root, "stubbed", null);
  const text = readFileSync(stub.path, "utf8");
  assert.ok(text.indexOf(`### ${WORK_HEADING}`) < text.indexOf("### Behavior delta"));
  const specified = gdd(root, ["plan", "specify", "--plan", stub.plan]);
  assert.equal(specified.ok, true, JSON.stringify(specified));
  assert.deepEqual(specified.work, { state: "stub", count: 0, minted: 0, problems: [] });
  // Running it again with nothing to rebind still reports, with no change applied.
  const again = gdd(root, ["plan", "specify", "--plan", stub.plan]);
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.deepEqual(again.changes, []);
  assert.equal(again.applied, false);
  assert.deepEqual(again.work, specified.work);

  const authored = plan(root, "authored", ["- **Build it** — implement — `src/a.ts`", "- **Check it** — verify"]);
  const report = gdd(root, ["plan", "specify", "--plan", authored.plan]);
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.deepEqual(report.work, { state: "authored", count: 2, minted: 0, problems: [] });

  const broken = plan(root, "broken", ["- **Build it** — nonsense"]);
  const said = gdd(root, ["plan", "specify", "--plan", broken.plan]);
  assert.equal(said.ok, true, "an unreadable list is reported, never refused, by plan specify");
  assert.equal(said.work.state, "unreadable");
  assert.equal(said.work.problems.length, 1);

  // The problem's line is the line in the document plan specify wrote back, callouts included.
  const kept = gdd(root, ["behavior", "capture", "--statement", "A rule to keep.", "--applies-to", "src/k.ts"]);
  const shifted = plan(root, "shifted", ["- **Half a row**"]);
  const bound = gdd(root, ["plan", "specify", "--plan", shifted.plan, "--preserves", kept.behavior_id]);
  assert.equal(bound.work.problems[0].line, rowLine(readFileSync(shifted.path, "utf8"), "Half a row"));

  const listed = gdd(root, ["plans"]);
  const rows = Object.fromEntries(listed.plans.map((row) => [row.plan, row.work]));
  assert.equal(rows[stub.plan].state, "stub");
  assert.equal(rows[authored.plan].count, 2);
  assert.equal(rows[broken.plan].state, "unreadable");
});

// verifies: B-09c5907e, B-f03835e5
test("plan to-goal mints one work item per row in document order, stamps the rows, and gdd next starts the first item", (t) => {
  const root = workspace(t);
  const fixture = plan(root, "three rows", [
    "- **Build the parser** — implement — `lib/plans.mjs`, `validators/plan-work.test.mjs`",
    "- **Wire the commands** — implement — `gdd.mjs`",
    "- **Certify it** — verify",
  ]);
  gdd(root, ["plan", "specify", "--plan", fixture.plan]);
  const before = readFileSync(fixture.path, "utf8");
  const lines = ["Build the parser", "Wire the commands", "Certify it"].map((needle) => rowLine(before, needle));
  const converted = gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", fixture.plan, ...CRITERIA]);
  assert.equal(converted.ok, true, JSON.stringify(converted));
  assert.deepEqual(converted.created.work.map((item) => [item.work_id, item.title, item.capability, item.paths]), [
    ["WORK-0001", "Build the parser", "implement", ["lib/plans.mjs", "validators/plan-work.test.mjs"]],
    ["WORK-0002", "Wire the commands", "implement", ["gdd.mjs"]],
    ["WORK-0003", "Certify it", "verify", []],
  ]);
  const items = workItems(root, converted.goal_id);
  assert.deepEqual(items.map((node) => node.attributes.provenance), ["plan", "plan", "plan"], "a minted item says where it came from");
  assert.deepEqual(items.map((node) => [node.id, node.title, node.status, node.attributes.capability, node.attributes.paths || [], node.attributes.plan_row]), [
    ["WORK-0001", "Build the parser", "ready", "implement", ["lib/plans.mjs", "validators/plan-work.test.mjs"], lines[0]],
    ["WORK-0002", "Wire the commands", "ready", "implement", ["gdd.mjs"], lines[1]],
    ["WORK-0003", "Certify it", "ready", "verify", [], lines[2]],
  ]);
  const text = readFileSync(fixture.path, "utf8");
  assert.match(text, new RegExp(`- \\*\\*Build the parser\\*\\* — implement — \`lib/plans\\.mjs\`, \`validators/plan-work\\.test\\.mjs\` — ${converted.goal_id}/WORK-0001\n`));
  assert.match(text, new RegExp(`- \\*\\*Certify it\\*\\* — verify — ${converted.goal_id}/WORK-0003\n`));
  const next = gdd(root, ["next", "--goal", converted.goal_id]);
  assert.equal(next.action, "execute_work", JSON.stringify(next));
  assert.notEqual(next.action, "decompose_work");
  // The plan's own report now counts the minted rows.
  const listed = gdd(root, ["plans", "--history"]);
  assert.deepEqual(listed.plans.find((row) => row.plan === fixture.plan).work, { state: "authored", count: 3, minted: 3, problems: [] });
});

function planWorkCase1(route, t) {
    const root = workspace(t);
    const fixture = plan(root, `explicit ${route}`, [
      "- **First row** — implement — `src/first.mjs` — slice 2",
      "- **Shared row** — verify",
      "- **Other slice** — implement — slice 1",
    ]);
    gdd(root, ["plan", "specify", "--plan", fixture.plan]);
    const before = readFileSync(fixture.path, "utf8");
    const operationId = `explicit-plan-${route}`;
    const args = ["plan", route, ...FIXTURE_NONE, "--plan", fixture.plan, ...CRITERIA,
      "--operation-id", operationId, ...(route === "emit" ? ["--slice", "2"] : [])];
    const result = gdd(root, args);
    assert.equal(result.ok, true, JSON.stringify(result));
    const titles = route === "emit" ? ["First row", "Shared row"] : ["First row", "Shared row", "Other slice"];
    const items = workItems(root, result.goal_id);
    assert.equal(items.length, titles.length, "every in-scope row becomes one work item");
    assert.deepEqual(items.map((node) => node.title), titles);
    assert.deepEqual(result.created.work.map((item) => item.work_id), items.map((node) => node.id));
    const stamped = readFileSync(fixture.path, "utf8");
    const rows = parseWorkList(stamped).items;
    for (const [index, node] of items.entries()) {
      const line = rowLine(before, titles[index]);
      const paths = index === 0 ? ["src/first.mjs"] : [];
      assert.deepEqual([
        node.attributes.kind, node.attributes.provenance, node.attributes.priority,
        node.attributes.retry_limit, node.attributes.capability, node.attributes.paths || [], node.attributes.plan_row,
      ], ["engineering", "plan", 50, 3, index === 1 ? "verify" : "implement", paths, line]);
      assert.equal(rows[index].work_id, node.id);
      assert.equal(rows[index].goal_id, result.goal_id);
    }
    if (route === "emit") assert.equal(rows[2].slice, 1, "unselected row stays unstamped");
    const goalDir = join(root, ".gdd", "goals", result.goal_id);
    const events = readFileSync(join(goalDir, "events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
    const added = events.filter((event) => event.type === "work.added");
    assert.deepEqual(added.map((event) => event.payload.node_id), items.map((node) => node.id));
    assert.deepEqual(added.map((event) => event.operation_id), titles.map((title) => `${operationId}:work-row:${rowLine(before, title)}`));
    assert.equal(new Set(events.map((event) => event.operation_id)).size, events.length);

    // A retry of either wrapper must leave its finished plan and goal untouched.
    // Conversion and an explicitly selected emitted slice refuse before creating another goal.
    const saved = ["goal.json", "graph.json", "events.jsonl", "goal.md"].map((file) => readFileSync(join(goalDir, file), "utf8"));
    const again = gdd(root, args);
    assert.equal(again.ok, false);
    assert.equal(again.code, route === "emit" ? "slice_emitted" : "plan_converted");
    assert.equal(readFileSync(fixture.path, "utf8"), stamped);
    assert.deepEqual(["goal.json", "graph.json", "events.jsonl", "goal.md"].map((file) => readFileSync(join(goalDir, file), "utf8")), saved);

    // Row identities replay even after a later row event, rather than collapsing
    // sibling rows or depending on whichever event currently ends the stream.
    for (const event of added) {
      const replay = gdd(root, ["work", "add", "--goal", result.goal_id, "--title", event.payload.title,
        "--capability", "implement", "--operation-id", event.operation_id]);
      assert.equal(replay.ok, true, JSON.stringify(replay));
      assert.equal(replay.replayed, true);
      assert.equal(replay.applied, false);
    }
    assert.deepEqual(["goal.json", "graph.json", "events.jsonl", "goal.md"].map((file) => readFileSync(join(goalDir, file), "utf8")), saved);
  }

// verifies: B-09c5907e, B-af322682, B-53633a7d
test("plan to-goal gives explicit-operation work rows distinct stable identities and replay writes nothing", (t) => planWorkCase1("to-goal", t));

// verifies: B-09c5907e, B-af322682, B-53633a7d
test("plan emit gives explicit-operation work rows distinct stable identities and replay writes nothing", (t) => planWorkCase1("emit", t));

// verifies: B-f03835e5
test("a stub list, and a plan without the subsection, convert as before: no work and decompose_work next", (t) => {
  const root = workspace(t);
  const stub = plan(root, "stubbed", null);
  gdd(root, ["plan", "specify", "--plan", stub.plan]);
  const converted = gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", stub.plan, ...CRITERIA]);
  assert.equal(converted.ok, true, JSON.stringify(converted));
  assert.deepEqual(converted.created.work, []);
  assert.deepEqual(workItems(root, converted.goal_id), []);
  assert.equal(gdd(root, ["next", "--goal", converted.goal_id]).action, "decompose_work");

  const bare = plan(root, "no subsection", null);
  writeFileSync(bare.path, readFileSync(bare.path, "utf8").replace(WORK_STUB + "\n\n", ""));
  assert.equal(readFileSync(bare.path, "utf8").includes(`### ${WORK_HEADING}`), false);
  gdd(root, ["plan", "specify", "--plan", bare.plan]);
  const older = gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", bare.plan, ...CRITERIA]);
  assert.equal(older.ok, true, JSON.stringify(older));
  assert.deepEqual(workItems(root, older.goal_id), []);
});

// verifies: B-09c5907e
test("an unreadable list refuses work_unreadable at conversion, naming the line, before any goal is created", (t) => {
  const root = workspace(t);
  const broken = plan(root, "broken", ["- **Build it** — implement", "- **Half a row**"]);
  gdd(root, ["plan", "specify", "--plan", broken.plan]);
  const half = rowLine(readFileSync(broken.path, "utf8"), "Half a row");
  const refused = gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", broken.plan, ...CRITERIA]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "work_unreadable");
  assert.equal(refused.details.problems[0].line, half);
  assert.match(refused.message, /no goal was created/);
  assert.deepEqual(gdd(root, ["goals"]).goals, [], "the refusal created nothing");
  assert.equal(JSON.parse(JSON.stringify(gdd(root, ["plans"]).plans[0])).status, "Specifying");
});

// verifies: B-09c5907e
test("plan emit scopes rows by slice: unassigned rows go to the next slice, stamped rows are skipped, a stale slice refuses", (t) => {
  const root = workspace(t);
  const stream = plan(root, "a stream", [
    "- **First slice work** — implement — slice 1",
    "- **Second slice work** — implement — slice 2",
    "- **Whichever comes next** — verify",
  ]);
  gdd(root, ["plan", "specify", "--plan", stream.plan]);
  const first = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", stream.plan, ...CRITERIA]);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual(first.created.work.map((item) => item.title), ["First slice work", "Whichever comes next"]);
  assert.deepEqual(workItems(root, first.goal_id).map((node) => node.title), ["First slice work", "Whichever comes next"]);
  let text = readFileSync(stream.path, "utf8");
  assert.match(text, new RegExp(`First slice work\\*\\* — implement — ${first.goal_id}/WORK-0001\n`));
  assert.match(text, /Second slice work\*\* — implement — slice 2\n/);
  assert.match(text, new RegExp(`Whichever comes next\\*\\* — verify — ${first.goal_id}/WORK-0002\n`));

  const second = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", stream.plan, "--title", "The second slice", ...CRITERIA]);
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.deepEqual(second.created.work.map((item) => item.title), ["Second slice work"]);
  assert.deepEqual(workItems(root, second.goal_id).map((node) => node.id), ["WORK-0001"], "ids are per goal; the second goal's first item");
  text = readFileSync(stream.path, "utf8");
  assert.match(text, new RegExp(`Second slice work\\*\\* — implement — ${second.goal_id}/WORK-0001\n`));

  // A row naming a slice already emitted is a list the controller will not read past.
  writeFileSync(stream.path, text.replace("### Outcome delta", "- **Late arrival** — implement — slice 1\n\n### Outcome delta"));
  const stale = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", stream.plan, "--title", "A third slice", ...CRITERIA]);
  assert.equal(stale.ok, false);
  assert.equal(stale.code, "work_unreadable");
  assert.match(stale.message, /slice 1/);
  assert.equal(gdd(root, ["goals"]).goals.length, 2, "no third goal was created");
});

// verifies: B-303286ea
test("plan close reports the rows no emitted goal minted", (t) => {
  const root = workspace(t);
  const stream = plan(root, "a stream", [
    "- **First slice work** — implement — slice 1",
    "- **Never emitted** — verify — slice 3",
  ]);
  gdd(root, ["plan", "specify", "--plan", stream.plan]);
  const first = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", stream.plan, ...CRITERIA]);
  assert.equal(first.ok, true, JSON.stringify(first));
  // Lines are those of the document as it stands at close: the emit added its callouts above.
  const never = rowLine(readFileSync(stream.path, "utf8"), "Never emitted");
  const closed = gdd(root, ["plan", "close", "--plan", stream.plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.unminted_work, [{ line: never, title: "Never emitted", capability: "verify", slice: 3 }]);
});

// verifies: B-303286ea
test("plan close believes a stamp only when an emitted goal holds that work item", (t) => {
  const root = workspace(t);
  const stream = plan(root, "a stream", [
    "- **Real first slice** — implement — slice 1",
    "- **Forged stamp** — verify — GOAL-2026-09-a-stream/WORK-9999",
    "- **Borrowed stamp** — verify — GOAL-2026-09-a-stream/WORK-0002",
  ]);
  gdd(root, ["plan", "specify", "--plan", stream.plan]);
  const first = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", stream.plan, ...CRITERIA]);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual(first.created.work.map((item) => item.title), ["Real first slice"]);
  // WORK-0002 exists on the goal but came from work add, not from a row.
  gdd(root, ["work", "add", "--goal", first.goal_id, "--title", "Added by hand"]);
  const text = readFileSync(stream.path, "utf8");
  const forged = rowLine(text, "Forged stamp");
  const borrowed = rowLine(text, "Borrowed stamp");
  const closed = gdd(root, ["plan", "close", "--plan", stream.plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.unminted_work, [
    { line: forged, title: "Forged stamp", capability: "verify" },
    { line: borrowed, title: "Borrowed stamp", capability: "verify" },
  ]);

  // Two rows sharing a title but not a stamp: the unstamped-looking one is unminted.
  const twin = plan(root, "twins", ["- **Same title** — implement — slice 1", "- **Same title** — verify — GOAL-2026-09-twins/WORK-0002"]);
  gdd(root, ["plan", "specify", "--plan", twin.plan]);
  const emitted = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", twin.plan, "--title", "Twins", ...CRITERIA]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  const second = rowLine(readFileSync(twin.path, "utf8"), "— verify — GOAL-2026-09-twins/WORK-0002");
  const twinClose = gdd(root, ["plan", "close", "--plan", twin.plan]);
  assert.deepEqual(twinClose.unminted_work, [{ line: second, title: "Same title", capability: "verify" }]);

  // Work ids repeat across goals: a row stamped with an earlier goal's id cannot claim a later goal's item.
  const cross = plan(root, "cross", ["- **Slice one work** — implement — slice 1", "- **Slice two work** — implement — slice 2"]);
  gdd(root, ["plan", "specify", "--plan", cross.plan]);
  const one = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", cross.plan, "--title", "Cross one", ...CRITERIA]);
  let crossText = readFileSync(cross.path, "utf8");
  crossText = crossText.replace("- **Slice two work** — implement — slice 2", `- **Slice two work** — implement — ${one.goal_id}/WORK-0002`);
  writeFileSync(cross.path, crossText);
  const crossClose = gdd(root, ["plan", "close", "--plan", cross.plan]);
  const crossLine = rowLine(readFileSync(cross.path, "utf8"), `— implement — ${one.goal_id}/WORK-0002`);
  assert.deepEqual(crossClose.unminted_work, [{ line: crossLine, title: "Slice two work", capability: "implement" }]);
});

// verifies: B-303286ea, B-80aec9c3
test("a stamp copied onto a second identical row is unreadable: both lines are named and neither row is judged", (t) => {
  const root = workspace(t);
  const stream = plan(root, "copied", ["- **The real row** — implement — slice 1"]);
  gdd(root, ["plan", "specify", "--plan", stream.plan]);
  const first = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", stream.plan, ...CRITERIA]);
  assert.equal(first.ok, true, JSON.stringify(first));
  const text = readFileSync(stream.path, "utf8");
  const real = text.split("\n").find((line) => line.includes("The real row"));
  // The forged copy sits above the real row, byte for byte the same.
  writeFileSync(stream.path, text.replace(real, `${real}\n${real}`));
  const lines = readFileSync(stream.path, "utf8").split("\n");
  const firstLine = lines.findIndex((line) => line === real) + 1;
  // The same document refuses a further emit before any goal is created.
  assert.equal(gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", stream.plan, "--title", "Another", ...CRITERIA]).code, "work_unreadable");
  const closed = gdd(root, ["plan", "close", "--plan", stream.plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.unminted_work, undefined);
  assert.deepEqual(closed.unreadable_work.map((problem) => [problem.line, problem.text]), [[firstLine + 1, `${first.goal_id}/WORK-0001`]]);
  assert.match(closed.unreadable_work[0].expected, new RegExp(`line ${firstLine} carries the same one`));
});

// verifies: B-8423aa75
test("queue asks the stale-grant question of the plan's own callouts, whatever flags it was given", (t) => {
  const root = workspace(t);
  const idea = gdd(root, ["idea", "capture", "--title", "Probe", "--need", "Probe stale grants."]);
  const made = gdd(root, ["idea", "to-plan", "--idea", idea.idea_id, "--name", "probe", "--concept", "Drafted"]);
  assert.equal(made.ok, true, JSON.stringify(made));
  const path = join(root, made.plan);
  writeFileSync(path, readFileSync(path, "utf8")
    .replace(/_Not drafted yet — the user journeys[^\n]*/, "Drafted workflow.")
    .replace(/_Not drafted yet — formulas[^\n]*/, "Drafted specifications."));
  const stale = gdd(root, ["behavior", "capture", "--statement", "A promised rule.", "--applies-to", "src/a.mjs"]);
  const other = gdd(root, ["behavior", "capture", "--statement", "An unrelated live rule.", "--applies-to", "src/b.mjs"]);
  gdd(root, ["plan", "specify", "--plan", made.plan, "--preserves", stale.behavior_id]);
  const ready = gdd(root, ["plan", "ready", "--plan", made.plan, "--outcome", "Done", "--success", "It works", "--approved-by", "Ada"]);
  assert.equal(ready.ok, true, JSON.stringify(ready));
  gdd(root, ["behavior", "remove", "--behavior", stale.behavior_id, "--reason", "Retired after the grant was written", "--approved-by", "Ada"]);
  const ordinary = gdd(root, ["queue"]);
  const flagged = gdd(root, ["queue", "--preserves", other.behavior_id]);
  assert.deepEqual(flagged.selected, ordinary.selected, "a flag on queue changes nothing about the stale grant");
  assert.equal(gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", made.plan]).code, "grant_mismatch");
});

// verifies: B-4ef1f502
test("a --without-constraint fragment is matched against the idea's whole set, so exclusion order cannot make an ambiguous one unique", (t) => {
  const root = workspace(t);
  const idea = gdd(root, ["idea", "capture", "--title", "Two alike", "--need", "A need.", "--constraint", "Keep the API small.", "--constraint", "Keep the UI small."]);
  assert.equal(idea.ok, true, JSON.stringify(idea));
  const dodged = gdd(root, ["idea", "to-goal", "--idea", idea.idea_id, "--outcome", "o", "--success", "s", "--without-constraint", "API", "--without-constraint", "small"]);
  assert.equal(dodged.ok, false);
  assert.equal(dodged.code, "ambiguous_constraint");
});

// verifies: B-fbaab17b
test("decision attributes the controller answers with are reserved from --attr, and --without-constraint still excludes --constraint", (t) => {
  const root = workspace(t);
  const goal = gdd(root, ["goal", "start", "--title", "By hand", "--legacy-source", "fixture", "--approved-by", "Test Approver", ...CRITERIA]);
  assert.equal(goal.ok, true, JSON.stringify(goal));
  for (const attr of ["rationale=forged", "answered_by=forged", "answered_at=forged"]) {
    const asked = gdd(root, ["decide", "request", "--goal", goal.goal_id, "--question", "Which?", "--trigger", "material_intent_change", "--option", "a", "--option", "b", "--attr", attr]);
    assert.equal(asked.code, "reserved_attribute", attr);
  }
  const idea = gdd(root, ["idea", "capture", "--title", "An idea", "--need", "A need worth a goal.", "--constraint", "Keep it small."]);
  assert.equal(idea.ok, true, JSON.stringify(idea));
  const both = gdd(root, ["idea", "to-goal", "--idea", idea.idea_id, "--outcome", "o", "--success", "s", "--constraint", "c", "--without-constraint", "Keep it small."]);
  assert.equal(both.ok, false);
  assert.equal(both.code, "invalid_value");
});

// verifies: B-09c5907e
test("goal start --from-plan keeps today's behaviour and mints no work", (t) => {
  const root = workspace(t);
  const fixture = plan(root, "rows", ["- **Build it** — implement"]);
  gdd(root, ["plan", "specify", "--plan", fixture.plan]);
  const started = gdd(root, ["goal", "start", "--title", "By hand", ...FIXTURE_NONE, "--from-plan", fixture.plan, ...CRITERIA]);
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.deepEqual(workItems(root, started.goal_id), []);
  assert.doesNotMatch(readFileSync(fixture.path, "utf8"), /WORK-/);
});

// verifies: B-80aec9c3, B-09c5907e
test("a fence or comment left open in the list is unreadable, and a Work heading under Workflows is prose", (t) => {
  const root = workspace(t);
  const fenced = plan(root, "fenced", ["```", "- **Hidden by the fence** — implement"]);
  gdd(root, ["plan", "specify", "--plan", fenced.plan]);
  const said = gdd(root, ["plans"]).plans.find((row) => row.plan === fenced.plan).work;
  assert.equal(said.state, "unreadable");
  assert.match(said.problems[0].expected, /closing fence/);
  const refused = gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", fenced.plan, ...CRITERIA]);
  assert.equal(refused.code, "work_unreadable");
  assert.deepEqual(gdd(root, ["goals"]).goals, []);

  // A stub that kept its placeholder but gained an open fence is not the untouched stub.
  const touched = plan(root, "touched stub", null);
  writeFileSync(touched.path, readFileSync(touched.path, "utf8").replace("- **Describe the first piece of work** — implement — `src/**`", "```\n- **Describe the first piece of work** — implement — `src/**`"));
  gdd(root, ["plan", "specify", "--plan", touched.plan]);
  assert.equal(gdd(root, ["plans"]).plans.find((row) => row.plan === touched.plan).work.state, "unreadable");
  assert.equal(gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", touched.plan, ...CRITERIA]).code, "work_unreadable");

  // A comment opened on the heading line hides the rows below it just the same.
  const onHeading = plan(root, "on heading", ["- **Hidden by the heading's comment** — implement"]);
  writeFileSync(onHeading.path, readFileSync(onHeading.path, "utf8").replace(`### ${WORK_HEADING}\n`, `### ${WORK_HEADING} <!-- opened here\n`));
  gdd(root, ["plan", "specify", "--plan", onHeading.plan]);
  assert.equal(gdd(root, ["plans"]).plans.find((row) => row.plan === onHeading.plan).work.state, "unreadable");
  assert.equal(gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", onHeading.plan, ...CRITERIA]).code, "work_unreadable");

  const commented = plan(root, "commented", ["<!-- an open comment", "- **Hidden by the comment** — implement"]);
  gdd(root, ["plan", "specify", "--plan", commented.plan]);
  assert.equal(gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", commented.plan, ...CRITERIA]).code, "work_unreadable");

  // A `### Work` heading inside Workflows is the author's prose, not the list.
  const prose = plan(root, "prose", null);
  let text = readFileSync(prose.path, "utf8");
  text = text.replace("## Workflows\n\nDrafted for the fixture.\n", "## Workflows\n\n### Work\n\n- **Not a row** — implement\n\nDrafted for the fixture.\n");
  writeFileSync(prose.path, text);
  gdd(root, ["plan", "specify", "--plan", prose.plan]);
  const converted = gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", prose.plan, ...CRITERIA]);
  assert.equal(converted.ok, true, JSON.stringify(converted));
  assert.deepEqual(converted.created.work, []);
  assert.deepEqual(workItems(root, converted.goal_id), []);
});

// verifies: B-09c5907e, B-fbaab17b
test("paths and plan_row are the controller's: work add --attr cannot set them", (t) => {
  const root = workspace(t);
  const goal = gdd(root, ["goal", "start", "--title", "By hand", "--legacy-source", "fixture", "--approved-by", "Test Approver", ...CRITERIA]);
  assert.equal(goal.ok, true, JSON.stringify(goal));
  const forged = gdd(root, ["work", "add", "--goal", goal.goal_id, "--title", "Forged", "--attr", "plan_row=999", "--attr", "paths=[\"forged\"]"]);
  assert.equal(forged.ok, false);
  assert.equal(forged.code, "reserved_attribute");
  // Every other controller-computed field is reserved the same way.
  const sweep = gdd(root, ["evidence", "record", "--goal", goal.goal_id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "probe", "--attr", "sweep_batch=999"]);
  assert.equal(sweep.code, "reserved_attribute");
  for (const attr of ["evidence_id=EVD-forged", "resolution=forged", "waived_by_decision=DEC-forged"]) {
    const finding = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goal.goal_id, "--classification", "risk", "--summary", "probe", "--non-blocking", "--affects", "SC-0001", "--attr", attr]);
    assert.equal(finding.code, "reserved_attribute", attr);
  }
});

// verifies: B-54692f67
test("plan specify refuses --clear-preserves beside --preserves", (t) => {
  const root = workspace(t);
  const fixture = plan(root, "flags", null);
  const refused = gdd(root, ["plan", "specify", "--plan", fixture.plan, "--clear-preserves", "--preserves", "B-00000000"]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "invalid_value");
  // A bare --preserves is refused before the command runs (B-587a518e).
  assert.equal(gdd(root, ["plan", "specify", "--plan", fixture.plan, "--clear-preserves", "--preserves"]).code, "missing_argument");
});

// verifies: B-80aec9c3
test("an indented --> still closes a comment inside the Work list, on the heading line or below it", () => {
  const row = "- **Build** — implement\n";
  for (const opening of ["### Work\n<!-- note\n", "### Work <!-- note\n"]) {
    const parsed = parseWorkList(`## Specifications\n${opening}    -->\n${row}`);
    assert.equal(parsed.state, "authored", JSON.stringify(parsed));
    assert.equal(parsed.items.length, 1);
  }
  // An indented line that does not close it leaves it open, and the list unreadable.
  assert.equal(parseWorkList(`## Specifications\n### Work\n<!-- note\n    still open\n${row}`).state, "unreadable");
  // Outside a comment, an indented row is still a sample, not a row.
  assert.equal(parseWorkList(`## Specifications\n### Work\n    ${row}`).items.length, 0);
});
