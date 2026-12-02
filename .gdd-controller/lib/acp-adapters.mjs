// Process designer: Rodney Willis
// Flat injectable ACP v1 provider adapter registry and policy helpers.
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fail } from "./core.mjs";
import {
  ACP_CONFIG_OPTION_KEYS, ACP_READ_ONLY_PERMISSIONS, ACP_USAGE_READERS, ACP_WORKSPACE_WRITE_PERMISSIONS,
  API_KEY_ENV_PATTERN, PROVIDER_NAME_PATTERN, REASONING_LEVELS, resolveWindowsCommand,
} from "./models.mjs";
import { resolveAdapterOption } from "./platform.mjs";

// governs: B-bdadafc5, B-c304a7db, B-e66944f0
export const ACP_PROVIDERS = Object.freeze(["gemini", "grok", "copilot"]);
// governs: B-9eb0f797, B-6f8ed47f
export const ACP_ROLES = Object.freeze(["tasker", "coder", "planner", "advisor", "certifier"]);
// governs: B-9eb0f797, B-6f8ed47f
export const ACP_SANDBOXES = Object.freeze(["read-only", "workspace-write"]);
// governs: B-351761cb
export const ACP_SESSION_ID_PATTERN = /^[A-Za-z0-9._-]{1,200}$/;

// governs: B-9eb0f797, B-6f8ed47f
export const GEMINI_WRITE_DENY_TOOLS = Object.freeze([
  "write_file(*)",
  "edit_file(*)",
  "write_to_file(*)",
  "replace_file_content(*)",
  "multi_replace_file_content(*)",
  "sed_file(*)",
  "notebook_edit(*)",
  "notebook_execution(*)",
]);

// governs: B-9eb0f797
export const GEMINI_READ_COMMAND_ALLOWS = Object.freeze([
  "command(./gdd *)",
  "command(node .gdd-controller/gdd.mjs *)",
  "command(ls *)",
  "command(cat *)",
  "command(grep *)",
  "command(head *)",
  "command(tail *)",
  "command(wc *)",
]);

// governs: B-bdadafc5, B-9eb0f797
const ALLOWED_GIT_READ_SUBCOMMANDS = new Set([
  "diff",
  "log",
  "show",
  "status",
  "rev-parse",
  "ls-files",
  "grep",
  "cat-file",
  "merge-base",
  "blame",
]);

// governs: B-bdadafc5, B-9eb0f797
const ALLOWED_PLAIN_READ_COMMANDS = new Set([
  "ls",
  "cat",
  "grep",
  "head",
  "tail",
  "wc",
]);

// governs: B-bdadafc5, B-9eb0f797
const ALLOWED_CONTROLLER_COMMANDS = new Set([
  "./gdd",
  ".\\gdd",
  "gdd.cmd",
]);

// governs: B-bdadafc5, B-9eb0f797
const ALLOWED_NODE_CONTROLLER_SCRIPTS = new Set([
  ".gdd-controller/gdd.mjs",
  "./.gdd-controller/gdd.mjs",
  ".\\.gdd-controller\\gdd.mjs",
  ".gdd-controller\\gdd.mjs",
]);

// governs: B-bdadafc5, B-9eb0f797
const WIN_NODE_CONTROLLER_SCRIPTS = Object.freeze([
  ".\\.gdd-controller\\gdd.mjs",
  ".gdd-controller\\gdd.mjs",
]);

// governs: B-bdadafc5, B-9eb0f797
const UNQUOTED_SHELL_METACHARS = new Set([
  "&",
  ";",
  "|",
  "<",
  ">",
  "`",
  "$",
  "(",
  ")",
  "{",
  "}",
  "\\",
]);

// governs: B-bdadafc5, B-351761cb
export function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// governs: B-bdadafc5
function nonEmptyString(value, field) {
  if (typeof value !== "string" || value.trim().length === 0) {
    fail("invalid_value", `${field} must be a non-empty string`, { field, value: value ?? null });
  }
  return value;
}

// governs: B-bdadafc5, B-09631020
function stripTrailingSeparators(value) {
  let out = String(value);
  while (out.length > 1 && (out.endsWith("/") || out.endsWith("\\"))) {
    if (/^[A-Za-z]:[\\/]$/.test(out)) break;
    out = out.slice(0, -1);
  }
  return out;
}

/**
 * Resolve `<home>` consistently across isolated ACP CLI dirs and session-root scans
 * (`HOME`, case-folded `USERPROFILE` on win32, then `os.homedir()`).
 */
// governs: B-351761cb, B-09631020, B-e66944f0
export function resolveUserHome(env = process.env, options = {}) {
  const adapter = resolveAdapterOption(options);
  if (env === null || typeof env !== "object" || Array.isArray(env)) {
    fail("invalid_value", "resolveUserHome expects an environment object", { env });
  }
  const fromHome = adapter.envLookup(env, "HOME");
  if (typeof fromHome === "string" && fromHome.trim().length > 0) return fromHome;
  const fromProfile = adapter.envLookup(env, "USERPROFILE");
  if (typeof fromProfile === "string" && fromProfile.trim().length > 0) return fromProfile;
  const osHome = homedir();
  return typeof osHome === "string" && osHome.trim().length > 0 ? osHome : null;
}

