// Process designer: Rodney Willis
// gdd usage read and gdd usage backfill: the provider readers sum what a
// session recorded, keep no text and no path, count what they do not
// recognize, split a shared session by what it worked on, and classify
// where its time went.

import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ANCHOR_REACH_MS, READERS, codexExecCommands, execWaits, placeBetween, readClaude, readCodex, splitSession, usageReader } from "../lib/usage-readers.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

// verifies: B-351761cb, B-dbffe079
test("a rung's usage reader is the harness it names, not its provider or format", () => {
  for (const provider of ["claude", "codex", "grok"]) assert.equal(usageReader({ provider, model: "m", reasoning: "high" }), provider);
  assert.equal(usageReader({ provider: "copilot", model: "m", reasoning: "high" }), null);
  const served = { provider: "served", model: "m", endpoint: "https://api.example.test/v1" };
  assert.equal(usageReader({ ...served, harness: "codex", format: "openai" }), "codex");
  assert.equal(usageReader({ ...served, harness: "claude", format: "anthropic" }), "claude");
  // A copilot harness speaking openai is still copilot: nothing reads its sessions, so not codex.
  assert.equal(usageReader({ ...served, harness: "copilot", format: "openai" }), null);
  assert.equal(usageReader({ ...served, harness: "copilot", format: "anthropic" }), null);
  // A local rung names no harness; its format's harness reads it, as before.
  assert.equal(usageReader({ provider: "local", model: "m", format: "openai", endpoint: "http://h:1" }), "codex");
  assert.equal(usageReader({ provider: "local", model: "m", format: "anthropic", endpoint: "http://h:1" }), "claude");
  // A described provider is read by the reader its description names.
  const providers = { omp: { usage: "codex" }, hermes: { usage: "claude" }, quiet: { usage: "none" }, odd: { usage: "copilot" } };
  assert.equal(usageReader({ provider: "omp", model: "m", reasoning: "high" }, providers), "codex");
  assert.equal(usageReader({ provider: "hermes", model: "m", reasoning: "high" }, providers), "claude");
  assert.equal(usageReader({ provider: "quiet", model: "m", reasoning: "high" }, providers), null);
  // The description a resolved rung carries is read before the providers map.
  const carried = Object.defineProperty({ provider: "omp", model: "m", reasoning: "high" }, "description", { value: { usage: "grok" } });
  assert.equal(usageReader(carried, providers), "grok");
  // Slice 2: usage: "acp" is covered directly via sidecar ingestion without entering READERS.
  assert.equal(usageReader({ provider: "my-acp", model: "m", reasoning: "high" }, { "my-acp": { usage: "acp" } }), "acp");
  const carriedAcp = Object.defineProperty({ provider: "custom-acp", model: "m", reasoning: "high" }, "description", { value: { usage: "acp" } });
  assert.equal(usageReader(carriedAcp, providers), "acp");
  assert.equal(Object.hasOwn(READERS, "acp"), false);
  // Unrecognised forms read nothing: an unknown reader name, an undescribed name, a non-object.
  assert.equal(usageReader({ provider: "odd", model: "m", reasoning: "high" }, providers), null);
  assert.equal(usageReader({ provider: "nobody", model: "m", reasoning: "high" }, providers), null);
  assert.equal(usageReader({ provider: "constructor", model: "m", reasoning: "high" }, {}), null);
  assert.equal(usageReader({ ...served, harness: "toString", format: "openai" }), null);
  for (const value of [null, undefined, "codex", 7, []]) assert.equal(usageReader(value), null);
});

// verifies: B-351761cb
test("an aggregate usage step stores no per-turn lines, and one model call stores one", () => {
  const aggregate = { steps: [{ ms: 1, worker: { session_id: "s" }, cls: "model", usage: { key: "g", model: "grok-test", effort: null, tokens: { cache_read: 9 }, fields: {}, turns: null } }] };
  const [hidden] = splitSession(aggregate, { fixed: { kind: "goal", id: "GOAL-x" } });
  assert.equal(hidden.turn_lines, undefined);
  assert.equal(hidden.turnsKnown, false);
  const one = { steps: [{ ms: 5, worker: { session_id: "s" }, cls: null, usage: { key: "g", model: "grok-test", effort: null, tokens: { cache_read: 9 }, fields: {}, turns: 1 } }] };
  const [shown] = splitSession(one, { fixed: { kind: "goal", id: "GOAL-x" } });
  assert.equal(shown.turn_lines.length, 1);
  assert.deepEqual(shown.turn_lines[0].tokens, { cache_read: 9 });
  assert.equal(shown.turn_lines[0].ended_ms - shown.turn_lines[0].started_ms, 0);
  const unrecognized = { steps: [{ ms: 1, worker: { session_id: "s" }, cls: "model", usage: { key: "odd", model: "grok-test", effort: null, tokens: { cache_read: 4 }, fields: {}, turns: 3 } }, { ms: 2, cls: "unclassified" }] };
  const [mixed] = splitSession(unrecognized, { fixed: { kind: "goal", id: "GOAL-x" } });
  assert.equal(mixed.turn_lines, undefined, "a turn count other than 1 is not split into invented lines");
});

// verifies: B-ee2499e2
test("time shared between two anchors retains split_ways beside unsplit messages", () => {
  const worker = { session_id: "split-worker" };
  const message = (key, ms) => ({ ms, worker, cls: "model", usage: { key, model: "sonnet", effort: null,
    tokens: { input: 10 }, fields: {}, turns: 1, tool_uses: 0 } });
  const read = { steps: [
    { ms: 1000, worker, cls: "model", calls: ["a"] }, message("a-message", 2000),
    { ms: 3000, worker, cls: "tool", results: ["a"] },
    { ms: 101000, worker, cls: "model", calls: ["b"] }, message("b-message", 102000),
    { ms: 103000, worker, cls: "tool", results: ["b"] },
  ] };
  const groups = splitSession(read, { attribute: (start) => [start < 50000 ? "A" : "B"] });
  for (const id of ["A", "B"]) {
    assert.equal(groups.find((group) => group.subject.id === id && group.ways === 1)?.tokens.input, 10);
    assert.equal(groups.find((group) => group.subject.id === id && group.ways === 2)?.time_ms.model, 49000);
  }
});
const NOW = "2026-09-29T12:00:00Z";
const FIXTURE_NONE = ["--input-form", "none|usage reader fixtures create goals only to attribute usage to them"];
const PROMPT = "PROMPT-TEXT-MARKER the person asked for the probe to print the time";
const ANSWER = "ANSWER-TEXT-MARKER here is the probe";

function gdd(root, args, { now = NOW } = {}) {
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "agent", "--now", now, ...args],
    { encoding: "utf8", env: { ...process.env, GDD_GATES_RUNNING: "1" } });
  const out = result.stdout || result.stderr;
  try { return JSON.parse(out); } catch { return { ok: false, raw: out, stderr: result.stderr }; }
}

function git(root, ...args) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

/** A repository with goals `probe` and `probe-two`, each rooted in a defect. */
function fixture() {
  const root = realpathSync(fixtureDir("gdd-readers-"));
  git(root, "init", "-q");
  git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base");
  assert.equal(gdd(root, ["init"]).ok, true);
  const goals = [];
  for (const slug of ["probe", "probe-two"]) {
    const captured = gdd(root, ["behavior", "capture", "--statement", `The ${slug} prints nothing.`, "--applies-to", `src/${slug}.mjs`, "--defect", "it should print the time"]);
    const started = gdd(root, ["goal", "start", "--title", `Run ${slug}`, "--outcome", "the probe prints the time", "--success", "the time is printed",
      "--slug", slug, ...FIXTURE_NONE, "--from-defect", captured.behavior_id]);
    assert.equal(started.ok, true, JSON.stringify(started));
    goals.push(started.goal_id);
  }
  return { root, goalA: goals[0], goalB: goals[1] };
}

/** Appends one event to a goal's own log at `seconds` after 08:00, in the controller's whole-second form. */
function logEvent(root, goalId, seconds, type = "work.started") {
  const path = join(root, ".gdd/goals", goalId, "events.jsonl");
  const lines = readFileSync(path, "utf8").trim().split("\n");
  const id = `EVT-${String(lines.length + 1).padStart(6, "0")}`;
  const timestamp = at(seconds).replace(/\.000Z$/, "Z");
  writeFileSync(path, `${lines.join("\n")}\n${JSON.stringify({ schema_version: "1.0", id, goal_id: goalId, type, timestamp, actor: "controller", operation_id: `op-fixture-${id}`, payload: {} })}\n`);
}

const at = (seconds) => new Date(Date.parse("2026-09-29T08:00:00Z") + seconds * 1000).toISOString();
const jsonl = (records) => `${records.map((record) => (typeof record === "string" ? record : JSON.stringify(record))).join("\n")}\n`;

/** One Claude Code assistant record of message `id`, with `blocks` and `usage`. */
function assistant(seconds, id, usage, blocks = [{ type: "text", text: ANSWER }], cwd = "/nowhere") {
  return { type: "assistant", timestamp: at(seconds), sessionId: "sess-1", cwd, effort: "high",
    message: { id, model: "claude-opus-5-5", role: "assistant", content: blocks, usage } };
}
const toolUse = (id, command, name = "Bash") => ({ type: "tool_use", id, name, input: { command } });
const toolResult = (seconds, id) => ({ type: "user", timestamp: at(seconds), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: ANSWER }] } });
/** Input tokens summed per subject id across every record, split shares included. */
const inputBySubject = (root) => ledger(root).reduce((sums, { record }) => ({ ...sums, [record.subject.id]: (sums[record.subject.id] || 0) + (record.tokens.input || 0) }), {});
const turn = (seconds, kind) => ({ type: "user", timestamp: at(seconds), origin: { kind }, message: { role: "user", content: PROMPT } });

/** A Claude Code transcript whose intervals and usage are known exactly. */
function claudeTranscript(cwd = "/nowhere") {
  return [
    turn(0, "human"),
    assistant(2, "m1", { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 20, output_tokens: 5,
      cache_creation: { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 0 }, output_tokens_details: { thinking_tokens: 2 } },
    [{ type: "thinking", thinking: ANSWER }], cwd),
    // Claude Code repeats a message's usage on each of its records; the last is final.
    assistant(3, "m1", { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 20, output_tokens: 50,
      cache_creation: { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 0 }, output_tokens_details: { thinking_tokens: 10 } },
    [toolUse("t1", "sleep 30")], cwd),
    toolResult(33, "t1"),
    assistant(35, "m2", { input_tokens: 5, output_tokens: 7 }, [toolUse("t2", `ls ${cwd}`)], cwd),
    toolResult(40, "t2"),
    turn(100, "task-notification"),
    assistant(104, "m3", { input_tokens: 1, output_tokens: 2 }, undefined, cwd),
    turn(200, "human"),
    { type: "system", timestamp: at(210), content: PROMPT },
    assistant(212, "m4", { input_tokens: 1, output_tokens: 3 }, undefined, cwd),
  ];
}

function ledger(root) {
  const dir = join(root, ".gdd/usage");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true }).map((name) => String(name).replaceAll("\\", "/")).filter((name) => name.endsWith(".json") && statSync(join(dir, name)).isFile())
    .map((name) => ({ name, text: readFileSync(join(dir, name), "utf8"), record: JSON.parse(readFileSync(join(dir, name), "utf8")) }));
}

