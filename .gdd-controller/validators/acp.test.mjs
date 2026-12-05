// Process designer: Rodney Willis
// Dual-target POSIX/win32 and mock-ACP-server tests for the Slice 1 ACP v1 client,
// adapter registry, isolation, closed tokenizer, and thin acp-rung entrypoint.
import { fixtureDir } from "./fixture-temp.mjs";
import { windowsGitBash, withPath } from "./fakegit-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  ACP_PROVIDERS,
  ACP_ROLES,
  ACP_SANDBOXES,
  GEMINI_READ_COMMAND_ALLOWS,
  GEMINI_WRITE_DENY_TOOLS,
  createAcpAdapter,
  createDescribedAcpAdapter,
  isAllowedReadOnlyCommand,
  pickPermissionOption,
  readAcpRungEnv,
  resolveUserHome,
  tokenizeSafeCommand,
} from "../lib/acp-adapters.mjs";
import { normalizeAcpUsage, parseAcpFrame, runAcpTurn } from "../lib/acp.mjs";
import { ingestAcpSidecars } from "../lib/session-sync.mjs";
import { readUsageRecords } from "../lib/usage.mjs";

const processRoot = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "");

const acpRungScript = fileURLToPath(new URL("../scripts/acp-rung.mjs", import.meta.url));
const acpAdaptersFile = fileURLToPath(new URL("../lib/acp-adapters.mjs", import.meta.url));

function writeMockAcpServer(dir, filename = "mock-acp.mjs") {
  const path = join(dir, filename);
  writeFileSync(path, [
    'import { createInterface } from "node:readline";',
    'import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";',
    'import { join } from "node:path";',
    'const logFile = process.env.MOCK_ACP_LOG || "";',
    'const argsFile = process.env.MOCK_ACP_ARGS_FILE || "";',
    'const failConfigCode = process.env.MOCK_ACP_CONFIG_ERR ? Number(process.env.MOCK_ACP_CONFIG_ERR) : null;',
    'const protoVersion = process.env.MOCK_ACP_PROTO ? Number(process.env.MOCK_ACP_PROTO) : 1;',
    'const sessionId = process.env.MOCK_ACP_SESSION_ID !== undefined ? process.env.MOCK_ACP_SESSION_ID : "sess-mock-1";',
    'const emitMalformed = process.env.MOCK_ACP_MALFORMED === "1";',
    'const replyText = process.env.MOCK_ACP_REPLY !== undefined ? process.env.MOCK_ACP_REPLY : "ACP mock OK";',
    'const askCommands = process.env.MOCK_ACP_ASK_COMMANDS ? JSON.parse(process.env.MOCK_ACP_ASK_COMMANDS) : [];',
    'const askKinds = process.env.MOCK_ACP_ASK_KINDS ? JSON.parse(process.env.MOCK_ACP_ASK_KINDS) : [];',
    'const askUnknownRpc = process.env.MOCK_ACP_UNKNOWN_RPC === "1";',
    'const promptErrCode = process.env.MOCK_ACP_PROMPT_ERR ? Number(process.env.MOCK_ACP_PROMPT_ERR) : null;',
    'const trapSigterm = process.env.MOCK_ACP_TRAP_SIGTERM === "1";',
    'const exitAfterPrompt = process.env.MOCK_ACP_EXIT_AFTER_PROMPT === "1";',
    'const exitOnPrompt = process.env.MOCK_ACP_EXIT_ON_PROMPT === "1";',
    'const modesNull = process.env.MOCK_ACP_MODES_NULL === "1";',
    'const legacyModesOnly = process.env.MOCK_ACP_LEGACY_MODES === "1";',
    'const metaUsage = process.env.MOCK_ACP_META_USAGE ? JSON.parse(process.env.MOCK_ACP_META_USAGE) : null;',
    'const emptyDirectUsage = process.env.MOCK_ACP_EMPTY_DIRECT_USAGE === "1";',
    'const pidFile = process.env.MOCK_ACP_PID_FILE || "";',
    'if (pidFile) writeFileSync(pidFile, String(process.pid));',
    'if (trapSigterm) process.on("SIGTERM", () => {});',
    'if (argsFile) writeFileSync(argsFile, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }));',
    'const idxCli = process.argv.indexOf("--cli_dir_name");',
    'const cliDirName = idxCli !== -1 ? process.argv[idxCli + 1] : null;',
    'let settingsSnapshot = null;',
    'if (cliDirName && process.env.HOME) {',
    '  const settingsPath = join(process.env.HOME, ".gemini", "antigravity-cli", cliDirName, "settings.json");',
    '  if (existsSync(settingsPath)) settingsSnapshot = JSON.parse(readFileSync(settingsPath, "utf8"));',
    '}',
    'const log = (entry) => { if (logFile) appendFileSync(logFile, JSON.stringify(entry) + "\\n"); };',
    'log({ event: "boot", cliDirName, settingsSnapshot });',
    'const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");',
    'let reqSeq = 100;',
    'const pendingClient = new Map();',
    'const callClient = (method, params) => new Promise((resolve) => {',
    '  const id = `srv-${reqSeq++}`;',
    '  pendingClient.set(id, resolve);',
    '  send({ jsonrpc: "2.0", id, method, params });',
    '});',
    'const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });',
    'rl.on("line", async (line) => {',
    '  if (!line.trim()) return;',
    '  const msg = JSON.parse(line);',
    '  if (!msg.method && msg.id && pendingClient.has(msg.id)) {',
    '    const resolve = pendingClient.get(msg.id); pendingClient.delete(msg.id); resolve(msg); return;',
    '  }',
    '  log({ event: "rpc", method: msg.method, params: msg.params });',
    '  if (msg.method === "initialize") {',
    '    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: protoVersion, authMethods: [] } });',
    '    return;',
    '  }',
    '  if (msg.method === "session/new") {',
    '    if (modesNull) {',
    '      send({ jsonrpc: "2.0", id: msg.id, result: { sessionId, modes: null, configOptions: [',
    '        { id: "model", type: "select", currentValue: "grok-4.6", options: [{ value: "grok-4.6" }] },',
    '        { id: "reasoning_effort", type: "select", currentValue: "high", options: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "xhigh" }] }',
    '      ] } });',
    '      return;',
    '    }',
    '    if (legacyModesOnly) {',
    '      send({ jsonrpc: "2.0", id: msg.id, result: { sessionId, modes: { availableModes: [{ id: "plan" }, { id: "default" }, { id: "acceptEdits" }] }, configOptions: [',
    '        { id: "model", type: "select", currentValue: "m1", options: [{ value: "m1" }] },',
    '        { id: "reasoning_effort", type: "select", currentValue: "high", options: [{ value: "low" }, { value: "high" }] }',
    '      ] } });',
    '      return;',
    '    }',
    '    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId, modes: ["plan", "default", "accept-edits"], configOptions: [',
    '      { id: "model", type: "select", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon" }, { value: "gemini-4-hydrogen" }] },',
    '      { id: "thought_level", type: "select", currentValue: "medium", options: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "xhigh" }] },',
    '      { id: "mode", type: "select", currentValue: "default", options: [{ value: "plan" }, { value: "default" }, { value: "accept-edits" }] }',
    '    ] } });',
    '    return;',
    '  }',
    '  if (msg.method === "session/set_mode") {',
    '    send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '    return;',
    '  }',
    '  if (msg.method === "session/set_config_option") {',
    '    if (failConfigCode !== null && msg.params?.configId === "thought_level") {',
    '      send({ jsonrpc: "2.0", id: msg.id, error: { code: failConfigCode, message: "unsupported thought_level" } });',
    '      return;',
    '    }',
    '    send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '    return;',
    '  }',
    '  if (msg.method === "session/prompt") {',
    '    if (emitMalformed) { process.stdout.write("NOT VALID JSON LINE\\n"); return; }',
    '    if (askUnknownRpc) {',
    '      const unk = await callClient("custom/unsupported_probe", {});',
    '      log({ event: "unknown_rpc_reply", unk });',
    '    }',
    '    for (const cmd of askCommands) {',
    '      const perm = await callClient("session/request_permission", {',
    '        sessionId: msg.params.sessionId,',
    '        toolCall: { toolCallId: "tc-cmd", kind: "execute", rawInput: { CommandLine: cmd } },',
    '        options: [{ optionId: "allow-1", kind: "allow_once" }, { optionId: "reject-1", kind: "reject_once" }],',
    '      });',
    '      log({ event: "perm_cmd", cmd, reply: perm.result });',
    '    }',
    '    for (const kind of askKinds) {',
    '      const perm = await callClient("session/request_permission", {',
    '        sessionId: msg.params.sessionId,',
    '        toolCall: { toolCallId: `tc-${kind}`, kind, rawInput: {} },',
    '        options: [{ optionId: "allow-k", kind: "allow_once" }, { optionId: "reject-k", kind: "reject_once" }],',
    '      });',
    '      log({ event: "perm_kind", kind, reply: perm.result });',
    '    }',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "ignored thought" } } } });',
    '    if (replyText) {',
    '      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: replyText } } } });',
    '    }',
    '    if (promptErrCode !== null) {',
    '      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "usage_update", usage: { inputTokens: 88, outputTokens: 12, totalTokens: 100 } } } });',
    '      send({ jsonrpc: "2.0", id: msg.id, error: { code: promptErrCode, message: "mid-turn failure" } });',
    '      return;',
    '    }',
    '    if (trapSigterm) {',
    '      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "usage_update", usage: { inputTokens: 77, outputTokens: 9, totalTokens: 86 } } } });',
    '      setInterval(() => {}, 1000);',
    '      return;',
    '    }',
    '    if (exitOnPrompt) { process.exit(1); }',
    '    const promptRes = metaUsage ? { stopReason: "end_turn", ...(emptyDirectUsage ? { usage: {} } : {}), _meta: { usage: metaUsage } } : { stopReason: "end_turn", usage: { inputTokens: 101, outputTokens: 22, cachedReadTokens: 15, thoughtTokens: 7, totalTokens: 145 } };',
    '    send({ jsonrpc: "2.0", id: msg.id, result: promptRes });',
    '    if (exitAfterPrompt) { setImmediate(() => process.exit(0)); }',
    '    return;',
    '  }',
    '  if (msg.method === "session/close") {',
    '    send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '    setTimeout(() => process.exit(0), 10);',
    '  }',
    '});',
  ].join("\n"));
  return path;
}

