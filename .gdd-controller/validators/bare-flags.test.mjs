// Process designer: Rodney Willis
// A repeatable flag given with no value refuses `missing_argument` naming the
// flag and writes nothing, in every command that reads one. The shared
// `many()` helper used to drop such an occurrence, so `--changed a --changed`
// recorded only `a` with no error.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|bare flag fixtures create goals only to feed empty flags"];


const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const commandsDir = fileURLToPath(new URL("../commands", import.meta.url));

/** Combined source of gdd.mjs plus sorted commands/*.mjs modules. */
function controllerSourceText() {
  const files = [controller];
  if (existsSync(commandsDir)) {
    for (const name of readdirSync(commandsDir).filter((entry) => entry.endsWith(".mjs")).sort()) {
      files.push(join(commandsDir, name));
    }
  }
  return files.map((file) => readFileSync(file, "utf8")).join("\n");
}
const NOW = ["--now", "2026-09-25T12:00:00Z"];

function gdd(root, args, { now = true } = {}) {
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "fixture-agent", ...(now ? NOW : []), ...args], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

/** A digest of every file under .gdd, path and bytes, so a refusal that wrote anything shows. */
function stateDigest(root) {
  const hash = createHash("sha256");
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else hash.update(path).update("\0").update(readFileSync(path)).update("\0");
    }
  };
  walk(join(root, ".gdd"));
  return hash.digest("hex");
}

