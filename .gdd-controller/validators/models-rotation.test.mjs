// Process designer: Rodney Willis
// A role's rotation in .gdd/models.json: `models set --rotate` writes and
// clears it, `models resolve --round` reorders by it, `certify run` derives
// the round from certification evidence and hands it to the reviewer, the
// bundled certify.sh starts on the rotated rung, and `next` reports the
// advisor ladder rotated for the goal's review round.
import { reportInvocation, finishFixtureReview } from './certification-fixture.mjs';
import { fixtureDir } from "./fixture-temp.mjs";
import { populateToolBin, windowsGitBash, withPath } from "./fakegit-fixture.mjs";
import { helperOnPosix } from "./certify-script-fixture.mjs";
import { fixtureControllerArgs } from './session-fixture.mjs';
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|rotation fixtures create goals only to certify them"];

// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here configures its own reviewer, so it must not inherit that one.
delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("../", import.meta.url));
const script = fileURLToPath(new URL("../scripts/certify.sh", import.meta.url));

function gdd(root, args, env = process.env) {
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--actor", "tester", ...args]), { encoding: "utf8", env, maxBuffer: 20 * 1024 * 1024 });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  const answer = JSON.parse(result.stdout);
  return args[0] === "certify" && args[1] === "run" ? finishFixtureReview(answer, next => gdd(root, next, env), args, root) : answer;
}

function workspace() {
  const root = fixtureDir("gdd-rotation-");
  spawnSync("git", ["-C", root, "init", "--quiet"]);
  assert.equal(gdd(root, ["init"]).ok, true);
  return root;
}

const LADDER = ["--rung", "codex astra high", "--rung", "codex sol high", "--rung", "claude fable high", "--rung", "grok grok-4.6 high"];

// A follow-up round runs the gates -- this whole suite -- unless a gate run is already under way.
const NO_GATES = { ...process.env, GDD_GATES_RUNNING: "1" };

const describe = (rungs) => rungs.map((rung) => `${rung.provider} ${rung.model}`);

// verifies: B-d136f9bd
test("models set --rotate writes the role's rotation, and a set without it clears only that role's", () => {
  const root = workspace();
  const set = gdd(root, ["models", "set", "--role", "certifier", ...LADDER, "--rotate", "0", "--rotate", "2", "--approved-by", "rodney"]);
  assert.equal(set.ok, true, JSON.stringify(set));
  assert.deepEqual(set.rotate, [0, 2]);
  assert.ok(set.changes.includes("~models.json rotate.certifier -> 0, 2"));
  assert.equal(gdd(root, ["models", "set", "--role", "advisor", "--rung", "codex astra medium", "--rung", "claude fable high", "--rotate", "0", "--rotate", "1", "--approved-by", "rodney"]).ok, true);
  let models = JSON.parse(readFileSync(join(root, ".gdd/models.json"), "utf8"));
  assert.deepEqual(models.rotate, { certifier: [0, 2], advisor: [0, 1] });

  const cleared = gdd(root, ["models", "set", "--role", "certifier", ...LADDER, "--approved-by", "rodney"]);
  assert.ok(cleared.changes.includes("-models.json rotate.certifier"));
  models = JSON.parse(readFileSync(join(root, ".gdd/models.json"), "utf8"));
  assert.deepEqual(models.rotate, { advisor: [0, 1] });
  gdd(root, ["models", "set", "--role", "advisor", "--rung", "codex astra medium", "--approved-by", "rodney"]);
  models = JSON.parse(readFileSync(join(root, ".gdd/models.json"), "utf8"));
  assert.equal("rotate" in models, false, "an emptied rotate object is removed");
});