// verifies: B-0b44d963
test("usage read --provider claude writes one record per (model, effort, subject) whose counts by type are the sums over messages, the last record of each message counting once, with as_reported holding the source's fields", () => {
  const { root, goalA } = fixture();
  const path = join(root, "transcript.jsonl");
  writeFileSync(path, jsonl(claudeTranscript()));
  const result = gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA, "--role", "coder", "--subject", "WORK-0001"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.written.length, 1);
  assert.equal(result.unrecognized, 0);
  const [{ record }] = ledger(root);
  assert.deepEqual(record.subject, { kind: "goal", id: goalA });
  assert.equal(record.source, "read");
  assert.equal(record.model, "claude-opus-5-5");
  assert.equal(record.reasoning, "high");
  assert.deepEqual(record.tokens, { input: 17, cache_read: 100, cache_write_5m: 20, cache_write_1h: 0, output: 52, reasoning: 10 });
  assert.deepEqual(record.cache_rewrite, { cache_write_5m: 0, cache_write_1h: 0 });
  assert.equal(record.as_reported.input_tokens, 17);
  assert.equal(record.as_reported.output_tokens, 62);
  assert.equal(record.as_reported["output_tokens_details.thinking_tokens"], 10);
  assert.equal(record.as_reported.cache_creation_input_tokens, 20);
  assert.equal(record.turns, 4);
  assert.equal(record.turn_lines.length, 4);
  const summed = {};
  for (const line of record.turn_lines) {
    assert.equal(typeof line.n, "number");
    assert.ok(line.duration_ms >= 0);
    for (const [type, count] of Object.entries(line.tokens)) summed[type] = (summed[type] || 0) + count;
  }
  assert.deepEqual(summed, record.tokens);
  assert.equal(record.tool_uses, 2);
  assert.equal(record.started_at, at(0), "the span covers the measured time before the first usage");
  assert.equal(record.ended_at, at(212));
  assert.match(record.transcript_sha256, /^[0-9a-f]{64}$/);
  const again = gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA, "--role", "coder", "--subject", "WORK-0001"]);
  assert.equal(again.written.length, 0, "a second read of the same file writes nothing new");
  assert.equal(again.already_present.length, 1);
  assert.equal(ledger(root).length, 1);
});

// verifies: B-0b44d963
test("Claude cache rewrites use each worker's request gap and the final usage of each message", () => {
  const { root, goalA } = fixture();
  const path = join(root, "rewrite.jsonl");
  const usage = (five, hour = 0) => ({ input_tokens: 1, output_tokens: 1,
    cache_creation: { ephemeral_5m_input_tokens: five, ephemeral_1h_input_tokens: hour } });
  const peer = (record) => ({ ...record, sessionId: "sess-2", agentId: "peer" });
  writeFileSync(path, jsonl([
    turn(0, "human"), assistant(1, "first", usage(10)),
    peer(assistant(2, "peer-first", usage(20))),
    { ...turn(361, "human"), sessionId: "sess-1" },
    assistant(362, "second", usage(1)), assistant(363, "second", usage(30)),
    peer(assistant(364, "peer-second", usage(40))),
    { ...turn(482, "human"), sessionId: "sess-1" }, assistant(483, "third", usage(50)),
    { ...turn(4083, "human"), sessionId: "sess-1" }, assistant(4084, "fourth", usage(60, 70)),
    { ...turn(4383, "human"), sessionId: "sess-1" }, assistant(4384, "boundary", usage(80, 90)),
    { ...turn(4743, "human"), sessionId: "sess-1" }, assistant(4744, "generic", { cache_creation_input_tokens: 9 }),
  ]));
  const result = gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA]);
  assert.equal(result.ok, true, JSON.stringify(result));
  const records = ledger(root).map(({ record }) => record);
  assert.deepEqual(records.find((record) => record.worker.session_id === "sess-1").cache_rewrite,
    { cache_write_5m: 60, cache_write_1h: 70, unjudged: 1 });
  assert.equal(records.length, 2, "workers with the same subject, model and effort have separate records");
});

// verifies: B-0b44d963
test("Claude request gaps use the preceding timed worker record, strict cache expiry boundaries, and separate workers", () => {
  const { root } = fixture();
  const path = join(root, "gaps.jsonl");
  const usage = (five, hour = 0) => ({ input_tokens: 1, output_tokens: 1,
    cache_creation: { ephemeral_5m_input_tokens: five, ephemeral_1h_input_tokens: hour } });
  const timed = (seconds, sessionId) => ({ ...turn(seconds, "human"), sessionId });
  const peer = (record) => ({ ...record, sessionId: "peer", agentId: "a" });
  writeFileSync(path, jsonl([
    assistant(0, "without-request", usage(9)),
    timed(10, "sess-1"), assistant(11, "first-request", usage(10)),
    peer(timed(20, "peer")), peer(assistant(21, "peer-first", usage(5))),
    timed(310, "sess-1"), assistant(311, "exact-five", usage(20)),
    timed(670, "sess-1"), assistant(671, "six-minutes", usage(30)),
    timed(790, "sess-1"), assistant(791, "two-minutes", usage(40)),
    timed(4330, "sess-1"), assistant(4331, "fifty-nine", usage(50, 51)),
    timed(7990, "sess-1"), assistant(7991, "sixty-one", usage(60, 61)),
    peer(timed(8000, "peer")), peer(assistant(8001, "peer-second", usage(70))),
    timed(8050, "sess-1"), assistant(8500, "slow-response", usage(80)),
  ]));
  const steps = readClaude(path).steps;
  const messages = steps.filter((step) => step.usage).map((step) => step.usage.cache_rewrite);
  assert.deepEqual(messages, [
    {}, {}, {}, {},
    { cache_write_5m: 30 }, {},
    { cache_write_5m: 50 }, { cache_write_5m: 60, cache_write_1h: 61 },
    { cache_write_5m: 70, cache_write_1h: 0 }, {},
  ]);
});

// verifies: B-0b44d963
test("a lifetime-less Claude write marks every attributed subject unjudged and optional rewrite fields follow token types", () => {
  const { root, goalA, goalB } = fixture();
  const path = join(root, "unjudged.jsonl");
  writeFileSync(path, jsonl([{ ...turn(0, "human"), sessionId: "sess-1" },
    assistant(1, "generic", { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 9 }, [toolUse("split", "echo ok")]),
    toolResult(2, "split")]));
  const groups = splitSession(readClaude(path), { attribute: () => [goalA, goalB] });
  assert.equal(groups.length, 2);
  for (const group of groups) {
    assert.deepEqual(group.cache_rewrite, { unjudged: 1 });
    assert.ok([4, 5].includes(group.tokens.cache_write));
  }
  assert.equal(groups.reduce((sum, group) => sum + group.tokens.cache_write, 0), 9);
});

// verifies: B-0b44d963
test("usage read --provider codex sums last_token_usage per turn and stores input less cached and output less reasoning; --provider grok stores as_reported and the types the spike settled", () => {
  const { root, goalA } = fixture();
  const codex = join(root, "rollout.jsonl");
  const usage = (input, cached, output, reasoning) => ({ input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: reasoning, total_tokens: input + output });
  writeFileSync(codex, jsonl([
    { timestamp: at(0), type: "session_meta", payload: { id: "codex-session", cwd: "/nowhere", base_instructions: PROMPT } },
    { timestamp: at(1), type: "turn_context", payload: { model: "gpt-6-astra", effort: "high" } },
    { timestamp: at(1), type: "event_msg", payload: { type: "token_count", info: null } },
    { timestamp: at(5), type: "event_msg", payload: { type: "token_count", info: { last_token_usage: usage(100, 60, 30, 10), total_token_usage: usage(100, 60, 30, 10) } } },
    { timestamp: at(6), type: "response_item", payload: { type: "function_call", name: "exec_command", call_id: "c1", arguments: JSON.stringify({ cmd: "./gdd status" }) } },
    { timestamp: at(9), type: "response_item", payload: { type: "function_call_output", call_id: "c1", output: ANSWER } },
    { timestamp: at(10), type: "response_item", payload: { type: "function_call", name: "exec_command", call_id: "c2", arguments: JSON.stringify({ cmd: "sleep 30" }) } },
    { timestamp: at(40), type: "response_item", payload: { type: "function_call_output", call_id: "c2", output: ANSWER } },
    { timestamp: at(70), type: "event_msg", payload: { type: "user_message", message: PROMPT } },
    { timestamp: at(72), type: "event_msg", payload: { type: "token_count", info: { last_token_usage: usage(200, 150, 20, 5), total_token_usage: usage(300, 210, 50, 15) } } },
  ]));
  const read = gdd(root, ["usage", "read", "--provider", "codex", "--transcript", codex, "--goal", goalA, "--role", "certifier", "--round", "2"]);
  assert.equal(read.ok, true, JSON.stringify(read));
  const codexRecord = ledger(root).find((item) => item.record.provider === "codex").record;
  assert.deepEqual(codexRecord.tokens, { input: 90, cache_read: 210, cache_write: 0, output: 35, reasoning: 15 });
  assert.equal(codexRecord.as_reported.input_tokens, 300);
  assert.equal(codexRecord.round, 2);
  assert.equal(codexRecord.worker.session_id, "codex-session");
  assert.equal(codexRecord.time_ms.tool, 3000);
  assert.equal(codexRecord.time_ms.blocked, 30000, "a sleep run through exec_command is a wait");
  assert.equal(codexRecord.time_ms.awaiting_person, 30000, "the gap before a person's message");
  assert.equal(codexRecord.tool_uses, 2, "each tool call counts toward its turn");

  const grokDir = join(root, "grok-session");
  mkdirSync(grokDir);
  const fields = { inputTokens: 1000, outputTokens: 40, cachedReadTokens: 600, cacheCreationTokens: 0, reasoningTokens: 25, totalTokens: 1040, modelCalls: 3 };
  writeFileSync(join(grokDir, "usage.json"), JSON.stringify({ sessionId: "grok-session", updatedAt: at(50),
    session: { primaryModelId: "grok-4.6-build", ...fields, modelUsage: { "grok-4.6-build": fields } }, turns: [{ prompt: PROMPT }] }));
  const grok = gdd(root, ["usage", "read", "--provider", "grok", "--transcript", join(grokDir, "usage.json"), "--goal", goalA]);
  assert.equal(grok.ok, true, JSON.stringify(grok));
  const grokRecord = ledger(root).find((item) => item.record.provider === "grok").record;
  assert.deepEqual(grokRecord.tokens, { cache_read: 600, cache_write: 0, reasoning: 25 }, "input and output stay unknown until the provider's billing settles them");
  assert.equal(grokRecord.as_reported.inputTokens, 1000);
  assert.equal(grokRecord.as_reported.outputTokens, 40);
  assert.equal(grokRecord.turns, 3);
  assert.deepEqual(grokRecord.time_ms, {});
});

/** One agy transcript step of `type` at `seconds`, with its other fields. */
const agyStep = (seconds, type, fields = {}) => ({ type, created_at: at(seconds).replace(/\.000Z$/, "Z"), ...fields });
const planner = (seconds, tokens, toolCalls) => agyStep(seconds, "PLANNER_RESPONSE", {
  model: "gemini-4-neon-high", response: ANSWER, ...tokens, ...(toolCalls ? { tool_calls: toolCalls } : {}) });

