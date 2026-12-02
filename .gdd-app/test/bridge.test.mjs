// Process designer: Rodney Willis
// The app changes canonical state only by invoking the controller. Both halves
// of that are asserted here: what the bridge passes through, and what it
// refuses to run.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { READ_COMMANDS, WRITE_COMMANDS, invoke } from "../lib/commands.mjs";
import { fileURLToPath } from "node:url";

const workspace = fileURLToPath(new URL("../../", import.meta.url)).replace(/[\\/]$/, "");

// verifies: B-3654a219
test("every read command is a read, and no state change sits on the read list", () => {
  const names = Object.keys(READ_COMMANDS);
  assert.ok(names.length >= 6, `only ${names.length} commands allowed`);
  for (const name of ["goals", "ideas", "plans", "behaviors", "dashboard", "audit"]) {
    assert.ok(names.includes(name), `${name} is not reachable`);
  }
  // A command that changes state is on WRITE_COMMANDS, where it is tiered and
  // gated — never on READ_COMMANDS, which is the list the GET routes serve.
  const writes = [
    "goal start", "goal close", "goal accept", "goal cancel", "work add", "work done",
    "evidence record", "finding add", "decide request", "idea capture", "plan new",
    "plan specify", "plan emit", "behavior remove", "release create",
  ];
  for (const write of writes) assert.equal(names.includes(write), false, `${write} is on the read list`);
});

// verifies: B-3654a219
test("a command on neither list is refused without running anything", () => {
  for (const command of ["surfaces build", "install", "init", "render", "agents eject", "behavior capture"]) {
    assert.equal(Object.hasOwn(READ_COMMANDS, command), false, command);
    assert.equal(Object.hasOwn(WRITE_COMMANDS, command), false, command);
    const result = invoke(workspace, command, []);
    assert.equal(result.ok, false, command);
    assert.equal(result.code, "command_not_allowed", command);
    // The refusal must come from the app, not from the controller declining later.
    assert.match(result.message, /this app may run/i, command);
  }
});

// verifies: B-1f71bed3
test("an allowed command returns the controller's own JSON", () => {
  const result = invoke(workspace, "goals", []);
  assert.equal(result.ok, true, JSON.stringify(result).slice(0, 200));
  assert.equal(result.command, "goals");
  assert.ok(Array.isArray(result.goals));
});

// verifies: B-3654a219
test("a state-changing command needs an approval and does not run without one", () => {
  const result = invoke(workspace, "goal close", ["--goal", "anything"]);
  assert.equal(result.ok, false);
  assert.equal(result.code, "approval_required");
  assert.equal(result.tier, "T2-app");
  assert.ok(result.gate, "the refusal does not say which authority is stopping the caller");
});

// verifies: B-02faaa06
test("an argument that is not a flag or a value is refused", () => {
  // The bridge builds argv; it must not become a way to smuggle a second command.
  const result = invoke(workspace, "goals", ["; rm -rf /"]);
  assert.equal(result.ok, false);
  assert.equal(result.code, "argument_not_allowed");
});

// verifies: B-1f71bed3
test("a controller refusal is passed through with its code, not swallowed", () => {
  const result = invoke(workspace, "status", ["--goal", "no-such-goal-anywhere"]);
  assert.equal(result.ok, false);
  assert.ok(result.code, "the controller's refusal code is missing");
  assert.notEqual(result.code, "command_not_allowed");
});

// verifies: B-02faaa06
test("the workspace is fixed by the caller and cannot be overridden by an argument", () => {
  const result = invoke(workspace, "goals", ["--workspace", "/etc"]);
  assert.equal(result.ok, false);
  assert.equal(result.code, "argument_not_allowed");
});