// governs: B-c6d58b95, B-bdadafc5
function parseAcpEnvDescription(value) {
  if (!isPlainObject(value) || value.protocol !== "acp") {
    fail("invalid_value", "GDD_ACP_DESC_JSON must describe a protocol: \"acp\" provider", { field: "GDD_ACP_DESC_JSON" });
  }
  const allowedKeys = new Set(["protocol", "command", "args", "permissions", "config_options", "usage", "api_key_env"]);
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      fail("invalid_value", `GDD_ACP_DESC_JSON contains unexpected key ${key}`, { field: "GDD_ACP_DESC_JSON", key });
    }
  }
  const command = nonEmptyString(value.command, "GDD_ACP_DESC_JSON.command");
  if (!isPlainObject(value.permissions)) {
    fail("invalid_value", "GDD_ACP_DESC_JSON.permissions must be a plain object", { field: "GDD_ACP_DESC_JSON.permissions" });
  }
  const { read_only: ro, workspace_write: ww, ...extraPerms } = value.permissions;
  if (Object.keys(extraPerms).length > 0) {
    fail("invalid_value", "GDD_ACP_DESC_JSON.permissions contains unexpected keys", { field: "GDD_ACP_DESC_JSON.permissions" });
  }
  if (ro !== null && !ACP_READ_ONLY_PERMISSIONS.includes(ro)) {
    fail("invalid_value", "GDD_ACP_DESC_JSON.permissions.read_only is invalid", { field: "GDD_ACP_DESC_JSON.permissions.read_only", value: ro ?? null });
  }
  if (!ACP_WORKSPACE_WRITE_PERMISSIONS.includes(ww)) {
    fail("invalid_value", "GDD_ACP_DESC_JSON.permissions.workspace_write is invalid", { field: "GDD_ACP_DESC_JSON.permissions.workspace_write", value: ww ?? null });
  }
  if (!ACP_USAGE_READERS.includes(value.usage)) {
    fail("invalid_value", "GDD_ACP_DESC_JSON.usage is invalid", { field: "GDD_ACP_DESC_JSON.usage", value: value.usage ?? null });
  }
  let args = [];
  if (Object.hasOwn(value, "args")) {
    if (!Array.isArray(value.args) || !value.args.every((item) => typeof item === "string" && item.length > 0 && !/[\0\r\n]/.test(item))) {
      fail("invalid_value", "GDD_ACP_DESC_JSON.args must be non-empty strings", { field: "GDD_ACP_DESC_JSON.args" });
    }
    args = [...value.args];
  }
  let configOptions = {};
  if (Object.hasOwn(value, "config_options")) {
    if (!isPlainObject(value.config_options)) {
      fail("invalid_value", "GDD_ACP_DESC_JSON.config_options must be an object", { field: "GDD_ACP_DESC_JSON.config_options" });
    }
    for (const key of Object.keys(value.config_options)) {
      if (!ACP_CONFIG_OPTION_KEYS.includes(key)) {
        fail("invalid_value", `GDD_ACP_DESC_JSON.config_options contains unexpected key ${key}`, { field: "GDD_ACP_DESC_JSON.config_options", key });
      }
      const val = value.config_options[key];
      if (val !== null && (typeof val !== "string" || val.length === 0 || /[\0\r\n]/.test(val))) {
        fail("invalid_value", `GDD_ACP_DESC_JSON.config_options.${key} must be null or a non-empty string`, { field: `GDD_ACP_DESC_JSON.config_options.${key}` });
      }
      configOptions[key] = val;
    }
  }
  let apiKeyEnv;
  if (Object.hasOwn(value, "api_key_env") && value.api_key_env !== null) {
    if (typeof value.api_key_env !== "string" || !API_KEY_ENV_PATTERN.test(value.api_key_env)) {
      fail("invalid_value", `GDD_ACP_DESC_JSON.api_key_env must match ${API_KEY_ENV_PATTERN}`, { field: "GDD_ACP_DESC_JSON.api_key_env" });
    }
    apiKeyEnv = value.api_key_env;
  }
  return {
    protocol: "acp",
    command,
    args,
    permissions: { read_only: ro, workspace_write: ww },
    config_options: configOptions,
    usage: value.usage,
    ...(apiKeyEnv ? { api_key_env: apiKeyEnv } : {}),
  };
}

/**
 * Read and validate all `GDD_ACP_*` runtime environment variables inside `lib/`
 * so `contract.mjs` `environmentReads()` discovers every variable directly
 * while `scripts/acp-rung.mjs` remains a thin CLI wrapper reading none itself.
 */
