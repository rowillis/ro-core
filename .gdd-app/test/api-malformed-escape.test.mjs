// Process designer: Rodney Willis
// The command name in GET /api/<command> comes from whoever sent the request.
// A malformed percent-escape in it is a bad request: the server answers 400
// and keeps serving, rather than throwing URIError and exiting. The server
// runs in a child process so an exit shows up as a failed assertion here
// instead of taking the test runner down with it.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const workspace = fileURLToPath(new URL("../../", import.meta.url)).replace(/[\\/]$/, "");
const serverModule = new URL("../lib/server.mjs", import.meta.url).href;

async function withChildServer(run) {
  const source = `
    const { createApp } = await import(${JSON.stringify(serverModule)});
    const server = createApp(${JSON.stringify(workspace)});
    server.listen(0, "127.0.0.1", () => console.log("PORT " + server.address().port));
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", source], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exited = new Promise((resolve) => child.once("exit", (code) => resolve(code)));
  const port = await new Promise((resolve, reject) => {
    let out = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
      const match = /PORT (\d+)/.exec(out);
      if (match) resolve(Number(match[1]));
    });
    exited.then((code) => reject(new Error(`server exited ${code} before listening: ${stderr}`)));
  });
  try {
    return await run(`http://127.0.0.1:${port}`, () => (child.exitCode === null ? null : { code: child.exitCode, stderr }));
  } finally {
    child.kill();
    await exited;
  }
}

// verifies: B-8ae62b32
test("a malformed percent-escape in an /api/ command name is a 400, and the server keeps serving", async () => {
  await withChildServer(async (base, exitState) => {
    for (const path of ["/api/%", "/api/%E0%A4%A", "/api/%ZZ", "/api/status%"]) {
      let response;
      try {
        response = await fetch(`${base}${path}`);
      } catch (error) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        assert.fail(`${path}: no response (${error.cause?.code ?? error.message}); server ${JSON.stringify(exitState())}`);
      }
      assert.equal(response.status, 400, `${path} -> ${response.status}`);
      assert.equal((await response.json()).code, "bad_path");
      assert.equal(exitState(), null, `server exited after ${path}`);
    }
    const after = await fetch(`${base}/api/identity`);
    assert.equal(after.status, 200);
  });
});

// verifies: B-8ae62b32
test("a malformed percent-escape in an /api/ query string does not stop the server", async () => {
  await withChildServer(async (base, exitState) => {
    const response = await fetch(`${base}/api/bugs?x=%&y=%E0%A4%A`);
    assert.notEqual(response.status, 500);
    await response.text();
    assert.equal(exitState(), null, "server exited after a malformed query");
    const after = await fetch(`${base}/api/identity`);
    assert.equal(after.status, 200);
  });
});
