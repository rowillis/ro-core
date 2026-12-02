// Process designer: Rodney Willis
// Offline unit and integration tests for `./gdd bug report` (SC-0001 through SC-0007).

import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULT_BUG_API_URL, MAX_BODY_BYTES, MAX_STDIN_BYTES, runBugReport, scrubSecrets } from "../lib/bug-report.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const GDD_MJS = join(REPO_ROOT, ".gdd-controller", "gdd.mjs");

function runGdd(args, { env = {}, input = undefined, cwd = REPO_ROOT } = {}) {
  const cleanEnv = { ...process.env };
  delete cleanEnv.GDD_BUG_API_URL;
  delete cleanEnv.GDD_BUG_API_KEY;
  delete cleanEnv.XDG_CONFIG_HOME;
  Object.assign(cleanEnv, env);
  return spawnSync(process.execPath, [GDD_MJS, ...args], {
    cwd,
    env: cleanEnv,
    input,
    encoding: "utf8",
  });
}

function runGddAsync(args, { env = {}, input = undefined, cwd = REPO_ROOT } = {}) {
  const cleanEnv = { ...process.env };
  delete cleanEnv.GDD_BUG_API_URL;
  delete cleanEnv.GDD_BUG_API_KEY;
  delete cleanEnv.XDG_CONFIG_HOME;
  Object.assign(cleanEnv, env);
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [GDD_MJS, ...args], { cwd, env: cleanEnv });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("error", rejectRun);
    child.on("close", (status) => resolveRun({ status, stdout, stderr }));
    if (input !== undefined) child.stdin.write(input);
    child.stdin.end();
  });
}

function makeTempDir(prefix = "gdd-bug-report-") {
  return fixtureDir(prefix);
}

async function withMockServer(handler, fn) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bodyText = Buffer.concat(chunks).toString("utf8");
    requests.push({
      method: req.method,
      url: req.url,
      headers: req.headers,
      bodyText,
      bodyJson: (() => {
        try { return JSON.parse(bodyText); } catch { return null; }
      })(),
    });
    handler(req, res, requests[requests.length - 1]);
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/v1/gdd-bugs`;
  try {
    return await fn({ url: baseUrl, requests });
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

// verifies: B-8c8b7197, B-683645eb
test("bug report --dry-run exits 0 with zero network calls, no API key required, and deterministic diagnostics", async () => {
  const xdg = makeTempDir("gdd-xdg-");
  try {
    await withMockServer(
      (_req, res) => {
        res.writeHead(500);
        res.end("should never be called");
      },
      async ({ url, requests }) => {
        const res = runGdd(
          [
            "bug", "report",
            "--title", "Valid bug title",
            "--description", "Detailed description of what happened vs expected",
            "--repro", "1. ./gdd status",
            "--dry-run",
            "--json",
          ],
          { env: { GDD_BUG_API_URL: url, XDG_CONFIG_HOME: xdg } },
        );
        assert.equal(res.status, 0, res.stderr || res.stdout);
        assert.equal(requests.length, 0, "dry-run must make zero network requests");
        const parsed = JSON.parse(res.stdout);
        assert.equal(parsed.ok, true);
        assert.equal(parsed.command, "bug report");
        assert.equal(parsed.dry_run, true);
        assert.equal(parsed.auth_mode, "anonymous");
        assert.equal(parsed.target_url, url);
        assert.equal(typeof parsed.payload_bytes, "number");
        assert.ok(parsed.payload_bytes > 0 && parsed.payload_bytes <= MAX_BODY_BYTES);
        assert.equal(parsed.payload.title, "Valid bug title");
        assert.equal(parsed.payload.repro_steps, "1. ./gdd status");
        assert.equal(parsed.payload.severity, "normal");
        assert.equal(typeof parsed.payload.gdd_version, "string");
        assert.ok(parsed.payload.gdd_version.length > 0);
        assert.equal(parsed.payload.environment.os, `${process.platform}-${process.arch}`);
        assert.equal(parsed.payload.environment.node, process.version);
        assert.equal(typeof parsed.payload.environment.git_dirty, "boolean");

        const textRes = runGdd(
          [
            "bug", "report",
            "--title", "Valid anonymous bug report",
            "--description", "Detailed description of what happened vs expected",
            "--repro", "1. ./gdd status",
            "--dry-run",
          ],
          { env: { GDD_BUG_API_URL: url, GDD_BUG_API_KEY: "   \t  ", XDG_CONFIG_HOME: xdg } },
        );
        assert.equal(textRes.status, 0, textRes.stderr || textRes.stdout);
        assert.equal(requests.length, 0, "whitespace-key dry-run must make zero network requests");
        assert.ok(textRes.stdout.includes("Auth mode: anonymous"), textRes.stdout);
      },
    );
  } finally {
    rmSync(xdg, { recursive: true, force: true });
  }
});

// verifies: B-142ce918
test("local secret scrubbing redacts Bearer, inline KEY=value, and token prefixes idempotently and never leaks GDD_BUG_API_KEY", async () => {
  const xdg = makeTempDir("gdd-xdg-");
  const evidencePath = join(xdg, "error.log");
  const secretApiKey = "gdd_bug_LIVEKEY999888777666";
  writeFileSync(
    evidencePath,
    [
      "Header: Authorization: Bearer secret123",
      "GitHub: ghp_1234567890abcdefghij1234567890",
      "OAuth: gho_1234567890abcdefghij1234567890",
      "OpenAI: sk-1234567890abcdefghij",
      "Slack: xoxb-1234567890-abcdef",
      "AWS: AKIAIOSFODNN7EXAMPLE",
      "DATABASE_URL=postgres://user:pass@host/db",
      "PASSWORD=\"super-secret-pass\"",
      "GDD_BUG_API_KEY=gdd_bug_9999888877776666",
    ].join("\n"),
  );

  // Direct idempotency check on scrubSecrets()
  const rawEvidence = readFileSync(evidencePath, "utf8");
  const firstPass = scrubSecrets(rawEvidence);
  assert.ok(firstPass.redactions >= 9, `expected >= 9 redactions, got ${firstPass.redactions}`);
  assert.ok(!firstPass.text.includes("secret123"));
  assert.ok(!firstPass.text.includes("ghp_1234567890"));
  assert.ok(!firstPass.text.includes("AKIAIOSFODNN7EXAMPLE"));
  assert.ok(!firstPass.text.includes("super-secret-pass"));
  assert.ok(!firstPass.text.includes("postgres://"));
  assert.ok(firstPass.text.includes("Authorization: Bearer [REDACTED]"));
  assert.ok(firstPass.text.includes("GDD_BUG_API_KEY=[REDACTED]"));
  const secondPass = scrubSecrets(firstPass.text);
  assert.equal(secondPass.redactions, 0, "second scrubbing pass must yield 0 new redactions");
  assert.equal(secondPass.text, firstPass.text);

  // Quoted inline secrets & Bearer tokens followed by any punctuation ('.', '`', ':', ',', ';', ')', '!', '?', '&', '|', enclosing quotes) must be strictly idempotent
  for (const sample of [
    'Log showed PASSWORD="secret123", user=alice',
    'API_KEY="secret123"; next=1',
    '(PASSWORD="secret123")',
    "env='API_KEY=\"secret123\"'",
    'Failed with PASSWORD="secret123".',
    'Ran `API_KEY="secret123"`',
    'Error TOKEN="secret123": expired',
    'Alert SECRET="secret123"! Check? PASSWORD="secret123"?',
    'Query DATABASE_URL="postgres://a:b@h/d"&TOKEN="secret123"|cat',
    'Used `Authorization: Bearer tok_abc123` and Authorization: Bearer tok_def456.',
  ]) {
    const p1 = scrubSecrets(sample);
    assert.ok(p1.redactions >= 1, `expected >=1 redaction on ${sample}`);
    assert.ok(!p1.text.includes("secret123"));
    assert.ok(!p1.text.includes("tok_abc123"));
    const p2 = scrubSecrets(p1.text);
    assert.equal(p2.redactions, 0, `expected 0 redactions on pass 2 for ${p1.text}`);
    assert.equal(p2.text, p1.text, `expected unchanged text on pass 2 for ${p1.text}`);
  }

  try {
    await withMockServer(
      (_req, res) => {
        res.writeHead(202, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ accepted: true, report_id: "bug_00112233445566778899", deduplicated: false }));
      },
      async ({ url, requests }) => {
        // 1. Dry-run scrubbing
        const dryRes = runGdd(
          [
            "bug", "report",
            "--title", "Scrubbing test title",
            "--description", "Saw API_KEY=my_secret_value in logs",
            "--repro", "curl -H 'Authorization: Bearer token_abc'",
            "--evidence-file", evidencePath,
            "--dry-run",
            "--json",
          ],
          { env: { GDD_BUG_API_URL: url, GDD_BUG_API_KEY: secretApiKey, XDG_CONFIG_HOME: xdg } },
        );
        assert.equal(dryRes.status, 0, dryRes.stderr || dryRes.stdout);
        assert.ok(!dryRes.stdout.includes(secretApiKey));
        assert.ok(!dryRes.stderr.includes(secretApiKey));
        const dryParsed = JSON.parse(dryRes.stdout);
        assert.ok(dryParsed.redactions >= 11);
        assert.ok(dryParsed.payload.description.includes("API_KEY=[REDACTED]"));
        assert.ok(dryParsed.payload.repro_steps.includes("Authorization: Bearer [REDACTED]"));

        // 2. Live POST body scrubbing
        const liveRes = await runGddAsync(
          [
            "bug", "report",
            "--title", "Scrubbing test title",
            "--description", "Saw API_KEY=my_secret_value in logs",
            "--repro", "curl -H 'Authorization: Bearer token_abc'",
            "--evidence-file", evidencePath,
            "--json",
          ],
          { env: { GDD_BUG_API_URL: url, GDD_BUG_API_KEY: secretApiKey, XDG_CONFIG_HOME: xdg } },
        );
        assert.equal(liveRes.status, 0, liveRes.stderr || liveRes.stdout);
        assert.ok(!liveRes.stdout.includes(secretApiKey));
        assert.ok(!liveRes.stderr.includes(secretApiKey));
        assert.equal(requests.length, 1);
        assert.ok(!requests[0].bodyText.includes("my_secret_value"));
        assert.ok(!requests[0].bodyText.includes("token_abc"));
        assert.ok(!requests[0].bodyText.includes("ghp_1234567890"));
      },
    );
  } finally {
    rmSync(xdg, { recursive: true, force: true });
  }
});

