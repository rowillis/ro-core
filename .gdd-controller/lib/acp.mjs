// Process designer: Rodney Willis
// Dependency-free ACP v1 newline-delimited JSON-RPC 2.0 stdio client.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { StringDecoder } from "node:string_decoder";
import { fail, writeJsonAtomic } from "./core.mjs";
import { ACP_SESSION_ID_PATTERN, isPlainObject } from "./acp-adapters.mjs";
import { resolveAdapterOption } from "./platform.mjs";

// governs: B-bdadafc5, B-351761cb
const USAGE_COUNT_FIELDS = Object.freeze([
  ["inputTokens", "inputTokens"],
  ["outputTokens", "outputTokens"],
  ["cachedReadTokens", "cachedReadTokens"],
  ["cachedWriteTokens", "cachedWriteTokens"],
  ["thoughtTokens", "thoughtTokens"],
  ["totalTokens", "totalTokens"],
]);

/** Validate one NDJSON JSON-RPC 2.0 message from an ACP server against closed forms. */
// governs: B-bdadafc5, B-9eb0f797, B-6f8ed47f
export function parseAcpFrame(line) {
  if (typeof line !== "string") {
    fail("invalid_value", "ACP frame must be a string", { line });
  }
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch (error) {
    fail("invalid_value", `malformed ACP JSON-RPC frame: ${error.message}`, { line });
  }
  if (!isPlainObject(parsed) || parsed.jsonrpc !== "2.0") {
    fail("invalid_value", "ACP frame must be a JSON-RPC 2.0 object", { line });
  }
  const hasId = Object.hasOwn(parsed, "id") && parsed.id !== null && (typeof parsed.id === "number" || typeof parsed.id === "string");
  const hasMethod = typeof parsed.method === "string" && parsed.method.length > 0;
  const hasResult = Object.hasOwn(parsed, "result");
  const hasError = Object.hasOwn(parsed, "error");
  if (hasId && !hasMethod && (hasResult !== hasError)) {
    if (hasError && !isPlainObject(parsed.error)) {
      fail("invalid_value", "ACP JSON-RPC error payload must be an object", { line });
    }
    return { kind: "response", id: parsed.id, result: parsed.result, error: parsed.error };
  }
  if (hasId && hasMethod && !hasResult && !hasError) {
    if (parsed.params !== undefined && !isPlainObject(parsed.params)) {
      fail("invalid_value", "ACP JSON-RPC request params must be an object", { method: parsed.method });
    }
    return { kind: "request", id: parsed.id, method: parsed.method, params: parsed.params ?? {} };
  }
  if (!hasId && !Object.hasOwn(parsed, "id") && hasMethod && !hasResult && !hasError) {
    if (parsed.params !== undefined && !isPlainObject(parsed.params)) {
      fail("invalid_value", "ACP JSON-RPC notification params must be an object", { method: parsed.method });
    }
    return { kind: "notification", method: parsed.method, params: parsed.params ?? {} };
  }
  fail("invalid_value", "unrecognized ACP JSON-RPC 2.0 message form", { line });
}

/** Extract non-negative safe integer token counts from an ACP usage payload, else null. */
// governs: B-351761cb, B-0b44d963
export function normalizeAcpUsage(rawUsage) {
  if (!isPlainObject(rawUsage)) return null;
  const out = {};
  for (const [src, dst] of USAGE_COUNT_FIELDS) {
    const val = rawUsage[src];
    if (val === undefined || val === null) continue;
    if (!Number.isSafeInteger(val) || val < 0) return null;
    out[dst] = val;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** POSIX-shell-quote an argv array for --dry-run inspection lines. */
// governs: B-aa788c33, B-9eb0f797
export function formatShellCommand(words) {
  return words.map((word) => {
    const text = String(word);
    if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(text)) return text;
    return `'${text.replaceAll("'", "'\\''")}'`;
  }).join(" ");
}

// governs: B-bdadafc5
function extractTextFromUpdate(params) {
  const update = isPlainObject(params?.update) ? params.update : params;
  if (!isPlainObject(update)) return "";
  if (update.sessionUpdate !== "agent_message_chunk") return "";
  const content = update.content;
  if (typeof content === "string") return content;
  if (isPlainObject(content) && content.type === "text" && typeof content.text === "string") return content.text;
  if (Array.isArray(content)) {
    return content
      .filter((part) => isPlainObject(part) && part.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("");
  }
  return "";
}

// governs: B-bdadafc5, B-351761cb
function extractUsageFromUpdate(params) {
  const update = isPlainObject(params?.update) ? params.update : params;
  if (!isPlainObject(update)) return null;
  if (update.sessionUpdate === "usage_update") {
    return normalizeAcpUsage(update.usage ?? update);
  }
  return normalizeAcpUsage(update.usage);
}

// governs: B-bdadafc5, B-26ab1999, B-6f8ed47f
function killProcessGroup(child, platformAdapter, signal) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (platformAdapter.kind !== "win32" && typeof child.pid === "number" && child.pid > 0) {
      process.kill(-child.pid, signal);
      return;
    }
  } catch {
    // Fall through to direct child signal if the process group already exited.
  }
  try {
    child.kill(signal);
  } catch {
    // Child already exited.
  }
}

