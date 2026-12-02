// Process designer: Rodney Willis
// `gdd mcp`: the controller's commands as Model Context Protocol tools over
// stdio. JSON-RPC 2.0, one message per line, framed here so the controller
// stays dependency-free. The server holds no state of its own: every tool
// call runs the same `gdd <command> --json` a person would type, in the
// server's workspace, and returns its JSON -- result or refusal -- unchanged.
// A call can never assert human approval, so the commands that require
// --approved-by are not tools, and no tool accepts --approved-by or --manual.
import { readSync, writeSync } from "node:fs";
import { spawnSync } from "node:child_process";

/** Protocol revisions this server speaks, newest first. */
// governs: B-42eaa03c
export const MCP_PROTOCOL_VERSIONS = Object.freeze(["2025-06-18", "2025-03-26", "2024-11-05"]);

/** Flags no tool offers: they assert a person's authority, which an MCP call cannot carry. */
// governs: B-42eaa03c, B-b41b0a96
export const MCP_WITHHELD_FLAGS = Object.freeze(["approved-by", "manual"]);

/**
 * Global flags the server fixes or withholds: workspace/process-root/format belong
 * to the server, while actor/now/operation-id are reserved for controlled runtime
 * execution rather than caller overrides.
 */
// governs: B-42eaa03c, B-b41b0a96
const SERVER_GLOBAL_FLAGS = new Set([
  "workspace",
  "process-root",
  "json",
  "text",
  "actor",
  "now",
  "operation-id",
]);

/**
 * Per-command flags withheld from MCP exposure (arbitrary host file inputs or
 * launch-word helpers).
 */
// governs: B-42eaa03c, B-b41b0a96
export const MCP_TOOL_WITHHELD_FLAGS = Object.freeze({
  "bug report": new Set(["evidence-file", "stdin-json"]),
  "decide propose": new Set(["proposal-file"]),
  "certify brief": new Set(["certification-config"]),
  "evidence record": new Set(["certification-config"]),
  "models resolve": new Set(["prompt-file", "launch-words"]),
  "surfaces check": new Set(["install-root"]),
  "behavior relocate": new Set(["stdin-json"]),
});

/**
 * Explicit allowlist of controller commands exposed as MCP tools (default-deny).
 */
// governs: B-42eaa03c, B-b41b0a96
export const MCP_ALLOWED_COMMANDS = Object.freeze(new Set([
  // Read & inspect commands
  "areas",
  "audit",
  "authorizations",
  "autonomy",
  "behaviors",
  "bugs",
  "certify brief",
  "certify receipt",
  "close-attempts",
  "close-check",
  "contract",
  "cost",
  "dashboard",
  "envelope show",
  "fingerprint",
  "goals",
  "ideas",
  "models show",
  "models resolve",
  "next",
  "outcome show",
  "outcomes",
  "plans",
  "preflight",
  "prices",
  "queue",
  "releases",
  "repo",
  "session status",
  "status",
  "surfaces check",
  "survey",
  "test registry",
  "test-inputs",
  "test-paths",
  "version",
  // Agent workflow commands
  "anchors propose",
  "area propose",
  "behavior acknowledge",
  "behavior amend",
  "behavior capture",
  "behavior reconcile",
  "behavior relocate",
  "behavior remove",
  "behavior report-conflict",
  "behavior report-defect",
  "bug report",
  "decide propose",
  "decide reassess",
  "decide request",
  "decide resolve",
  "edge add",
  "edge remove",
  "evidence inadmissible",
  "evidence record",
  "finding add",
  "finding carry",
  "finding ignore",
  "finding recover",
  "finding resolve",
  "finding uncarry",
  "finding waive",
  "goal amend",
  "goal block",
  "goal claim",
  "goal close",
  "goal pause",
  "goal restate",
  "goal resume",
  "goal start",
  "goal switch",
  "handoff",
  "idea capture",
  "idea evaluate",
  "idea refine",
  "idea to-goal",
  "idea to-plan",
  "invalidate",
  "node add",
  "node status",
  "outcome amend",
  "outcome propose",
  "outcome reconcile",
  "plan close",
  "plan emit",
  "plan new",
  "plan prototype",
  "plan slice",
  "plan specify",
  "plan to-goal",
  "proposal assess",
  "reconcile",
  "reuse propose",
  "revalidate",
  "session report",
  "work add",
  "work block",
  "work done",
  "work fail",
  "work retry",
  "work start",
  "work supersede",
  "work unblock",
  "work waive",
]));

/** The tool name for a command: MCP names allow no spaces. */
// governs: B-42eaa03c
export const toolName = (command) => command.replaceAll(" ", "_");