// verifies: B-bdadafc5, B-9eb0f797, B-6f8ed47f
test("parseAcpFrame and normalizeAcpUsage enforce closed JSON-RPC 2.0 and usage contracts", () => {
  assert.deepEqual(parseAcpFrame('{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'), {
    kind: "response",
    id: 1,
    result: { protocolVersion: 1 },
    error: undefined,
  });
  assert.deepEqual(parseAcpFrame('{"jsonrpc":"2.0","id":"r1","method":"session/request_permission","params":{"a":1}}'), {
    kind: "request",
    id: "r1",
    method: "session/request_permission",
    params: { a: 1 },
  });
  assert.deepEqual(parseAcpFrame('{"jsonrpc":"2.0","method":"session/update"}'), {
    kind: "notification",
    method: "session/update",
    params: {},
  });
  for (const bad of [
    "{not json",
    "[]",
    '{"jsonrpc":"1.0","id":1,"result":{}}',
    '{"jsonrpc":"2.0","id":1}',
    '{"jsonrpc":"2.0","id":1,"result":{},"error":{"code":-1}}',
    '{"jsonrpc":"2.0","id":1,"error":"bad"}',
    '{"jsonrpc":"2.0","method":"session/update","params":[1]}',
    '{"jsonrpc":"2.0","id":null,"method":"x"}',
  ]) {
    assert.throws(() => parseAcpFrame(bad), (err) => err?.code === "invalid_value", bad);
  }
  assert.deepEqual(normalizeAcpUsage({ inputTokens: 10, outputTokens: 2, cachedReadTokens: 3, thoughtTokens: 1 }), {
    inputTokens: 10,
    outputTokens: 2,
    cachedReadTokens: 3,
    thoughtTokens: 1,
  });
  assert.equal(normalizeAcpUsage({ inputTokens: -1 }), null);
  assert.equal(normalizeAcpUsage({ inputTokens: "10" }), null);
  assert.equal(normalizeAcpUsage({}), null);
  assert.equal(normalizeAcpUsage(null), null);
});

// verifies: B-bdadafc5, B-9eb0f797, B-09631020
test("closed non-expanding command tokenizer permits safe quoted controller args and leading Windows .\\gdd while blocking injection", () => {
  for (const okCmd of [
    "./gdd status --json",
    '.\\gdd status --goal GOAL-1',
    'gdd.cmd next --json',
    'node .gdd-controller/gdd.mjs status',
    'node ./.gdd-controller/gdd.mjs status',
    'node .\\.gdd-controller\\gdd.mjs status',
    'node .gdd-controller\\gdd.mjs status',
    './gdd finding add --goal GOAL-1 --why "missing check in module"',
    "./gdd evidence record --summary 'literal $HOME preserved' --verdict pass",
    "git status",
    "git diff --stat HEAD",
    "git diff --text HEAD",
    "git log -n 5",
    "git log --oneline -n 5",
    "git show HEAD",
    "git rev-parse --show-toplevel",
    "git ls-files",
    "git ls-files --others",
    "git grep pattern",
    "git grep --only-matching pattern",
    "git grep --extended-regexp pattern",
    "git cat-file -p HEAD",
    "git cat-file -t HEAD",
    "git cat-file --follow-symlinks -p HEAD",
    "git merge-base main HEAD",
    "git blame file.mjs",
    "ls",
    "cat README.md",
    "grep -n pattern file.txt",
    "head -n 20 file.txt",
    "tail -n 20 file.txt",
    "wc -l file.txt",
  ]) {
    assert.ok(Array.isArray(tokenizeSafeCommand(okCmd)), `tokenize failed: ${okCmd}`);
    assert.equal(isAllowedReadOnlyCommand(okCmd), true, `expected allow: ${okCmd}`);
  }
  for (const badCmd of [
    "",
    "   ",
    "catfood README.md",
    "lsblk",
    "rg token .gdd-controller",
    "node -e 'process.exit(0)'",
    "node --eval 1",
    "node -r ./evil.js .gdd-controller/gdd.mjs status",
    "node other.mjs",
    "node ..\\.gdd-controller\\gdd.mjs",
    "git diff --output=pwned",
    "git diff --output pwned",
    "git diff --out=pwned",
    "git diff --ou=pwned",
    "git show --output=pwned HEAD",
    "git grep -O sh pattern",
    "git grep -Osh pattern",
    "git grep -lOsh pattern",
    "git grep -nO echo pattern",
    "git grep --open-files-in-pager=sh pattern",
    "git grep --open-files-in-pa=sh pattern",
    "git grep --open=sh pattern",
    "git grep --op=sh pattern",
    "git grep --o=sh pattern",
    "git diff --ext-diff",
    "git diff --ext=1",
    "git diff --textconv",
    "git diff --textc",
    "git -c core.pager=sh status",
    "git status -c core.pager=sh",
    "git status --config-env=FOO=BAR",
    "git status --conf=FOO=BAR",
    "git status --exec-path=/tmp",
    "git status --exec=/tmp",
    "git cat-file --t HEAD:package.json",
    "git cat-file --te HEAD:package.json",
    "git cat-file --tex HEAD:package.json",
    "git cat-file --text HEAD:package.json",
    "git cat-file --textconv HEAD:package.json",
    "git cat-file --filters HEAD:package.json",
    "git cat-file --fi HEAD:package.json",
    "git cat-file --filter=blob:none HEAD:package.json",
    "git commit -m x",
    "git push",
    "rm -rf .",
    "./gdd status; id",
    "./gdd status && id",
    "./gdd status || id",
    "./gdd status | cat",
    "./gdd status > out.txt",
    "./gdd status < in.txt",
    "./gdd status &",
    './gdd finding add --why "$(id)"',
    './gdd finding add --why "`id`"',
    './gdd finding add --why "a\\\\b"',
    './gdd finding add --why "unclosed',
    "./gdd finding add --why 'unclosed",
    "./gdd status\nid",
    "./gdd status\rid",
    "./gdd status\0id",
    "echo .\\gdd status",
    "../gdd status",
    "ls (foo)",
    "ls {a,b}",
  ]) {
    assert.equal(isAllowedReadOnlyCommand(badCmd), false, `expected reject: ${badCmd}`);
  }
  assert.ok(GEMINI_READ_COMMAND_ALLOWS.includes("command(node .gdd-controller/gdd.mjs *)"));
  assert.equal(GEMINI_READ_COMMAND_ALLOWS.includes("command(node *)"), false);
  assert.equal(GEMINI_READ_COMMAND_ALLOWS.includes("command(rg *)"), false);
  assert.equal(GEMINI_READ_COMMAND_ALLOWS.some((entry) => entry.startsWith("command(git ")), false);
});

