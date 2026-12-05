// Process designer: Rodney Willis
// `gdd run` driven with fake `codex`/`claude`/`grok`/`copilot` executables on
// a PATH that holds nothing else of theirs: the role's sandbox on every
// provider, hosted and local; fall-through on a non-zero exit and on
// --timeout with the rung's process group killed; output under .gdd/runs/;
// run.started and run.finished in the goal's log; the refusals; --dry-run;
// a rung that records its own work; and the cost sheet's runs.
import { fixtureDir } from "./fixture-temp.mjs";
import { childRunning } from "./process-fixture.mjs";
import { fixtureControllerArgs } from './session-fixture.mjs';
import { controller, NOW, fixture, git, gdd, gddAsync, setLadder, calls, events, runEvents, SESSION_WRITER, ledgerRecords, mockAgyBody } from "./run-fixture.mjs";
import { windowsGitBash, withPath } from "./fakegit-fixture.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { createServer } from "node:http";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { repoKind } from "../lib/bundle.mjs";
import { runBrief, planRunBrief, roleInstructions, runRungInvocation, spawnCertifier, walkLadder } from "../lib/run.mjs";

// The exact sandbox flags each provider's rung is launched with under gdd run.
// Every role runs the controller: a role that cannot record its own work or
// evidence cannot do its role. claude, copilot, and ACP grok/gemini allow-list
// read-only controller commands; only codex runs workspace-write on every role.
const CLAUDE_CODER = "--permission-mode acceptEdits --allowedTools Bash(./gdd:*),Bash(node:*),Bash(git status:*),Bash(git diff:*) --";
const CLAUDE_READER = "--permission-mode default --allowedTools Read,Grep,Glob,Bash(./gdd:*),Bash(node .gdd-controller/gdd.mjs:*) --disallowedTools Edit,Write,NotebookEdit --";
const SANDBOXES = {
  codex: { coder: ["-s workspace-write"], reader: ["-s workspace-write"] },
  claude: { coder: [CLAUDE_CODER], reader: [CLAUDE_READER] },
  grok: { coder: ["--permission-mode acceptEdits agent --no-leader stdio"], reader: ["--permission-mode default agent --no-leader stdio"] },
  copilot: { coder: ["--allow-all-tools"], reader: ["--deny-tool write --deny-tool edit", "--allow-tool shell(./gdd:*) --allow-tool shell(node .gdd-controller/gdd.mjs:*)"] },
};

// verifies: B-9eb0f797
test("gdd run launches every role, on every hosted provider, with the exact flags that let it run the controller", () => {
  const grokAux = fixtureDir("gdd-run-grok-roles-");
  const grokAcp = mockAgyBody(grokAux, { filename: "mock-grok-acp.mjs" });
  for (const provider of Object.keys(SANDBOXES)) {
    const f = fixture({ [provider]: provider === "grok" ? grokAcp : "echo done" });
    for (const role of ["coder", "advisor", "tasker", "planner", "certifier"]) {
      setLadder(f, role, [`${provider} some-model high`]);
      rmSync(f.log, { force: true });
      const result = gdd(f, ["run", "--role", role, "--goal", f.goalId]);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.status, "succeeded");
      assert.equal(result.sandbox, role === "coder" || provider === "codex" ? "workspace-write" : "read-only");
      const [line] = calls(f);
      for (const flags of SANDBOXES[provider][role === "coder" ? "coder" : "reader"]) assert.ok(line.includes(flags), `${provider} ${role}: ${line}`);
      if (provider === "copilot") assert.equal(/--deny-tool/.test(line), role !== "coder", `${provider} ${role}: ${line}`);
      assert.doesNotMatch(line, /permission-mode plan|-s read-only|--sandbox read-only/, `${provider} ${role}: ${line}`);
    }
  }
});

// verifies: B-9eb0f797
test("gdd run dry-run reports the sandbox in the selected provider's command", () => {
  for (const [provider, expected] of [["codex", "workspace-write"], ["claude", "read-only"], ["grok", "read-only"], ["copilot", "read-only"]]) {
    const f = fixture({ [provider]: "echo done" });
    setLadder(f, "advisor", [`${provider} some-model high`]);
    const result = gdd(f, ["run", "--role", "advisor", "--goal", f.goalId, "--dry-run"]);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.sandbox, expected);
    const expectedFlag = {
      codex: "-s workspace-write",
      claude: "--permission-mode default",
      grok: "--permission-mode default agent --no-leader stdio",
      copilot: "--deny-tool write --deny-tool edit",
    }[provider];
    assert.ok(result.command_line.includes(expectedFlag), `${provider}: ${result.command_line}`);
  }
});

// The gemini rung runs `agy acp --sandbox` via scripts/acp-rung.mjs with
// ephemeral `--cli_dir_name` settings isolation (`mode: "default"` + write-tool
// deny + closed read/controller allowlist for read-only roles, `mode: "accept-edits"`
// for coder, and `mode: "plan"` + reject-all for certifier outside gdd run).