// governs: B-bdadafc5, B-26ab1999, B-6f8ed47f
async function teardownChild(
  child,
  platformAdapter,
  closeGraceMs,
  { termGraceMs = 1000, killGraceMs = 1000 } = {},
) {
  if (!child) return;
  try { child.stdin?.end(); } catch { /* stdin may already be closed */ }
  if (closeGraceMs > 0 && child.exitCode === null && child.signalCode === null) {
    await Promise.race([
      once(child, "exit").catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, closeGraceMs)),
    ]);
  }
  if (child.exitCode === null && child.signalCode === null) {
    killProcessGroup(child, platformAdapter, "SIGTERM");
    await Promise.race([
      once(child, "exit").catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, termGraceMs)),
    ]);
  }
  if (child.exitCode === null && child.signalCode === null) {
    killProcessGroup(child, platformAdapter, "SIGKILL");
    await Promise.race([
      once(child, "exit").catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, killGraceMs)),
    ]);
  }
}

/**
 * Execute one ACP v1 stdio turn (or render `--dry-run` invocation with zero writes/spawn).
 */
// governs: B-bdadafc5, B-9eb0f797, B-6f8ed47f, B-26ab1999, B-351761cb, B-e66944f0, B-dbffe079
export async function runAcpTurn({
  adapter,
  platformAdapter: rawPlatformAdapter,
  command,
  workspace,
  briefDir = "",
  prompt = "",
  model,
  reasoning = null,
  role,
  sandbox,
  controllerEnabled,
  metaFile = null,
  env = process.env,
  dryRun = false,
  runnerInvocation = null,
  onStdout = () => {},
  onStderr = () => {},
  spawnFn = spawn,
  closeGraceMs = 2000,
}) {
  const platformAdapter = resolveAdapterOption(rawPlatformAdapter ? { adapter: rawPlatformAdapter } : {});
  if (!adapter || typeof adapter.launchSpec !== "function") {
    fail("invalid_value", "runAcpTurn requires an ACP adapter", { adapter });
  }
  if (dryRun) {
    const spec = adapter.launchSpec({ command, workspace, briefDir, cliDirName: "<ephemeral>", role, sandbox, controllerEnabled, env, adapter: platformAdapter });
    const targetCmd = formatShellCommand([spec.file, ...spec.args]);
    const runnerCmd = Array.isArray(runnerInvocation) && runnerInvocation.length > 0 ? formatShellCommand(runnerInvocation) : null;
    const commandLine = runnerCmd ? `${runnerCmd}  # target: ${targetCmd}` : targetCmd;
    return { dryRun: true, file: spec.file, args: spec.args, targetCommandLine: targetCmd, commandLine };
  }

  const startedAt = new Date().toISOString();
  const isolation = adapter.prepareIsolation({ role, sandbox, controllerEnabled, env, adapter: platformAdapter });
  let child = null;
  let closing = false;
  let stdinError = null;
  let interruptedBySignal = null;
  let killTimer = null;
  const pending = new Map();
  let nextId = 1;
  let lineBuffer = "";
  const decoder = new StringDecoder("utf8");
  let collectedText = "";
  let latestUsage = null;
  let finalUsage = null;
  let sessionId = null;
  let resolvedModel = model;
  let resolvedReasoning = reasoning ?? null;
  let stopReason = null;
  let sidecarWrittenFinal = false;

  const persistSidecar = (finalStopReason, { strict = false } = {}) => {
    if (!metaFile || !sessionId) return;
    const payload = {
      protocol: "acp",
      provider: adapter.provider,
      sessionId,
      model: resolvedModel,
      reasoning: resolvedReasoning,
      stopReason: finalStopReason ?? null,
      usage: finalUsage ?? latestUsage ?? null,
      startedAt,
      endedAt: new Date().toISOString(),
    };
    if (strict) {
      writeJsonAtomic(metaFile, payload);
      return;
    }
    try {
      writeJsonAtomic(metaFile, payload);
    } catch {
      /* best effort when persisting during signal/error teardown */
    }
  };

  const failPending = (error) => {
    for (const [id, entry] of pending.entries()) {
      pending.delete(id);
      entry.reject(error);
    }
  };

  const onSignal = (sig) => {
    if (interruptedBySignal) return;
    interruptedBySignal = sig;
    persistSidecar(stopReason ?? "interrupted");
    try {
      killProcessGroup(child, platformAdapter, "SIGTERM");
    } catch {
      /* best effort */
    }
    killTimer = setTimeout(() => {
      try {
        killProcessGroup(child, platformAdapter, "SIGKILL");
      } catch {
        /* best effort */
      }
    }, 400);
    killTimer.unref?.();
    failPending(new Error(`ACP rung interrupted by ${sig}`));
  };
  const onSigterm = () => onSignal("SIGTERM");
  const onSigint = () => onSignal("SIGINT");
  process.once("SIGTERM", onSigterm);
  process.once("SIGINT", onSigint);

  const writeFrame = (payload) => {
    if (!child || !child.stdin || child.stdin.destroyed || child.stdin.writableEnded || stdinError) {
      throw stdinError ?? new Error("ACP stdin is closed");
    }
    child.stdin.write(`${JSON.stringify(payload)}\n`, (err) => {
      if (err) {
        stdinError = err;
        if (!closing) failPending(err);
      }
    });
  };

  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject, method });
    try {
      writeFrame({ jsonrpc: "2.0", id, method, params });
    } catch (error) {
      pending.delete(id);
      reject(error);
    }
  });

  const handleFrame = (frame) => {
    if (frame.kind === "response") {
      const entry = pending.get(frame.id);
      if (!entry) return;
      pending.delete(frame.id);
      if (frame.error) {
        const code = frame.error.code ?? "error";
        const err = new Error(`ACP ${entry.method} failed (${code}): ${frame.error.message ?? "JSON-RPC error"}`);
        err.rpcCode = frame.error.code;
        entry.reject(err);
      } else {
        entry.resolve(frame.result ?? {});
      }
      return;
    }
    if (frame.kind === "notification") {
      if (frame.method === "session/update") {
        const chunk = extractTextFromUpdate(frame.params);
        if (chunk) {
          collectedText += chunk;
          onStdout(chunk);
        }
        const chunkUsage = extractUsageFromUpdate(frame.params);
        if (chunkUsage) latestUsage = chunkUsage;
      }
      return;
    }
    if (frame.kind === "request") {
      if (frame.method === "session/request_permission") {
        let outcome;
        try {
          outcome = adapter.authorizePermission({ role, sandbox, controllerEnabled, request: frame.params });
        } catch {
          outcome = { outcome: { outcome: "cancelled" } };
        }
        try {
          writeFrame({ jsonrpc: "2.0", id: frame.id, result: outcome });
        } catch {
          /* child may have closed stdin before receiving permission reply */
        }
        return;
      }
      try {
        writeFrame({
          jsonrpc: "2.0",
          id: frame.id,
          error: { code: -32601, message: `Method not found: ${frame.method}` },
        });
      } catch {
        /* child may have closed stdin before receiving method-not-found reply */
      }
    }
  };

  try {
    const spec = adapter.launchSpec({
      command,
      workspace,
      briefDir,
      cliDirName: isolation.cliDirName,
      role,
      sandbox,
      controllerEnabled,
      env,
      adapter: platformAdapter,
    });
    child = spawnFn(spec.file, spec.args, spec.spawnOptions);

    child.stdin?.on("error", (err) => {
      stdinError = err;
      if (!closing) failPending(err);
    });

    child.stderr?.on("data", (chunk) => {
      onStderr(chunk.toString("utf8"));
    });

    child.stdout?.on("data", (chunk) => {
      lineBuffer += decoder.write(chunk);
      for (;;) {
        const idx = lineBuffer.indexOf("\n");
        if (idx === -1) break;
        const rawLine = lineBuffer.slice(0, idx).replace(/\r$/, "");
        lineBuffer = lineBuffer.slice(idx + 1);
        if (rawLine.trim().length === 0) continue;
        try {
          handleFrame(parseAcpFrame(rawLine));
        } catch (error) {
          failPending(error);
          try { child.stdout.destroy(); } catch { /* ignore */ }
          break;
        }
      }
    });

    child.stdout?.on("end", () => {
      const tail = (lineBuffer + decoder.end()).replace(/\r$/, "");
      lineBuffer = "";
      if (tail.trim().length > 0) {
        try {
          handleFrame(parseAcpFrame(tail));
        } catch (error) {
          failPending(error);
        }
      }
    });

    child.once("error", (error) => {
      failPending(error);
    });

    child.once("close", (code, signal) => {
      failPending(new Error(`ACP server exited early (code=${code ?? "null"}, signal=${signal ?? "null"})`));
    });

    const initResult = await rpc("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: { name: "gdd", version: "1.0.0" },
    });
    if (!isPlainObject(initResult) || initResult.protocolVersion !== 1) {
      fail("invalid_value", `unsupported ACP protocolVersion: ${String(initResult?.protocolVersion)}`, { protocolVersion: initResult?.protocolVersion ?? null });
    }

    const sessionResult = await rpc("session/new", { cwd: workspace, mcpServers: [] });
    if (!isPlainObject(sessionResult) || typeof sessionResult.sessionId !== "string" || !ACP_SESSION_ID_PATTERN.test(sessionResult.sessionId)) {
      fail("invalid_value", "ACP session/new returned missing or invalid sessionId", { sessionId: sessionResult?.sessionId ?? null });
    }
    sessionId = sessionResult.sessionId;

    const normalized = adapter.normalizeConfig({ model, reasoning, role, sandbox, controllerEnabled, session: sessionResult });
    resolvedModel = normalized.model;
    resolvedReasoning = normalized.reasoning;
    persistSidecar(null);
    for (const update of normalized.configUpdates) {
      await rpc("session/set_config_option", { sessionId, configId: update.configId, value: update.value });
    }
    if (normalized.modeUpdate) {
      await rpc("session/set_mode", { sessionId, modeId: normalized.modeUpdate });
    }

    const promptResult = await rpc("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: prompt }],
    });
    if (!isPlainObject(promptResult) || typeof promptResult.stopReason !== "string" || promptResult.stopReason.length === 0) {
      fail("invalid_value", "ACP session/prompt returned missing stopReason", { stopReason: promptResult?.stopReason ?? null });
    }
    stopReason = promptResult.stopReason;
    const directUsage = normalizeAcpUsage(promptResult.usage) ?? normalizeAcpUsage(promptResult._meta?.usage);
    finalUsage = directUsage ?? latestUsage;

    closing = true;
    const canClose = child.exitCode === null
      && child.signalCode === null
      && child.stdin
      && !child.stdin.destroyed
      && !child.stdin.writableEnded
      && !stdinError;
    if (canClose) {
      try {
        await Promise.race([
          rpc("session/close", { sessionId }),
          new Promise((resolve) => setTimeout(resolve, Math.min(closeGraceMs, 1000))),
        ]);
      } catch {
        // Some ACP servers exit on stdin close or return -32601 for session/close; teardown still completes cleanly.
      }
    }

    await teardownChild(child, platformAdapter, closeGraceMs);
    const exitCode = child.exitCode ?? 0;
    if (exitCode !== 0) {
      throw new Error(`ACP server exited with status ${exitCode}`);
    }

    persistSidecar(stopReason, { strict: true });
    sidecarWrittenFinal = true;
    const sidecar = {
      protocol: "acp",
      provider: adapter.provider,
      sessionId,
      model: resolvedModel,
      reasoning: resolvedReasoning,
      stopReason,
      usage: finalUsage ?? null,
      startedAt,
      endedAt: new Date().toISOString(),
    };
    return { dryRun: false, text: collectedText, sidecar };
  } finally {
    process.removeListener("SIGTERM", onSigterm);
    process.removeListener("SIGINT", onSigint);
    if (!sidecarWrittenFinal) {
      persistSidecar(stopReason ?? (interruptedBySignal ? "interrupted" : "error"));
    }
    await teardownChild(
      child,
      platformAdapter,
      interruptedBySignal ? 0 : Math.min(closeGraceMs, 500),
      interruptedBySignal ? { termGraceMs: 350, killGraceMs: 250 } : {},
    );
    if (killTimer) clearTimeout(killTimer);
    try { isolation.cleanup(); } catch { /* best effort */ }
  }
}