// verifies: B-683645eb, B-8c8b7197
test("live HTTP submission sends exact headers/payload and maps 202, 400, 401, 413, 429, 502, and connection errors", async () => {
  const xdg = makeTempDir("gdd-xdg-");
  const apiKey = "gdd_bug_testkey_abcdef1234567890";
  let mode = "202-new";

  try {
    await withMockServer(
      (_req, res) => {
        if (mode === "202-new") {
          res.writeHead(202, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            accepted: true,
            report_id: "bug_aaaabbbbccccddddeeee",
            deduplicated: false,
            auth_mode: "api_key",
            account: "  acme-corp  ",
          }));
        } else if (mode === "202-dedup") {
          res.writeHead(202, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            accepted: true,
            report_id: "bug_aaaabbbbccccddddeeee",
            deduplicated: true,
            auth_mode: "api_key",
            account: "acme-corp",
          }));
        } else if (mode === "400") {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "validation_failed", fields: [{ field: "title", message: "too short" }] }));
        } else if (mode === "401") {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "invalid_or_missing_key" }));
        } else if (mode === "413") {
          res.writeHead(413, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "body_too_large", max_bytes: 32768 }));
        } else if (mode === "429") {
          res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "120" });
          res.end(JSON.stringify({ error: "rate_limit_exceeded", scope: "key", retry_after_seconds: 120 }));
        } else if (mode === "502") {
          res.writeHead(502, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "delivery_failed", report_id: "bug_deadbeef001122334455" }));
        } else {
          res.writeHead(503, { "Content-Type": "text/plain" });
          res.end("service unavailable");
        }
      },
      async ({ url, requests }) => {
        const baseArgs = [
          "bug", "report",
          "--title", "Live submission test",
          "--description", "Detailed bug report description for live HTTP test",
          "--severity", "high",
          "--reporter", "tester@example.com",
          "--idempotency-key", "idem-key-001",
        ];
        const env = { GDD_BUG_API_URL: url, GDD_BUG_API_KEY: apiKey, XDG_CONFIG_HOME: xdg };

        // 202 text mode (default)
        const textRes = await runGddAsync(baseArgs, { env });
        assert.equal(textRes.status, 0, textRes.stderr || textRes.stdout);
        assert.ok(textRes.stdout.includes("bug_aaaabbbbccccddddeeee"));
        assert.ok(textRes.stdout.includes("Auth mode: api_key (configured, value hidden)"));
        assert.ok(textRes.stdout.includes("Account: acme-corp"));
        assert.ok(!textRes.stdout.includes(apiKey));
        assert.equal(requests[0].headers.authorization, `Bearer ${apiKey}`);
        assert.equal(requests[0].headers["content-type"], "application/json");
        assert.equal(requests[0].headers["idempotency-key"], "idem-key-001");
        assert.equal(requests[0].bodyJson.severity, "high");
        assert.equal(requests[0].bodyJson.reporter, "tester@example.com");

        // 202 --json deduplicated
        mode = "202-dedup";
        const jsonRes = await runGddAsync([...baseArgs, "--json"], { env });
        assert.equal(jsonRes.status, 0);
        const parsed = JSON.parse(jsonRes.stdout);
        assert.equal(parsed.accepted, true);
        assert.equal(parsed.report_id, "bug_aaaabbbbccccddddeeee");
        assert.equal(parsed.deduplicated, true);
        assert.equal(parsed.auth_mode, "api_key");
        assert.equal(parsed.account, "acme-corp");

        // Error mappings (400, 401, 413, 429, 502, 503 default branch)
        const expected = [
          ["400", "intake_validation_failed"],
          ["401", "intake_unauthorized"],
          ["413", "payload_too_large"],
          ["429", "intake_rate_limited"],
          ["502", "intake_delivery_failed"],
          ["503", "intake_request_failed"],
        ];
        for (const [m, code] of expected) {
          const beforeCount = requests.length;
          mode = m;
          const errRes = await runGddAsync([...baseArgs, "--json"], { env });
          assert.equal(errRes.status, 1, `mode ${m} must exit 1`);
          assert.equal(requests.length, beforeCount + 1, `mode ${m} must not retry`);
          assert.ok(!errRes.stdout.includes(apiKey), `mode ${m} must never leak API key`);
          const errJson = JSON.parse(errRes.stdout);
          assert.equal(errJson.ok, false);
          assert.equal(errJson.code, code);
          if (m === "401") {
            assert.equal(errJson.details.status, 401);
            assert.equal(errJson.details.auth_mode, "api_key");
            assert.ok(errJson.message.includes("not downgraded to anonymous"));
          }
        }
      },
    );

    // Connection error (closed port)
    const connRes = runGdd(
      ["bug", "report", "--title", "Conn error test", "--description", "Detailed description for connection failure", "--json"],
      { env: { GDD_BUG_API_URL: "http://127.0.0.1:1/v1/gdd-bugs", GDD_BUG_API_KEY: apiKey, XDG_CONFIG_HOME: xdg } },
    );
    assert.equal(connRes.status, 1);
    const connJson = JSON.parse(connRes.stdout);
    assert.equal(connJson.code, "intake_request_failed");
    assert.ok(!connRes.stdout.includes(apiKey));
  } finally {
    rmSync(xdg, { recursive: true, force: true });
  }
});