// governs: B-6d9a97d6, B-9eb0f797, B-6f8ed47f, B-c6d58b95
export function readAcpRungEnv(env = null, options = {}) {
  if (env !== null && (typeof env !== "object" || Array.isArray(env))) {
    fail("invalid_value", "readAcpRungEnv expects a plain environment object or null", { env });
  }
  const { dryRun = false } = options;
  const raw = env === null ? {
    GDD_ACP_PROVIDER: process.env.GDD_ACP_PROVIDER,
    GDD_ACP_COMMAND: process.env.GDD_ACP_COMMAND,
    GDD_ACP_MODEL: process.env.GDD_ACP_MODEL,
    GDD_ACP_REASONING: process.env.GDD_ACP_REASONING,
    GDD_ACP_ROLE: process.env.GDD_ACP_ROLE,
    GDD_ACP_SANDBOX: process.env.GDD_ACP_SANDBOX,
    GDD_ACP_CONTROLLER: process.env.GDD_ACP_CONTROLLER,
    GDD_ACP_WORKSPACE: process.env.GDD_ACP_WORKSPACE,
    GDD_ACP_BRIEF_DIR: process.env.GDD_ACP_BRIEF_DIR,
    GDD_ACP_PROMPT_FILE: process.env.GDD_ACP_PROMPT_FILE,
    GDD_ACP_META_FILE: process.env.GDD_ACP_META_FILE,
    GDD_ACP_DESC_JSON: process.env.GDD_ACP_DESC_JSON,
  } : env;
  const descJsonRaw = raw.GDD_ACP_DESC_JSON === undefined || raw.GDD_ACP_DESC_JSON === null ? "" : String(raw.GDD_ACP_DESC_JSON).trim();
  let description = null;
  if (descJsonRaw) {
    let parsed;
    try {
      parsed = JSON.parse(descJsonRaw);
    } catch (error) {
      fail("invalid_value", `GDD_ACP_DESC_JSON is not valid JSON: ${error.message}`, { field: "GDD_ACP_DESC_JSON" });
    }
    description = parseAcpEnvDescription(parsed);
  }
  const provider = String(raw.GDD_ACP_PROVIDER ?? "");
  if (description ? !PROVIDER_NAME_PATTERN.test(provider) : !ACP_PROVIDERS.includes(provider)) {
    fail("invalid_value", `unsupported GDD_ACP_PROVIDER: ${provider || "(empty)"}`, { field: "GDD_ACP_PROVIDER", provider });
  }
  const role = String(raw.GDD_ACP_ROLE ?? "");
  if (!ACP_ROLES.includes(role)) {
    fail("invalid_value", `unsupported GDD_ACP_ROLE: ${role || "(empty)"}`, { field: "GDD_ACP_ROLE", role });
  }
  const sandbox = String(raw.GDD_ACP_SANDBOX ?? "");
  if (!ACP_SANDBOXES.includes(sandbox)) {
    fail("invalid_value", `unsupported GDD_ACP_SANDBOX: ${sandbox || "(empty)"}`, { field: "GDD_ACP_SANDBOX", sandbox });
  }
  const controllerRaw = raw.GDD_ACP_CONTROLLER === undefined || raw.GDD_ACP_CONTROLLER === null ? "" : String(raw.GDD_ACP_CONTROLLER);
  if (controllerRaw !== "" && controllerRaw !== "1") {
    fail("invalid_value", `GDD_ACP_CONTROLLER must be "" or "1": ${controllerRaw}`, { field: "GDD_ACP_CONTROLLER", value: controllerRaw });
  }
  const controllerEnabled = controllerRaw === "1";
  const command = nonEmptyString(raw.GDD_ACP_COMMAND, "GDD_ACP_COMMAND");
  const model = nonEmptyString(raw.GDD_ACP_MODEL, "GDD_ACP_MODEL");
  const workspace = nonEmptyString(raw.GDD_ACP_WORKSPACE, "GDD_ACP_WORKSPACE");
  const reasoningRaw = raw.GDD_ACP_REASONING === undefined || raw.GDD_ACP_REASONING === null ? "" : String(raw.GDD_ACP_REASONING).trim();
  const briefDirRaw = raw.GDD_ACP_BRIEF_DIR === undefined || raw.GDD_ACP_BRIEF_DIR === null ? "" : String(raw.GDD_ACP_BRIEF_DIR).trim();
  const promptFileRaw = raw.GDD_ACP_PROMPT_FILE === undefined || raw.GDD_ACP_PROMPT_FILE === null ? "" : String(raw.GDD_ACP_PROMPT_FILE).trim();
  const metaFileRaw = raw.GDD_ACP_META_FILE === undefined || raw.GDD_ACP_META_FILE === null ? "" : String(raw.GDD_ACP_META_FILE).trim();
  if (!dryRun && !promptFileRaw) {
    fail("invalid_value", "GDD_ACP_PROMPT_FILE must be a non-empty path", { field: "GDD_ACP_PROMPT_FILE" });
  }
  return {
    provider,
    description,
    command,
    model,
    reasoning: reasoningRaw || null,
    role,
    sandbox,
    controllerEnabled,
    workspace,
    briefDir: briefDirRaw || null,
    promptFile: promptFileRaw || null,
    metaFile: metaFileRaw || null,
  };
}

/**
 * Closed non-expanding tokenizer for read-only controller shell checks.
 * Accepts whitespace-separated tokens, single-quoted `'...'` literals,
 * double-quoted `"..."` literals with zero `$`, backtick, or `\` escapes inside,
 * and an exact leading Windows `.\gdd` token. Rejects control chars, metacharacters,
 * unclosed quotes, and anything unrecognized.
 */
