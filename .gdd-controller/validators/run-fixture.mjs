// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { populateToolBin, withPath } from "./fakegit-fixture.mjs";
import { fixtureControllerArgs } from './session-fixture.mjs';
import { targetedRunGoal } from "./legacy-close-fixture.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

// governs: none
export const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
// governs: none
export const NOW = "2026-10-02T12:00:00Z";

/**
 * A git repository with one goal holding one implement work item, and a bin
 * dir of fake provider CLIs that append their argv to calls.log and then run
 * the body given. PATH is that bin dir alone, with the tools the controller
 * and the scripts need linked into it.
 */
// governs: none
export function fixture(bodies = {}) {
  const root = fixtureDir("gdd-run-");
  const home = join(root, "home");
  mkdirSync(home);
  const bin = join(root, "bin");
  mkdirSync(bin);
  const log = join(root, "calls.log");
  for (const [name, body] of Object.entries(bodies)) fake(bin, log, name, body);
  const pathDirs = populateToolBin(bin, ["node", "bash", "sh", "sleep", "rm", "mkdir", "git", "env", "cat"].filter((tool) => !bodies[tool]));
  const pathEnv = pathDirs.join(delimiter);
  const f = { root, bin, log, home, pathEnv };
  git(root, "init", "-q");
  git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base");
  assert.equal(gdd(f, ["init"]).ok, true);
  const captured = gdd(f, ["behavior", "capture", "--statement", "The probe prints nothing.", "--applies-to", "src/probe.mjs", "--defect", "it should print the time"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const started = gdd(f, ["goal", "start", "--title", "Probe run", "--outcome", "the probe prints the time", "--success", "the time is printed",
    "--slug", "probe", "--input-form", "none|run fixtures exercise the runner only", "--from-defect", captured.behavior_id]);
  assert.equal(started.ok, true, JSON.stringify(started));
  targetedRunGoal(f.root, started.goal_id);
  f.goalId = started.goal_id;
  const added = gdd(f, ["work", "add", "--goal", f.goalId, "--title", "print the time", "--capability", "implement"]);
  assert.equal(added.ok, true, JSON.stringify(added));
  f.workId = added.event.payload.node_id;
  return f;
}

// governs: none
export function fake(bin, log, name, body) {
  writeFileSync(join(bin, name), `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> "${log.replace(/\\/g, "/")}"\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

// governs: none
export function git(root, ...args) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}

/** The controller on the fixture, with PATH the fixture's bin dir. */
// governs: none
export function gdd(f, args, env = {}) {
  const pathValue = Object.prototype.hasOwnProperty.call(env, "PATH") ? env.PATH : f.pathEnv;
  const childEnv = withPath({ ...process.env, HOME: f.home, GDD_GATES_RUNNING: "1", ...env }, pathValue);
  // A developer's shell must not point a fixture at the real session home.
  for (const name of ["GDD_CLAUDE_SESSION_ROOT", "GDD_CODEX_SESSION_ROOT", "GDD_GROK_SESSION_ROOT", "GDD_GEMINI_SESSION_ROOT"]) {
    if (!(name in env)) delete childEnv[name];
  }
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", f.root, "--actor", "agent", "--now", NOW, "--json", ...args]),
    { encoding: "utf8", env: childEnv });
  try { return JSON.parse(result.stdout); } catch { return { ok: false, raw: result.stdout, stderr: result.stderr }; }
}

/** The same, without blocking the test, so a fixture server in this process can answer. */
// governs: none
export function gddAsync(f, args, env = {}) {
  const pathValue = Object.prototype.hasOwnProperty.call(env, "PATH") ? env.PATH : f.pathEnv;
  const childEnv = withPath({ ...process.env, HOME: f.home, GDD_GATES_RUNNING: "1", ...env }, pathValue);
  for (const name of ["GDD_CLAUDE_SESSION_ROOT", "GDD_CODEX_SESSION_ROOT", "GDD_GROK_SESSION_ROOT", "GDD_GEMINI_SESSION_ROOT"]) {
    if (!(name in env)) delete childEnv[name];
  }
  const child = spawn(process.execPath, fixtureControllerArgs([controller, "--workspace", f.root, "--actor", "agent", "--now", NOW, "--json", ...args]),
    { env: childEnv });
  let stdout = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.resume();
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", () => { try { resolve(JSON.parse(stdout)); } catch { resolve({ ok: false, raw: stdout }); } });
  });
}

// governs: none
export function setLadder(f, role, rungs) {
  const set = gdd(f, ["models", "set", "--role", role, ...rungs.flatMap((rung) => ["--rung", rung]), "--approved-by", "tester"]);
  assert.equal(set.ok, true, JSON.stringify(set));
}

// governs: none
export const calls = (f) => (existsSync(f.log) ? readFileSync(f.log, "utf8").trim().split(/\r?\n(?=(?:codex|claude|grok|copilot|agy) )/) : []);
// governs: none
export const events = (f) => readFileSync(join(f.root, ".gdd/goals", f.goalId, "events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
// governs: none
export const runEvents = (f) => events(f).filter((event) => event.type.startsWith("run."));

/** Reusable mock `agy acp` stdio JSON-RPC v1 server script for integration tests. */
// governs: none
export const MOCK_AGY_ACP_SCRIPT = `
import { createInterface } from "node:readline";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const cliIdx = args.indexOf("--cli_dir_name");
const cliDirName = cliIdx !== -1 ? args[cliIdx + 1] : null;
let settingsSnapshot = null;
if (cliDirName && process.env.HOME) {
  const sp = join(process.env.HOME, ".gemini", "antigravity-cli", cliDirName, "settings.json");
  if (existsSync(sp)) settingsSnapshot = JSON.parse(readFileSync(sp, "utf8"));
}
const sessionId = process.env.GDD_MOCK_AGY_SESSION_ID || "conv-run-1";
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
let seq = 1;
const pending = new Map();
const ask = (method, params) => new Promise((resolve) => {
  const id = "m-" + (seq++);
  pending.set(id, resolve);
  send({ jsonrpc: "2.0", id, method, params });
});
let configured = {};
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (!msg.method && msg.id && pending.has(msg.id)) {
    const r = pending.get(msg.id); pending.delete(msg.id); r(msg); return;
  }
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, authMethods: [] } });
    return;
  }
  if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId, modes: ["plan", "default", "accept-edits"], configOptions: [
      { id: "model", type: "select", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon" }, { value: "gemini-4-hydrogen" }, { value: "m-gemini" }] },
      { id: "thought_level", type: "select", currentValue: "high", options: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "xhigh" }] },
      { id: "mode", type: "select", currentValue: "default", options: [{ value: "plan" }, { value: "default" }, { value: "accept-edits" }] }
    ] } });
    return;
  }
  if (msg.method === "session/set_config_option") {
    if (process.env.GDD_MOCK_AGY_CONFIG_ERR && msg.params?.configId === "thought_level") {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: Number(process.env.GDD_MOCK_AGY_CONFIG_ERR), message: "unsupported" } });
      return;
    }
    configured[msg.params.configId] = msg.params.value;
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "session/prompt") {
    if (process.env.GDD_MOCK_AGY_HANG === "1") {
      setInterval(() => {}, 1000);
      return;
    }
    const promptText = Array.isArray(msg.params?.prompt) ? msg.params.prompt.map((p) => p.text || "").join("") : "";
    if (process.env.GDD_MOCK_AGY_PROBE_OUT) {
      writeFileSync(process.env.GDD_MOCK_AGY_PROBE_OUT, JSON.stringify({
        args,
        maxArg: args.reduce((m, a) => Math.max(m, Buffer.byteLength(a, "utf8")), 0),
        totalArgv: args.reduce((s, a) => s + Buffer.byteLength(a, "utf8"), 0),
        promptText,
        promptEnvLen: Buffer.byteLength(process.env.GDD_RUN_PROMPT || "", "utf8"),
        settingsSnapshot,
        configured,
        cwd: process.cwd(),
      }));
    }
    if (process.env.GDD_MOCK_AGY_ASK_PERM) {
      const probes = JSON.parse(process.env.GDD_MOCK_AGY_ASK_PERM);
      const replies = [];
      for (const probe of probes) {
        const res = await ask("session/request_permission", {
          sessionId,
          toolCall: { toolCallId: "tc-" + seq, kind: probe.kind, rawInput: probe.rawInput || {} },
          options: [{ optionId: "allow-once", kind: "allow_once" }, { optionId: "reject-once", kind: "reject_once" }],
        });
        replies.push({ kind: probe.kind, rawInput: probe.rawInput || {}, result: res.result });
      }
      if (process.env.GDD_MOCK_AGY_PERM_OUT) appendFileSync(process.env.GDD_MOCK_AGY_PERM_OUT, JSON.stringify(replies) + "\\n");
    }
    if (process.env.GDD_MOCK_AGY_MUTATE_FILE) {
      writeFileSync(join(process.cwd(), process.env.GDD_MOCK_AGY_MUTATE_FILE), "mutated by mock agy\\n");
    }
    if (process.env.GDD_MOCK_AGY_MOVE_NODE === "1") {
      const c = process.env.GDD_TEST_CONTROLLER, ws = process.env.GDD_TEST_WS, g = process.env.GDD_TEST_GOAL, w = process.env.GDD_TEST_WORK;
      spawnSync(process.execPath, [c, "--workspace", ws, "work", "start", "--goal", g, "--node", w], { encoding: "utf8" });
      spawnSync(process.execPath, [c, "--workspace", ws, "work", "done", "--goal", g, "--node", w, "--satisfies", "SC-0001", "--claim", "quiet acp completion"], { encoding: "utf8" });
    }
    if (process.env.GDD_MOCK_AGY_WRITE_TRANSCRIPT === "1" && process.env.GDD_GEMINI_SESSION_ROOT) {
      const writeTx = (id, content, tsBase) => {
        const d = join(process.env.GDD_GEMINI_SESSION_ROOT, id, ".system_generated", "logs");
        mkdirSync(d, { recursive: true });
        const rows = [
          { type: "USER_INPUT", created_at: "2026-10-02T12:00:00Z", content },
          { type: "PLANNER_RESPONSE", created_at: "2026-10-02T12:00:02Z", model: "gemini-4-neon-high", input_tokens: 30, cache_read_tokens: 10, output_tokens: 6, tool_calls: [] },
          { type: "PLANNER_RESPONSE", created_at: "2026-10-02T12:00:05Z", model: "gemini-4-neon-high", input_tokens: 12, cache_read_tokens: 0, output_tokens: 4, thinking_tokens: 2 },
        ];
        writeFileSync(join(d, "transcript.jsonl"), rows.map((r) => JSON.stringify(r)).join("\\n") + "\\n");
      };
      writeTx(sessionId, promptText);
      if (process.env.GDD_GEMINI_FOREIGN === "1") {
        writeTx("conv-foreign", "Run brief: GOAL-2026-11-someone-else");
      }
    }
    let reply = "";
    if (process.env.GDD_MOCK_AGY_EMPTY !== "1") {
      if (process.env.GDD_MOCK_AGY_USE_REPORT_FILE === "1" && process.env.GDD_REPORT_FILE) {
        reply = readFileSync(process.env.GDD_REPORT_FILE, "utf8");
      } else {
        reply = process.env.GDD_MOCK_AGY_REPLY ?? "done\\n";
      }
    }
    if (reply) {
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply } } } });
    }
    const usage = process.env.GDD_MOCK_AGY_USAGE ? JSON.parse(process.env.GDD_MOCK_AGY_USAGE) : { inputTokens: 30, cachedReadTokens: 10, outputTokens: 6 };
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn", usage } });
    return;
  }
  if (msg.method === "session/close") {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    setTimeout(() => process.exit(0), 5);
  }
});
`;

/** Write MOCK_AGY_ACP_SCRIPT and return a shell shim body for fake `agy`. */
// governs: none
export function mockAgyBody(dir, { filename = "mock-agy-acp.mjs", envPrefix = "" } = {}) {
  const serverPath = join(dir, filename);
  writeFileSync(serverPath, MOCK_AGY_ACP_SCRIPT, "utf8");
  return `${envPrefix}exec "${process.execPath.replaceAll("\\", "/")}" "${serverPath.replaceAll("\\", "/")}" "$@"`;
}

// governs: none
export const SESSION_WRITER = `
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const root = process.env.GDD_TEST_WS;
const mode = process.env.GDD_SESSION_MODE;
if (mode === "claude") {
  const dir = join(process.env.GDD_CLAUDE_SESSION_ROOT, root.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const line = (n, input, output) => JSON.stringify({
    type: "assistant", timestamp: "2026-10-02T12:00:0" + n + ".000Z", cwd: root, sessionId: "sess-1", effort: "high",
    message: { id: "m" + n, model: "probe-model", usage: { input_tokens: input, output_tokens: output }, content: [{ type: "text", text: "x" }] },
  });
  writeFileSync(join(dir, "session.jsonl"), line(1, 10, 4) + "\\n" + line(2, 7, 3) + "\\n");
  writeFileSync(join(dir, "garbage.jsonl"), "{\\"type\\":\\"not-a-session\\"}\\n");
} else if (mode === "codex") {
  const dir = join(process.env.CODEX_HOME, "sessions", "2026", "10", "02");
  mkdirSync(dir, { recursive: true });
  const rows = [
    { type: "session_meta", timestamp: "2026-10-02T12:00:00.000Z", payload: { id: "sess1", cwd: root } },
    { type: "turn_context", timestamp: "2026-10-02T12:00:01.000Z", payload: { model: "local-model", effort: "low" } },
    { type: "event_msg", timestamp: "2026-10-02T12:00:02.000Z", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 5, output_tokens: 2 } } } },
    { type: "not-a-real-type", timestamp: "2026-10-02T12:00:03.000Z" },
  ];
  writeFileSync(join(dir, "rollout-test.jsonl"), rows.map((row) => JSON.stringify(row)).join("\\n") + "\\n");
} else if (mode === "gemini") {
  const dir = join(process.env.GDD_GEMINI_SESSION_ROOT, "conv-run-1", ".system_generated", "logs");
  mkdirSync(dir, { recursive: true });
  const prompt = process.argv[process.argv.indexOf("-p") + 1];
  const rows = (content) => [
    { type: "USER_INPUT", created_at: "2026-10-02T12:00:00Z", content },
    { type: "PLANNER_RESPONSE", created_at: "2026-10-02T12:00:02Z", model: "gemini-4-neon-high", input_tokens: 30, cache_read_tokens: 10, output_tokens: 6, tool_calls: [] },
    { type: "PLANNER_RESPONSE", created_at: "2026-10-02T12:00:05Z", model: "gemini-4-neon-high", input_tokens: 12, cache_read_tokens: 0, output_tokens: 4, thinking_tokens: 2 },
  ];
  writeFileSync(join(dir, "transcript.jsonl"), rows(prompt).map((row) => JSON.stringify(row)).join("\\n") + "\\n");
  if (process.env.GDD_GEMINI_FOREIGN === "1") {
    // Another repository's, or another goal's concurrent run's, agy session born in the same window.
    const other = join(process.env.GDD_GEMINI_SESSION_ROOT, "conv-foreign", ".system_generated", "logs");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, "transcript.jsonl"), rows("Run brief: GOAL-2026-11-someone-else").map((row) => JSON.stringify(row)).join("\\n") + "\\n");
  }
}
`;

// governs: none
export function ledgerRecords(root) {
  const dir = join(root, ".gdd/usage");
  if (!existsSync(dir)) return [];
  const found = [];
  const walk = (current) => {
    for (const name of readdirSync(current)) {
      const path = join(current, name);
      let nested = null;
      try { nested = readdirSync(path); } catch { nested = null; }
      if (nested) walk(path);
      else if (name.endsWith(".json")) found.push(JSON.parse(readFileSync(path, "utf8")));
    }
  };
  walk(dir);
  return found;
}
