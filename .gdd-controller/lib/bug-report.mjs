// Process designer: Rodney Willis
// Structured GDD process defect reporting helper (`./gdd bug report`).
// Dependency-free ES module; never imports gdd.mjs (B-ad1270ed, B-8cc01a0e, B-fa344808).

import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fail } from "./core.mjs";
import { resolveAdapterOption } from "./platform.mjs";

// governs: B-683645eb
export const DEFAULT_BUG_API_URL = "https://gdd-bugs-intake.rowillis.workers.dev/v1/gdd-bugs";

// governs: B-8c8b7197
export const MAX_BODY_BYTES = 32 * 1024;

// governs: B-8c8b7197
export const MAX_STDIN_BYTES = 64 * 1024;

// governs: none
const HTTP_TIMEOUT_MS = 15_000;

// governs: B-8c8b7197
const SEVERITIES = Object.freeze(["low", "normal", "high", "blocker"]);

// governs: B-8c8b7197
const ALLOWED_TOP_KEYS = new Set([
  "title",
  "description",
  "repro_steps",
  "evidence",
  "gdd_version",
  "environment",
  "severity",
  "reporter",
]);

// governs: B-683645eb
const ALLOWED_CONFIG_KEYS = new Set(["bug_api_url", "bug_api_key", "reporter"]);

// governs: B-8c8b7197
const IDEMPOTENCY_KEY_RE = /^[\x20-\x7e]{1,128}$/;

// governs: B-8c8b7197
const ENV_KEY_RE = /^[a-zA-Z0-9_.-]{1,32}$/;

// governs: none
const STATUS_HEADER = "\n\n--- gdd status ---\n";

// governs: none
const TRUNCATED_MARKER = "\n...[truncated]";

// governs: B-683645eb
const AUTH_MODES = new Set(["anonymous", "api_key"]);

// governs: B-683645eb
const RATE_LIMIT_SCOPES = new Set(["edge", "public_ip", "public_daily", "key", "ip", "global"]);

// governs: B-683645eb
const PUBLIC_RATE_LIMIT_SCOPES = new Set(["edge", "public_ip", "public_daily"]);

// governs: B-683645eb
const CONTROL_CHAR_RE = /[\r\n\x00-\x1f\x7f]/;

// governs: B-d556aab9
const STRUCTURED_SECRET_KEY = String.raw`(?:[A-Za-z0-9_-]*[-_])?(?:secret(?:[-_]key)?|token|password|api[-_]?key|database_url)`;

// governs: none
const DQ_VALUE = String.raw`"(?:\\.|[^"\\\r\n])+"`;

// governs: none
const SQ_VALUE = String.raw`'(?:\\.|[^'\\\r\n])+'`;

// governs: B-571663b9
const PEM_PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

// governs: B-142ce918, B-0677de19
function makeAuthHeaderRe(scheme) {
  return new RegExp(
    String.raw`(["']?\bAuthorization["']?[ \t]*:\s*["']?${scheme}[ \t]+)(?!(?:"\[REDACTED\]"|'\[REDACTED\]'|\`\[REDACTED\]\`|\[REDACTED\])(?![A-Za-z0-9_]))(?:` +
      `${DQ_VALUE}|${SQ_VALUE}|` +
      String.raw`\`[^\`\r\n]+\`|(?:\\["'\`]|[^\s"'` + "`" + String.raw`,;)\]}])+(?<![.,;!?]))`,
    "gi",
  );
}

// governs: B-142ce918
const BEARER_RE = makeAuthHeaderRe("Bearer");

// governs: B-0677de19
const BASIC_AUTH_RE = makeAuthHeaderRe("Basic");

// governs: B-142ce918, B-d556aab9, B-0677de19
const JSON_SECRET_RE = new RegExp(
  String.raw`(["'])\b(${STRUCTURED_SECRET_KEY}|authorization)\1([ \t]*:\s*)(?:("(?!\[REDACTED\]"|(?:Bearer|Basic)[ \t]+\[REDACTED\]")(?:\\.|[^"\\\r\n])+")|('(?!\[REDACTED\]'|(?:Bearer|Basic)[ \t]+\[REDACTED\]')(?:\\.|[^'\\\r\n])+'))`,
  "gi",
);