// verifies: B-d136f9bd
test("models set refuses a rotate index that is not an integer naming one of the given rungs, and readModels a stored one beyond the ladder", () => {
  const root = workspace();
  const before = readFileSync(join(root, ".gdd/models.json"), "utf8");
  for (const bad of ["4", "-1", "1.5", "x", "01", ""]) {
    const refused = gdd(root, ["models", "set", "--role", "certifier", ...LADDER, "--rotate", bad, "--approved-by", "rodney"]);
    assert.equal(refused.code, "invalid_value", `${bad}: ${JSON.stringify(refused)}`);
  }
  assert.equal(readFileSync(join(root, ".gdd/models.json"), "utf8"), before);

  const models = JSON.parse(before);
  writeFileSync(join(root, ".gdd/models.json"), JSON.stringify({ ...models, rotate: { certifier: [0, 9] } }));
  const beyond = gdd(root, ["models", "resolve", "--role", "certifier"]);
  assert.equal(beyond.code, "malformed_models");
  assert.match(beyond.message, /rotate\.certifier names rung 9/);
  writeFileSync(join(root, ".gdd/models.json"), JSON.stringify({ ...models, rotate: { certifier: [] } }));
  assert.equal(gdd(root, ["models", "resolve", "--role", "certifier"]).code, "malformed_models");
});

// verifies: B-d136f9bd
test("models resolve --round starts on rotate[(N-1) mod k] and wraps the rest of the ladder behind it", () => {
  const root = workspace();
  const plain = gdd(root, ["models", "resolve", "--role", "certifier", "--round", "2"]);
  assert.equal("rotation" in plain, false, "a role without rotation prints what it printed before");
  gdd(root, ["models", "set", "--role", "certifier", ...LADDER, "--rotate", "0", "--rotate", "2", "--approved-by", "rodney"]);

  const expected = {
    1: ["codex astra", "codex sol", "claude fable", "grok grok-4.6"],
    2: ["claude fable", "grok grok-4.6", "codex astra", "codex sol"],
    3: ["codex astra", "codex sol", "claude fable", "grok grok-4.6"],
    4: ["claude fable", "grok grok-4.6", "codex astra", "codex sol"],
  };
  for (const [round, order] of Object.entries(expected)) {
    const resolved = gdd(root, ["models", "resolve", "--role", "certifier", "--round", round]);
    assert.deepEqual(describe(resolved.rungs), order, `round ${round}`);
    assert.equal(resolved.rotation.round, Number(round));
    assert.deepEqual(resolved.rotation.rotate, [0, 2]);
    assert.equal(resolved.rotation.start_index, Number(round) % 2 ? 0 : 2);
    assert.equal(typeof resolved.rungs[0].reachable, "boolean");
  }
  const unrounded = gdd(root, ["models", "resolve", "--role", "certifier"]);
  assert.deepEqual(describe(unrounded.rungs), expected[1]);
  assert.equal(unrounded.rotation.round, null);
  assert.deepEqual(unrounded.rotation.order, [0, 1, 2, 3]);
  for (const bad of ["0", "-1", "x", "1.5", "9007199254740993"]) {
    assert.equal(gdd(root, ["models", "resolve", "--role", "certifier", "--round", bad]).code, "invalid_value", bad);
  }
});