// governs: B-9eb0f797, B-09631020
export function tokenizeSafeCommand(commandText) {
  if (typeof commandText !== "string" || /[\r\n\0]/.test(commandText)) return null;
  const n = commandText.length;
  const tokens = [];
  let i = 0;
  while (i < n) {
    while (i < n && (commandText[i] === " " || commandText[i] === "\t")) i += 1;
    if (i >= n) break;
    if (
      tokens.length === 0
      && commandText.startsWith(".\\gdd", i)
      && (i + 5 === n || commandText[i + 5] === " " || commandText[i + 5] === "\t")
    ) {
      tokens.push(".\\gdd");
      i += 5;
      continue;
    }
    if (tokens.length === 1 && tokens[0] === "node") {
      const matchedWinScript = WIN_NODE_CONTROLLER_SCRIPTS.find(
        (cand) => commandText.startsWith(cand, i)
          && (i + cand.length === n || commandText[i + cand.length] === " " || commandText[i + cand.length] === "\t"),
      );
      if (matchedWinScript) {
        tokens.push(matchedWinScript);
        i += matchedWinScript.length;
        continue;
      }
    }
    let current = "";
    while (i < n && commandText[i] !== " " && commandText[i] !== "\t") {
      const ch = commandText[i];
      if (ch === "'") {
        i += 1;
        const start = i;
        while (i < n && commandText[i] !== "'") i += 1;
        if (i >= n) return null;
        current += commandText.slice(start, i);
        i += 1;
      } else if (ch === "\"") {
        i += 1;
        const start = i;
        while (i < n && commandText[i] !== "\"") {
          const inner = commandText[i];
          if (inner === "$" || inner === "`" || inner === "\\") return null;
          i += 1;
        }
        if (i >= n) return null;
        current += commandText.slice(start, i);
        i += 1;
      } else if (UNQUOTED_SHELL_METACHARS.has(ch)) {
        return null;
      } else {
        current += ch;
        i += 1;
      }
    }
    tokens.push(current);
  }
  return tokens.length > 0 ? tokens : null;
}

/** Closed table of blocked git long options with their minimum accepted prefix lengths. */
// governs: B-bdadafc5, B-9eb0f797
const BLOCKED_GIT_LONG_OPTIONS = Object.freeze([
  ["--open-files-in-pager", 3], // --o, --op, --open, --open-files-in-pa, ...
  ["--output", 3],              // --o, --ou, --out, --outp, --output
  ["--config-env", 4],          // --co, --con, --conf, --config-env
  ["--ext-diff", 5],            // --ext, --ext-, --ext-diff
  ["--textconv", 7],            // --textc, --textco, --textconv
  ["--exec-path", 4],           // --ex, --exe, --exec, --exec-path
]);

/** Subcommand-specific blocked git long options with their unambiguous minimum prefix lengths. */
// governs: B-bdadafc5, B-9eb0f797
const BLOCKED_GIT_SUBCOMMAND_LONG_OPTIONS = Object.freeze({
  "cat-file": Object.freeze([
    ["--textconv", 3], // --t, --te, --tex, --text, --textc, ..., --textconv
    ["--filters", 4],  // --fi, --fil, --filt, --filte, --filter, --filters
  ]),
});

/** Reject git read flags that write arbitrary files, run pagers/ext-diff, or alter config. */
// governs: B-bdadafc5, B-9eb0f797
function hasBlockedGitFlag(subcommand, args) {
  const subcommandBlocked = BLOCKED_GIT_SUBCOMMAND_LONG_OPTIONS[subcommand] || [];
  return args.some((arg) => {
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const opt = eq === -1 ? arg : arg.slice(0, eq);
      return (
        BLOCKED_GIT_LONG_OPTIONS.some(([full, minLen]) => opt.length >= minLen && full.startsWith(opt))
        || subcommandBlocked.some(([full, minLen]) => opt.length >= minLen && full.startsWith(opt))
      );
    }
    if (arg.length >= 2 && arg[0] === "-") {
      if (arg.startsWith("-c") || arg.startsWith("-O")) return true;
      if (subcommand === "grep" && arg.slice(1).includes("O")) return true;
    }
    return false;
  });
}

/** Exact token-boundary check for read-only controller `execute` permission requests. */
// governs: B-9eb0f797, B-09631020
export function isAllowedReadOnlyCommand(commandOrTokens) {
  const tokens = Array.isArray(commandOrTokens)
    ? (commandOrTokens.length > 0 && commandOrTokens.every((t) => typeof t === "string" && t.length > 0 && !/[\0\r\n]/.test(t)) ? commandOrTokens : null)
    : tokenizeSafeCommand(commandOrTokens);
  if (!tokens || tokens.length === 0) return false;
  const head = tokens[0];
  if (ALLOWED_CONTROLLER_COMMANDS.has(head)) return true;
  if (head === "node") return tokens.length >= 2 && ALLOWED_NODE_CONTROLLER_SCRIPTS.has(tokens[1]);
  if (head === "git") return tokens.length >= 2 && ALLOWED_GIT_READ_SUBCOMMANDS.has(tokens[1]) && !hasBlockedGitFlag(tokens[1], tokens.slice(2));
  return ALLOWED_PLAIN_READ_COMMANDS.has(head);
}

/** Select the first valid optionId matching preferred kinds, or null. */
// governs: B-9eb0f797, B-6f8ed47f
export function pickPermissionOption(options, preferredKinds) {
  if (!Array.isArray(options) || !Array.isArray(preferredKinds)) return null;
  for (const kind of preferredKinds) {
    const found = options.find((opt) => (
      isPlainObject(opt)
      && opt.kind === kind
      && typeof opt.optionId === "string"
      && opt.optionId.length > 0
    ));
    if (found) return { outcome: { outcome: "selected", optionId: found.optionId } };
  }
  return null;
}

