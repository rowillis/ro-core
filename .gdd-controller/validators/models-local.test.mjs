// Process designer: Rodney Willis
// A local rung in .gdd/models.json: `models set` reads the key=value form,
// the schema states both rung shapes, and `models resolve` and `next` report
// a local rung reachable only when its harness CLI resolves and its endpoint
// lists the model on GET /v1/models.
import { fixtureDir } from "./fixture-temp.mjs";
import { withPath } from "./fakegit-fixture.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { delimiter, join } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { recordedRung } from "../lib/models.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

// The fixture server runs in this process, so the controller must run
// asynchronously or it would block the server it probes.
function gdd(root, args, env = process.env) {
  const childEnv = Object.hasOwn(env, "PATH") ? withPath(env, env.PATH) : env;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [controller, "--workspace", root, "--actor", "tester", ...args], { env: childEnv });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", () => {
      if (!stdout) return reject(new Error(`no output from: ${args.join(" ")}\n${stderr}`));
      resolve(JSON.parse(stdout));
    });
  });
}

async function workspace() {
  const root = fixtureDir("gdd-local-rung-");
  assert.equal((await gdd(root, ["init"])).ok, true);
  return root;
}

/** A PATH holding only stub executables by these names. */
function stubPath(names) {
  const bin = fixtureDir("gdd-local-bin-");
  for (const name of names) {
    writeFileSync(join(bin, name), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, name), 0o755);
  }
  return bin;
}

const json = (response, status, body) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