// verifies: B-8c8b7197, B-5e8cc1fc
test("--stdin-json, --include-status, --evidence-file, and rule-17 closed-set input refusals", () => {
  const xdg = makeTempDir("gdd-xdg-");
  const noGoalWorkspace = makeTempDir("gdd-nogoal-");
  try {
    // Leading --stdin-json boolean flag before command name (B-5e8cc1fc)
    const stdinPayload = JSON.stringify({
      title: "Piped JSON bug report",
      description: "Piped bug report description meeting minimum length",
      severity: "low",
      repro_steps: "   ",
      reporter: "",
    });
    const okStdin = runGdd(["--stdin-json", "bug", "report", "--dry-run", "--json"], {
      input: stdinPayload,
      env: { XDG_CONFIG_HOME: xdg },
    });
    assert.equal(okStdin.status, 0, okStdin.stderr || okStdin.stdout);
    const parsedStdin = JSON.parse(okStdin.stdout);
    assert.equal(parsedStdin.payload.title, "Piped JSON bug report");
    assert.equal(parsedStdin.payload.severity, "low");
    assert.equal("repro_steps" in parsedStdin.payload, false, "empty optional repro_steps must be omitted");
    assert.equal("reporter" in parsedStdin.payload, false, "empty optional reporter must be omitted");

    // Empty stdin -> invalid_payload
    const emptyStdin = runGdd(["bug", "report", "--stdin-json", "--dry-run", "--json"], {
      input: "   ",
      env: { XDG_CONFIG_HOME: xdg },
    });
    assert.equal(emptyStdin.status, 1);
    assert.equal(JSON.parse(emptyStdin.stdout).code, "invalid_payload");

    // Oversized stdin (> 64 KiB) -> payload_too_large
    const bigStdin = runGdd(["bug", "report", "--stdin-json", "--dry-run", "--json"], {
      input: "x".repeat(MAX_STDIN_BYTES + 10),
      env: { XDG_CONFIG_HOME: xdg },
    });
    assert.equal(bigStdin.status, 1);
    assert.equal(JSON.parse(bigStdin.stdout).code, "payload_too_large");

    // Unknown top-level key & non-string description -> invalid_payload (rule 17)
    const badKey = runGdd(["bug", "report", "--stdin-json", "--dry-run", "--json"], {
      input: JSON.stringify({ title: "Valid title", description: 12345, bogus_key: true }),
      env: { XDG_CONFIG_HOME: xdg },
    });
    assert.equal(badKey.status, 1);
    const badKeyJson = JSON.parse(badKey.stdout);
    assert.equal(badKeyJson.code, "invalid_payload");
    assert.ok(badKeyJson.details.fields.some((f) => f.field === "bogus_key"));
    assert.ok(badKeyJson.details.fields.some((f) => f.field === "description"));

    // Mixing --stdin-json with content flags -> conflicting_input
    const conflict = runGdd(
      ["bug", "report", "--stdin-json", "--title", "Conflict title", "--dry-run", "--json"],
      { input: stdinPayload, env: { XDG_CONFIG_HOME: xdg } },
    );
    assert.equal(conflict.status, 1);
    assert.equal(JSON.parse(conflict.stdout).code, "conflicting_input");

    // Invalid severity (rule 17) -> invalid_payload
    const badSev = runGdd(
      ["bug", "report", "--title", "Valid title", "--description", "Valid description length", "--severity", "urgent", "--dry-run", "--json"],
      { env: { XDG_CONFIG_HOME: xdg } },
    );
    assert.equal(badSev.status, 1);
    assert.equal(JSON.parse(badSev.stdout).code, "invalid_payload");

    // Non-ASCII --idempotency-key (rule 17 / ByteString safety) -> invalid_value
    const badIdem = runGdd(
      ["bug", "report", "--title", "Valid title", "--description", "Valid description length", "--idempotency-key", "test—key", "--dry-run", "--json"],
      { env: { XDG_CONFIG_HOME: xdg } },
    );
    assert.equal(badIdem.status, 1);
    assert.equal(JSON.parse(badIdem.stdout).code, "invalid_value");

    // Missing --evidence-file -> invalid_value
    const missingEv = runGdd(
      ["bug", "report", "--title", "Valid title", "--description", "Valid description length", "--evidence-file", join(xdg, "nope.log"), "--dry-run", "--json"],
      { env: { XDG_CONFIG_HOME: xdg } },
    );
    assert.equal(missingEv.status, 1);
    assert.equal(JSON.parse(missingEv.stdout).code, "invalid_value");

    // --include-status safely falls back when workspace has no active goal
    const noGoalStatus = runGdd(
      ["bug", "report", "--workspace", noGoalWorkspace, "--title", "No goal status test", "--description", "Valid description for workspace without active goal", "--include-status", "--dry-run", "--json"],
      { env: { XDG_CONFIG_HOME: xdg } },
    );
    assert.equal(noGoalStatus.status, 0, noGoalStatus.stderr || noGoalStatus.stdout);
    const noGoalJson = JSON.parse(noGoalStatus.stdout);
    assert.ok(noGoalJson.payload.evidence.includes("status: no active goal"));

    // --include-status on an isolated active goal workspace counts open work_item, finding, and decision nodes accurately
    const activeWorkspace = makeTempDir("gdd-active-");
    try {
      const fixtureGoalId = "GOAL-2026-11-status-fixture";
      const goalDir = join(activeWorkspace, ".gdd", "goals", fixtureGoalId);
      mkdirSync(goalDir, { recursive: true });
      writeFileSync(join(activeWorkspace, ".gdd", "context.json"), JSON.stringify({ active_goal: fixtureGoalId }));
      writeFileSync(join(goalDir, "goal.json"), JSON.stringify({ id: fixtureGoalId, status: "active", title: "Isolated status fixture" }));
      writeFileSync(join(goalDir, "graph.json"), JSON.stringify({
        nodes: {
          "WORK-0001": { id: "WORK-0001", type: "work_item", status: "ready" },
          "WORK-0002": { id: "WORK-0002", type: "work_item", status: "active" },
          "WORK-0003": { id: "WORK-0003", type: "work_item", status: "done" },
          "FIND-0001": { id: "FIND-0001", type: "finding", status: "pending" },
          "FIND-0002": { id: "FIND-0002", type: "finding", status: "resolved" },
          "DEC-0001": { id: "DEC-0001", type: "decision", status: "pending" },
          "DEC-0002": { id: "DEC-0002", type: "decision", status: "answered" },
        },
      }));
      const activeGoalStatus = runGdd(
        ["bug", "report", "--workspace", activeWorkspace, "--title", "Active goal status test", "--description", "Valid description for isolated active goal status summary", "--include-status", "--dry-run", "--json"],
        { env: { XDG_CONFIG_HOME: xdg } },
      );
      assert.equal(activeGoalStatus.status, 0, activeGoalStatus.stderr || activeGoalStatus.stdout);
      const activeGoalJson = JSON.parse(activeGoalStatus.stdout);
      const ev = activeGoalJson.payload.evidence;
      assert.ok(ev.includes(`active_goal: ${fixtureGoalId}`), ev);
      assert.ok(ev.includes("status: active"), ev);
      assert.ok(ev.includes("title: Isolated status fixture"), ev);
      assert.ok(ev.includes("open_work: 2"), ev);
      assert.ok(ev.includes("open_findings: 1"), ev);
      assert.ok(ev.includes("pending_decisions: 1"), ev);
      assert.ok(!ev.includes("unavailable"), ev);
    } finally {
      rmSync(activeWorkspace, { recursive: true, force: true });
    }

    // Rule-17 environment refusals (bad key, non-string/boolean value, non-object, >10 keys)
    const badEnv = runGdd(["bug", "report", "--stdin-json", "--dry-run", "--json"], {
      input: JSON.stringify({
        title: "Env test title",
        description: "Valid description for env check",
        environment: { "bad key!": "x", num: 42 },
      }),
      env: { XDG_CONFIG_HOME: xdg },
    });
    assert.equal(badEnv.status, 1);
    const badEnvJson = JSON.parse(badEnv.stdout);
    assert.equal(badEnvJson.code, "invalid_payload");
    assert.ok(badEnvJson.details.fields.some((f) => f.field === "environment.bad key!"));
    assert.ok(badEnvJson.details.fields.some((f) => f.field === "environment.num"));

    const nonObjEnv = runGdd(["bug", "report", "--stdin-json", "--dry-run", "--json"], {
      input: JSON.stringify({ title: "Env array test", description: "Valid description for env array", environment: ["a"] }),
      env: { XDG_CONFIG_HOME: xdg },
    });
    assert.equal(nonObjEnv.status, 1);
    assert.equal(JSON.parse(nonObjEnv.stdout).code, "invalid_payload");

    const tooManyEnv = runGdd(["bug", "report", "--stdin-json", "--dry-run", "--json"], {
      input: JSON.stringify({
        title: "Env 11 keys test",
        description: "Valid description for 11 env keys",
        environment: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`k${i}`, "v"])),
      }),
      env: { XDG_CONFIG_HOME: xdg },
    });
    assert.equal(tooManyEnv.status, 1);
    assert.equal(JSON.parse(tooManyEnv.stdout).code, "invalid_payload");

    // Explicit empty --severity and explicit null fields in --stdin-json must refuse invalid_payload
    const emptySev = runGdd(
      ["bug", "report", "--title", "Empty sev test", "--description", "Valid description for empty severity", "--severity", "", "--dry-run", "--json"],
      { env: { XDG_CONFIG_HOME: xdg } },
    );
    assert.equal(emptySev.status, 1);
    assert.equal(JSON.parse(emptySev.stdout).code, "invalid_payload");

    const nullFields = runGdd(["bug", "report", "--stdin-json", "--dry-run", "--json"], {
      input: JSON.stringify({
        title: "Null fields test",
        description: "Valid description for null JSON fields",
        severity: null,
        environment: null,
        repro_steps: null,
      }),
      env: { XDG_CONFIG_HOME: xdg },
    });
    assert.equal(nullFields.status, 1);
    const nullFieldsJson = JSON.parse(nullFields.stdout);
    assert.equal(nullFieldsJson.code, "invalid_payload");
    assert.ok(nullFieldsJson.details.fields.some((f) => f.field === "severity"));
    assert.ok(nullFieldsJson.details.fields.some((f) => f.field === "environment"));
    assert.ok(nullFieldsJson.details.fields.some((f) => f.field === "repro_steps"));

    // --include-status omitted cleanly when existing evidence leaves < 36 chars under 16,000 (and redactions stays 0)
    const nearCapPath = join(xdg, "near-cap.log");
    writeFileSync(nearCapPath, "a".repeat(15_980));
    const nearCapRes = runGdd(
      ["bug", "report", "--title", "Near cap test", "--description", "Valid description for near cap evidence test", "--evidence-file", nearCapPath, "--include-status", "--dry-run", "--json"],
      { env: { XDG_CONFIG_HOME: xdg } },
    );
    assert.equal(nearCapRes.status, 0, nearCapRes.stderr || nearCapRes.stdout);
    const nearCapJson = JSON.parse(nearCapRes.stdout);
    assert.equal(nearCapJson.payload.evidence.length, 15_980);
    assert.equal(nearCapJson.redactions, 0);
  } finally {
    rmSync(xdg, { recursive: true, force: true });
    rmSync(noGoalWorkspace, { recursive: true, force: true });
  }
});