/** The flag names gdd.mjs and commands/*.mjs read through many() or attributesFrom() by literal name. */
function repeatableFlagsInSource() {
  const source = controllerSourceText();
  return new Set([...source.matchAll(/\b(?:many|attributesFrom)\(\s*[\w.]+,\s*"([^"]+)"/g)].map((match) => match[1]));
}

/**
 * One command that reads each repeatable flag, with every other argument it
 * needs to reach that read. `{goal}`, `{work}` and `{idea}` are filled from
 * the fixture. The table is checked against the source below, so a new
 * repeatable flag fails this file until it has a row.
 */
const ROWS = {
  "from": ["session", "reconcile", "--select", "SESSION-x", "--approved-by", "Tester"],
  "member-reviewed": ["release", "accept", "--release", "r", "--approved-by", "Tester"],
  "evidence": ["finding", "ignore", "--goal", "{goal}", "--node", "FIND-0001", "--rationale", "Observed"],
  "affects": ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", "{goal}", "--classification", "defect", "--summary", "s"],
  "amend-constraint": ["goal", "amend", "--goal", "{goal}", "--approved-by", "Tester"],
  "amend-success": ["goal", "amend", "--goal", "{goal}", "--approved-by", "Tester"],
  "answer": ["idea", "refine", "--idea", "{idea}"],
  "applies-to": ["behavior", "capture", "--statement", "The fixture does a thing."],
  "assess": ["idea", "refine", "--idea", "{idea}"],
  "assumption": ["idea", "capture", "--title", "Another idea", "--need", "A need."],
  "attr": ["work", "add", "--goal", "{goal}", "--title", "w", "--capability", "implement"],
  "add": ["test-paths", "set", "--approved-by", "Tester"],
  "beneficiary": ["idea", "capture", "--title", "Another idea", "--need", "A need."],
  "blocks": ["decide", "request", "--goal", "{goal}", "--question", "Which?", "--trigger", "material_intent_change", "--option", "a", "--option", "b"],
  "changed": ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", "{goal}", "--node", "{work}", "--changed", "a.txt"],
  "clear-file-grain": ["behavior", "amend", "--behavior", "{behavior}"],
  "constrained-by": ["work", "add", "--goal", "{goal}", "--title", "w", "--capability", "implement"],
  "constraint": ["idea", "capture", "--title", "Another idea", "--need", "A need."],
  "defect": ["plan", "new", "--name", "p", "--concept", "c"],
  "depends-on": ["work", "add", "--goal", "{goal}", "--title", "w", "--capability", "implement"],
  "derived-from": ["work", "add", "--goal", "{goal}", "--title", "w", "--capability", "implement"],
  "deviation": ["goal", "close", "--goal", "{closeable}"],
  "dimension": ["idea", "evaluate", "--idea", "{idea}"],
  "entry": ["envelope", "set", "--approved-by", "Tester"],
  "envelope-narrow": ["goal", "start", "--title", "t", "--legacy-source", "another", "--approved-by", "Tester", "--outcome", "The fixture outcome.", "--success", "The fixture criterion is met."],
  "envelope-remove": ["goal", "start", "--title", "t", "--legacy-source", "another", "--approved-by", "Tester", "--outcome", "The fixture outcome.", "--success", "The fixture criterion is met."],
  "envelope-widen": ["goal", "start", "--title", "t", "--legacy-source", "another", "--approved-by", "Tester", "--outcome", "The fixture outcome.", "--success", "The fixture criterion is met."],
  "file-grain": ["behavior", "capture", "--statement", "The fixture does a thing.", "--applies-to", "a.txt"],
  "for": ["reuse", "propose"],
  "listed": ["test", "registry", "init", "--goal", "{goal}"],
  "test": ["test", "registry", "init", "--goal", "{goal}"],
  "goal": ["release", "create", "--name", "r"],
  "in": ["goal", "start", "--title", "t", "--legacy-source", "another", "--approved-by", "Tester", "--outcome", "The fixture outcome.", "--success", "The fixture criterion is met."],
  "input-form": ["goal", "start", "--title", "t", "--legacy-source", "another", "--approved-by", "Tester", "--outcome", "The fixture outcome.", "--success", "The fixture criterion is met."],
  "legacy-info": ["goal", "start", "--title", "t", "--legacy-source", "another", "--approved-by", "Tester", "--outcome", "The fixture outcome.", "--success", "The fixture criterion is met."],
  "limit": ["goal", "preauthorize", "--goal", "{goal}", "--action", "goal start --autonomous", "--approved-by", "Tester"],
  "link": ["node", "add", "--goal", "{goal}", "--type", "risk", "--title", "n"],
  "link-from": ["node", "add", "--goal", "{goal}", "--type", "risk", "--title", "n"],
  "node": ["revalidate", "--goal", "{goal}", "--justification", "The fixture needs it."],
  "option": ["idea", "refine", "--idea", "{idea}"],
  "option-assessment": ["idea", "refine", "--idea", "{idea}"],
  "out": ["goal", "start", "--title", "t", "--legacy-source", "another", "--approved-by", "Tester", "--outcome", "The fixture outcome.", "--success", "The fixture criterion is met."],
  "outcome": ["idea", "capture", "--title", "Another idea", "--need", "A need."],
  "outcome-id": ["goal", "amend", "--goal", "{goal}"],
  "path": ["anchors", "propose"],
  "preserves": ["goal", "start", "--title", "t", "--legacy-source", "another", "--approved-by", "Tester", "--outcome", "The fixture outcome.", "--success", "The fixture criterion is met."],
  "question": ["idea", "capture", "--title", "Another idea", "--need", "A need."],
  "reference": ["evidence", "record", "--goal", "{goal}", "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "s"],
  "should-have-blocked": ["goal", "accept", "--goal", "{goal}", "--approved-by", "Tester"],
  "rejected": ["behavior", "remove", "--goal", "{autonomous}", "--behavior", "{behavior}", "--reason", "A fixture removal", "--chose", "add it", "--autonomous-reason", "the plan says so"],
  "remove": ["envelope", "set", "--approved-by", "Tester"],
  "resolves": ["goal", "start", "--title", "t", "--legacy-source", "another", "--approved-by", "Tester", "--outcome", "The fixture outcome.", "--success", "The fixture criterion is met."],
  "retire-constraint": ["goal", "amend", "--goal", "{goal}", "--approved-by", "Tester"],
  "retire-success": ["goal", "amend", "--goal", "{goal}", "--approved-by", "Tester"],
  "retires": ["goal", "start", "--title", "t", "--legacy-source", "another", "--approved-by", "Tester", "--outcome", "The fixture outcome.", "--success", "The fixture criterion is met."],
  "reused": ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", "{goal}", "--node", "{work}", "--changed", "a.txt"],
  "risk": ["idea", "capture", "--title", "Another idea", "--need", "A need."],
  "rotate": ["models", "set", "--role", "coder", "--rung", "codex sol high", "--approved-by", "Tester"],
  "rung": ["models", "set", "--role", "coder", "--approved-by", "Tester"],
  "satisfies": ["work", "add", "--goal", "{goal}", "--title", "w", "--capability", "implement"],
  "source-goal": ["outcome", "propose", "--statement", "The fixture outcome here.", "--area", "fixture"],
  "source-idea": ["outcome", "propose", "--statement", "The fixture outcome here.", "--area", "fixture"],
  "source-plan": ["outcome", "propose", "--statement", "The fixture outcome here.", "--area", "fixture"],
  "signal": ["idea", "capture", "--title", "Another idea", "--need", "A need."],
  "supports": ["behavior", "capture", "--statement", "The fixture does a thing."],
  "success": ["goal", "start", "--title", "t", "--legacy-source", "another", "--approved-by", "Tester", "--outcome", "The fixture outcome."],
  "supersedes": ["goal", "start", "--title", "t", "--legacy-source", "another", "--approved-by", "Tester", "--outcome", "The fixture outcome.", "--success", "The fixture criterion is met."],
  "to": ["behavior", "relocate", "--from", "a.txt"],
  "tokens": ["usage", "record", "--goal", "{goal}", "--provider", "claude", "--model", "m", "--started", "2026-09-29T08:00:00Z", "--ended", "2026-09-29T09:00:00Z"],
  "trigger": ["goal", "start", "--title", "t", "--legacy-source", "another", "--approved-by", "Tester", "--outcome", "The fixture outcome.", "--success", "The fixture criterion is met."],
  "statement-read": ["goal", "close", "--goal", "{closeable}"],
  "subject": ["evidence", "record", "--goal", "{goal}", "--kind", "test", "--verdict", "pass", "--summary", "s"],
  "unaffected": ["goal", "close", "--goal", "{closeable}"],
  "unaffected-outcome": ["goal", "close", "--goal", "{closeable}"],
  "withdraw-resolves": ["goal", "amend", "--goal", "{goal}", "--approved-by", "Tester"],
  "withdraw-preserves": ["decide", "answer", "--goal", "{goal}", "--node", "DEC-0001", "--choice", "Continue", "--approved-by", "Tester"],
  "withdraw-retires": ["goal", "amend", "--goal", "{goal}", "--approved-by", "Tester"],
  "withdraw-outcome-id": ["goal", "amend", "--goal", "{goal}", "--approved-by", "Tester"],
  "without-constraint": ["idea", "to-goal", "--idea", "{idea}", "--outcome", "The fixture outcome.", "--success", "The fixture criterion is met."],
  "workspace": ["survey"],
};

/** A legacy goal whose one criterion has passing evidence and whose one work item is done, so close reaches its flags. */
function startedWithDoneWork(root, source) {
  const goal = gdd(root, ["goal", "start", "--title", "Closeable", "--slug", source, "--legacy-source", source, "--approved-by", "Test Approver", "--outcome", "The fixture outcome.", "--success", "The fixture criterion is met."]);
  assert.equal(goal.ok, true, JSON.stringify(goal));
  const work = gdd(root, ["work", "add", "--goal", goal.goal_id, "--title", "w", "--capability", "implement", "--satisfies", "SC-0001"]);
  const workId = work.changes[0].match(/WORK-\d+/)[0];
  assert.equal(gdd(root, ["work", "start", "--goal", goal.goal_id, "--node", workId]).ok, true);
  const done = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goal.goal_id, "--node", workId]);
  assert.equal(done.ok, true, JSON.stringify(done));
  const evidence = gdd(root, ["evidence", "record", "--goal", goal.goal_id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "The fixture passes."]);
  assert.equal(evidence.ok, true, JSON.stringify(evidence));
  return goal.goal_id;
}

/** An autonomous goal started by a person from an approved plan, so an agent decision reads --rejected. */
function autonomousGoal(root) {
  const made = gdd(root, ["plan", "new", "--name", "auto", "--concept", "Build the probe so it prints the time"]);
  assert.equal(made.ok, true, JSON.stringify(made));
  const path = join(root, made.plan);
  writeFileSync(path, readFileSync(path, "utf8")
    .replace(/## Workflows\n\n_Not drafted yet[^\n]*\n/, "## Workflows\n\nA person runs the probe and reads the time.\n")
    .replace(/## Specifications\n\n_Not drafted yet[^\n]*\n/, "## Specifications\n\nThe probe prints the time in UTC.\n"));
  const file = made.plan.replace(/^\.gdd\/plans\//, "");
  const approved = gdd(root, ["plan", "approve", "--plan", file, "--approved-by", "Tester"]);
  assert.equal(approved.ok, true, JSON.stringify(approved));
  const started = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-plan", file, "--autonomous", "--approved-by", "Tester", "--title", "Probe run",
    "--outcome", "the probe prints the time", "--success", "the time is printed", "--risk", "medium", "--slug", "auto"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  return started.goal_id;
}

function fixture(t) {
  const root = fixtureDir("gdd-bare-flags-");
  t.after(() => spawnSync("rm", ["-rf", root]));
  spawnSync("git", ["-C", root, "init", "-q"]);
  spawnSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base"]);
  assert.equal(gdd(root, ["init"]).ok, true);
  const closeable = startedWithDoneWork(root, "closeable");
  const autonomous = autonomousGoal(root);
  const goal = gdd(root, ["goal", "start", "--title", "Fixture", "--legacy-source", "fixture", "--approved-by", "Test Approver", "--outcome", "The fixture outcome.", "--success", "The fixture criterion is met."]);
  assert.equal(goal.ok, true, JSON.stringify(goal));
  const work = gdd(root, ["work", "add", "--goal", goal.goal_id, "--title", "w", "--capability", "implement", "--satisfies", "SC-0001"]);
  assert.equal(work.ok, true, JSON.stringify(work));
  const workId = work.changes[0].match(/WORK-\d+/)[0];
  assert.equal(gdd(root, ["work", "start", "--goal", goal.goal_id, "--node", workId]).ok, true);
  const idea = gdd(root, ["idea", "capture", "--title", "An idea", "--need", "A need worth a goal.", "--constraint", "Keep it small."]);
  assert.equal(idea.ok, true, JSON.stringify(idea));
  const behavior = gdd(root, ["behavior", "capture", "--statement", "The fixture behaves.", "--applies-to", "a.txt"]);
  assert.equal(behavior.ok, true, JSON.stringify(behavior));
  const fill = { "{closeable}": closeable, "{autonomous}": autonomous, "{goal}": goal.goal_id, "{work}": workId, "{idea}": idea.idea_id, "{behavior}": behavior.behavior_id };
  return { root, fill, goalId: goal.goal_id, workId };
}

// verifies: B-587a518e
test("every repeatable flag read in gdd.mjs has a row here", () => {
  const inSource = repeatableFlagsInSource();
  assert.ok(inSource.size > 40, `only ${inSource.size} repeatable flags found; the source scan is broken`);
  assert.deepEqual(Object.keys(ROWS).sort(), [...inSource].sort(), "the table and the flags read through many()/attributesFrom() differ");
});

// verifies: B-587a518e
test("the dispatcher refuses a bare repeatable flag before any command code runs, even on a command that never reads it", (t) => {
  const { root } = fixture(t);
  const source = controllerSourceText();
  const single = new Set([...source.matchAll(/\b(?:one|required|bool|optionalValue|requirePathFlag)\(\s*[\w.]+,\s*"([^"]+)"/g)].map((match) => match[1]));
  const dispatched = [...repeatableFlagsInSource()].filter((flag) => !single.has(flag));
  assert.ok(dispatched.includes("resolves") && dispatched.includes("changed"), dispatched.join(","));
  const failures = [];
  for (const flag of dispatched) {
    const before = stateDigest(root);
    // `status` reads none of these; only the chokepoint can refuse.
    const result = gdd(root, ["status", `--${flag}`]);
    if (result.code !== "missing_argument" || result.details?.flag !== flag) failures.push(`status --${flag} -> ${result.code ?? "ok"}`);
    if (stateDigest(root) !== before) failures.push(`status --${flag} wrote to .gdd`);
  }
  assert.deepEqual(failures, []);
});

// verifies: B-587a518e
test("a defect-rooted plan refuses a bare --resolves, --preserves or --retires on every converting route, bare first or last, writing nothing", (t) => {
  const { root } = fixture(t);
  const defect = gdd(root, ["behavior", "capture", "--statement", "The probe omits UTC.", "--applies-to", "probe.mjs", "--defect", "The probe must print UTC."]);
  assert.equal(defect.ok, true, JSON.stringify(defect));
  const b = defect.behavior_id;
  const failures = [];
  for (const route of [["plan", "emit", ...FIXTURE_NONE, "--plan"], ["plan", "to-goal", ...FIXTURE_NONE, "--plan"], ["goal", "start", "--from-plan"]]) {
    for (const flag of ["resolves", "preserves", "retires"]) {
      for (const tail of [[`--${flag}`], [`--${flag}`, `--${flag}`, b], [`--${flag}`, b, `--${flag}`]]) {
        const name = `probe-${route[1]}-${flag}-${tail.length}-${tail[1] === b ? "last" : "first"}`;
        const made = gdd(root, ["plan", "new", "--name", name, "--diagnosis", "The probe omits UTC.", "--defect", b]);
        assert.equal(made.ok, true, JSON.stringify(made));
        const path = join(root, made.plan);
        writeFileSync(path, readFileSync(path, "utf8")
          .replace(/## Fix\n\n_Not drafted yet[^\n]*\n/, "## Fix\n\nPrint UTC.\n")
          .replace(/## Verification\n\n_Not drafted yet[^\n]*\n/, "## Verification\n\nCheck UTC output.\n"));
        const argv = [...route, made.plan, "--title", name, "--outcome", "Print UTC.", "--success", "UTC is printed.", ...tail];
        const before = stateDigest(root);
        const result = gdd(root, argv);
        if (result.code !== "missing_argument" || result.details?.flag !== flag) failures.push(`${argv.join(" ")} -> ${result.code ?? "ok"}`);
        if (stateDigest(root) !== before) failures.push(`${argv.join(" ")} wrote to .gdd`);
      }
    }
  }
  assert.deepEqual(failures, []);
});

// verifies: B-587a518e
test("no command reads a flag's raw values except through one() and many()", () => {
  const source = controllerSourceText();
  const readers = [...source.matchAll(/\bflags\.get\(/g)].length;
  // parseArgs appends, one() reads the last value, many() reads them all, and
  // test registry's selection reads --group, whose bare form it matches to an operand and refuses itself.
  assert.equal(readers, 4, "a new direct flags.get reader bypasses the bare-flag refusal in many()");
  const lib = fileURLToPath(new URL("../lib/", import.meta.url));
  const libReaders = readdirSync(lib).filter((name) => name.endsWith(".mjs"))
    .filter((name) => /\bflags\.get\(/.test(readFileSync(join(lib, name), "utf8")));
  assert.deepEqual(libReaders, [], "a lib module reads raw flag values; take a reader from gdd.mjs instead");
});

// verifies: B-587a518e
test("a bare repeatable flag refuses missing_argument naming it and writes nothing, in every command that reads one", (t) => {
  const { root, fill } = fixture(t);
  const failures = [];
  for (const [flag, args] of Object.entries(ROWS)) {
    const argv = [...args.map((arg) => fill[arg] ?? arg), `--${flag}`];
    const before = stateDigest(root);
    const result = gdd(root, argv);
    if (result.code !== "missing_argument" || result.details?.flag !== flag) {
      failures.push(`${argv.join(" ")} -> ${result.code ?? "ok"} ${JSON.stringify(result.details ?? {})}`);
    }
    if (stateDigest(root) !== before) failures.push(`${argv.join(" ")} wrote to .gdd`);
  }
  assert.deepEqual(failures, []);
});

// verifies: B-587a518e
test("a bare occurrence among valued ones still refuses, and the valued form still works", (t) => {
  const { root, goalId, workId } = fixture(t);
  const before = stateDigest(root);
  const mixed = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", workId, "--changed", "a.txt", "--changed", "--reused", "none|no declaration was added in the fixture"]);
  assert.equal(mixed.code, "missing_argument");
  assert.equal(mixed.details.flag, "changed");
  assert.equal(stateDigest(root), before);

  const started = gdd(root, ["goal", "start", "--title", "t", "--legacy-source", "another", "--approved-by", "Tester", "--outcome", "The fixture outcome.", "--success", "The first criterion.", "--success"]);
  assert.equal(started.code, "missing_argument");
  assert.equal(started.details.flag, "success");

  const idea = gdd(root, ["idea", "capture", "--title", "Mixed idea", "--need", "A need.", "--assumption", "An assumption.", "--assumption"]);
  assert.equal(idea.code, "missing_argument");
  assert.equal(idea.details.flag, "assumption");

  const captured = gdd(root, ["behavior", "capture", "--statement", "Another rule.", "--applies-to", "a.txt", "--applies-to"]);
  assert.equal(captured.code, "missing_argument");
  assert.equal(captured.details.flag, "applies-to");
  assert.equal(stateDigest(root), before);

  const valued = gdd(root, ["idea", "capture", "--title", "Valued idea", "--need", "A need.", "--assumption", "The first one.", "--assumption", "The second one."]);
  assert.equal(valued.ok, true, JSON.stringify(valued));
  assert.deepEqual(valued.idea.assumptions.map((item) => item.statement ?? item), ["The first one.", "The second one."]);
});

// verifies: B-587a518e
test("an optional single-value flag given bare refuses rather than reading as absent", (t) => {
  const { root, fill } = fixture(t);
  const cases = [
    { flag: "now", argv: ["status", "--now"], now: false },
    { flag: "legacy-source", argv: ["goal", "start", "--title", "t", "--outcome", "The fixture outcome.", "--success", "The fixture criterion is met.", "--legacy-source"] },
    { flag: "recommend", argv: ["decide", "request", "--goal", fill["{goal}"], "--question", "Which?", "--trigger", "material_intent_change", "--option", "a", "--option", "b", "--recommend"] },
    { flag: "idea", argv: ["plan", "new", "--name", "p", "--concept", "c", "--idea"] },
  ];
  for (const { flag, argv, now = true } of cases) {
    const before = stateDigest(root);
    const result = gdd(root, argv, { now });
    assert.equal(result.code, "missing_argument", `${argv.join(" ")}: ${JSON.stringify(result)}`);
    assert.equal(result.details.flag, flag);
    assert.equal(stateDigest(root), before);
  }
});

// verifies: B-587a518e
test("with a live ready-to-emit grant, a bare repeatable flag refuses missing_argument before it is compared with the grant", (t) => {
  const { root } = fixture(t);
  const made = gdd(root, ["plan", "new", "--name", "granted", "--concept", "Print the time."]);
  assert.equal(made.ok, true, JSON.stringify(made));
  const path = join(root, made.plan);
  writeFileSync(path, readFileSync(path, "utf8")
    .replace(/## Workflows\n\n_Not drafted yet[^\n]*\n/, "## Workflows\n\nRun the probe.\n")
    .replace(/## Specifications\n\n_Not drafted yet[^\n]*\n/, "## Specifications\n\nPrint UTC time.\n"));
  const ready = gdd(root, ["plan", "ready", "--plan", made.plan, "--outcome", "Print UTC time.", "--success", "UTC is printed.", "--approved-by", "Tester"]);
  assert.equal(ready.ok, true, JSON.stringify(ready));
  const failures = [];
  for (const route of [["plan", "emit", ...FIXTURE_NONE, "--plan"], ["plan", "to-goal", ...FIXTURE_NONE, "--plan"], ["goal", "start", "--from-plan"]]) {
    for (const flag of ["success", "criterion", "in", "out", "preserves", "retires", "resolves"]) {
      const argv = [...route, made.plan, "--title", "Probe", `--${flag}`];
      const before = stateDigest(root);
      const result = gdd(root, argv);
      if (result.code !== "missing_argument" || result.details?.flag !== flag) failures.push(`${argv.join(" ")} -> ${result.code ?? "ok"}`);
      if (stateDigest(root) !== before) failures.push(`${argv.join(" ")} wrote to .gdd`);
    }
  }
  assert.deepEqual(failures, []);
});
