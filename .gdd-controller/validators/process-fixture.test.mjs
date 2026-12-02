// Process designer: Rodney Willis
import "./fixture-temp.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { childRunning, hostSandboxSkip } from "./process-fixture.mjs";

// verifies: B-b28401a2
test("sandboxed reviewers skip all four host probes even with an inherited Codex binary", () => {
  const env = { ...process.env, CODEX_SANDBOX: "seatbelt", CODEX_SANDBOX_BINARY: "/usr/bin/false" };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "--test-timeout=10000", "--test-name-pattern", "macOS strict review permissions|real Codex sandbox|actual Codex exec through",
    ...["certifier-permissions.test.mjs", "certify-script.test.mjs"].map(name => fileURLToPath(new URL(name, import.meta.url)))], {
    encoding: "utf8", timeout: 30000,
    env,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /# pass 0\b/);
  assert.match(result.stdout, /# skipped 4\b/);
});

// verifies: B-b28401a2
test("host probe admission requires a binary and rejects known and unknown sandbox contexts", () => {
  assert.match(hostSandboxSkip({}), /CODEX_SANDBOX_BINARY/);
  assert.equal(hostSandboxSkip({ CODEX_SANDBOX_BINARY: "/host/codex" }), false);
  for (const context of ["seatbelt", "landlock", "unknown-future-sandbox"]) {
    assert.match(hostSandboxSkip({ CODEX_SANDBOX_BINARY: "/host/codex", CODEX_SANDBOX: context }), /unsandboxed/);
  }
  assert.match(hostSandboxSkip({ CODEX_SANDBOX_BINARY: "/host/codex", CODEX_SANDBOX_NETWORK_DISABLED: "1" }), /unsandboxed/);
});

// verifies: B-26ab1999, B-6f8ed47f
test("child cleanup checks accept ESRCH without spawning forbidden ps", () => {
  assert.equal(childRunning(123, (pid, signal) => {
    assert.equal(pid, 123);
    assert.equal(signal, 0);
    throw Object.assign(new Error("gone"), { code: "ESRCH" });
  }, () => { assert.fail("ps must not run for a missing child"); }), false);
});

// verifies: B-1fd8926a
test("single zombie observations accept supported macOS and Linux stat flags", () => {
  for (const state of ["Z", ...[..."+<>AELNSsVWXl"].map(flag => `Z${flag}`), "Zs+", "Z<l+"]) {
    assert.equal(childRunning(123, () => {}, () => ({ stdout: `  ${state}\n`, status: 0 })), false, state);
  }
});

// verifies: B-1fd8926a
test("unknown or multiple zombie observations cannot pass cleanup of an owned live child", async t => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const exited = once(child, "exit");
  t.after(async () => {
    child.kill("SIGKILL");
    await exited;
  });
  await once(child, "spawn");
  const observations = [];
  for (const stdout of ["Zunrecognized\n", "Z\nS\n", "Z?\n", "Z\nZ\n", "Z S\n", "Z\tS\n", "Z0\n", "unknown\n"]) {
    observations.push({ stdout, running: childRunning(child.pid, process.kill, () => ({ stdout, status: 0 })) });
    assert.doesNotThrow(() => process.kill(child.pid, 0));
  }
  assert.deepEqual(observations, observations.map(({ stdout }) => ({ stdout, running: true })));
});

// verifies: B-1fd8926a, B-26ab1999, B-6f8ed47f
test("denied process inspection never passes a surviving child cleanup check", () => {
  for (const code of ["EPERM", "EACCES"]) {
    assert.equal(childRunning(123, () => {}, () => ({ error: { code } })), true);
  }
  assert.equal(childRunning(123, () => {
    throw Object.assign(new Error("denied"), { code: "EPERM" });
  }, () => { assert.fail("ps must not run after denied signal zero"); }), true);
});

// verifies: B-1fd8926a, B-26ab1999, B-6f8ed47f
test("child cleanup checks distinguish running processes, zombies and exit races", () => {
  for (const [stdout, status, expected] of [["S\n", 0, true], ["Z\n", 0, false], ["unknown\n", 0, true]]) {
    assert.equal(childRunning(123, () => {}, (command, args) => {
      assert.equal(command, "ps");
      assert.deepEqual(args, ["-o", "stat=", "-p", "123"]);
      return { stdout, status };
    }), expected);
  }
});

// verifies: B-1fd8926a
test("empty process observations require a second signal-zero check before cleanup passes", () => {
  for (const status of [0, 1]) {
    for (const code of [null, "ESRCH", "EPERM", "EACCES", "UNKNOWN"]) {
      let probes = 0;
      const check = () => childRunning(123, (pid, signal) => {
        assert.equal(pid, 123);
        assert.equal(signal, 0);
        probes += 1;
        if (probes === 2 && code) throw Object.assign(new Error(code), { code });
      }, () => ({ stdout: " \n", status }));
      if (code === "EACCES" || code === "UNKNOWN") assert.throws(check, new RegExp(code));
      else assert.equal(check(), code !== "ESRCH", `ps status ${status}, signal result ${code}`);
      assert.equal(probes, 2);
    }
  }
});

// verifies: B-1fd8926a, B-26ab1999, B-6f8ed47f
test("child cleanup checks refuse invalid PIDs and unexpected inspection failures", () => {
  for (const pid of [0, -1, NaN, "123"]) assert.throws(() => childRunning(pid), /positive child PID/);
  assert.throws(() => childRunning(123, () => { throw new Error("unexpected kill error"); }), /unexpected kill error/);
  assert.throws(() => childRunning(123, () => {}, () => ({ error: new Error("unexpected spawn error") })), /unexpected spawn error/);
  for (const result of [{ status: 0 }, { stdout: "", status: 2 }]) {
    assert.throws(() => childRunning(123, () => {}, () => result), /Cannot inspect child/);
  }
});