// verifies: B-683645eb
test("configuration precedence (env > user config > default URL), keyless anonymous live submit, whitespace env fallthrough, and invalid_config", async () => {
  const xdg = makeTempDir("gdd-xdg-");
  const cfgDir = join(xdg, "gdd");
  const cfgPath = join(cfgDir, "config.json");
  mkdirSync(cfgDir, { recursive: true });

  try {
    // 1. Default URL when neither env nor config exists
    const defRes = runGdd(
      ["bug", "report", "--title", "Default URL test", "--description", "Valid description for default URL check", "--dry-run", "--json"],
      { env: { XDG_CONFIG_HOME: xdg } },
    );
    assert.equal(defRes.status, 0);
    const defJson = JSON.parse(defRes.stdout);
    assert.equal(defJson.target_url, DEFAULT_BUG_API_URL);
    assert.equal(defJson.auth_mode, "anonymous");

    // 2. Keyless live submission (and whitespace-only GDD_BUG_API_KEY with empty config) -> anonymous mode without Authorization header
    await withMockServer(
      (_req, res) => {
        res.writeHead(202, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          accepted: true,
          report_id: "bug_anon_0011223344",
          deduplicated: false,
          auth_mode: "anonymous",
        }));
      },
      async ({ url, requests }) => {
        const anonJsonRes = await runGddAsync(
          ["bug", "report", "--title", "Keyless JSON test", "--description", "Valid description for keyless anonymous JSON submit", "--json"],
          { env: { GDD_BUG_API_URL: url, XDG_CONFIG_HOME: xdg } },
        );
        assert.equal(anonJsonRes.status, 0, anonJsonRes.stderr || anonJsonRes.stdout);
        const anonJson = JSON.parse(anonJsonRes.stdout);
        assert.equal(anonJson.ok, true);
        assert.equal(anonJson.accepted, true);
        assert.equal(anonJson.report_id, "bug_anon_0011223344");
        assert.equal(anonJson.auth_mode, "anonymous");
        assert.equal("account" in anonJson, false, "anonymous JSON result must omit account");
        assert.equal("authorization" in requests[0].headers, false, "anonymous POST must send zero Authorization header");

        const anonTextRes = await runGddAsync(
          ["bug", "report", "--title", "Keyless text test", "--description", "Valid description for keyless anonymous text submit"],
          { env: { GDD_BUG_API_URL: url, GDD_BUG_API_KEY: "   \n ", XDG_CONFIG_HOME: xdg } },
        );
        assert.equal(anonTextRes.status, 0, anonTextRes.stderr || anonTextRes.stdout);
        assert.ok(anonTextRes.stdout.includes("Bug report accepted: bug_anon_0011223344"));
        assert.ok(anonTextRes.stdout.includes("Auth mode: anonymous"));
        assert.ok(anonTextRes.stdout.includes(`Target URL: ${url}`));
        assert.ok(!anonTextRes.stdout.includes("Account:"));
        assert.equal("authorization" in requests[1].headers, false);
      },
    );

    // 3. User config provides URL, bug_api_key & default reporter; whitespace env key falls through to config.bug_api_key; env overrides URL; empty --reporter falls back to config.reporter
    const cfgKey = "gdd_bug_cfgkey_12345678";
    writeFileSync(cfgPath, JSON.stringify({
      bug_api_url: "https://cfg.example.com/v1/gdd-bugs",
      bug_api_key: `  ${cfgKey}  `,
      reporter: "cfg-reporter@example.com",
    }));
    const cfgRes = runGdd(
      ["bug", "report", "--title", "Config URL test", "--description", "Valid description for config URL check", "--reporter", "   ", "--dry-run", "--json"],
      { env: { XDG_CONFIG_HOME: xdg, GDD_BUG_API_KEY: "   \t " } },
    );
    assert.equal(cfgRes.status, 0, cfgRes.stderr || cfgRes.stdout);
    assert.ok(!cfgRes.stdout.includes(cfgKey));
    const cfgParsed = JSON.parse(cfgRes.stdout);
    assert.equal(cfgParsed.target_url, "https://cfg.example.com/v1/gdd-bugs");
    assert.equal(cfgParsed.auth_mode, "api_key");
    assert.equal(cfgParsed.payload.reporter, "cfg-reporter@example.com");

    const cfgTextDry = runGdd(
      ["bug", "report", "--title", "Config text dry-run", "--description", "Valid description for config text dry-run", "--dry-run"],
      { env: { XDG_CONFIG_HOME: xdg, GDD_BUG_API_KEY: "   " } },
    );
    assert.equal(cfgTextDry.status, 0, cfgTextDry.stderr || cfgTextDry.stdout);
    assert.ok(cfgTextDry.stdout.includes("Auth mode: api_key (configured, value hidden)"));
    assert.ok(!cfgTextDry.stdout.includes(cfgKey));

    await withMockServer(
      (_req, res) => {
        res.writeHead(202, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          accepted: true,
          report_id: "bug_cfg_key_123",
          deduplicated: false,
          auth_mode: "api_key",
          account: "cfg-org",
        }));
      },
      async ({ url, requests }) => {
        const fallthroughLive = await runGddAsync(
          ["bug", "report", "--title", "Whitespace env fallthrough", "--description", "Valid description for whitespace GDD_BUG_API_KEY fallthrough", "--json"],
          { env: { XDG_CONFIG_HOME: xdg, GDD_BUG_API_URL: url, GDD_BUG_API_KEY: "   " } },
        );
        assert.equal(fallthroughLive.status, 0, fallthroughLive.stderr || fallthroughLive.stdout);
        assert.ok(!fallthroughLive.stdout.includes(cfgKey));
        assert.equal(requests[0].headers.authorization, `Bearer ${cfgKey}`);
        const fallthroughJson = JSON.parse(fallthroughLive.stdout);
        assert.equal(fallthroughJson.auth_mode, "api_key");
        assert.equal(fallthroughJson.account, "cfg-org");
      },
    );

    const envRes = runGdd(
      ["bug", "report", "--title", "Env override test", "--description", "Valid description for env override check", "--dry-run", "--json"],
      { env: { XDG_CONFIG_HOME: xdg, GDD_BUG_API_URL: "https://env.example.com/v1/gdd-bugs" } },
    );
    assert.equal(envRes.status, 0);
    assert.equal(JSON.parse(envRes.stdout).target_url, "https://env.example.com/v1/gdd-bugs");

    // 4. Unknown key, null value, or >200-char reporter in user config -> invalid_config (rule 17)
    writeFileSync(cfgPath, JSON.stringify({ bug_api_url: "https://cfg.example.com/v1/gdd-bugs", unexpected_key: "nope" }));
    const badCfg = runGdd(
      ["bug", "report", "--title", "Bad config test", "--description", "Valid description for bad config test", "--dry-run", "--json"],
      { env: { XDG_CONFIG_HOME: xdg } },
    );
    assert.equal(badCfg.status, 1);
    assert.equal(JSON.parse(badCfg.stdout).code, "invalid_config");

    writeFileSync(cfgPath, JSON.stringify({ bug_api_url: null }));
    const nullCfg = runGdd(
      ["bug", "report", "--title", "Null config test", "--description", "Valid description for null config test", "--dry-run", "--json"],
      { env: { XDG_CONFIG_HOME: xdg } },
    );
    assert.equal(nullCfg.status, 1);
    assert.equal(JSON.parse(nullCfg.stdout).code, "invalid_config");

    writeFileSync(cfgPath, JSON.stringify({ reporter: "r".repeat(205) }));
    const longRepCfg = runGdd(
      ["bug", "report", "--title", "Long reporter config", "--description", "Valid description for long reporter config", "--dry-run", "--json"],
      { env: { XDG_CONFIG_HOME: xdg } },
    );
    assert.equal(longRepCfg.status, 1);
    assert.equal(JSON.parse(longRepCfg.stdout).code, "invalid_config");

    // 5. Non-http(s) URL scheme -> invalid_config (rule 17)
    rmSync(cfgPath, { force: true });
    const badProto = runGdd(
      ["bug", "report", "--title", "Bad proto test", "--description", "Valid description for bad proto test", "--dry-run", "--json"],
      { env: { XDG_CONFIG_HOME: xdg, GDD_BUG_API_URL: "file:///etc/passwd" } },
    );
    assert.equal(badProto.status, 1);
    assert.equal(JSON.parse(badProto.stdout).code, "invalid_config");
  } finally {
    rmSync(xdg, { recursive: true, force: true });
  }
});

// verifies: B-fa2ad83d, B-e998c944, B-683645eb
test("help bug / bug report, contract, and rendered adopter instructions include ./gdd bug report", () => {
  const helpBug = runGdd(["help", "bug"]);
  assert.equal(helpBug.status, 0);
  assert.ok(helpBug.stdout.includes("bug report"));

  const bugDashHelp = runGdd(["bug", "--help"]);
  assert.equal(bugDashHelp.status, 0);
  assert.ok(bugDashHelp.stdout.includes("bug report"));

  const cmdHelp = runGdd(["bug", "report", "--help"]);
  assert.equal(cmdHelp.status, 0);
  assert.ok(cmdHelp.stdout.startsWith("Usage: gdd bug report"));
  assert.ok(cmdHelp.stdout.includes("--stdin-json"));
  assert.ok(cmdHelp.stdout.includes("zero key setup"));
  assert.ok(cmdHelp.stdout.includes("GDD_BUG_API_KEY"));
  assert.ok(!cmdHelp.stdout.includes("--goal"), "bug report help must not leak --goal");

  const helpJson = runGdd(["help", "--json"]);
  assert.equal(helpJson.status, 0);
  assert.ok(JSON.parse(helpJson.stdout).commands.includes("bug report"));

  for (const surface of [
    ".claude/commands/ro-bug.md",
    ".claude/skills/ro-bug/SKILL.md",
    ".agents/skills/ro-bug/SKILL.md",
    ".codex/skills/ro-bug/SKILL.md",
    ".pi/skills/ro-bug/SKILL.md",
    ".grok/skills/ro-bug/SKILL.md",
    ".github/prompts/ro-bug.prompt.md",
  ]) {
    const content = readFileSync(join(REPO_ROOT, surface), "utf8");
    assert.ok(content.includes("./gdd bug report"), `${surface} must document ./gdd bug report`);
    assert.ok(content.includes("./gdd help bug report"), `${surface} must document ./gdd help bug report`);
    assert.ok(content.includes("zero key setup"), `${surface} must document zero key setup`);
    assert.ok(content.includes("optional `GDD_BUG_API_KEY`"), `${surface} must document optional GDD_BUG_API_KEY`);
    assert.ok(content.includes("gdd-bugs@agentmail.to"), `${surface} must retain gdd-bugs@agentmail.to fallback`);
  }
});

// verifies: B-42eaa03c, B-b41b0a96, B-8c8b7197, B-683645eb
test("gdd mcp exposes bug_report with closed hyphenated input schema, matches CLI for dry-run, and withholds stdin-json and evidence-file", () => {
  const xdg = makeTempDir("gdd-xdg-");
  try {
    const requests = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1.0" } } },
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "bug_report",
          arguments: {
            title: "MCP dry-run title",
            description: "MCP dry-run description meeting minimum length",
            "dry-run": true,
          },
        },
      },
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "bug_report",
          arguments: {
            "stdin-json": true,
            "dry-run": true,
          },
        },
      },
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "bug_report",
          arguments: {
            "evidence-file": "/etc/passwd",
            "dry-run": true,
          },
        },
      },
    ];
    const res = runGdd(["mcp"], {
      input: `${requests.map((r) => JSON.stringify(r)).join("\n")}\n`,
      env: { XDG_CONFIG_HOME: xdg },
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const replies = res.stdout.trim().split("\n").map((line) => JSON.parse(line));
    const listReply = replies.find((r) => r.id === 2);
    const tool = listReply.result.tools.find((t) => t.name === "bug_report");
    assert.ok(tool, "tools/list must expose bug_report");
    assert.equal(tool.inputSchema.additionalProperties, false);
    const keys = Object.keys(tool.inputSchema.properties).sort();
    assert.deepEqual(keys, [
      "description",
      "dry-run",
      "idempotency-key",
      "include-status",
      "reporter",
      "repro",
      "severity",
      "title",
    ]);

    const dryCall = replies.find((r) => r.id === 3);
    assert.equal(dryCall.result.isError, false);
    const dryBody = JSON.parse(dryCall.result.content[0].text);
    assert.equal(dryBody.ok, true);
    assert.equal(dryBody.dry_run, true);
    assert.equal(dryBody.auth_mode, "anonymous");
    assert.equal(dryBody.payload.title, "MCP dry-run title");

    const apiKey = "gdd_bug_mcp_key_12345678";
    const keyRes = runGdd(["mcp"], {
      input: `${JSON.stringify(requests[0])}\n${JSON.stringify(requests[2])}\n`,
      env: { XDG_CONFIG_HOME: xdg, GDD_BUG_API_KEY: apiKey },
    });
    assert.equal(keyRes.status, 0, keyRes.stderr || keyRes.stdout);
    assert.ok(!keyRes.stdout.includes(apiKey), "mcp output must never echo GDD_BUG_API_KEY");
    const keyReplies = keyRes.stdout.trim().split("\n").map((line) => JSON.parse(line));
    const keyDryBody = JSON.parse(keyReplies.find((r) => r.id === 3).result.content[0].text);
    assert.equal(keyDryBody.auth_mode, "api_key");

    const stdinCall = replies.find((r) => r.id === 4);
    assert.equal(stdinCall.error?.code, -32602);
    assert.equal(stdinCall.error?.data?.flag, "stdin-json");

    const evidenceCall = replies.find((r) => r.id === 5);
    assert.equal(evidenceCall.error?.code, -32602);
    assert.equal(evidenceCall.error?.data?.flag, "evidence-file");
  } finally {
    rmSync(xdg, { recursive: true, force: true });
  }
});