// One fixture server whose answer each test chooses by path prefix.
const seen = [];
const routes = {
  "/lists": (request, response) => {
    seen.push(request.headers.authorization ?? null);
    json(response, 200, { object: "list", data: [{ id: "other-model" }, { id: "qwen3.8-flash", context_length: 32768 }] });
  },
  // context_length in each form the reader does not take: ignored.
  "/badctx": (request, response) => json(response, 200, { data: [{ id: "a", context_length: 0 }, { id: "b", context_length: 1.5 }, { id: "c", context_length: "4096" }, { id: "d", context_length: -1 }, { id: "e" }] }),
  "/other": (request, response) => json(response, 200, { data: [{ id: "other-model" }] }),
  "/corpus": (request, response) => json(response, 200, { data: [...MODEL_ID_CORPUS, EVERY_ADMITTED].map((id) => ({ id })) }),
  "/html": (request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<html>not a list</html>");
  },
  "/noid": (request, response) => json(response, 200, { data: [{ id: "qwen3.8-flash" }, { name: "x" }] }),
  "/nodata": (request, response) => json(response, 200, [{ id: "qwen3.8-flash" }]),
  "/status": (request, response) => json(response, 500, { data: [{ id: "qwen3.8-flash" }] }),
  // A hosted list that needs a key: 401 without one, the list with one.
  "/guarded": (request, response) => {
    if (request.headers.authorization) { routes["/lists"](request, response); return; }
    seen.push(null);
    json(response, 401, { error: "unauthorized" });
  },
  // Refusals whatever is sent.
  "/locked": (request, response) => json(response, 401, { error: "unauthorized" }),
  "/forbidden": (request, response) => json(response, 403, { error: "forbidden" }),
  "/silent": () => { /* never answers */ },
  // A redirect to a list: not a 200, so not read as one.
  "/redirect": (request, response) => {
    response.writeHead(302, { location: `${base}/lists/v1/models` });
    response.end();
  },
  // A delayed list, with enough margin for the child probe to start under load.
  "/slow": (request, response) => {
    setTimeout(() => json(response, 200, { data: [{ id: "qwen3.8-flash" }] }), 100);
  },
  // An error status sent at once, its body never finished.
  "/badslow": (request, response) => {
    response.writeHead(503, { "content-type": "application/json" });
    response.write("{");
  },
};
let server;
let base;
before(async () => {
  server = createServer((request, response) => {
    // A catalog at a path of the rung's own choosing (probe=/catalog).
    if (request.url === "/custom/catalog") { routes["/lists"](request, response); return; }
    // A provider whose OpenAI base is not <host>/v1, shaped like DeepInfra's.
    if (request.url === "/deepinfra/v1/openai/models") { routes["/lists"](request, response); return; }
    const prefix = Object.keys(routes).find((key) => request.url === `${key}/v1/models`);
    if (!prefix) { response.writeHead(404); response.end(); return; }
    routes[prefix](request, response);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

const LOCAL = "local model=qwen3.8-flash format=openai endpoint=http://127.0.0.1:11234/";

// verifies: B-afe7a66c
test("models set writes a local rung from the key=value form beside a hosted rung", async () => {
  const root = await workspace();
  const set = await gdd(root, ["models", "set", "--role", "coder", "--rung", `${LOCAL} reasoning=high api_key_env=LOCAL_KEY`, "--rung", "codex gpt-6.1-sol high", "--rotate", "1", "--approved-by", "rodney"]);
  assert.equal(set.ok, true, JSON.stringify(set));
  const models = JSON.parse(readFileSync(join(root, ".gdd/models.json"), "utf8"));
  assert.deepEqual(models.roles.coder, [
    { provider: "local", format: "openai", endpoint: "http://127.0.0.1:11234", model: "qwen3.8-flash", reasoning: "high", api_key_env: "LOCAL_KEY" },
    { provider: "codex", model: "gpt-6.1-sol", reasoning: "high" },
  ]);
  assert.deepEqual(models.rotate, { coder: [1] });
  assert.ok(set.changes.includes("~models.json coder -> local qwen3.8-flash openai http://127.0.0.1:11234 -> codex gpt-6.1-sol high"), JSON.stringify(set.changes));

  const bare = await gdd(root, ["models", "set", "--role", "certifier", "--rung", "local format=anthropic endpoint=https://models.example.test:8443/api model=m1", "--approved-by", "rodney"]);
  assert.equal(bare.ok, true, JSON.stringify(bare));
  assert.deepEqual(JSON.parse(readFileSync(join(root, ".gdd/models.json"), "utf8")).roles.certifier, [
    { provider: "local", format: "anthropic", endpoint: "https://models.example.test:8443/api", model: "m1" },
  ]);
  assert.equal((await gdd(root, ["models", "show"])).ok, true);
});

// verifies: B-afe7a66c
test("models set writes a three-part hosted rung exactly as before", async () => {
  const root = await workspace();
  const set = await gdd(root, ["models", "set", "--role", "tasker", "--rung", "grok grok-4.6 low", "--approved-by", "rodney"]);
  assert.equal(set.ok, true);
  assert.deepEqual(JSON.parse(readFileSync(join(root, ".gdd/models.json"), "utf8")).roles.tasker, [{ provider: "grok", model: "grok-4.6", reasoning: "low" }]);
  assert.ok(set.changes.includes("~models.json tasker -> grok grok-4.6 low"));
});

// verifies: B-afe7a66c
test("models set refuses each malformed part of a local rung with invalid_value naming the part, and writes nothing", async () => {
  const root = await workspace();
  const before = readFileSync(join(root, ".gdd/models.json"), "utf8");
  const cases = [
    ["local format=openai endpoint=http://h:1", "model"],
    ["local model=m endpoint=http://h:1", "format"],
    ["local model=m format=openai", "endpoint"],
    ["local model=m format=gemini endpoint=http://h:1", "format=gemini"],
    ["local model=-m format=openai endpoint=http://h:1", "model=-m"],
    ["local model=m format=openai endpoint=http://h:1 reasoning=ultra", "reasoning=ultra"],
    ["local model=m format=openai endpoint=http://h:1 api_key_env=lower", "api_key_env=lower"],
    ["local model=m format=openai endpoint=http://h:1 api_key_env=sk-abc123", "api_key_env=sk-abc123"],
    ["local model=m format=openai endpoint=http://h:1 model=n", "model=n"],
    ["local model=m format=openai endpoint=http://h:1 port=1", "port=1"],
    ["local model=m format=openai endpoint=http://h:1 stray", "stray"],
    ["local model=m format=openai  endpoint=http://h:1", "''"],
    ["local model= format=openai endpoint=http://h:1", "model="],
    ["local", "model"],
    ["local model=m format=openai endpoint=ftp://h:1", "endpoint=ftp://h:1"],
    ["local model=m format=openai endpoint=h:1", "endpoint=h:1"],
    ["local model=m format=openai endpoint=http://", "endpoint=http://"],
    ["local model=m format=openai endpoint=http://h:1/?x=1", "endpoint=http://h:1/?x=1"],
    ["local model=m format=openai endpoint=http://h:1#top", "endpoint=http://h:1#top"],
    ["local model=m format=openai endpoint=http://user:pw@h:1", "endpoint=http://user:pw@h:1"],
    ["local model=m format=openai endpoint=http://h:99999", "endpoint=http://h:99999"],
    ["local model=m format=openai endpoint=/v1", "endpoint=/v1"],
  ];
  for (const [value, part] of cases) {
    const refused = await gdd(root, ["models", "set", "--role", "coder", "--rung", value, "--approved-by", "rodney"]);
    assert.equal(refused.code, "invalid_value", `${value}: ${JSON.stringify(refused)}`);
    assert.ok(refused.message.includes(part), `${value}: message should name ${part}: ${refused.message}`);
  }
  for (const value of ["codex gpt-6.1-sol", "ollama m high", "codex m high extra"]) {
    const refused = await gdd(root, ["models", "set", "--role", "coder", "--rung", value, "--approved-by", "rodney"]);
    assert.equal(refused.code, "invalid_value", `${value}: ${JSON.stringify(refused)}`);
  }
  assert.equal(readFileSync(join(root, ".gdd/models.json"), "utf8"), before);
});

// verifies: B-afe7a66c
test("readModels refuses a hand-written rung that matches neither shape", async () => {
  const root = await workspace();
  const models = JSON.parse(readFileSync(join(root, ".gdd/models.json"), "utf8"));
  const write = (rung) => writeFileSync(join(root, ".gdd/models.json"), JSON.stringify({ ...models, roles: { ...models.roles, coder: [rung] } }));
  for (const rung of [
    { provider: "local", model: "m", endpoint: "http://h:1" },
    { provider: "local", format: "openai", endpoint: "http://h:1/", model: "m" },
    { provider: "local", format: "openai", endpoint: "http://h:1?x", model: "m" },
    { provider: "local", format: "openai", endpoint: "http://h:1", model: "m", api_key: "sk-123" },
    { provider: "codex", format: "openai", endpoint: "http://h:1", model: "m", reasoning: "high" },
    { provider: "codex", model: "m" },
    { provider: "mlx", model: "m", reasoning: "high" },
  ]) {
    write(rung);
    const refused = await gdd(root, ["models", "show"]);
    assert.equal(refused.code, "malformed_models", `${JSON.stringify(rung)}: ${JSON.stringify(refused)}`);
  }
  write({ provider: "local", format: "openai", endpoint: "http://h:1", model: "m" });
  assert.equal((await gdd(root, ["models", "show"])).ok, true);
});

// verifies: B-afe7a66c
test("models set writes a served rung under provider served, models show prints it, and local stays an accepted alias", async () => {
  const root = await workspace();
  const set = await gdd(root, ["models", "set", "--role", "coder", "--rung", "served harness=codex model=qwen3.8-flash format=openai endpoint=http://127.0.0.1:11234/ api_key_env=SERVED_KEY", "--rung", "local model=m1 format=anthropic endpoint=http://127.0.0.1:11235", "--approved-by", "rodney"]);
  assert.equal(set.ok, true, JSON.stringify(set));
  const models = JSON.parse(readFileSync(join(root, ".gdd/models.json"), "utf8"));
  assert.deepEqual(models.roles.coder, [
    { provider: "served", harness: "codex", format: "openai", endpoint: "http://127.0.0.1:11234", model: "qwen3.8-flash", api_key_env: "SERVED_KEY" },
    { provider: "local", format: "anthropic", endpoint: "http://127.0.0.1:11235", model: "m1" },
  ]);
  assert.ok(set.changes.includes("~models.json coder -> served qwen3.8-flash openai http://127.0.0.1:11234 -> local m1 anthropic http://127.0.0.1:11235"), JSON.stringify(set.changes));
  const shown = await gdd(root, ["models", "show"]);
  assert.equal(shown.ok, true, JSON.stringify(shown));
  assert.deepEqual(JSON.stringify(shown).includes('"provider":"served"'), true, JSON.stringify(shown));

  const malformed = await gdd(root, ["models", "set", "--role", "coder", "--rung", "served harness=codex model=m format=gemini endpoint=http://h:1", "--approved-by", "rodney"]);
  assert.equal(malformed.code, "invalid_value", JSON.stringify(malformed));
  assert.match(malformed.message, /--rung served part format=gemini/);
  assert.deepEqual(JSON.parse(readFileSync(join(root, ".gdd/models.json"), "utf8")), models, "a refused served rung writes nothing");
});

// verifies: B-afe7a66c, B-c304a7db
test("a served rung's endpoint is its base_url as written, while the local alias keeps endpoint + /v1 for openai", async () => {
  const root = await workspace();
  const set = await gdd(root, ["models", "set", "--role", "advisor",
    "--rung", `served harness=codex model=qwen3.8-flash format=openai endpoint=${base}/lists/v1`,
    "--rung", `local model=qwen3.8-flash format=openai endpoint=${base}/lists`,
    "--rung", `served harness=codex model=qwen3.8-flash format=openai endpoint=${base}/lists`,
    "--approved-by", "rodney"]);
  assert.equal(set.ok, true, JSON.stringify(set));
  const resolved = await gdd(root, ["models", "resolve", "--role", "advisor"], { ...process.env, PATH: stubPath(["codex"]) });
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  const [served, local, unjoined] = resolved.rungs;
  const harnessFields = ({ harness, reachable, base_url, context_length, probe_result, command }) => ({ harness, reachable, base_url, context_length, probe_result, command });
  assert.deepEqual(harnessFields(served), { harness: "codex", reachable: true, base_url: `${base}/lists/v1`, context_length: 32768, probe_result: "proven", command: "codex" }, JSON.stringify(served));
  assert.deepEqual(harnessFields(local), harnessFields(served), "the local alias reaches the same base and probe URL by its + /v1 arithmetic");
  assert.deepEqual([unjoined.reachable, unjoined.unreachable_reason], [false, "endpoint_unreadable"], "a served endpoint is not joined with /v1, so <endpoint>/models is probed");
});

// verifies: B-c304a7db, B-48b0a351
test("an endpoint shaped like DeepInfra's is the base_url, probed at endpoint + /models", async () => {
  const root = await workspace();
  const endpoint = `${base}/deepinfra/v1/openai`;
  const set = await gdd(root, ["models", "set", "--role", "advisor", "--rung", `served harness=codex model=qwen3.8-flash format=openai endpoint=${endpoint}`, "--approved-by", "rodney"]);
  assert.equal(set.ok, true, JSON.stringify(set));
  const resolved = await gdd(root, ["models", "resolve", "--role", "advisor"], { ...process.env, PATH: stubPath(["codex"]) });
  assert.deepEqual([resolved.rungs[0].reachable, resolved.rungs[0].base_url, resolved.rungs[0].probe_result], [true, endpoint, "proven"], JSON.stringify(resolved.rungs[0]));
});

// verifies: B-afe7a66c, B-c6d58b95
test("the schema refuses a hosted rung whose provider is served, and a described provider named served", async () => {
  const root = await workspace();
  const models = JSON.parse(readFileSync(join(root, ".gdd/models.json"), "utf8"));
  writeFileSync(join(root, ".gdd/models.json"), JSON.stringify({ ...models, roles: { ...models.roles, coder: [{ provider: "served", model: "m", reasoning: "high" }] } }));
  assert.equal((await gdd(root, ["models", "show"])).code, "malformed_models");
  const description = { command: "acme", launch: ["{model}", "{prompt}", "{permissions}"], permissions: { read_only: [], workspace_write: [] }, reasoning: Object.fromEntries(["none", "minimal", "low", "medium", "high", "xhigh", "max"].map((level) => [level, []])), usage: "none" };
  writeFileSync(join(root, ".gdd/models.json"), JSON.stringify({ ...models, providers: { served: description } }));
  assert.equal((await gdd(root, ["models", "show"])).code, "malformed_models");
  writeFileSync(join(root, ".gdd/models.json"), JSON.stringify({ ...models, roles: { ...models.roles, coder: [{ provider: "served", harness: "codex", format: "openai", endpoint: "http://h:1", model: "m" }] } }));
  assert.equal((await gdd(root, ["models", "show"])).ok, true, "a hand-written served rung is accepted");
});

// The ids the hosting providers publish, as audited when the grammar was
// widened, and one id holding every character the grammar admits.
const MODEL_ID_CORPUS = ["gpt-4.1", "claude-opus-4-20250514", "o1-preview", "meta-llama/Meta-Llama-3.1-8B-Instruct", "Qwen/Qwen2.5-72B-Instruct-AWQ", "deepseek-ai/DeepSeek-V3.1", "mistralai/Mixtral-8x7B-Instruct-v0.1", "openai/gpt-4o-2024-08-06", "accounts/fireworks/models/llama-v3p1-70b-instruct", "@cf/meta/llama-3.1-8b-instruct"];
const EVERY_ADMITTED = "@Az09/a.b_c:d+e-f@g";

// verifies: B-afe7a66c
test("models set accepts every id in the audited vendor corpus, @ included, and models resolve prints each unchanged", async () => {
  const root = await workspace();
  const ids = [...MODEL_ID_CORPUS, EVERY_ADMITTED];
  const set = await gdd(root, ["models", "set", "--role", "advisor",
    ...ids.flatMap((id) => ["--rung", `served harness=codex model=${id} format=openai endpoint=${base}/corpus/v1`]),
    "--approved-by", "rodney"]);
  assert.equal(set.ok, true, JSON.stringify(set));
  assert.deepEqual(JSON.parse(readFileSync(join(root, ".gdd/models.json"), "utf8")).roles.advisor.map((rung) => rung.model), ids);
  const resolved = await gdd(root, ["models", "resolve", "--role", "advisor"], { ...process.env, PATH: stubPath(["codex"]) });
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  assert.deepEqual(resolved.rungs.map((rung) => [rung.model, rung.reachable]), ids.map((id) => [id, true]), JSON.stringify(resolved.rungs));

  const hosted = await gdd(root, ["models", "set", "--role", "tasker", "--rung", `claude ${EVERY_ADMITTED} high`, "--approved-by", "rodney"]);
  assert.equal(hosted.ok, true, JSON.stringify(hosted));
  assert.equal((await gdd(root, ["models", "resolve", "--role", "tasker"])).rungs[0].model, EVERY_ADMITTED);
});

// verifies: B-afe7a66c
test("the model-id grammar refuses every character outside the admitted set, at models set and on read", async () => {
  const root = await workspace();
  const before = readFileSync(join(root, ".gdd/models.json"), "utf8");
  const models = JSON.parse(before);
  const excluded = ["'", '"', "\\", "$", "`", ";", "|", "&", "(", ")", "<", ">", "*", "?", "!", "{", "}", "[", "]", "#", "%", "=", ",", "^", "~"];
  for (const character of excluded) {
    const id = `m${character}x`;
    const hosted = await gdd(root, ["models", "set", "--role", "coder", "--rung", `codex ${id} high`, "--approved-by", "rodney"]);
    assert.equal(hosted.code, "invalid_value", `${id}: ${JSON.stringify(hosted)}`);
    const served = await gdd(root, ["models", "set", "--role", "coder", "--rung", `served harness=codex model=${id} format=openai endpoint=http://h:1`, "--approved-by", "rodney"]);
    assert.equal(served.code, "invalid_value", `${id}: ${JSON.stringify(served)}`);
  }
  for (const id of ["-m", ".m", "/m", "m n", "m\tn"]) {
    const hosted = await gdd(root, ["models", "set", "--role", "coder", "--rung", `codex ${id} high`, "--approved-by", "rodney"]);
    assert.equal(hosted.code, "invalid_value", `${JSON.stringify(id)}: ${JSON.stringify(hosted)}`);
  }
  assert.equal(readFileSync(join(root, ".gdd/models.json"), "utf8"), before, "a refused id writes nothing");
  for (const character of [...excluded, " ", "\t"]) {
    writeFileSync(join(root, ".gdd/models.json"), JSON.stringify({ ...models, roles: { ...models.roles, coder: [{ provider: "codex", model: `m${character}x`, reasoning: "high" }] } }));
    assert.equal((await gdd(root, ["models", "show"])).code, "malformed_models", JSON.stringify(character));
  }
  writeFileSync(join(root, ".gdd/models.json"), JSON.stringify({ ...models, roles: { ...models.roles, coder: [{ provider: "codex", model: EVERY_ADMITTED, reasoning: "high" }] } }));
  assert.equal((await gdd(root, ["models", "show"])).ok, true, "the schema admits what models set admits");
});

// verifies: B-afe7a66c
test("models set writes a served rung's harness and probe, and refuses every harness and format pair outside the closed set", async () => {
  const root = await workspace();
  const description = { name: "acme", command: "acme", launch: ["{model}", "{prompt}", "{permissions}"], permissions: { read_only: [], workspace_write: [] }, reasoning: Object.fromEntries(["none", "minimal", "low", "medium", "high", "xhigh", "max"].map((level) => [level, []])), usage: "none" };
  const file = join(root, "acme.json");
  writeFileSync(file, JSON.stringify(description));
  assert.equal((await gdd(root, ["models", "provider", "add", "--file", file, "--approved-by", "rodney"])).ok, true);
  const set = await gdd(root, ["models", "set", "--role", "advisor",
    "--rung", "served harness=copilot model=m1 format=openai endpoint=https://gateway.example.test/ai probe=/ai/v1/models api_key_env=GATEWAY_KEY",
    "--rung", "served harness=copilot model=m2 format=anthropic endpoint=https://gateway.example.test probe=none",
    "--rung", "served harness=claude model=m3 format=anthropic endpoint=http://127.0.0.1:1",
    "--approved-by", "rodney"]);
  assert.equal(set.ok, true, JSON.stringify(set));
  const models = JSON.parse(readFileSync(join(root, ".gdd/models.json"), "utf8"));
  assert.deepEqual(models.roles.advisor, [
    { provider: "served", harness: "copilot", format: "openai", endpoint: "https://gateway.example.test/ai", model: "m1", api_key_env: "GATEWAY_KEY", probe: "/ai/v1/models" },
    { provider: "served", harness: "copilot", format: "anthropic", endpoint: "https://gateway.example.test", model: "m2", probe: "none" },
    { provider: "served", harness: "claude", format: "anthropic", endpoint: "http://127.0.0.1:1", model: "m3" },
  ]);
  const before = readFileSync(join(root, ".gdd/models.json"), "utf8");
  for (const [value, part] of [
    ["served model=m format=openai endpoint=http://h:1", "harness"],
    ["served harness=codex model=m format=anthropic endpoint=http://h:1", "harness=codex"],
    ["served harness=claude model=m format=openai endpoint=http://h:1", "harness=claude"],
    ["served harness=grok model=m format=openai endpoint=http://h:1", "harness=grok"],
    ["served harness=acme model=m format=openai endpoint=http://h:1", "harness=acme"],
    ["served harness=ollama model=m format=openai endpoint=http://h:1", "harness=ollama"],
    ["served harness=codex harness=codex model=m format=openai endpoint=http://h:1", "harness=codex"],
    ["served harness=codex model=m format=openai endpoint=http://h:1 probe=models", "probe=models"],
    ["served harness=codex model=m format=openai endpoint=http://h:1 probe=/v1/models?x=1", "probe=/v1/models?x=1"],
    ["served harness=codex model=m format=openai endpoint=http://h:1 probe=/v1#top", "probe=/v1#top"],
    ["served harness=codex model=m format=openai endpoint=http://h:1 probe=", "probe="],
    ["local harness=codex model=m format=openai endpoint=http://h:1", "harness=codex"],
    ["local model=m format=openai endpoint=http://h:1 probe=none", "probe=none"],
  ]) {
    const refused = await gdd(root, ["models", "set", "--role", "coder", "--rung", value, "--approved-by", "rodney"]);
    assert.equal(refused.code, "invalid_value", `${value}: ${JSON.stringify(refused)}`);
    assert.ok(refused.message.includes(part), `${value}: message should name ${part}: ${refused.message}`);
  }
  const grok = await gdd(root, ["models", "set", "--role", "coder", "--rung", "served harness=grok model=m format=openai endpoint=http://h:1", "--approved-by", "rodney"]);
  assert.match(grok.message, /nothing points grok at an endpoint/);
  const described = await gdd(root, ["models", "set", "--role", "coder", "--rung", "served harness=acme model=m format=openai endpoint=http://h:1", "--approved-by", "rodney"]);
  assert.match(described.message, /described provider/);
  assert.equal(readFileSync(join(root, ".gdd/models.json"), "utf8"), before, "a refused rung writes nothing");
});

// verifies: B-afe7a66c
test("readModels refuses a hand-written served rung with no harness, a pair outside the closed set, or a malformed probe", async () => {
  const root = await workspace();
  const models = JSON.parse(readFileSync(join(root, ".gdd/models.json"), "utf8"));
  const write = (rung) => writeFileSync(join(root, ".gdd/models.json"), JSON.stringify({ ...models, roles: { ...models.roles, coder: [rung] } }));
  const served = { provider: "served", harness: "codex", format: "openai", endpoint: "http://h:1", model: "m" };
  for (const rung of [
    { ...served, harness: undefined },
    { ...served, harness: "codex", format: "anthropic" },
    { ...served, harness: "claude", format: "openai" },
    { ...served, harness: "grok" },
    { ...served, harness: "acme" },
    { ...served, probe: "models" },
    { ...served, probe: "/v1/models?x" },
    { ...served, probe: "" },
    { provider: "local", harness: "codex", format: "openai", endpoint: "http://h:1", model: "m" },
    { provider: "local", format: "openai", endpoint: "http://h:1", model: "m", probe: "none" },
  ]) {
    write(JSON.parse(JSON.stringify(rung)));
    const refused = await gdd(root, ["models", "show"]);
    assert.equal(refused.code, "malformed_models", `${JSON.stringify(rung)}: ${JSON.stringify(refused)}`);
  }
  for (const rung of [
    { ...served, harness: "copilot", probe: "none" },
    { ...served, harness: "copilot", format: "anthropic", probe: "/catalog" },
    { ...served, harness: "claude", format: "anthropic" },
  ]) {
    write(rung);
    assert.equal((await gdd(root, ["models", "show"])).ok, true, JSON.stringify(rung));
  }
});

// verifies: B-c304a7db, B-48b0a351
test("a served rung is run by the harness it names, not one derived from its format, and a local rung keeps its format's harness", async () => {
  const root = await workspace();
  const set = await gdd(root, ["models", "set", "--role", "advisor", "--rung", `served harness=copilot model=qwen3.8-flash format=openai endpoint=${base}/lists/v1`, "--rung", `local model=qwen3.8-flash format=anthropic endpoint=${base}/lists`, "--approved-by", "rodney"]);
  assert.equal(set.ok, true, JSON.stringify(set));
  assert.equal("harness" in JSON.parse(readFileSync(join(root, ".gdd/models.json"), "utf8")).roles.advisor[1], false, "a local rung is stored with no harness");
  const home = fixtureDir("gdd-local-home-");
  const withCodex = await gdd(root, ["models", "resolve", "--role", "advisor"], { ...process.env, HOME: home, PATH: stubPath(["codex", "claude"]) });
  assert.deepEqual([withCodex.rungs[0].harness, withCodex.rungs[0].reachable, withCodex.rungs[0].unreachable_reason], ["copilot", false, "harness_missing"], JSON.stringify(withCodex.rungs[0]));
  assert.deepEqual([withCodex.rungs[1].harness, withCodex.rungs[1].reachable, withCodex.rungs[1].command], ["claude", true, "claude"], JSON.stringify(withCodex.rungs[1]));
  const withCopilot = await gdd(root, ["models", "resolve", "--role", "advisor"], { ...process.env, HOME: home, PATH: stubPath(["copilot"]) });
  assert.deepEqual([withCopilot.rungs[0].harness, withCopilot.rungs[0].reachable, withCopilot.rungs[0].command], ["copilot", true, "copilot"], JSON.stringify(withCopilot.rungs[0]));
  assert.equal(withCopilot.rungs[1].unreachable_reason, "harness_missing");
  assert.equal(withCopilot.rungs[1].harness, "claude");
});

// verifies: B-c304a7db, B-48b0a351
test("a served rung probes the path it names, and probe=none is reachable with the probe stated skipped and nothing sent", async () => {
  const root = await workspace();
  const closed = createServer();
  await new Promise((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const port = closed.address().port;
  await new Promise((resolve) => closed.close(resolve));
  const set = await gdd(root, ["models", "set", "--role", "advisor",
    "--rung", `served harness=claude model=qwen3.8-flash format=anthropic endpoint=${base}/custom probe=/catalog`,
    "--rung", `served harness=claude model=qwen3.8-flash format=anthropic endpoint=${base}/lists probe=/catalog`,
    "--rung", `served harness=claude model=qwen3.8-flash format=anthropic endpoint=http://127.0.0.1:${port} probe=none`,
    "--approved-by", "rodney"]);
  assert.equal(set.ok, true, JSON.stringify(set));
  const resolved = await gdd(root, ["models", "resolve", "--role", "advisor"], { ...process.env, PATH: stubPath(["claude"]) });
  const [named, elsewhere, skipped] = resolved.rungs;
  assert.deepEqual([named.reachable, named.base_url, named.context_length, named.probe_result], [true, `${base}/custom`, 32768, "proven"], JSON.stringify(named));
  assert.deepEqual([elsewhere.reachable, elsewhere.unreachable_reason], [false, "endpoint_unreadable"], "the named path, not the default, is probed");
  assert.deepEqual([skipped.reachable, skipped.base_url, skipped.probe_result, skipped.command], [true, `http://127.0.0.1:${port}`, "skipped", "claude"], JSON.stringify(skipped));
  assert.equal("context_length" in skipped, false, "nothing reported a context length");
  assert.equal("unreachable_reason" in skipped, false);
});

async function localWorkspace(endpoint, extra = "") {
  const root = await workspace();
  const set = await gdd(root, ["models", "set", "--role", "coder", "--rung", `local model=qwen3.8-flash format=openai endpoint=${endpoint}${extra}`, "--rung", "codex gpt-6.1-sol high", "--approved-by", "rodney"]);
  assert.equal(set.ok, true, JSON.stringify(set));
  return root;
}

// verifies: B-c304a7db, B-48b0a351
test("models resolve reports a local rung reachable when the harness resolves and the endpoint lists the model", async () => {
  const root = await localWorkspace(`${base}/lists`, " api_key_env=GDD_TEST_LOCAL_KEY");
  const env = { ...process.env, PATH: stubPath(["codex"]), GDD_TEST_LOCAL_KEY: "secret-value" };
  seen.length = 0;
  const resolved = await gdd(root, ["models", "resolve", "--role", "coder"], env);
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  assert.deepEqual(resolved.rungs[0], {
    provider: "served", alias: "local", format: "openai", endpoint: `${base}/lists`, model: "qwen3.8-flash", api_key_env: "GDD_TEST_LOCAL_KEY",
    harness: "codex", reachable: true, base_url: `${base}/lists/v1`, context_length: 32768, probe_result: "proven", command: "codex",
  });
  const stored = JSON.parse(readFileSync(join(root, ".gdd/models.json"), "utf8")).roles.coder[0];
  assert.deepEqual(recordedRung(resolved.rungs[0]), recordedRung(stored), "the printed rung is recorded as the local rung it was stored as");
  assert.equal(recordedRung(stored).provider, "local");
  assert.equal(resolved.rungs[1].reachable, true);
  assert.equal("unreachable_reason" in resolved.rungs[1], false, "a hosted rung is reported as before");
  assert.deepEqual(seen, ["Bearer secret-value"], "the probe runs once and sends the named key");
  assert.equal(JSON.stringify(resolved).includes("secret-value"), false, "the key is never printed");
});

// verifies: B-c304a7db, B-48b0a351
test("an anthropic-format local rung is run by claude", async () => {
  const root = await workspace();
  await gdd(root, ["models", "set", "--role", "advisor", "--rung", `local model=qwen3.8-flash format=anthropic endpoint=${base}/lists`, "--approved-by", "rodney"]);
  const reached = await gdd(root, ["models", "resolve", "--role", "advisor"], { ...process.env, PATH: stubPath(["claude"]) });
  assert.equal(reached.rungs[0].reachable, true, JSON.stringify(reached));
  assert.equal(reached.rungs[0].command, "claude");
  const missing = await gdd(root, ["models", "resolve", "--role", "advisor"], { ...process.env, PATH: stubPath(["codex"]) });
  assert.equal(missing.rungs[0].unreachable_reason, "harness_missing");
});

// verifies: B-c304a7db, B-6f8ed47f
test("models resolve emits a local rung's harness fields resolved: base_url by format, and context_length only when the listed model gives a positive integer", async () => {
  const root = await workspace();
  await gdd(root, ["models", "set", "--role", "advisor", "--rung", `local model=qwen3.8-flash format=anthropic endpoint=${base}/lists/`, "--approved-by", "rodney"]);
  const anthropic = await gdd(root, ["models", "resolve", "--role", "advisor"], { ...process.env, PATH: stubPath(["claude"]) });
  assert.equal(anthropic.rungs[0].base_url, `${base}/lists`, "an anthropic harness is given the endpoint itself");
  assert.equal(anthropic.rungs[0].context_length, 32768);
  for (const model of ["a", "b", "c", "d", "e"]) {
    await gdd(root, ["models", "set", "--role", "advisor", "--rung", `local model=${model} format=openai endpoint=${base}/badctx`, "--approved-by", "rodney"]);
    const resolved = await gdd(root, ["models", "resolve", "--role", "advisor"], { ...process.env, PATH: stubPath(["codex"]) });
    assert.equal(resolved.rungs[0].reachable, true, JSON.stringify(resolved));
    assert.equal(resolved.rungs[0].base_url, `${base}/badctx/v1`);
    assert.equal("context_length" in resolved.rungs[0], false, `${model}: ${JSON.stringify(resolved.rungs[0])}`);
  }
  const unreachable = await gdd(root, ["models", "resolve", "--role", "advisor"], { ...process.env, PATH: stubPath(["claude"]) });
  assert.equal("base_url" in unreachable.rungs[0], false, "an unreachable rung carries no harness fields");
});

// verifies: B-c304a7db, B-48b0a351
test("models resolve reports each unreachable_reason for a local rung", async () => {
  const withCodex = { ...process.env, PATH: stubPath(["codex"]) };
  const cases = [
    ["/lists", { ...process.env, PATH: stubPath(["claude"]) }, "harness_missing"],
    ["/other", withCodex, "model_not_listed"],
    ["/html", withCodex, "endpoint_unreadable"],
    ["/noid", withCodex, "endpoint_unreadable"],
    ["/nodata", withCodex, "endpoint_unreadable"],
    ["/status", withCodex, "endpoint_unreadable"],
    ["/missing", withCodex, "endpoint_unreadable"],
  ];
  for (const [path, env, reason] of cases) {
    const root = await localWorkspace(`${base}${path}`);
    const resolved = await gdd(root, ["models", "resolve", "--role", "coder"], env);
    assert.equal(resolved.ok, true, JSON.stringify(resolved));
    assert.equal(resolved.rungs[0].reachable, false, path);
    assert.equal(resolved.rungs[0].command, null, path);
    assert.equal(resolved.rungs[0].unreachable_reason, reason, `${path}: ${JSON.stringify(resolved.rungs[0])}`);
  }
  // A stopped server: a port nothing listens on any more.
  const closed = createServer();
  await new Promise((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const port = closed.address().port;
  await new Promise((resolve) => closed.close(resolve));
  const root = await localWorkspace(`http://127.0.0.1:${port}`);
  const stopped = await gdd(root, ["models", "resolve", "--role", "coder"], withCodex);
  assert.equal(stopped.rungs[0].unreachable_reason, "endpoint_unanswered", JSON.stringify(stopped));
});

// verifies: B-c304a7db, B-48b0a351
test("the probe follows no redirect, reads an error status without waiting for its body, and accepts a list arriving inside 3 seconds", async () => {
  const env = { ...process.env, PATH: stubPath(["codex"]) };
  // The redirect run answers at once and spends no time in the probe, so its
  // wall clock is this machine's cost of starting the controller under whatever
  // load the suite is currently under. The badslow run is measured against that
  // baseline rather than against an absolute budget, because an absolute one
  // fails under full-suite contention for reasons that have nothing to do with
  // the probe. Waiting for a body that never finishes would cost the probe's
  // whole 3 s window, far more than the margin allowed below.
  const redirect = await localWorkspace(`${base}/redirect`);
  const baselineStarted = Date.now();
  const redirected = await gdd(redirect, ["models", "resolve", "--role", "coder"], env);
  const baseline = Date.now() - baselineStarted;
  assert.equal(redirected.rungs[0].reachable, false, JSON.stringify(redirected.rungs[0]));
  assert.equal(redirected.rungs[0].unreachable_reason, "endpoint_unreadable");
  // The clock starts after the workspace is made, so it times the probe.
  const badslow = await localWorkspace(`${base}/badslow`);
  const started = Date.now();
  const failing = await gdd(badslow, ["models", "resolve", "--role", "coder"], env);
  const elapsed = Date.now() - started;
  assert.equal(failing.rungs[0].unreachable_reason, "endpoint_unreadable", JSON.stringify(failing.rungs[0]));
  assert.ok(elapsed < baseline + 1500, `an error status is read from its headers: ${elapsed} ms against a ${baseline} ms baseline`);
  const slow = await gdd(await localWorkspace(`${base}/slow`), ["models", "resolve", "--role", "coder"], env);
  assert.equal(slow.rungs[0].reachable, true, JSON.stringify(slow.rungs[0]));
});

// verifies: B-afe7a66c
test("an endpoint may carry an @ in its path, never in its authority", async () => {
  const root = await workspace();
  const written = await gdd(root, ["models", "set", "--role", "coder", "--rung", "local model=m format=openai endpoint=http://localhost:8080/api@v2", "--approved-by", "rodney"]);
  assert.equal(written.ok, true, JSON.stringify(written));
  assert.equal(JSON.parse(readFileSync(join(root, ".gdd/models.json"), "utf8")).roles.coder[0].endpoint, "http://localhost:8080/api@v2");
  const refused = await gdd(root, ["models", "set", "--role", "coder", "--rung", "local model=m format=openai endpoint=http://u@h:1/api", "--approved-by", "rodney"]);
  assert.equal(refused.code, "invalid_value");
});

// verifies: B-c304a7db, B-48b0a351
test("the probe gives up on a silent endpoint within 3 seconds", async () => {
  const root = await localWorkspace(`${base}/silent`);
  const env = { ...process.env, PATH: stubPath(["codex"]) };
  const started = Date.now();
  const resolved = await gdd(root, ["models", "resolve", "--role", "coder"], env);
  const elapsed = Date.now() - started;
  assert.equal(resolved.rungs[0].unreachable_reason, "endpoint_unanswered", JSON.stringify(resolved));
  // 3 s for the probe, plus the controller's own start-up.
  assert.ok(elapsed < 4500, `took ${elapsed} ms`);
});

// verifies: B-741b00b7, B-48b0a351
test("gdd next reports a local rung's reachability in the ladder it names", async () => {
  const root = await workspace();
  await gdd(root, ["models", "set", "--role", "coder", "--rung", `local model=qwen3.8-flash format=openai endpoint=${base}/other`, "--rung", `local model=qwen3.8-flash format=openai endpoint=${base}/lists`, "--rung", `served harness=codex model=qwen3.8-flash format=openai endpoint=${base}/silent probe=none`, "--approved-by", "rodney"]);
  const env = { ...process.env, PATH: `${stubPath(["codex"])}${delimiter}${process.env.PATH}` };
  const behavior = await gdd(root, ["behavior", "capture", "--statement", "Fixture behaviour.", "--applies-to", "test/fixture.ts", "--defect", "fixture defect"], env);
  const goal = (await gdd(root, ["goal", "start", "--title", "Local next fixture", "--outcome", "A local rung is reported", "--success", "next reports the local rung", "--input-form", "none|fixture goal for the local rung probe", "--from-defect", behavior.behavior_id], env)).goal_id;
  const work = await gdd(root, ["work", "add", "--goal", goal, "--title", "do it", "--kind", "engineering", "--capability", "implement"], env);
  assert.equal(work.ok, true, JSON.stringify(work));
  const next = await gdd(root, ["next", "--goal", goal], env);
  assert.equal(next.role, "coder", JSON.stringify(next));
  assert.deepEqual(next.ladder.map((item) => [item.provider, item.reachable, item.command, item.unreachable_reason, item.probe_result]), [
    ["local", false, null, "model_not_listed", undefined],
    ["local", true, "codex", undefined, "proven"],
    ["served", true, "codex", undefined, "skipped"],
  ]);
});

// verifies: B-6ed246ee, B-48b0a351
test("gdd status and gdd next probe a local rung without its api_key_env value; models resolve, a launch, still sends it", async () => {
  const root = await localWorkspace(`${base}/lists`, " api_key_env=GDD_TEST_SENTINEL_KEY");
  const env = { ...process.env, PATH: `${stubPath(["codex"])}${delimiter}${process.env.PATH}`, GDD_TEST_SENTINEL_KEY: "sentinel-secret-value" };
  const behavior = await gdd(root, ["behavior", "capture", "--statement", "Fixture behaviour.", "--applies-to", "test/fixture.ts", "--defect", "fixture defect"], env);
  const goal = (await gdd(root, ["goal", "start", "--title", "Local key fixture", "--outcome", "A local rung is reported", "--success", "next reports the local rung", "--input-form", "none|fixture goal for the local rung probe", "--from-defect", behavior.behavior_id], env)).goal_id;
  assert.equal((await gdd(root, ["work", "add", "--goal", goal, "--title", "do it", "--kind", "engineering", "--capability", "implement"], env)).ok, true);
  for (const command of ["status", "next"]) {
    seen.length = 0;
    const answer = await gdd(root, [command, "--goal", goal], env);
    assert.equal(answer.ok, true, JSON.stringify(answer));
    assert.ok(seen.length >= 1, `${command} probed the endpoint`);
    assert.deepEqual([...new Set(seen)], [null], `${command} sent no Authorization header`);
    assert.equal(JSON.stringify(answer).includes("sentinel-secret-value"), false);
  }
  seen.length = 0;
  const next = await gdd(root, ["next", "--goal", goal], env);
  assert.deepEqual([next.ladder[0].provider, next.ladder[0].reachable, next.ladder[0].command], ["local", true, "codex"], "an endpoint that lists without a key is still reported reachable");
  seen.length = 0;
  const resolved = await gdd(root, ["models", "resolve", "--role", "coder"], env);
  assert.equal(resolved.rungs[0].reachable, true, JSON.stringify(resolved));
  assert.deepEqual(seen, ["Bearer sentinel-secret-value"], "the launch path still presents the named key");
});

// verifies: B-6ed246ee, B-48b0a351
test("a keyless report probe refused with 401 or 403 is reachable with the probe unproven; at launch, with the key sent, a refusal falls through", async () => {
  const root = await workspace();
  const served = (path) => `served harness=codex model=qwen3.8-flash format=openai endpoint=${base}${path}/v1 api_key_env=GDD_TEST_HOSTED_KEY`;
  const set = await gdd(root, ["models", "set", "--role", "coder",
    "--rung", served("/guarded"), "--rung", served("/locked"), "--rung", served("/forbidden"), "--rung", served("/status"),
    "--approved-by", "rodney"]);
  assert.equal(set.ok, true, JSON.stringify(set));
  const env = { ...process.env, PATH: `${stubPath(["codex"])}${delimiter}${process.env.PATH}`, GDD_TEST_HOSTED_KEY: "hosted-secret-value" };
  const behavior = await gdd(root, ["behavior", "capture", "--statement", "Fixture behaviour.", "--applies-to", "test/fixture.ts", "--defect", "fixture defect"], env);
  const goal = (await gdd(root, ["goal", "start", "--title", "Hosted key fixture", "--outcome", "A hosted rung is reported", "--success", "next reports the hosted rung", "--input-form", "none|fixture goal for the hosted rung probe", "--from-defect", behavior.behavior_id], env)).goal_id;
  assert.equal((await gdd(root, ["work", "add", "--goal", goal, "--title", "do it", "--kind", "engineering", "--capability", "implement"], env)).ok, true);
  seen.length = 0;
  const next = await gdd(root, ["next", "--goal", goal], env);
  assert.deepEqual(next.ladder.map((item) => [item.reachable, item.probe_result, item.unreachable_reason, item.command]), [
    [true, "unproven", undefined, "codex"],
    [true, "unproven", undefined, "codex"],
    [true, "unproven", undefined, "codex"],
    [false, undefined, "endpoint_unreadable", null],
  ], JSON.stringify(next.ladder));
  assert.equal(next.ladder[0].base_url, `${base}/guarded/v1`);
  assert.equal("context_length" in next.ladder[0], false, "an unproven probe reports no context length");
  assert.deepEqual(seen, [null], "the report sent no key");
  seen.length = 0;
  const resolved = await gdd(root, ["models", "resolve", "--role", "coder"], env);
  assert.deepEqual(resolved.rungs.map((item) => [item.reachable, item.probe_result, item.unreachable_reason]), [
    [true, "proven", undefined],
    [false, undefined, "endpoint_unreadable"],
    [false, undefined, "endpoint_unreadable"],
    [false, undefined, "endpoint_unreadable"],
  ], JSON.stringify(resolved.rungs));
  assert.deepEqual(seen, ["Bearer hosted-secret-value"], "the launch presented the key");
});

// verifies: B-48b0a351
test("a served rung whose named key variable is unset is unreachable api_key_unset, and its endpoint is never probed", async () => {
  const root = await workspace();
  const set = await gdd(root, ["models", "set", "--role", "coder",
    "--rung", `served harness=codex model=qwen3.8-flash format=openai endpoint=${base}/lists api_key_env=GDD_TEST_UNSET_KEY`,
    "--rung", `local model=qwen3.8-flash format=openai endpoint=${base}/lists api_key_env=GDD_TEST_UNSET_KEY`,
    "--rung", `served harness=codex model=qwen3.8-flash format=openai endpoint=${base}/silent probe=none api_key_env=GDD_TEST_UNSET_KEY`,
    "--rung", `served harness=codex model=qwen3.8-flash format=openai endpoint=${base}/lists/v1 api_key_env=GDD_TEST_EMPTY_KEY`,
    "--approved-by", "rodney"]);
  assert.equal(set.ok, true, JSON.stringify(set));
  const env = { ...process.env, PATH: `${stubPath(["codex"])}${delimiter}${process.env.PATH}`, GDD_TEST_EMPTY_KEY: "" };
  delete env.GDD_TEST_UNSET_KEY;
  const behavior = await gdd(root, ["behavior", "capture", "--statement", "Fixture behaviour.", "--applies-to", "test/fixture.ts", "--defect", "fixture defect"], env);
  const goal = (await gdd(root, ["goal", "start", "--title", "Unset key fixture", "--outcome", "An unset key is reported", "--success", "next reports the unset key", "--input-form", "none|fixture goal for the unset key", "--from-defect", behavior.behavior_id], env)).goal_id;
  assert.equal((await gdd(root, ["work", "add", "--goal", goal, "--title", "do it", "--kind", "engineering", "--capability", "implement"], env)).ok, true);
  const expected = [
    [false, "api_key_unset", null, undefined],
    [false, "api_key_unset", null, undefined],
    [false, "api_key_unset", null, undefined],
    [true, undefined, "codex", "proven"],
  ];
  seen.length = 0;
  const next = await gdd(root, ["next", "--goal", goal], env);
  assert.deepEqual(next.ladder.map((item) => [item.reachable, item.unreachable_reason, item.command, item.probe_result]), expected, JSON.stringify(next.ladder));
  assert.equal(seen.length, 1, "only the rung whose variable is set, even empty, was probed");
  seen.length = 0;
  const resolved = await gdd(root, ["models", "resolve", "--role", "coder"], env);
  assert.deepEqual(resolved.rungs.map((item) => [item.reachable, item.unreachable_reason, item.command, item.probe_result]), expected, JSON.stringify(resolved.rungs));
  assert.equal(seen.length, 1, "a launch does not probe an endpoint whose key variable is unset");
});

test("gdd help documents the served rung form, its harness and probe keys, and the probe URL rule", () => {
  const set = spawnSync(process.execPath, [controller, "help", "models", "set"], { encoding: "utf8" }).stdout.replace(/\s+/g, " ");
  const resolve = spawnSync(process.execPath, [controller, "help", "models", "resolve"], { encoding: "utf8" }).stdout.replace(/\s+/g, " ");
  for (const part of ["'served harness=codex|claude|copilot model=M format=openai|anthropic endpoint=URL", "[probe=PATH|none]", "'local model=M"]) {
    assert.ok(set.includes(part), `models set help names ${part}: ${set}`);
  }
  assert.ok(!resolve.includes("GET endpoint/v1/models"), resolve);
  for (const part of ["served rung", "harness", "probe URL", "unreachable_reason"]) {
    assert.ok(resolve.includes(part), `models resolve help names ${part}: ${resolve}`);
  }
});
