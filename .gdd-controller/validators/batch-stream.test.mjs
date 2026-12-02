// Process designer: Rodney Willis
// One stream, driven by `gdd next` alone from a person's plan approval to the
// batch reading complete, in a repository holding the standing merge grant.
import { fixtureDir } from "./fixture-temp.mjs";
import { reportInvocation } from "./certification-fixture.mjs";
import { windowsGitBash } from "./fakegit-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { BEHAVIOR_DELTA_STUB, INPUT_FORMS_HEADING, INPUT_FORMS_STUB, WORK_HEADING, WORK_STUB, parsePlan } from "../lib/plans.mjs";

delete process.env.GDD_CERTIFICATION_CONFIG;
const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;

function run(cwd, args) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [controller, "--workspace", cwd, "--actor", "tester", ...args], { encoding: "utf8", env, maxBuffer: 30 * 1024 * 1024 });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}
function git(root, ...args) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}
function commit(root, message = "fixture") {
  git(root, "add", ".");
  if (git(root, "status", "--short") !== "") git(root, "commit", "-qm", message);
}
/** Split a `./gdd …` line `next.run` names into its arguments, honouring single quotes. */
function words(line) {
  const parts = [...line.matchAll(/'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2]);
  assert.equal(parts.shift(), "./gdd", line);
  return parts;
}
/** Every line of every event log under `.gdd/`, keyed by its file. */
function eventLines(root) {
  const lines = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".jsonl")) {
        for (const line of readFileSync(path, "utf8").split(/\r?\n/).filter(Boolean)) lines.set(`${relative(root, path).replaceAll("\\", "/")}\n${line}`, line);
      }
    }
  };
  walk(join(root, ".gdd"));
  return lines;
}
/** The places in a recorded value that name a person's approval. */
function approvals(value, at = "") {
  if (Array.isArray(value)) return value.flatMap((item, i) => approvals(item, `${at}[${i}]`));
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, item]) =>
    (/^(approved_by|approver|answered_by|accepted_by|authorized_by)$/.test(key) && item ? [`${at}.${key}=${JSON.stringify(item)}`] : []).concat(approvals(item, `${at}.${key}`)));
}