// governs: B-bdadafc5, B-9eb0f797, B-6f8ed47f
function normalizeGeminiConfig({ model, reasoning, sandbox, controllerEnabled, session }) {
  const mode = sandbox === "workspace-write" ? "accept-edits" : controllerEnabled ? "default" : "plan";
  const modelOption = Array.isArray(session?.configOptions)
    ? session.configOptions.find((opt) => isPlainObject(opt) && opt.id === "model")
    : null;
  const advertisedValues = new Set(
    Array.isArray(modelOption?.options)
      ? modelOption.options.map((opt) => (isPlainObject(opt) ? opt.value : null)).filter((val) => typeof val === "string")
      : [],
  );
  let resolvedModel = model;
  let resolvedReasoning = reasoning || null;
  if (advertisedValues.size > 0) {
    if (!advertisedValues.has(model)) {
      const match = /^(.+)-(low|medium|high|xhigh|max)$/.exec(model);
      if (match && advertisedValues.has(match[1])) {
        resolvedModel = match[1];
        if (!resolvedReasoning) resolvedReasoning = match[2];
      }
    }
  } else {
    const match = /^(.+)-(low|medium|high|xhigh|max)$/.exec(model);
    if (match && match[1].startsWith("gemini-")) {
      resolvedModel = match[1];
      if (!resolvedReasoning) resolvedReasoning = match[2];
    }
  }
  const configUpdates = [{ configId: "model", value: resolvedModel }];
  if (resolvedReasoning) configUpdates.push({ configId: "thought_level", value: resolvedReasoning });
  configUpdates.push({ configId: "mode", value: mode });
  return { model: resolvedModel, reasoning: resolvedReasoning, mode, configUpdates };
}

// governs: B-bdadafc5, B-9eb0f797, B-6f8ed47f
function buildGeminiSettings({ sandbox, controllerEnabled }) {
  if (sandbox === "workspace-write") {
    return { toolPermission: "proceed-in-sandbox", permissions: { allow: ["command(*)"] } };
  }
  if (controllerEnabled) {
    return {
      toolPermission: "proceed-in-sandbox",
      permissions: {
        allow: [...GEMINI_READ_COMMAND_ALLOWS],
        deny: [...GEMINI_WRITE_DENY_TOOLS],
      },
    };
  }
  return {
    toolPermission: "proceed-in-sandbox",
    permissions: {
      deny: [...GEMINI_WRITE_DENY_TOOLS, "command(*)"],
    },
  };
}

// governs: B-bdadafc5, B-9eb0f797, B-6f8ed47f, B-c6d58b95
function extractStandardCommand(rawInput) {
  if (!isPlainObject(rawInput)) return null;
  if (typeof rawInput.CommandLine === "string" && rawInput.CommandLine.length > 0) return rawInput.CommandLine;
  if (Array.isArray(rawInput.command)) {
    const valid = rawInput.command.length > 0 && rawInput.command.every((t) => typeof t === "string" && t.length > 0 && !/[\0\r\n]/.test(t));
    return valid ? [...rawInput.command] : null;
  }
  if (typeof rawInput.command === "string" && rawInput.command.length > 0) {
    if (Object.hasOwn(rawInput, "args")) {
      if (!Array.isArray(rawInput.args) || !rawInput.args.every((t) => typeof t === "string" && !/[\0\r\n]/.test(t))) return null;
      return [rawInput.command, ...rawInput.args];
    }
    return rawInput.command;
  }
  if (typeof rawInput.cmd === "string" && rawInput.cmd.length > 0) return rawInput.cmd;
  return null;
}

// governs: B-bdadafc5, B-9eb0f797, B-6f8ed47f, B-c6d58b95
function authorizeRolePermission({ extract, sandbox, controllerEnabled, allowAllWorkspaceWrite = false, request }) {
  if (!ACP_SANDBOXES.includes(sandbox)) {
    fail("invalid_value", `invalid ACP permission sandbox: ${String(sandbox)}`, { sandbox });
  }
  const opts = request?.options;
  const reject = () => pickPermissionOption(opts, ["reject_once", "reject_always"]) ?? { outcome: { outcome: "cancelled" } };
  const allow = () => pickPermissionOption(opts, ["allow_once", "allow_always"]) ?? reject();
  if (sandbox === "read-only" && !controllerEnabled) {
    return reject();
  }
  const toolCall = isPlainObject(request?.toolCall) ? request.toolCall : null;
  const kind = toolCall?.kind;
  if (sandbox === "read-only" && controllerEnabled) {
    if (kind === "read" || kind === "search") return allow();
    if (kind === "execute") {
      const cmd = extract(toolCall?.rawInput);
      return cmd && isAllowedReadOnlyCommand(cmd) ? allow() : reject();
    }
    return reject();
  }
  if (allowAllWorkspaceWrite && toolCall && typeof kind === "string" && kind.length > 0) {
    return allow();
  }
  if (kind === "read" || kind === "search" || kind === "edit" || kind === "execute") {
    return allow();
  }
  return reject();
}

// governs: B-e66944f0, B-bdadafc5, B-c304a7db, B-c6d58b95
function buildStandardLaunchSpec({ command, extraArgs = [], workspace, env = process.env, adapter, isFile, readHead, hostAdapter }) {
  const boundAdapter = resolveAdapterOption({ adapter });
  const cmdName = nonEmptyString(command, "command");
  const ws = nonEmptyString(workspace, "workspace");
  const resolveOpts = {
    adapter: boundAdapter,
    ...(isFile !== undefined ? { isFile } : {}),
    ...(readHead !== undefined ? { readHead } : {}),
    ...(hostAdapter !== undefined ? { hostAdapter } : {}),
  };
  let resolved;
  let spawnArgs;
  if (cmdName === "gh copilot") {
    resolved = resolveWindowsCommand("gh", env, resolveOpts);
    spawnArgs = [...resolved.prefix, "copilot", ...extraArgs];
  } else {
    resolved = resolveWindowsCommand(cmdName, env, resolveOpts);
    spawnArgs = [...resolved.prefix, ...extraArgs];
  }
  const spawnOptions = boundAdapter.detachedSpawnOptions({
    cwd: ws,
    stdio: ["pipe", "pipe", "pipe"],
    env: boundAdapter.shellEnv(env),
    detached: true,
  });
  return { file: resolved.file, args: spawnArgs, spawnOptions };
}