// verifies: B-d556aab9, B-142ce918
test("scrubSecrets redacts modern token prefixes, quoted Bearer, JSON, YAML, export, and URL credentials idempotently while preserving non-secrets", () => {
  const cases = [
    {
      label: "github_pat_ and ghs_/ghu_/ghr_",
      input: "pat=github_pat_11AAbbCCddEEffGGhh_1234567890abcdef ghs=ghs_1234567890abcdefghij ghu=ghu_1234567890abcdefghij ghr=ghr_1234567890abcdefghij",
      forbidden: ["github_pat_11AA", "ghs_1234567890", "ghu_1234567890", "ghr_1234567890"],
      required: ["[REDACTED]"],
      minRedactions: 4,
    },
    {
      label: "OpenAI and Anthropic project/service-account/split keys and Slack tokens",
      input: "proj sk-proj-abc123def456 svcacct sk-svcacct-abc123def456 ant sk-ant-api03-abc123-def456 shortant sk-ant-12345678 admin sk-admin-12345678 slack xoxp-1234567890-abcdef",
      forbidden: ["sk-proj-abc123", "sk-svcacct-abc123", "sk-ant-api03-abc123", "sk-ant-12345678", "sk-admin-12345678", "xoxp-1234567890"],
      required: ["[REDACTED]"],
      minRedactions: 6,
    },
    {
      label: "quoted and backticked Authorization Bearer tokens",
      input: [
        'Authorization: Bearer "quoted-bearer-tok"',
        "Authorization: Bearer 'single-bearer-tok'",
        "Authorization: Bearer `backtick-bearer-tok`",
        'Authorization: Bearer "quoted bearer with spaces"',
      ].join("\n"),
      forbidden: ["quoted-bearer-tok", "single-bearer-tok", "backtick-bearer-tok", "quoted bearer with spaces"],
      required: ["Authorization: Bearer [REDACTED]"],
      minRedactions: 4,
    },
    {
      label: "JSON Authorization header values (Bearer, Basic, escaped quotes)",
      input: JSON.stringify({
        h1: { Authorization: "Bearer json-bearer-tok" },
        h2: { authorization: "Basic dXNlcjpwYXNz" },
        h3: { Authorization: 'Bearer "escaped-quoted-tok"' },
      }),
      forbidden: ["json-bearer-tok", "dXNlcjpwYXNz", "escaped-quoted-tok"],
      required: ['"Authorization":"Bearer [REDACTED]"', '"authorization":"[REDACTED]"'],
      minRedactions: 3,
      checkValidJson: true,
    },
    {
      label: "JSON password, api_key, token, secret fields (double and single quoted)",
      input: JSON.stringify({
        password: "json-password-val",
        api_key: "json-api-key-val",
        "api-key": "json-hyphen-key",
        token: "json-token-val",
        secret: "json-secret-val",
        client_secret: "json-client-secret",
        user: "alice",
      }),
      forbidden: ["json-password-val", "json-api-key-val", "json-hyphen-key", "json-token-val", "json-secret-val", "json-client-secret"],
      required: ['"password":"[REDACTED]"', '"api_key":"[REDACTED]"', '"user":"alice"'],
      minRedactions: 6,
      checkValidJson: true,
    },
    {
      label: "Single-quoted dict password and authorization",
      input: "{'Authorization': 'Bearer py-bearer-tok', 'password': 'py-password-val'}",
      forbidden: ["py-bearer-tok", "py-password-val"],
      required: ["'Authorization': 'Bearer [REDACTED]'", "'password': '[REDACTED]'"],
      minRedactions: 2,
    },
    {
      label: "YAML secret lines with unquoted, quoted, list-item, and trailing comment",
      input: [
        "auth:",
        "  api_key: yaml_api_key_123",
        '  password: "yaml password val"',
        "  token: 'yaml_token_val'",
        "  secret: yaml_secret_val # dev secret",
        "  - database_url: postgres://yamluser:yamlpass@db/app",
      ].join("\n"),
      forbidden: ["yaml_api_key_123", "yaml password val", "yaml_token_val", "yaml_secret_val", "yamlpass"],
      required: ["auth:", "api_key: [REDACTED]", 'password: "[REDACTED]"', "token: '[REDACTED]'", "secret: [REDACTED] # dev secret", "- database_url: [REDACTED]"],
      minRedactions: 5,
    },
    {
      label: "export KEY=value inline assignments",
      input: [
        "export API_KEY=export_api_val",
        'export SECRET="export secret val"',
        "export AUTH_TOKEN='export_tok_val'",
        "export DATABASE_URL=postgres://expuser:exppass@host/db",
      ].join("\n"),
      forbidden: ["export_api_val", "export secret val", "export_tok_val", "exppass"],
      required: ["export API_KEY=[REDACTED]", "export SECRET=[REDACTED]", "export AUTH_TOKEN=[REDACTED]", "export DATABASE_URL=[REDACTED]"],
      minRedactions: 4,
    },
    {
      label: "URL credentials across schemes",
      input: "https://alice:hunter2@example.com/v1?x=1 and http://admin:s3cr3t@127.0.0.1:8080/api and redis://:cachepass@cache.internal:6379",
      forbidden: ["alice:hunter2", "admin:s3cr3t", ":cachepass"],
      required: ["https://[REDACTED]@example.com/v1?x=1", "http://[REDACTED]@127.0.0.1:8080/api", "redis://[REDACTED]@cache.internal:6379"],
      minRedactions: 3,
    },
  ];

  for (const c of cases) {
    const p1 = scrubSecrets(c.input);
    assert.ok(p1.redactions >= c.minRedactions, `${c.label}: expected >= ${c.minRedactions} redactions, got ${p1.redactions}`);
    for (const secret of c.forbidden) {
      assert.ok(!p1.text.includes(secret), `${c.label}: leaked ${secret} in ${p1.text}`);
    }
    for (const reqText of c.required) {
      assert.ok(p1.text.includes(reqText), `${c.label}: expected ${reqText} in ${p1.text}`);
    }
    if (c.checkValidJson) {
      assert.doesNotThrow(() => JSON.parse(p1.text), `${c.label}: must preserve valid JSON`);
    }
    const p2 = scrubSecrets(p1.text);
    assert.equal(p2.redactions, 0, `${c.label}: pass 2 must yield 0 redactions`);
    assert.equal(p2.text, p1.text, `${c.label}: pass 2 must be unchanged`);
  }

  // Rule 17 false-positive safety & safe non-secret / already-redacted preservation
  const preservedInputs = [
    "Ordinary bug report without secrets",
    "export NODE_ENV=production PATH=/usr/local/bin",
    "Contact tester@example.com or git@github.com:org/repo.git",
    "Docs at https://example.com:8080/users/@alice?email=user@host.com",
    "Authorization: required for admin endpoints",
    "scrubSecrets: failed on input_tokens: 1200 and token_count: 5",
    JSON.stringify({ token_type: "Bearer", max_tokens: 100, secret_enabled: false, password: "" }),
    "secret:\n  enabled: true\n  password: null\n  token: ~\n  api_key: # unset",
    "Placeholders: ghp_short ghs_test github_pat_example sk-proj- sk-ant-test xoxb-short AKIA123",
    "Already: Authorization: Bearer [REDACTED] and Authorization: Bearer \"[REDACTED]\" and export API_KEY=[REDACTED]",
    '{"Authorization": "Bearer [REDACTED]", "password": "[REDACTED]"}',
    'api_key: [REDACTED]\npassword: "[REDACTED]"',
    "https://[REDACTED]@example.com/api and https://user:[REDACTED]@example.com/api",
  ];
  for (const safe of preservedInputs) {
    const res = scrubSecrets(safe);
    assert.equal(res.redactions, 0, `expected 0 redactions for safe input: ${safe}\nactual: ${res.text}`);
    assert.equal(res.text, safe, `expected unchanged text for safe input: ${safe}`);
  }

  assert.deepEqual(scrubSecrets(""), { text: "", redactions: 0 });
  assert.deepEqual(scrubSecrets(null), { text: "", redactions: 0 });
  assert.deepEqual(scrubSecrets(undefined), { text: "", redactions: 0 });
});

