// Process designer: Rodney Willis
// An invocation whose controller leaves no exit code -- killed by a signal,
// or its output past the buffer ceiling -- is logged with the cause named,
// so every activity entry states an outcome. Each case is forced with a
// stand-in controller, independent of machine load.
import { fixtureDir } from "../../.gdd-controller/validators/fixture-temp.mjs";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { CONTROLLER_MAX_BUFFER, invoke, terminationCause } from "../lib/commands.mjs";
import { readActivity } from "../lib/activity.mjs";

/** The last activity entry after `status` runs against a stand-in controller whose source is `source`. */
function lastEntryFor(source, options = {}) {
  const root = fixtureDir("gdd-app-termination-");
  try {
    mkdirSync(join(root, ".gdd-controller"));
    writeFileSync(join(root, ".gdd-controller", "gdd.mjs"), source);
    const outcome = invoke(root, "status", [], options);
    return { outcome, entry: readActivity(root).entries.at(-1) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// verifies: B-b0786803
test("a controller killed by a signal is logged with exit_code null and the signal named", () => {
  // Windows terminates child processes with an exit code rather than POSIX signal status;
  // exercise invoke + readActivity's signal branch via the injectable spawn seam on win32.
  const options = process.platform === "win32"
    ? { spawn: () => ({ status: null, signal: "SIGTERM", stdout: "", stderr: "" }) }
    : {};
  const { outcome, entry } = lastEntryFor('process.kill(process.pid, "SIGTERM");\n', options);
  assert.equal(outcome.ok, false);
  assert.equal(entry.exit_code, null);
  assert.equal(entry.signal, "SIGTERM");
});

// verifies: B-b0786803
test("a controller whose output overflows the buffer is logged with exit_code null and error ENOBUFS", () => {
  const { outcome, entry } = lastEntryFor(`process.stdout.write("x".repeat(${CONTROLLER_MAX_BUFFER + 1024 * 1024}));\n`);
  assert.equal(outcome.code, "controller_output_too_large");
  assert.equal(entry.exit_code, null);
  assert.equal(entry.error, "ENOBUFS");
});

// verifies: B-b0786803
test("a controller that exits normally is logged with its integer exit code and no termination cause", () => {
  const { entry } = lastEntryFor('process.stdout.write(JSON.stringify({ ok: true, command: "status" })); process.exit(0);\n');
  assert.equal(entry.exit_code, 0);
  assert.equal(entry.signal, undefined);
  assert.equal(entry.error, undefined);
});

// verifies: B-b0786803
test("terminationCause never answers with neither field", () => {
  assert.deepEqual(terminationCause({ signal: "SIGKILL" }), { signal: "SIGKILL" });
  assert.deepEqual(terminationCause({ error: { code: "ENOBUFS" } }), { error: "ENOBUFS" });
  assert.deepEqual(terminationCause({ signal: "SIGTERM", error: { code: "ETIMEDOUT" } }), { signal: "SIGTERM", error: "ETIMEDOUT" });
  assert.deepEqual(terminationCause({}), { error: "unknown" });
});
