// Process designer: Rodney Willis
// `gdd mcp`: the controller's commands as MCP tools over stdio, with the
// same results and refusals as the command line and no approval tools.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { MCP_ALLOWED_COMMANDS, mcpTools, serveMcp } from "../lib/mcp.mjs";

const processRoot = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "");
const controller = join(processRoot, "gdd.mjs");
const NOW = "2026-10-28T12:00:00Z";

function workspace() {
  const dir = fixtureDir("gdd-mcp-");
  const init = spawnSync(process.execPath, [controller, "--workspace", dir, "--now", NOW, "init"], { encoding: "utf8" });
  assert.equal(init.status, 0, init.stderr);
  return dir;
}

/** Every response the server wrote for `requests`, sent as one stdin stream. */
function serve(dir, requests) {
  const input = requests.map((request) => (typeof request === "string" ? request : JSON.stringify(request))).join("\n");
  const run = spawnSync(process.execPath, [controller, "--workspace", dir, "mcp"], { encoding: "utf8", input });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

const cli = (dir, ...args) => {
  const run = spawnSync(process.execPath, [controller, "--workspace", dir, ...args, "--json"], { encoding: "utf8" });
  return JSON.parse(run.stdout);
};

const call = (id, name, args) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

// verifies: B-42eaa03c, B-b41b0a96
test("gdd mcp answers initialize and exposes only the explicit allowlist and safe flags", () => {
  const dir = workspace();
  const [init, list] = serve(dir, [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
  ]);
  assert.equal(init.id, 1);
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.deepEqual(init.result.capabilities, { tools: { listChanged: false } });
  assert.equal(init.result.serverInfo.name, "gdd");

  const names = JSON.parse(spawnSync(process.execPath, [controller, "help", "--json"], { encoding: "utf8" }).stdout).commands;
  const tools = list.result.tools.map((tool) => tool.name);
  assert.deepEqual(
    [...tools].sort(),
    [...MCP_ALLOWED_COMMANDS].map((cmd) => cmd.replaceAll(" ", "_")).sort(),
  );
  for (const excluded of ["goal accept", "plan approve", "session start", "models set", "release deploy", "decide answer", "report", "session continue", "mcp", "release ready", "test all"]) {
    assert.ok(names.includes(excluded));
    assert.ok(!tools.includes(excluded.replaceAll(" ", "_")), `${excluded} must not be exposed as an MCP tool`);
  }
  for (const agentCommand of ["status", "next", "ideas", "evidence record", "goal start", "work done", "finding add", "decide request", "models resolve"]) {
    assert.ok(tools.includes(agentCommand.replaceAll(" ", "_")), `${agentCommand} is a tool`);
  }
  for (const tool of list.result.tools) {
    assert.ok(names.includes(tool.name.replaceAll("_", " ")), `${tool.name} is a command help --json names`);
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.inputSchema.additionalProperties, false);
    for (const withheld of ["approved-by", "manual", "workspace", "process-root", "json", "text", "actor", "now", "operation-id"]) {
      assert.ok(!(withheld in tool.inputSchema.properties), `${tool.name} offers no --${withheld}`);
    }
  }
  const evidence = list.result.tools.find((tool) => tool.name === "evidence_record").inputSchema.properties;
  assert.deepEqual(evidence.goal, { type: "string" });
  assert.equal("certification-config" in evidence, false);
  const propose = list.result.tools.find((tool) => tool.name === "decide_propose").inputSchema.properties;
  assert.deepEqual(propose.proposal, { type: "string" }, "an inline proposal is a JSON string, not a boolean");
  assert.equal("proposal-file" in propose, false);
  const modelsResolve = list.result.tools.find((tool) => tool.name === "models_resolve").inputSchema.properties;
  assert.equal("prompt-file" in modelsResolve, false);
  assert.equal("launch-words" in modelsResolve, false);
  const surfacesCheck = list.result.tools.find((tool) => tool.name === "surfaces_check").inputSchema.properties;
  assert.equal("install-root" in surfacesCheck, false);
  const relocate = list.result.tools.find((tool) => tool.name === "behavior_relocate").inputSchema.properties;
  assert.equal("stdin-json" in relocate, false);

  assert.throws(
    () => mcpTools(names.filter((n) => n !== "status"), { commands: {}, global_flags: {} }, {}),
    /MCP_ALLOWED_COMMANDS names status/,
  );
});

// verifies: B-42eaa03c
test("a reply longer than 64 KiB arrives whole over a pipe as one JSON-RPC message", () => {
  const dir = workspace();
  const run = spawnSync(process.execPath, [controller, "--workspace", dir, "mcp"], {
    encoding: "utf8",
    input: `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "contract", arguments: {} } })}\n`,
  });
  assert.equal(run.status, 0, run.stderr);
  assert.ok(run.stdout.endsWith("\n"), "the reply line is terminated");
  const lines = run.stdout.slice(0, -1).split("\n");
  assert.equal(lines.length, 1, "one message");
  assert.ok(Buffer.byteLength(lines[0]) > 64 * 1024, `reply is ${Buffer.byteLength(lines[0])} bytes`);
  const reply = JSON.parse(lines[0]);
  assert.equal(reply.id, 1);
  assert.equal(reply.result.structuredContent.ok, true);
});