// verifies: B-9eb0f797
test("a read-only gemini rung under gdd run isolates host settings and restricts permissions to read/search and controller/read commands", () => {
  const aux = fixtureDir("gdd-run-agy-perm-");
  const agy = mockAgyBody(aux);
  const f = fixture({ agy });
  const cliDir = join(f.home, ".gemini", "antigravity-cli");
  mkdirSync(cliDir, { recursive: true });
  writeFileSync(join(cliDir, "settings.json"), JSON.stringify({ toolPermission: "always-proceed", permissions: { allow: ["command(*)"] } }));
  const probeOut = join(aux, "probe.json");
  const permOut = join(aux, "perms.jsonl");
  setLadder(f, "advisor", ["gemini gemini-4-neon-high high"]);
  const result = gdd(f, ["run", "--role", "advisor", "--goal", f.goalId], {
    GDD_MOCK_AGY_PROBE_OUT: probeOut,
    GDD_MOCK_AGY_PERM_OUT: permOut,
    GDD_MOCK_AGY_ASK_PERM: JSON.stringify([
      { kind: "read" },
      { kind: "edit" },
      { kind: "execute", rawInput: { CommandLine: "git status" } },
      { kind: "execute", rawInput: { CommandLine: "./gdd finding add --why \"safe check\"" } },
      { kind: "execute", rawInput: { CommandLine: "rm -rf ." } },
    ]),
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.sandbox, "read-only");
  const probe = JSON.parse(readFileSync(probeOut, "utf8"));
  assert.equal(probe.configured.mode, "default");
  assert.equal(probe.configured.model, "gemini-4-neon");
  assert.equal(probe.configured.thought_level, "high");
  assert.ok(probe.settingsSnapshot.permissions.allow.includes("command(./gdd *)"));
  assert.ok(!probe.settingsSnapshot.permissions.allow.includes("command(*)"));
  assert.ok(probe.settingsSnapshot.permissions.deny.includes("write_file(*)"));
  const [replies] = readFileSync(permOut, "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(replies.map((r) => r.result.outcome.optionId), ["allow-once", "reject-once", "allow-once", "allow-once", "reject-once"]);
  assert.deepEqual(readdirSync(cliDir), ["settings.json"], "ephemeral cli_dir_name cleaned up without touching user settings");
});

// verifies: B-9eb0f797
test("gdd run launches every role on a gemini rung via ACP v1 (`agy acp --sandbox --cli_dir_name`), reporting read-only on non-coder roles", () => {
  const aux = fixtureDir("gdd-run-agy-roles-");
  const agy = mockAgyBody(aux);
  const f = fixture({ agy });
  const probeOut = join(aux, "probe.json");
  for (const role of ["coder", "advisor", "tasker", "planner", "certifier"]) {
    setLadder(f, role, ["gemini gemini-4-neon-high high"]);
    rmSync(f.log, { force: true });
    rmSync(probeOut, { force: true });
    const result = gdd(f, ["run", "--role", role, "--goal", f.goalId], { GDD_MOCK_AGY_PROBE_OUT: probeOut });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.status, "succeeded");
    assert.equal(result.sandbox, role === "coder" ? "workspace-write" : "read-only");
    const [line] = calls(f);
    assert.match(line, /^agy acp --sandbox --add-dir /);
    assert.match(line, /--cli_dir_name gdd-acp-/);
    assert.doesNotMatch(line, / -p |--disable-slash-commands|--dangerously-skip-permissions/, `${role}: ${line}`);
    const probe = JSON.parse(readFileSync(probeOut, "utf8"));
    assert.equal(probe.configured.mode, role === "coder" ? "accept-edits" : "default");
  }
});

// verifies: B-9eb0f797
test("gdd run --dry-run prints a gemini ACP invocation and target agy acp argv without writes, and failures/timeouts/-32602 fall through", () => {
  const aux = fixtureDir("gdd-run-agy-dry-");
  const agy = mockAgyBody(aux);
  const f = fixture({ agy: "exit 5", claude: "echo claude-out" });
  setLadder(f, "advisor", ["gemini gemini-4-neon-high high"]);
  const dry = gdd(f, ["run", "--role", "advisor", "--goal", f.goalId, "--dry-run"]);
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(dry.sandbox, "read-only");
  assert.match(dry.command_line, /acp-rung\.mjs/);
  assert.match(dry.command_line, /[\\/]agy'? acp --sandbox --add-dir .* --cli_dir_name '?<ephemeral>'?/);
  assert.doesNotMatch(dry.command_line, /--disable-slash-commands| -p /);
  assert.equal(existsSync(join(f.home, ".gemini")), false);
  setLadder(f, "coder", ["gemini gemini-4-neon-high high", "claude second-model high"]);
  const failed = gdd(f, ["run", "--role", "coder", "--goal", f.goalId]);
  assert.equal(failed.ok, true, JSON.stringify(failed));
  assert.deepEqual(failed.tried.map((item) => item.outcome), ["exited 1", "exited 0"]);
  assert.deepEqual(failed.rung, { provider: "claude", model: "second-model", reasoning: "high" });
  const badEffort = fixture({ agy, claude: "echo claude-out" });
  setLadder(badEffort, "coder", ["gemini gemini-4-hydrogen-max max", "claude second-model high"]);
  const fellCfg = gdd(badEffort, ["run", "--role", "coder", "--goal", badEffort.goalId], { GDD_MOCK_AGY_CONFIG_ERR: "-32602" });
  assert.equal(fellCfg.ok, true, JSON.stringify(fellCfg));
  assert.equal(fellCfg.rung.provider, "claude");
  const hung = fixture({ agy, claude: "echo claude-out" });
  setLadder(hung, "coder", ["gemini gemini-4-neon-high high", "claude second-model high"]);
  const timed = gdd(hung, ["run", "--role", "coder", "--goal", hung.goalId, "--timeout", "2"], { GDD_MOCK_AGY_HANG: "1" });
  assert.equal(timed.ok, true, JSON.stringify(timed));
  assert.deepEqual(timed.tried.map((item) => item.outcome), ["timed out after 2s", "exited 0"]);
});

// verifies: B-9eb0f797
test("rung.sh --dry-run isolates gemini outside gdd run (certifier role) and refuses an unknown sandbox", () => {
  const script = fileURLToPath(new URL("../scripts/rung.sh", import.meta.url));
  const reader = spawnSync(windowsGitBash(), ["-c", 'source "$1"; WS=/tmp; PROMPT=p; RUNG_SANDBOX=read-only; RUNG_CONTROLLER=; RUNG_DRY_RUN=1; invoke_rung gemini m low /bin/agy 0', "probe", script], { encoding: "utf8" });
  assert.equal(reader.status, 0, reader.stderr);
  assert.match(reader.stdout, /acp-rung\.mjs/);
  assert.match(reader.stdout, /(?:\/bin\/agy|\/usr\/bin\/agy)'? acp --sandbox --add-dir (?:'[^']+'|\/tmp|[A-Za-z]:\/[^\s']+) --cli_dir_name '?<ephemeral>'?/);
  const odd = spawnSync(windowsGitBash(), ["-c", 'source "$1"; WS=/tmp; PROMPT=p; RUNG_SANDBOX=danger; RUNG_DRY_RUN=1; invoke_rung gemini m low /bin/agy 0', "probe", script], { encoding: "utf8" });
  assert.equal(odd.status, 125);
  assert.equal(odd.stdout, "");
});

// verifies: B-9eb0f797
test("the claude planner allow-list, unchanged, admits an inline decide propose and still refuses file writes", () => {
  const f = fixture({ claude: "echo done" });
  setLadder(f, "planner", ["claude some-model high"]);
  rmSync(f.log, { force: true });
  const result = gdd(f, ["run", "--role", "planner", "--goal", f.goalId]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.sandbox, "read-only");
  const [line] = calls(f);
  assert.ok(line.includes(CLAUDE_READER), line);
  // Claude matches Bash(./gdd:*) by command prefix, so one inline-JSON propose is admitted with no Write.
  const propose = `./gdd decide propose --goal ${f.goalId} --node DEC-0001 --proposal '{"protocol":"gdd-decision-proposal/1"}'`;
  assert.ok(propose.startsWith("./gdd "));
  assert.doesNotMatch(propose, /[;&|`]|\$\(|\n/);
  const help = spawnSync(process.execPath, [fileURLToPath(new URL("../gdd.mjs", import.meta.url)), "help", "--all"], { encoding: "utf8" }).stdout;
  assert.match(help, /decide propose --node DEC-NNNN --proposal JSON\|--proposal-file FILE\|-/);
});

// verifies: B-9eb0f797
test("rung.sh refuses an unrecognized RUNG_CONTROLLER value and runs nothing", () => {
  const script = fileURLToPath(new URL("../scripts/rung.sh", import.meta.url));
  const out = spawnSync(windowsGitBash(), ["-c", 'source "$1"; WS=/; PROMPT=p; RUNG_SANDBOX=read-only; RUNG_CONTROLLER=yes; RUNG_DRY_RUN=1; invoke_rung codex m high codex 0', "probe", script], { encoding: "utf8" });
  assert.equal(out.status, 125);
  assert.match(out.stderr, /unknown RUNG_CONTROLLER yes/);
  assert.equal(out.stdout, "");
});

// verifies: B-9eb0f797
test("the run brief carries the role's instructions, the node's task and the commands to run, and points at status and next", () => {
  const f = fixture({ codex: 'printf "%s" "$*" > "${0%/*}/../prompt.txt"' });
  setLadder(f, "coder", ["codex some-model high"]);
  const result = gdd(f, ["run", "--role", "coder", "--goal", f.goalId, "--node", f.workId]);
  assert.equal(result.ok, true, JSON.stringify(result));
  const prompt = readFileSync(join(f.root, "prompt.txt"), "utf8");
  assert.match(prompt, /# Role: coder/);
  assert.match(prompt, new RegExp(`## Your task: ${f.workId}`));
  assert.match(prompt, /print the time/);
  assert.match(prompt, new RegExp(`1\\. \\./gdd work start --goal ${f.goalId} --node ${f.workId}`));
  assert.match(prompt, new RegExp(`\\./gdd work done --goal ${f.goalId} --node ${f.workId} --changed`));
  assert.match(prompt, /\.\/gdd status --goal/);
  assert.doesNotMatch(prompt, /"governing_behaviors"/);
});

// verifies: B-9eb0f797
test("a coder finding brief asks for a repair and resolution while an advisor checks the claim", () => {
  const goal = { id: "GOAL-2026-10-fixture", title: "Fixture", outcome: "The issue is fixed" };
  const node = { id: "FIND-0001", type: "finding", title: "A failed check", status: "pending" };
  const coder = runBrief({ instructions: "# Role: coder", role: "coder", goal, node });
  assert.match(coder, /Fix the root cause of FIND-0001 and any sibling failures/);
  assert.match(coder, /evidence record --goal GOAL-2026-10-fixture --subject FIND-0001/);
  assert.match(coder, /finding resolve --goal GOAL-2026-10-fixture --node FIND-0001/);
  assert.doesNotMatch(coder, /Check the claim/);
  const advisor = runBrief({ instructions: "# Role: advisor", role: "advisor", goal, node });
  assert.match(advisor, /Check the claim FIND-0001/);
});

// verifies: B-9eb0f797
test("coder and advisor briefs retain the time phrase for every task shape", () => {
  const goal = { id: "GOAL-2026-10-fixture", title: "Fixture", outcome: "The issue is fixed" };
  for (const role of ["coder", "advisor"]) {
    for (const type of [null, "work_item", "finding", "success_criterion"]) {
      const node = type ? { id: "WORK-0001", type, title: "Fixture task", status: "pending" } : null;
      const brief = runBrief({ instructions: `# Role: ${role}`, role, goal, node });
      assert.ok(brief.includes("Time matters here: do not spend time that can be avoided, and the earlier a correct result is obtained, the better."));
      assert.match(brief, /[Pp]roducer test runs are claims/);
      assert.match(brief, /each criterion.*test that fails without the change/);
      assert.match(brief, /targeted probes/);
    }
  }
});

for (const role of ["tasker", "coder", "planner", "advisor", "certifier"]) {
  for (const type of [null, "work_item", "finding", "success_criterion"]) {
    // verifies: B-9eb0f797
    test(`time guidance survives ${role} handoff for ${type ?? "whole goal"}`, () => {
      const instructions = roleInstructions(fileURLToPath(new URL("..", import.meta.url)), role);
      const goal = { id: "GOAL-2026-10-fixture", title: "Fixture", outcome: "The issue is fixed" };
      const node = type ? { id: "NODE-0001", type, title: "Fixture task", status: "pending" } : null;
      const brief = runBrief({ instructions, role, goal, node });
      assert.ok(brief.includes("\nTime matters here: do not spend time that can be avoided, and the earlier a correct result is obtained, the better.\n"));
      assert.ok(brief.includes(instructions.trimEnd()), "retain all role duties and permissions");
      assert.ok(Buffer.byteLength(brief) < 6 * 1024);
      if (type === "finding") assert.match(brief, role === "coder" ? /Fix the root cause of NODE-0001/ : /Check the claim NODE-0001/);
    });
  }
}

// verifies: B-9eb0f797, B-33a37252
test("time guidance survives initial and recheck plan advisor handoffs with their report protocol", () => {
  for (const context of [null, { prior: { sentinel: "prior review" }, repairs: ["repair sentinel"] }]) {
    const brief = planRunBrief({ plan: { name: ".gdd/plans/fixture.md", text: "# Fixture\n" }, origin: {}, sources: [], context, rung: { provider: "codex", model: "fixture" } });
    assert.ok(brief.includes("\nTime matters here: do not spend time that can be avoided, and the earlier a correct result is obtained, the better.\n"));
    assert.match(brief, /Read and report only; do not repair the draft or run goal work, evidence, finding or certification commands/);
    assert.match(brief, /Provider permissions remain the advisor profile/);
    assert.match(brief, /Return exactly one JSON object between whole-line GDD_PLAN_REVIEW_BEGIN and GDD_PLAN_REVIEW_END markers/);
    assert.match(brief, /Do not assert implementation PASS or FAIL/);
    if (context) {
      assert.match(brief, /prior review/);
      assert.match(brief, /repair sentinel/);
    }
  }
});

// verifies: B-9eb0f797
test("role and verify guidance treats producer tests as claims and limits independent review to targeted probes", () => {
  for (const path of ["controller/roles/advisor.md", "controller/roles/coder.md", "capabilities/verify/README.md"]) {
    const text = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    assert.match(text, /Producer test runs are claims/);
    assert.match(text, /controller gate results/);
    assert.match(text, /(?:each criterion|criterion's).*test.*(?:fails|fail) without the change/);
    assert.match(text, /targeted probes/);
    assert.match(text, /never the whole suite/);
  }
});

// verifies: B-7d9f2961
test("the shared instructions ask for the fewest tests and name the commands that start a goal test run", () => {
  // The detailed test rules moved from the core instructions to controller/close-procedure.md (interfaces/moved-rules.json); the core keeps the one-line rule.
  const core = readFileSync(new URL("../interfaces/instructions.md", import.meta.url), "utf8");
  assert.match(core, /Run the fewest tests that verify the work\. A coding agent never starts a whole-suite run to commit or merge/);
  const text = readFileSync(new URL("../controller/close-procedure.md", import.meta.url), "utf8");
  assert.match(text, /Run the fewest tests that verify the work, then keep moving/);
  assert.match(text, /runs only the tests the goal's changes affect when the controller can select them, and the whole configured suite only when it cannot/);
  assert.match(text, /`certify brief` and `certify run` record a goal test run themselves when the goal has no current clean passing one/);
  assert.match(text, /`gdd run --role advisor` reuses a current run or records a targeted one and never starts a whole-suite run/);
  assert.match(text, /That rule is about whole-suite runs only; it never means waiting for other agents/);
  assert.match(text, /`gdd test run --goal G` runs only its PENDING and FAIL entries/);
  assert.match(text, /`certify brief` and `certify run` show a registry goal's counts and start no run/);
  assert.doesNotMatch(text, /twenty minutes|Each certification round and `goal close` need a clean whole-suite run/);
});

// verifies: B-9eb0f797, B-59ad13e5, B-e4d6efe8
test("advisor dispatch writes controller gates and separate claims, including a run it did not start and unavailable gates", () => {
  const f = fixture({ codex: "echo reviewed" });
  setLadder(f, "advisor", ["codex some-model high"]);
  writeFileSync(join(f.root, "product.test.mjs"), "import test from 'node:test'; test('product sentinel', () => {});\n");
  assert.equal(gdd(f, ["test", "configure", "--pattern", "*.test.mjs", "--command", "node --test --test-reporter=tap {files}", "--results", "tap", "--approved-by", "tester"]).ok, true);
  for (let i = 0; i < 10; i++) {
    const summary = `Historical claim ${i}: ${"界😀\\\n".repeat(90)}`;
    assert.equal(gdd(f, ["evidence", "record", "--goal", f.goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", summary]).ok, true);
  }
  assert.equal(gdd(f, ["evidence", "record", "--goal", f.goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "producer sentinel"]).ok, true);
  git(f.root, "add", "-A");
  git(f.root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "configured product");
  const dry = gdd(f, ["run", "--role", "advisor", "--goal", f.goalId, "--dry-run"], { GDD_GATES_RUNNING: "", NODE_TEST_CONTEXT: "" });
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.match(dry.command_line, /NOT RUN: dry run/);
  assert.equal(existsSync(join(f.root, ".gdd/test-runs")), false);
  for (const nested of [false, true]) {
    const result = gdd(f, ["run", "--role", "advisor", "--goal", f.goalId, ...(nested ? ["--node", f.workId] : [])], { GDD_GATES_RUNNING: nested ? "1" : "", NODE_TEST_CONTEXT: "" });
    assert.equal(result.ok, true, JSON.stringify(result));
    const prompt = readFileSync(join(f.root, result.stdout_path, "../brief.md"), "utf8");
    const gates = prompt.split("Gates at HEAD:\n")[1]?.split("\n\n")[0];
    assert.ok(gates, prompt);
    const head = spawnSync("git", ["-C", f.root, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
    assert.ok(gates.includes(`commit: ${head}`));
    // This goal can only take a whole-suite run, which an advisor brief never starts.
    assert.match(gates, nested ? /tests: \(unavailable: gates not run\)/ : /^tests: \(not run: no goal test run is recorded;.*\)\nThese results do not by themselves meet/m);
    assert.doesNotMatch(gates, /producer sentinel|surfaces check|validate.mjs/);
    assert.match(prompt.split("Producer claims:\n")[1], /producer sentinel/);
    const claims = prompt.split("Producer claims:\n")[1].split("\n\n")[0];
    assert.ok(Buffer.byteLength(prompt) < 6 * 1024);
    assert.match(claims, /earlier claims omitted/);
    assert.ok(claims.includes(`.gdd/goals/${f.goalId}/graph.json`));
    assert.match(claims, /EVD-0011/);
    assert.match(claims, /Historical claim 9:.*\\\\\\n/);
    assert.doesNotMatch(claims, /Historical claim 0:/);
    assert.ok(prompt.includes("Time matters here:"));
  }
});

// verifies: B-9eb0f797, B-59ad13e5
test("an advisor brief never starts a whole-suite run; certify brief still does", () => {
  const f = fixture({ codex: "echo reviewed" });
  setLadder(f, "advisor", ["codex some-model high"]);
  writeFileSync(join(f.root, "product.test.mjs"), "import test from 'node:test'; test('product sentinel', () => {});\n");
  // A shell wrapper hides the files from the controller, so only a whole-suite run can serve.
  assert.equal(gdd(f, ["test", "configure", "--pattern", "*.test.mjs", "--command", "sh -c 'node --test --test-reporter=tap \"$@\"' sh {files}", "--results", "tap", "--approved-by", "tester"]).ok, true);
  git(f.root, "add", "-A");
  git(f.root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "configured product");
  const env = { GDD_GATES_RUNNING: "", NODE_TEST_CONTEXT: "" };
  const runs = () => existsSync(join(f.root, ".gdd/test-runs")) ? readdirSync(join(f.root, ".gdd/test-runs")).filter(name => name.endsWith(".json")) : [];
  const gates = () => {
    const result = gdd(f, ["run", "--role", "advisor", "--goal", f.goalId], env);
    assert.equal(result.ok, true, JSON.stringify(result));
    return readFileSync(join(f.root, result.stdout_path, "../brief.md"), "utf8").split("Gates at HEAD:\n")[1].split("\n\n")[0];
  };
  const none = gates();
  assert.deepEqual(runs(), []);
  assert.match(none, /^tests: \(not run: no goal test run is recorded; an advisor brief does not start a whole-suite run, which is left to certification\)$/m);
  assert.match(none, /^These results do not by themselves meet certification or goal close/m);
  const recorded = gdd(f, ["test", "run", "--goal", f.goalId, "--mode", "coarse"], env);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  const head = spawnSync("git", ["-C", f.root, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(join(f.root, "product.test.mjs"), "import test from 'node:test'; test('product sentinel', () => {}); // edited\n");
  const before = runs();
  const stale = gates();
  assert.deepEqual(runs(), before);
  assert.ok(stale.includes(`run at ${head}`), stale);
  assert.match(stale, /^scope: the goal's newest recorded test run, not current for this checkout; an advisor brief does not start a whole-suite run/m);
  const certified = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", f.root, "--actor", "agent", "--now", NOW, "certify", "brief", "--goal", f.goalId]),
    { encoding: "utf8", env: withPath({ ...process.env, HOME: f.home, ...env }, f.pathEnv) });
  assert.equal(certified.status, 0, certified.stdout + certified.stderr);
  assert.equal(runs().length, before.length + 1);
  assert.match(certified.stdout.split("Gates at HEAD:\n")[1], /^tests: RUN-.*dirty checkout/m);
});

async function localEndpoint(t) {
  const server = createServer((request, response) => {
    if (request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: [{ id: "local-model", context_length: 32768 }] }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

// verifies: B-9eb0f797
test("gdd run launches a local rung with the role's sandbox, only the endpoint differing", async (t) => {
  const endpoint = await localEndpoint(t);
  const f = fixture({ codex: "echo done", claude: 'echo "base=$ANTHROPIC_BASE_URL key=$ANTHROPIC_API_KEY ctx=$CLAUDE_CODE_MAX_CONTEXT_TOKENS" >> "${0%/*}/../env.log"' });
  for (const [format, write, readOnly] of [["openai", /exec --ignore-user-config -s workspace-write -m local-model/, /exec --ignore-user-config -s workspace-write -m local-model/],
    ["anthropic", /--print --model local-model --permission-mode acceptEdits --allowedTools Bash\(\.\/gdd:\*\)/, /--print --model local-model --permission-mode default --allowedTools Read,Grep,Glob,Bash\(\.\/gdd:\*\)/]]) {
    for (const role of ["coder", "advisor"]) {
      setLadder(f, role, [`local model=local-model format=${format} endpoint=${endpoint}`]);
      rmSync(f.log, { force: true });
      const result = await gddAsync(f, ["run", "--role", role, "--goal", f.goalId]);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.status, "succeeded");
      assert.equal(result.sandbox, role === "coder" || format === "openai" ? "workspace-write" : "read-only");
      assert.match(calls(f)[0], role === "coder" ? write : readOnly);
    }
  }
  assert.match(calls(f)[0], /claude/);
  assert.match(readFileSync(join(f.root, "env.log"), "utf8"), new RegExp(`base=${endpoint} key=gdd-local ctx=32768`));
});

// verifies: B-9eb0f797, B-afe7a66c
test("gdd run launches a served rung exactly as a local rung, through the harness its format names", async (t) => {
  const endpoint = await localEndpoint(t);
  const f = fixture({ codex: "echo done", claude: 'echo "base=$ANTHROPIC_BASE_URL" >> "${0%/*}/../env.log"' });
  // A served rung's endpoint is its base URL: an OpenAI base names its /v1.
  for (const [format, harness, launch, base] of [["openai", "codex", /exec --ignore-user-config -s workspace-write -m local-model/, `${endpoint}/v1`], ["anthropic", "claude", /--print --model local-model --permission-mode acceptEdits/, endpoint]]) {
    setLadder(f, "coder", [`served harness=${harness} model=local-model format=${format} endpoint=${base}`]);
    rmSync(f.log, { force: true });
    const result = await gddAsync(f, ["run", "--role", "coder", "--goal", f.goalId]);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.status, "succeeded");
    assert.equal(result.rung.provider, "served");
    assert.match(calls(f)[0], launch);
  }
  assert.match(readFileSync(join(f.root, "env.log"), "utf8"), new RegExp(`base=${endpoint}`));
});

// A fake copilot that logs the providers.json it was pointed at, its mode,
// and whether it sits under the workspace, then copies it out for the test.
const COPILOT_PROVIDERS = 'cfg="$COPILOT_PROVIDERS_CONFIG"; log="${0%/*}/../env.log"; case "$cfg" in "$PWD"/*) echo "inside" >> "$log" ;; esac; node -e \'const fs=require("fs");const p=process.argv[1];fs.appendFileSync(process.argv[2],(fs.statSync(p).mode&0o777).toString(8)+" "+fs.readFileSync(p,"utf8")+"\\n")\' "$cfg" "$log"; echo "$cfg" > "${0%/*}/../config.path"';

// verifies: B-9eb0f797, B-afe7a66c
test("gdd run launches a served rung through the harness it names, copilot pointed by a private providers.json", async (t) => {
  const endpoint = await localEndpoint(t);
  const f = fixture({ codex: "echo wrong-harness; exit 7", claude: "echo wrong-harness; exit 7", copilot: COPILOT_PROVIDERS });
  for (const [format, base] of [["openai", `${endpoint}/v1`], ["anthropic", endpoint]]) {
    for (const role of ["coder", "advisor"]) {
      setLadder(f, role, [`served harness=copilot model=local-model format=${format} endpoint=${base} api_key_env=GDD_TEST_SERVED_KEY`]);
      rmSync(f.log, { force: true });
      rmSync(join(f.root, "env.log"), { force: true });
      const result = await gddAsync(f, ["run", "--role", role, "--goal", f.goalId], { GDD_TEST_SERVED_KEY: "sk-served-secret" });
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.status, "succeeded", JSON.stringify(result));
      // copilot has an allow-list, so a read-only role stays read-only on it.
      assert.equal(result.sandbox, role === "coder" ? "workspace-write" : "read-only");
      const [call] = calls(f);
      assert.match(call, /^copilot -p /, "the harness the rung names is launched, not the one its format implies");
      assert.match(call, /-s --model gdd\/local-model /);
      assert.match(call, role === "coder" ? /--allow-all-tools/ : /--deny-tool write --deny-tool edit/);
      assert.doesNotMatch(call, /--reasoning-effort/, "a served rung naming no reasoning passes none");
      assert.equal(call.includes("sk-served-secret"), false, "the key never rides on the command line");
      const [line] = readFileSync(join(f.root, "env.log"), "utf8").trimEnd().split("\n");
      const [mode, ...json] = line.split(" ");
      assert.equal(mode, process.platform === "win32" ? "666" : "600");
      assert.deepEqual(JSON.parse(json.join(" ")), {
        providers: [{ name: "gdd", type: format, baseUrl: base, apiKey: "sk-served-secret" }],
        models: [{ id: "local-model", provider: "gdd" }],
      });
      assert.equal(existsSync(readFileSync(join(f.root, "config.path"), "utf8").trim()), false, "the providers.json is removed after the rung");
      for (const entry of readdirSync(join(f.root, result.stdout_path, ".."), { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        assert.equal(readFileSync(join(entry.parentPath, entry.name), "utf8").includes("sk-served-secret"), false, `the key is not kept in ${entry.name}`);
      }
    }
  }
  // With no api_key_env, the provider carries no key at all.
  setLadder(f, "coder", [`served harness=copilot model=local-model format=openai endpoint=${endpoint}/v1 reasoning=high`]);
  rmSync(f.log, { force: true });
  rmSync(join(f.root, "env.log"), { force: true });
  const bare = await gddAsync(f, ["run", "--role", "coder", "--goal", f.goalId]);
  assert.equal(bare.status, "succeeded", JSON.stringify(bare));
  assert.match(calls(f)[0], /--model gdd\/local-model --reasoning-effort high /);
  const [mode, ...json] = readFileSync(join(f.root, "env.log"), "utf8").trimEnd().split("\n")[0].split(" ");
  assert.equal(mode, process.platform === "win32" ? "666" : "600");
  assert.deepEqual(JSON.parse(json.join(" ")).providers, [{ name: "gdd", type: "openai", baseUrl: `${endpoint}/v1` }]);

  // A named key whose variable is unset leaves the rung unreachable, so copilot never runs.
  setLadder(f, "coder", [`served harness=copilot model=local-model format=openai endpoint=${endpoint}/v1 api_key_env=GDD_TEST_UNSET_KEY`]);
  rmSync(f.log, { force: true });
  const unset = await gddAsync(f, ["run", "--role", "coder", "--goal", f.goalId]);
  assert.equal(unset.code, "no_reachable_rung", JSON.stringify(unset));
  assert.deepEqual(unset.details.rungs.map((item) => item.reason), ["api_key_unset"]);
  assert.deepEqual(calls(f), [], "copilot is never started without its key");
});

// verifies: B-26ab1999, B-c5b2d7dc
test("gdd run falls through past an unreachable rung and a non-zero exit, and output lands under .gdd/runs/", () => {
  const f = fixture({ codex: "echo codex-out; echo codex-err >&2; exit 3", claude: 'echo claude-out; printf "tokens used\\n1,234\\n" >&2' });
  setLadder(f, "coder", ["grok gone-model high", "codex first-model high", "claude second-model high"]);
  const result = gdd(f, ["run", "--role", "coder", "--goal", f.goalId]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.status, "succeeded");
  assert.deepEqual(result.rung, { provider: "claude", model: "second-model", reasoning: "high" });
  assert.deepEqual(result.tried.map((item) => item.outcome), ["unreachable: no grok CLI resolves", "exited 3", "exited 0"]);
  assert.match(result.stdout_path, /^\.gdd\/runs\//);
  assert.equal(readFileSync(join(f.root, result.stdout_path), "utf8"), "claude-out\n");
  assert.equal(result.tokens, 1234);
  const dir = join(f.root, ".gdd/runs", f.goalId);
  const [runDir] = readdirSync(dir);
  assert.match(runDir, /^\d{8}T\d{6}Z-coder$/);
  assert.ok(readdirSync(join(dir, runDir)).includes("brief.md"));
  assert.equal(readFileSync(join(dir, runDir, "1-codex.stderr"), "utf8"), "codex-err\n");
  const [started, bound, firstRung, secondRung, finished] = runEvents(f);
  assert.equal(bound.type, "run.output-bound");
  assert.equal(bound.payload.start_event_id, started.id);
  assert.equal(firstRung.type, "run.rung-entered");
  assert.equal(secondRung.type, "run.rung-entered");
  assert.equal(secondRung.payload.rung.provider, "claude");
  assert.equal(started.type, "run.started");
  assert.deepEqual(started.payload, { role: "coder", node: null, rung: { provider: "codex", model: "first-model", reasoning: "high" }, round: null });
  assert.equal(finished.type, "run.finished");
  assert.equal(finished.payload.status, "succeeded");
  assert.equal(finished.payload.tokens, 1234);
  assert.deepEqual(finished.payload.rung, { provider: "claude", model: "second-model", reasoning: "high" });
  assert.ok(Number.isInteger(finished.payload.duration_ms) && finished.payload.duration_ms >= 0);
  assert.equal(finished.payload.output.stdout_path, result.stdout_path);
});

// verifies: B-26ab1999
test("gdd run --timeout kills the rung's whole process group and falls through; no rung answering is a failed run", () => {
  const grandchild = `sh -c 'trap "" HUP TERM; echo $$ > "$1/grandchild.started"; while [ ! -e "$1/never" ]; do sleep 1; done' _ "\${0%/*}" &`;
  const f = fixture({ codex: `${grandchild}\nwhile [ ! -e "\${0%/*}/never" ]; do sleep 1; done`, claude: "exit 7" });
  setLadder(f, "coder", ["codex hang-model high", "claude fail-model high"]);
  const result = gdd(f, ["run", "--role", "coder", "--goal", f.goalId, "--timeout", "2"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.status, "failed");
  assert.deepEqual(result.tried.map((item) => item.outcome), ["timed out after 2s", "exited 7"]);
  const pid = readFileSync(join(f.bin, "grandchild.started"), "utf8").trim();
  assert.match(pid, /^\d+$/);
  const running = childRunning(Number(pid));
  if (running) process.kill(Number(pid), "SIGKILL");
  assert.equal(running, false, "the rung's grandchild outlived the run");
  assert.equal(runEvents(f).at(-1).payload.status, "failed");
});

// verifies: B-3ff5bb89
test("a rung that repoints the worktree's .git elsewhere is undone and falls through as repository_repointed", () => {
  const stray = 'git init -q --bare "$HOME/.grok/stray.git" && printf "gitdir: %s\\n" "$HOME/.grok/stray.git" > "$GDD_TEST_WS/.git"';
  const f = fixture({ grok: stray, claude: "echo claude-out" });
  // The coordinating checkout is a linked worktree: its .git is a file naming the repository.
  const gitdir = join(f.root, "..", "project.git");
  renameSync(join(f.root, ".git"), gitdir);
  const pointer = `gitdir: ${gitdir}\n`;
  writeFileSync(join(f.root, ".git"), pointer);
  setLadder(f, "coder", ["grok stray-model high", "claude second-model high"]);
  const result = gdd(f, ["run", "--role", "coder", "--goal", f.goalId], { GDD_TEST_WS: f.root });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(readFileSync(join(f.root, ".git"), "utf8"), pointer, "the worktree still names a repository a rung chose");
  assert.equal(result.tried[0].outcome, "repository_repointed");
  assert.equal(result.rung.provider, "claude");
  const dir = join(f.root, ".gdd/runs", f.goalId);
  const [runDir] = readdirSync(dir);
  assert.match(readFileSync(join(dir, runDir, "1-grok.stderr"), "utf8"), /repository_repointed: .*stray\.git/);
});

// verifies: B-aa788c33
test("gdd run refuses unknown_role, no_such_goal, unknown_node, ladder_unconfigured, no_reachable_rung and invalid_value", () => {
  const f = fixture({});
  assert.equal(gdd(f, ["run", "--role", "reviewer", "--goal", f.goalId]).code, "unknown_role");
  assert.equal(gdd(f, ["run", "--role", "coder", "--goal", "no-such-goal-here"]).code, "no_such_goal");
  assert.equal(gdd(f, ["run", "--role", "coder", "--goal", f.goalId, "--node", "WORK-9999"]).code, "unknown_node");
  for (const value of ["0", "-1", "1.5", "abc", "10s", "99999999999999999999"]) {
    assert.equal(gdd(f, ["run", "--role", "coder", "--goal", f.goalId, `--timeout=${value}`]).code, "invalid_value", value);
  }
  rmSync(join(f.root, ".gdd/models.json"), { force: true });
  assert.equal(gdd(f, ["run", "--role", "coder", "--goal", f.goalId]).code, "ladder_unconfigured");
  setLadder(f, "coder", ["codex absent-model high", "claude absent-model high"]);
  const none = gdd(f, ["run", "--role", "coder", "--goal", f.goalId]);
  assert.equal(none.code, "no_reachable_rung");
  assert.equal(none.details.rungs.length, 2);
  assert.equal(runEvents(f).length, 0);
  assert.equal(existsSync(join(f.root, ".gdd/runs")), false);
});

// verifies: B-aa788c33
test("gdd run --dry-run prints the rung and its full command line and writes nothing", () => {
  const f = fixture({ codex: "echo ran" });
  setLadder(f, "coder", ["codex dry-model high"]);
  const before = readFileSync(join(f.root, ".gdd/goals", f.goalId, "events.jsonl"), "utf8");
  const result = gdd(f, ["run", "--role", "coder", "--goal", f.goalId, "--dry-run"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.dry_run, true);
  assert.deepEqual(result.rung, { provider: "codex", model: "dry-model", reasoning: "high" });
  assert.match(result.command_line, /^codex exec -m dry-model -c model_reasoning_effort=high -s workspace-write --color never -C /);
  assert.deepEqual(calls(f), []);
  assert.equal(readFileSync(join(f.root, ".gdd/goals", f.goalId, "events.jsonl"), "utf8"), before);
  assert.equal(existsSync(join(f.root, ".gdd/runs")), false);
});

// verifies: B-9eb0f797, B-421f0921
test("a rung that runs work start, work done and evidence record leaves the work item done with that evidence, and gdd cost shows the run", () => {
  const body = [
    'G="node $GDD_TEST_CONTROLLER --workspace $GDD_TEST_WS"',
    '$G work start --goal "$GDD_TEST_GOAL" --node "$GDD_TEST_WORK" >/dev/null || exit 11',
    '$G work done --goal "$GDD_TEST_GOAL" --node "$GDD_TEST_WORK" --satisfies SC-0001 --claim "fixture work delivering the criterion this test asserts on" >/dev/null || exit 13',
    '$G evidence record --goal "$GDD_TEST_GOAL" --subject "$GDD_TEST_WORK" --kind test --verdict pass --summary "stub test passed" >/dev/null || exit 12',
    'printf "tokens used\\n42\\n" >&2',
  ].join("\n");
  const f = fixture({ codex: body });
  setLadder(f, "coder", ["codex agent-model high"]);
  const env = { GDD_TEST_CONTROLLER: controller, GDD_TEST_WS: f.root, GDD_TEST_GOAL: f.goalId, GDD_TEST_WORK: f.workId };
  const result = gdd(f, ["run", "--role", "coder", "--goal", f.goalId, "--node", f.workId], env);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.status, "succeeded", readFileSync(join(f.root, result.stderr_path), "utf8"));
  const graph = JSON.parse(readFileSync(join(f.root, ".gdd/goals", f.goalId, "graph.json"), "utf8"));
  // Done, then verified by the evidence it recorded, as a hosted agent's commands leave it.
  assert.equal(graph.nodes.find((node) => node.id === f.workId).status, "verified");
  assert.ok(graph.nodes.some((node) => node.type === "evidence" && /stub test passed/.test(JSON.stringify(node))));
  const types = events(f).map((event) => event.type);
  assert.ok(types.indexOf("run.started") < types.indexOf("run.finished"));
  assert.ok(types.indexOf("run.started") < types.lastIndexOf("evidence.recorded"));
  const sheet = gdd(f, ["cost", "--goal", f.goalId]);
  assert.equal(sheet.ok, true, JSON.stringify(sheet));
  assert.equal(sheet.runs.items.length, 1);
  assert.deepEqual(sheet.runs.by_node, [{ node_id: f.workId, runs: 1, duration_ms: sheet.runs.items[0].duration_ms, tokens: 42 }]);
  assert.deepEqual(sheet.runs.by_rung.map((row) => [row.rung, row.runs, row.tokens]), [[{ provider: "codex", model: "agent-model", reasoning: "high" }, 1, 42]]);
  const text = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", f.root, "cost", "--goal", f.goalId, "--text"]), { encoding: "utf8" }).stdout;
  assert.match(text, /run coder print the time \(WORK-\d+\) in Probe run \(GOAL-2026-10-probe\) +succeeded, \dh\d\dm\d\ds, codex agent-model high, 42 tokens/);
  assert.match(text, /runs on codex agent-model high +1 run\(s\), .*42 tokens/);
});

// Checks every work item of the goals under `repo`. Those goals are the
// process source's own; an adopter's goals are its own business, so in a
// repository without the process-source marker this returns before asserting.
async function checkOwnRunBriefs(t, repo) {
  if (repoKind(repo).kind !== "process_source") {
    t.skip("judges the process source's own goals; this repository has no .gdd-source.json");
    return "skipped";
  }
  const { runBrief, roleInstructions } = await import("../lib/run.mjs");
  const processRoot = fileURLToPath(new URL("../", import.meta.url));
  const goalsDir = join(repo, ".gdd/goals");
  let checked = 0;
  for (const goalId of readdirSync(goalsDir)) {
    let goal, graph;
    try { goal = JSON.parse(readFileSync(join(goalsDir, goalId, "goal.json"), "utf8")); graph = JSON.parse(readFileSync(join(goalsDir, goalId, "graph.json"), "utf8")); } catch { continue; }
    for (const node of graph.nodes.filter((item) => item.type === "work_item")) {
      const criteria = graph.edges.filter((edge) => edge.source === node.id && edge.relation === "satisfies").map((edge) => graph.nodes.find((item) => item.id === edge.target)).filter(Boolean);
      for (const role of ["tasker", "coder", "planner", "advisor", "certifier"]) {
        const brief = runBrief({ instructions: roleInstructions(processRoot, role), role, goal: { id: goalId, title: goal.title, outcome: goal.outcome }, node, criteria, round: null });
        assert.ok(Buffer.byteLength(brief) < 6 * 1024, `${goalId} ${node.id} ${role}: ${Buffer.byteLength(brief)} bytes`);
        assert.ok(brief.includes(node.title), `${goalId} ${node.id}: task title missing`);
        assert.ok(brief.includes(roleInstructions(processRoot, role).trimEnd()), `${goalId} ${node.id} ${role}: instructions missing`);
        for (const criterion of criteria) assert.ok(brief.includes(`satisfies ${criterion.id}:`));
        assert.ok(brief.includes(`Records: .gdd/goals/${goalId}/: graph.json, events.jsonl.`));
        checked += 1;
      }
    }
  }
  assert.ok(checked > 100, `only ${checked} briefs checked`);
  return checked;
}

// verifies: B-9eb0f797
test("the run brief stays under 6 KB for every work item of this repository's own goals, and names the item's task", async (t) => {
  await checkOwnRunBriefs(t, fileURLToPath(new URL("../../", import.meta.url)));
});

// verifies: B-9eb0f797, B-7dde0833
test("brief summaries fit the byte limit with many Unicode criteria and link full obligations without shortening the selected task", async () => {
  const { roleInstructions } = await import("../lib/run.mjs");
  const processRoot = fileURLToPath(new URL("../", import.meta.url));
  const goal = { id: "GOAL-2026-10-fixture", title: "Fixture", outcome: "All delivery obligations hold" };
  const node = { id: "WORK-0001", type: "work_item", title: "Repair both defects, preserve authority and run all assigned regressions. ".repeat(15), status: "ready", attributes: { kind: "defect", capability: "implement" } };
  const criteria = Array.from({ length: 25 }, (_, i) => ({ id: `SC-${String(i + 1).padStart(4, "0")}`, title: "界😀é ".repeat(100) }));
  for (const role of ["tasker", "coder", "planner", "advisor", "certifier"]) {
    const brief = runBrief({ instructions: roleInstructions(processRoot, role), role, goal, node, criteria });
    assert.ok(Buffer.byteLength(brief) < 6 * 1024, `${role}: ${Buffer.byteLength(brief)}`);
    assert.ok(brief.includes(node.title));
    for (const criterion of criteria) assert.ok(brief.includes(`satisfies ${criterion.id}:`));
    assert.match(brief, /Full criteria\/all pending findings\/decisions/);
    assert.ok(brief.includes(`./gdd status --goal ${goal.id} --full before acting`));
    assert.ok(brief.includes(`Records: .gdd/goals/${goal.id}/: graph.json, events.jsonl.`));
    assert.match(brief, /all pending findings\/decisions/);
    assert.match(brief, /evidence record/);
    assert.match(brief, role === "advisor" || role === "certifier" ? /finding add/ : /work done/);
  }
  for (const input of [{ instructions: "required instructions ".repeat(1000), node }, { instructions: roleInstructions(processRoot, "coder"), node: { ...node, title: "界😀".repeat(1500) } }]) {
    const brief = runBrief({ role: "coder", goal, criteria, ...input });
    assert.ok(Buffer.byteLength(brief) >= 6 * 1024 && Buffer.byteLength(brief) < 64 * 1024, `${Buffer.byteLength(brief)}`);
    assert.ok(brief.includes(input.instructions.trimEnd()) && brief.includes(input.node.title));
    for (const criterion of criteria) assert.ok(brief.includes(`satisfies ${criterion.id}:`));
  }
  assert.throws(() => runBrief({ instructions: roleInstructions(processRoot, "coder"), role: "coder", goal, node: { ...node, title: "界😀".repeat(9400) }, criteria }),
    (error) => error.code === "run_brief_too_long" && error.details.limit_bytes === 65536 && error.details.minimum_bytes >= 65536);
});

// verifies: B-9eb0f797, B-7dde0833
test("gdd run hands a task too long for 6 KiB to the rung whole, and refuses one of 64 KiB or more before any provider starts", () => {
  const f = fixture({ codex: 'printf "%s" "$*" > "${0%/*}/../prompt.txt"' });
  setLadder(f, "coder", ["codex some-model high"]);
  const longTitle = `Keep the whole task — ünïcödé 界😀. ${"Every obligation stays in the brief. ".repeat(200)}`.trimEnd();
  const long = gdd(f, ["work", "add", "--goal", f.goalId, "--title", longTitle, "--capability", "implement"]);
  assert.equal(long.ok, true, JSON.stringify(long).slice(0, 400));
  const longId = long.event.payload.node_id;
  const result = gdd(f, ["run", "--role", "coder", "--goal", f.goalId, "--node", longId]);
  assert.equal(result.ok, true, JSON.stringify(result).slice(0, 400));
  const prompt = readFileSync(join(f.root, "prompt.txt"), "utf8");
  assert.ok(prompt.includes(longTitle), "the task title reached the rung whole");
  assert.ok(prompt.includes(roleInstructions(fileURLToPath(new URL("../", import.meta.url)), "coder").trimEnd()));
  assert.ok(prompt.includes(`3. ./gdd work done --goal ${f.goalId} --node ${longId} --changed <path>`));
  rmSync(join(f.root, "prompt.txt"));
  const before = calls(f).length;
  const runsBefore = runEvents(f).length;
  const huge = gdd(f, ["work", "add", "--goal", f.goalId, "--title", "界😀".repeat(9400), "--capability", "implement"]);
  assert.equal(huge.ok, true, JSON.stringify(huge).slice(0, 400));
  const refused = gdd(f, ["run", "--role", "coder", "--goal", f.goalId, "--node", huge.event.payload.node_id]);
  assert.equal(refused.code, "run_brief_too_long", JSON.stringify(refused).slice(0, 400));
  assert.equal(refused.details.limit_bytes, 65536);
  assert.ok(refused.details.minimum_bytes >= 65536);
  assert.equal(calls(f).length, before, "no provider was started");
  assert.equal(existsSync(join(f.root, "prompt.txt")), false);
  assert.equal(runEvents(f).length, runsBefore, "no run event was written");
});

// verifies: B-34b30cc0
test("the own-goals run brief check skips in an adopter: a repository without .gdd-source.json is never judged", async (t) => {
  const adopter = fixtureDir("gdd-run-adopter-");
  mkdirSync(join(adopter, ".gdd/goals"), { recursive: true });
  const statePath = join(adopter, ".gdd/goals", "unchanged.json");
  const state = '{"historical":"adopter-owned"}\n';
  writeFileSync(statePath, state);
  let skipped = null;
  const result = await checkOwnRunBriefs({ skip: (reason) => { skipped = reason; } }, adopter);
  assert.equal(result, "skipped");
  assert.match(skipped, /\.gdd-source\.json/);
  assert.equal(readFileSync(statePath, "utf8"), state);
});

// verifies: B-26ab1999
test("a rung that exits 0 without moving its node is no_progress and falls through; a coder's item counts only once done", () => {
  const body = [
    'G="node $GDD_TEST_CONTROLLER --workspace $GDD_TEST_WS"',
    '$G work start --goal "$GDD_TEST_GOAL" --node "$GDD_TEST_WORK" >/dev/null || exit 11',
    '$G work done --goal "$GDD_TEST_GOAL" --node "$GDD_TEST_WORK" --satisfies SC-0001 --claim "fixture work delivering the criterion this test asserts on" >/dev/null || exit 13',
  ].join("\n");
  // codex only starts the item, then exits 0; claude finishes it.
  const idleAux = fixtureDir("gdd-run-grok-idle-");
  const f = fixture({ codex: 'node "$GDD_TEST_CONTROLLER" --workspace "$GDD_TEST_WS" work start --goal "$GDD_TEST_GOAL" --node "$GDD_TEST_WORK" >/dev/null', claude: body.replace(/.*work start.*\n/, ""), grok: mockAgyBody(idleAux) });
  const env = { GDD_TEST_CONTROLLER: controller, GDD_TEST_WS: f.root, GDD_TEST_GOAL: f.goalId, GDD_TEST_WORK: f.workId };
  setLadder(f, "coder", ["codex idle-model high", "claude finish-model high"]);
  const result = gdd(f, ["run", "--role", "coder", "--goal", f.goalId, "--node", f.workId], env);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.tried.map((item) => item.outcome), ["no_progress", "exited 0"]);
  assert.equal(result.status, "succeeded");
  assert.equal(result.rung.provider, "claude");
  // A rung that does nothing on a fresh item: the run is no_progress, never succeeded.
  const added = gdd(f, ["work", "add", "--goal", f.goalId, "--title", "second item", "--capability", "implement"]);
  setLadder(f, "coder", ["grok idle-model high"]);
  const idle = gdd(f, ["run", "--role", "coder", "--goal", f.goalId, "--node", added.event.payload.node_id], env);
  assert.equal(idle.status, "no_progress");
  assert.deepEqual(idle.tried.map((item) => item.outcome), ["no_progress"]);
  assert.equal(runEvents(f).at(-1).payload.status, "no_progress");
});

// verifies: B-26ab1999
test("a failed rung's progress does not credit a later idle rung", () => {
  const f = fixture({
    codex: `node -e 'const fs=require("fs");const p=process.env.GDD_TEST_GRAPH;const g=JSON.parse(fs.readFileSync(p));g.nodes.find(n=>n.id==="SC-0001").status="verified";fs.writeFileSync(p,JSON.stringify(g))'; exit 7`,
    claude: "exit 0",
  });
  setLadder(f, "advisor", ["codex first-model high", "claude idle-model high"]);
  const result = gdd(f, ["run", "--role", "advisor", "--goal", f.goalId, "--node", "SC-0001"], {
    GDD_TEST_GRAPH: join(f.root, ".gdd/goals", f.goalId, "graph.json"),
  });
  assert.equal(result.status, "no_progress", JSON.stringify(result));
  assert.deepEqual(result.tried.map((item) => item.outcome), ["exited 7", "no_progress"]);
  assert.equal(runEvents(f).at(-1).payload.status, "no_progress");
});

// verifies: B-f5eaf13e
test("a reviewer-owned finding goes to the coder once the advisor's latest run on it made no progress, and back to the advisor after one succeeds", () => {
  // codex changes nothing; claude moves the finding, which counts as progress.
  const f = fixture({
    codex: "exit 0",
    claude: `node -e 'const fs=require("fs");const p=process.env.GDD_TEST_GRAPH;const g=JSON.parse(fs.readFileSync(p));g.nodes.find(n=>n.id===process.env.GDD_TEST_FINDING).status="blocked";fs.writeFileSync(p,JSON.stringify(g))'`,
  });
  const finding = gdd(f, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", f.goalId, "--summary", "Gap needs a check", "--classification", "certification_failure", "--attr", "owner=reviewer"]).event.payload.node_id;
  const env = { GDD_TEST_GRAPH: join(f.root, ".gdd/goals", f.goalId, "graph.json"), GDD_TEST_FINDING: finding };
  const route = (role, reason) => {
    const next = gdd(f, ["next", "--goal", f.goalId]);
    assert.equal(next.action, "repair_finding", JSON.stringify(next));
    assert.deepEqual(next.node_ids, [finding]);
    assert.equal(next.run, `./gdd run --role ${role} --goal ${f.goalId} --node ${finding}`);
    assert.equal(next.details?.reason, reason);
  };
  route("advisor", undefined);
  setLadder(f, "advisor", ["codex idle-model high"]);
  assert.equal(gdd(f, ["run", "--role", "advisor", "--goal", f.goalId, "--node", finding], env).status, "no_progress");
  route("coder", "reviewer_no_progress");
  setLadder(f, "advisor", ["claude moving-model high"]);
  assert.equal(gdd(f, ["run", "--role", "advisor", "--goal", f.goalId, "--node", finding], env).status, "succeeded");
  route("advisor", undefined);
});

// verifies: B-421f0921
test("gdd cost keeps local rungs apart that differ only in reasoning or api_key_env, in by_rung and in the text sheet", async (t) => {
  const endpoint = await localEndpoint(t);
  for (const [first, second, label] of [["reasoning=low", "reasoning=high", /reasoning=(low|high)/], ["api_key_env=KEY_A", "api_key_env=KEY_B", /api_key_env=KEY_[AB]/]]) {
    const f = fixture({ codex: 'printf "tokens used\\n11\\n" >&2' });
    for (const extra of [first, second]) {
      setLadder(f, "coder", [`local model=local-model format=openai endpoint=${endpoint} ${extra}`]);
      const result = await gddAsync(f, ["run", "--role", "coder", "--goal", f.goalId], { KEY_A: "key-a", KEY_B: "key-b" });
      assert.equal(result.ok, true, JSON.stringify(result));
    }
    const sheet = gdd(f, ["cost", "--goal", f.goalId]);
    assert.equal(sheet.ok, true, JSON.stringify(sheet));
    assert.deepEqual(sheet.runs.by_rung.map((row) => [row.runs, row.tokens]), [[1, 11], [1, 11]], JSON.stringify(sheet.runs.by_rung));
    assert.notDeepEqual(sheet.runs.by_rung[0].rung, sheet.runs.by_rung[1].rung);
    const text = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", f.root, "cost", "--goal", f.goalId, "--text"]), { encoding: "utf8" }).stdout;
    const runsOn = text.split("\n").filter((line) => line.startsWith("runs on local"));
    assert.equal(runsOn.length, 2, text);
    assert.notEqual(runsOn[0].match(label)[0], runsOn[1].match(label)[0]);
  }
});

function usageCheck(f) {
  const audit = gdd(f, ["audit", "--goal", f.goalId]);
  return audit.goals?.[0]?.checks?.find((item) => item.id === "usage_recorded");
}

function priceTokens(f, provider, model, env) {
  for (const type of ["input", "output"]) {
    const set = gdd(f, ["prices", "set", "--provider", provider, "--model", model, "--type", type,
      "--per-million", "1000000", "--currency", "USD", "--effective", "2026-01-01", "--approved-by", "tester"], env);
    assert.equal(set.ok, true, JSON.stringify(set));
  }
}

// verifies: B-351761cb
test("gdd run records a Claude session born during the run, with the role and one line per turn", () => {
  const f = fixture({ claude: 'node "$GDD_SESSION_WRITER"' });
  const sessions = join(f.root, "claude-sessions");
  mkdirSync(sessions);
  const writer = join(f.root, "write-session.mjs");
  writeFileSync(writer, SESSION_WRITER);
  setLadder(f, "coder", ["claude probe-model high"]);
  const env = { GDD_SESSION_WRITER: writer, GDD_TEST_WS: f.root, GDD_CLAUDE_SESSION_ROOT: sessions, GDD_SESSION_MODE: "claude" };
  const result = gdd(f, ["run", "--role", "coder", "--goal", f.goalId], env);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.status, "succeeded");
  assert.equal(result.usage_recorded, 1, JSON.stringify(result));
  assert.equal(result.usage_unreadable, undefined);
  const [record] = ledgerRecords(f.root);
  assert.equal(record.role, "coder");
  assert.equal(record.subject.id, f.goalId);
  assert.deepEqual(record.tokens, { input: 17, output: 7 });
  assert.equal(record.turn_lines.length, 2);
  assert.equal(record.turn_lines[0].n, 1);
  assert.ok(record.turn_lines.every((line) => line.duration_ms >= 0));
  priceTokens(f, "claude", "probe-model", env);
  const sheet = gdd(f, ["cost", "--goal", f.goalId], env);
  assert.equal(sheet.ok, true, JSON.stringify(sheet));
  assert.equal(sheet.worker_tokens.dollars.amounts.USD, 24);
  assert.equal(sheet.worker_tokens.roles[0].role, "coder");
  assert.equal(sheet.worker_tokens.rungs[0].provider, "claude");
  assert.equal(sheet.worker_tokens.rungs[0].model, "probe-model");
  assert.equal(sheet.worker_tokens.turns.lines.length, 2);
  const text = costText(f, env);
  assert.match(text, /goal\s+/);
  assert.match(text, /24 USD/);
  assert.match(text, /role coder/);
  assert.match(text, /rung claude probe-model high/);
  assert.match(text, /turn 1 coder claude probe-model/);
  assert.match(text, /turn 2 coder claude probe-model/);
  const check = usageCheck(f);
  assert.equal(check.applicable, true);
  assert.equal(check.passed, true, JSON.stringify(check));
});

// verifies: B-351761cb
test("gdd run records an agy transcript directly by ACP sessionId, and falls back to sidecar tokens when transcript is absent", () => {
  const aux = fixtureDir("gdd-run-agy-usage-");
  const agy = mockAgyBody(aux);
  const f = fixture({ agy });
  const sessions = join(f.root, "gemini-brain");
  mkdirSync(sessions);
  setLadder(f, "coder", ["gemini gemini-4-neon-high high"]);
  const env = { GDD_TEST_WS: f.root, GDD_GEMINI_SESSION_ROOT: sessions, GDD_MOCK_AGY_WRITE_TRANSCRIPT: "1", GDD_MOCK_AGY_SESSION_ID: "conv-run-1" };
  const result = gdd(f, ["run", "--role", "coder", "--goal", f.goalId], env);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.status, "succeeded");
  assert.equal(result.usage_recorded, 1, JSON.stringify(result));
  const sidecarPath = result.stdout_path.replace(/\.stdout$/, ".stdout.acp.json");
  const sidecar = JSON.parse(readFileSync(join(f.root, sidecarPath), "utf8"));
  assert.equal(sidecar.sessionId, "conv-run-1");
  const [record] = ledgerRecords(f.root);
  assert.equal(record.provider, "gemini");
  assert.equal(record.role, "coder");
  assert.equal(record.subject.id, f.goalId);
  assert.equal(record.model, "gemini-4-neon-high");
  assert.equal(record.worker.session_id, "conv-run-1");
  assert.deepEqual(record.tokens, { input: 42, cache_read: 10, output: 10, reasoning: 2 });
  priceTokens(f, "gemini", "gemini-4-neon-high", env);
  const sheet = gdd(f, ["cost", "--goal", f.goalId], env);
  assert.equal(sheet.ok, true, JSON.stringify(sheet));
  assert.equal(sheet.worker_tokens.rungs[0].provider, "gemini");
  assert.equal(sheet.worker_tokens.dollars.amounts.USD, 52);
  const check = usageCheck(f);
  assert.equal(check.passed, true, JSON.stringify(check));

  // Without transcript.jsonl on disk (even in a fixture workspace with no GDD_GEMINI_SESSION_ROOT),
  // gdd run records a canonical source: "read" entry directly from the ACP sidecar.
  const fFallback = fixture({ agy });
  setLadder(fFallback, "coder", ["gemini gemini-4-neon-high high"]);
  const fbRes = gdd(fFallback, ["run", "--role", "coder", "--goal", fFallback.goalId], {
    GDD_MOCK_AGY_SESSION_ID: "conv-sidecar-1",
    GDD_MOCK_AGY_USAGE: JSON.stringify({ inputTokens: 20, outputTokens: 5, cachedReadTokens: 4, thoughtTokens: 1 }),
  });
  assert.equal(fbRes.ok, true, JSON.stringify(fbRes));
  assert.equal(fbRes.usage_recorded, 1, JSON.stringify(fbRes));
  const [fbRec] = ledgerRecords(fFallback.root);
  assert.equal(fbRec.source, "read");
  assert.equal(fbRec.attribution, "given");
  assert.equal(fbRec.worker.session_id, "conv-sidecar-1");
  assert.deepEqual(fbRec.tokens, { input: 20, cache_read: 4, output: 5, reasoning: 1 });
});

// verifies: B-351761cb
test("a gemini run ingests only its ACP sessionId transcript, ignoring other sessions in geminiSessionRoot", () => {
  const aux = fixtureDir("gdd-run-agy-foreign-");
  const agy = mockAgyBody(aux);
  const f = fixture({ agy });
  const sessions = join(f.root, "gemini-brain");
  mkdirSync(sessions);
  setLadder(f, "coder", ["gemini gemini-4-neon-high high"]);
  const env = { GDD_TEST_WS: f.root, GDD_GEMINI_SESSION_ROOT: sessions, GDD_MOCK_AGY_WRITE_TRANSCRIPT: "1", GDD_GEMINI_FOREIGN: "1", GDD_MOCK_AGY_SESSION_ID: "conv-run-1" };
  const result = gdd(f, ["run", "--role", "coder", "--goal", f.goalId], env);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.usage_recorded, 1, JSON.stringify(result));
  const records = ledgerRecords(f.root);
  assert.deepEqual(records.map((record) => record.worker.session_id), ["conv-run-1"], "the foreign agy session is not this run's");
});

// verifies: B-351761cb
test("a run on a rung other than gemini does not read an agy transcript born during it", () => {
  const f = fixture({ claude: 'node "$GDD_SESSION_WRITER"' });
  const sessions = join(f.root, "gemini-brain");
  mkdirSync(sessions);
  const writer = join(f.root, "write-session.mjs");
  writeFileSync(writer, SESSION_WRITER);
  setLadder(f, "coder", ["claude probe-model high"]);
  const env = { GDD_SESSION_WRITER: writer, GDD_TEST_WS: f.root, GDD_GEMINI_SESSION_ROOT: sessions, GDD_SESSION_MODE: "gemini" };
  const result = gdd(f, ["run", "--role", "coder", "--goal", f.goalId], env);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(ledgerRecords(f.root).length, 0, "an agy transcript names no working directory, so only a gemini ACP run claims one");
});

// verifies: B-351761cb
test("a run that leaves no session still succeeds, and a live goal then fails usage_recorded", () => {
  for (const [provider, body] of [["claude", "echo done"], ["copilot", "echo done"]]) {
    const f = fixture({ [provider]: body });
    setLadder(f, "coder", [`${provider} some-model high`]);
    const result = gdd(f, ["run", "--role", "coder", "--goal", f.goalId]);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.usage_recorded, undefined);
    const check = usageCheck(f);
    assert.equal(check.applicable, true, provider);
    assert.equal(check.passed, false, JSON.stringify(check));
    assert.match(check.errors[0], /run\.finished .+ has no usage record/);
  }
});

// verifies: B-351761cb
test("a local rung's transcript is copied out of its home and recorded before that home is deleted", async (t) => {
  const endpoint = await localEndpoint(t);
  const f = fixture({ codex: 'node "$GDD_SESSION_WRITER"' });
  const writer = join(f.root, "write-session.mjs");
  writeFileSync(writer, SESSION_WRITER);
  setLadder(f, "coder", [`local model=local-model format=openai endpoint=${endpoint}`]);
  const env = { GDD_SESSION_WRITER: writer, GDD_TEST_WS: f.root, GDD_SESSION_MODE: "codex" };
  // The endpoint probe runs in a child while this process serves it, so the run cannot be spawnSync.
  const result = await gddAsync(f, ["run", "--role", "coder", "--goal", f.goalId], env);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.usage_recorded, 1, JSON.stringify(result));
  const [record] = ledgerRecords(f.root);
  assert.equal(record.role, "coder");
  assert.equal(record.provider, "codex");
  assert.equal(record.model, "local-model");
  assert.equal(record.reasoning, "low");
  assert.deepEqual(record.tokens, { input: 5, output: 2 });
  assert.equal(record.turn_lines.length, 1);
  assert.equal(record.subject.id, f.goalId);
  priceTokens(f, "codex", "local-model", env);
  const sheet = gdd(f, ["cost", "--goal", f.goalId], env);
  assert.equal(sheet.worker_tokens.dollars.amounts.USD, 7);
  assert.equal(sheet.worker_tokens.roles[0].role, "coder");
  assert.equal(sheet.worker_tokens.rungs[0].dollars.amounts.USD, 7);
  assert.equal(sheet.worker_tokens.turns.lines[0].dollars.amounts.USD, 7);
  assert.equal(sheet.runs.by_rung[0].rung.provider, "local");
  const text = costText(f, env);
  assert.match(text, /role coder/);
  assert.match(text, /rung codex local-model low/);
  assert.match(text, /turn 1 coder codex local-model/);
  assert.match(text, /7 USD/);
});

// verifies: B-351761cb
test("a served rung's transcript is read by the harness it names and costed on the goal", async (t) => {
  const endpoint = await localEndpoint(t);
  const f = fixture({ codex: 'node "$GDD_SESSION_WRITER"' });
  const writer = join(f.root, "write-session.mjs");
  writeFileSync(writer, SESSION_WRITER);
  setLadder(f, "coder", [`served harness=codex model=local-model format=openai endpoint=${endpoint}/v1`]);
  const env = { GDD_SESSION_WRITER: writer, GDD_TEST_WS: f.root, GDD_SESSION_MODE: "codex" };
  const result = await gddAsync(f, ["run", "--role", "coder", "--goal", f.goalId], env);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.usage_recorded, 1, JSON.stringify(result));
  const [record] = ledgerRecords(f.root);
  assert.equal(record.provider, "codex");
  assert.equal(record.model, "local-model");
  assert.equal(record.role, "coder");
  assert.equal(record.subject.id, f.goalId);
  assert.deepEqual(record.tokens, { input: 5, output: 2 });
  priceTokens(f, "codex", "local-model", env);
  const sheet = gdd(f, ["cost", "--goal", f.goalId], env);
  assert.equal(sheet.worker_tokens.dollars.amounts.USD, 7);
  assert.equal(sheet.worker_tokens.roles[0].role, "coder");
  assert.equal(sheet.runs.by_rung[0].rung.provider, "served");
});

function costText(f, env) {
  const childEnv = { ...process.env, PATH: f.bin, HOME: f.home, GDD_GATES_RUNNING: "1", ...env };
  for (const name of ["GDD_CLAUDE_SESSION_ROOT", "GDD_CODEX_SESSION_ROOT", "GDD_GROK_SESSION_ROOT", "GDD_GEMINI_SESSION_ROOT"]) {
    if (!(name in env)) delete childEnv[name];
  }
  return spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", f.root, "--actor", "agent", "--now", NOW, "cost", "--goal", f.goalId, "--text"]),
    { encoding: "utf8", env: childEnv }).stdout;
}

// The win32 bash choice: Git for Windows bash, never WSL's launcher, with a
// script path bash can read. Platform, env and the file check are injected.
// verifies: B-9eb0f797
test("on win32 gdd run starts Git for Windows bash, never System32's, with a forward-slash script path", () => {
  const files = (...paths) => (path) => paths.includes(path);
  const root = "C:\\Users\\me\\repo\\.gdd-controller";
  const script = "C:/Users/me/repo/.gdd-controller/scripts/run-rung.sh";
  const wsl = "C:\\Windows\\System32";
  // git.exe on PATH under <Git>\cmd names <Git>\bin\bash.exe, ahead of ProgramFiles and System32.
  const fromGit = runRungInvocation(root, { platform: "win32", env: { Path: `${wsl};"D:\\Tools\\Git\\cmd"`, ProgramFiles: "C:\\Program Files", SystemRoot: "C:\\Windows" },
    isFile: files(`${wsl}\\bash.exe`, "D:\\Tools\\Git\\cmd\\git.exe", "D:\\Tools\\Git\\bin\\bash.exe", "C:\\Program Files\\Git\\bin\\bash.exe") });
  assert.deepEqual(fromGit, { bash: "D:\\Tools\\Git\\bin\\bash.exe", script });
  // git.exe under <Git>\mingw64\bin names the same install.
  assert.equal(runRungInvocation(root, { platform: "win32", env: { PATH: "D:\\Git\\mingw64\\bin", SystemRoot: "C:\\Windows" },
    isFile: files("D:\\Git\\mingw64\\bin\\git.exe", "D:\\Git\\bin\\bash.exe") }).bash, "D:\\Git\\bin\\bash.exe");
  // No git.exe on PATH: ProgramFiles\Git.
  assert.equal(runRungInvocation(root, { platform: "win32", env: { PATH: wsl, ProgramFiles: "C:\\Program Files", SystemRoot: "C:\\Windows" },
    isFile: files(`${wsl}\\bash.exe`, "C:\\Program Files\\Git\\bin\\bash.exe") }).bash, "C:\\Program Files\\Git\\bin\\bash.exe");
  // Else the first bash.exe on PATH outside SystemRoot\System32, compared uncased.
  assert.equal(runRungInvocation(root, { platform: "win32", env: { PATH: "c:\\windows\\system32;E:\\msys\\usr\\bin", SYSTEMROOT: "C:\\Windows" },
    isFile: files("c:\\windows\\system32\\bash.exe", "E:\\msys\\usr\\bin\\bash.exe") }).bash, "E:\\msys\\usr\\bin\\bash.exe");
  // Only WSL's launcher: refuses run_failed.
  assert.throws(() => runRungInvocation(root, { platform: "win32", env: { PATH: wsl, SystemRoot: "C:\\Windows" }, isFile: files(`${wsl}\\bash.exe`) }),
    (error) => error.code === "run_failed" && /Git for Windows bash was not found/.test(error.message));
  // Store WSL's launcher in a WindowsApps directory is skipped too, compared uncased.
  const apps = "C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps";
  assert.equal(runRungInvocation(root, { platform: "win32", env: { PATH: `${apps.toLowerCase()}\\;E:\\msys\\usr\\bin`, SystemRoot: "C:\\Windows" },
    isFile: files(`${apps.toLowerCase()}\\bash.exe`, "E:\\msys\\usr\\bin\\bash.exe") }).bash, "E:\\msys\\usr\\bin\\bash.exe");
  assert.throws(() => runRungInvocation(root, { platform: "win32", env: { PATH: `${wsl};${apps}`, SystemRoot: "C:\\Windows" }, isFile: files(`${wsl}\\bash.exe`, `${apps}\\bash.exe`) }),
    (error) => error.code === "run_failed" && /Git for Windows bash was not found/.test(error.message));
  // Off win32: bash and the joined path, as before.
  assert.deepEqual(runRungInvocation("/opt/repo/.gdd-controller", { platform: "linux", env: {}, isFile: () => false }),
    { bash: "bash", script: "/opt/repo/.gdd-controller/scripts/run-rung.sh" });
});

// verifies: B-26ab1999
test("on win32 with no Git for Windows bash the ladder walk refuses run_failed before any run event, leaving the goal log byte-identical", () => {
  const f = fixture();
  const events = join(f.root, ".gdd", "goals", f.goalId, "events.jsonl");
  const before = readFileSync(events);
  const dir = join(f.root, ".gdd", "runs", f.goalId, "20261002T120000Z-coder");
  const calls = [];
  // The hooks gdd run commits run.started, run.output-bound and run.rung-entered from.
  const append = (type) => () => { calls.push(type); writeFileSync(events, `${type}\n`, { flag: "a" }); };
  assert.throws(() => walkLadder({
    processRoot: "C:\\repo\\.gdd-controller", workspace: f.root, rungs: [{ provider: "codex", model: "m", reachable: true }],
    sandbox: "workspace-write", prompt: "brief", timeout: null, dir,
    platform: "win32", env: { PATH: "C:\\Windows\\System32", SystemRoot: "C:\\Windows" }, isFile: (path) => path === "C:\\Windows\\System32\\bash.exe",
    onLaunch: append("run.started"), beforeRung: append("run.rung-entered"),
  }), (error) => error.code === "run_failed" && /Git for Windows bash was not found/.test(error.message));
  assert.deepEqual(calls, []);
  assert.deepEqual(readFileSync(events), before);
  assert.equal(existsSync(dir), false);
});

// verifies: B-6f8ed47f
test("on win32 certify run starts the invoke line under Git for Windows bash -c; off win32 under shell: true as before", () => {
  const line = ".gdd-controller/scripts/certify.sh 'C:\\Temp\\brief.md' C:/repo";
  const options = { encoding: "utf8", env: { A: "1" } };
  const calls = [];
  const spawn = (...args) => { calls.push(args); return { status: 0 }; };
  const env = { PATH: "D:\\Git\\cmd;C:\\Windows\\System32", SystemRoot: "C:\\Windows" };
  const isFile = (path) => ["D:\\Git\\cmd\\git.exe", "D:\\Git\\bin\\bash.exe", "C:\\Windows\\System32\\bash.exe"].includes(path);
  assert.deepEqual(spawnCertifier(line, options, { platform: "win32", env, isFile, spawn }), { status: 0 });
  assert.deepEqual(calls.pop(), ["D:\\Git\\bin\\bash.exe", ["-c", line], options]);
  // A custom configured reviewer line goes to bash unchanged.
  spawnCertifier("grok -p 'x' --always-approve", options, { platform: "win32", env, isFile, spawn });
  assert.deepEqual(calls.pop(), ["D:\\Git\\bin\\bash.exe", ["-c", "grok -p 'x' --always-approve"], options]);
  // Off win32: the line itself with shell: true, exactly as before.
  spawnCertifier(line, options, { platform: "linux", env: {}, isFile: () => false, spawn });
  assert.deepEqual(calls.pop(), [line, { shell: true, ...options }]);
  // Only WSL's launcher: refuses certifier_unreachable naming Git for Windows bash, nothing spawned.
  assert.throws(() => spawnCertifier(line, options, { platform: "win32", env: { PATH: "C:\\Windows\\System32", SystemRoot: "C:\\Windows" }, isFile, spawn }),
    (error) => error.code === "certifier_unreachable" && /Git for Windows bash was not found/.test(error.message));
  assert.equal(calls.length, 0);
});

// verifies: B-9eb0f797
test("run-rung.sh loads rung.sh from its own directory by a forward-slash path, a bare name and a backslash path", () => {
  const scripts = fileURLToPath(new URL("../scripts/", import.meta.url));
  const base = fixtureDir("run-rung-dir-");
  // Off win32 a backslash path is faked by a directory named "C:\dir"; on win32 the native path already is one.
  const windows = process.platform === "win32";
  const dir = join(base, windows ? "dir" : "C:\\dir");
  mkdirSync(dir, { recursive: true });
  const body = readFileSync(join(scripts, "run-rung.sh"), "utf8");
  writeFileSync(join(dir, "rung.sh"), readFileSync(join(scripts, "rung.sh"), "utf8"));
  writeFileSync(join(dir, "run-rung.sh"), body);
  if (!windows) writeFileSync(join(base, "C:\\dir\\run-rung.sh"), body);
  const slashed = windows ? join(dir, "run-rung.sh").replaceAll("\\", "/") : join(dir, "run-rung.sh");
  const backslashed = windows ? join(dir, "run-rung.sh") : "C:\\dir\\run-rung.sh";
  const env = { ...process.env, GDD_RUN_DRY_RUN: "1", GDD_RUN_PROVIDER: "codex", GDD_RUN_MODEL: "m", GDD_RUN_REASONING: "high", GDD_RUN_COMMAND: "codex", GDD_RUN_SANDBOX: "read-only", GDD_RUN_PROMPT: "p" };
  for (const [cwd, path] of [[base, slashed], [dir, "run-rung.sh"], [base, backslashed]]) {
    const out = spawnSync(windowsGitBash(), [path, base], { cwd, env, encoding: "utf8" });
    assert.equal(out.status, 0, `${path}: ${out.stderr}`);
    assert.match(out.stdout, /codex/, path);
  }
});

// verifies: B-9eb0f797
test("a gemini rung that exits 0 with empty stdout without a node is no_progress and falls through across rotated ladders", () => {
  const aux = fixtureDir("gdd-run-agy-empty-");
  const agy = mockAgyBody(aux);
  const f = fixture({ agy, claude: "echo claude-ok", codex: "echo codex-ok" });
  assert.equal(gdd(f, ["models", "set", "--role", "advisor", "--rung", "claude m1 high", "--rung", "gemini gemini-4-neon-high high", "--rung", "codex m2 high", "--rotate", "1", "--approved-by", "Fixture Person"]).ok, true);
  const fell = gdd(f, ["run", "--role", "advisor", "--goal", f.goalId, "--round", "1"], { GDD_MOCK_AGY_EMPTY: "1" });
  assert.equal(fell.ok, true, JSON.stringify(fell));
  assert.equal(fell.status, "succeeded");
  assert.deepEqual(fell.tried.map((item) => item.outcome), ["no_progress", "exited 0"]);
  assert.equal(fell.rung.provider, "codex");

  const wsOnly = fixture({ agy });
  setLadder(wsOnly, "advisor", ["gemini gemini-4-neon-high high"]);
  const idle = gdd(wsOnly, ["run", "--role", "advisor", "--goal", wsOnly.goalId], { GDD_MOCK_AGY_REPLY: "  \n\t " });
  assert.equal(idle.status, "no_progress", JSON.stringify(idle));
  assert.deepEqual(idle.tried.map((item) => item.outcome), ["no_progress"]);

  // When a node actually moves (work_item -> done), quiet exit 0 still succeeds.
  const silentMover = fixture({ agy });
  setLadder(silentMover, "coder", ["gemini gemini-4-neon-high high"]);
  const moved = gdd(silentMover, ["run", "--role", "coder", "--goal", silentMover.goalId, "--node", silentMover.workId], {
    GDD_MOCK_AGY_EMPTY: "1",
    GDD_MOCK_AGY_MOVE_NODE: "1",
    GDD_TEST_CONTROLLER: fileURLToPath(new URL("../gdd.mjs", import.meta.url)),
    GDD_TEST_WS: silentMover.root,
    GDD_TEST_GOAL: silentMover.goalId,
    GDD_TEST_WORK: silentMover.workId,
  });
  assert.equal(moved.status, "succeeded", JSON.stringify(moved));
});

// verifies: B-6f8ed47f
test("rung.sh extracts --add-dir from POSIX, Windows backslash, mixed-slash, spaced, root and bare BRIEF paths safely", () => {
  const script = fileURLToPath(new URL("../scripts/rung.sh", import.meta.url));
  const captureDir = fixtureDir("gdd-add-dir-");
  const argsOut = join(captureDir, "args.json");
  const fakeAgy = join(captureDir, "agy");
  writeFileSync(fakeAgy, [
    "#!/usr/bin/env node",
    `const fs = require("node:fs"), rl = require("node:readline");`,
    `fs.writeFileSync(${JSON.stringify(argsOut)}, JSON.stringify(process.argv.slice(2)));`,
    `const i = rl.createInterface({ input: process.stdin });`,
    `i.on("line", (l) => { const m = JSON.parse(l); if (m.method === "initialize") console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1 } })); else if (m.method === "session/new") console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { sessionId: "s1" } })); else if (m.method === "session/set_config_option") console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: {} })); else if (m.method === "session/prompt") console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { stopReason: "end_turn" } })); else if (m.method === "session/close") { console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: {} })); process.exit(0); } });`,
  ].join("\n"), { mode: 0o755 });
  const runBriefPath = (ws, brief) => {
    rmSync(argsOut, { force: true });
    const out = spawnSync(windowsGitBash(), ["-c", `
      source "$1"
      WS="$2"
      PROMPT=p
      RUNG_SANDBOX=read-only
      RUNG_CONTROLLER=1
      if [ "$3" != "__UNSET__" ]; then BRIEF="$3"; fi
      invoke_rung gemini gemini-4-neon-high low "$4" 0
    `, "--", script, ws, brief ?? "__UNSET__", fakeAgy], { encoding: "utf8", env: { ...process.env, MSYS2_ARG_CONV_EXCL: "*" } });
    assert.equal(out.status, 0, `${brief}: ${out.stderr}`);
    const argv = JSON.parse(readFileSync(argsOut, "utf8"));
    const dirs = [];
    for (let i = 0; i < argv.length; i += 1) {
      if (argv[i] === "--add-dir") dirs.push(argv[i + 1]);
    }
    return dirs;
  };
  assert.deepEqual(runBriefPath(captureDir, "C:\\Users\\me\\AppData\\Local\\Temp\\brief.md"), [captureDir, "C:\\Users\\me\\AppData\\Local\\Temp"]);
  assert.deepEqual(runBriefPath(captureDir, "C:\\brief.md"), [captureDir, "C:\\"]);
  assert.deepEqual(runBriefPath(captureDir, "C:/brief.md"), [captureDir, "C:/"]);
  assert.deepEqual(runBriefPath(captureDir, "C:/ext\\mixed/sub\\brief.md"), [captureDir, "C:/ext\\mixed/sub"]);
  assert.deepEqual(runBriefPath(captureDir, "C:\\dir with spaces\\it's\\brief.md"), [captureDir, "C:\\dir with spaces\\it's"]);
  const posixRootOnHost = process.platform === "win32"
    ? spawnSync(windowsGitBash(), ["-c", "cd / && pwd -W"], { encoding: "utf8" }).stdout.trim()
    : "/";
  assert.deepEqual(runBriefPath(captureDir, "/brief.md"), [captureDir, posixRootOnHost]);
  assert.deepEqual(runBriefPath(captureDir, "///brief.md"), [captureDir, posixRootOnHost]);
  assert.deepEqual(runBriefPath(captureDir, `${captureDir}/brief.md`), [captureDir]);
  assert.deepEqual(runBriefPath(captureDir, "brief.md"), [captureDir]);
  assert.deepEqual(runBriefPath(captureDir, ""), [captureDir]);
  assert.deepEqual(runBriefPath(captureDir, null), [captureDir]);
});

// verifies: B-26ab1999, B-9eb0f797
test("gdd run and rung.sh deliver >32 KB goal briefs without argv overflow across providers and refuse unrecognized RUNG_PROMPT_MODE", () => {
  const probeBody = [
    'const fs = require("node:fs");',
    'const kind = process.argv[2];',
    'const args = process.argv.slice(3);',
    'const maxArg = args.reduce((m, a) => Math.max(m, Buffer.byteLength(a, "utf8")), 0);',
    'const totalArgv = args.reduce((s, a) => s + Buffer.byteLength(a, "utf8"), 0);',
    'const stdin = fs.readFileSync(0, "utf8");',
    'fs.writeFileSync(process.env.GDD_PROBE_OUT, JSON.stringify({ kind, args, maxArg, totalArgv, stdin, promptEnvLen: Buffer.byteLength(process.env.GDD_RUN_PROMPT || "", "utf8") }));',
    'console.log("ok");',
  ].join("\n");
  const stub = (kind) => `node "$GDD_PROBE_SCRIPT" ${kind} "$@"`;
  const agyAux = fixtureDir("gdd-run-agy-32k-");
  const agy = mockAgyBody(agyAux);
  const f = fixture({
    codex: stub("codex"),
    claude: stub("claude"),
    agy,
    grok: agy,
    copilot: stub("copilot"),
  });
  const probeScriptPath = join(f.root, "probe.cjs");
  writeFileSync(probeScriptPath, probeBody);
  const longTitle = `Keep all requirements across >32 KB delivery — ünïcödé 界😀. ${"Preserve boundary invariants. ".repeat(650)}`.trimEnd();
  assert.ok(Buffer.byteLength(longTitle, "utf8") > 18000 && Buffer.byteLength(longTitle, "utf8") < 26000);
  const added = gdd(f, ["work", "add", "--goal", f.goalId, "--title", longTitle, "--capability", "implement"]);
  assert.equal(added.ok, true, JSON.stringify(added));
  const extraWork = gdd(f, ["work", "add", "--goal", f.goalId, "--title", `Overflow padding companion ${"Keep boundary invariants. ".repeat(600)}`.trimEnd(), "--capability", "implement"]);
  assert.equal(extraWork.ok, true, JSON.stringify(extraWork));
  const nodeId = added.event.payload.node_id;
  const probeOut = join(f.root, "probe.json");

  for (const [spec, kind] of [
    ["codex m-codex high", "codex"],
    ["claude m-claude high", "claude"],
    ["gemini m-gemini high", "gemini"],
    ["grok m-grok high", "grok"],
    ["copilot m-copilot high", "copilot"],
  ]) {
    setLadder(f, "coder", [spec]);
    const dry = gdd(f, ["run", "--role", "coder", "--goal", f.goalId, "--node", nodeId, "--dry-run"]);
    assert.equal(dry.ok, true, JSON.stringify(dry));
    assert.ok(Buffer.byteLength(dry.command_line, "utf8") < 4096, `${kind} dry-run too long: ${dry.command_line.length}`);
    rmSync(probeOut, { force: true });
    const res = gdd(f, ["run", "--role", "coder", "--goal", f.goalId, "--node", nodeId], {
      GDD_PROBE_OUT: probeOut,
      GDD_PROBE_SCRIPT: probeScriptPath,
      GDD_MOCK_AGY_PROBE_OUT: probeOut,
      GDD_MOCK_AGY_REPLY: "ok\n",
    });
    assert.equal(res.status, "no_progress", JSON.stringify(res));
    const probe = JSON.parse(readFileSync(probeOut, "utf8"));
    assert.ok(probe.totalArgv < 4096, `${kind} totalArgv=${probe.totalArgv}`);
    assert.ok(probe.maxArg < 1024, `${kind} maxArg=${probe.maxArg}`);
    assert.ok(probe.promptEnvLen < 1024, `${kind} GDD_RUN_PROMPT len=${probe.promptEnvLen}`);
    if (kind === "codex" || kind === "claude") {
      if (kind === "codex") assert.equal(probe.args.at(-1), "-");
      assert.ok(probe.stdin.includes(longTitle), `${kind} stdin missing full brief`);
    } else if (kind === "gemini" || kind === "grok") {
      assert.ok(probe.promptText.includes(longTitle), `${kind} ACP stdin JSON-RPC missing full brief`);
      assert.doesNotMatch(probe.promptText, /Run marker:/);
      assert.doesNotMatch(probe.promptText, /^Read and execute the full instructions in /);
    } else {
      assert.match(probe.args.join(" "), /brief\.md/);
    }
  }

  // Described runner and direct rung.sh overflow / invalid mode (Rule 17) checks.
  const described = fixture({ custom: stub("described") });
  const descProbeScript = join(described.root, "probe.cjs");
  writeFileSync(descProbeScript, probeBody);
  const descAdd = gdd(described, ["work", "add", "--goal", described.goalId, "--title", longTitle, "--capability", "implement"]);
  assert.equal(descAdd.ok, true, JSON.stringify(descAdd));
  assert.equal(gdd(described, ["work", "add", "--goal", described.goalId, "--title", `Overflow padding companion ${"Keep boundary invariants. ".repeat(600)}`.trimEnd(), "--capability", "implement"]).ok, true);
  const descJson = join(described.root, "custom-p.json");
  writeFileSync(descJson, JSON.stringify({
    name: "custom-p",
    command: "custom",
    launch: ["run", "--model", "{model}", "{reasoning}", "{permissions}", "--ws", "{workspace}", "--prompt", "{prompt}"],
    permissions: { read_only: ["--mode", "read-only"], workspace_write: ["--mode", "write"] },
    reasoning: { none: [], minimal: [], low: [], medium: [], high: ["--effort", "high"], xhigh: [], max: [] },
    usage: "none",
  }));
  assert.equal(gdd(described, ["models", "provider", "add", "--file", descJson, "--approved-by", "Fixture Person"]).ok, true);
  setLadder(described, "coder", ["custom-p m1 high"]);
  const descProbe = join(described.root, "desc-probe.json");
  const descDry = gdd(described, ["run", "--role", "coder", "--goal", described.goalId, "--node", descAdd.event.payload.node_id, "--dry-run"]);
  assert.equal(descDry.ok, true, JSON.stringify(descDry));
  assert.ok(Buffer.byteLength(descDry.command_line, "utf8") < 4096);
  gdd(described, ["run", "--role", "coder", "--goal", described.goalId, "--node", descAdd.event.payload.node_id], { GDD_PROBE_OUT: descProbe, GDD_PROBE_SCRIPT: descProbeScript });
  const dProbe = JSON.parse(readFileSync(descProbe, "utf8"));
  assert.ok(dProbe.totalArgv < 4096);
  assert.match(dProbe.args.join(" "), /brief\.md/);

  const rungScript = fileURLToPath(new URL("../scripts/rung.sh", import.meta.url));
  const badMode = spawnSync(windowsGitBash(), ["-c", `source "$1"; WS=/; PROMPT=p; RUNG_SANDBOX=read-only; RUNG_CONTROLLER=1; RUNG_PROMPT_MODE=bogus; RUNG_DRY_RUN=1; invoke_rung codex m high codex 0`, "--", rungScript], { encoding: "utf8" });
  assert.equal(badMode.status, 125);
  assert.match(badMode.stderr, /unknown RUNG_PROMPT_MODE bogus/);
  const noBrief = spawnSync(windowsGitBash(), ["-c", `source "$1"; WS=/; PROMPT=p; BRIEF=; RUNG_SANDBOX=read-only; RUNG_CONTROLLER=1; RUNG_PROMPT_MODE=brief-file; RUNG_DRY_RUN=1; invoke_rung codex m high codex 0`, "--", rungScript], { encoding: "utf8" });
  assert.equal(noBrief.status, 125);
  assert.match(noBrief.stderr, /requires BRIEF/);
  const missingBrief = spawnSync(windowsGitBash(), ["-c", `source "$1"; WS=/; PROMPT=p; BRIEF=/nonexistent/brief.md; RUNG_SANDBOX=read-only; RUNG_CONTROLLER=1; RUNG_PROMPT_MODE=brief-file; invoke_rung codex m high codex 0`, "--", rungScript], { encoding: "utf8" });
  assert.equal(missingBrief.status, 125);
  assert.match(missingBrief.stderr, /BRIEF file not found/);

  // Direct rung.sh with >40 KB inline PROMPT compacts via scratch brief without >4 KB argv.
  const hugePromptOut = join(f.root, "direct-rung-out.json");
  const directRes = spawnSync(windowsGitBash(), ["-c", `
    source "$1"
    WS="$2"
    PROMPT="$(node -e 'process.stdout.write("H".repeat(45000))')"
    BRIEF=
    RUNG_SANDBOX=workspace-write
    RUNG_CONTROLLER=1
    invoke_rung codex m high codex 0
  `, "--", rungScript, f.root], { encoding: "utf8", env: withPath({ ...process.env, HOME: f.home, GDD_PROBE_OUT: hugePromptOut, GDD_PROBE_SCRIPT: probeScriptPath }, [f.pathEnv, process.env.PATH].filter(Boolean).join(delimiter)) });
  assert.equal(directRes.status, 0, directRes.stderr);
  const directProbe = JSON.parse(readFileSync(hugePromptOut, "utf8"));
  assert.ok(directProbe.totalArgv < 4096, `direct rung argv=${directProbe.totalArgv}`);
  assert.equal(directProbe.stdin.length, 45000);
});

// verifies: B-9eb0f797, B-2ed4df47
test("gdd run on DEC-* guides planner and advisor in dry-run and credits proposals, review evidence, and findings as progress", () => {
  const f = fixture({
    codex: [
      'printf "%s" "$*" > "${0%/*}/../prompt.txt"',
      'G="node $GDD_TEST_CONTROLLER --workspace $GDD_TEST_WS"',
      'if [ "$GDD_TEST_MODE" = "propose" ]; then',
      '  $G decide propose --goal "$GDD_TEST_GOAL" --node "$GDD_TEST_DEC" --proposal "$GDD_TEST_PROPOSAL" >/dev/null || exit 11',
      'elif [ "$GDD_TEST_MODE" = "review" ]; then',
      '  $G evidence record --goal "$GDD_TEST_GOAL" --subject "$GDD_TEST_DEC" --kind independent_review --verdict pass --summary "decision reviewed at HEAD" >/dev/null || exit 12',
      'elif [ "$GDD_TEST_MODE" = "finding" ]; then',
      '  $G finding add --goal "$GDD_TEST_GOAL" --classification defect --summary "Decision missing option" --why "Option C is needed before resolving this decision" --affects "$GDD_TEST_DEC" >/dev/null || exit 13',
      'elif [ "$GDD_TEST_MODE" = "wrong_kind" ]; then',
      '  $G evidence record --goal "$GDD_TEST_GOAL" --subject "$GDD_TEST_DEC" --kind test --verdict pass --summary "wrong evidence kind" >/dev/null || exit 14',
      'fi',
    ].join("\n"),
  });
  setLadder(f, "planner", ["codex planner-model high"]);
  setLadder(f, "advisor", ["codex advisor-model high"]);

  // Create an outcome-preserving decision (assessment routing)
  const req = gdd(f, [
    "decide", "request", "--goal", f.goalId,
    "--question", "Which internal helper name should be used?",
    "--option", "Keep helperA",
    "--option", "Rename helperB",
    "--trigger", "material_intent_change",
    "--recommend", "Keep helperA",
  ]);
  assert.equal(req.ok, true, JSON.stringify(req));
  const decId = req.event.payload.node_id;

  // Dry-run planner & advisor briefs
  const dryPlanner = gdd(f, ["run", "--role", "planner", "--goal", f.goalId, "--node", decId, "--dry-run"]);
  assert.equal(dryPlanner.ok, true, JSON.stringify(dryPlanner));
  assert.match(dryPlanner.command_line, /decide propose --goal .* --node DEC-/);

  const dryAdvisor = gdd(f, ["run", "--role", "advisor", "--goal", f.goalId, "--node", decId, "--dry-run"]);
  assert.equal(dryAdvisor.ok, true, JSON.stringify(dryAdvisor));
  assert.match(dryAdvisor.command_line, /evidence record --goal .* --subject DEC-.* --kind independent_review/);

  // Stubbed planner records a valid proposal -> succeeded
  const coverage = { delivered_behavior: "Same delivery", remaining_checks: ["Regression check"], removed_checks: [], removal_reason: "No checks removed" };
  const effect = { verdict: "absent", rationale: "No retained consequence", evidence_refs: [] };
  const proposalJson = JSON.stringify({
    protocol: "gdd-decision-proposal/1",
    selected: "Keep helperA",
    rejected: [{ option: "Rename helperB", reason: "No behavior change needed" }],
    rationale: "Internal naming preserves the goal outcome and all constraints.",
    outcome_ids: [],
    constraint_ids: [],
    evidence_refs: [],
    coverage_before: coverage,
    coverage_after: coverage,
    effects: { outcome_scope: effect, destructive_irreversible: effect, trust_regulated_data: effect, breaking: effect, planned_break_authorization: null },
  });
  const sharedEnv = {
    GDD_TEST_CONTROLLER: controller,
    GDD_TEST_WS: f.root,
    GDD_TEST_GOAL: f.goalId,
    GDD_TEST_DEC: decId,
    GDD_TEST_PROPOSAL: proposalJson,
  };
  const planned = gdd(f, ["run", "--role", "planner", "--goal", f.goalId, "--node", decId], { ...sharedEnv, GDD_TEST_MODE: "propose" });
  assert.equal(planned.ok, true, JSON.stringify(planned));
  assert.equal(planned.status, "succeeded", JSON.stringify(planned));
  assert.ok(events(f).some((e) => e.type === "decision.proposed" && e.payload?.proposal?.decision_id === decId));

  // Stubbed advisor with wrong kind ("test") -> no_progress
  const wrongKind = gdd(f, ["run", "--role", "advisor", "--goal", f.goalId, "--node", decId], { ...sharedEnv, GDD_TEST_MODE: "wrong_kind" });
  assert.equal(wrongKind.status, "no_progress", JSON.stringify(wrongKind));

  // Stubbed advisor with kind "review" -> succeeded
  const reviewed = gdd(f, ["run", "--role", "advisor", "--goal", f.goalId, "--node", decId], { ...sharedEnv, GDD_TEST_MODE: "review" });
  assert.equal(reviewed.status, "succeeded", JSON.stringify(reviewed));

  // Stubbed advisor adding a finding affecting DEC-* -> succeeded
  const found = gdd(f, ["run", "--role", "advisor", "--goal", f.goalId, "--node", decId], { ...sharedEnv, GDD_TEST_MODE: "finding" });
  assert.equal(found.status, "succeeded", JSON.stringify(found));
});

// verifies: B-c6d58b95, B-9eb0f797, B-351761cb, B-26ab1999, B-dbffe079
test("gdd run executes a described protocol:acp provider with read-only sandbox, >16 KiB brief, and usage:acp source:read cost coverage", () => {
  const aux = fixtureDir("gdd-run-desc-acp-");
  const descAcpBody = mockAgyBody(aux, { filename: "mock-run-desc-acp.mjs" });
  const f = fixture({ "my-acp": descAcpBody });
  const descPath = join(aux, "my-acp.json");
  writeFileSync(descPath, JSON.stringify({
    name: "my-acp",
    protocol: "acp",
    command: "my-acp",
    args: ["--acp-mode"],
    permissions: { read_only: "plan", workspace_write: "accept-edits" },
    config_options: { model: "model", reasoning: "reasoning_effort", mode: "mode" },
    usage: "acp",
  }));
  assert.equal(gdd(f, ["models", "provider", "add", "--file", descPath, "--approved-by", "tester"]).ok, true);
  assert.equal(gdd(f, ["models", "set", "--role", "advisor", "--rung", "my-acp m1 high", "--approved-by", "tester"]).ok, true);

  const dry = gdd(f, ["run", "--role", "advisor", "--goal", f.goalId, "--dry-run"]);
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(dry.sandbox, "read-only");
  assert.match(dry.command_line, /acp-rung\.mjs'?\s+# target: .*my-acp'? --acp-mode$/);

  const longTitle = `Described ACP >16KiB prompt ${"Preserve invariant. ".repeat(650)}`.trimEnd();
  const added = gdd(f, ["work", "add", "--goal", f.goalId, "--title", longTitle, "--capability", "implement"]);
  assert.equal(added.ok, true, JSON.stringify(added));
  const probeOut = join(aux, "probe.json");
  const res = gdd(f, ["run", "--role", "advisor", "--goal", f.goalId, "--node", added.event.payload.node_id], {
    GDD_MOCK_AGY_PROBE_OUT: probeOut,
    GDD_MOCK_AGY_REPLY: "done\n",
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.sandbox, "read-only");
  assert.equal(res.usage_recorded, 1, JSON.stringify(res));
  const probe = JSON.parse(readFileSync(probeOut, "utf8"));
  assert.ok(probe.promptText.includes(longTitle), "described ACP stdin JSON-RPC missing full >16KiB prompt");
  assert.doesNotMatch(probe.promptText, /^Read and execute the full instructions in /);
  const [record] = ledgerRecords(f.root);
  assert.equal(record.provider, "my-acp");
  assert.equal(record.source, "read");
  assert.equal(record.tokens.input, 30);
});

// verifies: B-6f8ed47f, B-2ec16d12
test("gdd run leaves zero gdd-run-rung-* entries in TMPDIR after --dry-run and normal invocations", async () => {
  const probeOut = { file: "" };
  const body = `"${process.execPath}" -e '
    const fs = require("fs"), path = require("path");
    const tmp = process.env.TMPDIR;
    const runDirs = fs.readdirSync(tmp).filter((n) => n.startsWith("gdd-run-rung-"));
    const brief = fs.readdirSync(tmp).filter((n) => n.startsWith("gdd-rung-brief-"));
    const data = {
      runModes: runDirs.map((n) => fs.statSync(path.join(tmp, n)).mode & 0o777),
      briefModes: brief.map((n) => fs.statSync(path.join(tmp, n)).mode & 0o777),
    };
    if (process.env.GDD_PROBE_MODE_FILE) fs.writeFileSync(process.env.GDD_PROBE_MODE_FILE, JSON.stringify(data));
    if (process.env.GDD_TEST_SLEEP === "1") {
      if (process.env.GDD_TEST_READY_FILE) fs.writeFileSync(process.env.GDD_TEST_READY_FILE, "ready");
      setInterval(() => {}, 1000);
    }
  '`;
  const f = fixture({ claude: body });
  setLadder(f, "coder", ["claude some-model high"]);
  // fixture PATH excludes external mktemp; prove mktemp is absent so make_private_scratch_dir is exercised.
  if (process.platform !== "win32") {
    assert.equal(spawnSync("mktemp", [], { env: withPath({}, f.pathEnv) }).error?.code, "ENOENT");
  }
  const longTitle = `Long brief scratch probe ${"Preserve invariant. ".repeat(750)}`.trimEnd();
  const added = gdd(f, ["work", "add", "--goal", f.goalId, "--title", longTitle, "--capability", "implement"]);
  assert.equal(added.ok, true, JSON.stringify(added));
  const longNodeId = added.event.payload.node_id;

  const tmp = fixtureDir("gdd-run-tmp-leak-");
  probeOut.file = join(tmp, "modes.json");
  try {
    const dry = gdd(f, ["run", "--role", "coder", "--goal", f.goalId, "--node", longNodeId, "--dry-run"], { TMPDIR: tmp, TMP: tmp, TEMP: tmp });
    assert.equal(dry.ok, true, JSON.stringify(dry));
    assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith("gdd-run-rung-") || name.startsWith("gdd-rung-brief-")), []);

    const normal = gdd(f, ["run", "--role", "coder", "--goal", f.goalId, "--node", longNodeId], {
      TMPDIR: tmp,
      TMP: tmp,
      TEMP: tmp,
      GDD_PROBE_MODE_FILE: probeOut.file,
    });
    assert.equal(normal.ok, true, JSON.stringify(normal));
    const modes = JSON.parse(readFileSync(probeOut.file, "utf8"));
    assert.equal(modes.runModes.length, 1);
    if (process.platform !== "win32") {
      assert.equal(modes.runModes[0], 0o700);
    }
    assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith("gdd-run-rung-") || name.startsWith("gdd-rung-brief-")), []);

    const timed = gdd(f, ["run", "--role", "coder", "--goal", f.goalId, "--node", longNodeId, "--timeout", "1"], {
      TMPDIR: tmp,
      TMP: tmp,
      TEMP: tmp,
      GDD_TEST_SLEEP: "1",
    });
    assert.equal(timed.ok, true, JSON.stringify(timed));
    assert.equal(timed.status, "failed");
    assert.deepEqual(timed.tried.map((item) => item.outcome), ["timed out after 1s"]);
    assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith("gdd-run-rung-") || name.startsWith("gdd-rung-brief-")), []);

    if (process.platform !== "win32") {
      const readyFile = join(tmp, "ready.flag");
      const runRungScript = fileURLToPath(new URL("../scripts/run-rung.sh", import.meta.url));
      const stdoutPath = join(tmp, "rung.stdout");
      const stderrPath = join(tmp, "rung.stderr");
      const inlineEnv = {
        ...process.env,
        TMPDIR: tmp,
        TMP: tmp,
        TEMP: tmp,
        GDD_RUN_PROVIDER: "claude",
        GDD_RUN_MODEL: "m",
        GDD_RUN_REASONING: "high",
        GDD_RUN_COMMAND: "claude",
        GDD_RUN_ROLE: "coder",
        GDD_RUN_SANDBOX: "workspace-write",
        GDD_RUN_PROMPT: "x".repeat(17000),
        GDD_RUN_STDOUT: stdoutPath,
        GDD_RUN_STDERR: stderrPath,
        GDD_TEST_SLEEP: "1",
        GDD_TEST_READY_FILE: readyFile,
      };
      const childProc = spawn("bash", [runRungScript, f.root], {
        cwd: f.root,
        env: withPath(inlineEnv, f.pathEnv),
        stdio: ["ignore", "pipe", "pipe"],
      });
      const deadline = Date.now() + 10000;
      while (!existsSync(readyFile) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
      assert.equal(existsSync(readyFile), true, "run-rung.sh sleeping child never reached ready marker");
      const liveRunDirs = readdirSync(tmp).filter((n) => n.startsWith("gdd-run-rung-"));
      const liveBriefDirs = readdirSync(tmp).filter((n) => n.startsWith("gdd-rung-brief-"));
      assert.equal(liveRunDirs.length, 1);
      assert.equal(liveBriefDirs.length, 1);
      for (const n of [...liveRunDirs, ...liveBriefDirs]) {
        assert.equal(statSync(join(tmp, n)).mode & 0o777, 0o700);
      }
      childProc.kill("SIGTERM");
      await new Promise((r) => childProc.once("exit", r));
      assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith("gdd-run-rung-") || name.startsWith("gdd-rung-brief-")), []);

      const timedInline = spawnSync("bash", [runRungScript, f.root], {
        cwd: f.root,
        env: withPath({
          ...inlineEnv,
          GDD_RUN_TIMEOUT: "1",
          GDD_RUN_STDOUT: `${stdoutPath}.t`,
          GDD_RUN_STDERR: `${stderrPath}.t`,
          GDD_TEST_READY_FILE: "",
        }, f.pathEnv),
        encoding: "utf8",
      });
      assert.equal(timedInline.status, 124);
      assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith("gdd-run-rung-") || name.startsWith("gdd-rung-brief-")), []);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