// governs: B-bdadafc5, B-c6d58b95
function resolveAdvertisedValue(option, candidates) {
  if (!option || !Array.isArray(option.options) || option.options.length === 0) return null;
  const values = option.options.map((opt) => (isPlainObject(opt) ? opt.value : typeof opt === "string" ? opt : null)).filter((val) => typeof val === "string");
  return candidates.find((candidate) => values.includes(candidate)) ?? null;
}

// governs: B-bdadafc5, B-c6d58b95
function resolveModeSelection({ session, modeConfigId = "mode", candidates = [], fallbackValue = null }) {
  if (modeConfigId === null) return { configUpdate: null, modeUpdate: null, mode: null };
  const configOptions = Array.isArray(session?.configOptions) ? session.configOptions : null;
  const modeOption = configOptions ? configOptions.find((opt) => isPlainObject(opt) && opt.id === modeConfigId) : null;
  if (modeOption) {
    const matched = resolveAdvertisedValue(modeOption, candidates);
    const chosen = matched ?? (Array.isArray(modeOption.options) && modeOption.options.length > 0 ? null : fallbackValue);
    return chosen ? { configUpdate: { configId: modeConfigId, value: chosen }, modeUpdate: null, mode: chosen } : { configUpdate: null, modeUpdate: null, mode: null };
  }
  const availableModes = Array.isArray(session?.modes?.availableModes) ? session.modes.availableModes : null;
  if (availableModes && availableModes.length > 0) {
    const modeIds = availableModes.map((item) => (isPlainObject(item) ? (item.id ?? item.value ?? null) : typeof item === "string" ? item : null)).filter((val) => typeof val === "string");
    const chosen = candidates.find((candidate) => modeIds.includes(candidate)) ?? null;
    return chosen ? { configUpdate: null, modeUpdate: chosen, mode: chosen } : { configUpdate: null, modeUpdate: null, mode: null };
  }
  if (!configOptions && fallbackValue) {
    return { configUpdate: { configId: modeConfigId, value: fallbackValue }, modeUpdate: null, mode: fallbackValue };
  }
  return { configUpdate: null, modeUpdate: null, mode: null };
}

/**
 * Create a frozen ACP adapter for a described `protocol: "acp"` provider.
 */
// governs: B-c6d58b95, B-e66944f0, B-9eb0f797, B-6f8ed47f, B-dbffe079
export function createDescribedAcpAdapter(providerName, description, options = {}) {
  if (!isPlainObject(options)) {
    fail("invalid_value", "createDescribedAcpAdapter options must be a plain object", { options });
  }
  const platformAdapter = resolveAdapterOption(options);
  const provider = nonEmptyString(providerName, "provider");
  const desc = parseAcpEnvDescription(description);
  const allowAllWorkspaceWrite = desc.permissions.workspace_write === "allow-all";
  return Object.freeze({
    provider,
    prepareIsolation({ sandbox, controllerEnabled } = {}) {
      if (!ACP_SANDBOXES.includes(sandbox)) {
        fail("invalid_value", `invalid ACP isolation sandbox: ${String(sandbox)}`, { sandbox });
      }
      if (typeof controllerEnabled !== "boolean") {
        fail("invalid_value", "controllerEnabled must be a boolean", { controllerEnabled });
      }
      return { cliDirName: null, isolatedDir: null, settingsPath: null, settings: null, cleanup() {} };
    },
    launchSpec({ command = desc.command, workspace, env = process.env, adapter = platformAdapter, isFile, readHead, hostAdapter } = {}) {
      return buildStandardLaunchSpec({ command, extraArgs: desc.args, workspace, env, adapter, isFile, readHead, hostAdapter });
    },
    normalizeConfig({ model, reasoning, role = null, sandbox, controllerEnabled, session }) {
      const cfgOpts = desc.config_options || {};
      const advertised = Array.isArray(session?.configOptions) ? session.configOptions : null;
      const configUpdates = [];
      const modelConfigId = Object.hasOwn(cfgOpts, "model") ? cfgOpts.model : "model";
      if (modelConfigId !== null && (!advertised || Object.hasOwn(cfgOpts, "model") || advertised.some((opt) => isPlainObject(opt) && opt.id === modelConfigId))) {
        configUpdates.push({ configId: modelConfigId, value: model });
      }
      const reasoningVal = reasoning || null;
      if (reasoningVal) {
        const reasoningConfigId = Object.hasOwn(cfgOpts, "reasoning")
          ? cfgOpts.reasoning
          : (advertised?.find((opt) => isPlainObject(opt) && ["reasoning_effort", "thought_level", "reasoning"].includes(opt.id))?.id ?? null);
        if (reasoningConfigId) {
          configUpdates.push({ configId: reasoningConfigId, value: reasoningVal });
        }
      }
      const modeConfigId = Object.hasOwn(cfgOpts, "mode") ? cfgOpts.mode : "mode";
      const isCertifier = sandbox === "read-only" && !controllerEnabled;
      let candidates = [];
      let fallbackValue = null;
      if (isCertifier) {
        if (desc.permissions.read_only === "plan") {
          candidates = ["plan"];
          fallbackValue = "plan";
        }
      } else if (sandbox === "read-only" && controllerEnabled) {
        if (desc.permissions.read_only === "plan") {
          candidates = ["default", "plan"];
          fallbackValue = "default";
        } else if (desc.permissions.read_only === "deny-all") {
          candidates = ["default"];
          fallbackValue = "default";
        }
      } else if (sandbox === "workspace-write") {
        if (desc.permissions.workspace_write === "accept-edits") {
          candidates = ["accept-edits", "acceptEdits"];
          fallbackValue = "accept-edits";
        } else if (desc.permissions.workspace_write === "allow-all") {
          candidates = ["auto", "allow-all", "allowAll"];
          fallbackValue = null;
        }
      }
      const modeSelection = resolveModeSelection({ session, modeConfigId, candidates, fallbackValue });
      if (modeSelection.configUpdate) configUpdates.push(modeSelection.configUpdate);
      return {
        model,
        reasoning: reasoningVal,
        mode: modeSelection.mode,
        configUpdates,
        modeUpdate: modeSelection.modeUpdate,
      };
    },
    extractCommand: extractStandardCommand,
    authorizePermission({ role = null, sandbox, controllerEnabled, request }) {
      return authorizeRolePermission({
        extract: extractStandardCommand,
        role,
        sandbox,
        controllerEnabled,
        allowAllWorkspaceWrite,
        request,
      });
    },
  });
}