// verifies: B-1d172ac3, B-142ce918, B-d556aab9
test("bug report scrubs --title, --stdin-json environment, reporter, gdd_version, and --include-status before dry-run and POST", async () => {
  const xdg = makeTempDir("gdd-xdg-");
  const activeWorkspace = makeTempDir("gdd-active-");
  const evidencePath = join(xdg, "evidence.yaml");
  const apiKey = "gdd_bug_LIVEKEY111222333444";

  try {
    writeFileSync(
      evidencePath,
      [
        "github_pat_11AAbbCCddEEffGGhh_1234567890abcdef",
        "ghs_1234567890abcdefghij",
        "sk-proj-abc123def456",
        "sk-ant-api03-abc123-def456",
        '{"Authorization": "Bearer json-ev-tok", "password": "json-ev-password"}',
        "api_key: yaml_ev_key_123",
      ].join("\n"),
    );

    const fixtureGoalId = "GOAL-2026-11-scrub-status-fixture";
    const goalDir = join(activeWorkspace, ".gdd", "goals", fixtureGoalId);
    mkdirSync(goalDir, { recursive: true });
    writeFileSync(join(activeWorkspace, ".gdd", "context.json"), JSON.stringify({ active_goal: fixtureGoalId }));
    writeFileSync(join(goalDir, "goal.json"), JSON.stringify({
      id: fixtureGoalId,
      status: "active",
      title: "Fix github_pat_11AAbbCCddEEffGGhh_9999888877776666 leak",
    }));
    writeFileSync(join(goalDir, "graph.json"), JSON.stringify({ nodes: {} }));

    await withMockServer(
      (_req, res) => {
        res.writeHead(202, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ accepted: true, report_id: "bug_ffeeddccbbaa99887766", deduplicated: false }));
      },
      async ({ url, requests }) => {
        // 1. CLI flags: --title, --reporter, --evidence-file, --include-status
        const cliDry = runGdd(
          [
            "bug", "report",
            "--workspace", activeWorkspace,
            "--title", 'Leaked ghp_1234567890abcdefghij1234567890 and Authorization: Bearer "title-tok"',
            "--description", "Description with https://user:titlepass@example.com/v1 and export API_KEY=desc_secret",
            "--repro", "Run token: repro_yaml_tok",
            "--reporter", "dev Authorization: Bearer rep_tok_123",
            "--evidence-file", evidencePath,
            "--include-status",
            "--dry-run",
            "--json",
          ],
          { env: { GDD_BUG_API_URL: url, XDG_CONFIG_HOME: xdg } },
        );
        assert.equal(cliDry.status, 0, cliDry.stderr || cliDry.stdout);
        const cliDryJson = JSON.parse(cliDry.stdout);
        assert.ok(cliDryJson.redactions >= 12, `expected >= 12 redactions, got ${cliDryJson.redactions}`);
        assert.ok(!cliDry.stdout.includes("ghp_1234567890"));
        assert.ok(!cliDry.stdout.includes("title-tok"));
        assert.ok(!cliDry.stdout.includes("titlepass"));
        assert.ok(!cliDry.stdout.includes("desc_secret"));
        assert.ok(!cliDry.stdout.includes("repro_yaml_tok"));
        assert.ok(!cliDry.stdout.includes("rep_tok_123"));
        assert.ok(!cliDry.stdout.includes("github_pat_11AA"));
        assert.ok(!cliDry.stdout.includes("ghs_1234567890"));
        assert.ok(!cliDry.stdout.includes("sk-proj-abc123"));
        assert.ok(!cliDry.stdout.includes("sk-ant-api03-abc123"));
        assert.ok(!cliDry.stdout.includes("json-ev-tok"));
        assert.ok(!cliDry.stdout.includes("json-ev-password"));
        assert.ok(!cliDry.stdout.includes("yaml_ev_key_123"));
        assert.ok(!cliDry.stdout.includes("9999888877776666"));
        assert.ok(cliDryJson.payload.title.includes("[REDACTED]"));
        assert.ok(cliDryJson.payload.reporter.includes("Authorization: Bearer [REDACTED]"));

        // 2. --stdin-json: title, environment strings (and boolean preserved), gdd_version, reporter, live POST
        const stdinBody = JSON.stringify({
          title: "Env leak ghp_1234567890abcdefghij1234567890",
          description: "Stdin payload with sk-svcacct-abc123def456 in description",
          gdd_version: "1.0.0 sk-ant-12345678",
          reporter: "https://bob:bobpass@example.org",
          environment: {
            token: "ghp_1234567890abcdefghij1234567890",
            header: 'Authorization: Bearer "env-quoted-tok"',
            url: "https://svc:svcpass@api.example.com/v1",
            yaml_note: "api_key: env_yaml_key",
            ci: true,
          },
        });
        const stdinDry = runGdd(
          ["bug", "report", "--stdin-json", "--dry-run", "--json"],
          { input: stdinBody, env: { GDD_BUG_API_URL: url, XDG_CONFIG_HOME: xdg } },
        );
        assert.equal(stdinDry.status, 0, stdinDry.stderr || stdinDry.stdout);
        const stdinDryJson = JSON.parse(stdinDry.stdout);
        assert.ok(stdinDryJson.redactions >= 8, `expected >= 8 redactions, got ${stdinDryJson.redactions}`);
        assert.equal(stdinDryJson.payload.title, "Env leak [REDACTED]");
        assert.equal(stdinDryJson.payload.gdd_version, "1.0.0 [REDACTED]");
        assert.equal(stdinDryJson.payload.reporter, "https://[REDACTED]@example.org");
        assert.equal(stdinDryJson.payload.environment.token, "[REDACTED]");
        assert.equal(stdinDryJson.payload.environment.header, "Authorization: Bearer [REDACTED]");
        assert.equal(stdinDryJson.payload.environment.url, "https://[REDACTED]@api.example.com/v1");
        assert.equal(stdinDryJson.payload.environment.yaml_note, "api_key: [REDACTED]");
        assert.equal(stdinDryJson.payload.environment.ci, true);

        const stdinLive = await runGddAsync(
          ["bug", "report", "--stdin-json", "--json"],
          { input: stdinBody, env: { GDD_BUG_API_URL: url, GDD_BUG_API_KEY: apiKey, XDG_CONFIG_HOME: xdg } },
        );
        assert.equal(stdinLive.status, 0, stdinLive.stderr || stdinLive.stdout);
        assert.equal(requests.length, 1);
        for (const rawSecret of ["ghp_1234567890", "sk-svcacct-abc123", "sk-ant-12345678", "bobpass", "env-quoted-tok", "svcpass", "env_yaml_key", apiKey]) {
          assert.ok(!requests[0].bodyText.includes(rawSecret), `POST body leaked ${rawSecret}`);
        }

        // 3. Config defaultReporter fallback is also scrubbed when --reporter is omitted
        const cfgDir = join(xdg, "gdd");
        mkdirSync(cfgDir, { recursive: true });
        writeFileSync(join(cfgDir, "config.json"), JSON.stringify({
          reporter: "ops ghs_1234567890abcdefghij",
        }));
        const cfgRepDry = runGdd(
          ["bug", "report", "--title", "Config reporter scrub check", "--description", "Valid description for default reporter scrub check", "--dry-run", "--json"],
          { env: { GDD_BUG_API_URL: url, XDG_CONFIG_HOME: xdg } },
        );
        assert.equal(cfgRepDry.status, 0, cfgRepDry.stderr || cfgRepDry.stdout);
        const cfgRepJson = JSON.parse(cfgRepDry.stdout);
        assert.equal(cfgRepJson.redactions, 1);
        assert.equal(cfgRepJson.payload.reporter, "ops [REDACTED]");
        rmSync(cfgDir, { recursive: true, force: true });

        // 4. Clean non-secret --title and environment yield 0 redactions
        const cleanStdin = runGdd(
          ["bug", "report", "--stdin-json", "--dry-run", "--json"],
          {
            input: JSON.stringify({
              title: "Clean title with no secrets",
              description: "Clean description reporting ordinary behavior",
              environment: { branch: "main", ci: false },
            }),
            env: { GDD_BUG_API_URL: url, XDG_CONFIG_HOME: xdg },
          },
        );
        assert.equal(cleanStdin.status, 0, cleanStdin.stderr || cleanStdin.stdout);
        const cleanJson = JSON.parse(cleanStdin.stdout);
        assert.equal(cleanJson.redactions, 0);
        assert.equal(cleanJson.payload.title, "Clean title with no secrets");
        assert.equal(cleanJson.payload.environment.branch, "main");
        assert.equal(cleanJson.payload.environment.ci, false);
      },
    );
  } finally {
    rmSync(xdg, { recursive: true, force: true });
    rmSync(activeWorkspace, { recursive: true, force: true });
  }
});