// verifies: B-0b44d963, B-0659cca8
test("usage read --provider gemini sums an agy transcript's PLANNER_RESPONSE tokens, classifies its time, keeps no text, and counts every other form unrecognized", () => {
  assert.equal(usageReader({ provider: "gemini", model: "m", reasoning: "high" }), "gemini");
  const { root, goalA } = fixture();
  const dir = join(root, "brain", "conv-123", ".system_generated", "logs");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "transcript.jsonl");
  writeFileSync(path, jsonl([
    agyStep(0, "USER_INPUT", { content: PROMPT }),
    planner(4, { input_tokens: 100, cache_read_tokens: 40, output_tokens: 20, thinking_tokens: 5 },
      [{ id: "t1", name: "run_command", args: { command: "sleep 30" } }]),
    agyStep(34, "COMMAND_STATUS", { output: ANSWER }),
    planner(36, { input_tokens: 50, cache_read_tokens: 0, output_tokens: 10 }, [{ name: "view_file", args: { path: "/nowhere/secret" } }]),
    agyStep(40, "CHECKPOINT"),
    agyStep(41, "TASK_BOUNDARY"),
    agyStep(100, "USER_INPUT", { content: PROMPT }),
    planner(103, { input_tokens: 7, cache_read_tokens: 1, output_tokens: 2 }),
    // Rule 17: each of these is another form, counted and ignored.
    "this is not json",
    [1, 2],
    agyStep(104, "MYSTERY_STEP"),
    { ...planner(105, { input_tokens: 9, cache_read_tokens: 0, output_tokens: 9 }), created_at: "yesterday" },
    planner(106, { input_tokens: -1, cache_read_tokens: 0, output_tokens: 9 }),
    planner(107, { input_tokens: 9, output_tokens: 9 }),
    { ...planner(108, { input_tokens: 9, cache_read_tokens: 0, output_tokens: 9 }), model: 7 },
    planner(109, { input_tokens: 9, cache_read_tokens: 0, output_tokens: 9 }, "run_command"),
    { type: "CHECKPOINT" },
  ]));
  const result = gdd(root, ["usage", "read", "--provider", "gemini", "--transcript", path, "--goal", goalA, "--role", "coder"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.provider, "gemini");
  assert.equal(result.unrecognized, 9);
  const records = ledger(root);
  assert.equal(records.length, 1);
  const [{ record, text }] = records;
  assert.equal(record.provider, "gemini");
  assert.equal(record.model, "gemini-4-neon-high");
  assert.equal(record.reasoning, null);
  assert.deepEqual(record.tokens, { input: 157, cache_read: 41, output: 32, reasoning: 5 });
  assert.deepEqual(record.tokens_missing, { reasoning: 2 });
  assert.deepEqual(record.as_reported, { input_tokens: 157, cache_read_tokens: 41, output_tokens: 32, thinking_tokens: 5 });
  assert.equal(record.turns, 3);
  assert.equal(record.tool_uses, 2);
  assert.equal(record.worker.session_id, "conv-123");
  assert.equal(record.started_at, at(0));
  assert.equal(record.ended_at, at(103));
  assert.deepEqual(record.time_ms, { model: 9000, blocked: 30000, tool: 4000, unclassified: 1000, awaiting_person: 59000 });
  for (const forbidden of ["PROMPT-TEXT-MARKER", "ANSWER-TEXT-MARKER", "sleep 30", "/nowhere/secret", path, root]) {
    assert.equal(text.includes(forbidden), false, `the ledger holds ${forbidden}`);
  }

  const none = join(root, "none.jsonl");
  writeFileSync(none, jsonl(["not json", agyStep(1, "USER_INPUT"), planner(2, { input_tokens: 1 })]));
  const empty = gdd(root, ["usage", "read", "--provider", "gemini", "--transcript", none, "--goal", goalA]);
  assert.equal(empty.ok, true, JSON.stringify(empty));
  assert.equal(empty.written.length, 0);
  assert.equal(empty.unrecognized, 2);
  assert.match(empty.message, /no usage record in a form this reader recognizes; nothing was written/);
});

// verifies: B-0b44d963
test("no record a reader writes holds prompt or response text, any file path, or the transcript's path", () => {
  const { root, goalA } = fixture();
  const path = join(root, "secret-dir-marker", "transcript.jsonl");
  mkdirSync(join(root, "secret-dir-marker"));
  writeFileSync(path, jsonl(claudeTranscript(root)));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA]).ok, true);
  const records = ledger(root);
  assert.equal(records.length, 1);
  for (const { text } of records) {
    for (const forbidden of ["PROMPT-TEXT-MARKER", "ANSWER-TEXT-MARKER", "secret-dir-marker", path, root, "/nowhere", "sleep 30"]) {
      assert.equal(text.includes(forbidden), false, `the ledger holds ${forbidden}`);
    }
  }
});

// verifies: B-0b44d963
test("rule 17: a line that is not JSON, a usage object with only unknown fields, and a timestamp that does not parse are counted unrecognized and add nothing; a file with no recognized usage writes nothing and says so", () => {
  const { root, goalA } = fixture();
  const path = join(root, "transcript.jsonl");
  writeFileSync(path, jsonl([
    "this is not json",
    assistant(1, "u1", { surprise_tokens: 400 }),
    { ...assistant(2, "u2", { input_tokens: 9, output_tokens: 9 }), timestamp: "yesterday at noon" },
    assistant(3, "u3", { input_tokens: -4, output_tokens: 1 }),
    [1, 2, 3],
    assistant(4, "ok", { input_tokens: 2, output_tokens: 3 }),
  ]));
  const result = gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.unrecognized, 5);
  assert.deepEqual(ledger(root)[0].record.tokens, { input: 2, output: 3 });

  const none = join(root, "none.jsonl");
  writeFileSync(none, jsonl(["not json", assistant(1, "x", { surprise_tokens: 1 })]));
  const empty = gdd(root, ["usage", "read", "--provider", "claude", "--transcript", none, "--goal", goalA]);
  assert.equal(empty.ok, true, JSON.stringify(empty));
  assert.equal(empty.written.length, 0);
  assert.equal(empty.unrecognized, 2);
  assert.match(empty.message, /no usage record in a form this reader recognizes; nothing was written/);

  const codex = join(root, "rollout.jsonl");
  writeFileSync(codex, jsonl(["{bad", { timestamp: at(1), type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 5 } } } },
    { timestamp: "not a time", type: "turn_context", payload: { model: "m" } }, { timestamp: at(2), type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { other: 1 } } } }]));
  const codexResult = gdd(root, ["usage", "read", "--provider", "codex", "--transcript", codex, "--goal", goalA]);
  assert.equal(codexResult.unrecognized, 4, "a usage before any model, and unknown fields, are not counted");
  assert.equal(codexResult.written.length, 0);

  const grok = join(root, "usage.json");
  for (const body of ["{not json", JSON.stringify({ updatedAt: at(1), session: { modelUsage: { m: { mystery: 4 } } } }), JSON.stringify({ updatedAt: "soon", modelId: "m", inputTokens: 4 })]) {
    writeFileSync(grok, body);
    const grokResult = gdd(root, ["usage", "read", "--provider", "grok", "--transcript", grok, "--goal", goalA]);
    assert.equal(grokResult.unrecognized, 1, body);
    assert.equal(grokResult.written.length, 0);
  }
  assert.equal(ledger(root).length, 1);
});

// verifies: B-0659cca8
test("a sleep tool call, an ordinary tool call, a gap before a background notification, a gap before a person's message and an interval matching none are blocked, tool, blocked, awaiting_person and unclassified", () => {
  const { root, goalA } = fixture();
  const path = join(root, "timed.jsonl");
  writeFileSync(path, jsonl(claudeTranscript()));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA]).ok, true);
  const [{ record }] = ledger(root);
  assert.deepEqual(record.time_ms, { model: 11000, blocked: 90000, tool: 5000, awaiting_person: 96000, unclassified: 10000 });
  const peer = join(root, "peer.jsonl");
  const otherSession = (records) => records.map((item) => ({ ...item, sessionId: "sess-2" }));
  writeFileSync(peer, jsonl(otherSession([assistant(0, "p0", { input_tokens: 1 }), turn(30, "peer"), assistant(31, "p1", { input_tokens: 1 }),
    assistant(32, "p2", { input_tokens: 1 }, [toolUse("w", "true", "TaskOutput")]), toolResult(50, "w"),
    assistant(51, "p3", { input_tokens: 1 }, [toolUse("l", "until test -f done; do sleep 2; done")]), toolResult(61, "l")])));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", peer, "--goal", goalA]).ok, true);
  const peerRecord = ledger(root).map((item) => item.record).find((item) => item.tokens.input === 4);
  assert.deepEqual(peerRecord.time_ms, { awaiting_coordinator: 30000, model: 3000, blocked: 28000 });
  const sheet = gdd(root, ["cost", "--goal", goalA]);
  assert.equal(sheet.active_work.total_ms, 11000 + 5000 + 3000);
  assert.equal(sheet.blocked.total_ms, 90000 + 28000);
  assert.equal(sheet.active_work.workers.length, 2, "two sessions are two workers");
});

// verifies: B-0659cca8
test("idle is elapsed to the last satisfied less the union of worker spans and waits, and unknown while the goal has not been satisfied", () => {
  const root = realpathSync(fixtureDir("gdd-readers-idle-"));
  git(root, "init", "-q");
  git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base");
  assert.equal(gdd(root, ["init"]).ok, true);
  const captured = gdd(root, ["behavior", "capture", "--statement", "The probe prints nothing.", "--applies-to", "src/probe.mjs", "--defect", "it should print the time"], { now: at(-60) });
  const started = gdd(root, ["goal", "start", "--title", "Run probe", "--outcome", "the probe prints the time", "--success", "the time is printed",
    "--slug", "probe", ...FIXTURE_NONE, "--from-defect", captured.behavior_id], { now: at(-60) });
  assert.equal(started.ok, true, JSON.stringify(started));
  const path = join(root, "timed.jsonl");
  writeFileSync(path, jsonl(claudeTranscript()));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", started.goal_id]).ok, true);
  const before = gdd(root, ["cost", "--goal", started.goal_id]);
  assert.equal(before.idle, null);
  assert.ok(before.unknown.some((entry) => entry.measure === "idle" && /elapsed_to_last_satisfied/.test(entry.reason)));
  const events = join(root, ".gdd/goals", started.goal_id, "events.jsonl");
  writeFileSync(events, `${readFileSync(events, "utf8")}${JSON.stringify({ schema_version: "1.0", id: "EVT-000099", goal_id: started.goal_id, type: "goal.satisfied",
    timestamp: at(400), actor: "controller", operation_id: "op-fixture-sat", payload: {} })}\n`);
  const after = gdd(root, ["cost", "--goal", started.goal_id]);
  // Elapsed -60s to 400s is 460s; the session is measured from 0s to 212s.
  assert.deepEqual(after.idle, { ms: 460000 - 212000 });
  assert.equal(after.unknown.some((entry) => entry.measure === "idle"), false);
});

// verifies: B-0b44d963
test("a session read again after it grew counts once: the later record supersedes the earlier on the cost sheet, for Claude Code and for a Grok snapshot", () => {
  const { root, goalA } = fixture();
  const path = join(root, "growing.jsonl");
  const head = [turn(0, "human"), assistant(1, "g1", { input_tokens: 10, output_tokens: 2 }, [{ type: "thinking", thinking: ANSWER }])];
  writeFileSync(path, jsonl(head));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA]).ok, true);
  writeFileSync(path, jsonl([...head, assistant(2, "g1", { input_tokens: 10, output_tokens: 5 }), assistant(4, "g2", { input_tokens: 0, output_tokens: 1 })]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA]).ok, true);
  assert.equal(ledger(root).length, 1, "the later read replaced the earlier in the ledger");
  assert.deepEqual(gdd(root, ["cost", "--goal", goalA]).worker_tokens.totals.read, { input: 10, output: 6 });

  const grokDir = join(root, "grok");
  mkdirSync(grokDir);
  const snapshot = (seconds, cached) => JSON.stringify({ sessionId: "grok-1", updatedAt: at(seconds),
    session: { modelUsage: { "grok-x": { cachedReadTokens: cached, reasoningTokens: 1 } } } });
  writeFileSync(join(grokDir, "usage.json"), snapshot(10, 10));
  assert.equal(gdd(root, ["usage", "read", "--provider", "grok", "--transcript", join(grokDir, "usage.json"), "--goal", goalA]).ok, true);
  writeFileSync(join(grokDir, "usage.json"), snapshot(20, 20));
  assert.equal(gdd(root, ["usage", "read", "--provider", "grok", "--transcript", join(grokDir, "usage.json"), "--goal", goalA]).ok, true);
  const sheet = gdd(root, ["cost", "--goal", goalA]);
  assert.equal(sheet.worker_tokens.totals.read.cache_read, 20);
  const grokRecord = ledger(root).map((item) => item.record).find((item) => item.provider === "grok");
  assert.equal("turns" in grokRecord, false, "a snapshot without modelCalls has no turn count");
});

// verifies: B-0b44d963
test("a type some messages of a session give and others lack is kept partial on the record and the sheet, never summed as complete", () => {
  const { root, goalA } = fixture();
  const path = join(root, "partial.jsonl");
  writeFileSync(path, jsonl([assistant(1, "x1", { input_tokens: 5, cache_read_input_tokens: 7 }), assistant(2, "x2", { input_tokens: 3 })]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA]).ok, true);
  const [{ record }] = ledger(root);
  assert.deepEqual(record.tokens, { input: 8, cache_read: 7 });
  assert.deepEqual(record.tokens_missing, { cache_read: 1 });
  const sheet = gdd(root, ["cost", "--goal", goalA]);
  assert.deepEqual(sheet.worker_tokens.missing.read, { cache_read: 1 });
  const all = gdd(root, ["cost", "--all"]);
  assert.equal(all.totals.tokens.by_type.cache_read.partial, 1);
});