// verifies: B-19be614b, B-0acebc93
test("one approved stream runs from plan approve to a complete batch on next alone, and no approval is recorded after the plan's", (t) => {
  const root = fixtureDir("gdd-batch-stream-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // The driver passes no --approved-by once the plan is approved.
  let approved = false;
  const gdd = (cwd, ...args) => {
    if (approved) assert.ok(!args.includes("--approved-by"), `an approval passed after plan approve: ${args.join(" ")}`);
    return run(cwd, args);
  };
  // Standing setup a person owns, all before the plan approval: the repository,
  // its suite, its reviewer, the merge grant and an agreed session.
  gdd(root, "init");
  git(root, "init", "-qb", "main");
  git(root, "config", "user.name", "Fixture");
  git(root, "config", "user.email", "fixture@example.invalid");
  writeFileSync(join(root, "parts.test.mjs"), "import test from 'node:test';\n// verifies: none -- stream fixture suite\ntest('parts load', () => {});\n");
  assert.equal(gdd(root, "test", "configure", "--pattern", "*.test.mjs", "--command", `node --test --test-reporter='${reporter}' {files}`, "--results", "node", "--approved-by", "Pat").ok, true);
  assert.equal(gdd(root, "certify", "configure", "--reviewer", "fixture", "--invoke", reportInvocation("true"), "--scope", "repository", "--approved-by", "Pat").ok, true);
  assert.equal(gdd(root, "autonomy", "merge", "enable", "--approved-by", "Pat").ok, true);
  const session = gdd(root, "session", "start", "--approved-by", "Pat");
  assert.equal(session.ok, true, JSON.stringify(session));
  const created = gdd(root, "plan", "new", "--name", "e2e stream", "--concept", "A stream in two slices.");
  const path = join(root, created.plan);
  let text = readFileSync(path, "utf8");
  text = text.replace(/## Workflows\n\n_Not drafted yet[^\n]*\n/, "## Workflows\n\nDrafted.\n").replace(/_Not drafted yet — formulas[^\n]*\n/, "Specs.\n");
  assert.ok(text.includes(INPUT_FORMS_STUB) && text.includes(BEHAVIOR_DELTA_STUB));
  text = text.replace(INPUT_FORMS_STUB, `### ${INPUT_FORMS_HEADING}\n\n**Departs from the obvious**\n\n_None: every input follows its type's convention._`);
  text = text.replace(BEHAVIOR_DELTA_STUB, "### Behavior delta\n\n**Establish** — _None._");
  const at = text.indexOf(WORK_STUB);
  const contract = ["**Slice 1: the first part**", "", "Outcome: the first part is observable.", "", "1. The first part answers.", "", "**Slice 2: the second part**", "", "Outcome: the second part is observable.", "", "2. The second part answers.", ""];
  const rows = ["- **First part** — implement — slice 1", "- **Second part** — implement — slice 2"];
  text = text.slice(0, at) + `### Acceptance criteria\n\n${contract.join("\n")}\n### ${WORK_HEADING}\n\n${rows.join("\n")}\n` + text.slice(at + WORK_STUB.length + 1);
  writeFileSync(path, text);
  assert.equal(gdd(root, "plan", "specify", "--plan", created.plan).ok, true);
  commit(root);
  const file = created.plan.replace(".gdd/plans/", "");

  // The one go-ahead.
  assert.equal(gdd(root, "plan", "approve", "--plan", file, "--approved-by", "Rodney Willis").ok, true);
  approved = true;
  commit(root);
  const before = eventLines(root);
  const selected = [];
  const next = (cwd, goal) => {
    const answer = gdd(cwd, "next", ...(goal ? ["--goal", goal] : []));
    assert.equal(answer.ok, true, JSON.stringify(answer));
    selected.push(answer);
    assert.equal(answer.human_authorization_required, false, JSON.stringify(answer));
    return answer;
  };
  writeFileSync(join(root, ".gdd", "context.json"), JSON.stringify({ schema_version: "1.0", active_goal: null }));
  const emitting = next(root);
  assert.equal(emitting.action, "emit_plan_batch", JSON.stringify(emitting));
  const title = parsePlan(readFileSync(path, "utf8")).title;
  assert.equal(emitting.run, `./gdd plan emit --plan ${file} --all --new-batch '${title}'`);
  const emitted = gdd(root, ...words(emitting.run));
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  commit(root);
  const batch = emitted.release_id;
  const goals = emitted.goals.map(({ goal_id: id }) => id);
  const integration = JSON.parse(readFileSync(join(root, `.gdd/goals/${goals[0]}/goal.json`), "utf8")).integration_branch;
  git(root, "checkout", "-qb", integration);

  for (const [i, goal] of goals.entries()) {
    // One worktree per goal, branched from the batch's integration branch once its predecessor landed.
    const { branch } = JSON.parse(readFileSync(join(root, `.gdd/goals/${goal}/goal.json`), "utf8"));
    const tree = `${root}-worktrees/${i}`;
    git(root, "worktree", "add", "-q", "-b", branch, tree, integration);
    for (let step = 0; ; step++) {
      assert.ok(step < 12, `${goal} did not reach landing: ${JSON.stringify(selected.at(-1))}`);
      const action = next(tree, goal);
      if (action.action === "land_goal") {
        // The driving agent runs next.git in order from the release checkout, then next.record.
        for (const line of action.git) {
          const ran = spawnSync(windowsGitBash(), ["-c", line], { encoding: "utf8" });
          assert.equal(ran.status, 0, `${line}: ${ran.stdout}${ran.stderr}\n${git(root, "status", "--short")}`);
        }
        const landed = gdd(root, ...words(action.record));
        assert.equal(landed.ok, true, JSON.stringify(landed));
        commit(root);
        break;
      }
      if (action.action === "execute_work") {
        const [node] = action.node_ids;
        assert.equal(gdd(tree, "work", "start", "--goal", goal, "--node", node).ok, true);
        writeFileSync(join(tree, `part${i}.mjs`), `// governs: none\nexport const part${i} = ${i};\n`);
        const captured = gdd(tree, "behavior", "capture", "--statement", `Part ${i} exports its number.`, "--applies-to", `part${i}.mjs`, "--goal", goal);
        assert.equal(captured.ok, true, JSON.stringify(captured));
        writeFileSync(join(tree, `part${i}.mjs`), `// governs: ${captured.behavior_id}\nexport const part${i} = ${i};\n`);
        writeFileSync(join(tree, `part${i}.test.mjs`), `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { part${i} } from './part${i}.mjs';\n// verifies: ${captured.behavior_id}\ntest('part ${i} exports its number', () => { assert.equal(part${i}, ${i}); });\n`);
        commit(tree);
        const registry = gdd(tree, "test", "registry", "init", "--goal", goal, "--test", `part${i}.test.mjs::part ${i} exports its number`);
        assert.equal(registry.ok, true, JSON.stringify(registry));
        const ran = gdd(tree, "test", "run", "--goal", goal);
        assert.equal(ran.ok, true, JSON.stringify(ran));
        const done = gdd(tree, "work", "done", "--goal", goal, "--node", node, "--changed", `part${i}.mjs`, "--satisfies", "SC-0001", "--claim", "Wrote the fixture part the criterion names", "--reused", "none|this fixture part has nothing to extend", "--deviation", "the fixture plan forecasts no behavior; each part establishes one");
        assert.equal(done.ok, true, JSON.stringify(done));
      } else if (action.action === "produce_evidence") {
        for (const node of action.node_ids) {
          const recorded = gdd(tree, "evidence", "record", "--goal", goal, "--subject", node, "--kind", "test", "--verdict", "pass", "--summary", "The fixture part loads");
          assert.equal(recorded.ok, true, JSON.stringify(recorded));
        }
      } else if (action.action === "certify_goal") {
        const ran = gdd(tree, "certify", "run", "--goal", goal, "--json");
        assert.equal(ran.ok, true, JSON.stringify(ran));
        const certified = gdd(tree, "evidence", "record", "--goal", goal, "--subject", goal, "--kind", "certification", "--basis", "verified", "--certifier", "fixture", "--producer", "fixture/reasoning", "--verdict", "pass", "--transcript-fingerprint", ran.transcript_fingerprint, "--summary", "Fixture certified");
        assert.equal(certified.ok, true, JSON.stringify(certified));
      } else if (action.action === "close_goal") {
        const closed = gdd(tree, "goal", "close", "--goal", goal, "--changed", `part${i}.mjs`);
        assert.equal(closed.ok, true, JSON.stringify(closed));
      } else {
        assert.fail(`next selected ${action.action}, which this stream has no step for: ${JSON.stringify(action)}`);
      }
      commit(tree);
    }
  }
  const verifying = next(root, goals[0]);
  assert.equal(verifying.action, "verify_batch", JSON.stringify(verifying));
  assert.equal(verifying.release_id, batch);
  // The run next names is the whole command: it runs as given.
  const verified = gdd(root, ...words(verifying.run));
  assert.equal(verified.ok, true, JSON.stringify(verified));
  assert.equal(verified.release.status, "complete", JSON.stringify(verified));
  commit(root);
  assert.equal(gdd(root, "release", "status", "--release", batch).status, "complete");

  // next selected, in turn, the batch emission, each member's work through its
  // landing, and the batch's verification, none needing a person.
  const member = ["execute_work", "produce_evidence", "certify_goal", "close_goal", "land_goal"];
  assert.deepEqual(selected.map(({ action }) => action), ["emit_plan_batch", ...member, ...member, "verify_batch"]);
  assert.deepEqual(selected.filter(({ human_authorization_required: owed }) => owed !== false), []);
  assert.deepEqual(selected.filter(({ action }) => action === "land_goal").map(({ merge_grant: grant }) => grant), ["RMG-0001", "RMG-0001"]);

  // The logs: the detector sees the approvals given before the plan's ...
  const agreed = [...before.entries()].filter(([key]) => key.startsWith(".gdd/sessions/")).map(([, line]) => JSON.parse(line));
  const started = agreed.find((event) => event.type === "session.started");
  assert.ok(started && approvals(started).length > 0, "the session agreement reads as an approval");
  const agreement = started.payload.result.session;
  assert.equal(agreement.approved_by, "Pat");
  assert.ok(agreement.agreed_at, JSON.stringify(agreement));
  // ... and nothing recorded after the plan approval is a new one.
  const after = [...eventLines(root).entries()].filter(([key]) => !before.has(key)).map(([key, line]) => ({ file: key.split("\n")[0], event: JSON.parse(line) }));
  const sessionLog = after.filter(({ file }) => file === ".gdd/sessions/events.jsonl");
  assert.ok(sessionLog.length >= goals.length, "the session log records the stream");
  assert.ok(after.some(({ file }) => file.startsWith(".gdd/goals/")), "the goal logs record the stream");
  const recordedApprovals = after.flatMap(({ file, event }) => {
    if (file !== ".gdd/sessions/events.jsonl") return approvals(event).map((at) => `${file} ${event.type} ${at}`);
    // A session event restates the agreement it runs under; only a new agreement is an approval.
    const record = event.payload?.record ?? {};
    const fresh = !["session.updated"].includes(event.type) || record.agreed_at !== agreement.agreed_at || record.approved_by !== agreement.approved_by;
    return fresh ? [`${file} ${event.type} ${JSON.stringify(record).slice(0, 200)}`] : [];
  });
  assert.deepEqual(recordedApprovals, []);
  // The plan's own approval and the merge grant are the ones given before.
  const plan = parsePlan(readFileSync(path, "utf8"));
  assert.equal(plan.approvedBy, "Rodney Willis");
  const autonomy = JSON.parse(readFileSync(join(root, ".gdd/autonomy.json"), "utf8"));
  assert.equal(autonomy.merge_grant.id, "RMG-0001");
  assert.deepEqual(autonomy.merge_history ?? [], []);
});