/** A fixture goal with a defect root, and a reviewer that prints the round it was handed. */
function goalWithReviewer(root) {
  const behavior = gdd(root, ["behavior", "capture", "--statement", "Fixture behaviour.", "--applies-to", "test/fixture.ts", "--defect", "fixture defect"]);
  const started = gdd(root, ["goal", "start", "--title", "Rotate fixture", "--outcome", "Rounds rotate reviewers", "--success", "the round starts on the rotated rung", ...FIXTURE_NONE, "--from-defect", behavior.behavior_id,
    // High, so its five FAIL rounds leave room for the four runs the rotation test makes.
    "--risk", "high", "--trigger", "authority_expansion_or_external_commitment"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  // Certification runs close's gates first (test registry included), so the fixture goal states that it has no tests.
  assert.equal(gdd(root, ["test", "registry", "init", "--goal", started.goal_id, "--empty", "--reason", "Fixture goal has no tests to run"]).ok, true);
  const configured = gdd(root, ["certify", "configure", "--reviewer", "echo-round", "--invoke", reportInvocation("test -f {brief} && echo \"round=$GDD_CERTIFY_ROUND\"; echo 'VERDICT: FAIL'", { fail: true }), "--approved-by", "rodney"]);
  assert.equal(configured.ok, true, JSON.stringify(configured));
  return started.goal_id;
}

// verifies: B-4aebd342, B-a1eb75bb, B-68fdf4ef, B-a9862008
test("certify run's round is one more than the certification evidence on the subject, handed to the reviewer and recorded with the rotation", () => {
  const root = workspace();
  gdd(root, ["models", "set", "--role", "certifier", ...LADDER, "--rotate", "0", "--rotate", "2", "--approved-by", "rodney"]);
  const goal = goalWithReviewer(root);

  const first = gdd(root, ["certify", "run", "--goal", goal, "--json"], NO_GATES);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.match(first.stdout, /^round=1$/m);
  assert.equal(first.round, 1);
  assert.equal(first.rotation.start_index, 0);
  assert.deepEqual(first.rotation.start_rung, { provider: "codex", model: "astra", reasoning: "high" });
  // A second run with no evidence recorded between is the same round.
  const again = gdd(root, ["certify", "run", "--goal", goal, "--json"], NO_GATES);
  assert.equal(again.round, 1);

  const recorded = gdd(root, ["evidence", "record", "--goal", goal, "--subject", goal, "--kind", "certification", "--verdict", "fail", "--producer", "claude/opus", "--certifier", "echo-round", "--basis", "verified", "--transcript-fingerprint", again.transcript_fingerprint, "--repro-command", "node .gdd-controller/gdd.mjs audit", "--summary", "round 1 fail"]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  // Certification evidence is the certifier's round, not the round next
  // reports: the failing round's finding has no owner, so its repair goes to
  // the coder, whose rotation still starts on round 1.
  gdd(root, ["models", "set", "--role", "coder", "--rung", "codex astra medium", "--rung", "claude fable high", "--rotate", "0", "--rotate", "1", "--approved-by", "rodney"]);
  const repairing = gdd(root, ["next", "--goal", goal]);
  assert.equal(repairing.role, "coder", JSON.stringify(repairing));
  assert.equal(repairing.rotation.round, 1);
  // Evidence of another kind on the subject does not advance the round.
  gdd(root, ["evidence", "record", "--goal", goal, "--subject", "SC-0001", "--kind", "test", "--summary", "t"]);

  const second = gdd(root, ["certify", "run", "--goal", goal, "--json"], NO_GATES);
  assert.match(second.stdout, /^round=2$/m);
  assert.equal(second.round, 2);
  assert.deepEqual(second.rotation.start_rung, { provider: "claude", model: "fable", reasoning: "high" });
  const receipt = JSON.parse(readFileSync(join(root, ".gdd/.certify-last.json"), "utf8"))[`${goal}:${goal}`];
  assert.equal(receipt.round, 2);
  assert.equal(receipt.rotation.start_index, 2);
  const text = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "certify", "run", "--goal", goal]), { encoding: "utf8", env: NO_GATES }).stdout;
  assert.match(text, /^Round: 2$/m);
  assert.match(text, /^Rotation: starts on claude fable high \(rung 2, rotate 0, 2\)$/m);
});

// verifies: B-4aebd342, B-26109b60
test("certify run records a local start rung whole, endpoint and format included, and prints it without a reasoning it does not have", () => {
  const root = workspace();
  gdd(root, ["models", "set", "--role", "certifier", "--rung", "local model=qwen-test format=openai endpoint=http://127.0.0.1:9", "--rung", "codex astra high", "--rotate", "0", "--approved-by", "rodney"]);
  const goal = goalWithReviewer(root);
  const local = { provider: "local", format: "openai", endpoint: "http://127.0.0.1:9", model: "qwen-test" };
  const run = gdd(root, ["certify", "run", "--goal", goal, "--json"], NO_GATES);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.deepEqual(run.rotation.start_rung, local);
  const started = readFileSync(join(root, ".gdd/goals", goal, "events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
    .filter((event) => event.type === "certify.started");
  assert.deepEqual(started.at(-1).payload.rung_planned, local);
  const text = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "certify", "run", "--goal", goal]), { encoding: "utf8", env: NO_GATES }).stdout;
  assert.match(text, /^Rotation: starts on local qwen-test openai http:\/\/127\.0\.0\.1:9 \(rung 0, rotate 0\)$/m);
  assert.doesNotMatch(text, /undefined/);
});