// verifies: B-0b44d963
test("a record of a type the reader does not know, or a timed type without a timestamp, is unrecognized and ends no interval; known untimed types are skipped", () => {
  const { root, goalA } = fixture();
  const path = join(root, "types.jsonl");
  writeFileSync(path, jsonl([
    assistant(0, "t0", { input_tokens: 1 }),
    { type: "mystery-record", timestamp: at(5) },
    { ...assistant(6, "t1", { input_tokens: 1 }), timestamp: undefined },
    { type: "custom-title", customTitle: PROMPT },
    assistant(10, "t2", { input_tokens: 1 }),
  ]));
  const result = gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA]);
  assert.equal(result.unrecognized, 2);
  const [{ record }] = ledger(root);
  assert.deepEqual(record.time_ms, { model: 10000 });
  const codex = join(root, "rollout.jsonl");
  writeFileSync(codex, jsonl([{ timestamp: at(0), type: "brand_new_kind", payload: {} }]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "codex", "--transcript", codex, "--goal", goalA]).unrecognized, 1);
});

// verifies: B-0659cca8
test("Codex waits are blocked by tool name and by a sleep command inside the JavaScript exec tool; a command that sleeps and then works is work", () => {
  const { root, goalA } = fixture();
  const codex = join(root, "rollout-waits.jsonl");
  const call = (seconds, id, name, extra) => ({ timestamp: at(seconds), type: "response_item", payload: { type: extra.input !== undefined ? "custom_tool_call" : "function_call", name, call_id: id, ...extra } });
  const output = (seconds, id, custom = true) => ({ timestamp: at(seconds), type: "response_item", payload: { type: custom ? "custom_tool_call_output" : "function_call_output", call_id: id, output: ANSWER } });
  writeFileSync(codex, jsonl([
    { timestamp: at(0), type: "session_meta", payload: { id: "codex-waits", cwd: "/nowhere" } },
    { timestamp: at(0), type: "turn_context", payload: { model: "gpt-x", effort: "high" } },
    call(1, "s1", "sleep", { arguments: JSON.stringify({ duration_ms: 10000 }) }), output(11, "s1", false),
    call(12, "s2", "wait_agent", { arguments: JSON.stringify({ timeout_ms: 5000 }) }), output(17, "s2", false),
    call(18, "s3", "exec", { input: 'await tools.exec_command({cmd:"sleep 20"});' }), output(38, "s3"),
    call(39, "s4", "exec", { input: "await tools.wait({cell_id: 2, yield_time_ms: 3000});" }), output(42, "s4"),
    call(43, "s5", "exec", { input: 'const r = await tools.exec_command({"cmd":"sleep 5 && ./gdd next"});' }), output(50, "s5"),
    { timestamp: at(51), type: "realtime_item", payload: { type: "anything" } },
    { timestamp: at(52), type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 10, output_tokens: 2 } } } },
  ]));
  const result = gdd(root, ["usage", "read", "--provider", "codex", "--transcript", codex, "--goal", goalA]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.unrecognized, 0, "realtime_item is a known Codex record type");
  const [{ record }] = ledger(root);
  assert.equal(record.time_ms.blocked, 10000 + 5000 + 20000 + 3000);
  assert.equal(record.time_ms.tool, 7000, "sleep then ./gdd is work");
  assert.equal(record.tool_uses, 5);
});

// verifies: B-0659cca8
test("the gap before a coordinator's turn is awaiting_coordinator", () => {
  const { root, goalA } = fixture();
  const path = join(root, "coordinator-turn.jsonl");
  writeFileSync(path, jsonl([assistant(0, "k0", { input_tokens: 1 }), turn(20, "coordinator"), assistant(21, "k1", { input_tokens: 1 })]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA]).ok, true);
  assert.deepEqual(ledger(root)[0].record.time_ms, { awaiting_coordinator: 20000, model: 1000 });
});

// verifies: B-1567e544
test("usage backfill counts another directory's Grok session under other_repository without reading it", () => {
  const { root } = fixture();
  const grokRoot = realpathSync(fixtureDir("gdd-grok-"));
  const foreign = join(grokRoot, encodeURIComponent("/somewhere/else"), "s1");
  mkdirSync(foreign, { recursive: true });
  writeFileSync(join(foreign, "usage.json"), JSON.stringify({ sessionId: "g", updatedAt: at(1), session: { modelUsage: { m: { reasoningTokens: 1 } } } }));
  const result = gdd(root, ["usage", "backfill", "--grok-root", grokRoot, "--since", "2026-01-01"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.other_repository, 1);
  assert.equal(result.files_read, 0);
  assert.equal(ledger(root).length, 0);
});

// verifies: B-1567e544
test("a dry run of usage read or backfill reports a record already in the ledger as already present, and writes nothing", () => {
  const { root, goalA } = fixture();
  const path = join(root, "dry.jsonl");
  writeFileSync(path, jsonl([assistant(1, "d1", { input_tokens: 2 })]));
  const dry = gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA, "--dry-run"]);
  assert.deepEqual([dry.written.length, dry.already_present.length], [1, 0]);
  assert.equal(ledger(root).length, 0);
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA]).written.length, 1);
  const again = gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA, "--dry-run"]);
  assert.deepEqual([again.written.length, again.already_present.length], [0, 1]);
});

// verifies: B-ee2499e2
test("a tool call is attributed to the goal whose own log has an event between the call and its result; a call with none is placed by the anchors around it; the message making the call goes with it", () => {
  const { root, goalA, goalB } = fixture();
  logEvent(root, goalA, 2);
  logEvent(root, goalB, 21);
  const path = join(root, "stretches.jsonl");
  writeFileSync(path, jsonl([
    assistant(0, "s0", { input_tokens: 1 }),
    assistant(1, "s1", { input_tokens: 10 }, [toolUse("a", "anything at all")]), toolResult(3, "a"),
    assistant(10, "s2", { input_tokens: 100 }, [toolUse("b", "ls")]), toolResult(12, "b"),
    assistant(20, "s3", { input_tokens: 1000 }, [toolUse("c", "whatever")]), toolResult(22, "c"),
  ]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path]).ok, true);
  // s0 precedes A's anchor within reach; b lies between A's and B's anchors, both in reach, so it is split.
  assert.deepEqual(inputBySubject(root), { [goalA]: 1 + 10 + 50, [goalB]: 1000 + 50 });
  const a = ledger(root).find(({ record }) => record.subject.id === goalA && record.split_ways === undefined).record;
  assert.equal(a.time_ms.tool, 2000, "the call's own interval goes with it");
});

// verifies: B-ee2499e2
test("round 4's command shapes need no reading: a global flag before the command, a heredoc around it, or a command that is only text are placed by the log alone", () => {
  const { root, goalA } = fixture();
  logEvent(root, goalA, 2);
  const path = join(root, "shapes.jsonl");
  writeFileSync(path, jsonl([
    assistant(1, "h1", { input_tokens: 3 }, [toolUse("a", `node .gdd-controller/gdd.mjs --json work done --goal ${goalA} --node WORK-0001`)]), toolResult(3, "a"),
    assistant(2000, "h2", { input_tokens: 5 }, [toolUse("b", `cat > run.sh <<'EOF'\n./gdd work start --goal ${goalA}\nEOF`)]), toolResult(2002, "b"),
    assistant(2010, "h3", { input_tokens: 7 }, [toolUse("c", `git commit -F - <<'MSG'\nthe doors' question\nMSG`)]), toolResult(2012, "c"),
  ]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path]).ok, true);
  const bySubject = Object.fromEntries(ledger(root).map(({ record }) => [record.subject.id, record.tokens.input]));
  assert.deepEqual(bySubject, { [goalA]: 3, overhead: 12 }, "only the call that logged an event is the goal's; heredoc text invokes nothing, and the later calls lie beyond reach");
});

// verifies: B-ee2499e2
test("a stretch with events from two goals is split evenly between them and marked split; a call with no result is unattributed under its reason", () => {
  const { root, goalA, goalB } = fixture();
  logEvent(root, goalA, 2);
  logEvent(root, goalB, 3);
  const path = join(root, "split.jsonl");
  writeFileSync(path, jsonl([
    assistant(1, "p1", { input_tokens: 11 }, [toolUse("a", "x")]), toolResult(5, "a"),
    assistant(10, "p2", { input_tokens: 4 }, [toolUse("b", "y")]),
  ]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path]).ok, true);
  const records = ledger(root).map(({ record }) => record);
  const share = (id) => records.find((record) => record.subject.id === id);
  assert.deepEqual([share(goalA).tokens.input, share(goalB).tokens.input].sort(), [5, 6]);
  assert.equal(share(goalA).split_ways, 2);
  assert.equal(share(goalA).time_ms.tool + share(goalB).time_ms.tool, 4000);
  const unplaced = records.find((record) => record.subject.kind === "unattributed");
  assert.deepEqual([unplaced.subject.id, unplaced.tokens.input], ["tool-call-without-result", 4]);
});

// verifies: B-ee2499e2
test("all anchors at the nearest boundaries contribute to a shared goal", () => {
  const anchors = [
    { from: 0, to: 1000, goals: ["A"] },
    { from: 500, to: 1000, goals: ["B"] },
    { from: 3600000, to: 3601000, goals: ["A"] },
  ];
  assert.deepEqual(placeBetween(anchors, 1000, 3600000), ["A"]);
  assert.deepEqual(placeBetween([...anchors.slice(0, 2), { from: 3600000, to: 3601000, goals: ["B"] }], 1000, 3600000), ["B"]);
  assert.deepEqual(placeBetween([...anchors, { from: 3600000, to: 3601000, goals: ["B"] }], 1000, 3600000), ["A", "B"]);
  assert.deepEqual(placeBetween([anchors[0], { from: 3600000, to: 3601000, goals: ["B"] }], 1000, 3600000), []);
});

// verifies: B-ee2499e2
test("a result recorded before its call is unattributed as result-before-call", () => {
  const { root } = fixture();
  const path = join(root, "early-result.jsonl");
  writeFileSync(path, jsonl([
    assistant(0, "prior", { input_tokens: 0 }),
    toolResult(1, "early"),
    assistant(2, "early-message", { input_tokens: 7 }, [toolUse("early", "x")]),
    assistant(3, "missing-message", { input_tokens: 5 }, [toolUse("missing", "x")]),
  ]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path]).ok, true);
  assert.equal(inputBySubject(root)["result-before-call"], 7);
  assert.equal(inputBySubject(root)["tool-call-without-result"], 5);
});

// verifies: B-ee2499e2
test("a Codex turn goes with the tool calls it made, placed by the goal logs", () => {
  const { root, goalA } = fixture();
  logEvent(root, goalA, 3);
  const codex = join(root, "rollout-place.jsonl");
  writeFileSync(codex, jsonl([
    { timestamp: at(0), type: "session_meta", payload: { id: "codex-place", cwd: "/nowhere" } },
    { timestamp: at(0), type: "turn_context", payload: { model: "gpt-x", effort: "high" } },
    { timestamp: at(1), type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 1 } } } },
    { timestamp: at(2), type: "response_item", payload: { type: "custom_tool_call", name: "exec", call_id: "e1", input: "await tools.exec_command({cmd: c});" } },
    { timestamp: at(4), type: "response_item", payload: { type: "custom_tool_call_output", call_id: "e1", output: ANSWER } },
    { timestamp: at(5), type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 7 } } } },
  ]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "codex", "--transcript", codex]).ok, true);
  assert.deepEqual(inputBySubject(root), { [goalA]: 8 }, "the turn before the anchored call is within reach of it");
});

// verifies: B-ee2499e2, B-0b44d963
test("work start on G, a long edit and test run logging nothing, then work done on G: the whole stretch is G's however long", () => {
  const { root, goalA } = fixture();
  logEvent(root, goalA, 2, "work.started");
  logEvent(root, goalA, 4001, "work.completed");
  const path = join(root, "long-stretch.jsonl");
  writeFileSync(path, jsonl([
    assistant(1, "w1", { input_tokens: 1 }, [toolUse("start", "./gdd work start")]), toolResult(3, "start"),
    assistant(10, "w2", { input_tokens: 10 }, [toolUse("edit", "anything", "Edit")]), toolResult(12, "edit"),
    assistant(100, "w3", { input_tokens: 100 }, [toolUse("suite", "node --test")]), toolResult(3900, "suite"),
    assistant(3950, "w4", { input_tokens: 1000 }),
    assistant(4000, "w5", { input_tokens: 10000 }, [toolUse("done", "./gdd work done")]), toolResult(4002, "done"),
  ]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path]).ok, true);
  assert.deepEqual(inputBySubject(root), { [goalA]: 11111 });
  const record = ledger(root)[0].record;
  assert.equal(record.split_ways, undefined);
  assert.equal(Object.values(record.time_ms).reduce((a, b) => a + b, 0), 4001000, "every interval from the first record to the last is G's");
  assert.equal(record.time_ms.tool, 2000 + 2000 + 3800000 + 2000, "the 63-minute suite between G's events, far beyond the reach bound, is G's tool time");
});

