// Process designer: Rodney Willis
// WORK-0001: invoke must not let Node's 1 MB default stdout cap truncate a
// large controller answer into a false controller_unparseable refusal, and
// must not let an answer past its own raised ceiling get parsed as if it
// were complete. A stand-in controller stands in for the real one so the
// size of the answer is exact and cheap, rather than depending on this
// workspace's own `gdd bugs` output happening to be large enough.
import { fixtureDir } from "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { invoke, CONTROLLER, CONTROLLER_MAX_BUFFER } from "../lib/commands.mjs";

// A stand-in controller at the exact path invoke runs (join(workspace,
// CONTROLLER)). It reads the payload size from --goal — the flag "bugs" is
// allowed to carry on the app's own allowlist — so the test drives invoke
// exactly as the app does, rather than reaching around it with an env var.
function buildWorkspace() {
  const workspace = fixtureDir("gdd-commands-buffer-");
  const controllerPath = join(workspace, CONTROLLER);
  mkdirSync(dirname(controllerPath), { recursive: true });
  writeFileSync(controllerPath, [
    "const args = process.argv.slice(2);",
    "const index = args.indexOf(\"--goal\");",
    "const bytes = index >= 0 ? Number(args[index + 1]) : 0;",
    "const payload = \"x\".repeat(bytes);",
    "process.stdout.write(JSON.stringify({ ok: true, findings: [], payload }));",
  ].join("\n"));
  return workspace;
}

test("invoke returns a controller answer over Node's 1 MB default cap intact", (t) => {
  // verifies: B-a99cd19c
  // verifies: B-3654a219
  const workspace = buildWorkspace();
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const payloadBytes = 2 * 1024 * 1024; // over the old 1 MB default, well under the 20 MB ceiling
  const result = invoke(workspace, "bugs", ["--goal", String(payloadBytes)]);
  assert.equal(result.ok, true, JSON.stringify(result).slice(0, 200));
  assert.equal(result.payload.length, payloadBytes);
});

test("invoke refuses controller_output_too_large, not controller_unparseable, past the 20 MB ceiling", (t) => {
  // verifies: B-a99cd19c
  const workspace = buildWorkspace();
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const payloadBytes = CONTROLLER_MAX_BUFFER + 1024 * 100; // just past the ceiling, kept small so the test stays fast
  const result = invoke(workspace, "bugs", ["--goal", String(payloadBytes)]);
  assert.equal(result.ok, false);
  assert.equal(result.code, "controller_output_too_large");
  assert.equal(result.command, "bugs");
  assert.equal(result.limit, CONTROLLER_MAX_BUFFER);
});

// WORK-0002: READ_COMMANDS is a plain object, and a plain-property lookup
// (`READ_COMMANDS[command]`) resolves an inherited name — toString,
// constructor, hasOwnProperty, __proto__ — to a function or object instead of
// undefined, so the old `if (!allowed)` check let those names past the
// allowlist and on to spawnSync. The controller then answered
// unknown_command instead of the app ever refusing. A stand-in controller
// that would write a marker file if it ever ran proves the fixed check stops
// this before any subprocess starts, not merely that the message looks right.
function buildMarkerWorkspace() {
  const workspace = fixtureDir("gdd-commands-inherited-");
  const controllerPath = join(workspace, CONTROLLER);
  const marker = join(workspace, "ran.marker");
  mkdirSync(dirname(controllerPath), { recursive: true });
  writeFileSync(controllerPath, [
    "import { writeFileSync as write } from \"node:fs\";",
    `write(${JSON.stringify(marker)}, "ran");`,
    "process.stdout.write(JSON.stringify({ ok: true }));",
  ].join("\n"));
  return { workspace, marker };
}

for (const name of ["toString", "constructor", "hasOwnProperty", "__proto__"]) {
  test(`invoke refuses command_not_allowed for the inherited name "${name}", and never spawns the controller`, (t) => {
    // verifies: B-3654a219
    const { workspace, marker } = buildMarkerWorkspace();
    t.after(() => rmSync(workspace, { recursive: true, force: true }));
    const result = invoke(workspace, name, []);
    assert.equal(result.ok, false);
    assert.equal(result.code, "command_not_allowed");
    assert.equal(result.command, name);
    assert.equal(existsSync(marker), false, "the stand-in controller ran and wrote its marker");
  });
}