// verifies: B-683645eb
test("HTTP 202 Rule 17 closed-set validation, auth_mode mismatch rejection, account bounds, and compatibility fallback", async () => {
  const xdg = makeTempDir("gdd-xdg-");
  const apiKey = "gdd_bug_rule17_key_12345678";
  let nextResponse = null;

  try {
    await withMockServer(
      (_req, res) => {
        res.writeHead(nextResponse.status ?? 202, { "Content-Type": "application/json" });
        res.end(typeof nextResponse.body === "string" ? nextResponse.body : JSON.stringify(nextResponse.body));
      },
      async ({ url }) => {
        const baseArgs = [
          "bug", "report",
          "--title", "Rule 17 202 check",
          "--description", "Detailed description for Rule 17 202 response validation",
          "--json",
        ];

        // 1. Backwards-compatible 202 omitting auth_mode and account (or null account) in both modes
        nextResponse = { body: { accepted: true, report_id: "  bug_legacy_001  ", deduplicated: false } };
        const anonCompat = await runGddAsync(baseArgs, { env: { GDD_BUG_API_URL: url, XDG_CONFIG_HOME: xdg } });
        assert.equal(anonCompat.status, 0, anonCompat.stderr || anonCompat.stdout);
        const anonCompatJson = JSON.parse(anonCompat.stdout);
        assert.equal(anonCompatJson.report_id, "bug_legacy_001");
        assert.equal(anonCompatJson.auth_mode, "anonymous");
        assert.equal("account" in anonCompatJson, false);

        nextResponse = { body: { accepted: true, report_id: "bug_key_null_acc", deduplicated: false, auth_mode: "api_key", account: null } };
        const keyNullAcc = await runGddAsync(baseArgs, { env: { GDD_BUG_API_URL: url, GDD_BUG_API_KEY: apiKey, XDG_CONFIG_HOME: xdg } });
        assert.equal(keyNullAcc.status, 0, keyNullAcc.stderr || keyNullAcc.stdout);
        const keyNullAccJson = JSON.parse(keyNullAcc.stdout);
        assert.equal(keyNullAccJson.auth_mode, "api_key");
        assert.equal("account" in keyNullAccJson, false);

        // 2. Negative Rule 17 cases in anonymous mode (must refuse intake_request_failed)
        const anonNegatives = [
          { accepted: false, report_id: "bug_1", deduplicated: false },
          { accepted: true, report_id: "bug_1", deduplicated: "false" },
          { accepted: true, report_id: "", deduplicated: false },
          { accepted: true, report_id: "   ", deduplicated: false },
          { accepted: true, report_id: "bug_1\nX-Inject: 1", deduplicated: false },
          { accepted: true, report_id: "bug_\x001", deduplicated: false },
          { accepted: true, report_id: "bug_1", deduplicated: false, auth_mode: "public" },
          { accepted: true, report_id: "bug_1", deduplicated: false, auth_mode: null },
          { accepted: true, report_id: "bug_1", deduplicated: false, auth_mode: 123 },
          { accepted: true, report_id: "bug_1", deduplicated: false, auth_mode: "api_key" },
          { accepted: true, report_id: "bug_1", deduplicated: false, auth_mode: "anonymous", account: "acme" },
          { accepted: true, report_id: "bug_1", deduplicated: false, auth_mode: "anonymous", account: "" },
          { accepted: true, report_id: "bug_1", deduplicated: false, auth_mode: "anonymous", account: 42 },
        ];
        for (const body of anonNegatives) {
          nextResponse = { body };
          const res = await runGddAsync(baseArgs, { env: { GDD_BUG_API_URL: url, XDG_CONFIG_HOME: xdg } });
          assert.equal(res.status, 1, `expected failure for anonymous body: ${JSON.stringify(body)}`);
          assert.equal(JSON.parse(res.stdout).code, "intake_request_failed", JSON.stringify(body));
        }

        // 3. Negative Rule 17 cases in api_key mode (must refuse intake_request_failed)
        const keyNegatives = [
          { accepted: true, report_id: "bug_2", deduplicated: false, auth_mode: "anonymous" },
          { accepted: true, report_id: "bug_2", deduplicated: false, auth_mode: "enterprise" },
          { accepted: true, report_id: "bug_2", deduplicated: false, auth_mode: "api_key", account: 123 },
          { accepted: true, report_id: "bug_2", deduplicated: false, auth_mode: "api_key", account: "" },
          { accepted: true, report_id: "bug_2", deduplicated: false, auth_mode: "api_key", account: "   " },
          { accepted: true, report_id: "bug_2", deduplicated: false, auth_mode: "api_key", account: "acme\ncorp" },
          { accepted: true, report_id: "bug_2", deduplicated: false, auth_mode: "api_key", account: "acme\tcorp" },
          { accepted: true, report_id: "bug_2", deduplicated: false, auth_mode: "api_key", account: "a".repeat(201) },
        ];
        for (const body of keyNegatives) {
          nextResponse = { body };
          const res = await runGddAsync(baseArgs, { env: { GDD_BUG_API_URL: url, GDD_BUG_API_KEY: apiKey, XDG_CONFIG_HOME: xdg } });
          assert.equal(res.status, 1, `expected failure for api_key body: ${JSON.stringify(body)}`);
          assert.ok(!res.stdout.includes(apiKey));
          assert.equal(JSON.parse(res.stdout).code, "intake_request_failed", JSON.stringify(body));
        }

        // 4. Max-bound 200-char account succeeds
        nextResponse = { body: { accepted: true, report_id: "bug_max_acc", deduplicated: false, auth_mode: "api_key", account: ` ${"a".repeat(200)} ` } };
        const maxAccRes = await runGddAsync(baseArgs, { env: { GDD_BUG_API_URL: url, GDD_BUG_API_KEY: apiKey, XDG_CONFIG_HOME: xdg } });
        assert.equal(maxAccRes.status, 0, maxAccRes.stderr || maxAccRes.stdout);
        assert.equal(JSON.parse(maxAccRes.stdout).account.length, 200);
      },
    );
  } finally {
    rmSync(xdg, { recursive: true, force: true });
  }
});

// verifies: B-683645eb
test("HTTP 401 mode-specific refusal without fallback and HTTP 429 closed-set scope normalization", async () => {
  const xdg = makeTempDir("gdd-xdg-");
  const apiKey = "gdd_bug_401_429_key_123456";
  let nextResponse = null;

  try {
    await withMockServer(
      (_req, res) => {
        res.writeHead(nextResponse.status, {
          "Content-Type": "application/json",
          ...(nextResponse.headers || {}),
        });
        res.end(JSON.stringify(nextResponse.body));
      },
      async ({ url, requests }) => {
        const baseArgs = [
          "bug", "report",
          "--title", "401 and 429 check",
          "--description", "Detailed description for 401 and 429 contract checks",
          "--json",
        ];

        // 1. 401 in anonymous mode -> fails closed with fallback email & key setup guidance
        nextResponse = { status: 401, body: { error: "invalid_or_missing_key" } };
        const anon401 = await runGddAsync(baseArgs, { env: { GDD_BUG_API_URL: url, XDG_CONFIG_HOME: xdg } });
        assert.equal(anon401.status, 1);
        assert.equal(requests.length, 1, "401 must not retry");
        const anon401Json = JSON.parse(anon401.stdout);
        assert.equal(anon401Json.code, "intake_unauthorized");
        assert.equal(anon401Json.details.status, 401);
        assert.equal(anon401Json.details.auth_mode, "anonymous");
        assert.equal(anon401Json.details.fallback_email, "gdd-bugs@agentmail.to");
        assert.ok(anon401Json.message.includes("GDD_BUG_API_KEY"));
        assert.ok(anon401Json.message.includes("gdd-bugs@agentmail.to"));

        // 2. 401 in api_key mode -> fails closed without anonymous fallback and never echoes apiKey
        const key401 = await runGddAsync(baseArgs, { env: { GDD_BUG_API_URL: url, GDD_BUG_API_KEY: apiKey, XDG_CONFIG_HOME: xdg } });
        assert.equal(key401.status, 1);
        assert.equal(requests.length, 2, "401 must not retry or downgrade to anonymous");
        assert.ok(!key401.stdout.includes(apiKey));
        const key401Json = JSON.parse(key401.stdout);
        assert.equal(key401Json.code, "intake_unauthorized");
        assert.equal(key401Json.details.status, 401);
        assert.equal(key401Json.details.auth_mode, "api_key");
        assert.equal("fallback_email" in key401Json.details, false);
        assert.ok(key401Json.message.includes("not downgraded to anonymous"));

        // 3. 429 closed-set scope normalization + public fallback email
        const scopeCases = [
          { rawScope: "edge", expectedScope: "edge", expectEmail: true, bodyRetry: 60 },
          { rawScope: "public_ip", expectedScope: "public_ip", expectEmail: true, headerRetry: "90" },
          { rawScope: "public_daily", expectedScope: "public_daily", expectEmail: true },
          { rawScope: "key", expectedScope: "key", expectEmail: false, bodyRetry: 45 },
          { rawScope: "ip", expectedScope: "ip", expectEmail: false, bodyRetry: 30 },
          { rawScope: "global", expectedScope: "global", expectEmail: false, bodyRetry: 120 },
          { rawScope: "unrecognized_bucket", expectedScope: "unknown", expectEmail: false },
          { rawScope: 999, expectedScope: "unknown", expectEmail: false },
        ];
        for (const c of scopeCases) {
          nextResponse = {
            status: 429,
            headers: c.headerRetry ? { "Retry-After": c.headerRetry } : {},
            body: {
              error: "rate_limit_exceeded",
              scope: c.rawScope,
              ...(c.bodyRetry !== undefined ? { retry_after_seconds: c.bodyRetry } : {}),
            },
          };
          const res429 = await runGddAsync(baseArgs, { env: { GDD_BUG_API_URL: url, XDG_CONFIG_HOME: xdg } });
          assert.equal(res429.status, 1);
          const json429 = JSON.parse(res429.stdout);
          assert.equal(json429.code, "intake_rate_limited");
          assert.equal(json429.details.status, 429);
          assert.equal(json429.details.scope, c.expectedScope);
          const expectedRetry = c.bodyRetry ?? (c.headerRetry ? Number(c.headerRetry) : 600);
          assert.equal(json429.details.retry_after_seconds, expectedRetry);
          if (c.expectEmail) {
            assert.equal(json429.details.fallback_email, "gdd-bugs@agentmail.to");
            assert.ok(json429.message.includes("gdd-bugs@agentmail.to"), json429.message);
          } else {
            assert.equal("fallback_email" in json429.details, false, c.expectedScope);
            assert.ok(!json429.message.includes("gdd-bugs@agentmail.to"), json429.message);
          }
        }
      },
    );
  } finally {
    rmSync(xdg, { recursive: true, force: true });
  }
});

// verifies: B-6d9a97d6, B-683645eb
test("contract drops missing_api_key from bug report refusal_codes and describes GDD_BUG_API_KEY as optional", () => {
  const res = runGdd(["contract", "--json"]);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.stale, false, "checked-in contract.json must be current");
  const bugReportContract = parsed.contract.commands["bug report"];
  assert.ok(bugReportContract, "contract must include bug report");
  assert.equal(bugReportContract.refusal_codes.includes("missing_api_key"), false);
  const keyDesc = parsed.contract.environment.GDD_BUG_API_KEY.description;
  assert.match(keyDesc, /optional/i);
  assert.match(keyDesc, /anonymous/i);
});