// governs: B-d556aab9
const YAML_SECRET_RE = new RegExp(
  String.raw`\b(${STRUCTURED_SECRET_KEY})([ \t]*:[ \t]*)(?!(?:"\[REDACTED\]"|'\[REDACTED\]'|\[REDACTED\]|(?:null|true|false|~)(?=[ \t]*(?:[,\]}#]|$|\r|\n)))(?![A-Za-z0-9_]))(?:(${DQ_VALUE})|(${SQ_VALUE})|[^\s\r\n,;)\]}"'\`#]+(?<![.,;!?]))`,
  "gi",
);

// governs: B-142ce918
const INLINE_SECRET_RE = new RegExp(
  String.raw`\b([A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API[-_]?KEY|PRIVATE_KEY|ACCESS_KEY|DATABASE_URL)[A-Za-z0-9_]*)([ \t]*=[ \t]*)(?!(?:"\[REDACTED\]"|'\[REDACTED\]'|\[REDACTED\])(?![A-Za-z0-9_]))(?:${DQ_VALUE}|${SQ_VALUE}|[^\s\r\n,;)\]}"'\`]+)`,
  "gi",
);

// governs: B-142ce918
const URL_CREDENTIAL_RE = /\b([a-z][a-z0-9+.-]*:\/\/)(?!(?:\[REDACTED\]|[^/@?#\s"']*:\[REDACTED\])@)([^\s/@?#"'`<>:]*:[^\s/@?#"'`<>]+)@/gi;

// governs: B-142ce918, B-d556aab9, B-4ecb77d3
const TOKEN_PREFIX_RE = /(?:\b(?:github_pat_[A-Za-z0-9_]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|npm_[A-Za-z0-9]{16,}|glpat-[A-Za-z0-9_-]{16,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|sk-(?:proj|svcacct|ant|admin)-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|xai-[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|gdd_bug_[A-Za-z0-9_-]{8,}|xox[abcrps]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b|https?:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{8,})/g;

// governs: B-142ce918, B-d556aab9, B-571663b9, B-0677de19, B-4ecb77d3
const SECRET_RULES = [
  { re: PEM_PRIVATE_KEY_RE, replace: () => "[REDACTED]" },
  { re: BEARER_RE, replace: (_, prefix) => `${prefix}[REDACTED]` },
  {
    re: JSON_SECRET_RE,
    replace: (_, quote, key, sep, dqVal) => {
      const vq = dqVal ? '"' : "'";
      return `${quote}${key}${quote}${sep}${vq}[REDACTED]${vq}`;
    },
  },
  { re: BASIC_AUTH_RE, replace: (_, prefix) => `${prefix}[REDACTED]` },
  {
    re: YAML_SECRET_RE,
    replace: (_, key, sep, dqVal, sqVal) => {
      const vq = dqVal ? '"' : sqVal ? "'" : "";
      return `${key}${sep}${vq}[REDACTED]${vq}`;
    },
  },
  { re: INLINE_SECRET_RE, replace: (_, key, sep) => `${key}${sep}[REDACTED]` },
  { re: URL_CREDENTIAL_RE, replace: (_, scheme) => `${scheme}[REDACTED]@` },
  { re: TOKEN_PREFIX_RE, replace: () => "[REDACTED]" },
];

// governs: none
function sanitizeSingleLine(value) {
  return value.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
}

// governs: B-142ce918, B-d556aab9, B-571663b9, B-0677de19, B-4ecb77d3
export function scrubSecrets(input) {
  if (typeof input !== "string" || !input.length) return { text: "", redactions: 0 };
  let redactions = 0;
  let text = input;
  for (const rule of SECRET_RULES) {
    text = text.replace(rule.re, (...args) => {
      redactions += 1;
      return rule.replace(...args);
    });
  }
  return { text, redactions };
}

// governs: B-1d172ac3, B-142ce918
function scrubField(raw, { singleLine = false } = {}) {
  const scrubbed = scrubSecrets(raw);
  const text = singleLine ? sanitizeSingleLine(scrubbed.text) : scrubbed.text.trim();
  return { text, redactions: scrubbed.redactions };
}

// governs: B-683645eb
export function userConfigPath() {
  const xdg = typeof process.env.XDG_CONFIG_HOME === "string" ? process.env.XDG_CONFIG_HOME.trim() : "";
  if (xdg) return join(xdg, "gdd", "config.json");
  return join(homedir(), ".config", "gdd", "config.json");
}

// governs: B-683645eb
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

// governs: B-683645eb
function validateHttpUrl(raw, sourceLabel) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    fail("invalid_config", `${sourceLabel} must be a valid http:// or https:// URL`, { source: sourceLabel });
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    fail("invalid_config", `${sourceLabel} must use http: or https: protocol (got ${parsed.protocol})`, {
      source: sourceLabel,
      protocol: parsed.protocol,
    });
  }
  if (parsed.protocol === "http:" && !LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
    fail("invalid_config", `${sourceLabel} must use https:// for non-loopback targets (got http://${parsed.hostname})`, {
      source: sourceLabel,
      protocol: parsed.protocol,
      hostname: parsed.hostname,
    });
  }
  return parsed.toString();
}

// governs: B-683645eb
export function resolveBugReportConfig() {
  const configPath = userConfigPath();
  let fileConfig = {};
  if (existsSync(configPath)) {
    let rawText;
    try {
      rawText = readFileSync(configPath, "utf8");
    } catch (error) {
      fail("invalid_config", `cannot read user config ${configPath}: ${error.message}`, { path: configPath });
    }
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (error) {
      fail("invalid_config", `user config ${configPath} is not valid JSON: ${error.message}`, { path: configPath });
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      fail("invalid_config", `user config ${configPath} must be a JSON object`, { path: configPath });
    }
    const unknown = Object.keys(parsed).filter((key) => !ALLOWED_CONFIG_KEYS.has(key));
    if (unknown.length) {
      fail("invalid_config", `user config ${configPath} contains unknown key(s): ${unknown.join(", ")}`, {
        path: configPath,
        unknown_keys: unknown,
      });
    }
    for (const key of Object.keys(parsed)) {
      if (typeof parsed[key] !== "string") {
        fail("invalid_config", `user config ${configPath} field ${key} must be a string`, { path: configPath, field: key });
      }
    }
    fileConfig = parsed;
  }

  const envUrl = typeof process.env.GDD_BUG_API_URL === "string" ? process.env.GDD_BUG_API_URL.trim() : "";
  const cfgUrl = typeof fileConfig.bug_api_url === "string" ? fileConfig.bug_api_url.trim() : "";
  const targetUrl = envUrl
    ? validateHttpUrl(envUrl, "GDD_BUG_API_URL")
    : cfgUrl
      ? validateHttpUrl(cfgUrl, `${configPath} (bug_api_url)`)
      : DEFAULT_BUG_API_URL;

  const envKey = typeof process.env.GDD_BUG_API_KEY === "string" ? process.env.GDD_BUG_API_KEY.trim() : "";
  const cfgKey = typeof fileConfig.bug_api_key === "string" ? fileConfig.bug_api_key.trim() : "";
  const apiKey = envKey || cfgKey || null;

  const cfgReporter = typeof fileConfig.reporter === "string" ? sanitizeSingleLine(fileConfig.reporter) : "";
  if (cfgReporter.length > 200) {
    fail("invalid_config", `user config ${configPath} field reporter must be at most 200 characters`, {
      path: configPath,
      field: "reporter",
    });
  }
  const defaultReporter = cfgReporter || undefined;

  return { configPath, targetUrl, apiKey, defaultReporter };
}

// governs: B-8c8b7197
async function readStdinWithCap(stream, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
    total += buf.byteLength;
    if (total > maxBytes) {
      fail("payload_too_large", `stdin JSON exceeds maximum allowed ${maxBytes} bytes`, {
        bytes: total,
        max_bytes: maxBytes,
      });
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

// governs: B-8c8b7197
function readEvidenceFile(filePath) {
  let stats;
  try {
    stats = lstatSync(filePath);
  } catch (error) {
    fail("invalid_value", `cannot read --evidence-file ${filePath}: ${error.message}`, {
      flag: "evidence-file",
      path: filePath,
    });
  }
  if (stats.isSymbolicLink()) {
    fail("invalid_value", `--evidence-file must not be a symlink: ${filePath}`, {
      flag: "evidence-file",
      path: filePath,
    });
  }
  if (!stats.isFile()) {
    fail("invalid_value", `--evidence-file must point to a regular file: ${filePath}`, {
      flag: "evidence-file",
      path: filePath,
    });
  }
  if (stats.size > MAX_STDIN_BYTES) {
    fail("payload_too_large", `--evidence-file exceeds maximum allowed ${MAX_STDIN_BYTES} bytes`, {
      flag: "evidence-file",
      path: filePath,
      bytes: stats.size,
      max_bytes: MAX_STDIN_BYTES,
    });
  }
  try {
    return readFileSync(filePath, "utf8");
  } catch (error) {
    fail("invalid_value", `cannot read --evidence-file ${filePath}: ${error.message}`, {
      flag: "evidence-file",
      path: filePath,
    });
  }
}

// governs: B-8c8b7197
function detectGitDirty(workspace) {
  try {
    const out = execFileSync("git", ["-C", workspace, "status", "--porcelain"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.trim().length > 0;
  } catch {
    return null;
  }
}

// governs: B-8c8b7197, B-142ce918
function appendStatusToEvidence(existingEvidence, rawStatus) {
  const { text: scrubbedStatus, redactions } = scrubSecrets(rawStatus);
  const trimmedStatus = scrubbedStatus.trim();
  if (!trimmedStatus) return { evidence: existingEvidence, redactions };

  if (!existingEvidence) {
    if (trimmedStatus.length <= 16_000) return { evidence: trimmedStatus, redactions };
    const limit = 16_000 - TRUNCATED_MARKER.length;
    return { evidence: `${trimmedStatus.slice(0, limit)}${TRUNCATED_MARKER}`, redactions };
  }

  const combined = `${existingEvidence}${STATUS_HEADER}${trimmedStatus}`;
  if (combined.length <= 16_000) return { evidence: combined, redactions };

  const remaining = 16_000 - existingEvidence.length;
  const minRequired = STATUS_HEADER.length + TRUNCATED_MARKER.length;
  if (remaining <= minRequired) {
    return { evidence: existingEvidence, redactions: 0 };
  }
  const bodyBudget = remaining - minRequired;
  return {
    evidence: `${existingEvidence}${STATUS_HEADER}${trimmedStatus.slice(0, bodyBudget)}${TRUNCATED_MARKER}`,
    redactions,
  };
}

// governs: B-683645eb
function formatDryRunRender({ authMode, targetUrl, payload, payloadBytes, redactions }) {
  const lines = [
    "gdd bug report (dry-run — no network request sent)",
    `Auth mode: ${authMode}${authMode === "api_key" ? " (configured, value hidden)" : ""}`,
    `Target URL: ${targetUrl}`,
    `Payload size: ${payloadBytes} / ${MAX_BODY_BYTES} bytes`,
    `Local redactions: ${redactions}`,
    "",
    JSON.stringify(payload, null, 2),
    "",
  ];
  return lines.join("\n");
}

// governs: B-683645eb
function formatSubmittedRender({ reportId, deduplicated, authMode, account, targetUrl, payloadBytes, redactions }) {
  const lines = [
    deduplicated
      ? `Bug report accepted (deduplicated): ${reportId}`
      : `Bug report accepted: ${reportId}`,
    `Auth mode: ${authMode}${authMode === "api_key" ? " (configured, value hidden)" : ""}`,
    ...(account ? [`Account: ${account}`] : []),
    `Target URL: ${targetUrl}`,
    `Payload size: ${payloadBytes} bytes | Local redactions: ${redactions}`,
    "",
  ];
  return lines.join("\n");
}

// governs: B-8c8b7197, B-1d172ac3, B-142ce918
function validateEnvironment(rawEnv, errors) {
  if (rawEnv === undefined) return { environment: undefined, redactions: 0 };
  if (typeof rawEnv !== "object" || rawEnv === null || Array.isArray(rawEnv)) {
    errors.push({ field: "environment", message: "must be a flat key/value object" });
    return { environment: undefined, redactions: 0 };
  }
  const entries = Object.entries(rawEnv);
  if (entries.length > 10) {
    errors.push({ field: "environment", message: "must have at most 10 keys" });
    return { environment: undefined, redactions: 0 };
  }
  const environment = {};
  let redactions = 0;
  for (const [k, v] of entries) {
    if (!ENV_KEY_RE.test(k)) {
      errors.push({ field: `environment.${k}`, message: "invalid key name" });
      continue;
    }
    if (typeof v === "boolean") {
      environment[k] = v;
      continue;
    }
    if (typeof v === "string") {
      const cleaned = scrubField(v, { singleLine: true });
      redactions += cleaned.redactions;
      if (cleaned.text.length > 100) {
        errors.push({ field: `environment.${k}`, message: "must be at most 100 characters" });
      } else {
        environment[k] = cleaned.text;
      }
      continue;
    }
    errors.push({ field: `environment.${k}`, message: "must be a string or boolean" });
  }
  return { environment, redactions };
}

// governs: B-8c8b7197, B-1d172ac3, B-142ce918
function validateAndBuildPayload(raw, defaultReporter) {
  const errors = [];
  let totalRedactions = 0;

  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    fail("invalid_payload", "bug report payload must be a JSON object", {
      fields: [{ field: "$", message: "body must be a JSON object" }],
    });
  }

  for (const key of Object.keys(raw)) {
    if (!ALLOWED_TOP_KEYS.has(key)) {
      errors.push({ field: key, message: "unknown field" });
    }
  }

  // Type-check string fields before scrubbing (never coerce non-strings or accept null).
  const readRequired = (field, minLen, maxLen, options) => {
    if (typeof raw[field] !== "string") {
      errors.push({ field, message: "must be a string" });
      return "";
    }
    const cleaned = scrubField(raw[field], options);
    totalRedactions += cleaned.redactions;
    if (cleaned.text.length < minLen) errors.push({ field, message: `must be at least ${minLen} characters` });
    if (cleaned.text.length > maxLen) errors.push({ field, message: `must be at most ${maxLen} characters` });
    return cleaned.text;
  };

  const readOptional = (field, maxLen, options) => {
    const val = raw[field];
    if (val === undefined) return undefined;
    if (typeof val !== "string") {
      errors.push({ field, message: "must be a string" });
      return undefined;
    }
    const cleaned = scrubField(val, options);
    totalRedactions += cleaned.redactions;
    if (cleaned.text.length > maxLen) {
      errors.push({ field, message: `must be at most ${maxLen} characters` });
      return undefined;
    }
    return cleaned.text.length > 0 ? cleaned.text : undefined;
  };

  const title = readRequired("title", 5, 200, { singleLine: true });
  const description = readRequired("description", 10, 10_000);
  const reproSteps = readOptional("repro_steps", 5_000);
  const evidence = readOptional("evidence", 16_000);
  const gddVersion = readOptional("gdd_version", 120, { singleLine: true });
  let reporter = readOptional("reporter", 200, { singleLine: true });

  if (reporter === undefined && defaultReporter) {
    const cleanedDefault = scrubField(defaultReporter, { singleLine: true });
    totalRedactions += cleanedDefault.redactions;
    if (cleanedDefault.text.length > 200) {
      errors.push({ field: "reporter", message: "must be at most 200 characters" });
    } else if (cleanedDefault.text.length > 0) {
      reporter = cleanedDefault.text;
    }
  }

  let severity = "normal";
  if (raw.severity !== undefined) {
    if (typeof raw.severity !== "string" || !SEVERITIES.includes(raw.severity)) {
      errors.push({ field: "severity", message: `must be one of: ${SEVERITIES.join(", ")}` });
    } else {
      severity = raw.severity;
    }
  }

  const envResult = validateEnvironment(raw.environment, errors);
  totalRedactions += envResult.redactions;
  const environment = envResult.environment;

  if (errors.length) {
    fail("invalid_payload", `invalid bug report payload: ${errors.map((e) => `${e.field} ${e.message}`).join("; ")}`, {
      fields: errors,
    });
  }

  return {
    payload: {
      title,
      description,
      ...(reproSteps !== undefined && { repro_steps: reproSteps }),
      ...(evidence !== undefined && { evidence }),
      ...(gddVersion !== undefined && { gdd_version: gddVersion }),
      ...(environment !== undefined && Object.keys(environment).length > 0 && { environment }),
      severity,
      ...(reporter !== undefined && { reporter }),
    },
    redactions: totalRedactions,
  };
}

// governs: B-683645eb
function validateAcceptedResponse(responseBody, clientAuthMode, targetUrl) {
  if (
    !responseBody
    || typeof responseBody !== "object"
    || Array.isArray(responseBody)
    || responseBody.accepted !== true
    || typeof responseBody.deduplicated !== "boolean"
  ) {
    fail("intake_request_failed", "intake service returned 202 with unexpected response body", {
      target_url: targetUrl,
      status: 202,
    });
  }

  if (
    typeof responseBody.report_id !== "string"
    || CONTROL_CHAR_RE.test(responseBody.report_id)
    || responseBody.report_id.trim().length === 0
  ) {
    fail("intake_request_failed", "intake service returned 202 with invalid report_id", {
      target_url: targetUrl,
      status: 202,
    });
  }
  const reportId = responseBody.report_id.trim();

  let effectiveAuthMode = clientAuthMode;
  if (responseBody.auth_mode !== undefined) {
    if (typeof responseBody.auth_mode !== "string" || !AUTH_MODES.has(responseBody.auth_mode)) {
      fail("intake_request_failed", "intake service returned 202 with unrecognized auth_mode", {
        target_url: targetUrl,
        status: 202,
        auth_mode: responseBody.auth_mode,
      });
    }
    if (responseBody.auth_mode !== clientAuthMode) {
      fail(
        "intake_request_failed",
        `intake service returned 202 with mismatched auth_mode (expected ${clientAuthMode}, got ${responseBody.auth_mode})`,
        {
          target_url: targetUrl,
          status: 202,
          expected_auth_mode: clientAuthMode,
          received_auth_mode: responseBody.auth_mode,
        },
      );
    }
    effectiveAuthMode = responseBody.auth_mode;
  }

  let account;
  if (effectiveAuthMode === "anonymous") {
    if (responseBody.account !== undefined && responseBody.account !== null) {
      fail("intake_request_failed", "intake service returned 202 with unexpected account in anonymous mode", {
        target_url: targetUrl,
        status: 202,
        auth_mode: effectiveAuthMode,
      });
    }
  } else if (responseBody.account !== undefined && responseBody.account !== null) {
    if (typeof responseBody.account !== "string" || CONTROL_CHAR_RE.test(responseBody.account)) {
      fail("intake_request_failed", "intake service returned 202 with invalid account", {
        target_url: targetUrl,
        status: 202,
        auth_mode: effectiveAuthMode,
      });
    }
    const trimmedAccount = responseBody.account.replace(/^ +| +$/g, "");
    if (trimmedAccount.length < 1 || trimmedAccount.length > 200) {
      fail("intake_request_failed", "intake service returned 202 with invalid account length", {
        target_url: targetUrl,
        status: 202,
        auth_mode: effectiveAuthMode,
      });
    }
    account = trimmedAccount;
  }

  return {
    reportId,
    deduplicated: responseBody.deduplicated,
    authMode: effectiveAuthMode,
    account,
  };
}

// governs: B-8c8b7197, B-142ce918, B-683645eb, B-e66944f0
export async function runBugReport(options) {
  const {
    workspace,
    dryRun = false,
    stdinJson = false,
    includeStatus = false,
    title,
    description,
    repro,
    evidenceFile,
    severity,
    reporter,
    idempotencyKey,
    getVersion,
    getStatusSummary,
    stdinStream = process.stdin,
    fetchImpl = globalThis.fetch,
  } = options;
  const adapter = resolveAdapterOption(options);
  // Validate optional --idempotency-key before reading stdin/files.
  let cleanIdempotencyKey;
  if (idempotencyKey !== undefined) {
    const trimmed = typeof idempotencyKey === "string" ? idempotencyKey.trim() : "";
    if (!trimmed || !IDEMPOTENCY_KEY_RE.test(trimmed)) {
      fail("invalid_value", "--idempotency-key must be 1–128 printable ASCII characters", {
        flag: "idempotency-key",
      });
    }
    cleanIdempotencyKey = trimmed;
  }

  const contentFlagsPresent = [
    ["title", title],
    ["description", description],
    ["repro", repro],
    ["evidence-file", evidenceFile],
    ["severity", severity],
    ["reporter", reporter],
  ].filter(([, value]) => value !== undefined).map(([name]) => name);

  if (stdinJson && contentFlagsPresent.length) {
    fail(
      "conflicting_input",
      `--stdin-json cannot be combined with content flag(s): ${contentFlagsPresent.map((f) => `--${f}`).join(", ")}`,
      { flags: contentFlagsPresent },
    );
  }

  // Resolve and validate config (including in --dry-run, for target_url and default reporter).
  const { configPath, targetUrl, apiKey, defaultReporter } = resolveBugReportConfig();
  const authMode = apiKey ? "api_key" : "anonymous";

  let rawInput;
  if (stdinJson) {
    const stdinText = await readStdinWithCap(stdinStream, MAX_STDIN_BYTES);
    if (!stdinText.trim()) {
      fail("invalid_payload", "--stdin-json received empty stdin", {
        fields: [{ field: "$", message: "stdin must contain a JSON object" }],
      });
    }
    try {
      rawInput = JSON.parse(stdinText);
    } catch (error) {
      fail("invalid_payload", `--stdin-json is not valid JSON: ${error.message}`, {
        fields: [{ field: "$", message: "invalid JSON" }],
      });
    }
  } else {
    rawInput = {
      title,
      description,
      ...(repro !== undefined && { repro_steps: repro }),
      ...(evidenceFile !== undefined && { evidence: readEvidenceFile(evidenceFile) }),
      ...(severity !== undefined && { severity }),
      ...(reporter !== undefined && { reporter }),
    };
  }

  const built = validateAndBuildPayload(rawInput, defaultReporter);
  const payload = built.payload;
  let redactions = built.redactions;

  // Auto-collect deterministic diagnostics (safe fallbacks on broken bundle/git).
  if (!payload.gdd_version) {
    let detected = "unknown";
    try {
      const value = typeof getVersion === "function" ? getVersion() : "unknown";
      if (typeof value === "string" && value.trim()) {
        detected = sanitizeSingleLine(value).slice(0, 120) || "unknown";
      }
    } catch {
      detected = "unknown";
    }
    payload.gdd_version = detected;
  }

  const envObj = { ...(payload.environment || {}) };
  const autoEntries = [
    ["os", `${adapter.hostPlatform}-${process.arch}`.slice(0, 100)],
    ["node", String(process.version).slice(0, 100)],
  ];
  const gitDirty = detectGitDirty(workspace);
  if (typeof gitDirty === "boolean") autoEntries.push(["git_dirty", gitDirty]);
  for (const [k, v] of autoEntries) {
    if (!(k in envObj) && Object.keys(envObj).length < 10) {
      envObj[k] = v;
    }
  }
  if (Object.keys(envObj).length > 0) payload.environment = envObj;

  if (includeStatus) {
    let statusText = "status: unavailable";
    try {
      const summary = typeof getStatusSummary === "function" ? getStatusSummary() : null;
      if (typeof summary === "string" && summary.trim()) statusText = summary;
    } catch (error) {
      statusText = `status: unavailable (${error?.code || error?.message || "unknown error"})`;
    }
    const appended = appendStatusToEvidence(payload.evidence, statusText);
    redactions += appended.redactions;
    if (appended.evidence) payload.evidence = appended.evidence;
  }

  const serialized = JSON.stringify(payload);
  const payloadBytes = Buffer.byteLength(serialized, "utf8");
  if (payloadBytes > MAX_BODY_BYTES) {
    fail("payload_too_large", `serialized payload is ${payloadBytes} bytes, exceeding the ${MAX_BODY_BYTES}-byte limit`, {
      bytes: payloadBytes,
      max_bytes: MAX_BODY_BYTES,
    });
  }

  if (dryRun) {
    return {
      ok: true,
      command: "bug report",
      dry_run: true,
      auth_mode: authMode,
      target_url: targetUrl,
      payload,
      payload_bytes: payloadBytes,
      redactions,
      render: formatDryRunRender({ authMode, targetUrl, payload, payloadBytes, redactions }),
    };
  }

  const headers = {
    "Content-Type": "application/json",
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    ...(cleanIdempotencyKey ? { "Idempotency-Key": cleanIdempotencyKey } : {}),
  };

  let response;
  try {
    response = await fetchImpl(targetUrl, {
      method: "POST",
      headers,
      body: serialized,
      redirect: "error",
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch (error) {
    const reason = error?.name === "TimeoutError" || error?.name === "AbortError"
      ? `request timed out after ${HTTP_TIMEOUT_MS}ms`
      : error?.message || "network request failed";
    fail("intake_request_failed", `bug report request to ${targetUrl} failed: ${reason}`, {
      target_url: targetUrl,
      reason,
    });
  }

  let responseBody = null;
  try {
    const text = await response.text();
    if (text) responseBody = JSON.parse(text);
  } catch {
    responseBody = null;
  }

  if (response.status === 202) {
    const accepted = validateAcceptedResponse(responseBody, authMode, targetUrl);
    return {
      ok: true,
      command: "bug report",
      dry_run: false,
      accepted: true,
      report_id: accepted.reportId,
      deduplicated: accepted.deduplicated,
      auth_mode: accepted.authMode,
      ...(accepted.account ? { account: accepted.account } : {}),
      target_url: targetUrl,
      payload_bytes: payloadBytes,
      redactions,
      render: formatSubmittedRender({
        reportId: accepted.reportId,
        deduplicated: accepted.deduplicated,
        authMode: accepted.authMode,
        account: accepted.account,
        targetUrl,
        payloadBytes,
        redactions,
      }),
    };
  }

  if (response.status === 400) {
    const fields = Array.isArray(responseBody?.fields) ? responseBody.fields : [];
    const errorLabel = typeof responseBody?.error === "string" ? responseBody.error : "validation_failed";
    fail(
      "intake_validation_failed",
      `intake service rejected payload (${errorLabel})${fields.length ? `: ${fields.map((f) => `${f.field} ${f.message}`).join("; ")}` : ""}`,
      { status: 400, error: errorLabel, fields },
    );
  }

  if (response.status === 401) {
    if (authMode === "api_key") {
      fail(
        "intake_unauthorized",
        `intake service rejected API key (401; not downgraded to anonymous); check GDD_BUG_API_KEY or ${configPath}`,
        { status: 401, auth_mode: "api_key" },
      );
    }
    fail(
      "intake_unauthorized",
      "intake endpoint rejected unauthenticated submission (401; endpoint requires an API key); set GDD_BUG_API_KEY or email gdd-bugs@agentmail.to",
      { status: 401, auth_mode: "anonymous", fallback_email: "gdd-bugs@agentmail.to" },
    );
  }

  if (response.status === 413) {
    const maxBytes = typeof responseBody?.max_bytes === "number" ? responseBody.max_bytes : MAX_BODY_BYTES;
    fail("payload_too_large", `intake service rejected payload as too large (max ${maxBytes} bytes)`, {
      status: 413,
      max_bytes: maxBytes,
    });
  }

  if (response.status === 429) {
    const headerRetry = Number(response.headers?.get?.("Retry-After"));
    const bodyRetry = responseBody?.retry_after_seconds;
    const retryAfter = typeof bodyRetry === "number" && Number.isFinite(bodyRetry) && bodyRetry > 0
      ? bodyRetry
      : Number.isFinite(headerRetry) && headerRetry > 0
        ? headerRetry
        : 600;
    const rawScope = typeof responseBody?.scope === "string" ? responseBody.scope.trim() : "";
    const scope = RATE_LIMIT_SCOPES.has(rawScope) ? rawScope : "unknown";
    const isPublicScope = PUBLIC_RATE_LIMIT_SCOPES.has(scope);
    fail(
      "intake_rate_limited",
      isPublicScope
        ? `intake service rate limit exceeded (scope: ${scope}); retry after ${retryAfter}s or email gdd-bugs@agentmail.to`
        : `intake service rate limit exceeded (scope: ${scope}); retry after ${retryAfter}s`,
      {
        status: 429,
        scope,
        retry_after_seconds: retryAfter,
        ...(isPublicScope ? { fallback_email: "gdd-bugs@agentmail.to" } : {}),
      },
    );
  }

  if (response.status === 502) {
    const reportId = typeof responseBody?.report_id === "string" ? responseBody.report_id : null;
    fail(
      "intake_delivery_failed",
      `intake service failed to deliver email${reportId ? ` (report_id: ${reportId})` : ""}`,
      { status: 502, ...(reportId ? { report_id: reportId } : {}) },
    );
  }

  fail(
    "intake_request_failed",
    `intake service returned unexpected HTTP ${response.status}`,
    { target_url: targetUrl, status: response.status },
  );
}
