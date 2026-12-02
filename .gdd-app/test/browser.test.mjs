// Process designer: Rodney Willis
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { browserCommand, openBrowser } from "../lib/browser.mjs";

// verifies: B-0f0d402e
test("browserCommand picks open on darwin, xdg-open elsewhere, start on win32", () => {
  const original = Object.getOwnPropertyDescriptor(process, "platform");
  try {
    Object.defineProperty(process, "platform", { value: "darwin" });
    assert.deepEqual(browserCommand("http://x"), ["open", ["http://x"]]);
    Object.defineProperty(process, "platform", { value: "win32" });
    assert.deepEqual(browserCommand("http://x"), ["cmd", ["/c", "start", "", "http://x"]]);
    Object.defineProperty(process, "platform", { value: "linux" });
    assert.deepEqual(browserCommand("http://x"), ["xdg-open", ["http://x"]]);
  } finally {
    Object.defineProperty(process, "platform", original);
  }
});

// verifies: B-ee026c9a
test("openBrowser spawns the platform command detached, without waiting on it", () => {
  const calls = [];
  openBrowser("http://127.0.0.1:4173", {
    spawnFn: (command, args, options) => {
      calls.push({ command, args, options });
      return { unref() { calls.at(-1).unrefed = true; } };
    },
  });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].args.includes("http://127.0.0.1:4173"));
  assert.equal(calls[0].options.detached, true);
  assert.equal(calls[0].options.stdio, "ignore");
  assert.equal(calls[0].unrefed, true, "the child must be unref'd so it does not keep the server process alive");
});

// verifies: B-0f0d402e, B-ee026c9a, B-e66944f0
test("browserCommand and openBrowser support injected POSIX and win32 adapters with windowsHide: true on win32", () => {
  assert.deepEqual(browserCommand("http://x", { platform: "darwin" }), ["open", ["http://x"]]);
  assert.deepEqual(browserCommand("http://x", { platform: "linux" }), ["xdg-open", ["http://x"]]);
  assert.deepEqual(browserCommand("http://x", { platform: "freebsd" }), ["xdg-open", ["http://x"]]);
  assert.deepEqual(browserCommand("http://x", { platform: "win32" }), ["cmd", ["/c", "start", "", "http://x"]]);

  const winCalls = [];
  openBrowser("http://127.0.0.1:4173", {
    platform: "win32",
    spawnFn: (command, args, options) => {
      winCalls.push({ command, args, options });
      return { unref() { winCalls.at(-1).unrefed = true; } };
    },
  });
  assert.deepEqual(winCalls[0].command, "cmd");
  assert.deepEqual(winCalls[0].args, ["/c", "start", "", "http://127.0.0.1:4173"]);
  assert.equal(winCalls[0].options.detached, true);
  assert.equal(winCalls[0].options.stdio, "ignore");
  assert.equal(winCalls[0].options.windowsHide, true);
  assert.equal(winCalls[0].unrefed, true);

  const posixCalls = [];
  openBrowser("http://127.0.0.1:4173", {
    platform: "linux",
    spawnFn: (command, args, options) => {
      posixCalls.push({ command, args, options });
      return { unref() { posixCalls.at(-1).unrefed = true; } };
    },
  });
  assert.deepEqual(posixCalls[0].command, "xdg-open");
  assert.equal(posixCalls[0].options.detached, true);
  assert.equal(posixCalls[0].options.windowsHide, undefined);

  for (const bad of ["", undefined, null, "android"]) {
    assert.throws(() => browserCommand("http://x", { platform: bad }), (err) => err?.code === "invalid_value");
    assert.throws(() => openBrowser("http://x", { platform: bad }), (err) => err?.code === "invalid_value");
  }
});