// verifies: B-26109b60
test("certify run with no rotation plans a local first rung whole", () => {
  const root = workspace();
  gdd(root, ["models", "set", "--role", "certifier", "--rung", "local model=qwen-test format=anthropic endpoint=http://127.0.0.1:9/api reasoning=high", "--approved-by", "rodney"]);
  const goal = goalWithReviewer(root);
  assert.equal(gdd(root, ["certify", "run", "--goal", goal, "--json"], NO_GATES).ok, true);
  const started = readFileSync(join(root, ".gdd/goals", goal, "events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
    .filter((event) => event.type === "certify.started");
  assert.deepEqual(started.at(-1).payload.rung_planned, { provider: "local", format: "anthropic", endpoint: "http://127.0.0.1:9/api", model: "qwen-test", reasoning: "high" });
});

// verifies: B-4aebd342
test("certify run records a null rotation when the certifier declares none", () => {
  const root = workspace();
  const goal = goalWithReviewer(root);
  const run = gdd(root, ["certify", "run", "--goal", goal, "--json"], NO_GATES);
  assert.equal(run.round, 1);
  assert.equal(run.rotation, null);
});

// verifies: B-4aebd342
test("certify.sh hands GDD_CERTIFY_ROUND to models resolve, announces the round's start rung, and falls through behind it", () => {
  const root = workspace();
  symlinkSync(processRoot.replace(/[\\/]$/, ""), join(root, ".gdd-controller"), process.platform === "win32" ? "junction" : "dir");
  const home = join(root, "home");
  mkdirSync(home);
  const bin = join(root, "bin");
  mkdirSync(bin);
  const log = join(root, "calls.log");
  // claude is absent; codex answers.
  writeFileSync(join(bin, "codex"), `#!/bin/sh\nprintf '%s\\n' "codex $*" >> "${log.replace(/\\/g, "/")}"\necho "VERDICT: PASS"\n`);
  chmodSync(join(bin, "codex"), 0o755);
  const pathEnv = populateToolBin(bin, ["node", "bash", "sh", "sleep", "tee", "rm"]).join(delimiter);
  helperOnPosix({ root, bin });
  gdd(root, ["models", "set", "--role", "certifier", "--rung", "codex astra high", "--rung", "claude fable high", "--rung", "codex sol high", "--rotate", "0", "--rotate", "1", "--approved-by", "rodney"]);
  const brief = join(root, "brief.md");
  writeFileSync(brief, "Consistency sweep brief: GOAL-2026-09-fixture, batch 1 of 1\n");
  const { GDD_CERTIFY_RUNG_TIMEOUT: _timeout, GDD_CERTIFY_ROUND: _round, ...base } = process.env;
  const run = (env) => spawnSync(windowsGitBash(), [script, brief, root], { encoding: "utf8", env: withPath({ ...base, HOME: home, ...env }, pathEnv) });

  const even = run({ GDD_CERTIFY_ROUND: "2" });
  assert.equal(even.status, 0, even.stderr);
  assert.match(even.stderr, /^certify\.sh: round 2 starts on claude fable high$/m);
  assert.match(even.stderr, /skipping claude fable high: unreachable/);
  // Fall-through continues down the ladder behind the start: sol, then astra.
  assert.match(even.stderr, /^certify\.sh: answered by codex sol high$/m);
  assert.match(even.stderr, /^certify\.sh: not tried: codex astra high/m);

  const odd = run({ GDD_CERTIFY_ROUND: "3" });
  assert.match(odd.stderr, /^certify\.sh: round 3 starts on codex astra high$/m);
  assert.match(odd.stderr, /^certify\.sh: answered by codex astra high$/m);

  const unset = run({});
  assert.doesNotMatch(unset.stderr, /starts on/);
  assert.match(unset.stderr, /^certify\.sh: answered by codex astra high$/m);

  const bad = run({ GDD_CERTIFY_ROUND: "zero" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /models resolve --role certifier (failed|refused)/);
});

// verifies: B-a1eb75bb
test("next reports the role's ladder rotated for the round of the action's subject", () => {
  const root = workspace();
  // A pending decision is a subject evidence never moves, so the same action
  // names it twice and the round is the only thing that changes.
  gdd(root, ["models", "set", "--role", "planner", "--rung", "codex astra medium", "--rung", "claude fable high", "--rung", "grok grok-4.6 high", "--rotate", "0", "--rotate", "1", "--approved-by", "rodney"]);
  const behavior = gdd(root, ["behavior", "capture", "--statement", "Fixture behaviour.", "--applies-to", "test/fixture.ts", "--defect", "fixture defect"]);
  const goal = gdd(root, ["goal", "start", "--title", "Rotate next fixture", "--outcome", "Rounds rotate reviewers", "--success", "the round starts on the rotated rung", ...FIXTURE_NONE, "--from-defect", behavior.behavior_id]).goal_id;
  const asked = gdd(root, ["decide", "request", "--goal", goal, "--question", "Which way?", "--trigger", "material_intent_change", "--option", "left", "--option", "right"]);
  assert.equal(asked.ok, true, JSON.stringify(asked));
  const first = gdd(root, ["next", "--goal", goal]);
  assert.equal(first.action, "correct_decision_proposal", JSON.stringify(first));
  assert.equal(first.role, "planner");
  assert.deepEqual(first.rotation, { round: 1, rotate: [0, 1], start_index: 0, order: [0, 1, 2] });
  assert.deepEqual(describe(first.ladder), ["codex astra", "claude fable", "grok grok-4.6"]);

  const review = gdd(root, ["evidence", "record", "--goal", goal, "--subject", first.node_ids[0], "--kind", "independent_review", "--summary", "r1"]);
  assert.equal(review.ok, true, JSON.stringify(review));
  const second = gdd(root, ["next", "--goal", goal]);
  assert.deepEqual(second.node_ids, first.node_ids);
  assert.deepEqual(second.rotation, { round: 2, rotate: [0, 1], start_index: 1, order: [1, 2, 0] });
  assert.deepEqual(describe(second.ladder), ["claude fable", "grok grok-4.6", "codex astra"]);

  // A role without a rotation carries no rotation key.
  gdd(root, ["models", "set", "--role", "planner", "--rung", "codex astra medium", "--approved-by", "rodney"]);
  const plain = gdd(root, ["next", "--goal", goal]);
  assert.equal("rotation" in plain, false);
  assert.deepEqual(describe(plain.ladder), ["codex astra"]);
});

// verifies: B-a1eb75bb, B-68fdf4ef, B-a9862008
test("next alternates the rotation across a verify, the coder's repair of the finding it raises, and the step after, counting the goal's evidence", () => {
  const root = workspace();
  for (const role of ["advisor", "coder"]) {
    gdd(root, ["models", "set", "--role", role, "--rung", "codex astra medium", "--rung", "claude fable high", "--rotate", "0", "--rotate", "1", "--approved-by", "rodney"]);
  }
  const behavior = gdd(root, ["behavior", "capture", "--statement", "Fixture behaviour.", "--applies-to", "test/fixture.ts", "--defect", "fixture defect"]);
  const goal = gdd(root, ["goal", "start", "--title", "Rotate advisor fixture", "--outcome", "Rounds rotate reviewers", "--success", "the round starts on the rotated rung", ...FIXTURE_NONE, "--from-defect", behavior.behavior_id]).goal_id;
  const work = gdd(root, ["work", "add", "--goal", goal, "--title", "check it", "--kind", "engineering", "--capability", "verify"]);
  assert.equal(work.ok, true, JSON.stringify(work));

  const first = gdd(root, ["next", "--goal", goal]);
  assert.equal(first.role, "advisor", JSON.stringify(first));
  assert.equal(first.rotation.round, 1);
  assert.deepEqual(describe(first.ladder), ["codex astra", "claude fable"]);

  const workId = first.node_ids[0];
  assert.equal(gdd(root, ["work", "start", "--goal", goal, "--node", workId]).ok, true);
  const failed = gdd(root, ["evidence", "record", "--goal", goal, "--subject", workId, "--kind", "independent_review", "--verdict", "fail", "--summary", "r1 found a defect"]);
  assert.equal(failed.ok, true, JSON.stringify(failed));

  // The next step repairs the finding, which has no owner, so it goes to the
  // coder; it names a node no evidence verifies yet, and the round still
  // advances, because it counts the goal's evidence.
  const second = gdd(root, ["next", "--goal", goal]);
  assert.equal(second.role, "coder", JSON.stringify(second));
  assert.equal(second.action, "repair_finding");
  assert.notDeepEqual(second.node_ids, first.node_ids);
  assert.equal(second.rotation.round, 2);
  assert.deepEqual(describe(second.ladder), ["claude fable", "codex astra"]);

  // Evidence on any other node of the goal advances it again.
  gdd(root, ["evidence", "record", "--goal", goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "t"]);
  const third = gdd(root, ["next", "--goal", goal]);
  assert.equal(third.rotation.round, 3);
  assert.deepEqual(describe(third.ladder), ["codex astra", "claude fable"]);
});

// verifies: B-d136f9bd
test("models set refuses a --rung or --rotate given with no value rather than dropping it, and writes nothing", () => {
  const root = workspace();
  gdd(root, ["models", "set", "--role", "certifier", "--rung", "codex a high", "--rung", "claude b high", "--rotate", "1", "--approved-by", "rodney"]);
  const before = readFileSync(join(root, ".gdd/models.json"), "utf8");
  for (const args of [
    ["--rung", "codex a high", "--rotate"],
    ["--rung", "codex a high", "--rotate", "0", "--rotate"],
    ["--rung", "codex a high", "--rung"],
    ["--rung", "--rung", "codex a high"],
  ]) {
    const refused = gdd(root, ["models", "set", "--role", "certifier", ...args, "--approved-by", "rodney"]);
    assert.equal(refused.code, "missing_argument", `${args.join(" ")}: ${JSON.stringify(refused)}`);
    assert.equal(readFileSync(join(root, ".gdd/models.json"), "utf8"), before);
  }
});

// verifies: B-d136f9bd, B-ae82333e
test("models set on a workspace with no models.json writes a whole five-role file the next read accepts", () => {
  for (const role of ["tasker", "coder", "planner", "advisor", "certifier"]) {
    for (const rotate of [["--rotate", "0"], []]) {
      const root = fixtureDir("gdd-rotation-fresh-");
      const set = gdd(root, ["models", "set", "--role", role, "--rung", "codex fixture high", ...rotate, "--approved-by", "rodney"]);
      assert.equal(set.ok, true, JSON.stringify(set));
      const shown = gdd(root, ["models", "show"]);
      assert.equal(shown.ok, true, JSON.stringify(shown));
      assert.deepEqual(Object.keys(shown.models.roles).sort(), ["advisor", "certifier", "coder", "planner", "tasker"]);
      assert.deepEqual(shown.models.roles[role], [{ provider: "codex", model: "fixture", reasoning: "high" }]);
      assert.equal(gdd(root, ["models", "set", "--role", "coder", "--rung", "codex fixture high", "--approved-by", "rodney"]).ok, true);
    }
  }
});

// verifies: B-ae82333e
test("a models.json already missing a role is refused by models set and resolve, and init leaves it as it is", () => {
  const root = fixtureDir("gdd-rotation-partial-");
  mkdirSync(join(root, ".gdd"), { recursive: true });
  const partial = JSON.stringify({ schema_version: "1.0", roles: { certifier: [{ provider: "codex", model: "fixture", reasoning: "high" }] } });
  writeFileSync(join(root, ".gdd/models.json"), partial);
  const set = gdd(root, ["models", "set", "--role", "certifier", "--rung", "codex other high", "--approved-by", "rodney"]);
  assert.equal(set.code, "malformed_models", JSON.stringify(set));
  assert.equal(gdd(root, ["models", "resolve", "--role", "certifier"]).code, "malformed_models");
  const init = gdd(root, ["init"]);
  assert.equal(init.ok, true, JSON.stringify(init));
  assert.equal(init.changes.includes("+.gdd/models.json"), false, JSON.stringify(init.changes));
  assert.equal(readFileSync(join(root, ".gdd/models.json"), "utf8"), partial);
});