// governs: B-42eaa03c
const SCHEMA_BY_KIND = {
  boolean: () => ({ type: "boolean" }),
  single: () => ({ type: "string" }),
  repeatable: () => ({ type: "array", items: { type: "string" } }),
};

/** The first help line that documents `command`, as the tool's description. */
// governs: none
function helpLine(help, command) {
  const line = help.split("\n").map((text) => text.trim()).find((text) => text === command || text.startsWith(`${command} `));
  return line ? line.replace(/\s+/g, " ") : null;
}

/**
 * One tool per command in `names` (help --json), less the server itself and
 * every command that requires --approved-by. Each input schema is the
 * command's own flags plus the caller-settable global flags, closed, with
 * --approved-by and --manual left out.
 */
// governs: B-42eaa03c
export function mcpTools(names, contract, help) {
  const available = new Set(names);
  for (const command of MCP_ALLOWED_COMMANDS) {
    if (!available.has(command)) {
      throw new Error(`MCP_ALLOWED_COMMANDS names ${command}, which help --json does not expose`);
    }
  }
  const globals = Object.entries(contract.global_flags).filter(([flag]) => !SERVER_GLOBAL_FLAGS.has(flag));
  const tools = [];
  const byName = new Map();
  for (const command of names) {
    if (!MCP_ALLOWED_COMMANDS.has(command)) continue;
    const own = contract.commands[command];
    if (!own) throw new Error(`help --json names ${command}, which the contract does not derive`);
    const toolWithheld = MCP_TOOL_WITHHELD_FLAGS[command];
    const kinds = new Map();
    for (const [flag, spec] of [...globals, ...Object.entries(own.flags)]) {
      if (MCP_WITHHELD_FLAGS.includes(flag) || SERVER_GLOBAL_FLAGS.has(flag) || toolWithheld?.has(flag)) continue;
      if (!SCHEMA_BY_KIND[spec.kind]) throw new Error(`${command} --${flag} has flag kind ${spec.kind}, which the MCP server cannot describe`);
      kinds.set(flag, spec.kind);
    }
    const name = toolName(command);
    if (byName.has(name)) throw new Error(`${command} and ${byName.get(name).command} share the tool name ${name}`);
    const properties = Object.fromEntries([...kinds].sort(([a], [b]) => a.localeCompare(b)).map(([flag, kind]) => [flag, SCHEMA_BY_KIND[kind]()]));
    const usage = helpLine(help, command);
    const tool = {
      name,
      title: `gdd ${command}`,
      description: `Runs \`gdd ${command} --json\` and returns its JSON result or refusal unchanged.${usage ? ` Usage: ${usage}` : ""}`,
      inputSchema: { type: "object", properties, additionalProperties: false },
    };
    tools.push(tool);
    byName.set(name, { command, kinds, tool });
  }
  return { tools, byName };
}

/** A JSON-RPC invalid-params error, raised before any command runs. */
// governs: B-b41b0a96
class InvalidParams extends Error {
  constructor(message, data) { super(message); this.data = data; }
}

/**
 * The command-line tokens for a tool call's arguments: a closed form per
 * flag kind, refusing anything else -- a withheld flag, a flag the tool does
 * not have, or a value of the wrong type -- as invalid params.
 */
// governs: B-b41b0a96
export function callTokens(entry, args) {
  if (args === undefined || args === null) args = {};
  if (typeof args !== "object" || Array.isArray(args)) throw new InvalidParams("tool arguments must be an object", { arguments: args });
  const tokens = [];
  for (const [flag, value] of Object.entries(args)) {
    if (MCP_WITHHELD_FLAGS.includes(flag)) {
      throw new InvalidParams(`no tool accepts --${flag}: an MCP call cannot assert human approval`, { flag });
    }
    if (SERVER_GLOBAL_FLAGS.has(flag)) {
      throw new InvalidParams(`no tool accepts --${flag}: the MCP server fixes or withholds global runtime flags`, { flag });
    }
    if (MCP_TOOL_WITHHELD_FLAGS[entry.command]?.has(flag)) {
      throw new InvalidParams(`${entry.tool.name} does not accept --${flag} over MCP`, { flag });
    }
    const kind = entry.kinds.get(flag);
    if (!kind) throw new InvalidParams(`${entry.tool.name} does not accept ${flag}`, { flag });
    if (kind === "boolean") {
      if (typeof value !== "boolean") throw new InvalidParams(`${flag} must be a boolean`, { flag });
      if (value) tokens.push(`--${flag}`);
    } else if (kind === "single") {
      if (typeof value !== "string") throw new InvalidParams(`${flag} must be a string`, { flag });
      tokens.push(`--${flag}=${value}`);
    } else {
      if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) throw new InvalidParams(`${flag} must be an array of strings`, { flag });
      for (const item of value) tokens.push(`--${flag}=${item}`);
    }
  }
  return tokens;
}