// verifies: B-571663b9, B-0677de19, B-4ecb77d3, B-142ce918
test("scrubSecrets and bug report --dry-run redact PEM private keys, Authorization Basic headers, and npm/glpat/Stripe/Google/Slack secrets idempotently", () => {
  const opensshKey = [
    "-----BEGIN OPENSSH PRIVATE KEY-----",
    "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW",
    "QyNTUxOQAAACBFAKEKEYDATA0123456789ABCDEF",
    "-----END OPENSSH PRIVATE KEY-----",
  ].join("\n");
  const pkcs8Key = [
    "-----BEGIN PRIVATE KEY-----",
    "MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQDfFAKE=",
    "-----END PRIVATE KEY-----",
  ].join("\n");
  const rsaKey = [
    "-----BEGIN RSA PRIVATE KEY-----",
    "MIIEowIBAAKCAQEAFAKE==",
    "-----END RSA PRIVATE KEY-----",
  ].join("\n");
  const sixTokens = [
    "npm=npm_AbCdEfGhIjKlMnOpQrStUvWxYz1234",
    "gl=glpat-AbCdEf1234567890_xyz",
    "stripe=sk_live_51FakeKeyAbCdEf1234567890",
    "google=AIzaSyFakeGoogleApiKey0123456789",
    "slacktok=xoxc-1234567890-1234567890-abcdef",
    "slackhook=https://hooks.slack.com/services/T00000000/B00000000/FakeWebhookSecret123",
  ].join("\n");

  const cases = [
    {
      label: "PEM private-key blocks",
      input: `Leaked keys:\n${opensshKey}\nand pkcs8:\n${pkcs8Key}\nand rsa:\n${rsaKey}`,
      forbidden: ["b3BlbnNzaC1rZXkt", "MIIEvgIBADANBgkqh", "MIIEowIBAAKCAQEAFAKE", "PRIVATE KEY-----"],
      required: ["[REDACTED]"],
      minRedactions: 3,
    },
    {
      label: "Authorization Basic credentials (plain, quoted, backticked)",
      input: [
        "Authorization: Basic dXNlcjpwYXNz",
        'Authorization: Basic "dXNlcjI6cGFzczI="',
        "Authorization: Basic 'dXNlcjM6cGFzczM='",
        "Authorization: Basic `dXNlcjQ6cGFzczQ=`",
      ].join("\n"),
      forbidden: ["dXNlcjpwYXNz", "dXNlcjI6cGFzczI=", "dXNlcjM6cGFzczM=", "dXNlcjQ6cGFzczQ="],
      required: ["Authorization: Basic [REDACTED]"],
      minRedactions: 4,
    },
    {
      label: "npm, GitLab, Stripe, Google, Slack xoxc and webhook URL",
      input: sixTokens,
      forbidden: ["npm_AbCdEf", "glpat-AbCdEf", "sk_live_51Fake", "AIzaSyFake", "xoxc-1234567890", "hooks.slack.com/services/T00000000"],
      required: ["npm=[REDACTED]", "gl=[REDACTED]", "stripe=[REDACTED]", "google=[REDACTED]", "slacktok=[REDACTED]", "slackhook=[REDACTED]"],
      minRedactions: 6,
    },
  ];

  for (const c of cases) {
    const p1 = scrubSecrets(c.input);
    assert.ok(p1.redactions >= c.minRedactions, `${c.label}: expected >= ${c.minRedactions} redactions, got ${p1.redactions}`);
    for (const secret of c.forbidden) assert.equal(p1.text.includes(secret), false, `${c.label}: leaked ${secret}`);
    for (const reqText of c.required) assert.equal(p1.text.includes(reqText), true, `${c.label}: missing ${reqText}`);
    const p2 = scrubSecrets(p1.text);
    assert.equal(p2.redactions, 0, `${c.label}: second pass must yield 0 redactions`);
    assert.equal(p2.text, p1.text, `${c.label}: second pass must be unchanged`);
  }

  for (const safe of [
    "npm_config_registry=https://registry.npmjs.org and npm_lifecycle_event=test",
    "Authorization: Basic [REDACTED]",
    'Authorization: Basic "[REDACTED]"',
    "Authorization: Basic '[REDACTED]'",
  ]) {
    const safeRes = scrubSecrets(safe);
    assert.equal(safeRes.redactions, 0, `safe input must not redact: ${safe}`);
    assert.equal(safeRes.text, safe);
  }

  // CLI --dry-run checks that live payload POSTed to intake URL contains [REDACTED] and omits all secrets.
  const xdg = makeTempDir("gdd-xdg-redaction-");
  try {
    for (const cliCase of [
      { title: "PEM leak check", description: opensshKey, minRedactions: 1, forbidden: ["b3BlbnNzaC1rZXkt", "OPENSSH PRIVATE KEY"] },
      { title: "Basic auth check", description: "Header: Authorization: Basic dXNlcjpwYXNz", minRedactions: 1, forbidden: ["dXNlcjpwYXNz"] },
      { title: "Six tokens check", description: sixTokens, minRedactions: 6, forbidden: ["npm_AbCdEf", "glpat-AbCdEf", "sk_live_51Fake", "AIzaSyFake", "xoxc-1234567890", "T00000000/B00000000"] },
    ]) {
      const cliRes = runGdd(["bug", "report", "--dry-run", "--json", "--title", cliCase.title, "--description", cliCase.description], { env: { XDG_CONFIG_HOME: xdg } });
      assert.equal(cliRes.status, 0, cliRes.stderr || cliRes.stdout);
      const dry = JSON.parse(cliRes.stdout);
      assert.equal(dry.ok, true);
      assert.ok(dry.redactions >= cliCase.minRedactions, `${cliCase.title}: expected >= ${cliCase.minRedactions}, got ${dry.redactions}`);
      for (const secret of cliCase.forbidden) {
        assert.equal(dry.payload.description.includes(secret), false, `${cliCase.title}: dry-run payload leaked ${secret}`);
      }
      assert.ok(dry.payload.description.includes("[REDACTED]"));
    }
  } finally {
    rmSync(xdg, { recursive: true, force: true });
  }
});

// verifies: B-4ecb77d3, B-683645eb, B-8c8b7197
test("Slice 2 hardening: xai/JWT redaction, non-loopback http refusal, --evidence-file symlink/size checks, and redirect:error", async () => {
  const { symlinkSync } = await import("node:fs");
  const fakeXai = "xai-AbCdEfGhIjKlMnOpQrStUvWxYz123456";
  const fakeJwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
  const scrubbed = scrubSecrets(`xai=${fakeXai} jwt=${fakeJwt} normal=eyJshort.only`);
  assert.equal(scrubbed.redactions, 2);
  assert.equal(scrubbed.text.includes(fakeXai), false);
  assert.equal(scrubbed.text.includes(fakeJwt), false);
  assert.ok(scrubbed.text.includes("normal=eyJshort.only"));
  assert.equal(scrubSecrets(scrubbed.text).redactions, 0);

  const xdg = makeTempDir("gdd-slice2-bug-");
  try {
    // Non-loopback plain http:// refused (invalid_config)
    const badHttp = runGdd(
      ["bug", "report", "--title", "HTTP check", "--description", "Valid description for http URL check", "--dry-run", "--json"],
      { env: { GDD_BUG_API_URL: "http://example.com/v1/gdd-bugs", XDG_CONFIG_HOME: xdg } },
    );
    assert.equal(badHttp.status, 1);
    assert.equal(JSON.parse(badHttp.stdout).code, "invalid_config");

    // Loopback http:// (localhost) allowed on dry-run
    const okLoopback = runGdd(
      ["bug", "report", "--title", "Loopback check", "--description", "Valid description for loopback check", "--dry-run", "--json"],
      { env: { GDD_BUG_API_URL: "http://localhost:8787/v1/gdd-bugs", XDG_CONFIG_HOME: xdg } },
    );
    assert.equal(okLoopback.status, 0, okLoopback.stderr || okLoopback.stdout);

    // Oversized --evidence-file refused with payload_too_large before reading
    const bigFile = join(xdg, "too-big.log");
    writeFileSync(bigFile, "x".repeat(MAX_STDIN_BYTES + 1));
    const bigRes = runGdd(
      ["bug", "report", "--title", "Big file check", "--description", "Valid description for size cap check", "--evidence-file", bigFile, "--dry-run", "--json"],
      { env: { XDG_CONFIG_HOME: xdg } },
    );
    assert.equal(bigRes.status, 1);
    assert.equal(JSON.parse(bigRes.stdout).code, "payload_too_large");

    // Symlink --evidence-file refused with invalid_value
    const realFile = join(xdg, "real.log");
    const linkFile = join(xdg, "link.log");
    writeFileSync(realFile, "real log line");
    let linked = false;
    try {
      symlinkSync(realFile, linkFile);
      linked = true;
    } catch (error) {
      if (!["EPERM", "EROFS", "EACCES"].includes(error?.code)) throw error;
    }
    if (linked) {
      const linkRes = runGdd(
        ["bug", "report", "--title", "Symlink check", "--description", "Valid description for symlink check", "--evidence-file", linkFile, "--dry-run", "--json"],
        { env: { XDG_CONFIG_HOME: xdg } },
      );
      assert.equal(linkRes.status, 1);
      assert.equal(JSON.parse(linkRes.stdout).code, "invalid_value");
    }

    // fetchImpl receives redirect: "error"
    let seenInit = null;
    const prevXdg = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = xdg;
    try {
      await runBugReport({
        workspace: REPO_ROOT,
        dryRun: false,
        title: "Redirect check",
        description: "Verify fetchImpl receives redirect error policy",
        fetchImpl: async (_url, init) => {
          seenInit = init;
          return {
            status: 202,
            text: async () => JSON.stringify({ accepted: true, report_id: "bug_redir_123", deduplicated: false, auth_mode: "anonymous" }),
          };
        },
      });
    } finally {
      if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = prevXdg;
    }
    assert.equal(seenInit?.redirect, "error");
  } finally {
    rmSync(xdg, { recursive: true, force: true });
  }
});