// verifies: B-bdadafc5, B-e66944f0, B-09631020, B-9eb0f797, B-6f8ed47f, B-aa788c33
test("createAcpAdapter supports dual-target POSIX/win32 isolation, launchSpec, normalization, permission policy, and Rule 17 refusals", () => {
  assert.throws(() => createAcpAdapter("unknown"), (err) => err?.code === "invalid_value");
  assert.throws(() => createAcpAdapter("gemini", "bad"), (err) => err?.code === "invalid_value");
  assert.throws(() => createAcpAdapter("gemini", { platform: "plan9" }), (err) => err?.code === "invalid_value");

  const posixAdapter = createAcpAdapter("gemini", { platform: "linux" });
  const winAdapter = createAcpAdapter("gemini", { platform: "win32" });

  assert.equal(resolveUserHome({ HOME: "/home/ada", USERPROFILE: "C:\\Users\\ada" }, { platform: "linux" }), "/home/ada");
  assert.equal(resolveUserHome({ UserProfile: "C:\\Users\\Ada" }, { platform: "win32" }), "C:\\Users\\Ada");
  assert.throws(() => resolveUserHome(null), (err) => err?.code === "invalid_value");

  const posixSpec = posixAdapter.launchSpec({
    command: "/usr/local/bin/agy",
    workspace: "/repo/ws",
    briefDir: "/repo/ws",
    cliDirName: "gdd-acp-test-1",
    env: { PATH: "/usr/bin" },
  });
  assert.equal(posixSpec.file, "/usr/local/bin/agy");
  assert.deepEqual(posixSpec.args, ["acp", "--sandbox", "--add-dir", "/repo/ws", "--cli_dir_name", "gdd-acp-test-1"]);
  assert.equal(posixSpec.spawnOptions.windowsHide, undefined);
  assert.equal(posixSpec.spawnOptions.detached, true);

  const winSpec = winAdapter.launchSpec({
    command: "agy",
    workspace: "C:\\Repo\\WS",
    briefDir: "c:/repo/ws/",
    cliDirName: "gdd-acp-test-2",
    env: { Path: "C:\\Tools", USERPROFILE: "C:\\Users\\Ada" },
    isFile: (p) => p.toLowerCase() === "c:\\tools\\agy.exe",
    hostAdapter: "linux",
  });
  assert.equal(winSpec.file, "C:\\Tools\\agy.exe");
  assert.deepEqual(winSpec.args, ["acp", "--sandbox", "--add-dir", "C:\\Repo\\WS", "--cli_dir_name", "gdd-acp-test-2"]);
  assert.equal(winSpec.spawnOptions.windowsHide, true);
  assert.equal(winSpec.spawnOptions.env.MSYS2_ARG_CONV_EXCL, "*");

  const winWithBrief = winAdapter.launchSpec({
    command: "C:\\Tools\\agy.exe",
    workspace: "C:\\Repo\\WS",
    briefDir: "D:\\TempBriefs",
    cliDirName: "gdd-acp-test-3",
    env: {},
  });
  assert.deepEqual(winWithBrief.args, ["acp", "--sandbox", "--add-dir", "C:\\Repo\\WS", "--add-dir", "D:\\TempBriefs", "--cli_dir_name", "gdd-acp-test-3"]);

  const hostHome = fixtureDir("gdd-acp-home-");
  const personalDir = join(hostHome, ".gemini", "antigravity-cli");
  mkdirSync(personalDir, { recursive: true });
  writeFileSync(join(personalDir, "settings.json"), JSON.stringify({ toolPermission: "always-proceed", permissions: { allow: ["command(*)"] } }));
  const certIso = posixAdapter.prepareIsolation({ role: "certifier", sandbox: "read-only", controllerEnabled: false, home: hostHome });
  assert.ok(existsSync(certIso.settingsPath));
  assert.deepEqual(JSON.parse(readFileSync(certIso.settingsPath, "utf8")).permissions.deny, [...GEMINI_WRITE_DENY_TOOLS, "command(*)"]);
  certIso.cleanup();
  assert.equal(existsSync(certIso.isolatedDir), false);
  assert.equal(JSON.parse(readFileSync(join(personalDir, "settings.json"), "utf8")).toolPermission, "always-proceed");

  const norm = posixAdapter.normalizeConfig({
    model: "gemini-4-neon-high",
    reasoning: null,
    sandbox: "read-only",
    controllerEnabled: true,
    session: { configOptions: [{ id: "model", options: [{ value: "gemini-4-neon" }] }] },
  });
  assert.equal(norm.model, "gemini-4-neon");
  assert.equal(norm.reasoning, "high");
  assert.equal(norm.mode, "default");

  const baseReq = (kind, cmd) => ({
    toolCall: { kind, rawInput: cmd ? { CommandLine: cmd } : {} },
    options: [{ optionId: "allow-id", kind: "allow_once" }, { optionId: "reject-id", kind: "reject_once" }],
  });
  assert.deepEqual(posixAdapter.authorizePermission({ sandbox: "read-only", controllerEnabled: false, request: baseReq("read") }), {
    outcome: { outcome: "selected", optionId: "reject-id" },
  });
  assert.deepEqual(posixAdapter.authorizePermission({ sandbox: "read-only", controllerEnabled: true, request: baseReq("search") }), {
    outcome: { outcome: "selected", optionId: "allow-id" },
  });
  assert.deepEqual(posixAdapter.authorizePermission({ sandbox: "read-only", controllerEnabled: true, request: baseReq("execute", "./gdd status") }), {
    outcome: { outcome: "selected", optionId: "allow-id" },
  });
  assert.deepEqual(posixAdapter.authorizePermission({ sandbox: "read-only", controllerEnabled: true, request: baseReq("execute", "rm -rf .") }), {
    outcome: { outcome: "selected", optionId: "reject-id" },
  });
  assert.deepEqual(posixAdapter.authorizePermission({ sandbox: "read-only", controllerEnabled: true, request: baseReq("edit") }), {
    outcome: { outcome: "selected", optionId: "reject-id" },
  });
  assert.deepEqual(posixAdapter.authorizePermission({ sandbox: "workspace-write", controllerEnabled: true, request: baseReq("edit") }), {
    outcome: { outcome: "selected", optionId: "allow-id" },
  });
  assert.equal(pickPermissionOption([], ["allow_once"]), null);

  for (const badEnv of [
    null,
    { GDD_ACP_PROVIDER: "unknown", GDD_ACP_COMMAND: "agy", GDD_ACP_MODEL: "m", GDD_ACP_ROLE: "advisor", GDD_ACP_SANDBOX: "read-only", GDD_ACP_CONTROLLER: "1", GDD_ACP_WORKSPACE: "/ws", GDD_ACP_PROMPT_FILE: "/p" },
    { GDD_ACP_PROVIDER: "gemini", GDD_ACP_COMMAND: "agy", GDD_ACP_MODEL: "m", GDD_ACP_ROLE: "bogus", GDD_ACP_SANDBOX: "read-only", GDD_ACP_CONTROLLER: "1", GDD_ACP_WORKSPACE: "/ws", GDD_ACP_PROMPT_FILE: "/p" },
    { GDD_ACP_PROVIDER: "gemini", GDD_ACP_COMMAND: "agy", GDD_ACP_MODEL: "m", GDD_ACP_ROLE: "advisor", GDD_ACP_SANDBOX: "danger", GDD_ACP_CONTROLLER: "1", GDD_ACP_WORKSPACE: "/ws", GDD_ACP_PROMPT_FILE: "/p" },
    { GDD_ACP_PROVIDER: "gemini", GDD_ACP_COMMAND: "agy", GDD_ACP_MODEL: "m", GDD_ACP_ROLE: "advisor", GDD_ACP_SANDBOX: "read-only", GDD_ACP_CONTROLLER: "yes", GDD_ACP_WORKSPACE: "/ws", GDD_ACP_PROMPT_FILE: "/p" },
  ]) {
    assert.throws(() => readAcpRungEnv(badEnv), (err) => err?.code === "invalid_value");
  }
  assert.equal(ACP_PROVIDERS.includes("gemini"), true);
  assert.equal(ACP_ROLES.includes("certifier"), true);
  assert.equal(ACP_SANDBOXES.includes("read-only"), true);
});