// verifies: B-ee2499e2
test("alternating goals A and B: a stretch between anchors of different goals is split evenly between them and marked split", () => {
  const { root, goalA, goalB } = fixture();
  logEvent(root, goalA, 2);
  logEvent(root, goalB, 102);
  logEvent(root, goalA, 202);
  const path = join(root, "alternating.jsonl");
  writeFileSync(path, jsonl([
    assistant(1, "a1", { input_tokens: 1 }, [toolUse("a1", "x")]), toolResult(3, "a1"),
    assistant(50, "m1", { input_tokens: 10 }, [toolUse("m1", "y")]), toolResult(60, "m1"),
    assistant(101, "b1", { input_tokens: 100 }, [toolUse("b1", "x")]), toolResult(103, "b1"),
    assistant(150, "m2", { input_tokens: 1000 }, [toolUse("m2", "y")]), toolResult(160, "m2"),
    assistant(201, "a2", { input_tokens: 10000 }, [toolUse("a2", "x")]), toolResult(203, "a2"),
  ]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path]).ok, true);
  assert.deepEqual(inputBySubject(root), { [goalA]: 1 + 5 + 500 + 10000, [goalB]: 100 + 5 + 500 });
  const split = ledger(root).map(({ record }) => record).filter((record) => record.split_ways === 2);
  assert.deepEqual(split.map((record) => record.subject.id).sort(), [goalA, goalB].sort());
  assert.equal(split.reduce((sum, record) => sum + record.tokens.input, 0), 1010, "only the stretches between A and B are split");
  assert.equal(ledger(root).some(({ record }) => record.subject.kind === "overhead"), false);
});

// verifies: B-ee2499e2
test("a stretch beyond 30 minutes of every anchor is overhead, before the first anchor or after the last; within the bound it is the anchor's goal", () => {
  const { root, goalA } = fixture();
  logEvent(root, goalA, 2001);
  const path = join(root, "beyond.jsonl");
  writeFileSync(path, jsonl([
    assistant(0, "early", { input_tokens: 1 }, [toolUse("early", "x")]), toolResult(5, "early"),
    assistant(2000, "anchor", { input_tokens: 10 }, [toolUse("anchor", "x")]), toolResult(2002, "anchor"),
    assistant(3700, "near", { input_tokens: 100 }, [toolUse("near", "y")]), toolResult(3800, "near"),
    assistant(3900, "far", { input_tokens: 1000 }, [toolUse("far", "y")]), toolResult(3810 + 1800, "far"),
  ]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path]).ok, true);
  assert.deepEqual(inputBySubject(root), { [goalA]: 110, overhead: 1001 }, "the early call starts 2000s before the anchor; the far call ends 3608s after it");
  assert.deepEqual(placeBetween([{ from: 0, to: 1000, goals: ["G"] }], 1000, 1000 + ANCHOR_REACH_MS), ["G"], "the bound is inclusive");
  assert.deepEqual(placeBetween([{ from: 0, to: 1000, goals: ["G"] }], 1000, 1001 + ANCHOR_REACH_MS), [], "one millisecond past it is out of reach");
});

// verifies: B-ee2499e2
test("an event whose timestamp is not an RFC 3339 instant anchors nothing, so the session falls to overhead; a call without a result stays unattributed", () => {
  const { root, goalA } = fixture();
  const events = join(root, ".gdd/goals", goalA, "events.jsonl");
  for (const timestamp of ["2026-09-29T08:00:02", "2026-09-29 08:00:02Z", "yesterday", 1790668802000]) {
    writeFileSync(events, `${readFileSync(events, "utf8")}${JSON.stringify({ schema_version: "1.0", id: "EVT-999999", goal_id: goalA, type: "work.started", timestamp, actor: "controller", operation_id: "op-odd", payload: {} })}\n`);
  }
  const path = join(root, "odd-events.jsonl");
  writeFileSync(path, jsonl([
    assistant(1, "o1", { input_tokens: 1 }, [toolUse("o1", "x")]), toolResult(3, "o1"),
    assistant(4, "o2", { input_tokens: 10 }, [toolUse("o2", "y")]),
  ]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path]).ok, true);
  assert.deepEqual(inputBySubject(root), { overhead: 1, "tool-call-without-result": 10 });
  assert.deepEqual(placeBetween([], 0, 10), [], "no anchors places nothing");
});

// verifies: B-ee2499e2
test("time ending at a message is placed as a stretch, not by the message: before the first anchor beyond reach it is overhead, between near anchors of two goals it is split, between distant ones overhead", () => {
  const timeBy = (root) => ledger(root).reduce((sums, { record }) => ({ ...sums, [record.subject.id]: (sums[record.subject.id] || 0) + Object.values(record.time_ms).reduce((a, b) => a + b, 0) }), {});
  const before = fixture();
  logEvent(before.root, before.goalB, 3602);
  writeFileSync(join(before.root, "before.jsonl"), jsonl([turn(0, "human"), assistant(3600, "t", { input_tokens: 1 }), assistant(3601, "b", { input_tokens: 1 }, [toolUse("b", "x")]), toolResult(3603, "b")]));
  assert.equal(gdd(before.root, ["usage", "read", "--provider", "claude", "--transcript", join(before.root, "before.jsonl")]).ok, true);
  assert.deepEqual(timeBy(before.root), { overhead: 3600000, [before.goalB]: 3000 });
  const near = fixture();
  logEvent(near.root, near.goalA, 2);
  logEvent(near.root, near.goalB, 102);
  writeFileSync(join(near.root, "near.jsonl"), jsonl([assistant(1, "a", { input_tokens: 1 }, [toolUse("a", "x")]), toolResult(3, "a"), assistant(101, "b", { input_tokens: 1 }, [toolUse("b", "x")]), toolResult(103, "b")]));
  assert.equal(gdd(near.root, ["usage", "read", "--provider", "claude", "--transcript", join(near.root, "near.jsonl")]).ok, true);
  assert.deepEqual(timeBy(near.root), { [near.goalA]: 2000 + 49000, [near.goalB]: 49000 + 2000 });
  const far = fixture();
  logEvent(far.root, far.goalA, 2);
  logEvent(far.root, far.goalB, 3602);
  writeFileSync(join(far.root, "far.jsonl"), jsonl([assistant(1, "a", { input_tokens: 1 }, [toolUse("a", "x")]), toolResult(3, "a"), assistant(3600, "t", { input_tokens: 1 }), assistant(3601, "b", { input_tokens: 1 }, [toolUse("b", "x")]), toolResult(3603, "b")]));
  assert.equal(gdd(far.root, ["usage", "read", "--provider", "claude", "--transcript", join(far.root, "far.jsonl")]).ok, true);
  assert.equal(timeBy(far.root).overhead, 3597000, "a stretch between distant anchors of different goals reaches neither");
});

// verifies: B-0659cca8
test("a result batch holding a wait's result and a result whose call the reader never saw is work; an exec cmd literal followed by an expression is not read as the command", () => {
  const { root, goalA } = fixture();
  const path = join(root, "unknown-beside-wait.jsonl");
  writeFileSync(path, jsonl([assistant(1, "w", { input_tokens: 1 }, [toolUse("w", "sleep 10")]),
    { type: "user", timestamp: at(11), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "w", content: ANSWER }, { type: "tool_result", tool_use_id: "never-called", content: ANSWER }] } }]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA]).ok, true);
  assert.deepEqual(ledger(root)[0].record.time_ms, { tool: 10000 });
  for (const input of ['await tools.exec_command({cmd: "sleep 1" + "; node --test"});', "await tools.exec_command({cmd: 'sleep 1'.concat(' && node --test')});", 'await tools.exec_command({cmd: "sleep 1" ? "sleep 1" : "node --test"});']) {
    assert.equal(execWaits(codexExecCommands(input)), false, input);
  }
  assert.equal(execWaits(codexExecCommands('await tools.exec_command({cmd: "sleep 1"});')), true, "a whole literal still reads");
  assert.equal(execWaits(codexExecCommands('await tools.exec_command({cmd: "sleep 1", yield_time_ms: 5});')), false);
  assert.equal(execWaits(codexExecCommands("tools.exec_command({cmd: 'sleep 5'}); tools.exec_command?.({cmd: 'node --test'});")), false);
  assert.equal(execWaits(codexExecCommands("tools.exec_command({cmd:'sleep 5'}); tools['exec_command']({cmd:'node --test'});")), false);
  assert.equal(execWaits(codexExecCommands('tools["exec_command"]({cmd: "sleep 5"});')), false);
  assert.equal(execWaits(codexExecCommands("tools.exec_command({cmd:'sleep 5'}); tools['exec_command'](build());")), false);
  for (const call of [
    "tools?.exec_command({cmd: 'node --test'})",
    "tools.exec_command.call(null, {cmd: 'node --test'})",
    "tools /*comment*/ .exec_command({cmd: 'node --test'})",
  ]) assert.equal(execWaits(codexExecCommands(`tools.exec_command({cmd: 'sleep 5'}); ${call};`)), false, call);
  assert.equal(execWaits(codexExecCommands("tools.exec_command({cmd:'sleep 5'}); tools[name]({cmd:'sleep 5'});")), false);
  assert.equal(execWaits(codexExecCommands("tools.exec_command?.({cmd: 'sleep 5'});")), false);
  assert.equal(execWaits(codexExecCommands("tools.exec_command({cmd: 'sleep 5'}); tools.wait?.({cell_id: 'x'});")), false);
  assert.equal(execWaits(codexExecCommands("await tools.exec_command(build()); const x = {cmd: 'sleep 5'};")), false,
    "an unrelated cmd literal cannot make an unreadable call a wait");
  assert.equal(execWaits(codexExecCommands("await tools.exec_command({cmd: 'sleep 5'}); const x = {cmd: 'node --test'};")), false,
    "an unrelated cmd literal cannot turn a wait into work");
  for (const input of [
    "await tools.exec_command({cmd: 'sleep 5', ...{cmd: 'node --test'}});",
    "await tools.exec_command({cmd: 'sleep 5', ['cmd']: 'node --test'});",
    "await tools.exec_command({cmd: build(), extra: {x: 1, cmd: 'sleep 5'}});",
    "await tools.exec_command({extra: {cmd: 'sleep 5'}, cmd: build()});",
    "await tools.exec_command({cmd: 'sleep 5', cmd: 'node --test'});",
    "await tools.exec_command({cmd: 'sleep 5', extra: 1 /* ( */, cmd: 'node --test' /* ) */});",
    "await tools.exec_command({cmd: 'sleep 5', extra: 1 // (\n, cmd: 'node --test'});",
    "await tools.exec_command({cmd: 'sleep 5', extra: /[(]/, cmd: 'node --test', other: /[)]/});",
    "await tools.exec_command({cmd: 'sleep 5', extra: /[,]/, cmd: 'node --test'});",
  ]) assert.equal(execWaits(codexExecCommands(input)), false, input);
});

// verifies: B-0659cca8
test("Codex exec wait grammar consumes the whole source", () => {
  for (const input of [
    "tools.exec_command({cmd:'sleep 5'})",
    'await tools.exec_command({cmd: "sleep 5"});',
    "await tools.wait({cell_id: 'x', yield_time_ms: 1000}); tools.exec_command({cmd:'sleep 5'})",
    "tools.wait();\n await tools.exec_command({cmd:'sleep 5'})",
  ]) assert.equal(execWaits(codexExecCommands(input)), true, input);
  for (const input of [
    "tools.exec_command({cmd:'sleep 5'}); tools .exec_command({cmd:'node --test'})",
    "tools.exec_command({cmd:'sleep 5'}); tools\n.exec_command({cmd:'node --test'})",
    "tools.exec_command({cmd:'sleep 5'}); tools['exec_command'].call(null,{cmd:'node --test'})",
    "const run = tools.exec_command; run({cmd:'node --test'}); tools.exec_command({cmd:'sleep 5'})",
    "tools.exec_command({cmd:'sleep 5'}); const x = {cmd:'node --test'}",
    "tools.exec_command({cmd:'sleep 5'}); // ignored?\ntools.exec_command({cmd:'node --test'})",
    "tools.exec_command({cmd:`sleep 5`})",
    "tools.exec_command({cmd:\n'sleep 5'})",
  ]) assert.equal(execWaits(codexExecCommands(input)), false, input);
});

