// Process designer: Rodney Willis
// Each instruction surface is rendered for one repository kind, and stays short.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, cpSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { INSTRUCTION_LIMIT_BYTES, instructionsForKind, renderSurfaces, surfaceDrift, surfaceOversize } from "../lib/surfaces.mjs";

const processRoot = fileURLToPath(new URL("..", import.meta.url));
const SOURCE = "shared\n{{#adopter}}\nADOPTER ONLY\n{{/adopter}}\n{{#process_source}}\nSOURCE ONLY\n{{/process_source}}\nend\n";

function sourceRoot() {
  const dir = fixtureDir("kinds-");
  writeFileSync(join(dir, ".gdd-source.json"), JSON.stringify({ process_source: ".gdd-controller" }));
  return dir;
}

// verifies: B-be873c7f
test("each kind keeps its own block and drops the other's", () => {
  const adopter = instructionsForKind(SOURCE, "adopter");
  assert.match(adopter, /ADOPTER ONLY/);
  assert.doesNotMatch(adopter, /SOURCE ONLY|\{\{/);
  const source = instructionsForKind(SOURCE, "process_source");
  assert.match(source, /SOURCE ONLY/);
  assert.doesNotMatch(source, /ADOPTER ONLY|\{\{/);
});

// verifies: B-be873c7f
test("an unknown kind or an unmatched marker is refused", () => {
  assert.throws(() => instructionsForKind(SOURCE, "other"), /no instruction variant/);
  assert.throws(() => instructionsForKind("a\n{{#adopter}}\nb\n", "adopter"), /unmatched marker/);
  assert.throws(() => instructionsForKind("a\n{{#mystery}}\nb\n{{/mystery}}\n", "adopter"), /unmatched marker/);
});

// verifies: B-be873c7f
test("a doubled opener, nested block or stray closer inside a dropped block is refused", () => {
  const bad = [
    "a\n{{#process_source}}\nx\n{{#process_source}}\ny\n{{/process_source}}\nz\n",
    "a\n{{#process_source}}\nx\n{{#adopter}}\ny\n{{/adopter}}\n{{/process_source}}\nz\n",
    "a\n{{#process_source}}\nx\n{{/adopter}}\n{{/process_source}}\nshared\n",
    "a\n{{/adopter}}\nb\n",
  ];
  for (const text of bad) {
    assert.throws(() => instructionsForKind(text, "adopter"), /unmatched marker/);
    assert.throws(() => instructionsForKind(text, "process_source"), /unmatched marker/);
  }
});

// verifies: B-be873c7f
test("the process source's root file and the bundle's differ by kind", () => {
  const own = renderSurfaces(processRoot, sourceRoot())["CLAUDE.md"];
  const bundle = renderSurfaces(processRoot)["CLAUDE.md"];
  assert.doesNotMatch(own, /This is an `adopter` repository/);
  assert.match(own, /surfaces check/);
  assert.match(bundle, /This is an `adopter` repository/);
  assert.doesNotMatch(bundle, /surfaces check/);
});

// verifies: B-be873c7f
test("every shipped instruction surface is within the always-loaded limit, and an oversized one is named", () => {
  const dir = sourceRoot();
  assert.deepEqual(surfaceOversize(processRoot, dir), []);
  const big = join(fixtureDir("kinds-big-"), "proc");
  cpSync(processRoot, big, { recursive: true, filter: (src) => !/node_modules|\.git$/.test(src) });
  const file = join(big, "interfaces/instructions.md");
  writeFileSync(file, `${readFileSync(file, "utf8")}\n${"x".repeat(INSTRUCTION_LIMIT_BYTES)}\n`);
  assert.ok(surfaceOversize(big, dir).some((item) => item.path === "CLAUDE.md" && item.bytes > item.limit));
  // surfaces check reports through surfaceDrift: it must name the oversized surface.
  assert.ok(surfaceDrift(big, dir).some((item) => item.path === "CLAUDE.md" && item.reason === "oversize" && item.bytes > item.limit));
  assert.ok(!surfaceDrift(processRoot, dir).some((item) => item.reason === "oversize"));
});