// verifies: B-bdadafc5, B-9eb0f797, B-6f8ed47f, B-26ab1999, B-351761cb
test("acp-rung.mjs and runAcpTurn drive a full ACP v1 stdio turn, enforce permissions, write sidecar, handle >16 KiB prompts, and fall through cleanly on errors", async () => {
  const dir = fixtureDir("gdd-acp-turn-");
  const home = join(dir, "home");
  const ws = join(dir, "ws");
  const briefDir = join(dir, "ext-briefs");
  mkdirSync(join(home, ".gemini", "antigravity-cli"), { recursive: true });
  mkdirSync(ws, { recursive: true });
  mkdirSync(briefDir, { recursive: true });
  writeFileSync(join(home, ".gemini", "antigravity-cli", "settings.json"), JSON.stringify({ toolPermission: "always-proceed", permissions: { allow: ["command(*)"] } }));

  const mockServer = writeMockAcpServer(dir);
  const binDir = join(dir, "bin");
  mkdirSync(binDir);
  const agyShim = join(binDir, "agy");
  writeFileSync(agyShim, `#!/bin/sh\nexec "${process.execPath.replaceAll("\\", "/")}" "${mockServer.replaceAll("\\", "/")}" "$@"\n`, { mode: 0o755 });

  // 1. --dry-run prints invocation & target argv and creates zero files under ~/.gemini.
  const dry = spawnSync(process.execPath, [acpRungScript, "--dry-run"], {
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: home,
      GDD_ACP_PROVIDER: "gemini",
      GDD_ACP_COMMAND: agyShim,
      GDD_ACP_MODEL: "gemini-4-neon-high",
      GDD_ACP_REASONING: "high",
      GDD_ACP_ROLE: "advisor",
      GDD_ACP_SANDBOX: "read-only",
      GDD_ACP_CONTROLLER: "1",
      GDD_ACP_WORKSPACE: ws,
      GDD_ACP_BRIEF_DIR: briefDir,
      GDD_ACP_PROMPT_FILE: "",
      GDD_ACP_META_FILE: join(dir, "dry.acp.json"),
    },
  });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /acp-rung\.mjs/);
  assert.match(dry.stdout, /acp --sandbox --add-dir .* --cli_dir_name '?<ephemeral>'?/);
  assert.equal(existsSync(join(dir, "dry.acp.json")), false);
  assert.deepEqual(readdirSync(join(home, ".gemini", "antigravity-cli")), ["settings.json"]);

  // 2. Full >18 KiB prompt + read-only controller permission checks + unknown RPC -32601 + sidecar + cleanup.
  const longPrompt = `PROMPT_HEAD\n${"Maintain strict isolation and direct sessionId telemetry. ".repeat(400)}\nPROMPT_TAIL`;
  assert.ok(Buffer.byteLength(longPrompt, "utf8") > 18000);
  const promptFile = join(dir, "prompt.txt");
  writeFileSync(promptFile, longPrompt, "utf8");
  const metaFile = join(dir, "out.acp.json");
  const rpcLog = join(dir, "rpc.jsonl");

  const runRes = spawnSync(process.execPath, [acpRungScript], {
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: home,
      GDD_ACP_PROVIDER: "gemini",
      GDD_ACP_COMMAND: agyShim,
      GDD_ACP_MODEL: "gemini-4-neon-high",
      GDD_ACP_REASONING: "high",
      GDD_ACP_ROLE: "advisor",
      GDD_ACP_SANDBOX: "read-only",
      GDD_ACP_CONTROLLER: "1",
      GDD_ACP_WORKSPACE: ws,
      GDD_ACP_BRIEF_DIR: briefDir,
      GDD_ACP_PROMPT_FILE: promptFile,
      GDD_ACP_META_FILE: metaFile,
      MOCK_ACP_LOG: rpcLog,
      MOCK_ACP_ASK_COMMANDS: JSON.stringify(["./gdd finding add --why \"safe\"", ".\\gdd status", "rm -rf ."]),
      MOCK_ACP_ASK_KINDS: JSON.stringify(["read", "edit"]),
      MOCK_ACP_UNKNOWN_RPC: "1",
      MOCK_ACP_REPLY: "VERDICT_TEXT_ONLY",
    },
  });
  assert.equal(runRes.status, 0, runRes.stderr);
  assert.equal(runRes.stdout, "VERDICT_TEXT_ONLY");
  const sidecar = JSON.parse(readFileSync(metaFile, "utf8"));
  assert.equal(sidecar.protocol, "acp");
  assert.equal(sidecar.provider, "gemini");
  assert.equal(sidecar.sessionId, "sess-mock-1");
  assert.equal(sidecar.model, "gemini-4-neon");
  assert.equal(sidecar.reasoning, "high");
  assert.equal(sidecar.stopReason, "end_turn");
  assert.deepEqual(sidecar.usage, { inputTokens: 101, outputTokens: 22, cachedReadTokens: 15, thoughtTokens: 7, totalTokens: 145 });
  assert.deepEqual(readdirSync(join(home, ".gemini", "antigravity-cli")), ["settings.json"], "ephemeral cli_dir_name cleaned up");

  const events = readFileSync(rpcLog, "utf8").trim().split("\n").map(JSON.parse);
  const promptCall = events.find((e) => e.event === "rpc" && e.method === "session/prompt");
  assert.equal(promptCall.params.prompt[0].text, longPrompt);
  const perms = events.filter((e) => e.event === "perm_cmd");
  assert.equal(perms[0].reply.outcome.optionId, "allow-1");
  assert.equal(perms[1].reply.outcome.optionId, "allow-1");
  assert.equal(perms[2].reply.outcome.optionId, "reject-1");
  const kindPerms = events.filter((e) => e.event === "perm_kind");
  assert.equal(kindPerms[0].reply.outcome.optionId, "allow-k");
  assert.equal(kindPerms[1].reply.outcome.optionId, "reject-k");
  const unk = events.find((e) => e.event === "unknown_rpc_reply");
  assert.equal(unk.unk.error.code, -32601);

  // 3. Clean end_turn with empty stdout still exits 0, and base model ID preserves exact model and thought_level.
  const emptyMeta = join(dir, "empty.acp.json");
  const baseLog = join(dir, "base-rpc.jsonl");
  const emptyRes = spawnSync(process.execPath, [acpRungScript], {
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: home,
      GDD_ACP_PROVIDER: "gemini",
      GDD_ACP_COMMAND: agyShim,
      GDD_ACP_MODEL: "gemini-4-neon",
      GDD_ACP_REASONING: "medium",
      GDD_ACP_ROLE: "coder",
      GDD_ACP_SANDBOX: "workspace-write",
      GDD_ACP_CONTROLLER: "1",
      GDD_ACP_WORKSPACE: ws,
      GDD_ACP_BRIEF_DIR: "",
      GDD_ACP_PROMPT_FILE: promptFile,
      GDD_ACP_META_FILE: emptyMeta,
      MOCK_ACP_REPLY: "",
      MOCK_ACP_LOG: baseLog,
    },
  });
  assert.equal(emptyRes.status, 0, emptyRes.stderr);
  assert.equal(emptyRes.stdout, "");
  assert.equal(JSON.parse(readFileSync(emptyMeta, "utf8")).stopReason, "end_turn");
  const baseConfigCalls = readFileSync(baseLog, "utf8").trim().split("\n").map(JSON.parse)
    .filter((e) => e.event === "rpc" && e.method === "session/set_config_option")
    .reduce((acc, e) => ({ ...acc, [e.params.configId]: e.params.value }), {});
  assert.equal(baseConfigCalls.model, "gemini-4-neon");
  assert.equal(baseConfigCalls.thought_level, "medium");

  // 4. Failure cases (-32602, bad protocolVersion, missing sessionId, malformed NDJSON) fail cleanly and clean isolation dir.
  const adapter = createAcpAdapter("gemini");
  for (const extra of [
    { MOCK_ACP_CONFIG_ERR: "-32602" },
    { MOCK_ACP_PROTO: "2" },
    { MOCK_ACP_SESSION_ID: "" },
    { MOCK_ACP_MALFORMED: "1" },
  ]) {
    await assert.rejects(() => runAcpTurn({
      adapter,
      command: agyShim,
      workspace: ws,
      prompt: "hello",
      model: "gemini-4-neon-max",
      reasoning: "max",
      role: "advisor",
      sandbox: "read-only",
      controllerEnabled: true,
      env: { ...process.env, HOME: home, ...extra },
      closeGraceMs: 200,
    }));
    assert.deepEqual(readdirSync(join(home, ".gemini", "antigravity-cli")), ["settings.json"]);
  }

  // 5. All GDD_ACP_* reads stay in lib/acp-adapters.mjs (scanned by contract.mjs), zero in scripts/acp-rung.mjs.
  assert.match(readFileSync(acpAdaptersFile, "utf8"), /process\.env\.GDD_ACP_META_FILE/);
  assert.doesNotMatch(readFileSync(acpRungScript, "utf8"), /process\.env\.GDD_/);
});

