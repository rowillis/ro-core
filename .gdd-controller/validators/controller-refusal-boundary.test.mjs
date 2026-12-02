// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import test from "node:test";
import { ControllerError } from "../lib/core.mjs";
import { splitDeclarations } from "../lib/declarations.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function invoke(root, args, preload = null) {
  return spawnSync(process.execPath, [
    ...(preload ? ["--import", `data:text/javascript,${encodeURIComponent(preload)}`] : []),
    controller, "--workspace", root, ...args,
  ], { encoding: "utf8" });
}

// verifies: B-77407c06
test("the named refusal boundary owns only ControllerError stdout and exit 1", () => {
  const source = readFileSync(controller, "utf8");
  const split = splitDeclarations(source, "gdd.mjs");
  assert.equal(split.ok, true);
  const declaration = split.declarations.find(row => row.name === "function handleControllerRefusal");
  assert.ok(declaration, "known refusal display and exit authority have a named boundary");
  const writes = [];
  const calls = [];
  const argv = ["unknown", "--text", "--json"];
  const process = { argv: ["node", controller, ...argv], stdout: { write: text => writes.push(text) }, exitCode: 37 };
  const handle = vm.runInNewContext(`${declaration.text}\nhandleControllerRefusal`, {
    ControllerError, process,
    refusalPresentation: (error, argv) => { calls.push([error, argv]); return "exact presentation\n"; },
  });
  const error = new ControllerError("opaque_code", "original <body> WORK-0001", { unusual: ["literal"] });
  assert.equal(handle(error), true);
  assert.deepEqual(calls, [[error, argv]]);
  assert.deepEqual(writes, ["exact presentation\n"]);
  assert.equal(process.exitCode, 1);
  for (const unexpected of [new Error("unexpected"), { code: error.code, message: error.message }, null, "unknown form"]) {
    process.exitCode = 37;
    process.argv.slice = () => { throw new Error("unexpected failures must not read refusal arguments"); };
    assert.equal(handle(unexpected), false);
    assert.equal(process.exitCode, 37, "unknown errors retain the emergency boundary's exit authority");
    assert.equal(calls.length, 1);
    assert.equal(writes.length, 1);
  }
});

// verifies: B-77407c06, B-1d2d9ff1
test("actual refusal modes retain exact codes bodies command copies details and exit status", () => {
  const root = fixtureDir("gdd-refusal-boundary-");
  const command = "opaque_*<source>|WORK-0001";
  const expected = {
    ok: false, code: "unknown_command",
    message: `unknown command: ${command}. Run \`gdd help\` for the command list.`, details: {},
  };
  for (const mode of [[], ["--json"], ["--text", "--json"], ["--json", "--text"]]) {
    const run = invoke(root, [command, ...mode]);
    assert.equal(run.status, 1, run.stderr);
    assert.equal(run.stderr, "");
    assert.equal(run.stdout, `${JSON.stringify(expected, null, 2)}\n`);
  }
  const text = invoke(root, [command, "--text"]);
  assert.equal(text.status, 1, text.stderr);
  assert.equal(text.stderr, "");
  assert.ok(text.stdout.includes("code: unknown\\_command\n"));
  assert.ok(text.stdout.includes("opaque\\_\\*&lt;source&gt;\\|WORK-0001"));
  assert.ok(text.stdout.includes("Run \\`gdd help\\` for the command list."));
  assert.ok(text.stdout.includes("details:"));
  assert.ok(!text.stdout.includes("Description unavailable"), "arbitrary message identities remain literal");
});

// verifies: B-77407c06, B-1d2d9ff1
test("actual missing description fallback retains the original refusal and known source", () => {
  const root = fixtureDir("gdd-refusal-missing-");
  const id = "GOAL-2026-10-missing";
  const args = ["status", "--goal", id];
  const expected = { ok: false, code: "no_such_goal", message: `no goal matches ${id}`, details: { given: id, known: [] } };
  const machine = invoke(root, [...args, "--text", "--json"]);
  assert.equal(machine.status, 1, machine.stderr);
  assert.equal(machine.stdout, `${JSON.stringify(expected, null, 2)}\n`);
  const text = invoke(root, [...args, "--text"]);
  assert.equal(text.status, 1, text.stderr);
  assert.equal(text.stderr, "");
  assert.ok(text.stdout.includes(`Description unavailable (${id})`));
  assert.ok(text.stdout.includes(`.gdd/goals/${id}/goal.json: record unavailable`));
  assert.ok(text.stdout.includes("code: no\\_such\\_goal"));
  assert.ok(text.stdout.includes(`no goal matches ${id}`));
  const fragment = invoke(root, ["status", "--goal", "unmatched-fragment", "--text"]);
  assert.equal(fragment.status, 1);
  assert.ok(!fragment.stdout.includes("Description unavailable (unmatched-fragment)"));
});

// verifies: B-77407c06
test("actual unexpected failures retain stderr stack and exit 2 in every mode", () => {
  const root = fixtureDir("gdd-unexpected-boundary-");
  // Throw inside main's first argv read, after module loading and before any command mutation.
  const preload = 'process.argv.slice = () => { const error = new Error("synthetic unexpected failure"); error.stack = "Error: synthetic unexpected failure\\n    at synthetic-source"; throw error; };';
  for (const mode of [[], ["--text"], ["--json"], ["--text", "--json"]]) {
    const run = invoke(root, ["status", ...mode], preload);
    assert.equal(run.status, 2);
    assert.equal(run.stdout, "");
    assert.equal(run.stderr, "gdd: Error: synthetic unexpected failure\n    at synthetic-source\n");
  }
});