/**
 * Create a frozen ACP provider adapter validated upfront against the injected platform adapter.
 */
// governs: B-e66944f0, B-9eb0f797, B-6f8ed47f, B-09631020, B-bdadafc5, B-c6d58b95
export function createAcpAdapter(provider, options = {}) {
  if (!isPlainObject(options)) {
    fail("invalid_value", "createAcpAdapter options must be a plain object", { options });
  }
  const platformAdapter = resolveAdapterOption(options);
  if (isPlainObject(provider)) {
    const providerName = typeof options.provider === "string" && options.provider ? options.provider : "described-acp";
    return createDescribedAcpAdapter(providerName, provider, options);
  }
  if (provider === "described-acp") {
    return createDescribedAcpAdapter(options.providerName ?? options.provider ?? "described-acp", options.description, options);
  }
  if (!ACP_PROVIDERS.includes(provider)) {
    fail("invalid_value", `unsupported ACP provider: ${String(provider)}`, { provider, supported: ACP_PROVIDERS });
  }
  if (provider === "grok") {
    return Object.freeze({
      provider: "grok",
      prepareIsolation({ sandbox, controllerEnabled } = {}) {
        if (!ACP_SANDBOXES.includes(sandbox)) {
          fail("invalid_value", `invalid ACP isolation sandbox: ${String(sandbox)}`, { sandbox });
        }
        if (typeof controllerEnabled !== "boolean") {
          fail("invalid_value", "controllerEnabled must be a boolean", { controllerEnabled });
        }
        return { cliDirName: null, isolatedDir: null, settingsPath: null, settings: null, cleanup() {} };
      },
      launchSpec({ command = "grok", workspace, sandbox = "read-only", controllerEnabled = false, env = process.env, adapter = platformAdapter, isFile, readHead, hostAdapter } = {}) {
        if (!ACP_SANDBOXES.includes(sandbox)) {
          fail("invalid_value", `invalid ACP launch sandbox: ${String(sandbox)}`, { sandbox });
        }
        const permissionMode = (sandbox === "read-only" && !controllerEnabled)
          ? "plan"
          : (sandbox === "workspace-write" ? "acceptEdits" : "default");
        return buildStandardLaunchSpec({
          command,
          extraArgs: ["--permission-mode", permissionMode, "agent", "--no-leader", "stdio"],
          workspace,
          env,
          adapter,
          isFile,
          readHead,
          hostAdapter,
        });
      },
      normalizeConfig({ model, reasoning, sandbox, controllerEnabled }) {
        const mode = sandbox === "workspace-write" ? "acceptEdits" : controllerEnabled ? "default" : "plan";
        const resolvedReasoning = reasoning || null;
        const configUpdates = [{ configId: "model", value: model }];
        if (resolvedReasoning) configUpdates.push({ configId: "reasoning_effort", value: resolvedReasoning });
        return { model, reasoning: resolvedReasoning, mode, configUpdates, modeUpdate: null };
      },
      extractCommand: extractStandardCommand,
      authorizePermission({ role = null, sandbox, controllerEnabled, request }) {
        return authorizeRolePermission({ extract: extractStandardCommand, role, sandbox, controllerEnabled, request });
      },
    });
  }
  if (provider === "copilot") {
    return Object.freeze({
      provider: "copilot",
      prepareIsolation({ sandbox, controllerEnabled } = {}) {
        if (!ACP_SANDBOXES.includes(sandbox)) {
          fail("invalid_value", `invalid ACP isolation sandbox: ${String(sandbox)}`, { sandbox });
        }
        if (typeof controllerEnabled !== "boolean") {
          fail("invalid_value", "controllerEnabled must be a boolean", { controllerEnabled });
        }
        return { cliDirName: null, isolatedDir: null, settingsPath: null, settings: null, cleanup() {} };
      },
      launchSpec({ command = "copilot", workspace, env = process.env, adapter = platformAdapter, isFile, readHead, hostAdapter } = {}) {
        return buildStandardLaunchSpec({
          command,
          extraArgs: ["--acp"],
          workspace,
          env,
          adapter,
          isFile,
          readHead,
          hostAdapter,
        });
      },
      normalizeConfig({ model, reasoning, role = null, sandbox, controllerEnabled, session }) {
        const advertised = Array.isArray(session?.configOptions) ? session.configOptions : null;
        const configUpdates = [];
        if (!advertised || advertised.some((opt) => isPlainObject(opt) && opt.id === "model")) {
          configUpdates.push({ configId: "model", value: model });
        }
        const resolvedReasoning = reasoning || null;
        if (resolvedReasoning) {
          const reasoningId = advertised?.find((opt) => isPlainObject(opt) && ["reasoning_effort", "thought_level", "reasoning"].includes(opt.id))?.id ?? "reasoning_effort";
          configUpdates.push({ configId: reasoningId, value: resolvedReasoning });
        }
        const isCertifier = sandbox === "read-only" && !controllerEnabled;
        const candidates = isCertifier
          ? ["plan"]
          : (sandbox === "workspace-write" ? ["accept-edits", "acceptEdits"] : ["default", "plan"]);
        const fallbackValue = isCertifier ? "plan" : (sandbox === "workspace-write" ? "accept-edits" : "default");
        const modeSelection = resolveModeSelection({ session, modeConfigId: "mode", candidates, fallbackValue });
        if (modeSelection.configUpdate) configUpdates.push(modeSelection.configUpdate);
        return {
          model,
          reasoning: resolvedReasoning,
          mode: modeSelection.mode,
          configUpdates,
          modeUpdate: modeSelection.modeUpdate,
        };
      },
      extractCommand: extractStandardCommand,
      authorizePermission({ role = null, sandbox, controllerEnabled, request }) {
        return authorizeRolePermission({ extract: extractStandardCommand, role, sandbox, controllerEnabled, request });
      },
    });
  }
  return Object.freeze({
    provider: "gemini",
    prepareIsolation({ sandbox, controllerEnabled, home, env = process.env, adapter = platformAdapter } = {}) {
      const boundAdapter = resolveAdapterOption({ adapter });
      if (!ACP_SANDBOXES.includes(sandbox)) {
        fail("invalid_value", `invalid ACP isolation sandbox: ${String(sandbox)}`, { sandbox });
      }
      if (typeof controllerEnabled !== "boolean") {
        fail("invalid_value", "controllerEnabled must be a boolean", { controllerEnabled });
      }
      const resolvedHome = home ?? resolveUserHome(env, { adapter: boundAdapter });
      if (!resolvedHome) {
        fail("invalid_value", "unable to determine user home directory for ACP settings isolation", { field: "HOME" });
      }
      const cliDirName = `gdd-acp-${process.pid}-${randomBytes(6).toString("hex")}`;
      const isolatedDir = join(resolvedHome, ".gemini", "antigravity-cli", cliDirName);
      const settingsPath = join(isolatedDir, "settings.json");
      mkdirSync(isolatedDir, { recursive: true, mode: 0o700 });
      const settings = buildGeminiSettings({ sandbox, controllerEnabled });
      writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
      return {
        cliDirName,
        isolatedDir,
        settingsPath,
        settings,
        cleanup() {
          rmSync(isolatedDir, { recursive: true, force: true });
        },
      };
    },
    launchSpec({ command, workspace, briefDir = "", cliDirName = "<ephemeral>", env = process.env, adapter = platformAdapter, isFile, readHead, hostAdapter } = {}) {
      const boundAdapter = resolveAdapterOption({ adapter });
      const cmdName = nonEmptyString(command, "command");
      const ws = nonEmptyString(workspace, "workspace");
      const resolveOpts = {
        adapter: boundAdapter,
        ...(isFile !== undefined ? { isFile } : {}),
        ...(readHead !== undefined ? { readHead } : {}),
        ...(hostAdapter !== undefined ? { hostAdapter } : {}),
      };
      const resolved = resolveWindowsCommand(cmdName, env, resolveOpts);
      const args = [...resolved.prefix, "acp", "--sandbox", "--add-dir", ws];
      const trimmedBriefDir = typeof briefDir === "string" ? briefDir.trim() : "";
      if (trimmedBriefDir && !boundAdapter.sameCanonicalPath(stripTrailingSeparators(trimmedBriefDir), stripTrailingSeparators(ws))) {
        args.push("--add-dir", trimmedBriefDir);
      }
      args.push("--cli_dir_name", nonEmptyString(cliDirName, "cliDirName"));
      const spawnOptions = boundAdapter.detachedSpawnOptions({
        cwd: ws,
        stdio: ["pipe", "pipe", "pipe"],
        env: boundAdapter.shellEnv(env),
        detached: true,
      });
      return { file: resolved.file, args, spawnOptions };
    },
    normalizeConfig: normalizeGeminiConfig,
    extractCommand(rawInput) {
      if (!isPlainObject(rawInput)) return null;
      return typeof rawInput.CommandLine === "string" && rawInput.CommandLine.length > 0 ? rawInput.CommandLine : null;
    },
    authorizePermission({ role = null, sandbox, controllerEnabled, request }) {
      return authorizeRolePermission({
        extract: (rawInput) => this.extractCommand(rawInput),
        role,
        sandbox,
        controllerEnabled,
        request,
      });
    },
  });
}

/** Normalize a reasoning effort label onto USAGE_SCHEMA's canonical levels or null. */
// governs: B-0b44d963
export function canonicalEffort(value) {
  return REASONING_LEVELS.includes(value) ? value : null;
}