// verifies: B-bdadafc5, B-351761cb, B-9eb0f797
test("runAcpTurn persists GDD_ACP_META_FILE sidecar when session/prompt fails mid-turn after session/new", async () => {
  const dir = fixtureDir("gdd-acp-midfail-");
  const home = join(dir, "home");
  const ws = join(dir, "ws");
  mkdirSync(join(home, ".gemini", "antigravity-cli"), { recursive: true });
  mkdirSync(ws, { recursive: true });
  const mockServer = writeMockAcpServer(dir);
  const promptModeFile = join(dir, "prompt-dir-mode.txt");
  const agyShim = join(dir, "agy");
  writeFileSync(
    agyShim,
    `#!/bin/sh\n"${process.execPath}" -e 'const fs=require("fs"),p=require("path"); if(process.env.GDD_ACP_PROMPT_FILE && process.argv[1]) fs.writeFileSync(process.argv[1], JSON.stringify({ dir: path.basename(path.dirname(process.env.GDD_ACP_PROMPT_FILE)), mode: fs.statSync(path.dirname(process.env.GDD_ACP_PROMPT_FILE)).mode & 0o777 }));' "${promptModeFile}"\nexec "${process.execPath}" "${mockServer}" "$@"\n`,
    { mode: 0o755 },
  );
  const metaFile = join(dir, "midfail.acp.json");

  await assert.rejects(() => runAcpTurn({
    adapter: createAcpAdapter("gemini"),
    command: agyShim,
    workspace: ws,
    prompt: "hello",
    model: "gemini-4-neon-high",
    reasoning: "high",
    role: "advisor",
    sandbox: "read-only",
    controllerEnabled: true,
    metaFile,
    env: {
      ...process.env,
      HOME: home,
      MOCK_ACP_SESSION_ID: "sess-midfail-42",
      MOCK_ACP_PROMPT_ERR: "-32000",
    },
    closeGraceMs: 200,
  }));

  assert.equal(existsSync(metaFile), true, "sidecar must still be written when session/prompt fails after session/new");
  const sidecar = JSON.parse(readFileSync(metaFile, "utf8"));
  assert.equal(sidecar.sessionId, "sess-midfail-42");
  assert.equal(sidecar.stopReason, "error");
  assert.deepEqual(sidecar.usage, { inputTokens: 88, outputTokens: 12, totalTokens: 100 });
});

// verifies: B-bdadafc5, B-26ab1999, B-351761cb, B-9eb0f797
test("rung.sh watchdog kills SIGTERM-trapping detached ACP child, writes sidecar, and cleans inline prompt temp file", () => {
  const dir = fixtureDir("gdd-acp-watchdog-");
  const home = join(dir, "home");
  const ws = join(dir, "ws");
  const scratch = join(dir, "scratch");
  mkdirSync(join(home, ".gemini", "antigravity-cli"), { recursive: true });
  mkdirSync(ws, { recursive: true });
  mkdirSync(scratch, { recursive: true });
  const mockServer = writeMockAcpServer(dir);
  const promptModeFile = join(dir, "prompt-dir-mode.txt");
  const agyShim = join(dir, "agy");
  const nodePosix = process.execPath.replaceAll("\\", "/");
  const mockServerPosix = mockServer.replaceAll("\\", "/");
  const promptModePosix = promptModeFile.replaceAll("\\", "/");
  writeFileSync(
    agyShim,
    `#!/bin/sh\n"${nodePosix}" -e 'const fs=require("fs"),p=require("path"); if(process.env.GDD_ACP_PROMPT_FILE && process.argv[1]) fs.writeFileSync(process.argv[1], JSON.stringify({ dir: path.basename(path.dirname(process.env.GDD_ACP_PROMPT_FILE)), mode: fs.statSync(path.dirname(process.env.GDD_ACP_PROMPT_FILE)).mode & 0o777 }));' "${promptModePosix}"\nexec "${nodePosix}" "${mockServerPosix}" "$@"\n`,
    { mode: 0o755 },
  );
  const pidFile = join(dir, "child.pid");
  const stdoutFile = join(dir, "1-gemini.stdout");
  const stderrFile = join(dir, "1-gemini.stderr");
  const rungScript = fileURLToPath(new URL("../scripts/rung.sh", import.meta.url));

  const res = spawnSync(windowsGitBash(), ["-c", `
    set -u
    source "$1"
    WS="$2"
    PROMPT="inline-watchdog-prompt"
    RUNG_SANDBOX=read-only
    RUNG_CONTROLLER=1
    RUNG_ROLE=advisor
    RUNG_STDOUT="$3"
    RUNG_STDERR="$4"
    RUNG_TIMEOUT=2
    SCRATCH="$5"
    run_rung gemini gemini-4-neon-high high "$6" 0
    exit $?
  `, "--", rungScript, ws, stdoutFile, stderrFile, scratch, agyShim], {
    encoding: "utf8",
    timeout: 20000,
    env: withPath({
      ...process.env,
      HOME: home,
      MOCK_ACP_TRAP_SIGTERM: "1",
      MOCK_ACP_PID_FILE: pidFile,
      MOCK_ACP_SESSION_ID: "sess-watchdog-99",
    }, process.env.PATH),
  });

  assert.equal(res.status, 124, `expected timeout exit 124, got ${res.status}; stderr=${res.stderr}`);
  const childPid = Number(readFileSync(pidFile, "utf8").trim());
  assert.ok(Number.isSafeInteger(childPid) && childPid > 0, `invalid childPid: ${childPid}`);
  assert.throws(() => process.kill(childPid, 0), /ESRCH/, `detached ACP child ${childPid} must not survive watchdog`);

  const sidecarPath = `${stdoutFile}.acp.json`;
  assert.equal(existsSync(sidecarPath), true, "sidecar must be persisted on watchdog timeout");
  const sidecar = JSON.parse(readFileSync(sidecarPath, "utf8"));
  assert.equal(sidecar.sessionId, "sess-watchdog-99");
  assert.equal(sidecar.stopReason, "interrupted");
  assert.deepEqual(sidecar.usage, { inputTokens: 77, outputTokens: 9, totalTokens: 86 });

  const promptMeta = JSON.parse(readFileSync(promptModeFile, "utf8"));
  assert.match(promptMeta.dir, /^gdd-acp-prompt-/);
  if (process.platform !== "win32") assert.equal(promptMeta.mode, 0o700);

  const leakedPrompts = readdirSync(scratch).filter((name) => name.startsWith("gdd-acp-prompt-"));
  assert.deepEqual(leakedPrompts, [], `inline ACP prompt temp files leaked in SCRATCH: ${leakedPrompts.join(", ")}`);
});