// verifies: B-0b44d963
test("one worker's session counts once however it is read again: read, then backfilled, then re-read with a subject, role and round", () => {
  const { root, goalA } = fixture();
  logEvent(root, goalA, 1);
  const sessions = realpathSync(fixtureDir("gdd-sessions-once-"));
  const project = join(sessions, root.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(project, { recursive: true });
  const path = join(project, "sess-1.jsonl");
  writeFileSync(path, jsonl([assistant(0, "o0", { input_tokens: 10 }, [toolUse("a", "x")], root), toolResult(2, "a")]));
  const total = () => gdd(root, ["cost", "--all"]).totals.tokens.by_type.input.total;
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path]).ok, true);
  assert.equal(total(), 10);
  assert.equal(gdd(root, ["usage", "backfill", "--session-root", sessions, "--since", "2026-01-01"]).ok, true);
  assert.equal(total(), 10, "backfill replaced the earlier read");
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA, "--role", "certifier", "--round", "1"]).ok, true);
  assert.equal(total(), 10, "a given read replaced it again");
  assert.equal(ledger(root).length, 1);
  const again = gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA, "--role", "certifier", "--round", "1"]);
  assert.deepEqual([again.written.length, again.already_present.length], [0, 1], "the same read again writes nothing");
});

// verifies: B-0b44d963
test("interleaved workers remain separate across parent-only re-reads with shared and distinct models", () => {
  for (const distinct of [false, true]) {
    const { root, goalA } = fixture();
    const path = join(root, "workers.jsonl");
    const parent = (id, input) => ({ ...assistant(id, `p${id}`, { input_tokens: input }), sessionId: "parent" });
    const child = { ...assistant(2, "c2", { input_tokens: 20 }), sessionId: "parent", agentId: "child",
      message: { ...assistant(2, "c2", { input_tokens: 20 }).message, model: distinct ? "other-model" : "claude-opus-5-5" } };
    writeFileSync(path, jsonl([parent(1, 10), child, parent(3, 30)]));
    const args = ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA];
    assert.equal(gdd(root, args).ok, true);
    assert.deepEqual(ledger(root).map(({ record }) => record.tokens.input).sort((a, b) => a - b), [20, 40]);
    writeFileSync(path, jsonl([parent(1, 10), parent(3, 30)]));
    assert.equal(gdd(root, args).ok, true);
    assert.deepEqual(ledger(root).map(({ record }) => record.tokens.input).sort((a, b) => a - b), [20, 40]);
  }
});

// verifies: B-0b44d963, B-ee2499e2
test("child-first intervals stay with their own worker across subjects and models", () => {
  for (const distinct of [false, true]) for (const sameSubject of [false, true]) {
    const { root, goalA, goalB } = fixture();
    const path = join(root, "child-first.jsonl");
    const worker = (seconds, agent) => ({ type: "user", timestamp: at(seconds), sessionId: "session",
      ...(agent ? { agentId: agent } : {}), message: { content: "request" } });
    const message = (seconds, id, agent, call) => ({ ...assistant(seconds, id, { input_tokens: 1 }),
      sessionId: "session", ...(agent ? { agentId: agent } : {}),
      message: { ...assistant(seconds, id, { input_tokens: 1 }).message,
        model: distinct && agent ? "child-model" : "parent-model",
        content: [toolUse(call, "true")] } });
    const result = (seconds, agent, call) => ({ ...worker(seconds, agent),
      message: { content: [{ type: "tool_result", tool_use_id: call, content: "ok" }] } });
    writeFileSync(path, jsonl([worker(0, "child"), message(1, "child", "child", "c"), result(2, "child", "c"),
      worker(100), message(101, "parent", undefined, "p"), result(102, undefined, "p")]));
    const groups = splitSession(readClaude(path), { attribute: (from) => [Date.parse(at(50)) > from || sameSubject ? goalA : goalB] });
    assert.ok(groups.some((group) => group.worker.agent_id === "child" && group.subject.id === goalA));
    assert.ok(groups.some((group) => !group.worker.agent_id && group.subject.id === (sameSubject ? goalA : goalB)));
    assert.ok(groups.every((group) => group.worker.session_id === "session"));
    assert.ok(groups.every((group) => group.worker.agent_id !== "child" || group.model === (distinct ? "child-model" : "parent-model")));
  }
});

// verifies: B-0b44d963, B-ee2499e2, B-0659cca8
test("interleaved workers split exactly as each worker read alone for anchors, calls, time and blocked intervals", () => {
  const { root, goalA, goalB } = fixture();
  const parent = (record) => ({ ...record, sessionId: "session", agentId: "parent" });
  const child = (record) => ({ ...record, sessionId: "session", agentId: "child" });
  const request = (seconds) => ({ ...turn(seconds, "human"), sessionId: "session" });
  const cases = {
    anchors: [parent(request(0)), parent(assistant(1, "p1", { input_tokens: 2 }, [toolUse("p", "echo ok")])),
      child(request(2)), child(assistant(3, "c1", { input_tokens: 3 }, [toolUse("c", "echo ok")])),
      parent(toolResult(10, "p")), child(toolResult(20, "c")), parent(assistant(30, "p2", { input_tokens: 5 })), child(assistant(31, "c2", { input_tokens: 7 }))],
    "anchor-call": [parent(request(0)), parent(assistant(1, "p1", { input_tokens: 2 }, [toolUse("same", "echo ok")])),
      child(request(2)), child(assistant(3, "c1", { input_tokens: 3 }, [toolUse("same", "echo ok")])),
      parent(toolResult(10, "same")), child(toolResult(20, "same")), parent(assistant(30, "p2", { input_tokens: 5 }))],
    time: [parent(request(0)), child(request(1)), parent(assistant(2, "p1", { input_tokens: 2 })),
      child(assistant(3, "c1", { input_tokens: 3 })), parent(request(100)), child(request(101))],
    blocked: [parent(request(0)), parent(assistant(1, "p1", { input_tokens: 2 }, [toolUse("p", "sleep 10")])),
      child(request(2)), child(assistant(3, "c1", { input_tokens: 3 }, [toolUse("c", "sleep 10")])),
      parent(toolResult(11, "p")), child(toolResult(13, "c"))],
  };
  const path = join(root, "workers-differential.jsonl");
  const attribute = (from, to) => Date.parse(at(2)) > from || to <= Date.parse(at(11)) ? [goalA] : [goalB];
  const comparable = (groups) => groups.map((group) => ({ worker: group.worker, subject: group.subject,
    tokens: group.tokens, cache_rewrite: group.cache_rewrite, time_ms: group.time_ms,
  })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  for (const [name, records] of Object.entries(cases)) {
    writeFileSync(path, jsonl(records));
    const mixed = comparable(splitSession(readClaude(path), { attribute }));
    const alone = [];
    for (const agent of ["parent", "child"]) {
      writeFileSync(path, jsonl(records.filter((record) => record.agentId === agent)));
      alone.push(...splitSession(readClaude(path), { attribute }));
    }
    assert.deepEqual(mixed, comparable(alone), name);
  }
});

// verifies: B-0659cca8, B-ee2499e2
test("colliding Claude call ids keep each worker's wait classification and attribution", () => {
  const path = join(fixtureDir("gdd-collision-"), "claude.jsonl");
  const worker = (record, agentId) => ({ ...record, sessionId: "session", agentId });
  const cases = [
    ["parent waits", "sleep 10", "echo ok", true, false],
    ["child waits", "echo ok", "sleep 10", false, true],
    ["unmatched parent", null, "sleep 10", false, true],
  ];
  const comparable = (records) => {
    writeFileSync(path, jsonl(records));
    return splitSession(readClaude(path), { fixed: { kind: "goal", id: "G" } })
      .map((group) => ({ agent: group.worker.agent_id, time: group.time_ms, tokens: group.tokens }))
      .sort((a, b) => a.agent.localeCompare(b.agent));
  };
  for (const [name, parentCommand, childCommand, parentWait, childWait] of cases) {
    const records = [worker(turn(0, "human"), "parent"),
      worker(assistant(1, "p", { input_tokens: 1 }, parentCommand ? [toolUse("same", parentCommand)] : []), "parent"),
      worker(turn(2, "human"), "child"), worker(assistant(3, "c", { input_tokens: 1 }, [toolUse("same", childCommand)]), "child"),
      worker(toolResult(11, "same"), "parent"), worker(toolResult(13, "same"), "child")];
    const steps = (() => { writeFileSync(path, jsonl(records)); return readClaude(path).steps; })();
    assert.equal(steps.find((step) => step.ms === Date.parse(at(11))).cls, parentCommand ? parentWait ? "blocked" : "tool" : "unclassified", name);
    assert.equal(steps.find((step) => step.ms === Date.parse(at(13))).cls, childWait ? "blocked" : "tool", name);
    const mixed = comparable(records);
    const separate = ["parent", "child"].flatMap((agent) => comparable(records.filter((record) => record.agentId === agent)))
      .sort((a, b) => a.agent.localeCompare(b.agent));
    assert.deepEqual(mixed, separate, name);
  }
});

// verifies: B-0659cca8
test("colliding Codex call ids keep each worker's wait classification", () => {
  const path = join(fixtureDir("gdd-codex-collision-"), "codex.jsonl");
  for (const [parentCommand, childCommand, parentClass, childClass] of [
    ["sleep 10", "echo ok", "blocked", "tool"],
    ["echo ok", "sleep 10", "tool", "blocked"],
    [null, "sleep 10", "unclassified", "blocked"],
  ]) {
    const call = (seconds, agentId, command) => ({ timestamp: at(seconds), type: "response_item", agentId,
      payload: { type: "function_call", name: "exec_command", call_id: "same", arguments: JSON.stringify({ cmd: command }) } });
    const result = (seconds, agentId) => ({ timestamp: at(seconds), type: "response_item", agentId,
      payload: { type: "function_call_output", call_id: "same", output: ANSWER } });
    const records = [{ timestamp: at(0), type: "session_meta", payload: { id: "session" } },
      ...(parentCommand ? [call(1, "parent", parentCommand)] : []), call(2, "child", childCommand),
      result(11, "parent"), result(12, "child")];
    writeFileSync(path, jsonl(records));
    const results = readCodex(path).steps.filter((step) => step.results?.length);
    assert.deepEqual(results.map((step) => step.cls), [parentClass, childClass]);
  }
});

// verifies: B-0b44d963, B-0659cca8
test("interleaved Codex sessions and agents read like each worker alone", () => {
  const path = join(fixtureDir("gdd-codex-workers-"), "rollout.jsonl");
  const row = (seconds, type, sessionId, agentId, payload) => ({ timestamp: at(seconds), type, sessionId, agentId, payload });
  const context = (seconds, sessionId, agentId, model, effort) => row(seconds, "turn_context", sessionId, agentId, { model, effort });
  const call = (seconds, sessionId, agentId, cmd) => row(seconds, "response_item", sessionId, agentId,
    { type: "function_call", name: "exec_command", call_id: "same", arguments: JSON.stringify({ cmd }) });
  const result = (seconds, sessionId, agentId) => row(seconds, "response_item", sessionId, agentId,
    { type: "function_call_output", call_id: "same" });
  const count = (seconds, sessionId, agentId, input) => row(seconds, "event_msg", sessionId, agentId,
    { type: "token_count", info: { last_token_usage: { input_tokens: input } } });
  const records = [row(0, "session_meta", undefined, undefined, { id: "first" }),
    context(1, "first", "parent", "parent-model", "high"),
    context(2, "first", "child", "child-model", "low"),
    row(3, "session_meta", undefined, undefined, { id: "second" }),
    context(4, "second", "parent", "second-model", "medium"),
    call(5, "first", "parent", "sleep 10"), call(6, "first", "child", "echo ok"),
    call(7, "second", "parent", "echo second"),
    count(8, "first", "parent", 10), count(9, "first", "child", 20), count(10, "second", "parent", 30),
    result(11, "first", "parent"), result(12, "first", "child"), result(13, "second", "parent")];
  const read = (rows) => { writeFileSync(path, jsonl(rows)); return readCodex(path).steps; };
  const comparable = (steps) => steps.filter((step) => step.usage || step.results).map((step) => ({
    at: step.ms, worker: step.worker, cls: step.cls,
    model: step.usage?.model, effort: step.usage?.effort,
    input: step.usage?.tokens.input, tool_uses: step.usage?.tool_uses,
  })).sort((a, b) => a.at - b.at);
  const mixed = comparable(read(records));
  const isolated = comparable([...[ ["first", "parent"], ["first", "child"], ["second", "parent"] ].flatMap(([sessionId, agentId]) =>
    read(records.filter((record) => record.type === "session_meta" || (record.sessionId === sessionId && record.agentId === agentId))))]);
  assert.deepEqual(mixed, isolated);
});

// verifies: B-0b44d963
test("an anonymous transcript is replaced on re-read and an identical backfill is idempotent", () => {
  const { root, goalA } = fixture();
  const sessions = realpathSync(fixtureDir("gdd-anonymous-"));
  const project = join(sessions, root.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(project, { recursive: true });
  const path = join(project, "anonymous.jsonl");
  writeFileSync(path, jsonl([assistant(1, "a", { input_tokens: 7 })].map(({ sessionId, ...record }) => record)));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA]).ok, true);
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA]).written.length, 0);
  const args = ["usage", "backfill", "--session-root", sessions, "--since", "2026-01-01"];
  assert.equal(gdd(root, args).ok, true);
  assert.equal(ledger(root).length, 1);
  assert.equal(gdd(root, args).written, 0);
  assert.equal(ledger(root).length, 1);
});

