// Process designer: Rodney Willis
// Rendered instruction and execution skill surfaces enforce reactive-wait discipline within the byte budget.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { INSTRUCTION_LIMIT_BYTES, SURFACES, renderSurfaces, surfaceDrift, surfaceOrphans, surfaceOversize } from "../lib/surfaces.mjs";

const processRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = dirname(processRoot);
const INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md", ".github/copilot-instructions.md"];

function sourceRoot() {
  const dir = fixtureDir("surfaces-reactive-wait-");
  writeFileSync(join(dir, ".gdd-source.json"), JSON.stringify({ process_source: ".gdd-controller" }));
  return dir;
}

function commandSurfacePath(surface, commandName) {
  if (surface.format === "skill") return `${surface.commands}/${commandName}/SKILL.md`;
  if (surface.format === "command") return `${surface.commands}/${commandName}.md`;
  if (surface.format === "prompt") return `${surface.commands}/${commandName}.prompt.md`;
  throw new Error(`Unsupported surface format: ${surface.format}`);
}

// verifies: B-cfd0fe0a
test("rendered instruction surfaces in both process_source and adopter modes stay <= 12288 bytes and include reactive-wait guidance", () => {
  const srcRoot = sourceRoot();
  assert.deepEqual(surfaceOversize(processRoot, srcRoot), []);

  for (const [mode, rendered] of [
    ["process_source", renderSurfaces(processRoot, srcRoot)],
    ["adopter", renderSurfaces(processRoot)],
  ]) {
    for (const path of INSTRUCTION_FILES) {
      const content = rendered[path];
      assert.ok(content, `${mode} ${path} should render`);
      const bytes = Buffer.byteLength(content, "utf8");
      assert.ok(bytes <= INSTRUCTION_LIMIT_BYTES, `${mode} ${path} is ${bytes} bytes > ${INSTRUCTION_LIMIT_BYTES}`);
      assert.match(content, /When waiting on long-running tests, verifications, or certifications, end your turn for reactive wakeup instead of status-polling loops or recurring check-in timers\./, `${mode} ${path} missing reactive-wait sentence`);
    }
  }
});

// verifies: B-cfd0fe0a
test("all rendered ro-run client surfaces carry the Reactive Waiting protocol", () => {
  const rendered = renderSurfaces(processRoot, sourceRoot());
  for (const commandName of ["ro-run"]) {
    for (const surface of SURFACES) {
      const rel = commandSurfacePath(surface, commandName);
      const content = rendered[rel];
      assert.ok(content, `${rel} should render for ${surface.id}`);
      assert.match(content, /## Reactive Waiting/, `${rel} missing ## Reactive Waiting heading`);
      assert.match(content, /gdd test all.*gdd release verify.*gdd certify run.*gdd run/, `${rel} missing named long-running commands`);
      assert.match(content, /NotificationTimeoutSeconds/, `${rel} missing NotificationTimeoutSeconds guidance`);
      assert.match(content, /one-shot watchdog timer/, `${rel} missing one-shot watchdog guidance`);
      assert.match(content, /end your turn immediately with zero further tool calls/i, `${rel} missing immediate turn-end instruction`);
      assert.match(content, /Never issue tight `manage_task` status checks or shell `sleep` polling bursts/, `${rel} missing polling-burst prohibition`);
      assert.match(content, /never schedule recurring timer-polling turns/i, `${rel} missing recurring-timer prohibition`);
    }
  }
});

// verifies: B-cfd0fe0a
test("checked-in workspace surfaces match rendered sources with zero drift, orphans, or oversize files", () => {
  assert.deepEqual(surfaceOversize(processRoot, repoRoot), []);
  assert.deepEqual(surfaceDrift(processRoot, repoRoot), []);
  assert.deepEqual(surfaceOrphans(processRoot, repoRoot), []);
  for (const path of INSTRUCTION_FILES) {
    const text = readFileSync(join(repoRoot, path), "utf8").replace(/\r\n/g, "\n");
    assert.ok(Buffer.byteLength(text, "utf8") <= INSTRUCTION_LIMIT_BYTES, `${path} exceeds ${INSTRUCTION_LIMIT_BYTES}`);
    assert.match(text, /end your turn for reactive wakeup/);
  }
});