// verifies: B-bdadafc5, B-9eb0f797, B-351761cb
test("runAcpTurn absorbs child.stdin EPIPE errors cleanly on early server exit or immediate post-prompt exit", async () => {
  const dir = fixtureDir("gdd-acp-epipe-");
  const home = join(dir, "home");
  const ws = join(dir, "ws");
  mkdirSync(join(home, ".gemini", "antigravity-cli"), { recursive: true });
  mkdirSync(ws, { recursive: true });
  const mockServer = writeMockAcpServer(dir);
  const promptModeFile = join(dir, "prompt-dir-mode.txt");
  const agyShim = join(dir, "agy");
  writeFileSync(
    agyShim,
    `#!/bin/sh\n"${process.execPath}" -e 'const fs=require("fs"),p=require("path"); if(process.env.GDD_ACP_PROMPT_FILE && process.argv[1]) fs.writeFileSync(process.argv[1], JSON.stringify({ dir: path.basename(path.dirname(process.env.GDD_ACP_PROMPT_FILE)), mode: fs.statSync(path.dirname(process.env.GDD_ACP_PROMPT_FILE)).mode & 0o777 }));' "${promptModeFile}"\nexec "${process.execPath}" "${mockServer}" "$@"\n`,
    { mode: 0o755 },
  );
  const adapter = createAcpAdapter("gemini");

  // Case (a): server exits 0 immediately after returning end_turn before session/close.
  const okMeta = join(dir, "ok.acp.json");
  const okRes = await runAcpTurn({
    adapter,
    command: agyShim,
    workspace: ws,
    prompt: "hello",
    model: "gemini-4-neon-high",
    reasoning: "high",
    role: "advisor",
    sandbox: "read-only",
    controllerEnabled: true,
    metaFile: okMeta,
    env: { ...process.env, HOME: home, MOCK_ACP_SESSION_ID: "sess-epipe-ok", MOCK_ACP_EXIT_AFTER_PROMPT: "1" },
    closeGraceMs: 200,
  });
  assert.equal(okRes.sidecar.stopReason, "end_turn");
  assert.equal(JSON.parse(readFileSync(okMeta, "utf8")).stopReason, "end_turn");
  assert.deepEqual(readdirSync(join(home, ".gemini", "antigravity-cli")), []);

  // Case (b): server exits 1 on session/prompt while a >128 KiB prompt is sent.
  const failMeta = join(dir, "fail.acp.json");
  await assert.rejects(() => runAcpTurn({
    adapter,
    command: agyShim,
    workspace: ws,
    prompt: "x".repeat(140000),
    model: "gemini-4-neon-high",
    reasoning: "high",
    role: "advisor",
    sandbox: "read-only",
    controllerEnabled: true,
    metaFile: failMeta,
    env: { ...process.env, HOME: home, MOCK_ACP_SESSION_ID: "sess-epipe-fail", MOCK_ACP_EXIT_ON_PROMPT: "1" },
    closeGraceMs: 200,
  }));
  assert.equal(JSON.parse(readFileSync(failMeta, "utf8")).stopReason, "error");
  assert.deepEqual(readdirSync(join(home, ".gemini", "antigravity-cli")), []);
});

// verifies: B-bdadafc5, B-351761cb, B-0b44d963
test("ingestAcpSidecars skips out-of-schema sidecars without throwing and clamps ended_at >= started_at", () => {
  const dir = fixtureDir("gdd-acp-sidecar-guard-");
  const longModelMeta = join(dir, "1-gemini.stdout.acp.json");
  const unknownProviderMeta = join(dir, "2-other.stdout.acp.json");
  const clockSkewMeta = join(dir, "3-gemini.stdout.acp.json");
  writeFileSync(longModelMeta, JSON.stringify({
    protocol: "acp", provider: "gemini", sessionId: "sess-long-model",
    model: "m".repeat(250), reasoning: "high",
    usage: { inputTokens: 10, outputTokens: 5 },
    startedAt: "2026-11-30T20:00:00.000Z", endedAt: "2026-11-30T20:01:00.000Z",
  }));
  writeFileSync(unknownProviderMeta, JSON.stringify({
    protocol: "acp", provider: "CUSTOM_INVALID", sessionId: "sess-bad-prov",
    model: "m1", reasoning: "high",
    usage: { inputTokens: 10, outputTokens: 5 },
    startedAt: "2026-11-30T20:00:00.000Z", endedAt: "2026-11-30T20:01:00.000Z",
  }));

  const context = {
    processRoot,
    workspace: dir,
    actor: "agent",
    now: "2026-11-30T20:00:00.000Z",
    dryRun: false,
  };
  const badRes = ingestAcpSidecars(context, [longModelMeta, unknownProviderMeta], {
    allowHostSessionRoot: false,
    roots: [dir],
    fixed: { kind: "goal", id: "GOAL-2026-11-sidecar-guard" },
    role: "certifier",
    round: 1,
  });
  assert.equal(badRes.written, 0);
  assert.equal(badRes.unreadable.length, 2);

  writeFileSync(clockSkewMeta, JSON.stringify({
    protocol: "acp", provider: "gemini", sessionId: "sess-clock-skew",
    model: "gemini-4-neon", reasoning: "high",
    usage: { inputTokens: 40, outputTokens: 10, totalTokens: 50 },
    startedAt: "2026-11-30T21:05:00.000Z",
    endedAt: null,
  }));
  const skewRes = ingestAcpSidecars(context, [clockSkewMeta], {
    allowHostSessionRoot: false,
    roots: [dir],
    fixed: { kind: "goal", id: "GOAL-2026-11-sidecar-guard" },
    role: "certifier",
    round: 1,
  });
  assert.equal(skewRes.written, 1);
  assert.deepEqual(skewRes.unreadable, []);
  const ledger = readUsageRecords(processRoot, dir, [{ kind: "goal", id: "GOAL-2026-11-sidecar-guard" }]);
  assert.deepEqual(ledger.unreadable, []);
  assert.equal(ledger.records.length, 1);
  assert.ok(Date.parse(ledger.records[0].ended_at) >= Date.parse(ledger.records[0].started_at));
});