// verifies: B-0b44d963
test("a known usage field with null rejects the message even beside a valid known field", () => {
  const { root, goalA } = fixture();
  const path = join(root, "null-usage.jsonl");
  writeFileSync(path, jsonl([assistant(1, "invalid", { input_tokens: 9, output_tokens: null }),
    assistant(2, "valid", { input_tokens: 1 })]));
  const result = gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA]);
  assert.equal(result.unrecognized, 1);
  assert.equal(ledger(root)[0].record.tokens.input, 1);
});

// verifies: B-0b44d963
test("time-only placements keep the session worker and are replaced on a second read", () => {
  const { root, goalA } = fixture();
  logEvent(root, goalA, 1);
  const sessions = realpathSync(fixtureDir("gdd-time-only-"));
  const project = join(sessions, root.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(project, { recursive: true });
  const path = join(project, "sess-1.jsonl");
  writeFileSync(path, jsonl([
    turn(0, "human"),
    assistant(1, "time-only", { input_tokens: 10 }, [toolUse("call", "work")], root),
    toolResult(2, "call"),
    turn(2000, "human"),
  ]));
  const args = ["usage", "read", "--provider", "claude", "--transcript", path];
  const first = gdd(root, args);
  assert.equal(first.ok, true, JSON.stringify(first));
  const records = ledger(root).map(({ record }) => record);
  assert.ok(records.some((record) => Object.keys(record.tokens).length === 0), "fixture has a time-only record");
  assert.ok(records.every((record) => record.worker.session_id === "sess-1"), "time-only records identify their worker");
  const time = records.reduce((sum, record) => sum + Object.values(record.time_ms).reduce((a, b) => a + b, 0), 0);
  const backfillArgs = ["usage", "backfill", "--session-root", sessions, "--since", "2026-01-01"];
  const second = gdd(root, backfillArgs);
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.written, records.length, "backfill replaces all records with backfilled reads");
  assert.equal(ledger(root).length, records.length);
  assert.equal(ledger(root).reduce((sum, { record }) => sum + Object.values(record.time_ms).reduce((a, b) => a + b, 0), 0), time);
  const third = gdd(root, backfillArgs);
  assert.equal(third.written, 0, "an identical backfill writes nothing");
});

// verifies: B-5eda26cb
test("usage commands refuse unrecognized scope flags before changing the ledger", () => {
  const { root, goalA } = fixture();
  const sessions = realpathSync(fixtureDir("gdd-unknown-scope-"));
  const project = join(sessions, root.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(project, { recursive: true });
  const path = join(project, "session.jsonl");
  writeFileSync(path, jsonl([assistant(1, "a", { input_tokens: 10 }, undefined, root)]));
  assert.equal(gdd(root, ["usage", "read", "--goal", goalA, "--provider", "claude", "--transcript", path]).ok, true);
  const before = ledger(root);
  writeFileSync(path, jsonl([assistant(1, "a", { input_tokens: 99 }, undefined, root)]));
  const commands = [
    ["usage", "backfill", "--since", "2026-01-01", "--session-root", sessions],
    ["usage", "read", "--provider", "claude", "--transcript", path],
    ["usage", "record", "--goal", goalA, "--provider", "claude", "--model", "test", "--tokens", "input=50", "--started", at(1), "--ended", at(2)],
  ];
  for (const args of commands) {
    const invalid = args[1] === "backfill" ? ["goals", "gaol", "plan", "idea", "scope"] : ["goals", "gaol", "scope"];
    for (const flag of invalid) {
      for (const suffix of [[`--${flag}`, goalA], [`--${flag}=${goalA}`, "--dry-run"]]) {
        const result = gdd(root, [...args, ...suffix]);
        assert.equal(result.ok, false, `${args[1]} silently accepted --${flag}`);
        assert.equal(result.code, "unknown_flag");
        assert.equal(result.details.flag, flag);
        assert.deepEqual(ledger(root), before, "refusal preserves every ledger path and byte");
      }
    }
  }
});

// verifies: B-1567e544, B-0b44d963
test("goal-scoped backfill repairs an accepted goal while preserving a shared worker's other goal and overhead", () => {
  const { root, goalA, goalB } = fixture();
  logEvent(root, goalA, 2);
  logEvent(root, goalB, 4002);
  const sessions = realpathSync(fixtureDir("gdd-scoped-backfill-"));
  const project = join(sessions, root.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(project, { recursive: true });
  const path = join(project, "shared.jsonl");
  const transcript = (input) => jsonl([
    assistant(1, "a", { input_tokens: input }, [toolUse("a", "work")], root), toolResult(3, "a"),
    assistant(4001, "b", { input_tokens: 20 }, [toolUse("b", "work")], root), toolResult(4003, "b"),
    assistant(8000, "overhead", { input_tokens: 30 }, undefined, root),
  ]);
  writeFileSync(path, transcript(10));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path]).ok, true);
  const before = ledger(root);
  assert.ok(before.some(({ record }) => record.subject.kind === "overhead"));
  const untouched = before.filter(({ record }) => record.subject.id !== goalA);
  const bytes = untouched.map(({ text }) => text);
  const goalPath = join(root, ".gdd/goals", goalA, "goal.json");
  const goal = JSON.parse(readFileSync(goalPath, "utf8"));
  writeFileSync(goalPath, JSON.stringify({ ...goal, status: "accepted" }));
  const goalBytes = readFileSync(goalPath, "utf8");
  writeFileSync(path, transcript(15));
  writeFileSync(join(project, "duplicate.jsonl"), transcript(15));
  const args = ["usage", "backfill", "--goal", goalA, "--session-root", sessions, "--since", "2026-01-01"];
  const preview = gdd(root, [...args, "--dry-run"]);
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.deepEqual(preview.scope, { kind: "goal", id: goalA });
  assert.equal(preview.applied, false);
  assert.ok(preview.removed > 0);
  assert.ok(preview.mutations.written.every((item) => item.subject.id === goalA));
  assert.ok(preview.mutations.removed.every((item) => item.subject.id === goalA));
  for (const { name } of before) assert.ok(existsSync(join(root, ".gdd/usage", name)), "preview deletes nothing");
  const repaired = gdd(root, args);
  assert.equal(repaired.ok, true, JSON.stringify(repaired));
  assert.equal(repaired.applied, true);
  assert.deepEqual(repaired.mutations, preview.mutations);
  assert.equal(readFileSync(goalPath, "utf8"), goalBytes);
  untouched.forEach(({ name }, index) => assert.equal(readFileSync(join(root, ".gdd/usage", name), "utf8"), bytes[index]));
  assert.deepEqual(inputBySubject(root), { [goalA]: 15, [goalB]: 20, overhead: 30 });
  assert.equal(gdd(root, ["cost", "--goal", goalB]).worker_tokens.totals.read.input, 20);
  assert.equal(gdd(root, ["cost", "--goal", goalA]).worker_tokens.totals.read.input, 15);
  const repeat = gdd(root, args);
  assert.equal(repeat.written, 0);
  assert.equal(repeat.removed, 0);
  assert.equal(repeat.applied, false);
  assert.deepEqual(repeat.unknown, []);
  const noFiles = gdd(root, [...args.slice(0, -1), "2099-01-01"]);
  assert.deepEqual(noFiles.unknown.map((item) => item.goal_id), [goalA]);
  assert.deepEqual(noFiles.mutations, { written: [], removed: [] });
  assert.equal(noFiles.applied, false);
  const missing = gdd(root, [...args.slice(0, 2), "--goal", "absent", ...args.slice(4)]);
  assert.equal(missing.ok, false);
  const ambiguous = gdd(root, [...args.slice(0, 2), "--goal", "probe", ...args.slice(4)]);
  assert.equal(ambiguous.code, "ambiguous_id");
  assert.equal(gdd(root, ["usage", "backfill", "--goal", "--since", "2026-01-01", "--session-root", sessions]).ok, false);
});

