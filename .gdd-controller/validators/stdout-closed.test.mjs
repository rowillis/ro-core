// Process designer: Rodney Willis
// A reader that closes gdd's standard output early (`| head`, quitting a pager)
// ends gdd quietly: no Node stack trace and the command's own exit code
// (B-6a8602f6).
import "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

/** Run gdd with its stdout pipe closed by the reader before gdd writes. */
function runWithClosedStdout(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [controller, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.destroy();
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code, signal) => resolve({ code, signal, stderr }));
  });
}

// verifies: B-6a8602f6
test("a closed stdout ends gdd without a stack trace and with the command's exit code", async () => {
  const run = await runWithClosedStdout(["help", "--json"]);
  assert.equal(run.signal, null);
  assert.doesNotMatch(run.stderr, /EPIPE|Unhandled 'error' event|\n\s+at /, run.stderr);
  assert.equal(run.stderr, "");
  assert.equal(run.code, 0);
});

// verifies: B-6a8602f6
test("a refusal written to a closed stdout keeps its refusal exit code", async () => {
  const run = await runWithClosedStdout(["no-such-command", "--json"]);
  assert.equal(run.stderr, "");
  assert.equal(run.code, 1);
});