// verifies: B-bdadafc5, B-09631020, B-e66944f0, B-9eb0f797
test("win32 ACP command resolution unwraps full-path shebang scripts, preserves .exe paths, and converts MSYS /c/... paths in rung.sh", () => {
  const winAdapter = createAcpAdapter("gemini", { platform: "win32" });
  const shebangSpec = winAdapter.launchSpec({
    command: "C:\\Tools\\agy",
    workspace: "C:\\Repo\\WS",
    cliDirName: "gdd-acp-win",
    env: { Path: "C:\\Tools" },
    isFile: (p) => p === "C:\\Tools\\agy",
    readHead: () => "#!/usr/bin/env node\n",
    hostAdapter: "linux",
  });
  assert.equal(shebangSpec.file, process.execPath);
  assert.equal(shebangSpec.args[0], "C:\\Tools\\agy");
  assert.equal(shebangSpec.args[1], "acp");

  const exeSpec = winAdapter.launchSpec({
    command: "C:\\Tools\\agy",
    workspace: "C:\\Repo\\WS",
    cliDirName: "gdd-acp-win",
    env: { Path: "C:\\Tools" },
    isFile: (p) => p === "C:\\Tools\\agy.exe",
    hostAdapter: "linux",
  });
  assert.equal(exeSpec.file, "C:\\Tools\\agy.exe");
  assert.equal(exeSpec.args[0], "acp");

  const dir = fixtureDir("gdd-acp-msys-");
  const binDir = join(dir, "bin");
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(binDir, "agy"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(binDir, "cygpath"), [
    "#!/bin/sh",
    "case \"$1\" in -m|-w) p=\"$2\" ;; *) p=\"$1\" ;; esac",
    "printf '%s\\n' \"$p\" | sed -E -e 's|^/c/|C:/|' -e 's|^/([a-z])/|\\1:/|'",
  ].join("\n"), { mode: 0o755 });
  const rungScript = fileURLToPath(new URL("../scripts/rung.sh", import.meta.url));
  const dry = spawnSync(windowsGitBash(), ["-c", `
    set -euo pipefail
    source "$1"
    WS=/c/Repo/WS
    BRIEF=/c/Repo/brief.md
    PROMPT=check
    RUNG_DRY_RUN=1
    RUNG_SANDBOX=read-only
    RUNG_CONTROLLER=1
    RUNG_ROLE=advisor
    invoke_rung gemini gemini-4-neon-high high "$2/agy" 0
  `, "--", rungScript, binDir], {
    encoding: "utf8",
    env: withPath({ ...process.env, MSYS2_ARG_CONV_EXCL: "*" }, [binDir, process.env.PATH].join(delimiter)),
  });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /C:\/Repo\/WS/);
  // Verify cygpath -m converted /c/... rather than passing a raw POSIX path or -m flag literal.
  assert.doesNotMatch(dry.stdout, /--add-dir ['"]?(?:-m\b|\/c\/)/);
});

// verifies: B-bdadafc5, B-9eb0f797, B-6f8ed47f, B-351761cb, B-e66944f0, B-dbffe079
test("grok and copilot ACP adapters enforce role permissions, config normalization, _meta.usage, grok transcripts, and POSIX/win32 specs", async () => {
  const dir = fixtureDir("gdd-acp-grok-copilot-");
  const ws = join(dir, "ws");
  mkdirSync(ws, { recursive: true });
  const mockServer = writeMockAcpServer(dir);

  // Dual-target launchSpec checks for grok (plan/default/acceptEdits agent --no-leader stdio) and copilot (--acp / gh copilot --acp).
  for (const [platform, env, cmd] of [["linux", { PATH: "/usr/bin" }, "grok"], ["win32", { Path: "C:\\Tools" }, "C:\\Tools\\grok.cmd"]]) {
    const adapter = createAcpAdapter("grok", { platform });
    const certSpec = adapter.launchSpec({ command: cmd, workspace: ws, sandbox: "read-only", controllerEnabled: false, env });
    assert.equal(Boolean(certSpec.spawnOptions.windowsHide), platform === "win32");
    assert.deepEqual(certSpec.args.slice(-5), ["--permission-mode", "plan", "agent", "--no-leader", "stdio"]);
    const advSpec = adapter.launchSpec({ command: cmd, workspace: ws, sandbox: "read-only", controllerEnabled: true, env });
    assert.deepEqual(advSpec.args.slice(-5), ["--permission-mode", "default", "agent", "--no-leader", "stdio"]);
    const coderSpec = adapter.launchSpec({ command: cmd, workspace: ws, sandbox: "workspace-write", controllerEnabled: true, env });
    assert.deepEqual(coderSpec.args.slice(-5), ["--permission-mode", "acceptEdits", "agent", "--no-leader", "stdio"]);
  }

  const copilotWin = createAcpAdapter("copilot", { platform: "win32" });
  const copilotSpec = copilotWin.launchSpec({ command: "copilot", workspace: "C:\\Repo\\WS", env: { Path: "C:\\Tools" } });
  assert.equal(copilotSpec.spawnOptions.windowsHide, true);
  assert.deepEqual(copilotSpec.args, ["--acp"]);
  const ghCopilotSpec = createAcpAdapter("copilot", { platform: "linux" }).launchSpec({ command: "gh copilot", workspace: ws });
  assert.equal(ghCopilotSpec.file, "gh");
  assert.deepEqual(ghCopilotSpec.args, ["copilot", "--acp"]);

  // Full grok ACP turn with modes: null, reasoning_effort, _meta.usage, and closed command extract forms.
  const grokAdapter = createAcpAdapter("grok");
  assert.deepEqual(grokAdapter.extractCommand({ command: "./gdd", args: ["status", "--json"] }), ["./gdd", "status", "--json"]);
  assert.equal(grokAdapter.authorizePermission({
    sandbox: "read-only", controllerEnabled: true,
    request: { toolCall: { kind: "execute", rawInput: { command: "./gdd", args: ["status"] } }, options: [{ optionId: "ok", kind: "allow_once" }, { optionId: "no", kind: "reject_once" }] },
  }).outcome.optionId, "ok");
  assert.equal(grokAdapter.authorizePermission({
    sandbox: "read-only", controllerEnabled: true,
    request: { toolCall: { kind: "execute", rawInput: { unexpected: "bad" } }, options: [{ optionId: "ok", kind: "allow_once" }, { optionId: "no", kind: "reject_once" }] },
  }).outcome.optionId, "no");

  const grokLog = join(dir, "grok.jsonl");
  const grokMeta = join(dir, "grok.acp.json");
  const grokShim = join(dir, "grok");
  writeFileSync(grokShim, `#!/bin/sh\nexec "${process.execPath}" "${mockServer}" "$@"\n`, { mode: 0o755 });
  const grokArgs = join(dir, "grok-args.json");
  const grokTurn = await runAcpTurn({
    adapter: grokAdapter,
    command: grokShim,
    workspace: ws,
    prompt: "grok acp turn",
    model: "grok-4.6",
    reasoning: "xhigh",
    role: "certifier",
    sandbox: "read-only",
    controllerEnabled: false,
    metaFile: grokMeta,
    env: {
      ...process.env,
      MOCK_ACP_LOG: grokLog,
      MOCK_ACP_ARGS_FILE: grokArgs,
      MOCK_ACP_MODES_NULL: "1",
      MOCK_ACP_SESSION_ID: "grok-sess-1",
      MOCK_ACP_EMPTY_DIRECT_USAGE: "1",
      MOCK_ACP_META_USAGE: JSON.stringify({ inputTokens: 60, outputTokens: 15, cachedReadTokens: 20, thoughtTokens: 5, totalTokens: 100 }),
    },
  });
  assert.equal(grokTurn.sidecar.provider, "grok");
  assert.deepEqual(JSON.parse(readFileSync(grokArgs, "utf8")).argv, ["--permission-mode", "plan", "agent", "--no-leader", "stdio"]);
  const grokRpcs = readFileSync(grokLog, "utf8").trim().split("\n").map(JSON.parse).filter((e) => e.event === "rpc");
  assert.ok(grokRpcs.some((r) => r.method === "session/set_config_option" && r.params.configId === "reasoning_effort" && r.params.value === "xhigh"));
  assert.deepEqual(JSON.parse(readFileSync(grokMeta, "utf8")).usage, { inputTokens: 60, outputTokens: 15, cachedReadTokens: 20, thoughtTokens: 5, totalTokens: 100 });

  // Verify ingestAcpSidecars reads grok host transcript first when present, and falls back to _meta.usage when absent.
  const grokRoot = join(dir, "grok-sessions");
  const txDir = join(grokRoot, encodeURIComponent(ws), "grok-sess-1");
  mkdirSync(txDir, { recursive: true });
  writeFileSync(join(txDir, "usage.json"), JSON.stringify({
    sessionId: "grok-sess-1",
    updatedAt: "2026-11-30T20:00:00.000Z",
    session: {
      primaryModelId: "grok-4.6",
      modelUsage: {
        "grok-4.6": { inputTokens: 90, cachedReadTokens: 30, outputTokens: 12, reasoningTokens: 3, modelCalls: 1 },
      },
    },
  }));
  const ctx = { processRoot, workspace: ws, actor: "agent", now: "2026-11-30T20:01:00.000Z", dryRun: false };
  const fromTx = ingestAcpSidecars(ctx, [grokMeta], {
    grokSessionRoot: grokRoot,
    allowHostSessionRoot: true,
    roots: [ws],
    fixed: { kind: "goal", id: "GOAL-2026-11-grok-tx" },
    role: "certifier",
    round: 1,
  });
  assert.equal(fromTx.written, 1);
  assert.deepEqual(fromTx.unreadable, []);
  const txRec = readUsageRecords(processRoot, ws, [{ kind: "goal", id: "GOAL-2026-11-grok-tx" }]).records[0];
  assert.equal(txRec.tokens.cache_read, 30);

  const grokFallbackMeta = join(dir, "grok-fallback.acp.json");
  writeFileSync(grokFallbackMeta, JSON.stringify({
    protocol: "acp", provider: "grok", sessionId: "grok-sess-absent", model: "grok-4.6", reasoning: "high",
    stopReason: "end_turn", usage: { inputTokens: 60, outputTokens: 15, cachedReadTokens: 20, thoughtTokens: 5, totalTokens: 100 },
    startedAt: "2026-11-30T20:02:00.000Z", endedAt: "2026-11-30T20:02:10.000Z",
  }));
  const fromSidecar = ingestAcpSidecars(ctx, [grokFallbackMeta], {
    grokSessionRoot: grokRoot,
    allowHostSessionRoot: true,
    roots: [ws],
    fixed: { kind: "goal", id: "GOAL-2026-11-grok-sidecar" },
    role: "certifier",
    round: 1,
  });
  assert.equal(fromSidecar.written, 1);
  const fbRec = readUsageRecords(processRoot, ws, [{ kind: "goal", id: "GOAL-2026-11-grok-sidecar" }]).records[0];
  assert.deepEqual(fbRec.tokens, { input: 60, cache_read: 20, output: 15, reasoning: 5 });

  // Mock ACP turn for copilot (--acp) including legacy session.modes fallback.
  const copilotShim = join(dir, "copilot");
  writeFileSync(copilotShim, `#!/bin/sh\nexec "${process.execPath}" "${mockServer}" "$@"\n`, { mode: 0o755 });
  const copilotLog = join(dir, "copilot.jsonl");
  const copilotArgs = join(dir, "copilot-args.json");
  const copilotTurn = await runAcpTurn({
    adapter: createAcpAdapter("copilot"),
    command: copilotShim,
    workspace: ws,
    prompt: "copilot acp turn",
    model: "m1",
    reasoning: "high",
    role: "advisor",
    sandbox: "read-only",
    controllerEnabled: true,
    env: { ...process.env, MOCK_ACP_LOG: copilotLog, MOCK_ACP_ARGS_FILE: copilotArgs, MOCK_ACP_LEGACY_MODES: "1", MOCK_ACP_SESSION_ID: "copilot-sess-1" },
  });
  assert.equal(copilotTurn.sidecar.provider, "copilot");
  assert.deepEqual(JSON.parse(readFileSync(copilotArgs, "utf8")).argv, ["--acp"]);
  const copilotRpcs = readFileSync(copilotLog, "utf8").trim().split("\n").map(JSON.parse).filter((e) => e.event === "rpc");
  assert.ok(copilotRpcs.some((r) => r.method === "session/set_mode" && r.params.modeId === "default"));
});

// verifies: B-c6d58b95, B-bdadafc5, B-9eb0f797, B-6f8ed47f, B-dbffe079
test("createDescribedAcpAdapter and readAcpRungEnv enforce closed GDD_ACP_DESC_JSON contracts, modes, and allow-all/deny-all permissions", async () => {
  const dir = fixtureDir("gdd-acp-described-");
  const ws = join(dir, "ws");
  const promptFile = join(dir, "prompt.txt");
  mkdirSync(ws, { recursive: true });
  writeFileSync(promptFile, "described acp turn");
  const baseEnv = {
    GDD_ACP_PROVIDER: "acme-acp",
    GDD_ACP_COMMAND: "acme-agent",
    GDD_ACP_MODEL: "acme-1",
    GDD_ACP_REASONING: "high",
    GDD_ACP_ROLE: "advisor",
    GDD_ACP_SANDBOX: "read-only",
    GDD_ACP_CONTROLLER: "1",
    GDD_ACP_WORKSPACE: ws,
    GDD_ACP_PROMPT_FILE: promptFile,
  };
  const validDesc = {
    protocol: "acp",
    command: "acme-agent",
    args: ["serve", "--stdio"],
    permissions: { read_only: "deny-all", workspace_write: "allow-all" },
    config_options: { model: "model", reasoning: "reasoning_effort", mode: null },
    usage: "acp",
  };
  const parsed = readAcpRungEnv({ ...baseEnv, GDD_ACP_DESC_JSON: JSON.stringify({ ...validDesc, api_key_env: "ACME_API_KEY" }) });
  assert.equal(parsed.provider, "acme-acp");
  assert.equal(parsed.description.usage, "acp");
  assert.equal(parsed.description.api_key_env, "ACME_API_KEY");
  const parsedNullKey = readAcpRungEnv({ ...baseEnv, GDD_ACP_DESC_JSON: JSON.stringify({ ...validDesc, api_key_env: null }) });
  assert.equal("api_key_env" in parsedNullKey.description, false);

  // Default-branch rejections on malformed GDD_ACP_DESC_JSON payloads (Rule 17).
  for (const badDesc of [
    "{not json",
    JSON.stringify({ protocol: "cli", command: "x", permissions: { read_only: "plan", workspace_write: "accept-edits" }, usage: "acp" }),
    JSON.stringify({ ...validDesc, extra: 1 }),
    JSON.stringify({ ...validDesc, permissions: { read_only: "bogus", workspace_write: "accept-edits" } }),
    JSON.stringify({ ...validDesc, config_options: { unknownKey: "x" } }),
    JSON.stringify({ ...validDesc, args: ["bad\narg"] }),
    JSON.stringify({ ...validDesc, api_key_env: 123 }),
    JSON.stringify({ ...validDesc, api_key_env: "" }),
    JSON.stringify({ ...validDesc, api_key_env: "bad-key" }),
  ]) {
    assert.throws(() => readAcpRungEnv({ ...baseEnv, GDD_ACP_DESC_JSON: badDesc }), (err) => err?.code === "invalid_value", badDesc);
  }

  const allowAllAdapter = createDescribedAcpAdapter("acme-acp", validDesc);
  assert.equal(allowAllAdapter.launchSpec({ workspace: ws }).args.join(" "), "serve --stdio");
  assert.equal(allowAllAdapter.authorizePermission({
    sandbox: "workspace-write", controllerEnabled: true,
    request: { toolCall: { kind: "fetch" }, options: [{ optionId: "ok", kind: "allow_once" }] },
  }).outcome.optionId, "ok");
  assert.equal(allowAllAdapter.authorizePermission({
    sandbox: "read-only", controllerEnabled: false,
    request: { toolCall: { kind: "read" }, options: [{ optionId: "ok", kind: "allow_once" }, { optionId: "no", kind: "reject_once" }] },
  }).outcome.optionId, "no");

  // Full live turn using described ACP with acp-rung.mjs.
  const mockServer = writeMockAcpServer(dir);
  const acmeShim = join(dir, "acme-agent");
  writeFileSync(acmeShim, `#!/bin/sh\nexec "${process.execPath}" "${mockServer}" "$@"\n`, { mode: 0o755 });
  const metaOut = join(dir, "acme.acp.json");
  const acmeLog = join(dir, "acme.jsonl");
  const live = spawnSync(process.execPath, [acpRungScript], {
    encoding: "utf8",
    env: {
      ...process.env,
      ...baseEnv,
      GDD_ACP_COMMAND: acmeShim,
      GDD_ACP_META_FILE: metaOut,
      GDD_ACP_DESC_JSON: JSON.stringify(validDesc),
      MOCK_ACP_LOG: acmeLog,
      MOCK_ACP_LEGACY_MODES: "1",
      MOCK_ACP_SESSION_ID: "desc-sess-1",
    },
  });
  assert.equal(live.status, 0, live.stderr);
  assert.match(live.stdout, /ACP mock OK/);
  assert.equal(JSON.parse(readFileSync(metaOut, "utf8")).provider, "acme-acp");
  const acmeRpcs = readFileSync(acmeLog, "utf8").trim().split("\n").map(JSON.parse).filter((e) => e.event === "rpc");
  assert.equal(acmeRpcs.some((r) => r.method === "session/set_mode"), false, "config_options.mode: null skips mode RPC");
});