// verifies: B-1567e544, B-0b44d963
test("goal-scoped backfill removes stale usage when a read worker has zero current attribution to the selected goal", () => {
  const { root, goalA, goalB } = fixture();
  logEvent(root, goalA, 2);
  logEvent(root, goalB, 4002);
  const sessions = realpathSync(fixtureDir("gdd-zero-backfill-"));
  const project = join(sessions, root.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(project, { recursive: true });
  const path = join(project, "shared.jsonl");
  const remaining = [
    assistant(4001, "b", { input_tokens: 20 }, [toolUse("b", "work")], root), toolResult(4003, "b"),
    assistant(8000, "overhead", { input_tokens: 30 }, undefined, root),
  ];
  writeFileSync(path, jsonl([
    assistant(1, "a", { input_tokens: 10 }, [toolUse("a", "work")], root), toolResult(3, "a"), ...remaining,
  ]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path]).ok, true);
  const unread = join(root, "unread.jsonl");
  writeFileSync(unread, jsonl([{ ...assistant(1, "unread", { input_tokens: 7 }, undefined, root), sessionId: "unread-worker" }]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", unread, "--goal", goalA]).ok, true);
  assert.equal(gdd(root, ["usage", "record", "--goal", goalA, "--provider", "claude", "--model", "reported-model", "--tokens", "input=5", "--started", at(1), "--ended", at(2)]).ok, true);
  const before = ledger(root);
  const stale = before.filter(({ record }) => record.subject.id === goalA && record.worker.session_id === "sess-1");
  assert.ok(stale.length > 0);
  const untouched = before.filter((item) => !stale.includes(item));
  assert.ok(untouched.some(({ record }) => record.subject.id === goalB));
  assert.ok(untouched.some(({ record }) => record.subject.kind === "overhead"));
  const goalPath = join(root, ".gdd/goals", goalA, "goal.json");
  const goal = JSON.parse(readFileSync(goalPath, "utf8"));
  writeFileSync(goalPath, JSON.stringify({ ...goal, status: "accepted" }));
  const goalBytes = readFileSync(goalPath, "utf8");
  writeFileSync(path, jsonl(remaining));
  writeFileSync(join(project, "duplicate.jsonl"), jsonl(remaining));
  const args = ["usage", "backfill", "--goal", goalA, "--session-root", sessions, "--since", "2026-01-01"];
  const preview = gdd(root, [...args, "--dry-run"]);
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.deepEqual(preview.scope, { kind: "goal", id: goalA });
  assert.equal(preview.files_read, 2);
  assert.equal(preview.removed, stale.length, "duplicate reads preview each removal only once");
  assert.equal(preview.written, 1);
  assert.equal(preview.applied, false);
  assert.deepEqual(preview.unknown.map((item) => item.goal_id), [goalA]);
  assert.deepEqual(preview.mutations.removed.map((item) => item.path).sort(), stale.map(({ name }) => `.gdd/usage/${name}`).sort());
  assert.deepEqual(ledger(root), before, "preview preserves all ledger bytes");
  const repaired = gdd(root, args);
  assert.equal(repaired.ok, true, JSON.stringify(repaired));
  assert.equal(repaired.applied, true);
  assert.equal(repaired.removed, stale.length);
  assert.equal(repaired.written, 1);
  assert.deepEqual(repaired.mutations, preview.mutations);
  assert.deepEqual(repaired.unknown, preview.unknown);
  assert.deepEqual(ledger(root).filter(({ record }) => !record.read_empty), untouched, "other subjects, reported usage and unread workers stay byte-for-byte intact");
  assert.equal(readFileSync(goalPath, "utf8"), goalBytes);
  const sheet = gdd(root, ["cost", "--goal", goalA]);
  assert.equal(sheet.worker_tokens.totals.read.input, 7, "cost excludes the removed worker's stale usage");
  assert.equal(sheet.worker_tokens.totals.reported.input, 5);
  const repeat = gdd(root, args);
  assert.equal(repeat.removed, 0);
  assert.equal(repeat.written, 0);
  assert.equal(repeat.applied, false);
});

// verifies: B-1567e544
test("usage backfill over a session root writes records marked backfilled, is a no-op the second time, skips another repository's sessions, and names each goal it found no session for as unknown", () => {
  const { root, goalA, goalB } = fixture();
  logEvent(root, goalA, 1);
  const sessions = realpathSync(fixtureDir("gdd-sessions-"));
  const project = join(sessions, root.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(join(project, "sess-1", "subagents"), { recursive: true });
  writeFileSync(join(project, "sess-1.jsonl"), jsonl([assistant(0, "c0", { input_tokens: 2 }, [toolUse("t", "x")], root), toolResult(2, "t")]));
  writeFileSync(join(project, "sess-1", "subagents", "agent-x.jsonl"), jsonl([{ ...assistant(1, "s1", { input_tokens: 4 }, [toolUse("g", "y")], root), agentId: "agent-x" }, toolResult(3, "g")]));
  const elsewhere = join(sessions, "-somewhere-else");
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere, "other.jsonl"), jsonl(claudeTranscript("/somewhere/else")));
  const codexRoot = join(sessions, "codex", "2026", "09", "29");
  mkdirSync(codexRoot, { recursive: true });
  writeFileSync(join(codexRoot, "rollout-x.jsonl"), jsonl([{ timestamp: at(0), type: "session_meta", payload: { id: "c", cwd: "/somewhere/else" } }]));
  const first = gdd(root, ["usage", "backfill", "--session-root", sessions, "--codex-root", join(sessions, "codex"), "--since", "2026-01-01"]);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.files_read, 2);
  assert.equal(first.other_repository, 2);
  assert.deepEqual(first.unknown.map((item) => item.goal_id), [goalB]);
  assert.ok(ledger(root).every(({ record }) => record.backfilled === true));
  assert.ok(ledger(root).some(({ record }) => record.subject.id === goalA && record.worker.agent_id === "agent-x"));
  const second = gdd(root, ["usage", "backfill", "--session-root", sessions, "--codex-root", join(sessions, "codex"), "--since", "2026-01-01"]);
  assert.equal(second.written, 0);
  assert.equal(second.already_present, first.written);
});

// verifies: B-0659cca8
test("blocked is read fail-safe: a plain sleep with listed checks joined by ; or &&, or a one-line while/until of them, is a wait; anything with shell syntax beyond that is work", () => {
  const { root, goalA } = fixture();
  const cases = [
    ["sleep 60", "blocked"],
    ["sleep 60; tail -5 out.log", "blocked"],
    ["sleep 10 && grep -c done status.txt && wc -l out.log", "blocked"],
    ["until [ -f done ]; do sleep 5; ls -la; done", "blocked"],
    ["while ! grep -q ok out; do sleep 20; done", "blocked"],
    ["while true; do sleep 1; done", "tool"],
    ["sleep 5 && ./gdd next", "tool"],
    ["sleep 5; grep -E 'done|failed' out.log", "tool"],
    ["sleep 5; tail log 2>&1", "tool"],
    ["sleep 5 | cat", "tool"],
    ["sleep $(cat n)", "tool"],
    ["timeout 300 bash -c 'until grep -q ok f; do sleep 5; done'", "tool"],
    ["nohup sleep 5", "tool"],
    ["sleep 5\ntail out.log", "tool"],
    ["tail -5 out.log", "tool"],
  ];
  const records = [];
  let second = 0;
  cases.forEach(([command], index) => {
    records.push(assistant(second, `w${index}`, { input_tokens: 1 }, [toolUse(`t${index}`, command)]));
    second += 10;
    records.push(toolResult(second, `t${index}`));
    second += 1;
  });
  const path = join(root, "waits.jsonl");
  writeFileSync(path, jsonl(records));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA]).ok, true);
  const [{ record }] = ledger(root);
  assert.equal(record.time_ms.blocked, cases.filter(([, cls]) => cls === "blocked").length * 10000);
  assert.equal(record.time_ms.tool, cases.filter(([, cls]) => cls === "tool").length * 10000);
});

// verifies: B-0659cca8
test("a JavaScript exec call mixing a wait with work is work; one that only waits is blocked", () => {
  const { root, goalA } = fixture();
  const codex = join(root, "rollout-mixed.jsonl");
  const call = (seconds, id, input) => ({ timestamp: at(seconds), type: "response_item", payload: { type: "custom_tool_call", name: "exec", call_id: id, input } });
  const output = (seconds, id) => ({ timestamp: at(seconds), type: "response_item", payload: { type: "custom_tool_call_output", call_id: id, output: ANSWER } });
  writeFileSync(codex, jsonl([
    { timestamp: at(0), type: "session_meta", payload: { id: "codex-mixed", cwd: "/nowhere" } },
    { timestamp: at(0), type: "turn_context", payload: { model: "gpt-x", effort: "high" } },
    call(1, "m1", 'await tools.wait({cell_id: 1}); await tools.exec_command({"cmd":"node --test"});'), output(11, "m1"),
    call(12, "m2", 'await tools.exec_command({"cmd":"sleep 5; tail -3 out.log"});'), output(22, "m2"),
    { timestamp: at(23), type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 1 } } } },
  ]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "codex", "--transcript", codex, "--goal", goalA]).ok, true);
  const [{ record }] = ledger(root);
  assert.equal(record.time_ms.blocked, 10000);
  assert.equal(record.time_ms.tool, 10000);
});

// verifies: B-0659cca8
test("the cost sheet says blocked time is a floor", () => {
  const { root, goalA } = fixture();
  const path = join(root, "floor.jsonl");
  writeFileSync(path, jsonl([assistant(0, "f0", { input_tokens: 1 }, [toolUse("a", "sleep 5")]), toolResult(5, "a")]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA]).ok, true);
  const sheet = gdd(root, ["cost", "--goal", goalA]);
  assert.equal(sheet.blocked.total_ms, 5000);
  assert.match(sheet.blocked.floor, /fail-safe/);
  assert.match(gdd(root, ["cost", "--goal", goalA, "--text"]).raw, /blocked\s+0h00m05s \(a floor: only plainly written waits count\)/);
});

// verifies: B-0659cca8, B-ee2499e2
test("no measured time disappears: two calls of one message placed with two goals keep their tool time, and time with no tokens of its own place is recorded there", () => {
  const { root, goalA, goalB } = fixture();
  logEvent(root, goalA, 3);
  logEvent(root, goalB, 4);
  const path = join(root, "two-calls.jsonl");
  writeFileSync(path, jsonl([
    assistant(0, "t0", { input_tokens: 10 }, [toolUse("a", "x"), toolUse("b", "y")]),
    toolResult(3.5, "a"),
    toolResult(9, "b"),
    turn(1810, "human"),
  ]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path]).ok, true);
  const records = ledger(root).map(({ record }) => record);
  const timeOf = (id) => records.filter((record) => record.subject.id === id).reduce((sum, record) => sum + Object.values(record.time_ms).reduce((a, b) => a + b, 0), 0);
  assert.equal(timeOf(goalA) + timeOf(goalB) + timeOf("overhead"), 1810000, "every interval from the first record to the last is recorded");
  assert.equal(timeOf("overhead"), 1801000, "the gap before the person's turn, beyond reach of any anchor, is overhead's, though overhead spent no tokens");
  assert.equal(records.find((record) => record.subject.id === goalA && record.split_ways === 2).tokens.input, 5);
});

// verifies: B-0659cca8
test("a record returning a wait's result beside a work result is work; a JavaScript exec whose cmd the reader cannot read is work", () => {
  const { root, goalA } = fixture();
  const path = join(root, "mixed-results.jsonl");
  writeFileSync(path, jsonl([
    assistant(0, "m0", { input_tokens: 1 }, [toolUse("w", "sleep 5"), toolUse("n", "node --test")]),
    { type: "user", timestamp: at(10), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "w", content: ANSWER }, { type: "tool_result", tool_use_id: "n", content: ANSWER }] } },
  ]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path, "--goal", goalA]).ok, true);
  assert.deepEqual(ledger(root)[0].record.time_ms, { tool: 10000 });
  const other = fixture();
  const codex = join(other.root, "rollout-partial.jsonl");
  writeFileSync(codex, jsonl([
    { timestamp: at(0), type: "session_meta", payload: { id: "codex-partial", cwd: "/nowhere" } },
    { timestamp: at(0), type: "turn_context", payload: { model: "gpt-x", effort: "high" } },
    { timestamp: at(1), type: "response_item", payload: { type: "custom_tool_call", name: "exec", call_id: "p1",
      input: 'await tools.exec_command({cmd:"sleep 5"}); const cmd = "node --test"; await tools.exec_command({cmd});' } },
    { timestamp: at(11), type: "response_item", payload: { type: "custom_tool_call_output", call_id: "p1", output: ANSWER } },
    { timestamp: at(12), type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 1 } } } },
  ]));
  assert.equal(gdd(other.root, ["usage", "read", "--provider", "codex", "--transcript", codex, "--goal", other.goalA]).ok, true);
  assert.equal(ledger(other.root)[0].record.time_ms.tool, 10000);
  assert.equal(ledger(other.root)[0].record.time_ms.blocked, undefined);
});

// verifies: B-ee2499e2
test("a message whose one call is placed with a goal and another never returns is split between the goal and unattributed, never absorbed", () => {
  const { root, goalA } = fixture();
  logEvent(root, goalA, 2);
  const path = join(root, "half.jsonl");
  writeFileSync(path, jsonl([assistant(1, "h1", { input_tokens: 100 }, [toolUse("a", "x"), toolUse("b", "y")]), toolResult(3, "a")]));
  assert.equal(gdd(root, ["usage", "read", "--provider", "claude", "--transcript", path]).ok, true);
  const bySubject = Object.fromEntries(ledger(root).map(({ record }) => [`${record.subject.kind}:${record.subject.id}`, record.tokens.input ?? 0]));
  assert.deepEqual(bySubject, { [`goal:${goalA}`]: 50, "unattributed:tool-call-without-result": 50 });
});

// verifies: B-0b44d963, B-1567e544
test("cost excludes stale whole-session attribution restored by a branch merge", () => {
  for (const overhead of [false, true]) {
    const { root, goalA, goalB } = fixture();
    const path = join(root, "merged.jsonl");
    writeFileSync(path, jsonl([assistant(1, "m", { input_tokens: 10 }, undefined, root)]));
    const args = ["usage", "read", "--provider", "claude", "--transcript", path];
    assert.equal(gdd(root, overhead ? args : [...args, "--goal", goalA], { now: "2026-01-02T10:00:00Z" }).ok, true);
    const old = ledger(root);
    assert.equal(gdd(root, [...args, "--goal", goalB], { now: "2026-01-02T10:01:00Z" }).ok, true);
    for (const { name, text } of old) writeFileSync(join(root, ".gdd/usage", name), text);
    assert.equal(gdd(root, ["cost", "--goal", goalB]).worker_tokens.totals.read.input, 10);
    assert.equal(gdd(root, ["cost", "--goal", goalA]).worker_tokens, null);
  }
});
