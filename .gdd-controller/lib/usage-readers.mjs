// Process designer: Rodney Willis
// Provider readers: sum the usage a finished session recorded, split it by
// what the session worked on, and classify where its time went. Each reader
// recognizes a closed set of record forms, one JSON value per line read with
// JSON.parse, and counts every other line under `unrecognized`; nothing it
// keeps is text or a path -- only counts, model names, ids and timestamps.
import { closeSync, openSync, readSync } from "node:fs";
import { createHash } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { readTimestamp } from "./cost.mjs";
import { REASONING_LEVELS, isServedRung, servedHarness } from "./models.mjs";

// governs: none
const CHUNK = 1 << 20;

/**
 * Every line of a file, read in chunks so a session file larger than a
 * JavaScript string can hold is still read, and the file's sha256 beside
 * them. Calls `onLine(text)` for each line, the last one included when the
 * file does not end with a newline.
 */
// governs: B-0b44d963
export function eachLine(path, onLine) {
  const hash = createHash("sha256");
  const decoder = new StringDecoder("utf8");
  const buffer = Buffer.alloc(CHUNK);
  const fd = openSync(path, "r");
  let carry = "";
  try {
    for (;;) {
      const read = readSync(fd, buffer, 0, CHUNK, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
      const parts = (carry + decoder.write(buffer.subarray(0, read))).split("\n");
      carry = parts.pop();
      for (const line of parts) onLine(line);
    }
    carry += decoder.end();
    if (carry.length) onLine(carry);
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

/** A non-negative safe integer, else undefined. */
// governs: none
const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : undefined);
// governs: none
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
/** A reasoning level the ladder knows, else null: a provider's other words are not guessed at. */
// governs: B-0b44d963
const effortOf = (value) => (REASONING_LEVELS.includes(value) ? value : null);

/**
 * The fields a usage object holds of `known`, each a non-negative integer,
 * or null when it holds none of them or one of them is not such an integer.
 * Nested fields are named with dots, as `as_reported` keeps them.
 */
// governs: B-0b44d963
function knownFields(object, known) {
  if (!isObject(object)) return null;
  const fields = {};
  for (const name of known) {
    const value = name.split(".").reduce((node, part) => (isObject(node) ? node[part] : undefined), object);
    if (value === undefined) continue;
    if (count(value) === undefined) return null;
    fields[name] = value;
  }
  return Object.keys(fields).length ? fields : null;
}

/** The command a tool call runs, when it names one as a string: a shell tool's `command` or `cmd`. */
// governs: B-0b44d963
function commandOf(input) {
  if (!isObject(input)) return null;
  const value = input.command ?? input.cmd;
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((part) => typeof part === "string")) return value.join(" ");
  return null;
}

/**
 * The tools that only wait, by name, as both providers call them on this
 * machine: Claude Code's background-output polls and monitor, and Codex's
 * `sleep`, `wait` and `wait_agent`.
 */
// governs: B-0659cca8
const WAIT_TOOLS = new Set(["BashOutput", "TaskOutput", "Monitor", "sleep", "wait", "wait_agent"]);

/**
 * The read-only checks a wait may run beside its sleep, Rodney's closed list
 * (2026-10-02): a poll that sleeps and looks is still a wait.
 */
// governs: B-0659cca8
const WAIT_CHECKS = new Set(["tail", "cat", "head", "ls", "grep", "ps", "wc", "test", "[", "echo"]);

/**
 * Anything that makes a command's meaning depend on shell syntax this reader
 * does not read: a line break, a quote, a backtick, `$(`, a heredoc, a pipe or
 * redirection, a background `&`, or a `bash -c`, `sh -c`, `env` or `nohup`.
 * A command holding any of them is work, never read further.
 */
// governs: B-0659cca8
const NOT_PLAIN = /[\n'"`|<>(){}\\]|\$\(|(?<!&)&(?!&)|\b(?:bash|sh)\s+-c\b|\benv\b|\bnohup\b/;

/** A plain unquoted argument: letters, digits and `_ . / : = + , % @ - ] [ ! *`. */
// governs: B-0659cca8
const PLAIN_WORD = /^[A-Za-z0-9_./:=+,%@*!\[\]-]+$/;

/** One simple command of a wait: `sleep N`, or a listed check with plain arguments, optionally negated by `!`. */
// governs: B-0659cca8
function waitPart(part) {
  let words = part.split(/\s+/).filter(Boolean);
  if (words[0] === "!") words = words.slice(1);
  if (!words.length || !words.every((word) => PLAIN_WORD.test(word))) return null;
  if (words[0] === "sleep") return words.length === 2 && /^\d+(?:\.\d+)?[smhd]?$/.test(words[1]) ? "sleep" : null;
  return WAIT_CHECKS.has(words[0]) ? "check" : null;
}

/**
 * Whether a shell command only waits, read fail-safe: one line, nothing in
 * NOT_PLAIN, and either simple commands joined by `;` or `&&` that are each
 * `sleep N` or a listed check, at least one a sleep -- or a single-line
 * `while`/`until <check>; do <those>; done` with a sleep. Anything else is
 * work. This undercounts blocked time (a poll written any other way counts
 * as work) and never reads a command it cannot read as blocked.
 */
// governs: B-0659cca8
function waitCommand(command) {
  const text = String(command).trim();
  if (!text || NOT_PLAIN.test(text)) return false;
  const parts = text.split(/\s*(?:;|&&)\s*/).filter(Boolean);
  const kinds = [];
  const loop = /^(?:while|until)\s/.test(parts[0]);
  if (loop) {
    if (parts.length < 3 || parts.at(-1) !== "done" || !/^do\s/.test(parts[1])) return false;
    kinds.push(waitPart(parts[0].replace(/^(?:while|until)\s+/, "")), waitPart(parts[1].replace(/^do\s+/, "")));
    for (const part of parts.slice(2, -1)) kinds.push(waitPart(part));
  } else {
    for (const part of parts) kinds.push(waitPart(part));
  }
  return kinds.every((kind) => kind !== null) && kinds.includes("sleep");
}

/**
 * Whether a tool call is a wait: a wait tool by name, or a call whose every
 * shell command only waits. Anything else is work.
 */
// governs: B-0659cca8
export function isWait(name, commands) {
  if (WAIT_TOOLS.has(name)) return true;
  const list = (Array.isArray(commands) ? commands : [commands]).filter((item) => typeof item === "string");
  return list.length > 0 && list.every(waitCommand);
}

/** Read one JavaScript string literal without evaluating source. */
// governs: B-0659cca8
function execString(source, start) {
  const quote = source[start];
  if (quote !== "'" && quote !== '"') return null;
  let value = "";
  for (let index = start + 1; index < source.length; index++) {
    const char = source[index];
    if (char === "\n" || char === "\r") return null;
    if (char === quote) return { value, end: index + 1 };
    if (char === "\\") {
      const next = source[++index];
      if (next === undefined || !/['"\\nrtbfv0]/.test(next)) return null;
      value += ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", 0: "\0" })[next] ?? next;
    } else value += char;
  }
  return null;
}

/**
 * Read the whole, closed exec grammar. Any unconsumed source makes the call
 * work, including a statement beside an otherwise valid wait.
 */
// governs: B-0659cca8, B-ee2499e2
export function codexExecCommands(input) {
  const text = String(input).trim();
  const commands = [];
  const tools = [];
  let remaining = text;
  while (remaining) {
    const head = /^(?:await[ \t]+)?tools\.([A-Za-z_][A-Za-z0-9_]*)\([ \t]*/.exec(remaining);
    if (!head) return { commands: [], tools: ["unknown"] };
    const name = head[1];
    remaining = remaining.slice(head[0].length);
    if (name === "exec_command") {
      const key = /^\{[ \t]*(?:cmd|"cmd"|'cmd')[ \t]*:[ \t]*/.exec(remaining);
      if (!key) return { commands: [], tools: ["unknown"] };
      remaining = remaining.slice(key[0].length);
      const literal = execString(remaining, 0);
      if (!literal) return { commands: [], tools: ["unknown"] };
      remaining = remaining.slice(literal.end);
      const end = /^[ \t]*\}[ \t]*\)/.exec(remaining);
      if (!end) return { commands: [], tools: ["unknown"] };
      commands.push(literal.value);
      remaining = remaining.slice(end[0].length);
    } else if (WAIT_TOOLS.has(name)) {
      const args = /^(?:\)|\{[ \t]*(?:(?:[A-Za-z_][A-Za-z0-9_]*|"[^"\n]*"|'[^'\n]*')[ \t]*:[ \t]*(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|-?\d+(?:\.\d+)?|true|false|null)(?:[ \t]*,[ \t]*(?:[A-Za-z_][A-Za-z0-9_]*|"[^"\n]*"|'[^'\n]*')[ \t]*:[ \t]*(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|-?\d+(?:\.\d+)?|true|false|null))*[ \t]*)?\}[ \t]*\))/.exec(remaining);
      if (!args) return { commands: [], tools: ["unknown"] };
      remaining = remaining.slice(args[0].length);
    } else return { commands: [], tools: ["unknown"] };
    tools.push(name);
    const separator = /^[ \t]*(?:;[ \t\n\r]*|[\n\r]+[ \t]*)/.exec(remaining);
    if (!separator && remaining) return { commands: [], tools: ["unknown"] };
    if (separator) remaining = remaining.slice(separator[0].length);
  }
  return { commands, tools };
}

/**
 * Whether a JavaScript exec call only waits: it calls at least one tool, every
 * tool it calls is a wait tool or exec_command, every exec_command's cmd was
 * read as a string literal and only waits, and it waits somewhere. A wait
 * beside any work, or beside a command the reader could not read, is work.
 */
// governs: B-0659cca8
export function execWaits({ commands, tools }) {
  if (!tools.length || !tools.every((name) => WAIT_TOOLS.has(name) || name === "exec_command")) return false;
  // Every exec_command call must have had its cmd read as a literal: one the
  // reader could not read may be work, so the call is work.
  if (commands.length !== tools.filter((name) => name === "exec_command").length) return false;
  if (!commands.every(waitCommand)) return false;
  return tools.some((name) => WAIT_TOOLS.has(name)) || commands.length > 0;
}

// governs: B-0b44d963
const CLAUDE_FIELDS = ["input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens",
  "output_tokens_details.thinking_tokens", "cache_creation.ephemeral_5m_input_tokens", "cache_creation.ephemeral_1h_input_tokens"];

/** Claude Code's usage fields as the canonical token types. Input excludes cache; thinking is part of output. */
// governs: B-0b44d963
function claudeTokens(fields) {
  const tokens = {};
  if ("input_tokens" in fields) tokens.input = fields.input_tokens;
  if ("cache_read_input_tokens" in fields) tokens.cache_read = fields.cache_read_input_tokens;
  const split = "cache_creation.ephemeral_5m_input_tokens" in fields || "cache_creation.ephemeral_1h_input_tokens" in fields;
  if (split) {
    if ("cache_creation.ephemeral_5m_input_tokens" in fields) tokens.cache_write_5m = fields["cache_creation.ephemeral_5m_input_tokens"];
    if ("cache_creation.ephemeral_1h_input_tokens" in fields) tokens.cache_write_1h = fields["cache_creation.ephemeral_1h_input_tokens"];
  } else if ("cache_creation_input_tokens" in fields) tokens.cache_write = fields.cache_creation_input_tokens;
  const thinking = fields["output_tokens_details.thinking_tokens"];
  if ("output_tokens" in fields) {
    if (thinking !== undefined && thinking <= fields.output_tokens) { tokens.output = fields.output_tokens - thinking; tokens.reasoning = thinking; }
    else if (thinking === undefined) tokens.output = fields.output_tokens;
  } else if (thinking !== undefined) tokens.reasoning = thinking;
  return tokens;
}

/**
 * The Claude Code record types this reader knows, as observed in this
 * machine's transcripts on 2026-10-01: those that carry a timestamp, and
 * those that never do (titles, modes, snapshots, cost state). A record of
 * any other type, or a timed type without a parseable timestamp, is
 * unrecognized.
 */
// governs: B-0b44d963
const CLAUDE_TIMED = new Set(["assistant", "user", "attachment", "system", "queue-operation", "file-history-delta"]);
// governs: B-0b44d963
const CLAUDE_UNTIMED = new Set(["agent-name", "ai-title", "atis-latch", "bridge-session", "cost-state", "custom-title", "file-history-snapshot",
  "last-prompt", "launched", "mode", "permission-mode", "result", "started", "summary"]);

/**
 * A Claude Code session or subagent transcript as steps. Recognized: a JSON
 * object whose `type` is one of the known types, a timed one with a
 * parseable `timestamp`. An
 * assistant record with `message.usage` holding a known field and
 * `message.model` a string is usage, keyed by `message.id`: Claude Code
 * writes one record per content block and repeats the message's usage on
 * each, so the last record of a message is its usage. A user record ends a
 * tool call (`tool_result`), or opens a turn a person (`origin.kind: human`),
 * a background notification (`task-notification`) or another agent (`peer`)
 * started. Anything else is unrecognized.
 */
// governs: B-0b44d963, B-0659cca8, B-a09ff863
export function readClaude(path) {
  const steps = [];
  const tools = new Map();
  const workerTimes = new Map();
  const messageRewrites = new Map();
  const markTimed = (workerKey, ms) => {
    if (workerKey) workerTimes.set(workerKey, { ...workerTimes.get(workerKey), lastTimed: ms });
  };
  let unrecognized = 0;
  let cwd = null;
  const sha = eachLine(path, (line) => {
    if (!line.trim()) return;
    let record;
    try { record = JSON.parse(line); } catch { unrecognized += 1; return; }
    if (!isObject(record) || typeof record.type !== "string") { unrecognized += 1; return; }
    if (CLAUDE_UNTIMED.has(record.type)) return;
    if (!CLAUDE_TIMED.has(record.type)) { unrecognized += 1; return; }
    const ms = readTimestamp(record.timestamp);
    if (ms === null) { unrecognized += 1; return; }
    if (typeof record.cwd === "string") cwd ??= record.cwd;
    const worker = { session_id: typeof record.sessionId === "string" ? record.sessionId : undefined, agent_id: typeof record.agentId === "string" ? record.agentId : undefined };
    const workerKey = worker.session_id ? JSON.stringify([worker.session_id, worker.agent_id ?? null]) : null;
    if (record.type === "assistant" && isObject(record.message) && "usage" in record.message) {
      const fields = knownFields(record.message.usage, CLAUDE_FIELDS);
      if (!fields || typeof record.message.model !== "string" || !record.message.model) { unrecognized += 1; return; }
      const messageKey = typeof record.message.id === "string" ? record.message.id : `line-${steps.length}`;
      const state = workerKey ? workerTimes.get(workerKey) : null;
      const requestMs = state?.lastTimed;
      const rewriteKey = workerKey ? JSON.stringify([workerKey, messageKey]) : null;
      if (rewriteKey && !messageRewrites.has(rewriteKey)) {
        const gap = requestMs === undefined || state?.previousRequest === undefined ? null : requestMs - state.previousRequest;
        messageRewrites.set(rewriteKey, gap);
        if (requestMs !== undefined) workerTimes.set(workerKey, { ...state, previousRequest: requestMs });
      }
      const blocks = Array.isArray(record.message.content) ? record.message.content : [];
      const calls = [];
      for (const block of blocks) {
        if (!isObject(block) || block.type !== "tool_use" || typeof block.id !== "string") continue;
        calls.push(block.id);
        if (!tools.has(workerKey)) tools.set(workerKey, new Map());
        tools.get(workerKey).set(block.id, isWait(block.name, commandOf(block.input)));
      }
      const toolUses = calls.length;
      steps.push({ ms, cls: "model", worker, calls, usage: {
        key: rewriteKey ?? messageKey,
        model: record.message.model, effort: effortOf(record.effort), fields, tokens: claudeTokens(fields), tool_uses: toolUses,
        ...(rewriteKey ? { cache_rewrite: (() => {
          const gap = messageRewrites.get(rewriteKey);
          const split = fields["cache_creation.ephemeral_5m_input_tokens"] !== undefined || fields["cache_creation.ephemeral_1h_input_tokens"] !== undefined;
          return {
            ...(gap !== null && gap > 300000 && fields["cache_creation.ephemeral_5m_input_tokens"] !== undefined ? { cache_write_5m: fields["cache_creation.ephemeral_5m_input_tokens"] } : {}),
            ...(gap !== null && gap > 3600000 && fields["cache_creation.ephemeral_1h_input_tokens"] !== undefined ? { cache_write_1h: fields["cache_creation.ephemeral_1h_input_tokens"] } : {}),
            ...(!split && fields.cache_creation_input_tokens !== undefined ? { unjudged: 1 } : {}),
          };
        })() } : {}),
      } });
      markTimed(workerKey, ms);
      return;
    }
    if (record.type === "user" && isObject(record.message)) {
      const content = record.message.content;
      const results = Array.isArray(content) ? content.filter((block) => isObject(block) && block.type === "tool_result") : [];
      if (results.length) {
        const resultWorkerKey = workerKey ?? (() => {
          const owners = new Set([...tools].filter(([key, calls]) => key && results.some((block) => calls.has(block.tool_use_id))).map(([key]) => key));
          return owners.size === 1 ? [...owners][0] : null;
        })();
        const known = results.filter((block) => tools.get(resultWorkerKey)?.has(block.tool_use_id));
        // Blocked only when every result returned here was a wait: a wait beside work is work.
        // A result whose call the reader never saw may be work, so beside a wait it makes the record work.
        const cls = !known.length ? "unclassified" : known.length < results.length ? "tool" : known.every((block) => tools.get(resultWorkerKey).get(block.tool_use_id)) ? "blocked" : "tool";
        const resultWorker = resultWorkerKey && !workerKey ? JSON.parse(resultWorkerKey) : null;
        steps.push({ ms, cls, worker: resultWorker ? { session_id: resultWorker[0], agent_id: resultWorker[1] ?? undefined } : worker,
          results: results.map((block) => block.tool_use_id).filter((id) => typeof id === "string") });
        markTimed(resultWorkerKey, ms);
        return;
      }
      const kind = isObject(record.origin) ? record.origin.kind : undefined;
      const cls = { human: "awaiting_person", "task-notification": "blocked", peer: "awaiting_coordinator", coordinator: "awaiting_coordinator" }[kind] ?? "unclassified";
      steps.push({ ms, cls, worker });
      markTimed(workerKey, ms);
      return;
    }
    steps.push({ ms, cls: "unclassified", worker });
    markTimed(workerKey, ms);
  });
  return { steps, unrecognized, sha256: sha, cwd };
}

// governs: B-0b44d963
const CODEX_FIELDS = ["input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens", "reasoning_output_tokens", "total_tokens"];

/** Codex's last_token_usage as canonical types: input includes cache and output includes reasoning, so both are subtracted. */
// governs: B-0b44d963
function codexTokens(fields) {
  const tokens = {};
  const cached = fields.cached_input_tokens;
  if ("input_tokens" in fields && (cached === undefined || cached <= fields.input_tokens)) tokens.input = fields.input_tokens - (cached ?? 0);
  if (cached !== undefined) tokens.cache_read = cached;
  if ("cache_write_input_tokens" in fields) tokens.cache_write = fields.cache_write_input_tokens;
  const reasoning = fields.reasoning_output_tokens;
  if ("output_tokens" in fields && (reasoning === undefined || reasoning <= fields.output_tokens)) tokens.output = fields.output_tokens - (reasoning ?? 0);
  if (reasoning !== undefined) tokens.reasoning = reasoning;
  return tokens;
}

/** The Codex rollout record types this reader knows, as observed on 2026-10-01; each carries a timestamp. */
// governs: B-0b44d963
const CODEX_TYPES = new Set(["session_meta", "turn_context", "event_msg", "response_item", "token_usage_record", "world_state", "compacted",
  "inter_agent_communication_metadata", "realtime_item"]);

/**
 * A Codex rollout file as steps. Recognized: a JSON object whose `type` is
 * one of the known types, with a parseable `timestamp`. `session_meta` names the session and
 * working directory; `turn_context` the model and effort in force;
 * `event_msg`/`token_count` with `info.last_token_usage` holding known
 * fields is one turn's usage (an `info` of null is the session's opening
 * count and adds nothing); a function or custom tool call opens a tool
 * interval and its output ends it, `blocked` when the call was a wait;
 * `event_msg`/`user_message` ends the gap a person's message started. Tool
 * calls count toward the turn whose token_count follows them, or the last
 * turn when none follows. A usage before any turn_context names a model is
 * unrecognized, as is any line outside these forms' shape.
 */
// governs: B-0b44d963, B-0659cca8
export function readCodex(path) {
  const steps = [];
  let unrecognized = 0;
  let cwd = null;
  let session = undefined;
  const workers = new Map();
  const sha = eachLine(path, (line) => {
    if (!line.trim()) return;
    let record;
    try { record = JSON.parse(line); } catch { unrecognized += 1; return; }
    if (!isObject(record) || !CODEX_TYPES.has(record.type)) { unrecognized += 1; return; }
    const ms = readTimestamp(record.timestamp);
    if (ms === null) { unrecognized += 1; return; }
    const payload = isObject(record.payload) ? record.payload : {};
    if (record.type === "session_meta") {
      if (typeof payload.id === "string") session = payload.id;
      if (typeof payload.cwd === "string") cwd ??= payload.cwd;
      return;
    }
    const worker = { session_id: typeof record.sessionId === "string" ? record.sessionId : session,
      agent_id: typeof record.agentId === "string" ? record.agentId : undefined };
    const workerKey = JSON.stringify([worker.session_id ?? null, worker.agent_id ?? null]);
    if (!workers.has(workerKey)) workers.set(workerKey, { model: null, effort: null, waits: new Map(), pendingCalls: [] });
    const state = workers.get(workerKey);
    if (record.type === "turn_context") {
      if (typeof payload.model === "string" && payload.model) state.model = payload.model;
      state.effort = effortOf(payload.effort);
      return;
    }
    if (record.type === "event_msg" && payload.type === "token_count") {
      if (payload.info === null) return;
      const fields = knownFields(payload.info?.last_token_usage, CODEX_FIELDS);
      if (!fields || !state.model) { unrecognized += 1; return; }
      const calls = state.pendingCalls;
      steps.push({ ms, cls: "model", worker, usage: { key: `turn-${steps.length}`, model: state.model, effort: state.effort, fields, tokens: codexTokens(fields), tool_uses: calls.length, callIds: calls } });
      state.pendingCalls = [];
      return;
    }
    if (record.type === "response_item" && (payload.type === "function_call" || payload.type === "custom_tool_call")) {
      let input = payload.input;
      if (typeof payload.arguments === "string") { try { input = JSON.parse(payload.arguments); } catch { input = null; } }
      // The JavaScript exec tool carries its shell commands inside its source;
      // a function call carries one in its arguments.
      const exec = payload.type === "custom_tool_call" && payload.name === "exec" && typeof input === "string" ? codexExecCommands(input) : null;
      const commands = exec ? exec.commands : [typeof input === "string" ? input : commandOf(input)].filter((item) => typeof item === "string");
      const id = typeof payload.call_id === "string" ? payload.call_id : `call-${steps.length}`;
      state.waits.set(id, exec ? execWaits(exec) : isWait(payload.name, commands));
      state.pendingCalls.push(id);
      steps.push({ ms, cls: "model", worker, calls: [id] });
      return;
    }
    if (record.type === "response_item" && (payload.type === "function_call_output" || payload.type === "custom_tool_call_output")) {
      const known = state.waits.has(payload.call_id);
      steps.push({ ms, cls: !known ? "unclassified" : state.waits.get(payload.call_id) ? "blocked" : "tool", worker, results: typeof payload.call_id === "string" ? [payload.call_id] : [] });
      return;
    }
    if (record.type === "event_msg" && payload.type === "user_message") {
      steps.push({ ms, cls: "awaiting_person", worker });
      return;
    }
    steps.push({ ms, cls: "unclassified", worker });
  });
  // Tool calls after the last token count belong to that last turn.
  for (const [key, state] of workers) {
    const calls = state.pendingCalls;
    const last = steps.filter((step) => step.usage && JSON.stringify([step.worker.session_id ?? null, step.worker.agent_id ?? null]) === key).at(-1);
    if (last) { last.usage.tool_uses += calls.length; last.usage.callIds = [...last.usage.callIds, ...calls]; }
  }
  return { steps, unrecognized, sha256: sha, cwd };
}

// governs: B-0b44d963
const GROK_FIELDS = ["inputTokens", "outputTokens", "cachedReadTokens", "cacheCreationTokens", "reasoningTokens", "totalTokens"];

/**
 * Grok's fields as canonical types. The spike settled cache reads, cache
 * writes and reasoning as their own counts; whether inputTokens holds the
 * cached tokens and outputTokens the reasoning is not established against
 * the provider's billing, so input and output stay unknown and only
 * `as_reported` keeps them.
 */
// governs: B-0b44d963
function grokTokens(fields) {
  const tokens = {};
  if ("cachedReadTokens" in fields) tokens.cache_read = fields.cachedReadTokens;
  if ("cacheCreationTokens" in fields) tokens.cache_write = fields.cacheCreationTokens;
  if ("reasoningTokens" in fields) tokens.reasoning = fields.reasoningTokens;
  return tokens;
}

/**
 * A Grok session's usage.json. Recognized, one JSON object: the form this
 * machine's Grok writes -- `updatedAt` a timestamp and `session.modelUsage`
 * a map of model id to usage fields -- or the flat form with `modelId` and
 * the fields at the top; each usage holds at least one known field as a
 * non-negative integer. Anything else is unrecognized and yields no step.
 * The file carries one time, so a Grok record's time is unknown.
 */
// governs: B-0b44d963
export function readGrok(path) {
  let text = "";
  const sha = eachLine(path, (line) => { text += `${line}\n`; });
  let usage;
  try { usage = JSON.parse(text); } catch { return { steps: [], unrecognized: 1, sha256: sha, cwd: null }; }
  const steps = [];
  let unrecognized = 0;
  const ms = readTimestamp(usage?.updatedAt);
  const session = typeof usage?.sessionId === "string" ? usage.sessionId : undefined;
  const entries = isObject(usage?.session?.modelUsage) ? Object.entries(usage.session.modelUsage)
    : typeof usage?.modelId === "string" ? [[usage.modelId, usage]] : null;
  if (!isObject(usage) || ms === null || !entries) return { steps, unrecognized: 1, sha256: sha, cwd: null };
  for (const [model, values] of entries) {
    const fields = knownFields(values, GROK_FIELDS);
    if (!fields || !model) { unrecognized += 1; continue; }
    // No modelCalls: the turn count is unknown, not one.
    const turns = count(values.modelCalls) ?? null;
    steps.push({ ms, cls: null, worker: { session_id: session }, usage: { key: model, model, effort: null, fields, tokens: grokTokens(fields), tool_uses: undefined, turns } });
  }
  return { steps, unrecognized, sha256: sha, cwd: null, untimed: true };
}

// governs: B-0b44d963
const GEMINI_FIELDS = ["input_tokens", "cache_read_tokens", "output_tokens", "thinking_tokens"];
// governs: B-0b44d963
const GEMINI_REQUIRED = ["input_tokens", "cache_read_tokens", "output_tokens"];

/** agy's token fields as canonical types, one for one as the plan's data contract names them. */
// governs: B-0b44d963
function geminiTokens(fields) {
  const tokens = { input: fields.input_tokens, cache_read: fields.cache_read_tokens, output: fields.output_tokens };
  if ("thinking_tokens" in fields) tokens.reasoning = fields.thinking_tokens;
  return tokens;
}

/** The agy step types that carry only a time: a person's input, and the steps the agent records between responses. */
// governs: B-0b44d963
const GEMINI_ANCHORS = new Set(["USER_INPUT", "CHECKPOINT", "TASK_BOUNDARY", "COMMAND_STATUS"]);

/**
 * The conversation id an agy transcript's own path names --
 * `<conversation_id>/.system_generated/logs/transcript.jsonl` -- or undefined
 * when the path has another shape. The id is kept; the path is not.
 */
// governs: B-0b44d963
function geminiConversation(path) {
  const parts = String(path).split(/[\\/]/);
  const [id, generated, logs, file] = parts.slice(-4);
  if (generated !== ".system_generated" || logs !== "logs" || file !== "transcript.jsonl") return undefined;
  return /^[A-Za-z0-9._-]{1,200}$/.test(id ?? "") ? id : undefined;
}

/**
 * An agy session transcript as steps. Recognized, one JSON object per line
 * with an RFC 3339 `created_at`: a `PLANNER_RESPONSE` whose `model` is a
 * non-empty string, whose `input_tokens`, `cache_read_tokens` and
 * `output_tokens` (and `thinking_tokens`, when present) are non-negative
 * integers, and whose `tool_calls`, when present, is an array -- one turn's
 * usage, and each call it makes opens a tool interval, a wait by its `name`
 * or its `args` command; or a `USER_INPUT`, `CHECKPOINT`, `TASK_BOUNDARY` or
 * `COMMAND_STATUS`, which carries only its time. The next step closes the
 * calls a response made: a person's input ends that interval as
 * `awaiting_person`, a response as `model`, any other step as `blocked` when
 * every call only waited and `tool` otherwise. A step closing no call is
 * `unclassified`, and a person's input `awaiting_person`. Every other line
 * is unrecognized. The transcript names no working directory, so `cwd` is
 * null and only a run that launched agy claims one born during it.
 */
// governs: B-0b44d963, B-0659cca8
export function readGemini(path) {
  const steps = [];
  let unrecognized = 0;
  let pending = [];
  const waits = new Map();
  const worker = { session_id: geminiConversation(path) };
  const sha = eachLine(path, (line) => {
    if (!line.trim()) return;
    let record;
    try { record = JSON.parse(line); } catch { unrecognized += 1; return; }
    if (!isObject(record) || typeof record.created_at !== "string") { unrecognized += 1; return; }
    const ms = readTimestamp(record.created_at);
    if (ms === null) { unrecognized += 1; return; }
    if (record.type === "PLANNER_RESPONSE") {
      const fields = knownFields(record, GEMINI_FIELDS);
      const toolCalls = record.tool_calls ?? [];
      if (!fields || GEMINI_REQUIRED.some((name) => !(name in fields)) || typeof record.model !== "string" || !record.model || !Array.isArray(toolCalls)) {
        unrecognized += 1;
        return;
      }
      const calls = toolCalls.map((call, index) => {
        const id = isObject(call) && typeof call.id === "string" ? call.id : `call-${steps.length}-${index}`;
        const args = isObject(call) ? call.args ?? call.arguments ?? call.input : null;
        const command = commandOf(typeof args === "string" ? (() => { try { return JSON.parse(args); } catch { return null; } })() : args);
        waits.set(id, isObject(call) && typeof call.name === "string" ? isWait(call.name, command) : false);
        return id;
      });
      steps.push({ ms, cls: "model", worker, calls, ...(pending.length ? { results: pending } : {}),
        usage: { key: `turn-${steps.length}`, model: record.model, effort: null, fields, tokens: geminiTokens(fields), tool_uses: calls.length } });
      pending = calls;
      return;
    }
    if (!GEMINI_ANCHORS.has(record.type)) { unrecognized += 1; return; }
    const closing = pending;
    pending = [];
    const cls = record.type === "USER_INPUT" ? "awaiting_person"
      : !closing.length ? "unclassified" : closing.every((id) => waits.get(id)) ? "blocked" : "tool";
    steps.push({ ms, cls, worker, ...(closing.length ? { results: closing } : {}) });
  });
  return { steps, unrecognized, sha256: sha, cwd: null };
}

// governs: none
export const READERS = { claude: readClaude, codex: readCodex, grok: readGrok, gemini: readGemini };

/**
 * The reader for a rung's sessions: the harness it names, never its format
 * or its endpoint. A hosted rung's provider is its harness; a served rung's
 * is the harness it names, or a local rung's format's; a described
 * provider's is the `usage` its description names -- the one the resolved
 * rung carries, else the one in `providers`. Null when that harness has no
 * reader: copilot, `none`, or any form this does not recognise.
 */
// governs: B-351761cb, B-dbffe079
export function usageReader(rung, providers = {}) {
  if (!rung || typeof rung !== "object" || Array.isArray(rung)) return null;
  const known = (name) => (typeof name === "string" && Object.hasOwn(READERS, name) ? name : null);
  if (isServedRung(rung)) return known(servedHarness(rung));
  if (Object.hasOwn(READERS, rung.provider)) return rung.provider;
  const description = rung.description ?? (providers && Object.hasOwn(providers, rung.provider) ? providers[rung.provider] : null);
  if (description?.usage === "acp") return "acp";
  return known(description?.usage);
}

/**
 * How far from an anchor a stretch is still that anchor's goal's: 30 minutes.
 * Over the 97 sessions of this repository from 2026-09-15 to 2026-10-02 that
 * held an anchor, 93.3% of the gaps between consecutive anchors of the same
 * goal, and 96.9% of the gaps from a session's start to its first anchor, were
 * 30 minutes or less; the median same-goal gap was 67 seconds.
 */
// governs: B-ee2499e2
export const ANCHOR_REACH_MS = 30 * 60 * 1000;

/**
 * The goals a stretch from `from` to `to` of a session worked on, read only
 * from the session's anchors -- its tool calls whose window held a goal
 * event, `{ from, to, goals }`. A stretch overlapping anchors is theirs.
 * Otherwise, with the previous anchor (the latest ending by `from`) and the
 * next (the earliest starting at or after `to`): goals both name take the
 * stretch however long it is; failing that, each side's goals take it when
 * the whole stretch lies within ANCHOR_REACH_MS of that anchor (measured to
 * the stretch's far end), split evenly when both sides do. Nothing within reach is an empty list, which the caller records
 * as overhead. No command text is read.
 */
// governs: B-ee2499e2
export function placeBetween(anchors, from, to) {
  const inside = new Set();
  let previous = null;
  let next = null;
  const previousGoals = new Set();
  const nextGoals = new Set();
  for (const anchor of anchors) {
    if (anchor.from < to && anchor.to > from) for (const goal of anchor.goals) inside.add(goal);
    else if (anchor.to <= from) {
      if (previous === null || anchor.to > previous) { previous = anchor.to; previousGoals.clear(); }
      if (anchor.to === previous) for (const goal of anchor.goals) previousGoals.add(goal);
    } else if (next === null || anchor.from <= next) {
      if (next === null || anchor.from < next) { next = anchor.from; nextGoals.clear(); }
      for (const goal of anchor.goals) nextGoals.add(goal);
    }
  }
  if (inside.size) return [...inside].sort();
  if (previous !== null && next !== null) {
    const shared = [...previousGoals].filter((goal) => nextGoals.has(goal));
    if (shared.length) return shared.sort();
  }
  const near = new Set();
  // In reach means the whole stretch is: its far end lies within the bound.
  if (previous !== null && to - previous <= ANCHOR_REACH_MS) for (const goal of previousGoals) near.add(goal);
  if (next !== null && next - from <= ANCHOR_REACH_MS) for (const goal of nextGoals) near.add(goal);
  return [...near].sort();
}

/** The share of `value` the `index`th of `ways` subjects gets: an even split, the remainder to the first ones. */
// governs: B-ee2499e2
function share(value, index, ways) {
  return Math.floor(value / ways) + (index < value % ways ? 1 : 0);
}

/**
 * Splits a read session into usage records: one per (subject, model, effort,
 * split), each summing its messages' token counts by type and its source
 * fields, its span, turns, tool uses and time by class.
 *
 * A stretch is one tool call through to its result. `attribute(from, to)`
 * names the goals whose own event logs hold an event inside that window; a
 * stretch with one is that goal's, and with several is split evenly among
 * them (the record carries `split_ways`); those stretches are the session's
 * anchors. A stretch with no event of its own, a message making no call, and
 * time ending at neither are placed by the anchors around them
 * (`placeBetween`), and are overhead when none is in reach. A call with
 * no result, or a result before its call, cannot be placed on the logs'
 * clock and is `unattributed` under that reason. A message, or a Codex turn,
 * belongs to the stretches of the tool calls it made, split evenly among
 * every place they have -- goals, overhead and unattributed alike. Time
 * ending at a tool result belongs to that call's stretch, and any other time,
 * a message's included, is placed as a stretch of its own. With `fixed` the
 * whole session is that subject.
 */
// governs: B-ee2499e2, B-0659cca8, B-0b44d963, B-a09ff863
export function splitSession(read, { fixed = null, attribute = () => [] }) {
  const knownWorkers = new Map();
  const workerCalls = new Map();
  const identity = (worker) => JSON.stringify([worker?.session_id ?? null, worker?.agent_id ?? null]);
  for (const step of read.steps) {
    if (step.worker?.session_id) knownWorkers.set(identity(step.worker), step.worker);
    for (const id of step.calls || []) if (step.worker?.session_id) {
      const key = identity(step.worker);
      if (!workerCalls.has(key)) workerCalls.set(key, new Set());
      workerCalls.get(key).add(id);
    }
  }
  const soleWorker = knownWorkers.size === 1 ? [...knownWorkers.values()][0] : null;
  const normalizedSteps = read.steps.map((step) => {
    if (step.worker?.session_id) return step;
    const owners = [...workerCalls].filter(([, calls]) => (step.results || []).some((id) => calls.has(id))).map(([key]) => key);
    const worker = owners.length === 1 ? knownWorkers.get(owners[0]) : soleWorker;
    return worker ? { ...step, worker } : step;
  });
  const workers = new Map();
  for (const step of normalizedSteps) {
    const key = identity(step.worker);
    if (!workers.has(key)) workers.set(key, []);
    workers.get(key).push(step);
  }
  return [...workers.values()].flatMap((steps) => splitWorkerSession(steps, { fixed, attribute }));
}

// governs: B-ee2499e2, B-0659cca8, B-0b44d963, B-351761cb
function splitWorkerSession(steps, { fixed, attribute }) {
  const overhead = { kind: "overhead", id: "overhead" };
  const windows = new Map();
  const earlyResults = new Map();
  const messageCalls = new Map();
  const callKey = (id, worker) => JSON.stringify([worker?.session_id ?? null, worker?.agent_id ?? null, id]);
  for (const step of steps) {
    for (const id of step.calls || []) {
      const key = callKey(id, step.worker);
      if (!windows.has(key)) windows.set(key, { from: step.ms, to: earlyResults.get(key) ?? null });
    }
    for (const id of step.results || []) {
      const key = callKey(id, step.worker);
      const window = windows.get(key);
      if (window && window.to === null) window.to = step.ms;
      else if (!window && !earlyResults.has(key)) earlyResults.set(key, step.ms);
    }
    if (step.usage) messageCalls.set(step.usage.key, [...(messageCalls.get(step.usage.key) || []), ...(step.calls || []), ...(step.usage.callIds || [])]);
  }
  // Each placeable call's own goals are read once; the calls with any are the anchors.
  const anchors = [];
  if (!fixed) {
    for (const window of windows.values()) {
      if (window.to === null || window.to < window.from) continue;
      window.goals = attribute(window.from, window.to);
      if (window.goals.length) anchors.push({ from: window.from, to: window.to, goals: window.goals });
    }
  }
  const placed = (from, to) => {
    const goals = placeBetween(anchors, from, to);
    return goals.length ? goals.map((goalId) => ({ kind: "goal", id: goalId })) : [overhead];
  };
  const callSubjects = (id) => {
    const window = windows.get(callKey(id, steps[0]?.worker));
    if (!window || window.to === null) return [{ kind: "unattributed", id: "tool-call-without-result" }];
    if (window.to < window.from) return [{ kind: "unattributed", id: "result-before-call" }];
    if (window.goals.length) return window.goals.map((goalId) => ({ kind: "goal", id: goalId }));
    return placed(window.from, window.to);
  };
  const subjectsOf = (ids, at) => {
    if (fixed) return [fixed];
    const found = new Map();
    for (const id of new Set(ids || [])) for (const subject of callSubjects(id)) found.set(`${subject.kind}:${subject.id}`, subject);
    // Every call's place counts: goals, overhead and unattributed alike share
    // the message evenly, so an unplaced call is never hidden behind a placed one.
    const all = [...found.values()].sort((a, b) => `${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`));
    // A message making no call is placed by the anchors around its own time.
    return all.length ? all : at === undefined ? [overhead] : placed(at, at);
  };
  const messages = new Map();
  const intervals = [];
  let previous = null;
  const modelsByWorker = new Map();
  const workerKey = (worker) => JSON.stringify([worker?.session_id ?? null, worker?.agent_id ?? null]);
  for (const step of steps) {
    if (step.usage) {
      const earlier = messages.get(step.usage.key);
      const toolUses = step.usage.tool_uses === undefined ? undefined : step.usage.tool_uses + (earlier?.tool_uses ?? 0);
      messages.set(step.usage.key, { ...step.usage, tool_uses: toolUses, ms: step.ms, worker: step.worker });
      modelsByWorker.set(workerKey(step.worker), { model: step.usage.model, effort: step.usage.effort });
    }
    if (step.cls && previous !== null && step.ms >= previous) {
      const subjects = step.results?.length ? subjectsOf(step.results) : fixed ? [fixed] : placed(previous, step.ms);
      intervals.push({ cls: step.cls, from: previous, to: step.ms, ms: step.ms - previous, subjects, worker: step.worker,
        model: modelsByWorker.get(workerKey(step.worker)) });
    }
    if (step.cls) previous = step.ms;
  }
  const groups = new Map();
  const firstModelsByWorker = new Map();
  for (const message of messages.values()) if (!firstModelsByWorker.has(workerKey(message.worker)))
    firstModelsByWorker.set(workerKey(message.worker), { model: message.model, effort: message.effort });
  const groupFor = (subject, model, effort, ways, worker = {}) => {
    const key = JSON.stringify([subject.kind, subject.id, model, effort, ways, worker.session_id ?? null, worker.agent_id ?? null]);
    if (!groups.has(key)) {
      groups.set(key, { subject, model, effort, ways, tokens: {}, as_reported: {}, started: Infinity, ended: -Infinity,
        turns: 0, turnsKnown: true, tool_uses: 0, toolsKnown: true, time_ms: {},
        worker: Object.fromEntries(Object.entries(worker).filter(([, value]) => typeof value === "string" && /^[A-Za-z0-9._-]{1,200}$/.test(value))),
        cache_rewrite: null, messages: [], turn_lines: [], turn_lines_known: true });
    }
    return groups.get(key);
  };
  // One line per turn, in time order. The first line starts at the earliest
  // classified step so its duration includes the lead-in; a first step that
  // is the usage message itself measures 0, which is a real duration.
  // A message that is an aggregate (turns absent as a number, or greater
  // than one) drops every line of its group: a partial list would look complete.
  const ordered = [...messages.values()].sort((a, b) => a.ms - b.ms || String(a.key).localeCompare(String(b.key)));
  let cursor = steps.find((step) => step.cls)?.ms ?? null;
  for (const message of ordered) {
    const oneTurn = !Object.hasOwn(message, "turns") || message.turns === 1;
    const started = cursor === null || cursor > message.ms ? message.ms : cursor;
    const ended = Math.max(message.ms, started);
    const subjects = subjectsOf(messageCalls.get(message.key), message.ms);
    subjects.forEach((subject, index) => {
      const group = groupFor(subject, message.model, message.effort, subjects.length, message.worker);
      const tokens = Object.fromEntries(Object.entries(message.tokens).map(([type, value]) => [type, share(value, index, subjects.length)]));
      group.messages.push({ tokens });
      if (!oneTurn) group.turn_lines_known = false;
      else group.turn_lines.push({ tokens, started_ms: started, ended_ms: ended });
      for (const [type, value] of Object.entries(tokens)) group.tokens[type] = (group.tokens[type] || 0) + value;
      if (message.cache_rewrite) {
        group.cache_rewrite ??= {};
        for (const type of ["cache_write_5m", "cache_write_1h"]) if (type in tokens) group.cache_rewrite[type] ??= 0;
        for (const [type, value] of Object.entries(message.cache_rewrite))
          group.cache_rewrite[type] = (group.cache_rewrite[type] || 0) + (type === "unjudged" ? value : share(value, index, subjects.length));
      }
      for (const [field, value] of Object.entries(message.fields)) group.as_reported[field] = (group.as_reported[field] || 0) + share(value, index, subjects.length);
      group.started = Math.min(group.started, message.ms);
      group.ended = Math.max(group.ended, message.ms);
      // A split message's turn and tool uses are counted once, on its first share.
      if ("turns" in message && message.turns === null) group.turnsKnown = false; else if (index === 0) group.turns += message.turns ?? 1;
      if (message.tool_uses === undefined) group.toolsKnown = false; else if (index === 0) group.tool_uses += message.tool_uses;
      for (const [name, value] of Object.entries(message.worker || {})) if (typeof value === "string" && /^[A-Za-z0-9._-]{1,200}$/.test(value)) group.worker[name] = value;
    });
    cursor = ended;
  }
  for (const interval of intervals) {
    interval.subjects.forEach((subject, index) => {
      const ways = interval.subjects.length;
      const same = (group) => group.subject.kind === subject.kind && group.subject.id === subject.id
        && workerKey(group.worker) === workerKey(interval.worker);
      const model = interval.model ?? firstModelsByWorker.get(workerKey(interval.worker));
      const target = [...groups.values()].find((group) => same(group) && group.ways === ways && model && group.model === model.model && group.effort === model.effort)
        ?? [...groups.values()].find((group) => same(group) && group.ways === ways)
        // Time with no tokens of its own place still counts there, on a record of its own.
        ?? (model ? groupFor(subject, model.model, model.effort, ways, interval.worker) : null);
      // A session with no usage at all has no model to record time under, and writes nothing.
      if (!target) return;
      target.time_ms[interval.cls] = (target.time_ms[interval.cls] || 0) + share(interval.ms, index, ways);
      target.started = Math.min(target.started, interval.from);
      target.ended = Math.max(target.ended, interval.to);
    });
  }
  for (const group of groups.values()) {
    const missing = {};
    for (const type of Object.keys(group.tokens)) {
      const lacking = group.messages.filter((message) => !(type in message.tokens)).length;
      if (lacking) missing[type] = lacking;
    }
    group.tokens_missing = missing;
    if (!group.turn_lines_known || !group.turn_lines.length) delete group.turn_lines;
    delete group.turn_lines_known;
    delete group.messages;
  }
  return [...groups.values()];
}