// verifies: B-42eaa03c
test("a write error other than EAGAIN is thrown, not swallowed", () => {
  const dir = fixtureDir("gdd-mcp-write-");
  const requests = join(dir, "requests.jsonl");
  writeFileSync(requests, `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })}\n`);
  const input = openSync(requests, "r");
  const readOnly = openSync(requests, "r");
  try {
    assert.throws(() => serveMcp({ tools: { tools: [] } }, { input, output: readOnly }), { code: "EBADF" });
  } finally {
    closeSync(input);
    closeSync(readOnly);
  }
});

// verifies: B-991a951f
test("a tools/call of status, next or ideas returns the command's --json result, refusals unchanged", () => {
  const dir = workspace();
  const responses = serve(dir, [
    call(1, "ideas", {}),
    call(2, "status", {}),
    call(3, "next", {}),
    call(4, "goal_close", { goal: "no-such-goal" }),
  ]);
  const expected = [["ideas"], ["status"], ["next"], ["goal", "close", "--goal", "no-such-goal"]].map((args) => cli(dir, ...args));
  responses.forEach((response, index) => {
    assert.equal(response.id, index + 1);
    assert.deepEqual(response.result.structuredContent, expected[index]);
    assert.deepEqual(JSON.parse(response.result.content[0].text), expected[index]);
    assert.equal(response.result.isError, expected[index].ok === false);
  });
  assert.equal(expected[3].ok, false);
  assert.equal(responses[3].result.structuredContent.code, expected[3].code);
});

// verifies: B-b41b0a96, B-42eaa03c
test("a call carrying withheld authority, server-global, or host-path flags is invalid input and runs nothing", () => {
  const dir = workspace();
  const start = { title: "T", outcome: "O", success: ["S"], technical: "a technical goal for this test", "legacy-source": "test" };
  const responses = serve(dir, [
    call(1, "goal_start", { ...start, "approved-by": "Someone" }),
    call(2, "evidence_record", { goal: "x", subject: ["SC-0001"], kind: "test", verdict: "pass", summary: "s", manual: true }),
    call(3, "status", { "no-such-flag": "x" }),
    call(4, "status", { full: "yes" }),
    call(5, "no_such_tool", {}),
    call(6, "status", { now: NOW }),
    call(7, "status", { actor: "human" }),
    call(8, "decide_propose", { "proposal-file": "/etc/passwd" }),
    call(9, "certify_brief", { goal: "GOAL-1", "certification-config": "/etc/passwd" }),
    call(10, "evidence_record", { goal: "GOAL-1", subject: ["SC-0001"], kind: "test", verdict: "pass", summary: "s", "certification-config": "/etc/passwd" }),
    call(11, "models_resolve", { role: "coder", "prompt-file": "/etc/passwd" }),
    call(12, "models_resolve", { role: "coder", "launch-words": true }),
    call(13, "surfaces_check", { "install-root": "/tmp" }),
    call(14, "behavior_relocate", { "stdin-json": true }),
    call(15, "certify_run", {}),
    call(16, "report", {}),
    call(17, "session_continue", {}),
    "not json",
    { jsonrpc: "2.0", id: 18, method: "resources/list" },
  ]);
  assert.deepEqual(
    responses.map((response) => response.error?.code),
    [...Array(17).fill(-32602), -32700, -32601],
  );
  assert.equal(responses[0].error.data.flag, "approved-by");
  assert.equal(responses[1].error.data.flag, "manual");
  assert.equal(responses[5].error.data.flag, "now");
  assert.equal(responses[6].error.data.flag, "actor");
  assert.equal(responses[7].error.data.flag, "proposal-file");
  assert.equal(responses[8].error.data.flag, "certification-config");
  assert.equal(responses[9].error.data.flag, "certification-config");
  assert.equal(responses[10].error.data.flag, "prompt-file");
  assert.equal(responses[11].error.data.flag, "launch-words");
  assert.equal(responses[12].error.data.flag, "install-root");
  assert.equal(responses[13].error.data.flag, "stdin-json");
  const goals = join(dir, ".gdd", "goals");
  assert.deepEqual(existsSync(goals) ? readdirSync(goals) : [], []);
});

// verifies: B-42eaa03c
test("JSON that is not a JSON-RPC 2.0 request is invalid request; a notification gets no reply", () => {
  const dir = workspace();
  const responses = serve(dir, [
    "[1,2]",
    { jsonrpc: "1.0", id: 1, method: "ping" },
    { jsonrpc: "2.0", id: 2 },
    { jsonrpc: "2.0", id: 3, method: 7 },
    "null",
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 4, method: "ping" },
  ]);
  assert.deepEqual(responses.map((response) => [response.id, response.error?.code]), [[null, -32600], [1, -32600], [2, -32600], [3, -32600], [null, -32600], [4, undefined]]);
  assert.deepEqual(responses[5].result, {});
});

// verifies: B-42eaa03c, B-b41b0a96
test("mcpTools fails fast when contract names omit an allowlisted command, and call rejects unrecognized flags", () => {
  assert.throws(() => mcpTools(["status"], { global_flags: {}, commands: {} }, "status"), /MCP_ALLOWED_COMMANDS names/);
  const dir = workspace();
  const responses = serve(dir, [
    { jsonrpc: "2.0", id: 1, method: "initialize" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "status", arguments: { "not-a-flag": "x" } } },
  ]);
  assert.equal(responses[1].error?.code, -32602);
});