/**
 * Runs one command through the controller entry point, exactly as the
 * command line does, and reads back its JSON. A result whose `ok` is false is
 * a refusal and is returned as a tool error, code and details unchanged.
 */
// governs: B-991a951f
function runTool(server, entry, args) {
  const tokens = callTokens(entry, args);
  const argv = [server.entry, ...entry.command.split(" "), ...tokens, "--json", `--workspace=${server.workspace}`, `--process-root=${server.processRoot}`];
  const child = spawnSync(process.execPath, argv, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 });
  let parsed = null;
  try { parsed = JSON.parse(child.stdout); } catch { parsed = null; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    const why = child.error ? child.error.message : `gdd ${entry.command} exited ${child.status ?? child.signal} without a JSON result`;
    return { content: [{ type: "text", text: `${why}\n${child.stderr || ""}`.trim() }], isError: true };
  }
  return { content: [{ type: "text", text: child.stdout.trim() }], structuredContent: parsed, isError: parsed.ok === false };
}

// governs: none
const rpcError = (id, code, message, data) => ({ jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } });

/**
 * The response to one parsed JSON-RPC message, or null for a notification.
 * Requests are a closed set of methods; anything else is method-not-found.
 */
// governs: B-42eaa03c, B-991a951f, B-b41b0a96
export function handleMessage(server, message) {
  if (!message || typeof message !== "object" || Array.isArray(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return rpcError(message && typeof message === "object" && !Array.isArray(message) && "id" in message ? message.id : null, -32600, "invalid request");
  }
  const notification = !("id" in message);
  if (notification) return null;
  const { id, method, params } = message;
  const reply = (result) => ({ jsonrpc: "2.0", id, result });
  if (method === "initialize") {
    const asked = params?.protocolVersion;
    return reply({
      protocolVersion: MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "gdd", title: "Goal-Driven Development controller", version: server.version },
      instructions: "Each tool runs one allowlisted gdd controller command with --json in this server's workspace and returns its JSON unchanged, refusals included. Commands and flags that assert human approval, override identity or clock, or read arbitrary host paths are withheld from MCP.",
    });
  }
  if (method === "ping") return reply({});
  if (method === "tools/list") return reply({ tools: server.tools.tools });
  if (method === "tools/call") {
    const entry = typeof params?.name === "string" ? server.tools.byName.get(params.name) : undefined;
    if (!entry) return rpcError(id, -32602, `unknown tool: ${params?.name}`, { name: params?.name ?? null });
    try { return reply(runTool(server, entry, params.arguments)); }
    catch (error) {
      if (error instanceof InvalidParams) return rpcError(id, -32602, error.message, error.data);
      throw error;
    }
  }
  return rpcError(id, -32601, `method not found: ${method}`);
}

/** Blocks the thread for `ms` without spinning, while a non-blocking stdin has nothing yet. */
// governs: none
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Serves newline-delimited JSON-RPC from `input` (a file descriptor) to
 * `output` until end of input. Returns how many messages it read.
 */
// governs: B-42eaa03c
export function serveMcp(server, { input = 0, output = 1 } = {}) {
  const chunk = Buffer.alloc(64 * 1024);
  let pending = Buffer.alloc(0);
  let messages = 0;
  // A pipe takes a partial write, or EAGAIN when non-blocking and full: keep
  // writing until every byte of the line is out, and throw on anything else.
  const send = (response) => {
    const line = Buffer.from(`${JSON.stringify(response)}\n`, "utf8");
    for (let written = 0; written < line.length;) {
      try { written += writeSync(output, line, written, line.length - written); }
      catch (error) {
        if (error.code === "EAGAIN") { pause(10); continue; }
        throw error;
      }
    }
  };
  const handleLine = (line) => {
    const text = line.toString("utf8").replace(/\r$/, "");
    if (!text.trim()) return;
    messages += 1;
    let message;
    try { message = JSON.parse(text); }
    catch { send(rpcError(null, -32700, "parse error")); return; }
    const response = handleMessage(server, message);
    if (response) send(response);
  };
  for (;;) {
    let read;
    try { read = readSync(input, chunk, 0, chunk.length, null); }
    catch (error) {
      if (error.code === "EAGAIN") { pause(10); continue; }
      if (error.code === "EOF") break;
      throw error;
    }
    if (read === 0) break;
    pending = Buffer.concat([pending, chunk.subarray(0, read)]);
    for (let at = pending.indexOf(10); at !== -1; at = pending.indexOf(10)) {
      handleLine(pending.subarray(0, at));
      pending = pending.subarray(at + 1);
    }
  }
  if (pending.length) handleLine(pending);
  return messages;
}
