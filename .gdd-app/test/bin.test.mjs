// Process designer: Rodney Willis
// WORK-0010: the app needs a real way to start, not the inline `node -e`
// command every earlier test in this suite used to launch it. This spawns
// the entry point as a real subprocess — the same way a person would run it
// — and proves it actually serves.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const BIN = fileURLToPath(new URL("../bin/gdd-app.mjs", import.meta.url));
const workspace = fileURLToPath(new URL("../../", import.meta.url)).replace(/[\\/]$/, "");

function startBin(args = []) {
  const child = spawn(process.execPath, [BIN, "--no-open", ...args], { cwd: workspace });
  let stdout = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      clearInterval(check);
      reject(new Error(`no ready line within 3s; stdout so far: ${stdout}`));
    }, 3000);
    const check = setInterval(() => {
      const line = stdout.split("\n").find((l) => l.trim().startsWith("{"));
      if (line) {
        clearInterval(check);
        clearTimeout(timer);
        try { resolve(JSON.parse(line)); } catch (error) { reject(error); }
      }
    }, 20);
  });
  return { child, ready };
}

// verifies: B-7fc52f3f
test("the entry point starts, prints a ready line naming the URL, and actually serves", async (t) => {
  const { child, ready } = startBin(["--port", "0"]);
  t.after(() => child.kill());
  const info = await ready;
  assert.equal(info.ok, true, JSON.stringify(info));
  assert.match(info.url, /^http:\/\/127\.0\.0\.1:\d+$/);

  const response = await fetch(`${info.url}/api/goals`);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.command, "goals");
});

// verifies: B-8ebe1680
test("--port 0 lets the OS pick a free port rather than colliding with a fixed default", async (t) => {
  const first = startBin(["--port", "0"]);
  t.after(() => first.child.kill());
  const a = await first.ready;

  const second = startBin(["--port", "0"]);
  t.after(() => second.child.kill());
  const b = await second.ready;

  assert.notEqual(a.url, b.url, "two instances both claimed the same port");
});

// verifies: B-13eb338b
test("an unreachable workspace produces a clear failure, not a silent hang", async (t) => {
  const child = spawn(process.execPath, [BIN, "--port", "0", "--workspace", "/nowhere-that-exists-at-all"]);
  t.after(() => child.kill());
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exitCode = await new Promise((resolve) => child.on("exit", resolve));
  assert.notEqual(exitCode, 0);
  assert.ok(stderr.length > 0, "no error was reported for an unreachable workspace");
});
